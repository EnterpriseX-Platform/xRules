// Decision monitoring after go-live: per topic, live decisions against a baseline.
// Live calls already store an execution each; a background tick folds new executions into hourly rollups
// (decision_rollups), so pages and alerts read at most a few thousand small rows, never the raw executions.
//   volume · approval rate · average limit · reason codes · score distribution with PSI · CSI per key input field
//   · bad rate against expected once outcomes come back (POST /{tenant}/v1/outcomes).
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import { assertViewItem, mayView, mayViewIds } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { projectScope } from './scope.js';
import { assertCapable } from '../services/access.service.js';
import { registerHandler, enqueue, outbox } from './queue.js';
import {
  type Bins, type Cut, type Profile, type Rollup, emptyRollup, addDecision, mergeRollup, cutFrom, binOf, binLabels,
  flatten, inputOf, answer, scoreOf, num, psi, verdict, pickKeyFields, isBad, MISSING, OTHER,
} from './drift.js';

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
type Row = { id: string; at: Date; status: string; input: any; output: any; topic: string | null };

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
    addDecision(a.r, toProfile(p), e.input, e.output, e.status !== 'SUCCESS');
  }
  for (const a of acc.values()) {
    await prisma.$transaction(async tx => {
      // lock the hour's row so two writers never lose each other's counts
      await tx.$executeRawUnsafe(`INSERT INTO decision_rollups (id, "topicId", "projectId", hour, "updatedAt") VALUES ($1, $2, $3, ($4::timestamptz AT TIME ZONE 'UTC'), now()) ON CONFLICT ("topicId", hour) DO NOTHING`,
        `dr${a.topicId.slice(-12)}${a.hour.getTime().toString(36)}`, a.topicId, a.projectId, a.hour);
      const cur = (await tx.$queryRawUnsafe<any[]>(`SELECT * FROM decision_rollups WHERE "topicId" = $1 AND hour = ($2::timestamptz AT TIME ZONE 'UTC') FOR UPDATE`, a.topicId, a.hour))[0];
      const m = mergeRollup({ n: cur.n, errors: cur.errors, approved: cur.approved, limitSum: Number(cur.limitSum), limitN: cur.limitN, outcomes: cur.outcomes || {}, reasons: cur.reasons || {}, score: cur.score || {}, fields: cur.fields || {} }, a.r);
      await tx.decisionRollup.update({ where: { id: cur.id }, data: { n: m.n, errors: m.errors, approved: m.approved, limitSum: m.limitSum, limitN: m.limitN, outcomes: m.outcomes, reasons: m.reasons, score: m.score, fields: m.fields as any } });
    });
  }
  return acc.size;
}

const SELECT_ROWS = `SELECT e.id, e."createdAt" AS at, e.status, e.input, e.output, COALESCE(e.lineage->>'topicId', f."topicId") AS topic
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
 *  (retention.ts), so those hours keep their counts and lose only what was sorted by the old cut points: score and fields. */
export async function rebuild(topicId: string, days = 30) {
  const wmRow = await prisma.systemSetting.findUnique({ where: { key: WM_KEY } });
  const until = wmRow ? new Date((wmRow.value as any).at) : new Date();
  const from = floorHour(new Date(Date.now() - days * 86400_000));
  await prisma.decisionRollup.deleteMany({ where: { topicId, hour: { gte: from } } });
  await prisma.decisionRollup.updateMany({ where: { topicId, hour: { lt: from } }, data: { score: {}, fields: {} } });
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
  return { rebuilt: n };
}

registerHandler('monitor.rollup', async () => { await rollupTick(); });
registerHandler('monitor.rebuild', async p => { await rebuild(p.topicId, p.days || 30); });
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

async function baselineOf(topicId: string, p: any, w: Window): Promise<{ total: Rollup; label: string; from?: string; to?: string } | null> {
  if (w.baseline === 'expected') {
    const e = p.expected as any; if (!e?.rollup) return null;
    return { total: mergeRollup(emptyRollup(), e.rollup), label: e.source === 'backtest' ? `Expected from backtest "${e.name || ''}"` : 'Expected from the test cases' };
  }
  let from = w.baseFrom, to = w.baseTo;
  if (w.baseline !== 'custom' || !from || !to) { const len = w.to.getTime() - w.from.getTime(); to = new Date(w.from); from = new Date(w.from.getTime() - len); }
  const s = await sum(topicId, from, to);
  return { total: s.total, label: 'Earlier period', from: from.toISOString(), to: to.toISOString() };
}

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
    const v = b ? psi(c, b) : null;
    return { field: f, csi: v, verdict: verdict(v), rows: binRows(cuts[f], c, b) };
  }).sort((a, b) => (b.csi ?? -1) - (a.csi ?? -1));
  const codes = Array.from(new Set([...Object.keys(cur.total.reasons), ...Object.keys(B?.reasons || {})]));
  const reasons = share(codes.map(c => ({ key: c, label: c === '(none)' ? 'No reason code' : c })), cur.total.reasons, B?.reasons ?? null)
    .sort((a, b) => b.cur - a.cur || (b.base ?? 0) - (a.base ?? 0));
  const scorePsi = B ? psi(cur.total.score, B.score) : null;
  return {
    topic: t, window: { from: w.from.toISOString(), to: w.to.toISOString() },
    baseline: base ? { label: base.label, from: base.from, to: base.to, ...stats(base.total) } : null,
    current: stats(cur.total),
    series: hourly(cur.rows, w.from, w.to),
    score: { field: p.scoreField, psi: scorePsi, verdict: verdict(scorePsi), rows: scoreRows },
    fields, reasons,
    outcomes: await outcomeTable(topicId, p, w, cur.total, cuts),
    profile: { scoreField: p.scoreField, limitField: p.limitField, approveOutcomes: p.approveOutcomes, keyFields: p.keyFields, expectedBad: p.expectedBad,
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
export async function setProfile(topicId: string, body: any, user: AuthUser) {
  const p = await profileOf(topicId); if (!p) throw new NotFoundError('Product');
  await assertEditItem('topic', topicId, user);
  const data: any = {};
  for (const k of ['scoreField', 'limitField']) if (body[k] !== undefined) data[k] = body[k] || null;
  if (Array.isArray(body.approveOutcomes)) data.approveOutcomes = body.approveOutcomes.map(String).filter(Boolean);
  if (Array.isArray(body.keyFields)) data.keyFields = body.keyFields.map(String).slice(0, 30);
  if (body.expectedBad !== undefined) data.expectedBad = body.expectedBad;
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
  if (recount) await enqueue('monitor.rebuild', { topicId, days: 30 });
  return { ok: true, recounting: recount };
}

/** The expectation baseline: the topic's test cases run now, or the latest backtest (bulk run) of the topic. */
export async function takeExpected(topicId: string, source: 'tests' | 'backtest', user: AuthUser) {
  const p = await profileOf(topicId); if (!p) throw new NotFoundError('Product');
  await assertEditItem('topic', topicId, user);
  const prof = toProfile(p); const r = emptyRollup(); let name: string | undefined;
  if (source === 'backtest') {
    const run = await prisma.bulkRun.findFirst({ where: { targetType: 'topic', targetId: topicId, status: 'COMPLETED' }, orderBy: { createdAt: 'desc' } });
    if (!run) throw new ValidationError('This product has no finished backtest yet');
    name = run.name || run.id;
    let skip = 0;
    for (;;) {
      const rows = await prisma.bulkRunRow.findMany({ where: { runId: run.id }, orderBy: { idx: 'asc' }, skip, take: 2000, select: { input: true, output: true, status: true } });
      for (const x of rows) addDecision(r, prof, x.input, x.output, x.status === 'ERROR');
      skip += rows.length; if (rows.length < 2000 || skip >= 200_000) break;
    }
  } else {
    const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, take: 5000, select: { input: true } });
    if (!cases.length) throw new ValidationError('This product has no test cases yet');
    const { runTopic } = await import('./topic-run.js');
    for (const c of cases) { try { addDecision(r, prof, c.input, (await runTopic(topicId, c.input)).output, false); } catch { addDecision(r, prof, c.input, null, true); } }
  }
  const expected = { source, name, at: new Date().toISOString(), n: r.n, rollup: r };
  await prisma.decisionMonitorProfile.update({ where: { topicId }, data: { expected: expected as any } });
  profiles.delete(topicId);
  return { source, name, n: r.n };
}

// ---------------------------------------------------------------- outcomes
export interface OutcomeIn { decisionId: string; outcome: string; date?: string; bad?: boolean }

/** Outcomes fed back for decisions of one tenant. Unknown or other-tenant decision ids are reported, not stored; for a key with
 *  limits the same goes for decisions outside its projects, or not made by the APIs it may call. */
export async function recordOutcomes(workspaceId: string, items: OutcomeIn[], key?: { projectIds?: string[]; specIds?: string[]; operationIds?: string[] }) {
  if (!Array.isArray(items) || !items.length) throw new ValidationError('Send decisionId, outcome and date (or a list under "outcomes")');
  if (items.length > 1000) throw new ValidationError('At most 1,000 outcomes per call');
  const ids = items.map(i => String(i?.decisionId || '')).filter(Boolean);
  const ex = await prisma.$queryRawUnsafe<any[]>(`SELECT e.id, e."requestId" AS req, e."createdAt" AS at, e.input, e.output, COALESCE(e.lineage->>'topicId', f."topicId") AS topic, p."workspaceId" AS ws, p.id AS project, e."operationId" AS op, o."specId" AS spec, e.lineage->>'call' AS call
    FROM executions e LEFT JOIN flows f ON f.id = e."flowId" LEFT JOIN projects p ON p.id = COALESCE(f."projectId", e."projectId") LEFT JOIN api_operations o ON o.id = e."operationId"
    WHERE e.id = ANY($1) OR e."requestId" = ANY($1)`, ids);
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

// ---------------------------------------------------------------- alerts
export const DECISION_METRICS: Record<string, { label: string; unit: string }> = {
  decision_psi: { label: 'Score PSI', unit: '' },
  decision_csi: { label: 'Highest input CSI', unit: '' },
  decision_approval_shift: { label: 'Approval rate change', unit: 'points' },
  decision_volume_change: { label: 'Volume change', unit: '%' },
  decision_limit_change: { label: 'Average limit change', unit: '%' },
  decision_bad_rate_gap: { label: 'Bad rate gap to expected', unit: 'points' },
};

/** Value of a decision alert over its window against its baseline, with the link to the decisions behind it. */
export async function measureDecision(rule: any): Promise<{ value: number; message: string; details?: any }> {
  const topicId = rule.target;
  const t = topicId ? await prisma.topic.findUnique({ where: { id: topicId }, select: { id: true, name: true, product: true, projectId: true } }) : null;
  if (!t) return { value: 0, message: 'Product not found' };
  const cfg = (rule.config || {}) as { baseline?: BaselineMode; minDecisions?: number };
  // whole hours inside the window (rollups are hourly): the last hour at 16:05 is 16:00–16:05, never 15:00–16:05
  const to = new Date(); const start = to.getTime() - Math.max(60, rule.windowMin) * 60_000; const from = new Date(Math.ceil(start / HOUR) * HOUR);
  const p = await profileOf(topicId);
  const cur = (await sum(topicId, from, to)).total;
  const minN = cfg.minDecisions ?? 30;
  const details = { topicId, topic: t.name, projectId: t.projectId, from: floorHour(from).toISOString(), to: to.toISOString(),
    // the page opens with the alert's own comparison: expected, or the 7 days before the window
    href: `/p/${t.projectId}/monitor/decisions?topic=${topicId}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}` + (cfg.baseline === 'expected' ? '&baseline=expected'
      : `&baseline=custom&base_from=${encodeURIComponent(new Date(from.getTime() - 7 * 86400_000).toISOString())}&base_to=${encodeURIComponent(from.toISOString())}`),
    explore: `/p/${t.projectId}/monitor/explore?from=${encodeURIComponent(floorHour(from).toISOString())}&to=${encodeURIComponent(to.toISOString())}&f=${encodeURIComponent(JSON.stringify({ topic: [t.name] }))}` } as any;
  if (cur.n < minN) return { value: 0, message: `${cur.n} decisions in the window (needs ${minN})`, details };
  const bl = cfg.baseline === 'expected'
    ? await baselineOf(topicId, p, { from, to, baseline: 'expected' })
    : { total: (await sum(topicId, new Date(from.getTime() - 7 * 86400_000), floorHour(from))).total, label: 'the 7 days before' };
  const what = `${t.product || t.name}`;
  if (rule.metric === 'decision_bad_rate_gap') {
    const o = await outcomeTable(topicId, p, { from: new Date(to.getTime() - 90 * 86400_000), to, baseline: 'previous' }, cur, p.cuts || {});
    if (o.badRate === null || o.expected === null) return { value: 0, message: 'No outcomes or no expected bad rate yet', details };
    const gap = (o.badRate - o.expected) * 100;
    return { value: gap, message: `${what}: bad rate ${(o.badRate * 100).toFixed(1)}% on ${o.received} outcomes, expected ${(o.expected * 100).toFixed(1)}%`, details };
  }
  if (!bl || bl.total.n < minN) return { value: 0, message: `Baseline has ${bl?.total.n ?? 0} decisions (needs ${minN})`, details };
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
    if (a.approvalRate === null || b.approvalRate === null) return { value: 0, message: 'No approvals counted', details };
    const d = (a.approvalRate - b.approvalRate) * 100;
    return { value: Math.abs(d), message: `${what}: approval rate ${(a.approvalRate * 100).toFixed(1)}% against ${(b.approvalRate * 100).toFixed(1)}% in ${label} (${d >= 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(1)} points)`, details };
  }
  if (rule.metric === 'decision_limit_change') {
    if (!a.avgLimit || !b.avgLimit) return { value: 0, message: 'No limits counted', details };
    const d = ((a.avgLimit - b.avgLimit) / b.avgLimit) * 100;
    return { value: Math.abs(d), message: `${what}: average limit ${Math.round(a.avgLimit).toLocaleString('en-US')} against ${Math.round(b.avgLimit).toLocaleString('en-US')} (${d >= 0 ? 'up' : 'down'} ${Math.abs(d).toFixed(1)}%)`, details };
  }
  if (rule.metric === 'decision_volume_change') {
    const hours = Math.max(1 / 60, (to.getTime() - from.getTime()) / HOUR);
    const perHourNow = cur.n / hours, perHourBase = bl.total.n / (7 * 24);
    if (!perHourBase || cfg.baseline === 'expected') return { value: 0, message: 'No earlier volume', details };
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
  // a note is for whoever may open the page it leads to: the project, the decisions of a product (?topic=), a dashboard
  const part = (re: RegExp) => { const of = (i: { href: string | null }) => re.exec(i.href || '')?.[1]; return [of, Array.from(new Set(all.map(of).filter(Boolean))) as string[]] as const; };
  const [project, projects] = part(/^\/p\/([^/?#]+)/), [topic, topicIds] = part(/[?&]topic=([^&#]+)/), [board, boards] = part(/^\/p\/[^/]+\/dashboards\/([^/?#]+)/);
  const open = new Set((await Promise.all(projects.map(p => assertProjectAccess(p, user).then(() => p, () => '')))).filter(Boolean));
  const may = await mayViewIds('topic', topicIds, user); const boardsOpen = await (await import('./dashboards.js')).openTo(boards, user);
  const items = all.filter(i => (!project(i) || open.has(project(i)!)) && (!topic(i) || may(topic(i))) && (!board(i) || boardsOpen.has(board(i)!))).slice(0, 50)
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
  const m = DECISION_METRICS[body.metric];
  const name = `${t.product || t.name}: ${m.label} over ${threshold}${m.unit === '%' ? '%' : m.unit ? ` ${m.unit}` : ''}`;
  return prisma.alertRule.create({ data: { name, metric: body.metric, threshold, windowMin: Number(body.windowMin) || 60, target: t.id, projectId: hub.id,
    config: { baseline: body.baseline === 'expected' ? 'expected' : 'previous', minDecisions: Number(body.minDecisions) || 30 }, channels: body.channels || [] } });
}
