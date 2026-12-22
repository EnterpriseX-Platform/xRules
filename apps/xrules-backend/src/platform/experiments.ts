// Champion / challenger on a topic. The champion is the topic as it is; a challenger is a copy of some of its
// decisions with changes. Backtests run both sides on cases; a live split sends a share of calls to the challenger
// (sticky by a key, see services/split.ts) and records which side answered. Promoting the challenger, changing the
// split and rolling back all go through approval by someone other than the requester.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';
import { runTopic } from './topic-run.js';
import { assertReach, tooDeep, type Run } from './scope.js';
import { pickArm } from '../services/split.js';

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

export async function list(topicId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Topic');
  await assertProjectAccess(t.projectId, user);
  return db.experiment.findMany({ where: { topicId, deletedAt: null }, orderBy: { createdAt: 'desc' } });
}

export async function get(id: string, user: AuthUser) {
  const e = await load(id); await assertProjectAccess(e.projectId, user);
  const reviews = await prisma.reviewRequest.findMany({ where: { targetType: 'experiment', targetId: id }, orderBy: { createdAt: 'desc' }, take: 20 });
  return { ...e, reviews };
}

/** A new challenger: copies of the chosen decisions, exactly as the champion has them. */
export async function create(data: { topicId: string; name?: string; ruleIds?: string[]; settings?: any }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Topic');
  await assertProjectAccess(t.projectId, user, 'write');
  const rules = await prisma.rule.findMany({ where: { topicId: t.id, projectId: t.projectId, id: { in: (data.ruleIds || []).map(String) } } });
  const changes: any = {};
  for (const r of rules as any[]) changes[r.id] = { name: r.name, type: r.type, champion: r.definition, challenger: r.definition };
  const e = await db.experiment.create({ data: { projectId: t.projectId, topicId: t.id, name: String(data.name || 'Challenger').slice(0, 120), changes, salt: crypto.randomBytes(8).toString('hex'), settings: data.settings ?? undefined, createdBy: who(user), percent: 10 } });
  await audit(e, user, 'experiment.create', { rules: rules.map((r: any) => r.name) });
  return e;
}

/** Add or change one decision in the challenger (definition omitted = copy the champion's; remove = drop it). */
export async function change(id: string, data: { ruleId: string; definition?: any; remove?: boolean; name?: string; settings?: any; stickyBy?: string | null }, user: AuthUser) {
  const e = await load(id); await assertProjectAccess(e.projectId, user, 'write');
  if (['PROMOTED', 'ROLLED_BACK', 'PROMOTION_PENDING'].includes(e.status)) throw new ValidationError(`This challenger is ${e.status.toLowerCase().replace('_', ' ')}; make a new one to change it`);
  const changes: any = { ...(e.changes || {}) };
  if (data.ruleId) {
    if (data.remove) delete changes[data.ruleId];
    else {
      const r = await prisma.rule.findFirst({ where: { id: String(data.ruleId), topicId: e.topicId, projectId: e.projectId } }); if (!r) throw new NotFoundError('Decision');
      const prev = changes[r.id];
      changes[r.id] = { name: r.name, type: r.type, champion: prev?.champion ?? r.definition, challenger: data.definition ?? prev?.challenger ?? r.definition };
    }
  }
  const upd: any = { changes };
  if (data.name) upd.name = String(data.name).slice(0, 120);
  if (data.settings) upd.settings = { ...(e.settings || {}), ...data.settings };
  if (data.stickyBy !== undefined) upd.stickyBy = data.stickyBy || null;
  const out = await db.experiment.update({ where: { id }, data: upd });
  await audit(e, user, 'experiment.change', { rule: data.ruleId ? changes[data.ruleId]?.name ?? data.ruleId : undefined, removed: !!data.remove });
  return out;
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

/** Run champion and challenger side by side on the topic's cases ("cases") or on n synthetic cases made from them. */
export async function backtest(id: string, data: { source?: 'cases' | 'synthetic'; n?: number; seed?: string }, user: AuthUser) {
  const e = await load(id); await assertProjectAccess(e.projectId, user);
  const st = settingsOf(e);
  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: e.topicId }, orderBy: { createdAt: 'asc' } });
  const base = cases.map((c: any) => ({ name: c.name, input: c.input as any }));
  const set = data.source === 'synthetic' ? synthetic(base.map((b: any) => b.input), Math.min(Math.max(Number(data.n) || 1000, 1), 5000), data.seed || e.salt).map((input: any, i: number) => ({ name: input['Application.ApplicantId'] || `Synthetic ${i + 1}`, input })) : base;
  const ov = overridesOf(e); const run: Run = { projectId: e.projectId, userId: user.userId };
  const t0 = Date.now(); const champ: any[] = []; const chall: any[] = []; const differ: any[] = [];
  for (const c of set) {
    const a = await runTopic(e.topicId, c.input, { run }).catch((x: any) => ({ output: { outcome: 'Error', error: String(x?.message || x) }, trace: [] }));
    const b = await runTopic(e.topicId, c.input, { overrides: ov, run }).catch((x: any) => ({ output: { outcome: 'Error', error: String(x?.message || x) }, trace: [] }));
    const ra = { outcome: a.output?.outcome, line: read(a.output, st.line) }; const rb = { outcome: b.output?.outcome, line: read(b.output, st.line) };
    champ.push(ra); chall.push(rb);
    if (ra.outcome !== rb.outcome || Number(ra.line) !== Number(rb.line) || a.output?.reason !== b.output?.reason) {
      differ.push({ case: c.name, champion: { outcome: ra.outcome, line: ra.line, reason: a.output?.reason ?? null }, challenger: { outcome: rb.outcome, line: rb.line, reason: b.output?.reason ?? null }, why: why(a.trace, b.trace) });
    }
  }
  const moves: Record<string, number> = {};
  champ.forEach((r, i) => { if (r.outcome !== chall[i].outcome) { const k = `${r.outcome} → ${chall[i].outcome}`; moves[k] = (moves[k] || 0) + 1; } });
  const result = { at: new Date().toISOString(), by: who(user), source: data.source || 'cases', cases: set.length, ms: Date.now() - t0, lineWord: st.line,
    champion: metrics(champ, st.approve), challenger: metrics(chall, st.approve), outcomeChanges: moves, differing: differ.length, examples: differ.slice(0, 200) };
  await db.experiment.update({ where: { id }, data: { lastBacktest: result as any } });
  return result;
}

// ---------------------------------------------------------------- live split
/** The running experiment for a topic, cached briefly so API calls don't read it every time. */
const live = new Map<string, { at: number; e: any }>();
async function running(topicId: string) {
  const c = live.get(topicId); if (c && Date.now() - c.at < 5000) return c.e;
  const e = await db.experiment.findFirst({ where: { topicId, status: 'RUNNING', deletedAt: null }, orderBy: { updatedAt: 'desc' } });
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
  const e = await running(topicId); if (e && o.run) await assertReach(e.projectId, o.run, 'Topic');
  if (!e) { const r = await runTopic(topicId, input, { cacheMs: o.cacheMs ?? 5000, serve: true, run: o.run }); return { output: r.output, trace: r.trace, experiment: null, release: r.release }; }
  const pick = armFor(e, input, o.key); const arm = o.arm || pick.arm;
  const t0 = Date.now(); let r: any; let error: string | undefined;
  try { r = await runTopic(topicId, input, arm === 'challenger' ? { overrides: overridesOf(e), serve: true, run: o.run } : { cacheMs: o.cacheMs ?? 5000, serve: true, run: o.run }); }
  catch (x: any) { if (tooDeep(x)) throw x; error = String(x?.message || x); }
  const st = settingsOf(e);
  const output = { ...(r?.output || {}) };
  if (st.arm) output[st.arm] = arm === 'challenger' ? 'Challenger' : 'Champion';
  db.experimentDecision.create({ data: { experimentId: e.id, arm, key: pick.key.slice(0, 200), outcome: output.outcome ?? null, result: output.decisionResult != null ? String(output.decisionResult) : null,
    line: Number.isFinite(Number(read(output, st.line))) ? Number(read(output, st.line)) : null, ms: Date.now() - t0, error } }).catch(() => {});
  if (error) throw new Error(error);
  return { output, trace: r.trace, experiment: { id: e.id, name: e.name, arm }, release: r?.release };
}

/** Per arm: decisions, approval rate, average line; and the same by hour or day. */
export async function results(id: string, user: AuthUser, by: 'hour' | 'day' = 'hour') {
  const e = await load(id); await assertProjectAccess(e.projectId, user);
  const st = settingsOf(e);
  const unit = by === 'day' ? 'day' : 'hour';
  const arms: any[] = await prisma.$queryRawUnsafe(`SELECT arm, count(*)::int n, count(*) FILTER (WHERE lower(outcome) = lower($2))::int approved,
      avg(line) FILTER (WHERE lower(outcome) = lower($2)) avg_line, count(*) FILTER (WHERE error IS NOT NULL)::int errors, avg(ms) avg_ms
    FROM experiment_decisions WHERE "experimentId" = $1 GROUP BY arm`, id, st.approve);
  const series: any[] = await prisma.$queryRawUnsafe(`SELECT date_trunc('${unit}', "createdAt") at, arm, count(*)::int n, count(*) FILTER (WHERE lower(outcome) = lower($2))::int approved,
      avg(line) FILTER (WHERE lower(outcome) = lower($2)) avg_line
    FROM experiment_decisions WHERE "experimentId" = $1 GROUP BY 1, 2 ORDER BY 1`, id, st.approve);
  const f = (x: any) => ({ arm: x.arm, decisions: x.n, approved: x.approved, approvalRate: x.n ? x.approved / x.n : 0, avgLine: x.avg_line == null ? null : Number(x.avg_line), errors: x.errors, avgMs: x.avg_ms == null ? null : Number(x.avg_ms) });
  const total = arms.reduce((s, x) => s + x.n, 0);
  return { experiment: { id: e.id, name: e.name, status: e.status, percent: e.percent, stickyBy: e.stickyBy }, total, arms: arms.map(f).map(a => ({ ...a, share: total ? a.decisions / total : 0 })),
    series: series.map(x => ({ at: x.at, arm: x.arm, decisions: x.n, approved: x.approved, approvalRate: x.n ? x.approved / x.n : 0, avgLine: x.avg_line == null ? null : Number(x.avg_line) })) };
}

// ---------------------------------------------------------------- approval: split, pause, promote, rollback
/** Ask for a change that needs someone else's approval. action: split | pause | promote | rollback */
export async function request(id: string, data: { action: string; percent?: number; stickyBy?: string | null; note?: string }, user: AuthUser) {
  const e = await load(id); await assertProjectAccess(e.projectId, user, 'write');
  const action = String(data.action);
  if (!['split', 'pause', 'promote', 'rollback'].includes(action)) throw new ValidationError('action must be split, pause, promote or rollback');
  if (action === 'split') {
    const p = Number(data.percent); if (!(p >= 0 && p <= 100)) throw new ValidationError('percent must be between 0 and 100');
    if (!Object.keys(e.changes || {}).length) throw new ValidationError('The challenger has no decisions to differ in yet');
  }
  if (action === 'promote' && !['DRAFT', 'RUNNING', 'PAUSED', 'PROMOTION_PENDING'].includes(e.status)) throw new ValidationError(`Cannot promote a challenger that is ${e.status.toLowerCase()}`);
  if (action === 'rollback' && e.status !== 'PROMOTED') throw new ValidationError('Only a promoted challenger can be rolled back');
  await prisma.reviewRequest.updateMany({ where: { targetType: 'experiment', targetId: id, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  const title = action === 'split' ? `${e.name}: send ${data.percent}% of calls to the challenger` : action === 'pause' ? `${e.name}: stop the split` : action === 'promote' ? `${e.name}: make the challenger the champion` : `${e.name}: roll back the promotion`;
  const r = await prisma.reviewRequest.create({ data: { projectId: e.projectId, targetType: 'experiment', targetId: id, title, submittedBy: who(user), note: data.note,
    evidence: (e.lastBacktest ? { backtest: { champion: e.lastBacktest.champion, challenger: e.lastBacktest.challenger, cases: e.lastBacktest.cases, at: e.lastBacktest.at } } : undefined) as any,
    snapshot: { action, percent: data.percent, stickyBy: data.stickyBy, changes: action === 'promote' ? e.changes : undefined } as any } });
  if (action === 'promote') await db.experiment.update({ where: { id }, data: { status: 'PROMOTION_PENDING', promotedBy: who(user) } });
  await audit(e, user, `experiment.request.${action}`, { reviewId: r.id, percent: data.percent });
  return r;
}

/** Called by governance when an approver approves (or rejects) an experiment review. */
export async function onDecision(review: any, approved: boolean, approver: AuthUser) {
  if (review.targetType === 'split_change') return applySplitChange(review, approved, approver);
  const e = await load(review.targetId); const s: any = review.snapshot || {};
  if (!approved) { if (s.action === 'promote' && e.status === 'PROMOTION_PENDING') await db.experiment.update({ where: { id: e.id }, data: { status: 'PAUSED' } }); return { action: s.action, applied: false }; }
  let res: any = { action: s.action, applied: true };
  if (s.action === 'split') {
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
      before[ruleId] = { name: r.name, definition: r.definition, version: r.version };
      await updateRule(ruleId, { definition: c.challenger }, actor);
      await keepVersion(ruleId, actor, `Challenger "${e.name}" promoted (approved by ${who(approver)})`);
      done.push(r.name);
    }
    await db.experiment.update({ where: { id: e.id }, data: { status: 'PROMOTED', before, promotedAt: new Date(), approvedBy: who(approver) } });
    res = { ...res, decisions: done };
  } else if (s.action === 'rollback') {
    const { updateRule } = await import('../services/rules.service.js');
    const actor = await submitter(review, approver);
    const done: string[] = [];
    for (const [ruleId, b] of Object.entries<any>(e.before || {})) { await updateRule(ruleId, { definition: b.definition }, actor); await keepVersion(ruleId, actor, `Promotion of "${e.name}" rolled back (approved by ${who(approver)})`); done.push(b.name); }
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
  if (r.submittedBy === who(user)) {
    const ws = (await prisma.project.findUnique({ where: { id: r.projectId }, select: { workspaceId: true } }))?.workspaceId;
    if (!(await (await import('../services/testmode.service.js')).sodBypass(user, ws, 'own request'))) throw new ForbiddenError('You cannot approve your own request');
  }
  const gov = await import('../services/governance.service.js');
  const out: any = await gov.decide(reviewId, decision, note, user);
  // governance applies experiment decisions itself when it knows them; otherwise apply here
  if (out && out.experiment === undefined && out.publishError === undefined) out.experiment = await onDecision({ ...r, status: decision }, decision === 'APPROVED', user);
  return out;
}

export async function remove(id: string, user: AuthUser) {
  const e = await load(id); await assertProjectAccess(e.projectId, user, 'write');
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
    submittedBy: who(user), snapshot: { lines: Object.fromEntries(changed.map(n => [n, after[n]])), before: Object.fromEntries(changed.map(n => [n, before[n]])) } as any } });
  const { audit } = await import('../services/governance.service.js');
  await audit(rule.projectId, user, 'split.request', 'rule', rule.id, { reviewId: r.id, lines: changed });
  return { reviewId: r.id, lines: changed, message: 'The new split waits for approval; the current split stays until then' };
}

async function applySplitChange(review: any, approved: boolean, approver: AuthUser) {
  if (!approved) return { action: 'split_change', applied: false };
  const r = await prisma.rule.findUnique({ where: { id: review.targetId } }); if (!r) throw new NotFoundError('Rule');
  const lines = (review.snapshot as any)?.lines || {};
  const def: any = r.definition || {};
  const next = { ...def, lines: (def.lines || []).map((l: any) => (lines[String(l?.name)] ? { ...l, table: lines[String(l.name)] } : l)) };
  await prisma.rule.update({ where: { id: r.id }, data: { definition: next } });
  const { audit } = await import('../services/governance.service.js');
  await audit(r.projectId, approver, 'split.approved', 'rule', r.id, { reviewId: review.id, requestedBy: review.submittedBy, lines: Object.keys(lines) });
  return { action: 'split_change', applied: true, lines: Object.keys(lines) };
}

/** The approval is the authority: the change is written on behalf of the person who asked (whose edit rights cover
 *  the rules); an approver may be read-only elsewhere. The audit names the approver. */
async function submitter(review: any, approver: AuthUser): Promise<AuthUser> {
  const u = await prisma.user.findFirst({ where: { OR: [{ email: review.submittedBy }, { id: review.submittedBy }] }, select: { id: true, email: true } });
  return u ? { userId: u.id, email: u.email } : approver;
}

/** Promotions and rollbacks always leave a numbered version of the rule, also when the rule is still a draft. */
async function keepVersion(ruleId: string, actor: AuthUser, message: string) {
  const r = await prisma.rule.findUnique({ where: { id: ruleId } }); if (!r) return;
  const last = await prisma.ruleVersion.findFirst({ where: { ruleId }, orderBy: { version: 'desc' }, select: { version: true } });
  const version = Math.max(r.version, last?.version ?? 0) + 1;
  await prisma.ruleVersion.create({ data: { ruleId, version, definition: r.definition as any, inputSchema: (r as any).inputSchema ?? undefined, outputSchema: (r as any).outputSchema ?? undefined,
    status: r.status as any, message, createdById: actor.userId } as any });
  await prisma.rule.update({ where: { id: ruleId }, data: { version } });
}
