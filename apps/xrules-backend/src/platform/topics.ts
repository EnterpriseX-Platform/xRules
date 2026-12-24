// Business topics (เรื่อง): what business users open and work in. A topic groups the rules and decision flows
// that answer its questions, and reports their tests, approvals and live state in one place.
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertEditItem, assertNotWaiting, assertProjectAccess } from '../services/_access.js';
import { changesOf } from '../utils/changes.js';
import { cuid } from '../utils/cuid.js';
import { assertViewItem, mayView, mayViewRows, namesOnly, onlySeen } from '../services/view.js';
import { assertNotFrozen } from '../services/freeze.js';
import type { AuthUser } from '../middleware/auth.js';
import { keepLive, keptOf, moved, productChanged } from './product-live.js';
import { assertAddressFree, invalidateGateway, keepAddress, productSlug } from './gateway-flow.js';
import { assertProductNotLive } from './live-use.js';
import { mayRunTests, rehearse } from './reach-out.js';
import type { Run } from './scope.js';
import { onRuleDay, withDateField } from './decision-day.js';
import { assertInForce } from '../services/effective.js';
import { openTo } from './decision-cases.js';

const log = async (projectId: string, user: AuthUser, action: string, topicId: string, meta: any) => (await import('../services/governance.service.js')).audit(projectId, user, action, 'topic', topicId, meta);

// the three business questions, by rule type
export const QUESTION: Record<string, 'qualify' | 'amount' | 'choose'> = {
  DECISION_TABLE: 'qualify', DECISION_TREE: 'qualify', SCRIPT: 'qualify', LOOKUP: 'qualify',
  FORMULA: 'amount', SCORECARD: 'amount', MODEL_CALL: 'amount', AI_AGENT: 'amount',
};

export async function testsFor(targetType: string, ids: string[]) {
  if (!ids.length) return new Map<string, { total: number; pass: number }>();
  const { casesOf } = await import('./testing.js'); const cases = await prisma.testCase.findMany({ where: casesOf(targetType, ids), select: { targetId: true, ruleId: true, lastStatus: true } });
  const m = new Map<string, { total: number; pass: number; fail?: number; run?: number }>();
  for (const c of cases) { const k = (targetType === 'rule' && c.ruleId) || c.targetId!; const v = m.get(k) || { total: 0, pass: 0, fail: 0, run: 0 }; v.total++; if (c.lastStatus && c.lastStatus !== 'PENDING') v.run = (v.run || 0) + 1; if (c.lastStatus === 'PASS') v.pass++; else if (c.lastStatus) v.fail = (v.fail || 0) + 1; m.set(k, v); }
  return m;
}

/** The products of a project this person may see; `names` = the names-only form for a picker (services/view.ts). */
export async function list(projectIdOrSlug: string, user: AuthUser, names = false): Promise<any[]> {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const all = await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true, projectId: true, name: true, description: true, goal: true, product: true, updatedAt: true, shape: true, stages: true } });
  if (names) return namesOnly('topic', p.id, all, user);
  const topics = await onlySeen('topic', all, user);
  const rules = await prisma.rule.findMany({ where: { projectId: p.id, topicId: { in: topics.map(t => t.id) } }, select: { id: true, topicId: true, status: true, reviewState: true, updatedAt: true } });
  // when the topic's cases last ran (a run updates every case), to tell a pass count that an edit made out of date
  const lastRun = new Map((await prisma.testCase.groupBy({ by: ['targetId'], where: { deletedAt: null, targetType: 'topic', targetId: { in: topics.map(t => t.id) } }, _max: { updatedAt: true } })).map((g: any) => [g.targetId, g._max.updatedAt as Date | null]));
  const flows = await prisma.flow.findMany({ where: { projectId: p.id, topicId: { in: topics.map(t => t.id) } }, select: { id: true, topicId: true, status: true, reviewState: true } });
  const rt = await testsFor('rule', rules.map(r => r.id)); const ft = await testsFor('decision_flow', flows.map(f => f.id)); const tt = await testsFor('topic', topics.map(t => t.id));
  return topics.map(t => {
    const rs = rules.filter(r => r.topicId === t.id), fs = flows.filter(f => f.topicId === t.id);
    const tests = [...rs.map(r => rt.get(r.id)), ...fs.map(f => ft.get(f.id)), tt.get(t.id)].filter(Boolean) as { total: number; pass: number; run?: number }[];
    const items = [...rs, ...fs];
    return { id: t.id, name: t.name, description: t.description, goal: t.goal, product: t.product, updatedAt: t.updatedAt, shape: t.shape, stages: t.shape === 'steps' ? stagesOf(t).length : 0,
      decisions: items.length, live: items.filter(i => String(i.status).toUpperCase() === 'PUBLISHED').length,
      inReview: items.filter(i => i.reviewState === 'PENDING').length,
      tests: { total: tests.reduce((a, b) => a + b.total, 0), pass: tests.reduce((a, b) => a + b.pass, 0), run: tests.reduce((a, b) => a + (b.run || 0), 0),
        stale: (() => { const ran = lastRun.get(t.id); if (!ran) return false; const edited = Math.max(t.updatedAt.getTime(), ...rs.map(r => (r as any).updatedAt?.getTime?.() || 0)); return edited > ran.getTime() + 1000; })() } };
  });
}

export async function get(id: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id, deletedAt: null } });
  if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  const out = await whole(t);
  // a step of another area (a scorecard) that this person may not see is there by name, without what is inside
  const of = (kind: string) => out.decisions.filter(d => d.kind === kind).map(d => ({ id: d.id, projectId: t.projectId }));
  const may = { rule: await mayView('rule', of('rule'), user), flow: await mayView('flow', of('flow'), user) };
  const last: any = out.lastSimulation; const rows = !last?.dataset || await mayViewRows({ projectId: t.projectId, createdBy: last.by, source: { kind: 'dataset', dataset: last.dataset } }, user);
  return { ...out, lastSimulation: rows ? last : figuresOf(last), decisions: out.decisions.map(d => (may[d.kind](d.id) ? { ...d, canView: true } : { ...d, definition: null, ...(d.kind === 'flow' && { graph: null }), canView: false })) };
}
/** The last try on a data set without its rows: the counts, for people who may not view the data set. */
function figuresOf({ changed: _c, newlyChosen: _n, noLongerChosen: _o, whyNot: _w, ...r }: any) {
  const side = (x: any) => { if (!x || r.kind !== 'strategy') return x; const { chosen: _x, ...figures } = x; return figures; };
  return { ...r, live: side(r.live), draft: side(r.draft), rowsHidden: true };
}
/** The product with everything in it, for the server's own questions (may it be sent, where does it stand): the caller has asked who it is for. */
export async function whole(t: NonNullable<Awaited<ReturnType<typeof prisma.topic.findFirst>>>) {
  const rules = await prisma.rule.findMany({ where: { topicId: t.id }, select: { id: true, name: true, slug: true, type: true, status: true, reviewState: true, version: true, updatedAt: true, definition: true, library: true, libraryRef: true }, orderBy: { createdAt: 'asc' } });
  const flows = await prisma.flow.findMany({ where: { topicId: t.id, status: { not: 'ARCHIVED' as any } }, select: { id: true, name: true, status: true, reviewState: true, version: true, updatedAt: true, kind: true, graph: true }, orderBy: { createdAt: 'asc' } });
  const rt = await testsFor('rule', rules.map(r => r.id)); const ft = await testsFor('decision_flow', flows.map(f => f.id));
  const decisions = [
    ...rules.map(r => ({ id: r.id, kind: 'rule' as const, name: r.name, slug: r.slug, type: r.type, question: QUESTION[String(r.type).toUpperCase()] || 'qualify', status: String(r.status).toLowerCase(), reviewState: r.reviewState, version: r.version, updatedAt: r.updatedAt, tests: rt.get(r.id) || { total: 0, pass: 0 }, definition: r.definition, library: r.library, libraryRef: r.libraryRef ? { itemId: (r.libraryRef as any).itemId, mode: (r.libraryRef as any).mode, pin: (r.libraryRef as any).pin, version: (r.libraryRef as any).version, diff: (r.libraryRef as any).diff } : null })),
    ...flows.map(f => ({ id: f.id, kind: 'flow' as const, name: f.name, type: 'FLOW', question: 'choose' as const, status: String(f.status).toLowerCase(), reviewState: f.reviewState, version: f.version, updatedAt: f.updatedAt, tests: ft.get(f.id) || { total: 0, pass: 0 }, definition: null, graph: f.graph })),
  ];
  const ids = new Set(decisions.map(d => d.id));
  const stages = stagesOf(t).map(st => ({ ...st, items: st.items.filter(i => ids.has(i)) }));
  // the topic's outcome table; a topic without one shows the table its reasons already imply
  const { deriveOutcomes } = await import('./topic-run.js');
  const saved = Array.isArray((t.settings as any)?.outcomes) && (t.settings as any).outcomes.length > 0;
  const outcomes = saved ? (t.settings as any).outcomes : deriveOutcomes(t.settings, await prisma.reasonCode.findMany({ where: { projectId: t.projectId, deletedAt: null }, select: { code: true, outcome: true, result: true, priority: true } }));
  // the baseline lives in its own record (an import or a whole-settings save can't wipe it); shown where the screens read it
  const kept = await prisma.topicBaseline.findUnique({ where: { topicId: t.id } });
  const settingsOut: any = { ...((t.settings as any) || {}) };
  if (kept) settingsOut.baseline = { at: kept.takenAt.toISOString(), by: kept.takenBy, note: kept.note, rules: Object.fromEntries(Object.entries((kept.rules as any) || {}).map(([k, v]: [string, any]) => [k, { name: v?.name }])) };
  // what callers do not get yet: changes of the product itself, and the request they wait in
  const own = await productChanged(t); const asked = await prisma.reviewRequest.findFirst({ where: { targetType: 'topic', targetId: t.id, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, select: { id: true, submittedBy: true, createdAt: true } });
  const approval = { ...own, review: asked && { id: asked.id, by: asked.submittedBy, at: asked.createdAt } };
  return { id: t.id, projectId: t.projectId, name: t.name, description: t.description, goal: t.goal, product: t.product, approval, settings: settingsOut, shape: t.shape, stages, createdAt: t.createdAt, updatedAt: t.updatedAt, lastSimulation: t.lastSimulation, decisions, outcomes, outcomesSaved: saved };
}

// a "steps" topic: an ordered list of named stages, each holding decisions and calculations
type Stage = { id: string; name: string; items: string[] };
export const DEFAULT_STAGES = ['Policy', 'Income', 'Affordability', 'Score', 'Line', 'Verification', 'Final'];
const sid = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
function stagesOf(t: { stages: any }): Stage[] {
  return (Array.isArray(t.stages) ? t.stages : []).filter((s: any) => s && s.name).map((s: any) => ({ id: String(s.id || sid()), name: String(s.name), items: Array.isArray(s.items) ? s.items.map(String) : [] }));
}
function cleanStages(input: any[]): Stage[] {
  const out: Stage[] = []; const seen = new Set<string>();
  for (const s of input || []) {
    const name = String(s?.name || '').trim(); if (!name) throw new ValidationError('Every step needs a name');
    const items = (Array.isArray(s?.items) ? s.items : []).map(String).filter((i: string) => !seen.has(i)); items.forEach((i: string) => seen.add(i));
    out.push({ id: String(s?.id || sid()), name: name.slice(0, 80), items });
  }
  if (out.length > 30) throw new ValidationError('At most 30 steps');
  return out;
}

export async function create(data: { projectId: string; name: string; description?: string; goal?: string; shape?: string; stages?: string[]; product?: string }, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'products', { product: data.product?.trim() || null }); await assertNotFrozen(p.id, user);
  const t = await insertTopic(p.id, data, user);
  await log(p.id, user, 'product.create', t.id, { name: t.name, product: t.product });
  return t;
}
/** The new product itself, without the check: for a project that is being filled by the system (template, import). */
export async function insertTopic(projectId: string, data: { name: string; description?: string; goal?: string; shape?: string; stages?: string[]; product?: string }, user: AuthUser) {
  const name = String(data.name || '').trim(); if (!name) throw new ValidationError('A product needs a name');
  const shape = data.shape === 'steps' ? 'steps' : 'questions';
  const stages = shape === 'steps' ? cleanStages((data.stages?.length ? data.stages : DEFAULT_STAGES).map(n => ({ name: n }))) : undefined;
  const t = await prisma.topic.create({ data: { projectId, name, description: data.description?.trim() || null, goal: data.goal?.trim() || null, product: data.product?.trim() || null, createdById: user.userId, shape, ...(stages && { stages: stages as any }) } });
  await (await import('./topic-run.js')).adoptProjectCases(projectId, t.id);
  return t;
}

/** Replace the ordered steps of a steps topic (names, order and which decisions each holds). */
export async function setStages(id: string, data: { stages: any[] }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', id, user); await assertNotWaiting({ topicIds: [id] }); await assertNotFrozen(t.projectId, user);
  cleanStages(data.stages); await keepLive(t.projectId, id);
  const out = await writeStages(id, data);
  const of = (l: Stage[]) => l.map(s => `${s.name} (${s.items.length})`);
  await log(t.projectId, user, 'product.steps', id, { name: t.name, from: of(stagesOf(t)), to: of(out.stages) });
  return out;
}
/** The steps themselves, without the check (see insertTopic). */
export async function writeStages(id: string, data: { stages: any[] }) {
  const stages = cleanStages(data.stages);
  await prisma.topic.update({ where: { id }, data: { shape: 'steps', stages: stages as any } });
  return { stages };
}

export async function update(id: string, data: { name?: string; description?: string; goal?: string; product?: string | null; settings?: any }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', id, user);
  // another product name can belong to another team: the person needs the right for the old name and for the new one
  const product = data.product === undefined ? t.product : String(data.product || '').trim() || null;
  if (product !== t.product) await assertEdit(t.projectId, user, 'products', { product, topicId: id, resourceType: 'topic', resourceId: id });
  let settings = data.settings !== undefined ? settingsOf(data.settings, t.settings) : undefined;
  if (data.settings && 'decisionDateField' in data.settings) settings = await withDateField(t.projectId, settings, data.settings.decisionDateField);
  // the goal and the description are not part of what is approved
  if (settings || product !== t.product || (data.name !== undefined && (String(data.name).trim() || t.name) !== t.name)) { await assertNotWaiting({ topicIds: [id] }); await assertNotFrozen(t.projectId, user); }
  await keepLive(t.projectId, id); const kept = keptOf(await prisma.topic.findUnique({ where: { id } }));
  // the address behind the gateway goes with the approved name; the one callers use now goes on answering after that
  const name = data.name !== undefined ? String(data.name).trim() || t.name : t.name; const address = keepAddress(settings ?? t.settings, kept, { name, product });
  if ((t.settings as any)?.gateway?.enabled && productSlug({ name, product }) !== productSlug(t)) await assertAddressFree(t.projectId, id, productSlug({ name, product }));
  // the settings of the product go along with its new name
  if (product && t.product && product !== t.product) await (await import('./product-settings.js')).renameColumn(t.projectId, t.product, product, !!kept);
  // without the copy callers get, and without the last try on a data set: get() gives its rows to those who may view it
  const { approved: _a, approvedVersion: _v, lastSimulation: _l, ...out }: any = await prisma.topic.update({ where: { id }, data: { ...(data.name !== undefined && { name: String(data.name).trim() || t.name }), ...(data.description !== undefined && { description: data.description }), ...(data.goal !== undefined && { goal: data.goal }), ...(data.product !== undefined && { product: String(data.product || '').trim() || null }), ...(address ? { settings: address } : settings !== undefined && { settings }) } });
  if (address) invalidateGateway();
  const changes = [...changesOf(t, out, ['name', 'description', 'goal', 'product']), ...changesOf(t.settings, out.settings, ['decisionDate', 'decisionDateField', 'outputs', 'noReason', 'outcomes'])];
  if (changes.length) await log(t.projectId, user, 'product.update', id, { name: out.name, changes });
  return out;
}
function settingsOf(v: any, prev: any) {
  const s: any = { ...(prev && typeof prev === 'object' ? prev : {}) };
  if (v && 'decisionDate' in v) {
    const d = String(v.decisionDate ?? '').trim();
    if (d && !/^\d{4}-?\d{2}-?\d{2}$/.test(d)) throw new ValidationError('Decision date is a date like 2025-11-26');
    s.decisionDate = d ? d.replace(/^(\d{4})-?(\d{2})-?(\d{2})$/, '$1-$2-$3') : null;
  }
  if (v && v.outputs && typeof v.outputs === 'object') { const o: any = { ...(s.outputs || {}) }; for (const k of ['result', 'decision', 'reasons', 'reasonText']) if (k in v.outputs) o[k] = String(v.outputs[k] ?? '').trim().slice(0, 200) || null; s.outputs = o; }
  if (v && v.noReason && typeof v.noReason === 'object') { const nr: any = { ...(s.noReason || {}) }; for (const k of ['outcome', 'result', 'code']) if (k in v.noReason) nr[k] = String(v.noReason[k] ?? '').trim().slice(0, 40) || null; s.noReason = nr; }
  // one outcome set per topic: name, the code other systems receive (sent as) and its order (1 = most severe)
  if (v && Array.isArray(v.outcomes)) {
    const seen = new Set<string>();
    s.outcomes = v.outcomes.map((o: any, i: number) => ({ name: String(o?.name ?? '').trim().slice(0, 40), sentAs: String(o?.sentAs ?? '').trim().slice(0, 40) || null, priority: Number.isFinite(Number(o?.priority)) ? Math.round(Number(o.priority)) : i + 1 }))
      .filter((o: any) => { const k = o.name.toLowerCase(); if (!o.name || seen.has(k)) return false; seen.add(k); return true; });
  }
  return s;
}

/** Removing a topic stamps it; its rules and flows stay, unassigned. */
export async function remove(id: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', id, user);
  await assertNotWaiting({ topicIds: [id] }); await assertNotFrozen(t.projectId, user); await assertProductNotLive(t);
  const ruleIds = (await prisma.rule.findMany({ where: { topicId: id }, select: { id: true } })).map(r => r.id);
  const flowIds = (await prisma.flow.findMany({ where: { topicId: id }, select: { id: true } })).map(f => f.id);
  const ws = (await prisma.project.findUnique({ where: { id: t.projectId }, select: { workspaceId: true } }))!.workspaceId;
  await (await import('../services/trash.service.js')).record(ws, 'topic', { id, name: t.name, projectId: t.projectId }, { ruleIds, flowIds }, user);
  await prisma.topic.update({ where: { id }, data: { deletedAt: new Date() } });
  await prisma.rule.updateMany({ where: { topicId: id }, data: { topicId: null } });
  await prisma.flow.updateMany({ where: { topicId: id }, data: { topicId: null } });
  await log(t.projectId, user, 'product.remove', id, { name: t.name, product: t.product, rules: ruleIds.length, flows: flowIds.length });
  return { removed: id };
}

/** Put a rule or a decision flow into a topic (topicId null takes it out). It moves into another team's hands, so the right is
 *  asked on both sides: where it is now (its product, or the shared rules / integration when it is in none) and the product it joins. */
export async function assign(data: { topicId: string | null; kind: 'rule' | 'flow'; id: string }, user: AuthUser) {
  const to = data.topicId ? await prisma.topic.findFirst({ where: { id: String(data.topicId), deletedAt: null } }) : null;
  if (data.topicId) { if (!to) throw new NotFoundError('Product'); await assertEditItem('topic', to.id, user); }
  const x = data.kind === 'rule' ? await prisma.rule.findUnique({ where: { id: data.id } }) : await prisma.flow.findUnique({ where: { id: data.id } });
  if (!x) throw new NotFoundError(data.kind === 'rule' ? 'Rule' : 'Flow');
  await assertEditItem(data.kind === 'rule' ? 'rule' : 'decision_flow', x.id, user); await assertNotFrozen(x.projectId, user);
  if ((x.topicId ?? null) !== (data.topicId ?? null)) await assertNotWaiting({ topicIds: [x.topicId, data.topicId] });
  if (to && to.projectId !== x.projectId) throw new NotFoundError('Product');   // a product holds the rules and flows of its own project
  // what is approved goes on where it runs and does not start where it goes, until each live product is approved
  for (const t of new Set([x.topicId, data.topicId])) if (t) await keepLive(x.projectId, t);
  await moved({ kind: data.kind, id: x.id }, x.topicId, data.topicId);
  try {
    if (data.kind === 'rule') await prisma.rule.update({ where: { id: x.id }, data: { topicId: data.topicId } });
    else await prisma.flow.update({ where: { id: x.id }, data: { topicId: data.topicId } });
  } catch (e) { await moved({ kind: data.kind, id: x.id }, data.topicId, x.topicId); throw e; }
  if ((x.topicId ?? null) !== (data.topicId ?? null)) {
    const of = async (id: string | null) => (id ? (await prisma.topic.findUnique({ where: { id }, select: { name: true } }))?.name ?? null : null);
    // it changes both products: each one's approver may not be the person who moved it
    const meta = { kind: data.kind, name: x.name, from: await of(x.topicId), to: await of(data.topicId) };
    for (const id of [x.topicId, data.topicId]) if (id) await log(x.projectId, user, 'product.assign', id, meta);
  }
  return { ok: true };
}

// ---- Simulation in business terms: run the live version and the draft over the same data, then summarise
async function runRuleDef(rule: any, definition: any, input: any, run: Run) {
  assertInForce({ name: rule.name, definition });
  const { tryLocalExecutor, applyElseRow, shapeByHitPolicy, transformDefinitionForEngine, executeDmnLocally, powerWords } = await import('../services/execute.service.js');
  const r = { ...rule, definition };
  const { evaluateTable, usesGroupsOrReasons } = await import('../services/table-eval.js');
  const local = r.type === 'DECISION_TABLE' && usesGroupsOrReasons(definition) ? evaluateTable(definition, input, await (await import('../services/execute.service.js')).reasonCatalogue(rule.projectId))
    : r.type === 'DECISION_TABLE' && String(definition?.hitPolicy).toUpperCase() === 'EVALUATE_ALL' ? executeDmnLocally(r, input, await powerWords(r)) : await tryLocalExecutor(r, input, {}, undefined, run);
  if (local !== undefined) return local;
  const axios = (await import('axios')).default; const { env } = await import('../config/env.js');
  const resp = await axios.post(`${env.engineHubUrl}/api/v1/execute`, { rule: { type: rule.type, engine: rule.engine || 'rules', definition: transformDefinitionForEngine(r) }, input, context: { rule_id: rule.id } }, { timeout: 30000 });
  let out = resp.data && typeof resp.data === 'object' && 'output' in resp.data ? resp.data.output : resp.data;
  try { out = shapeByHitPolicy(r, applyElseRow(r, out)); } catch { /* keep raw */ }
  return out;
}
const flat = (o: any, p = ''): Record<string, any> => (o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o).reduce((a, [k, v]) => ({ ...a, ...flat(v, p ? `${p}.${k}` : k) }), {}) : { [p || 'result']: o });
function summarise(outs: any[]) {
  const fields: Record<string, { kind: 'number' | 'value'; sum?: number; count: number; values?: Record<string, number> }> = {};
  for (const o of outs) for (const [k, v] of Object.entries(flat(o))) {
    if (Array.isArray(v) || k === 'error') continue;
    const f = fields[k] ||= typeof v === 'number' ? { kind: 'number', sum: 0, count: 0 } : { kind: 'value', count: 0, values: {} };
    f.count++;
    if (f.kind === 'number') f.sum! += Number(v) || 0; else { const s = String(v); f.values![s] = (f.values![s] || 0) + 1; }
  }
  return fields;
}
const nameOf = (it: any) => it?.name ?? it?.title ?? it?.project ?? it?.code ?? it?.id;
/** The rows a simulation reads: of a data set the person may view, in a project they can open. */
async function simulatedRows(projectId: string, slug: string, user: AuthUser, take: number): Promise<any[]> {
  const ds = await (await import('../data/datasets-runtime.js')).findDataset(projectId, slug);
  if (ds && ds.projectId !== projectId) await assertProjectAccess(ds.projectId, user).catch(() => { throw new NotFoundError(`Data set '${slug}'`); });
  if (ds) await assertViewItem('dataset', ds.id, user);
  if (!ds?.activeSnapshotId) throw new ValidationError(`Data set '${slug}' has no data yet`);
  return (await prisma.datasetRow.findMany({ where: { snapshotId: ds.activeSnapshotId }, take, orderBy: { idx: 'asc' }, select: { data: true } })).map(r => r.data as any);
}

export async function simulate(id: string, data: { decisionId: string; dataset?: string; input?: any; limit?: number; attach?: boolean }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  // running is open to everyone who can view the product; what it leaves behind (the product's last result, evidence on an approval) needs edit
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  const run = { projectId: t.projectId, userId: user.userId }; const left = new Set<string>();   // the person it runs for, and what was not performed
  const rule = await prisma.rule.findFirst({ where: { id: data.decisionId, topicId: id } });
  const flow = rule ? null : await prisma.flow.findFirst({ where: { id: data.decisionId, topicId: id } });
  if (!rule && !flow) throw new NotFoundError('Rule');
  await mayRunTests(rule ? 'rule' : 'decision_flow', data.decisionId, t.projectId, user);
  if (data.attach) await assertEditItem(rule ? 'rule' : 'decision_flow', data.decisionId, user);
  const started = Date.now(); let result: any;

  if (flow) {
    // a strategy runs once over the whole list; compare who is chosen
    const { runArtifact } = await import('./runner.js');
    const input: any = { ...(data.input || {}) };
    // a data set fills the list the strategy's Items step reads
    if (data.dataset) {
      const rows = await simulatedRows(t.projectId, data.dataset, user, 5000);
      const itemsNode = ((flow.graph as any)?.nodes || []).find((n: any) => n.type === 'items');
      const path = String(itemsNode?.data?.from || 'input.items').replace(/^input\./, '');
      input[path] = rows;
    }
    const draft = await rehearse(left, () => runArtifact(t.projectId, flow.id, input, { draft: true, userId: run.userId }));
    const hasLive = !!(await prisma.flowVersion.findFirst({ where: { flowId: flow.id, status: 'PUBLISHED' } }));
    const live = hasLive ? await rehearse(left, () => runArtifact(t.projectId, flow.id, input, { userId: run.userId })) : null;
    const side = (r: any) => r ? { error: r.error, picked: (r.output?.picked || []).length, dropped: (r.output?.dropped || []).length, allocation: r.output?.allocation || null, chosen: (r.output?.picked || []).map(nameOf) } : null;
    const d = side(draft), l = side(live);
    const now = new Set(d?.chosen || []), before = new Set(l?.chosen || []);
    result = { kind: 'strategy', live: l, draft: d,
      newlyChosen: l ? [...now].filter(x => !before.has(x)) : [], noLongerChosen: l ? [...before].filter(x => !now.has(x)) : [],
      whyNot: (draft.output?.dropped || []).slice(0, 200).map((x: any) => ({ name: nameOf(x), step: x.droppedAt, reason: x.reason })) };
  } else {
    // a rule runs per row of the data set
    if (!data.dataset) throw new ValidationError('Choose a data set to simulate on');
    const rows = await simulatedRows(t.projectId, data.dataset, user, Math.min(Number(data.limit) || 2000, 5000));
    const pub = await prisma.ruleVersion.findFirst({ where: { ruleId: rule!.id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' } });
    const dOut: any[] = [], lOut: any[] = []; const changed: any[] = []; let errors = 0; let firstError: string | null = null;
    for (const row of rows) {
      const a = await (async () => { const { executeRule } = await import('../services/execute.service.js'); return ((await rehearse(left, () => executeRule(rule!.id, row, {}, { userId: '__system__', email: 'simulation@xrules', tenantId: '*', roles: ['OWNER'] } as any, { rule, by: run }))) as any).output; })().catch(e => { errors++; firstError ||= String(e?.response?.data?.error?.message || e?.response?.data?.error || e?.message || e); return { error: e.message }; });
      dOut.push(a);
      if (pub) {
        const b = await rehearse(left, () => onRuleDay(rule, row, () => runRuleDef(rule, pub.definition, row, run))).catch(e => ({ error: e.message }));
        lOut.push(b);
        if (JSON.stringify(a) !== JSON.stringify(b) && changed.length < 50) changed.push({ name: nameOf(row), input: row, live: b, draft: a });
      }
    }
    result = { kind: 'rule', rows: rows.length, errors, firstError, draft: summarise(dOut), live: pub ? summarise(lOut) : null, liveVersion: pub?.version ?? null,
      changedCount: pub ? dOut.filter((o, i) => JSON.stringify(o) !== JSON.stringify(lOut[i])).length : null, changed };
  }
  result = { ...result, notPerformed: [...left], decisionId: data.decisionId, dataset: data.dataset || null, ms: Date.now() - started, at: new Date().toISOString(), by: user.email || user.userId };
  if (await assertEditItem('topic', id, user).then(() => true, () => false)) await prisma.topic.update({ where: { id }, data: { lastSimulation: result } }).catch(() => {});
  if (data.attach) {
    const rv = await prisma.reviewRequest.findFirst({ where: { projectId: t.projectId, targetId: (rule ?? flow)!.id, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
    if (rv) await prisma.reviewRequest.update({ where: { id: rv.id }, data: { evidence: { ...((rv.evidence as any) || {}), simulation: result } } });
    result.attachedTo = rv?.id || null;
  }
  return result;
}

// ---- Change impact: the topic as it was at a baseline (champion) vs the drafts now (challenger), on the topic's cases
const EMPTY_DEF: Record<string, any> = { DECISION_TABLE: { inputs: [], outputs: [], rules: [] }, FORMULA: { lines: [] } };

/** Keep the topic's decisions as they are now as the baseline the next change is compared with. */
export async function takeBaseline(id: string, data: { note?: string }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', id, user);
  const rules = await prisma.rule.findMany({ where: { topicId: id, status: { not: 'ARCHIVED' as any } }, select: { id: true, name: true, definition: true } });
  const row = { projectId: t.projectId, takenBy: user.email || user.userId, note: data?.note || null, stages: (t.stages ?? undefined) as any, rules: Object.fromEntries(rules.map(r => [r.id, { name: r.name, definition: r.definition }])) as any, takenAt: new Date() };
  await prisma.topicBaseline.upsert({ where: { topicId: id }, create: { topicId: id, ...row }, update: row });
  const baseline = { at: row.takenAt.toISOString() };
  await log(t.projectId, user, 'product.baseline', id, { name: t.name, note: row.note, decisions: rules.length });
  return { at: baseline.at, decisions: rules.length };
}

export async function impact(id: string, data: { lineWord?: string; approveOutcome?: string }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await mayRunTests('topic', id, t.projectId, user); await assertViewItem('topic', id, user);
  const run = { projectId: t.projectId, userId: user.userId }; const left = new Set<string>();
  // the baseline has its own record; an older one kept inside the topic settings still counts
  const kept = await prisma.topicBaseline.findUnique({ where: { topicId: id } });
  const base: any = kept ? { at: kept.takenAt.toISOString(), by: kept.takenBy, rules: kept.rules } : (t.settings as any)?.baseline;
  if (!base?.rules) throw new ValidationError('Keep a baseline first, then make the change');
  const rules = await prisma.rule.findMany({ where: { topicId: id, status: { not: 'ARCHIVED' as any } }, select: { id: true, name: true, type: true, definition: true } });
  // before: each decision as it was at the baseline; a decision added since then does nothing
  const over: Record<string, any> = {}; const changedDecisions: { name: string; change: 'added' | 'edited' }[] = [];
  for (const r of rules) {
    const b = base.rules[r.id];
    if (!b) { over[r.id] = EMPTY_DEF[String(r.type)] || { rules: [] }; changedDecisions.push({ name: r.name, change: 'added' }); }
    else if (JSON.stringify(b.definition) !== JSON.stringify(r.definition)) { over[r.id] = b.definition; changedDecisions.push({ name: r.name, change: 'edited' }); }
  }
  const { runTopic } = await import('./topic-run.js');
  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: id }, orderBy: { createdAt: 'asc' } });
  const lineWord = data?.lineWord || 'FinalCreditLine'; const ok = String(data?.approveOutcome || 'Approve').toLowerCase();
  const pick = (o: any) => ({ outcome: o?.outcome ?? null, line: typeof o?.[lineWord] === 'number' ? o[lineWord] : null, reasons: (o?.reasons || []).join(':') });
  // what each step did, short: reasons raised / cleared and its values, to say why a case changed
  const steps = (tr: any[]) => new Map((tr || []).map((s: any) => [String(s.name), { added: s.added || [], cleared: s.cleared || [], decision: s.decision ?? null, error: s.error || null, output: s.output && typeof s.output === 'object' ? s.output : {} }]));
  const one = (r: any) => ({ out: pick(r.output), steps: steps(r.trace) });
  const fail = (seen: boolean) => (e: any) => ({ out: { outcome: 'Error', line: null, reasons: seen ? String(e?.message || e) : 'Could not run' }, steps: new Map() });   // the message may name a value of the request
  const rows: any[] = [], shut: any[] = []; const open = await openTo(cases, user);
  for (const c of cases) {
    const [b, a]: any[] = await rehearse(left, () => Promise.all([runTopic(id, c.input, { overrides: over, run }).then(one).catch(fail(open(c))), runTopic(id, c.input, { run }).then(one).catch(fail(open(c)))]));
    const changed = JSON.stringify(b.out) !== JSON.stringify(a.out);
    const why: any[] = [];
    if (changed && open(c)) for (const name of new Set([...b.steps.keys(), ...a.steps.keys()])) {   // the steps show values of the request
      const x = b.steps.get(name) || {}, y = a.steps.get(name) || {};
      if (JSON.stringify(x) === JSON.stringify(y)) continue;
      const diff = (p: string[], q: string[]) => (p || []).filter(v => !(q || []).includes(v));
      const words = Array.from(new Set([...Object.keys(x.output || {}), ...Object.keys(y.output || {})]))
        .filter(k => !k.startsWith('_') && JSON.stringify(x.output?.[k]) !== JSON.stringify(y.output?.[k])).slice(0, 6)
        .map(k => ({ word: k, before: x.output?.[k] ?? null, after: y.output?.[k] ?? null }));
      why.push({ step: name, raised: diff(y.added, x.added), noLongerRaised: diff(x.added, y.added), cleared: diff(y.cleared, x.cleared), noLongerCleared: diff(x.cleared, y.cleared),
        words, error: y.error || null, inBaseline: b.steps.has(name), now: a.steps.has(name) });
    }
    // a recorded decision this person may not read: that its answer changes, not what it was
    if (open(c)) rows.push({ id: c.id, name: c.name, before: b.out, after: a.out, changed, why }); else shut.push({ id: c.id, name: c.name, inputHidden: true, before: null, after: null, changed, why });
  }
  // the figures are of the others only: with them in, the difference would say what a hidden case got
  const sideStats = (k: 'before' | 'after') => {
    const xs = rows.map(r => r[k]); const approved = xs.filter((x: any) => String(x.outcome || '').toLowerCase() === ok);
    const lines = approved.map((x: any) => x.line).filter((v: any) => typeof v === 'number');
    const mix: Record<string, number> = {}; xs.forEach((x: any) => { const o = String(x.outcome ?? 'error'); mix[o] = (mix[o] || 0) + 1; });
    return { cases: xs.length, approved: approved.length, approvalRate: xs.length ? approved.length / xs.length : null, avgApprovedLine: lines.length ? lines.reduce((s: number, v: number) => s + v, 0) / lines.length : null, totalApprovedLine: lines.reduce((s: number, v: number) => s + v, 0), outcomes: mix };
  };
  return { baselineAt: base.at, baselineBy: base.by, changedDecisions, before: sideStats('before'), after: sideStats('after'), changed: [...rows, ...shut].filter(r => r.changed), hidden: shut.length, lineWord, notPerformed: [...left] };
}

/** Can this product be submitted: the one check behind the product's single Submit (and the server). */
export async function readiness(id: string, user: AuthUser) {
  const row = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!row) throw new NotFoundError('Product');
  await assertProjectAccess(row.projectId, user); await assertViewItem('topic', row.id, user);
  const t: any = await whole(row);
  const ds: any[] = (t.decisions || []).filter((d: any) => d.status !== 'archived');   // archived: it runs nowhere, so nothing of it is sent
  const blocks: string[] = [];
  if (!ds.length) blocks.push('the product has no steps');
  if (t.shape === 'steps') for (const st of (t.stages || []) as any[]) if (!(st.items || []).length) blocks.push(`step "${st.name}" is empty`);
  const lines = (d: any) => { const def: any = d.definition || {}; const ty = String(d.type).toUpperCase();
    return ty === 'DECISION_TABLE' ? (def.rules || []).length : ty === 'FORMULA' ? (def.lines || []).length : ty === 'FLOW' ? ((d.graph?.nodes) || []).length : 1; };
  for (const d of ds) if (!lines(d)) blocks.push(`"${d.name}" is empty`);
  // tests: the product's cases, from their stored results (the same count the product page shows)
  const own: any = (await testsFor('topic', [t.id])).get(t.id) || { total: 0, pass: 0 };
  const tests = { total: own.total, pass: own.pass };
  if (!tests.total) blocks.push('no test cases');
  else if (own.total > (own.run ?? own.total)) blocks.push(`${own.total - own.run} of ${own.total} test cases were not run yet`);
  else if (tests.pass < tests.total) blocks.push(`${tests.total - tests.pass} of ${tests.total} test cases fail`);
  const drafts = ds.filter(d => d.status !== 'published' && d.reviewState !== 'PENDING');
  // its steps, settings, reasons and lists wait for approval as one item of their own; changed after it was asked for, it is asked for again
  const itself = { changed: t.approval.changed && !(t.approval.review && await asAskedNow(t.approval.review.id, id)), changes: t.approval.changes as string[], review: t.approval.review?.id ?? null };
  // the cases of the product have to run on all of it as it is now, also where a step has cases of its own. What has none and no step runs is left out, and named: nobody could approve it
  const { productCases } = await import('./testing.js');
  const by = drafts.length || itself.changed ? await productCases(t.id, drafts.map(d => d.id), true) : null; const aside = drafts.filter(d => by && !d.tests.total && !by.runs.has(d.id)); const changed = drafts.filter(d => !aside.includes(d));
  const left = aside.map(d => ({ id: d.id as string, name: d.name as string, why: 'no step runs it, so it needs test cases of its own' }));
  if (by?.old && (by.runs.size || itself.changed) && tests.total && own.total === (own.run ?? own.total)) blocks.push(`${by.old} of ${tests.total} test cases were not run since the last change`);
  const waiting = ds.filter(d => d.reviewState === 'PENDING');
  if (!changed.length && !itself.changed) blocks.push(waiting.length || itself.review ? 'already waiting for approval' : left.length ? left.map(d => `"${d.name}": ${d.why}`).join('; ') : 'nothing changed since it went live');
  // the cases ran on the drafts of others as well: sending runs them once more on what is sent, and where that writes or sends the person knows before
  const sent = [...changed.map(d => ({ targetType: d.kind === 'flow' ? 'decision_flow' : 'rule', targetId: d.id as string })), ...(itself.changed ? [{ targetType: 'topic', targetId: id }] : [])]; const whose = { submittedBy: user.email || user.userId, submittedById: user.userId, createdAt: new Date(), along: sent.map(x => x.targetId) };
  const again = !blocks.length ? await (await import('./testing.js')).runsOnAsking(sent.map(x => ({ ...x, ...whose })), user) : null;
  return { canSubmit: !blocks.length, blocks, tests, ...(again && { again }), changed: changed.map(d => d.id), waiting: waiting.map(d => d.id), left, product: itself };
}
async function asAskedNow(reviewId: string, topicId: string) {
  const r = await prisma.reviewRequest.findUnique({ where: { id: reviewId }, select: { snapshot: true } });
  return (await import('./product-live.js')).productAsAsked(topicId, r?.snapshot);
}

export async function submitProduct(id: string, data: { note?: string }, user: AuthUser) {
  const r = await readiness(id, user);
  if (!r.canSubmit) throw new AppError('SUBMIT_BLOCKED', `Cannot submit: ${r.blocks.join('; ')}`, 409);
  const t: any = await get(id, user);
  const gov = await import('../services/governance.service.js');
  const out: any[] = [], together = cuid();
  for (const d of (t.decisions as any[]).filter(x => r.changed.includes(x.id))) out.push(await gov.submit({ targetType: d.kind === 'flow' ? 'decision_flow' : 'rule', targetId: d.id, note: data.note, evidence: { product: { id: t.id, name: t.name }, tests: r.tests } }, user, together));
  if (r.product.changed) out.push(await gov.submit({ targetType: 'topic', targetId: id, note: data.note, evidence: { product: { id: t.id, name: t.name }, tests: r.tests, changes: r.product.changes } }, user, together));
  await gov.runSent(out, user);
  return { submitted: out.length, reviews: out.map(x => x.id), left: r.left };
}
