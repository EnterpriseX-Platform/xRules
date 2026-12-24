// Champion / challenger on a topic. The champion is the topic as it is; a challenger is a copy of some of its
// decisions with changes. Backtests run both sides on cases; a live split sends a share of calls to the challenger
// (sticky by a key, see services/split.ts) and records which side answered. Promoting the challenger, changing the
// split and rolling back all go through approval by someone other than the requester. Asking for any of it needs the right to
// edit the product; what an approval puts live is written on behalf of the requester, without asking again.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEditItem, assertProjectAccess } from '../services/_access.js';
import { assertViewItem, mayViewIds } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { makes, runTopic, topicSettings } from './topic-run.js';
import { assertReach, type Run } from './scope.js';
import { pickArm } from '../services/split.js';
import { assertDates } from '../services/effective.js';
import { liveVersionOf, refOfVersion, stable, writeLive } from '../services/live-version.js';
import { planOrNull, runMode } from './served.js';
import { recordUnder } from './decision-record.js';
import { fromDecision } from './decision-cases.js';
import { readsBeyond } from './product-live.js';
import { rehearse, rehearsing } from './reach-out.js';

const db = prisma as any;
const who = (u: AuthUser) => u.email || u.userId;
const read = (o: any, p: string) => (p in (o || {}) ? o[p] : String(p).split('.').reduce((a, k) => (a == null ? undefined : a[k]), o));

async function load(id: string) {
  const e = await db.experiment.findFirst({ where: { id, deletedAt: null } });
  if (!e) throw new NotFoundError('Experiment');
  return e;
}
const overridesOf = (e: any) => Object.fromEntries(Object.entries(e.changes || {}).map(([id, c]: any) => [id, c.challenger]));
const settingsOf = (e: any) => ({ line: 'linetotal', arm: null as string | null, approve: 'Approve', ...(e.settings || {}) });

/** Challengers as a person may read them: a rule of the product they may not view (a scorecard follows Models) is there by name, not by content. */
async function shown<E extends { changes?: any; before?: any }>(es: E[], user: AuthUser): Promise<E[]> {
  const may = await mayViewIds('rule', es.flatMap(e => [...Object.keys(e.changes || {}), ...Object.keys(e.before || {})]), user);
  const part = (o: any) => o && Object.fromEntries(Object.entries<any>(o).map(([id, c]) => [id, may(id) ? c : { name: c?.name, type: c?.type, canView: false }]));
  return es.map(e => ({ ...e, changes: part(e.changes), before: part(e.before) }));
}
export async function list(topicId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  return shown(await db.experiment.findMany({ where: { topicId, deletedAt: null }, orderBy: { createdAt: 'desc' } }), user);
}

export async function get(id: string, user: AuthUser) {
  const e = await load(id); await assertProjectAccess(e.projectId, user); await assertViewItem('topic', e.topicId, user);
  const reviews = await prisma.reviewRequest.findMany({ where: { targetType: 'experiment', targetId: id }, orderBy: { createdAt: 'desc' }, take: 20 });
  // the requests by what the page lists; what they hold is read on the Approvals page
  return { ...(await shown([e], user))[0], reviews: reviews.map(({ snapshot: _s, evidence: _e, ...r }) => r) };
}

/** The champion's side of a decision: what answers callers now, or the working copy while nothing is approved yet. */
async function championOf(topicId: string): Promise<(r: any) => any> {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); const plan = t ? await planOrNull(t) : null;
  return r => plan?.rules[r.id]?.definition ?? r.definition;
}

/** What the challenger's decisions read that callers of the product do not get yet: approved together with them. null = nothing, or no approved content. */
async function beyondOf(e: { topicId: string; projectId: string }, changes: any) {
  const t = await prisma.topic.findFirst({ where: { id: e.topicId, deletedAt: null } }); const p = t && (await planOrNull(t))?.product;
  return p ? readsBeyond(e.projectId, p, Object.values<any>(changes || {}).map(c => ({ type: String(c.type), definition: c.challenger }))) : null;
}

/** The arm is written into the answer under this name: over a word the product answers with, callers would lose its value. */
async function assertArm(topicId: string, settings: any, changes: any) {
  const arm = settings?.arm; if (arm === undefined || arm === null || arm === '') return;
  if (typeof arm !== 'string' || arm.length > 80) throw new ValidationError('The name of the arm in the answer is a text of at most 80 characters');
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); const plan = t && await planOrNull(t);
  const rules = await prisma.rule.findMany({ where: { topicId, projectId: t?.projectId, status: { not: 'ARCHIVED' as any } }, select: { definition: true } });
  const own = ['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult', ...[t?.settings, plan?.product?.settings].flatMap(s => Object.values(topicSettings({ settings: s }).outputs)),
    ...[...rules, ...Object.values(plan?.rules || {}), ...Object.values<any>(changes || {}).map(c => ({ definition: c.challenger }))].flatMap(makes)];
  if (own.some(w => String(w ?? '').toLowerCase() === arm.trim().toLowerCase())) throw new ValidationError(`"${arm}" is already part of the answer of this product: name the arm something else`);
}

/** A new challenger: copies of the chosen decisions, exactly as the champion has them. */
export async function create(data: { topicId: string; name?: string; ruleIds?: string[]; settings?: any }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', t.id, user);
  const rules = await prisma.rule.findMany({ where: { topicId: t.id, projectId: t.projectId, id: { in: (data.ruleIds || []).map(String) } } });
  const changes: any = {}; const now = await championOf(t.id);
  for (const r of rules as any[]) changes[r.id] = { name: r.name, type: r.type, champion: now(r), challenger: now(r) };
  await assertArm(t.id, data.settings, changes);
  const e = await db.experiment.create({ data: { projectId: t.projectId, topicId: t.id, name: String(data.name || 'Challenger').slice(0, 120), changes, salt: crypto.randomBytes(8).toString('hex'), settings: data.settings ?? undefined, createdBy: who(user), percent: 10 } });
  await audit(e, user, 'experiment.create', { rules: rules.map((r: any) => r.name) });
  return (await shown([e], user))[0];
}

/** Add or change one decision in the challenger (definition omitted = copy the champion's; remove = drop it). */
export async function change(id: string, data: { ruleId: string; definition?: any; remove?: boolean; name?: string; settings?: any; stickyBy?: string | null }, user: AuthUser) {
  const e = await load(id); await assertEditItem('topic', e.topicId, user);
  if (['PROMOTED', 'ROLLED_BACK', 'PROMOTION_PENDING'].includes(e.status)) throw new ValidationError(`This challenger is ${e.status.toLowerCase().replace('_', ' ')}; make a new one to change it`);
  // it answers live calls: what was approved with the split is what runs
  if (e.status === 'RUNNING' && (data.ruleId || data.settings || data.stickyBy !== undefined)) throw new ValidationError('This challenger is answering live calls: stop the split first, change it, then ask for the split again');
  const changes: any = { ...(e.changes || {}) };
  if (data.ruleId) {
    if (data.remove) delete changes[data.ruleId];
    else {
      const r = await prisma.rule.findFirst({ where: { id: String(data.ruleId), topicId: e.topicId, projectId: e.projectId } }); if (!r) throw new NotFoundError('Rule');
      await assertViewItem('rule', r.id, user);
      assertDates(r.type, data.definition); const prev = changes[r.id]; const now = (await championOf(e.topicId))(r);
      changes[r.id] = { name: r.name, type: r.type, champion: now, challenger: data.definition ?? prev?.challenger ?? now };
    }
  }
  const upd: any = { changes };
  if (data.name) upd.name = String(data.name).slice(0, 120);
  if (data.settings) { upd.settings = { ...(e.settings || {}), ...data.settings }; await assertArm(e.topicId, data.settings, changes); }
  if (data.stickyBy !== undefined) upd.stickyBy = data.stickyBy || null;
  const out = await db.experiment.update({ where: { id }, data: upd });
  await audit(e, user, 'experiment.change', { rule: data.ruleId ? changes[data.ruleId]?.name ?? data.ruleId : undefined, removed: !!data.remove });
  return (await shown([out], user))[0];
}

// ---------------------------------------------------------------- backtest
/** Cases made from the topic's own cases: numbers moved by up to ±40 % (scores by ±60), seeded so a rerun gives the same set. */
export function synthetic(base: any[], n: number, seed = 'xrules'): any[] {
  let s = parseInt(crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8), 16) || 1;
  const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 0x100000000; };
  const out: any[] = [];
  for (let i = 0; i < n && base.length; i++) {
    const b = base[Math.floor(rnd() * base.length)];
    const x: any = JSON.parse(JSON.stringify(b));
    for (const [k, v] of Object.entries(x)) {
      if (typeof v !== 'number' || /date|zip|code|position|no$/i.test(k)) continue;
      if (/score/i.test(k)) x[k] = Math.max(0, Math.round(v + (rnd() - 0.5) * 120));
      else if (/income|salary|debt|balance|exposure|line|amount/i.test(k)) x[k] = Math.round(v * (0.6 + rnd() * 0.8));
    }
    x['Application.ApplicantId'] = `SYN-${String(i + 1).padStart(6, '0')}`;
    out.push(x);
  }
  return out;
}

const steps = (trace: any[]) => new Map((trace || []).map((t: any) => [t.name, t]));
/** Which steps answered differently, and the words they changed. */
function why(a: any[], b: any[]) {
  const A = steps(a), B = steps(b); const diffs: any[] = [];
  for (const [name, x] of B) {
    const y: any = A.get(name);
    const ox = x?.output || {}, oy = y?.output || {};
    const words = Array.from(new Set([...Object.keys(ox), ...Object.keys(oy)])).filter(k => !k.startsWith('_') && JSON.stringify(ox[k]) !== JSON.stringify(oy[k]));
    const lines = JSON.stringify(x?.lines) !== JSON.stringify(y?.lines);
    if (words.length || lines || JSON.stringify(x?.added) !== JSON.stringify(y?.added)) diffs.push({ step: name, words: words.slice(0, 12).map(k => ({ word: k, champion: oy[k], challenger: ox[k] })), reasons: { champion: y?.added || [], challenger: x?.added || [] } });
  }
  return diffs;
}

function metrics(rows: { outcome: any; line: any }[], approve: string) {
  const n = rows.length; const ap = rows.filter(r => String(r.outcome).toLowerCase() === approve.toLowerCase());
  const lines = ap.map(r => Number(r.line)).filter(x => !isNaN(x));
  const byOutcome: Record<string, number> = {}; rows.forEach(r => { byOutcome[String(r.outcome)] = (byOutcome[String(r.outcome)] || 0) + 1; });
  return { cases: n, approved: ap.length, approvalRate: n ? ap.length / n : 0, avgLine: lines.length ? lines.reduce((s, x) => s + x, 0) / lines.length : 0, totalLine: lines.reduce((s, x) => s + x, 0), byOutcome };
}

/** Run champion and challenger side by side on the topic's cases ("cases") or on n synthetic cases made from them. A simulation: nothing is sent. */
export async function backtest(id: string, data: { source?: 'cases' | 'synthetic'; n?: number; seed?: string }, user: AuthUser) {
  const e = await load(id); await assertProjectAccess(e.projectId, user); await assertViewItem('topic', e.topicId, user);
  if (data.source && !['cases', 'synthetic'].includes(data.source)) throw new ValidationError('A backtest runs on the test cases (cases) or on made-up ones (synthetic)');
  const st = settingsOf(e);
  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: e.topicId }, orderBy: { createdAt: 'asc' } });
  const base = cases.map((c: any) => ({ name: c.name, input: c.input as any, recorded: fromDecision(c) }));
  const set = data.source === 'synthetic' ? synthetic(base.map((b: any) => b.input), Math.min(Math.max(Number(data.n) || 1000, 1), 5000), data.seed || e.salt).map((input: any, i: number) => ({ name: input['Application.ApplicantId'] || `Synthetic ${i + 1}`, input, recorded: base.some(b => b.recorded) }))   /* made from them, most values are the same */ : base;
  // both sides as live calls would run them; while nothing is approved yet, on the working copies
  const t = await prisma.topic.findFirst({ where: { id: e.topicId, deletedAt: null } }); const plan = (t && await planOrNull(t)) || undefined;
  const ov = overridesOf(e); const reads = plan?.product && (await beyondOf(e, e.changes))?.reads; const run: Run = { projectId: e.projectId, userId: user.userId };
  const t0 = Date.now(); const champ: any[] = []; const chall: any[] = []; const differ: any[] = []; const left = new Set<string>();
  for (const c of set) {
    const a = await rehearse(left, () => runTopic(e.topicId, c.input, { plan, run })).catch((x: any) => ({ output: { outcome: 'Error', error: String(x?.message || x) }, trace: [] }));
    const b = await rehearse(left, () => runTopic(e.topicId, c.input, { plan, overrides: ov, reads, run })).catch((x: any) => ({ output: { outcome: 'Error', error: String(x?.message || x) }, trace: [] }));
    const ra = { outcome: a.output?.outcome, line: read(a.output, st.line) }; const rb = { outcome: b.output?.outcome, line: read(b.output, st.line) };
    champ.push(ra); chall.push(rb);
    if (ra.outcome !== rb.outcome || Number(ra.line) !== Number(rb.line) || a.output?.reason !== b.output?.reason) {
      differ.push({ case: c.name, champion: { outcome: ra.outcome, line: ra.line, reason: a.output?.reason ?? null }, challenger: { outcome: rb.outcome, line: rb.line, reason: b.output?.reason ?? null }, why: c.recorded ? [] : why(a.trace, b.trace) });   // the result is kept: of a recorded decision without the values of its steps
    }
  }
  const moves: Record<string, number> = {};
  champ.forEach((r, i) => { if (r.outcome !== chall[i].outcome) { const k = `${r.outcome} → ${chall[i].outcome}`; moves[k] = (moves[k] || 0) + 1; } });
  const result = { at: new Date().toISOString(), by: who(user), source: data.source || 'cases', cases: set.length, ms: Date.now() - t0, lineWord: st.line,
    champion: metrics(champ, st.approve), challenger: metrics(chall, st.approve), outcomeChanges: moves, differing: differ.length, examples: differ.slice(0, 200), notPerformed: [...left] };
  await db.experiment.update({ where: { id }, data: { lastBacktest: result as any } });
  return result;
}

// ---------------------------------------------------------------- live split
/** The running experiment for a topic, cached briefly so API calls don't read it every time. */
const live = new Map<string, { at: number; e: any }>();
async function running(topicId: string) {
  const c = live.get(topicId); if (c && Date.now() - c.at < 5000) return c.e;
  const e = await db.experiment.findFirst({ where: { topicId, status: 'RUNNING', deletedAt: null }, orderBy: { updatedAt: 'desc' } });
  // what its decisions read beyond the product is as it was when the split was asked for and approved
  const asked = e && await prisma.reviewRequest.findFirst({ where: { targetType: 'experiment', targetId: e.id, status: 'APPROVED', snapshot: { path: ['action'], equals: 'split' } }, orderBy: { decidedAt: 'desc' }, select: { snapshot: true } });
  if (e) e.reads = (asked?.snapshot as any)?.reads ?? null;
  live.set(topicId, { at: Date.now(), e }); return e;
}
export const forget = (topicId?: string) => (topicId ? live.delete(topicId) : live.clear());

/** The arm for one call: the input's sticky word, else the caller's key, else the whole input. */
export function armFor(e: any, input: any, key?: string) {
  const k = (e.stickyBy && read(input, e.stickyBy)) ?? key ?? JSON.stringify(input);
  return { key: String(k), arm: pickArm([{ name: 'champion', percent: 100 - e.percent }, { name: 'challenger', percent: e.percent }], String(k), e.salt) };
}

/** Decide one applicant through the topic, honouring a running split. Used by the decide API (which checks the caller)
 *  and by flows, which say who they run for: the topic must be within that run's reach, before anything is recorded. */
export async function decide(topicId: string, input: any, o: { key?: string; arm?: 'champion' | 'challenger'; cacheMs?: number; run?: Run } = {}) {
  const e = await running(topicId); if (e && o.run) await assertReach(e.projectId, o.run, 'Product');
  if (!e) { const r = await runTopic(topicId, input, { cacheMs: o.cacheMs ?? 5000, serve: true, run: o.run }); return { output: r.output, trace: r.trace, experiment: null, release: r.release }; }
  const pick = armFor(e, input, o.key); const arm = o.arm || pick.arm;
  const t0 = Date.now(); let r: any; let failed: any;
  try { r = await runTopic(topicId, input, { cacheMs: o.cacheMs ?? 5000, serve: true, run: o.run, ...(arm === 'challenger' && { overrides: overridesOf(e), reads: e.reads }) }); }
  catch (x: any) { failed = x || new Error('Decision failed'); }
  const st = settingsOf(e);
  const output = { ...(r?.output || {}) };
  if (st.arm && !failed) output[st.arm] = arm === 'challenger' ? 'Challenger' : 'Champion';
  // a simulation, a try of a draft and a flow's challenger decide for no caller
  const executionId = recordUnder();
  if (!rehearsing() && runMode() !== 'draft' && executionId !== null) db.experimentDecision.create({ data: { experimentId: e.id, executionId, arm, key: pick.key.slice(0, 200), outcome: output.outcome ?? null, result: output.decisionResult != null ? String(output.decisionResult) : null,
    line: Number.isFinite(Number(read(output, st.line))) ? Number(read(output, st.line)) : null, ms: Date.now() - t0, error: failed ? String(failed?.message || failed) : undefined } }).catch(() => {});
  if (failed) throw (typeof failed === 'object' ? Object.assign(failed, { experiment: { id: e.id, arm } }) : failed);   // as it is: which step failed travels to the caller, and the record says which side it was
  return { output, trace: r.trace, experiment: { id: e.id, name: e.name, arm }, release: r?.release };
}

/** Per arm, who turned bad among the people it approved: a data set tells it, found by the key the decision was taken under (the sticky word
 *  or the caller's key). A person counts once however often they were decided; one the data set does not know, or has no flag for yet, does not count. */
async function outcomesOf(e: any, approve: string, from: { dataset: string; key: string; bad: string }, user: AuthUser) {
  const ds = await prisma.dataset.findFirst({ where: { projectId: e.projectId, OR: [{ id: from.dataset }, { slug: from.dataset }] } }); if (!ds) throw new NotFoundError('Dataset');
  await assertViewItem('dataset', ds.id, user);
  if (!from.key.trim() || !from.bad.trim()) throw new ValidationError('Say which column holds the key and which one the bad flag');
  // by its name, inside "input" (rows kept as cases), else by its path; flags as the optimiser reads them
  const col = (n: number) => `COALESCE(r.data->>$${n}::text, r.data->'input'->>$${n}::text, r.data #>> string_to_array($${n}::text, '.'))`;
  const rows = ds.activeSnapshotId ? `SELECT data FROM dataset_rows WHERE "snapshotId" = $3` : `SELECT jsonb_array_elements(inline) AS data FROM datasets WHERE id = $3 AND jsonb_typeof(inline) = 'array'`;
  const arms: any[] = await prisma.$queryRawUnsafe(`SELECT d.arm, count(DISTINCT d.key)::int known, count(DISTINCT d.key) FILTER (WHERE k.bad)::int bads
    FROM experiment_decisions d JOIN (SELECT left(${col(4)}, 200) AS key, lower(btrim(${col(5)})) IN ('1', 'y', 'yes', 'true', 'bad') AS bad FROM (${rows}) r WHERE btrim(${col(5)}) <> '') k ON k.key = d.key
    WHERE d."experimentId" = $1 AND lower(d.outcome) = lower($2) GROUP BY d.arm`, e.id, approve, ds.activeSnapshotId || ds.id, from.key.trim(), from.bad.trim());
  return arms.map(x => ({ arm: x.arm, known: x.known, bads: x.bads, badRate: x.known ? x.bads / x.known : null }));
}

/** Per arm: decisions, approval rate, average line; and the same by hour or day. from: the data set that says who turned bad. */
export async function results(id: string, user: AuthUser, by: 'hour' | 'day' = 'hour', from?: { dataset: string; key: string; bad: string }) {
  const e = await load(id); await assertProjectAccess(e.projectId, user); await assertViewItem('topic', e.topicId, user);
  const st = settingsOf(e);
  const outcomes = from && await outcomesOf(e, st.approve, from, user);
  const unit = by === 'day' ? 'day' : 'hour';
  const arms: any[] = await prisma.$queryRawUnsafe(`SELECT arm, count(*)::int n, count(*) FILTER (WHERE lower(outcome) = lower($2))::int approved,
      avg(line) FILTER (WHERE lower(outcome) = lower($2)) avg_line, count(*) FILTER (WHERE error IS NOT NULL)::int errors, avg(ms) avg_ms
    FROM experiment_decisions WHERE "experimentId" = $1 GROUP BY arm`, id, st.approve);
  const series: any[] = await prisma.$queryRawUnsafe(`SELECT date_trunc('${unit}', "createdAt") at, arm, count(*)::int n, count(*) FILTER (WHERE lower(outcome) = lower($2))::int approved,
      avg(line) FILTER (WHERE lower(outcome) = lower($2)) avg_line
    FROM experiment_decisions WHERE "experimentId" = $1 GROUP BY 1, 2 ORDER BY 1`, id, st.approve);
  const f = (x: any) => ({ arm: x.arm, decisions: x.n, approved: x.approved, approvalRate: x.n ? x.approved / x.n : 0, avgLine: x.avg_line == null ? null : Number(x.avg_line), errors: x.errors, avgMs: x.avg_ms == null ? null : Number(x.avg_ms) });
  const total = arms.reduce((s, x) => s + x.n, 0);
  return { experiment: { id: e.id, name: e.name, status: e.status, percent: e.percent, stickyBy: e.stickyBy }, total, arms: arms.map(f).map(a => ({ ...a, share: total ? a.decisions / total : 0 })), ...(outcomes ? { outcomes } : {}),
    series: series.map(x => ({ at: x.at, arm: x.arm, decisions: x.n, approved: x.approved, approvalRate: x.n ? x.approved / x.n : 0, avgLine: x.avg_line == null ? null : Number(x.avg_line) })) };
}

// ---------------------------------------------------------------- approval: split, pause, promote, rollback
/** Ask for a change that needs someone else's approval. action: split | pause | promote | rollback */
export async function request(id: string, data: { action: string; percent?: number; stickyBy?: string | null; note?: string }, user: AuthUser) {
  const e = await load(id); await assertEditItem('topic', e.topicId, user);
  const action = String(data.action);
  if (!['split', 'pause', 'promote', 'rollback'].includes(action)) throw new ValidationError('action must be split, pause, promote or rollback');
  if (action === 'split') {
    const p = Number(data.percent); if (!(p >= 0 && p <= 100)) throw new ValidationError('percent must be between 0 and 100');
    if (!Object.keys(e.changes || {}).length) throw new ValidationError('The challenger has no decisions to differ in yet');
    if (p > 0) await assertArm(e.topicId, e.settings, e.changes);
  }
  if (action === 'promote' && !['DRAFT', 'RUNNING', 'PAUSED', 'PROMOTION_PENDING'].includes(e.status)) throw new ValidationError(`Cannot promote a challenger that is ${e.status.toLowerCase()}`);
  if (action === 'rollback' && e.status !== 'PROMOTED') throw new ValidationError('Only a promoted challenger can be rolled back');
  if (action === 'split' || action === 'promote') {
    // the approver compares with what is live today, not with what was live when the challenger was made
    const now = await championOf(e.topicId); const changes: any = { ...(e.changes || {}) };
    for (const r of await prisma.rule.findMany({ where: { id: { in: Object.keys(changes) } } })) changes[r.id] = { ...changes[r.id], champion: now(r) };
    if (JSON.stringify(stable(changes)) !== JSON.stringify(stable(e.changes))) { await db.experiment.update({ where: { id }, data: { changes } }); e.changes = changes; }
  }
  await prisma.reviewRequest.updateMany({ where: { targetType: 'experiment', targetId: id, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  const title = action === 'split' ? `${e.name}: send ${data.percent}% of calls to the challenger` : action === 'pause' ? `${e.name}: stop the split` : action === 'promote' ? `${e.name}: make the challenger the champion` : `${e.name}: roll back the promotion`;
  const beyond = action === 'promote' || (action === 'split' && Number(data.percent) > 0) ? await beyondOf(e, e.changes) : null; const b = e.lastBacktest;
  const evidence = { ...(b && { backtest: { champion: b.champion, challenger: b.challenger, cases: b.cases, at: b.at } }), ...(beyond?.changes.length && { readsChanged: beyond.changes }) };
  const r = await prisma.reviewRequest.create({ data: { projectId: e.projectId, targetType: 'experiment', targetId: id, title, submittedBy: who(user), submittedById: user.userId, note: data.note,
    evidence: (Object.keys(evidence).length ? evidence : undefined) as any,
    snapshot: { action, percent: data.percent, stickyBy: action === 'split' && data.stickyBy === undefined ? e.stickyBy ?? null : data.stickyBy, settings: action === 'split' ? e.settings ?? null : undefined, changes: action === 'promote' || action === 'split' ? e.changes : undefined, ...(action === 'split' && beyond && { reads: beyond.reads }) } as any } });
  if (action === 'promote') await db.experiment.update({ where: { id }, data: { status: 'PROMOTION_PENDING', promotedBy: who(user) } });
  await audit(e, user, `experiment.request.${action}`, { reviewId: r.id, percent: data.percent });
  return r;
}

/** A split runs the challenger as it was when the split was asked for: is it (its decisions or its settings) another one now? For the Approve button and for the decision. */
export function splitChanged(s: any, e: { changes?: any; settings?: any }): boolean {
  const differs = (a: any, b: any) => JSON.stringify(stable(a ?? null)) !== JSON.stringify(stable(b ?? null));
  return s?.action === 'split' && Number(s.percent) > 0 && ((!!s.changes && differs(s.changes, e.changes)) || (s.settings !== undefined && differs(s.settings, e.settings)));
}

/** Called by governance when an approver approves (or rejects) an experiment review. */
export async function onDecision(review: any, approved: boolean, approver: AuthUser) {
  if (review.targetType === 'split_change') return applySplitChange(review, approved, approver);
  const e = await load(review.targetId); const s: any = review.snapshot || {};
  if (!approved) { if (s.action === 'promote' && e.status === 'PROMOTION_PENDING') await db.experiment.update({ where: { id: e.id }, data: { status: 'PAUSED' } }); return { action: s.action, applied: false }; }
  let res: any = { action: s.action, applied: true };
  if (s.action === 'split') {
    if (splitChanged(s, e)) throw new ValidationError('The challenger changed after the split was asked for: ask again');
    await db.experiment.updateMany({ where: { topicId: e.topicId, status: 'RUNNING', id: { not: e.id } }, data: { status: 'PAUSED' } });
    await db.experiment.update({ where: { id: e.id }, data: { status: Number(s.percent) > 0 ? 'RUNNING' : 'PAUSED', percent: Number(s.percent), ...(s.stickyBy !== undefined ? { stickyBy: s.stickyBy || null } : {}), approvedBy: who(approver) } });
  } else if (s.action === 'pause') {
    await db.experiment.update({ where: { id: e.id }, data: { status: 'PAUSED' } });
  } else if (s.action === 'promote') {
    const { updateRule } = await import('../services/rules.service.js');
    const actor = await submitter(review, approver);
    const before: any = {}; const done: string[] = []; const changes = s.changes || e.changes || {};
    for (const [ruleId, c] of Object.entries<any>(changes)) {
      const r = await prisma.rule.findUnique({ where: { id: ruleId } }); if (!r) continue;
      // a rollback goes back to what the API ran, not to a draft that was open at the time
      const was = await liveVersionOf(ruleId);
      before[ruleId] = { name: r.name, definition: was?.definition ?? r.definition, version: was?.version ?? r.version };
      await updateRule(ruleId, { definition: c.challenger }, actor, { approved: true }); await dropSplitRequests(ruleId);
      await keepVersion(ruleId, c.challenger, actor, `Challenger "${e.name}" promoted (approved by ${who(approver)})`);
      done.push(r.name);
    }
    await db.experiment.update({ where: { id: e.id }, data: { status: 'PROMOTED', before, promotedAt: new Date(), approvedBy: who(approver) } });
    res = { ...res, decisions: done };
  } else if (s.action === 'rollback') {
    const { updateRule } = await import('../services/rules.service.js');
    const actor = await submitter(review, approver);
    const done: string[] = [];
    for (const [ruleId, b] of Object.entries<any>(e.before || {})) { await updateRule(ruleId, { definition: b.definition }, actor, { approved: true }); await dropSplitRequests(ruleId); await keepVersion(ruleId, b.definition, actor, `Promotion of "${e.name}" rolled back (approved by ${who(approver)})`); done.push(b.name); }
    await db.experiment.update({ where: { id: e.id }, data: { status: 'ROLLED_BACK', rolledBackAt: new Date() } });
    res = { ...res, decisions: done };
  }
  forget(e.topicId);
  await audit(e, approver, `experiment.${s.action}.approved`, { reviewId: review.id, requestedBy: review.submittedBy, ...res });
  return res;
}

/** Approve or reject through the normal review path (four eyes: the requester cannot approve). */
export async function approve(reviewId: string, decision: 'APPROVED' | 'REJECTED', note: string | undefined, user: AuthUser) {
  const r = await prisma.reviewRequest.findUnique({ where: { id: reviewId } });
  if (!r || r.targetType !== 'experiment') throw new NotFoundError('Review');
  const gov = await import('../services/governance.service.js');
  if (gov.askedBy(r, user)) {
    const ws = (await prisma.project.findUnique({ where: { id: r.projectId }, select: { workspaceId: true } }))?.workspaceId;
    if (!(await (await import('../services/testmode.service.js')).sodBypass(user, ws, 'own request'))) throw new ForbiddenError('You cannot approve your own request');
  }
  const out: any = await gov.decide(reviewId, decision, note, user);
  // governance applies experiment decisions itself when it knows them; otherwise apply here
  if (out && out.experiment === undefined && out.publishError === undefined) out.experiment = await onDecision({ ...r, status: decision }, decision === 'APPROVED', user);
  return out;
}

export async function remove(id: string, user: AuthUser) {
  const e = await load(id); await assertEditItem('topic', e.topicId, user);
  if (e.status === 'RUNNING') throw new ValidationError('Stop the split first');
  await db.experiment.update({ where: { id }, data: { deletedAt: new Date() } });
  await audit(e, user, 'experiment.remove', {});
  return { removed: true };
}

async function audit(e: any, user: AuthUser, action: string, meta: any) {
  const { audit } = await import('../services/governance.service.js');
  await audit(e.projectId, user, action, 'experiment', e.id, { name: e.name, topicId: e.topicId, ...meta });
}

// ---------------------------------------------------------------- split lines on released rules
const splitsOf = (def: any): Record<string, any> => Object.fromEntries((def?.lines || []).filter((l: any) => l?.table?.kind === 'split' && l.name).map((l: any) => [String(l.name), l.table]));

/** The whole decision was replaced with approval: a split change asked for before that no longer has lines to change. */
const dropSplitRequests = (ruleId: string) => prisma.reviewRequest.updateMany({ where: { targetType: 'split_change', targetId: ruleId, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });

/** A rule that has been released keeps its split lines as they are; the change waits for approval. Mutates updateData. */
export async function holdSplitChanges(rule: any, updateData: any, user: AuthUser) {
  const before = splitsOf(rule.definition); const after = splitsOf(updateData.definition);
  const changed = Object.keys(after).filter(n => before[n] && JSON.stringify(before[n]) !== JSON.stringify(after[n]));
  if (!changed.length) return null;
  const released = rule.status === 'PUBLISHED' || !!(await prisma.ruleVersion.findFirst({ where: { ruleId: rule.id, status: 'PUBLISHED' as any } }));
  if (!released) return null;
  const { splitProblems } = await import('../services/rule-tables.js');
  const bad = changed.flatMap(n => splitProblems(after[n]).map(p => `${n}: ${p}`));
  if (bad.length) throw new ValidationError(bad.join('; '));
  updateData.definition = { ...updateData.definition, lines: (updateData.definition.lines || []).map((l: any) => (changed.includes(String(l?.name)) ? { ...l, table: before[String(l.name)] } : l)) };
  await prisma.reviewRequest.updateMany({ where: { targetType: 'split_change', targetId: rule.id, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  const words = (t: any) => (t.arms || []).map((a: any) => `${a.label} ${a.percent}%`).join(' / ');
  const r = await prisma.reviewRequest.create({ data: { projectId: rule.projectId, targetType: 'split_change', targetId: rule.id, title: `${rule.name}: ${changed.map(n => `${n} ${words(before[n])} → ${words(after[n])}`).join('; ')}`,
    submittedBy: who(user), submittedById: user.userId, snapshot: { lines: Object.fromEntries(changed.map(n => [n, after[n]])), before: Object.fromEntries(changed.map(n => [n, before[n]])) } as any } });
  const { audit } = await import('../services/governance.service.js');
  await audit(rule.projectId, user, 'split.request', 'rule', rule.id, { reviewId: r.id, lines: changed });
  return { reviewId: r.id, lines: changed, message: 'The new split waits for approval; the current split stays until then' };
}

async function applySplitChange(review: any, approved: boolean, approver: AuthUser) {
  if (!approved) return { action: 'split_change', applied: false };
  const r = await prisma.rule.findUnique({ where: { id: review.targetId } }); if (!r) throw new NotFoundError('Rule');
  const lines = (review.snapshot as any)?.lines || {};
  const def: any = r.definition || {};
  const withLines = (d: any) => ({ ...d, lines: (d?.lines || []).map((l: any) => (lines[String(l?.name)] ? { ...l, table: lines[String(l.name)] } : l)) });
  const next = withLines(def);
  const { refFor } = await import('./library.js');
  await prisma.rule.update({ where: { id: r.id }, data: { definition: next, ...((r as any).libraryRef && { libraryRef: await refFor(r.type, r.libraryRef, next, r.projectId) }) } });
  // approved: the shares go live on what the API runs now; other edits in the draft keep waiting for their own approval
  const was = await liveVersionOf(r.id);
  if (was) { const live = withLines(was.definition);
    await writeLive(await prisma.rule.findUniqueOrThrow({ where: { id: r.id } }), { message: `Split approved by ${who(approver)}`, userId: r.createdById, definition: live, libraryRef: await refFor(r.type, refOfVersion(was) ?? r.libraryRef, live, r.projectId) }); }
  const { audit } = await import('../services/governance.service.js');
  await audit(r.projectId, approver, 'split.approved', 'rule', r.id, { reviewId: review.id, requestedBy: review.submittedBy, lines: Object.keys(lines) });
  return { action: 'split_change', applied: true, lines: Object.keys(lines) };
}

/** The approval is the authority: the change is written on behalf of the person who asked (whose edit rights cover
 *  the rules); an approver may be read-only elsewhere. The audit names the approver. */
async function submitter(review: any, approver: AuthUser): Promise<AuthUser> {
  const u = await (await import('../services/governance.service.js')).askerOf(review);
  return u ? { userId: u.id, email: u.email } : approver;
}

/** An approved promotion or rollback goes live: the approval covers the definition, so variables or schemas that someone
 *  has open in a draft stay behind in that draft. A rule that was never live goes live as it is. */
async function keepVersion(ruleId: string, definition: any, actor: AuthUser, message: string) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); if (!r) return;
  const live = await liveVersionOf(ruleId); const { refFor } = await import('./library.js');
  await writeLive(r, { message, userId: actor.userId, ...(live && { definition, libraryRef: await refFor(r.type, r.libraryRef, definition, r.projectId) }) });
}
