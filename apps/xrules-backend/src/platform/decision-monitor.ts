// Decision monitoring after go-live: per topic, live decisions against a baseline.
// Live calls already store an execution each; a background tick folds new executions into hourly rollups
// (decision_rollups), so pages and alerts read at most a few thousand small rows, never the raw executions.
//   volume · approval rate · average limit · reason codes · score distribution with PSI · CSI per key input field
//   · bad rate against expected once outcomes come back (POST /{tenant}/v1/outcomes, or a file uploaded in the Studio).
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import { assertViewItem, mayView, mayViewIds } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { projectScope } from './scope.js';
import { assertCapable } from '../services/access.service.js';
import { registerHandler, enqueue, outbox } from './queue.js';
import {
  type Bins, type Cut, type Profile, type Rollup, emptyRollup, emptyCuts, addDecision, mergeRollup, cutFrom, binOf, binLabels,
  flatten, inputOf, answer, scoreOf, num, psi, verdict, pickKeyFields, isBad, badField, badRates, isIdentifier, countIn, carryRates, outcomeLine, outcomeLines, type OutcomeLine, ANY_LIMIT, ENOUGH, MISSING, OTHER,
} from './drift.js';
import { savedRates } from './expected-bad.js';
import { limitsFor } from './limits.js';
import { addSegments } from './segment-match.js';
import { segmentRows } from './segment-counts.js';
import { current } from './segments.js';
import { byDay, dayStart, reviewCount } from './review-load.js';

export const LIVE_TARGETS = ['operation', 'release', 'trigger', 'topic', 'decision_flow'];   // through a published API, a release's environment, an event, by the product's id, by the flow's name
export const WM_KEY = 'decision-monitor-watermark';
const HOUR = 3600_000;
const floorHour = (d: Date) => new Date(Math.floor(d.getTime() / HOUR) * HOUR);

// ---------------------------------------------------------------- profile
function toProfile(p: any): Profile {
  return { scoreField: p.scoreField, limitField: p.limitField, approveOutcomes: p.approveOutcomes?.length ? p.approveOutcomes : ['Approve'], keyFields: p.keyFields || [], cuts: (p.cuts || {}) as Record<string, Cut> };
}

/** A sample of what the topic reads and answers: its test cases run through it, else recent live decisions. */
async function sampleOf(topicId: string): Promise<{ input: any; output: any }[]> {
  const live = await prisma.$queryRawUnsafe<any[]>(`
    SELECT e.input, e.output FROM executions e LEFT JOIN flows f ON f.id = e."flowId"
    WHERE COALESCE(e.lineage->>'topicId', f."topicId") = $1 AND e."targetType" = ANY($2) AND e.status = 'SUCCESS'
    ORDER BY e."createdAt" DESC LIMIT 1000`, topicId, LIVE_TARGETS);
  if (live.length >= 200) return live;
  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, take: 300, select: { input: true } });
  const { runTopic } = await import('./topic-run.js'); const { rehearse } = await import('./reach-out.js');   // opening the page sends nothing
  const out = [...live];
  for (const c of cases) { try { out.push({ input: c.input, output: (await rehearse(new Set(), () => runTopic(topicId, c.input))).output }); } catch { /* a case that fails to run says nothing about the distribution */ } }
  return out;
}

const SCORE_HINT = /(^|_)(final_?score|score)$|score$/i;
const LIMIT_HINT = /(final.*(credit)?line|recommend.*credit.?line|credit.?limit|limit|approved.?(amount|line)|credit.?line)$/i;

/** A score the caller sends in (a bureau or model score), when the decision answers none. */
const sentScore = (sample: { input: any }[]) => { const f = sample.map(s => flatten(inputOf(s.input))); return Array.from(new Set(f.flatMap(x => Object.keys(x)))).find(k => SCORE_HINT.test(k) && f.some(x => num(x[k]) !== null)); };

/** Pick the score word, the limit word and the input fields to watch from a sample, and fix the cut points. */
function detect(sample: { input: any; output: any }[]) {
  const answers = sample.map(s => answer(s.output));
  const outWords = new Map<string, number>();
  for (const s of sample) {
    const b = s.output?.__apiResponse ? s.output.body : s.output;
    for (const [k, v] of Object.entries({ ...(b?.outputs || {}), ...(b || {}) })) if (typeof v === 'number') outWords.set(k, (outWords.get(k) || 0) + 1);
  }
  const numeric = [...outWords.keys()];
  const scoreField = numeric.find(k => /^final_?score$/i.test(k)) || numeric.find(k => SCORE_HINT.test(k)) || sentScore(sample) || null;
  const limitField = numeric.find(k => /^FinalRecommendCreditLine$/i.test(k)) || numeric.find(k => LIMIT_HINT.test(k)) || null;
  const flats = sample.map(s => flatten(inputOf(s.input)));
  const keyFields = pickKeyFields(flats);
  const outcomes = new Set(answers.map(a => a.outcome).filter(Boolean) as string[]);
  const approveOutcomes = [...outcomes].filter(o => /^(approve|approved|accept|accepted|pass)$/i.test(o));
  return { scoreField, limitField, keyFields, approveOutcomes: approveOutcomes.length ? approveOutcomes : ['Approve'], flats, answers };
}

function cutsFor(sample: { input: any; output: any }[], scoreField: string | null, keyFields: string[]) {
  const cuts: Record<string, Cut> = {};
  const flats = sample.map(s => flatten(inputOf(s.input)));
  for (const f of keyFields) { const c = cutFrom(flats.map(x => x[f])); if (c) cuts[f] = c; }
  if (scoreField) { const c = cutFrom(sample.map(s => scoreOf(scoreField, s.input, s.output))); if (c) cuts.__score = c; }
  return cuts;
}

const profiles = new Map<string, { at: number; p: any }>();
export async function profileOf(topicId: string, create = true) {
  const hit = profiles.get(topicId);
  if (hit && Date.now() - hit.at < 30_000) return hit.p;
  let p: any = await prisma.decisionMonitorProfile.findUnique({ where: { topicId } });
  if (!p && create) {
    const t = await prisma.topic.findUnique({ where: { id: topicId }, select: { projectId: true } });
    if (!t) return null;
    const sample = await sampleOf(topicId);
    const d = detect(sample);
    try {
      p = await prisma.decisionMonitorProfile.create({ data: {
        topicId, projectId: t.projectId, scoreField: d.scoreField, limitField: d.limitField, approveOutcomes: d.approveOutcomes,
        keyFields: d.keyFields, cuts: cutsFor(sample, d.scoreField, d.keyFields) as any } });
    } catch { p = await prisma.decisionMonitorProfile.findUnique({ where: { topicId } }); }   // made at the same time by another request
  }
  profiles.set(topicId, { at: Date.now(), p });
  return p;
}

// ---------------------------------------------------------------- rollups
// Timestamp columns hold UTC; raw SQL compares Date parameters in UTC (QA's database session runs Asia/Bangkok).
type Row = { id: string; at: Date; status: string; input: any; output: any; topic: string | null; limits?: any };

async function fold(rows: Row[]) {
  const acc = new Map<string, { topicId: string; projectId: string; hour: Date; r: Rollup }>();
  const proj = new Map<string, string>();
  for (const e of rows) {
    if (!e.topic) continue;
    const p = await profileOf(e.topic); if (!p) continue;
    proj.set(e.topic, p.projectId);
    const hour = floorHour(new Date(e.at));
    const k = `${e.topic}|${hour.toISOString()}`;
    const a = acc.get(k) || acc.set(k, { topicId: e.topic, projectId: p.projectId, hour, r: emptyRollup() }).get(k)!;
    addDecision(a.r, toProfile(p), e.input, e.output, e.status !== 'SUCCESS', Array.isArray(e.limits) ? e.limits.map(String) : []);
    addSegments(a.r.segments, await current(p.projectId), toProfile(p), e.input, e.output, e.status !== 'SUCCESS');
  }
  for (const a of acc.values()) {
    await prisma.$transaction(async tx => {
      // lock the hour's row so two writers never lose each other's counts
      await tx.$executeRawUnsafe(`INSERT INTO decision_rollups (id, "topicId", "projectId", hour, "updatedAt") VALUES ($1, $2, $3, ($4::timestamptz AT TIME ZONE 'UTC'), now()) ON CONFLICT ("topicId", hour) DO NOTHING`,
        `dr${a.topicId.slice(-12)}${a.hour.getTime().toString(36)}`, a.topicId, a.projectId, a.hour);
      const cur = (await tx.$queryRawUnsafe<any[]>(`SELECT * FROM decision_rollups WHERE "topicId" = $1 AND hour = ($2::timestamptz AT TIME ZONE 'UTC') FOR UPDATE`, a.topicId, a.hour))[0];
      // the totals and every map of a rollup (drift.ts), and nothing else of the row
      await tx.decisionRollup.update({ where: { id: cur.id }, data: mergeRollup(mergeRollup(emptyRollup(), cur), a.r) as any });
    });
  }
  return acc.size;
}

const SELECT_ROWS = `SELECT e.id, e."createdAt" AS at, e.status, e.input, e.output, COALESCE(e.lineage->>'topicId', f."topicId") AS topic, e.lineage->'limits' AS limits
  FROM executions e LEFT JOIN flows f ON f.id = e."flowId"`;

/** Fold executions written since the last tick into the hourly rollups. Cursor (createdAt, id) so ties are never counted twice. */
export async function rollupTick(maxRows = 20_000) {
  const s = await prisma.systemSetting.findUnique({ where: { key: WM_KEY } });
  let wm: { at: string; id: string } = (s?.value as any) || { at: new Date(Date.now() - 2 * HOUR).toISOString(), id: '' };
  const upTo = new Date(Date.now() - 2000);   // rows still being written get the next tick
  let done = 0;
  while (done < maxRows) {
    const rows = await prisma.$queryRawUnsafe<Row[]>(`${SELECT_ROWS}
      WHERE (e."createdAt", e.id) > (($1::timestamptz AT TIME ZONE 'UTC'), $2) AND e."createdAt" <= ($3::timestamptz AT TIME ZONE 'UTC') AND e."targetType" = ANY($4)
      ORDER BY e."createdAt", e.id LIMIT 2000`, new Date(wm.at), wm.id, upTo, LIVE_TARGETS);
    if (!rows.length) break;
    await fold(rows);
    const last = rows[rows.length - 1];
    wm = { at: new Date(last.at).toISOString(), id: last.id };
    await prisma.systemSetting.upsert({ where: { key: WM_KEY }, update: { value: wm }, create: { key: WM_KEY, value: wm } });
    done += rows.length;
    if (rows.length < 2000) break;
  }
  return { folded: done, watermark: wm.at };
}

/** Count one topic again from its executions (after its fields or cut points change). The executions of older hours may be gone
 *  (retention.ts), so those hours keep their counts and lose only what was sorted by the old cut points: score and fields.
 *  `bands`: the score bands changed, so the outcomes are sorted into the new ones as well. */
export async function rebuild(topicId: string, days = 30, bands = false) {
  profiles.delete(topicId);   // the settings may have been changed on another replica a moment ago
  const wmRow = await prisma.systemSetting.findUnique({ where: { key: WM_KEY } });
  const until = wmRow ? new Date((wmRow.value as any).at) : new Date();
  const from = floorHour(new Date(Date.now() - days * 86400_000));
  await prisma.decisionRollup.deleteMany({ where: { topicId, hour: { gte: from } } });
  await prisma.decisionRollup.updateMany({ where: { topicId, hour: { lt: from } }, data: emptyCuts() as any });
  let cur = { at: from, id: '' }; let n = 0;
  for (;;) {
    const rows = await prisma.$queryRawUnsafe<Row[]>(`${SELECT_ROWS}
      WHERE (e."createdAt", e.id) > (($1::timestamptz AT TIME ZONE 'UTC'), $2) AND e."createdAt" <= ($3::timestamptz AT TIME ZONE 'UTC') AND e."targetType" = ANY($4)
        AND COALESCE(e.lineage->>'topicId', f."topicId") = $5
      ORDER BY e."createdAt", e.id LIMIT 2000`, cur.at, cur.id, until, LIVE_TARGETS, topicId);
    if (!rows.length) break;
    await fold(rows); n += rows.length;
    const last = rows[rows.length - 1]; cur = { at: new Date(last.at), id: last.id };
    if (n >= 500_000) break;
  }
  if (bands) await sortOutcomes(topicId);
  return { rebuilt: n };
}
/** Put the outcomes of a product into the score bands of now; one whose decision is gone is in no band. */
async function sortOutcomes(topicId: string) {
  const p = await profileOf(topicId); const cut = p?.cuts?.__score as Cut | undefined;
  for (let after = ''; ;) {
    const rows = await prisma.decisionOutcome.findMany({ where: { topicId, id: { gt: after } }, orderBy: { id: 'asc' }, take: 1000, select: { id: true, executionId: true, scoreBin: true } });
    const ran = new Map((rows.length ? await prisma.execution.findMany({ where: { id: { in: rows.map(r => r.executionId) } }, select: { id: true, input: true, output: true } }) : []).map(e => [e.id, e]));
    for (const r of rows) {
      const e = ran.get(r.executionId); const scoreBin = e && cut && p.scoreField ? binOf(cut, scoreOf(p.scoreField, e.input, e.output)) : null;
      if (scoreBin !== r.scoreBin) await prisma.decisionOutcome.update({ where: { id: r.id }, data: { scoreBin } });
    }
    if (rows.length < 1000) return; after = rows[rows.length - 1].id;
  }
}

registerHandler('monitor.rollup', async () => { await rollupTick(); });
registerHandler('monitor.rebuild', async p => { await rebuild(p.topicId, p.days || 30, !!p.bands); });
export async function scheduleRollup(now = new Date()) {
  await enqueue('monitor.rollup', {}, { dedupeKey: `monitor-rollup:${now.toISOString().slice(0, 16)}`, maxAttempts: 1 });
}

// ---------------------------------------------------------------- reading
async function sum(topicId: string, from: Date, to: Date) {
  const rows = await prisma.decisionRollup.findMany({ where: { topicId, hour: { gte: floorHour(from), lt: to } }, orderBy: { hour: 'asc' } });
  const total = emptyRollup();
  for (const r of rows) mergeRollup(total, r as any);
  return { total, rows };
}

const rate = (a: number, b: number) => (b ? a / b : null);
function stats(r: Rollup) {
  const ok = r.n - r.errors;
  return { n: r.n, errors: r.errors, approvalRate: rate(r.approved, ok), avgLimit: r.limitN ? r.limitSum / r.limitN : null, outcomes: r.outcomes };
}

function share(rows: { key: string; label: string }[], cur: Bins, base: Bins | null) {
  const tc = Object.values(cur).reduce((s, x) => s + x, 0), tb = base ? Object.values(base).reduce((s, x) => s + x, 0) : 0;
  return rows.map(r => ({ ...r, cur: cur[r.key] || 0, curShare: tc ? (cur[r.key] || 0) / tc : 0, base: base ? base[r.key] || 0 : null, baseShare: base && tb ? (base[r.key] || 0) / tb : null }));
}
function binRows(cut: Cut | undefined, cur: Bins, base: Bins | null) {
  const labels = cut ? binLabels(cut) : [];
  const extra = [MISSING, OTHER].filter(k => cur[k] || base?.[k]).map(k => ({ bin: k, label: k === MISSING ? 'Not sent' : 'Other values' }));
  return share([...labels, ...extra].map(l => ({ key: l.bin, label: l.label })), cur, base);
}

export type BaselineMode = 'previous' | 'custom' | 'expected';
export interface Window { from: Date; to: Date; baseline: BaselineMode; baseFrom?: Date; baseTo?: Date }

async function baselineOf(topicId: string, p: any, w: Window): Promise<{ total: Rollup; rows?: any[]; label: string; from?: string; to?: string } | null> {
  if (w.baseline === 'expected') {
    const e = p.expected as any; if (!e?.rollup) return null;
    return { total: mergeRollup(emptyRollup(), e.rollup), label: e.source === 'backtest' ? `Expected from backtest "${e.name || ''}"` : 'Expected from the test cases' };
  }
  let from = w.baseFrom, to = w.baseTo;
  if (w.baseline !== 'custom' || !from || !to) { const len = w.to.getTime() - w.from.getTime(); to = new Date(w.from); from = new Date(w.from.getTime() - len); }
  const s = await sum(topicId, from, to);
  return { ...s, label: 'Earlier period', from: from.toISOString(), to: to.toISOString() };
}

/** How often each limit of the product was broken: the ones in force now, and those that were broken in the window. Tests and backtests say nothing of it. */
async function limitRows(t: { id: string; projectId: string }, cur: Rollup, base: Rollup | null) {
  const live = await limitsFor(t.projectId, t.id); const gone = Object.keys(cur.limits).filter(id => id !== ANY_LIMIT && !live.some(l => l.id === id));
  const old = gone.length ? await prisma.decisionLimit.findMany({ where: { id: { in: gone }, projectId: t.projectId }, select: { id: true, live: true } }) : [];
  const ok = cur.n - cur.errors; const row = (id: string, name: string, effect: string | null) => ({ id, name, effect, n: cur.limits[id] || 0, share: rate(cur.limits[id] || 0, ok), before: base ? base.limits[id] || 0 : null });
  return { any: cur.limits[ANY_LIMIT] || 0, rows: [...live.map(l => row(l.id, l.name, l.effect as string)), ...old.map(l => row(l.id, String((l.live as any)?.name || l.id), (l.live as any)?.effect ?? null))].sort((a, b) => b.n - a.n) };
}
/** The decisions left to a person, by day too, beside what the people can take a day. */
function reviewLoad(p: any, cur: { total: Rollup; rows: any[] }, base: Rollup | null) {
  const chosen = (p.reviewOutcomes || []) as string[], capacity = (p.reviewCapacity ?? null) as number | null; const n = reviewCount(cur.total.outcomes, chosen);
  return { outcomes: chosen, capacity, n, share: rate(n, cur.total.n - cur.total.errors), before: base ? rate(reviewCount(base.outcomes, chosen), base.n - base.errors) : null,
    days: byDay(cur.rows, chosen).map(d => ({ day: d.day, n: d.cases, over: capacity ? Math.max(0, d.cases - capacity) : null })) };
}
const few = (n: number, base: number | null) => n < ENOUGH || (base !== null && base < ENOUGH);
/** Everything the Decisions page shows for one topic in one window. */
export async function live(topicId: string, w: Window, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null }, select: { id: true, name: true, product: true, projectId: true } });
  if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user);
  await assertCapable(user, 'view_monitoring', { area: 'products', projectId: t.projectId, product: t.product, topicId: t.id }); await assertViewItem('topic', t.id, user);
  const p = await profileOf(topicId);
  const cur = await sum(topicId, w.from, w.to);
  const base = await baselineOf(topicId, p, w);
  const cuts = (p.cuts || {}) as Record<string, Cut>;
  const B = base?.total ?? null;
  const scoreRows = binRows(cuts.__score, cur.total.score, B?.score ?? null);
  const fields = (p.keyFields as string[]).map(f => {
    const c = cur.total.fields[f] || {}, b = B ? B.fields[f] || {} : null;
    const v = b ? psi(c, b) : null; const n = countIn(c), baseN = b && countIn(b);
    return { field: f, csi: v, n, baseN, verdict: verdict(v, few(n, baseN)), rows: binRows(cuts[f], c, b) };
  }).sort((a, b) => (b.csi ?? -1) - (a.csi ?? -1));
  const codes = Array.from(new Set([...Object.keys(cur.total.reasons), ...Object.keys(B?.reasons || {})]));
  const reasons = share(codes.map(c => ({ key: c, label: c === '(none)' ? 'No reason code' : c })), cur.total.reasons, B?.reasons ?? null)
    .sort((a, b) => b.cur - a.cur || (b.base ?? 0) - (a.base ?? 0));
  const scorePsi = B ? psi(cur.total.score, B.score) : null; const scoreN = countIn(cur.total.score), scoreBaseN = B && countIn(B.score);
  return {
    topic: t, window: { from: w.from.toISOString(), to: w.to.toISOString() },
    baseline: base ? { label: base.label, from: base.from, to: base.to, ...stats(base.total) } : null,
    current: stats(cur.total),
    series: hourly(cur.rows, w.from, w.to),
    score: { field: p.scoreField, psi: scorePsi, n: scoreN, baseN: scoreBaseN, verdict: verdict(scorePsi, few(scoreN, scoreBaseN)), rows: scoreRows },
    fields, reasons, limits: await limitRows(t, cur.total, w.baseline === 'expected' ? null : B), review: reviewLoad(p, cur, B), segments: await segmentRows(t, cur.rows, base?.rows ?? null, user),
    outcomes: await outcomeTable(topicId, p, w, cur.total, cuts),
    profile: { scoreField: p.scoreField, limitField: p.limitField, approveOutcomes: p.approveOutcomes, reviewOutcomes: p.reviewOutcomes || [], reviewCapacity: p.reviewCapacity ?? null, keyFields: p.keyFields, expectedBad: p.expectedBad,
      expected: p.expected ? { source: p.expected.source, name: p.expected.name, at: p.expected.at, n: p.expected.n } : null },
  };
}

/** One point per hour of the window, hours without decisions as 0 so the chart's time axis is even. */
function hourly(rows: any[], from: Date, to: Date) {
  const by = new Map(rows.map(r => [new Date(r.hour).getTime(), r]));
  const out = []; const start = floorHour(from).getTime();
  const step = (to.getTime() - start) / HOUR > 800 ? 24 * HOUR : HOUR;   // over a month: one point a day
  for (let t = start; t < to.getTime(); t += step) {
    let n = 0, ok = 0, ap = 0, ls = 0, ln = 0;
    for (let h = t; h < t + step; h += HOUR) { const r = by.get(h); if (r) { n += r.n; ok += r.n - r.errors; ap += r.approved; ls += r.limitSum; ln += r.limitN; } }
    out.push({ hour: new Date(t).toISOString(), n, approvalRate: rate(ap, ok), avgLimit: ln ? ls / ln : null });
  }
  return out;
}

async function outcomeTable(topicId: string, p: any, w: Window, cur: Rollup, cuts: Record<string, Cut>) {
  const got = await prisma.$queryRawUnsafe<any[]>(`SELECT COALESCE("scoreBin", '${MISSING}') AS bin, count(*)::int AS n, count(*) FILTER (WHERE bad)::int AS bad
    FROM decision_outcomes WHERE "topicId" = $1 AND "decidedAt" >= ($2::timestamptz AT TIME ZONE 'UTC') AND "decidedAt" < ($3::timestamptz AT TIME ZONE 'UTC') GROUP BY 1`, topicId, w.from, w.to);
  const by = new Map(got.map(g => [g.bin, g]));
  const exp = (p.expectedBad || {}) as { overall?: number; byBand?: Record<string, number> };
  const rows = binRows(cuts.__score, cur.score, null).map(r => {
    const g = by.get(r.key); const e = exp.byBand?.[r.key] ?? null;
    return { bin: r.key, label: r.label, decisions: r.cur, received: g?.n || 0, bad: g?.bad || 0, badRate: g?.n ? g.bad / g.n : null, expected: e };
  });
  const received = got.reduce((s, g) => s + g.n, 0), bad = got.reduce((s, g) => s + g.bad, 0);
  // expected overall: the given figure, else the band rates weighted by the outcomes received in each band
  const weighted = rows.every(r => !r.received || r.expected !== null) && received ? rows.reduce((s, r) => s + (r.received ? r.received * (r.expected || 0) : 0), 0) / received : null;
  return { received, bad, badRate: received ? bad / received : null, expected: exp.overall ?? weighted, rows };
}

/** Topics in scope that have live decisions or a monitoring profile, for the topic picker. */
export async function topics(projectIdOrSlug: string, user: AuthUser) {
  const ids = await projectScope(projectIdOrSlug, user);
  await assertCapable(user, 'view_monitoring', { area: 'products', projectId: ids.length === 1 ? ids[0] : undefined });
  const seen = await prisma.$queryRawUnsafe<any[]>(`SELECT t.id, t."projectId", t.name, t.product, sum(r.n)::int AS n, max(r.hour) AS last
    FROM topics t LEFT JOIN decision_rollups r ON r."topicId" = t.id AND r.hour >= (now() AT TIME ZONE 'UTC') - interval '30 days'
    WHERE t."projectId" = ANY($1) AND t."deletedAt" IS NULL GROUP BY t.id ORDER BY n DESC NULLS LAST, t.name`, ids);
  const may = await mayView('topic', seen, user);
  return seen.filter(s => may(s.id)).map(s => ({ id: s.id, name: s.name, product: s.product, decisions30d: s.n || 0, last: s.last ? new Date(s.last).toISOString() : null }));
}

// ---------------------------------------------------------------- settings
function capacityOf(v: unknown): number { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 1_000_000_000) throw new ValidationError('Manual reviews a day must be a whole number above 0'); return n; }
export async function setProfile(topicId: string, body: any, user: AuthUser) {
  const p = await profileOf(topicId); if (!p) throw new NotFoundError('Product');
  await assertEditItem('topic', topicId, user);
  const data: any = {};
  for (const k of ['scoreField', 'limitField']) if (body[k] !== undefined) data[k] = body[k] || null;
  if (Array.isArray(body.approveOutcomes)) data.approveOutcomes = body.approveOutcomes.map(String).filter(Boolean);
  // manual review is read from the outcomes that are counted already: nothing is counted again
  if (Array.isArray(body.reviewOutcomes)) data.reviewOutcomes = body.reviewOutcomes.map((x: unknown) => String(x).trim()).filter(Boolean).slice(0, 30);
  if (body.reviewCapacity !== undefined) data.reviewCapacity = body.reviewCapacity === null || body.reviewCapacity === '' ? null : capacityOf(body.reviewCapacity);
  if (Array.isArray(body.keyFields)) data.keyFields = body.keyFields.map(String).slice(0, 30);
  // against the row as it is now: another copy of the server may have taken a backtest since this one read the settings
  if (body.expectedBad !== undefined) data.expectedBad = savedRates((await prisma.decisionMonitorProfile.findUnique({ where: { topicId }, select: { expectedBad: true } }))?.expectedBad, body.expectedBad);
  const recount = ['scoreField', 'limitField', 'approveOutcomes', 'keyFields'].some(k => data[k] !== undefined && JSON.stringify(data[k]) !== JSON.stringify(p[k]));
  if (data.scoreField !== undefined || data.keyFields) {
    // new fields get cut points from a fresh sample; fields already watched keep theirs
    const sample = await sampleOf(topicId);
    const fresh = cutsFor(sample, data.scoreField ?? p.scoreField, data.keyFields ?? p.keyFields);
    const old = p.cuts || {};
    const keep: any = {};
    for (const f of data.keyFields ?? p.keyFields) keep[f] = old[f] || fresh[f];
    keep.__score = (data.scoreField === undefined || data.scoreField === p.scoreField) && old.__score ? old.__score : fresh.__score;
    data.cuts = keep;
  }
  await prisma.decisionMonitorProfile.update({ where: { topicId }, data });
  profiles.delete(topicId);
  const bands = !!data.cuts && JSON.stringify(data.cuts.__score) !== JSON.stringify(p.cuts?.__score);
  if (recount) await enqueue('monitor.rebuild', { topicId, days: 30, ...(bands && { bands }) });
  return { ok: true, recounting: recount };
}

/** The expectation baseline: the topic's test cases run now, or the latest backtest (bulk run) of the topic. A backtest of enough rows
 *  also sets the bands, and what was decided lately is counted again in them. */
export async function takeExpected(topicId: string, source: 'tests' | 'backtest', user: AuthUser) {
  const p = await profileOf(topicId); if (!p) throw new NotFoundError('Product');
  await assertEditItem('topic', topicId, user);
  const prof = toProfile(p); const r = emptyRollup(); let name: string | undefined; let set: { cuts?: Record<string, Cut>; expectedBad?: any } = {}, bands = false;
  if (source === 'backtest') {
    const run = await prisma.bulkRun.findFirst({ where: { targetType: 'topic', targetId: topicId, status: 'COMPLETED' }, orderBy: { createdAt: 'desc' } });
    if (!run) throw new ValidationError('This product has no finished backtest yet');
    name = run.name || run.id;
    const each = async (see: (x: { input: any; output: any; status: string }) => void) => {
      for (let skip = 0; ;) {
        const rows = await prisma.bulkRunRow.findMany({ where: { runId: run.id }, orderBy: { idx: 'asc' }, skip, take: 2000, select: { input: true, output: true, status: true } });
        rows.forEach(see); skip += rows.length; if (rows.length < 2000 || skip >= 200_000) break;
      }
    };
    const seen: Record<string, any[]> = {}; let n = 0; const add = (f: string, v: any) => (seen[f] ||= []).push(v);
    const past: { score: any; row: Record<string, any> }[] = [];
    await each(x => { if (x.status === 'ERROR') return; n++; const flat = flatten(inputOf(x.input)); for (const f of prof.keyFields) add(f, flat[f]); if (prof.scoreField) { const score = scoreOf(prof.scoreField, x.input, x.output); add('__score', score); past.push({ score, row: flat }); } });
    if (n >= ENOUGH) {
      const cuts = { ...prof.cuts }; const moved = Object.keys(seen).filter(f => { const c = cutFrom(seen[f]); if (!c || (c.kind === 'num' && !c.edges.length) || JSON.stringify(c) === JSON.stringify(cuts[f])) return false; cuts[f] = c; return true; });
      if (moved.length) {
        const old = prof.cuts.__score, rates = p.expectedBad?.byBand; bands = moved.includes('__score');
        set = { cuts, ...(bands && old && rates && { expectedBad: { ...p.expectedBad, byBand: carryRates(seen.__score, old, cuts.__score, rates) } }) }; prof.cuts = cuts;
      }
      // rows of the past that say who turned bad give the expected rates themselves, unless somebody typed them
      const flag = badField(past.map(x => x.row)); const typed = Object.keys(p.expectedBad?.byBand || {}).length > 0 && !p.expectedBad?.from;
      if (flag && prof.cuts.__score && !typed) set.expectedBad = { ...p.expectedBad, byBand: badRates(past.map(x => ({ score: x.score, bad: x.row[flag] })), prof.cuts.__score), from: flag };
    }
    await each(x => addDecision(r, prof, x.input, x.output, x.status === 'ERROR'));
  } else {
    const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, take: 5000, select: { input: true } });
    if (!cases.length) throw new ValidationError('This product has no test cases yet');
    const { runTopic } = await import('./topic-run.js');
    for (const c of cases) { try { addDecision(r, prof, c.input, (await runTopic(topicId, c.input)).output, false); } catch { addDecision(r, prof, c.input, null, true); } }
  }
  const expected = { source, name, at: new Date().toISOString(), n: r.n, rollup: r };
  await prisma.decisionMonitorProfile.update({ where: { topicId }, data: { expected: expected as any, ...(set as any) } });
  profiles.delete(topicId);
  if (set.cuts) await enqueue('monitor.rebuild', { topicId, days: 30, ...(bands && { bands }) });
  return { source, name, n: r.n, recounting: !!set.cuts, ...(set.expectedBad && { expectedBad: set.expectedBad }) };
}

// ---------------------------------------------------------------- outcomes
export interface OutcomeIn { decisionId: string; outcome: string; date?: string; bad?: boolean }

/** Outcomes fed back for decisions of one tenant. Unknown or other-tenant decision ids are reported, not stored; for a key with
 *  limits the same goes for decisions outside its projects, or not made by the APIs it may call; `topicId` = of this product only. */
export async function recordOutcomes(workspaceId: string, items: OutcomeIn[], key?: { projectIds?: string[]; specIds?: string[]; operationIds?: string[]; topicId?: string }) {
  if (!Array.isArray(items) || !items.length) throw new ValidationError('Send decisionId, outcome and date (or a list under "outcomes")');
  if (items.length > 1000) throw new ValidationError('At most 1,000 outcomes per call');
  const ids = items.map(i => String(i?.decisionId || '')).filter(Boolean);
  const all = await prisma.$queryRawUnsafe<any[]>(`SELECT e.id, e."requestId" AS req, e."createdAt" AS at, e.input, e.output, COALESCE(e.lineage->>'topicId', f."topicId") AS topic, p."workspaceId" AS ws, p.id AS project, e."operationId" AS op, o."specId" AS spec, e.lineage->>'call' AS call
    FROM executions e LEFT JOIN flows f ON f.id = e."flowId" LEFT JOIN projects p ON p.id = COALESCE(f."projectId", e."projectId") LEFT JOIN api_operations o ON o.id = e."operationId"
    WHERE e.id = ANY($1) OR e."requestId" = ANY($1)`, ids);
  const ex = key?.topicId ? all.filter(e => e.topic === key.topicId) : all;
  const byId = new Map<string, any>(); for (const e of ex) byId.set(e.id, e);
  const byReq = new Map<string, any>(); for (const e of ex) if (e.req && !e.call) byReq.set(e.req, e);   // the items of a batch share a request id: each is named by its own
  const byApi = !!(key?.specIds?.length || key?.operationIds?.length);
  const results: { decisionId: string; status: 'stored' | 'not_found' | 'invalid'; error?: string }[] = [];
  for (const it of items) {
    const id = String(it?.decisionId || '');
    const e = byId.get(id) || byReq.get(id);
    if (!id || it?.outcome === undefined || it?.outcome === null || String(it.outcome).trim() === '') { results.push({ decisionId: id, status: 'invalid', error: 'decisionId and outcome are required' }); continue; }
    const date = it.date ? new Date(it.date) : new Date();
    if (isNaN(date.getTime())) { results.push({ decisionId: id, status: 'invalid', error: 'date is not a date (use YYYY-MM-DD)' }); continue; }
    if (!e || e.ws !== workspaceId || !e.topic) { results.push({ decisionId: id, status: 'not_found' }); continue; }
    const p = await profileOf(e.topic);
    // an API lives in a project of its own at times: the flow's project or the product's, either one is the key's
    if ((byApi && !key!.specIds?.includes(e.spec) && !key!.operationIds?.includes(e.op)) || (key?.projectIds?.length && ![e.project, p?.projectId].some(x => key!.projectIds!.includes(x)))) { results.push({ decisionId: id, status: 'not_found' }); continue; }
    const cut = p?.cuts?.__score as Cut | undefined;
    const scoreBin = cut && p.scoreField ? binOf(cut, scoreOf(p.scoreField, e.input, e.output)) : null;
    const data = { topicId: e.topic, projectId: p?.projectId || '', outcome: String(it.outcome).slice(0, 60), bad: isBad(it.outcome, it.bad), outcomeDate: date, decidedAt: new Date(e.at), scoreBin };
    await prisma.decisionOutcome.upsert({ where: { executionId: e.id }, update: data, create: { executionId: e.id, ...data } });
    results.push({ decisionId: id, status: 'stored' });
  }
  return { stored: results.filter(r => r.status === 'stored').length, results };
}

/** The input fields of the latest decisions, those that name one case first: what a list of outcomes can be matched by. */
export async function inputFields(topicId: string, user: AuthUser) {
  await assertViewItem('topic', topicId, user); await assertEditItem('topic', topicId, user); // who may not see the product is not told its name
  const rows = await prisma.$queryRawUnsafe<any[]>(`SELECT e.input FROM executions e LEFT JOIN flows f ON f.id = e."flowId"
    WHERE COALESCE(e.lineage->>'topicId', f."topicId") = $1 AND e."targetType" = ANY($2) AND e.status = 'SUCCESS' ORDER BY e."createdAt" DESC LIMIT 50`, topicId, LIVE_TARGETS);
  const names = Array.from(new Set(rows.flatMap(r => Object.keys(flatten(inputOf(r.input))))));
  return { fields: [...names.filter(isIdentifier), ...names.filter(k => !isIdentifier(k))] };
}
/** The latest live decision of a product for each value of one input field. */
async function decisionsBy(topicId: string, field: string, values: string[]): Promise<Map<string, string>> {
  const rows = await prisma.$queryRawUnsafe<any[]>(`SELECT DISTINCT ON (x.v) x.v, x.id FROM (
      SELECT e.id, e."createdAt" AS at, btrim(COALESCE(b.sent #>> $3::text[], b.sent ->> $4::text)) AS v
      FROM executions e LEFT JOIN flows f ON f.id = e."flowId"
        CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(e.input->'body') = 'object' AND (e.input->'query' IS NOT NULL OR e.input->'params' IS NOT NULL) THEN e.input->'body' ELSE e.input END AS sent) b
      WHERE COALESCE(e.lineage->>'topicId', f."topicId") = $1 AND e."targetType" = ANY($2) AND e.status = 'SUCCESS') x
    WHERE x.v = ANY($5::text[]) ORDER BY x.v, x.at DESC, x.id DESC`, topicId, LIVE_TARGETS, field.split('.'), field, values);
  return new Map(rows.map(r => [r.v, r.id]));
}
const UPLOAD_MAX = 10_000;
/** Outcomes a person brings for one product: a file, or a list. A line whose word is not known as good or bad is named, never counted as good. */
export async function uploadOutcomes(topicId: string, body: { base64?: string; fileName?: string; outcomes?: any[]; matchBy?: string }, user: AuthUser) {
  await assertEditItem('topic', topicId, user);
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null }, select: { projectId: true } }); if (!t) throw new NotFoundError('Product');
  const ws = (await prisma.project.findUnique({ where: { id: t.projectId }, select: { workspaceId: true } }))!.workspaceId;
  const by = typeof body.matchBy === 'string' ? body.matchBy.trim() : ''; const { workbookText, isWorkbook, dateOf } = await import('./migrate/excel.js'); let lines: OutcomeLine[];
  if (Array.isArray(body.outcomes)) lines = body.outcomes.map((o, i) => outcomeLine(i + 1, o?.decisionId ?? (by ? o?.[by] : undefined), o?.outcome, o?.bad, o?.date));
  else {
    if (typeof body.base64 !== 'string' || !body.base64) throw new ValidationError('Choose a file');
    const buf = Buffer.from(body.base64, 'base64'); if (!isWorkbook(buf, body.fileName)) throw new ValidationError('The file is neither an Excel workbook nor a CSV file');
    const { workbook } = JSON.parse(await workbookText(buf, body.fileName)) as { workbook: { rows: any[][]; hidden?: boolean }[] };
    lines = outcomeLines((workbook.find(s => !s.hidden) || workbook[0])?.rows || [], by);
  }
  if (!lines.length) throw new ValidationError('No outcome was found'); if (lines.length > UPLOAD_MAX) throw new ValidationError(`There are ${lines.length} outcomes. Send at most ${UPLOAD_MAX.toLocaleString('en-US')} at a time`);
  const read = lines.filter(l => !l.why); const ids = by && read.length ? await decisionsBy(topicId, by, Array.from(new Set(read.map(l => l.key)))) : null;
  const problems = lines.filter(l => l.why).map(l => ({ row: l.row, key: l.key, why: l.why! })); const unreadable = problems.length; let stored = 0, wrong = 0;
  const lost = (l: OutcomeLine) => problems.push({ row: l.row, key: l.key, why: 'No decision found' }); const send: { l: OutcomeLine; id: string }[] = [];
  for (const l of read) { const id = ids ? ids.get(l.key) : l.key; if (id) send.push({ l, id }); else lost(l); }
  for (let i = 0; i < send.length; i += 1000) {
    const part = send.slice(i, i + 1000);
    const { results } = await recordOutcomes(ws, part.map(({ l, id }) => ({ decisionId: id, outcome: l.outcome, bad: l.bad, date: l.date && (dateOf(l.date) || l.date) })), { topicId });
    results.forEach((x, j) => { const { l } = part[j]; if (x.status === 'stored') stored++; else if (x.status === 'not_found') lost(l); else { wrong++; problems.push({ row: l.row, key: l.key, why: l.date ? `"${l.date}" is not a date` : x.error || 'Cannot be read' }); } });
  }
  await (await import('../services/governance.service.js')).audit(t.projectId, user, 'outcomes.upload', 'topic', topicId, { file: body.fileName || null, outcomes: lines.length, stored });
  return { rows: lines.length, stored, notFound: problems.length - unreadable - wrong, unreadable: unreadable + wrong, problems: problems.sort((a, b) => a.row - b.row).slice(0, 200) };
}

// ---------------------------------------------------------------- alerts
export const DECISION_METRICS: Record<string, { label: string; unit: string }> = {
  decision_psi: { label: 'Score PSI', unit: '' },
  decision_csi: { label: 'Highest input CSI', unit: '' },
  decision_approval_shift: { label: 'Approval rate change', unit: 'points' },
  decision_volume_change: { label: 'Volume change', unit: '%' },
  decision_limit_change: { label: 'Average limit change', unit: '%' },
  decision_bad_rate_gap: { label: 'Bad rate gap to expected', unit: 'points' },
  decision_limit_breaches: { label: 'Limits broken', unit: 'decisions' },
  decision_review_load: { label: 'Manual reviews today against the daily capacity', unit: '%' },
};

const BAD_DAYS = 90;     // outcomes come long after the decision: the bad rate is read over these days, whatever the window of the alert
/** Value of a decision alert over its window against its baseline, with the link to the decisions behind it. `noData`: too little to say anything, so nothing is cleared either. */
export async function measureDecision(rule: any): Promise<{ value: number; message: string; details?: any; noData?: boolean }> {
  const topicId = rule.target;
  const t = topicId ? await prisma.topic.findUnique({ where: { id: topicId }, select: { id: true, name: true, product: true, projectId: true } }) : null;
  if (!t) return { value: 0, message: 'Product not found' };
  const cfg = (rule.config || {}) as { baseline?: BaselineMode; minDecisions?: number; limitId?: string };
  // whole hours inside the window (rollups are hourly): the last hour at 16:05 is 16:00–16:05, never 15:00–16:05
  // a broken limit counts from the start of the first hour, or one just before the hour would never be seen
  const late = rule.metric === 'decision_bad_rate_gap', broken = rule.metric === 'decision_limit_breaches', load = rule.metric === 'decision_review_load';
  const to = new Date(); const start = to.getTime() - (late ? BAD_DAYS * 1440 : Math.max(60, rule.windowMin)) * 60_000; const from = load ? dayStart(to) : new Date((broken ? Math.floor(start / HOUR) : Math.ceil(start / HOUR)) * HOUR);
  const p = await profileOf(topicId);
  const cur = (await sum(topicId, from, to)).total;
  const minN = cfg.minDecisions ?? 30;
  const details = { topicId, topic: t.name, projectId: t.projectId, from: floorHour(from).toISOString(), to: to.toISOString(),
    // the page opens with the alert's own comparison: expected, or the 7 days before the window
    href: `/p/${t.projectId}/monitor/decisions?topic=${topicId}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}` + (cfg.baseline === 'expected' ? '&baseline=expected'
      : `&baseline=custom&base_from=${encodeURIComponent(new Date(from.getTime() - 7 * 86400_000).toISOString())}&base_to=${encodeURIComponent(from.toISOString())}`) + (late ? '&tab=outcomes' : ''),
    explore: `/p/${t.projectId}/monitor/explore?from=${encodeURIComponent(floorHour(from).toISOString())}&to=${encodeURIComponent(to.toISOString())}&f=${encodeURIComponent(JSON.stringify({ topic: [t.name] }))}` } as any;
  const what = `${t.product || t.name}`;
  if (broken) {      // one is enough: no baseline, and no smallest number of decisions
    const n = cur.limits[cfg.limitId || ANY_LIMIT] || 0; const one = cfg.limitId ? await prisma.decisionLimit.findUnique({ where: { id: cfg.limitId }, select: { live: true } }) : null;
    return { value: n, message: `${what}: ${n} of ${cur.n} decision${cur.n === 1 ? '' : 's'} broke ${cfg.limitId ? `the limit "${(one?.live as any)?.name || cfg.limitId}"` : 'a limit'}`, details: { ...details, n: cur.n, ...(cfg.limitId && { limitId: cfg.limitId }) } };
  }
  if (load) {        // today so far, whatever the window of the alert
    const capacity = p.reviewCapacity as number | null | undefined; if (!capacity) return { value: 0, message: 'How many manual reviews a day are possible is not set', details, noData: true };
    const n = reviewCount(cur.outcomes, p.reviewOutcomes || []); return { value: (n / capacity) * 100, message: `${what}: ${n} for manual review today, ${capacity} a day are possible`, details: { ...details, n: cur.n } };
  }
  if (late) {
    const o = await outcomeTable(topicId, p, { from, to, baseline: 'previous' }, cur, p.cuts || {});
    if (o.received < minN) return { value: 0, message: `${o.received} outcomes in ${BAD_DAYS} days (needs ${minN})`, details, noData: true };
    if (o.badRate === null || o.expected === null) return { value: 0, message: 'No expected bad rate yet', details, noData: true };
    const gap = (o.badRate - o.expected) * 100;
    return { value: gap, message: `${what}: bad rate ${(o.badRate * 100).toFixed(1)}% on ${o.received} outcomes, expected ${(o.expected * 100).toFixed(1)}%`, details };
  }
  if (cur.n < minN) return { value: 0, message: `${cur.n} decisions in the window (needs ${minN})`, details, noData: true };
  const bl = cfg.baseline === 'expected'
    ? await baselineOf(topicId, p, { from, to, baseline: 'expected' })
    : { total: (await sum(topicId, new Date(from.getTime() - 7 * 86400_000), floorHour(from))).total, label: 'the 7 days before' };
  if (!bl || bl.total.n < minN) return { value: 0, message: `Baseline has ${bl?.total.n ?? 0} decisions (needs ${minN})`, details, noData: true };
  const label = bl.label === 'the 7 days before' ? 'the 7 days before' : bl.label.toLowerCase();
  if (rule.metric === 'decision_psi') {
    const v = psi(cur.score, bl.total.score) ?? 0;
    return { value: v, message: `${what}: score PSI ${v.toFixed(3)} against ${label} (${cur.n} decisions)`, details: { ...details, field: p.scoreField } };
  }
  if (rule.metric === 'decision_csi') {
    let worst = 0, field = '';
    for (const f of p.keyFields as string[]) { const v = psi(cur.fields[f] || {}, bl.total.fields[f] || {}) ?? 0; if (v > worst) { worst = v; field = f; } }
    return { value: worst, message: `${what}: ${field || 'no field'} CSI ${worst.toFixed(3)} against ${label}`, details: { ...details, field } };
  }
  const a = stats(cur), b = stats(bl.total);
  if (rule.metric === 'decision_approval_shift') {
    if (a.approvalRate === null || b.approvalRate === null) return { value: 0, message: 'No approvals counted', details, noData: true };
    const d = (a.approvalRate - b.approvalRate) * 100;
    return { value: Math.abs(d), message: `${what}: approval rate ${(a.approvalRate * 100).toFixed(1)}% against ${(b.approvalRate * 100).toFixed(1)}% in ${label} (${d >= 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(1)} points)`, details };
  }
  if (rule.metric === 'decision_limit_change') {
    if (!a.avgLimit || !b.avgLimit) return { value: 0, message: 'No limits counted', details, noData: true };
    const d = ((a.avgLimit - b.avgLimit) / b.avgLimit) * 100;
    return { value: Math.abs(d), message: `${what}: average limit ${Math.round(a.avgLimit).toLocaleString('en-US')} against ${Math.round(b.avgLimit).toLocaleString('en-US')} (${d >= 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(1)}%)`, details };
  }
  if (rule.metric === 'decision_volume_change') {
    const hours = Math.max(1 / 60, (to.getTime() - from.getTime()) / HOUR);
    const perHourNow = cur.n / hours, perHourBase = bl.total.n / (7 * 24);
    if (!perHourBase || cfg.baseline === 'expected') return { value: 0, message: 'No earlier volume', details, noData: true };
    const d = ((perHourNow - perHourBase) / perHourBase) * 100;
    return { value: Math.abs(d), message: `${what}: ${Math.round(perHourNow)} decisions an hour against ${Math.round(perHourBase)} (${d >= 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(0)}%)`, details };
  }
  return { value: 0, message: 'unknown metric', details };
}

/** An alert that fired or resolved: in-app inbox for the tenant, the alert's own webhook, and the tenant's webhooks for monitoring.alert. */
export async function notify(rule: any, status: 'firing' | 'resolved', m: { value: number; message: string; details?: any }) {
  const proj = await prisma.project.findUnique({ where: { id: rule.projectId }, select: { workspaceId: true } });
  if (!proj) return;
  const title = status === 'firing' ? `Alert: ${rule.name}` : `Resolved: ${rule.name}`;
  await prisma.monitorNotification.create({ data: { workspaceId: proj.workspaceId, title, body: m.message, href: m.details?.href || null } });
  const payload = { event: `alert.${status}`, alert: rule.name, metric: rule.metric, threshold: rule.threshold, value: m.value, message: m.message, decisions: m.details?.href, details: m.details };
  for (const ch of (rule.channels as any[]) || []) if (ch.kind === 'webhook' && ch.url) await outbox('webhook', ch.url, payload);
  const { dispatch } = await import('../services/webhooks.service.js');
  dispatch('monitoring.alert', payload, { workspaceId: proj.workspaceId });
}

export async function inbox(user: AuthUser) {
  const ws = (user as any).tenant?.id; if (!ws) return { items: [], unread: 0 };
  if (!(await import('../services/access.service.js').then(a => a.capable(user, 'view_monitoring', { area: 'products', workspaceId: ws } as any))).allowed) return { items: [], unread: 0 };
  const all = await prisma.monitorNotification.findMany({ where: { workspaceId: ws }, orderBy: { createdAt: 'desc' }, take: 200 });
  // a note is for whoever may open the page it leads to: the project, the decisions of a product (?topic=), a dashboard, a release unit (?unit=)
  const part = (re: RegExp) => { const of = (i: { href: string | null }) => re.exec(i.href || '')?.[1]; return [of, Array.from(new Set(all.map(of).filter(Boolean))) as string[]] as const; };
  const [project, projects] = part(/^\/p\/([^/?#]+)/), [topic, topicIds] = part(/[?&]topic=([^&#]+)/), [board, boards] = part(/^\/p\/[^/]+\/dashboards\/([^/?#]+)/);
  const open = new Set((await Promise.all(projects.map(p => assertProjectAccess(p, user).then(() => p, () => '')))).filter(Boolean));
  const may = await mayViewIds('topic', topicIds, user); const boardsOpen = await (await import('./dashboards.js')).openTo(boards, user);
  const [unit] = part(/^\/p\/[^/?#]+\/units\?unit=([^&#]+)/); const { unitsOpenTo } = await import('./units.js');
  const unitsOpen = new Map(await Promise.all(Array.from(open, async p => [p, await unitsOpenTo(p, Array.from(new Set(all.filter(i => project(i) === p && unit(i)).map(i => decodeURIComponent(unit(i)!)))), user)] as const)));
  const items = all.filter(i => (!project(i) || open.has(project(i)!)) && (!topic(i) || may(topic(i))) && (!board(i) || boardsOpen.has(board(i)!)) && (!unit(i) || !!unitsOpen.get(project(i)!)?.has(decodeURIComponent(unit(i)!)))).slice(0, 50)
    .map(i => (board(i) && !boardsOpen.get(board(i)!)!.figures ? { ...i, body: 'Open the dashboard to see its figures' } : i));
  return { unread: items.filter(i => !i.readBy.includes(user.email)).length,
    items: items.map(i => ({ id: i.id, title: i.title, body: i.body, href: i.href, at: i.createdAt.toISOString(), read: i.readBy.includes(user.email) })) };
}
export async function markRead(user: AuthUser, id?: string) {
  const ws = (user as any).tenant?.id; if (!ws) return { ok: true };
  const rows = await prisma.monitorNotification.findMany({ where: { workspaceId: ws, ...(id ? { id } : {}), NOT: { readBy: { has: user.email } } }, select: { id: true } });
  for (const r of rows) await prisma.monitorNotification.update({ where: { id: r.id }, data: { readBy: { push: user.email } } });
  return { ok: true, marked: rows.length };
}

/** The smallest number of decisions (of outcomes, for the bad rate) an alert speaks on. */
export function leastOf(v: unknown): number { const n = Number(v); if (!Number.isInteger(n) || n < 1 || n > 1_000_000_000) throw new ValidationError('The smallest number must be a whole number above 0'); return n; }

export async function addAlert(body: any, user: AuthUser) {
  if (!DECISION_METRICS[body.metric]) throw new ValidationError('Choose what to watch');
  const t = await prisma.topic.findFirst({ where: { id: String(body.topicId || ''), deletedAt: null } });
  if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user);
  const ws = (await prisma.project.findUnique({ where: { id: t.projectId }, select: { workspaceId: true } }))!.workspaceId;
  const { integrationProject } = await import('./scope.js');
  const hub = await integrationProject(ws);
  await assertEdit(hub.id, user, 'integration');
  const threshold = Number(body.threshold);
  if (!Number.isFinite(threshold) || threshold <= 0) throw new ValidationError('Threshold must be a number above 0');
  const m = DECISION_METRICS[body.metric]; const broken = body.metric === 'decision_limit_breaches';
  const limit = broken && body.limitId ? await prisma.decisionLimit.findFirst({ where: { id: String(body.limitId), projectId: t.projectId, deletedAt: null, OR: [{ topicId: null }, { topicId: t.id }] }, select: { id: true, draft: true, live: true } }) : null; if (broken && body.limitId && !limit) throw new NotFoundError('Limit');
  const name = broken ? `${t.product || t.name}: ${limit ? `limit "${((limit.live || limit.draft) as any)?.name}"` : 'a limit'} broken by ${threshold} decision${threshold === 1 ? '' : 's'} or more`
    : `${t.product || t.name}: ${m.label} over ${threshold}${m.unit === '%' ? '%' : m.unit ? ` ${m.unit}` : ''}`;
  return prisma.alertRule.create({ data: { name, metric: body.metric, threshold, windowMin: Number(body.windowMin) || 60, target: t.id, projectId: hub.id,
    config: { baseline: body.baseline === 'expected' ? 'expected' : 'previous', minDecisions: broken || body.metric === 'decision_review_load' ? 1 : Number(body.minDecisions) ? leastOf(body.minDecisions) : 30, ...(limit && { limitId: limit.id }) }, channels: body.channels || [] } });
}
