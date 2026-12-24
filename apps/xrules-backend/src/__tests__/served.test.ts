// npx tsx --test src/__tests__/served.test.ts
// The API serves approved versions only and fails closed: an open draft never answers a caller, a product that was never
// approved is refused, and a decision with a failed step is an error. Studio runs keep reading the working copies.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { compileTopic, runTopic } from '../platform/topic-run.js';
import { invalidateArtifacts, runArtifact } from '../platform/runner.js';
import { callerText, failedSteps, inMode, keepWhatRuns, NotPublishedError, planOverrides, servedPlan, settleUnpublished, StepFailedError } from '../platform/served.js';
import { liveVersionOf, writeLive } from '../services/live-version.js';
import { applyElseRow, executeRule, noUniqueMatch, tryLocalExecutor } from '../services/execute.service.js';
import { discardDraft, publishRule, restoreRuleVersion, updateRule } from '../services/rules.service.js';
import { assertPublishable } from '../services/governance.service.js';
import { record, restore } from '../services/trash.service.js';
import { runTopicBatch } from '../platform/batch.js';
import { applyBundle, snapshotFor } from '../platform/ops.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { score } from '../platform/scorecards.js';
import { forget, onDecision } from '../platform/experiments.js';
import { moveToLibrary, reference, refresh, refreshUsers, setRef, toggleLine } from '../platform/library.js';

// ---------------------------------------------------------------- a small in-memory database: enough of Prisma for these runs
const T: Record<string, any[]> = {}; let seq = 0;
const fits = (row: any, where: any): boolean => Object.entries(where || {}).every(([k, w]: [string, any]) => {
  if (w === undefined) return true;
  if (k === 'OR') return w.some((x: any) => fits(row, x));
  if (k === 'AND') return w.every((x: any) => fits(row, x));
  if (k.includes('_') && w && typeof w === 'object' && !(k in row)) return fits(row, w);   // compound key
  const v = row[k];
  if (w instanceof Date) return +new Date(v) === +w;
  if (w === null || typeof w !== 'object') return (v ?? null) === (w ?? null);
  if ('path' in w) return w.path.reduce((o: any, p: string) => o?.[p], v) === w.equals;
  if ('in' in w) return w.in.includes(v);
  if ('not' in w) return v !== w.not;
  if ('equals' in w) return String(v).toLowerCase() === String(w.equals).toLowerCase();
  return true;                                                                            // relation filters: not needed here
});
const copy = (x: any) => (x == null ? x : structuredClone(x));
const table = (name: string) => {
  const rows = () => (T[name] ||= []);
  const find = (a: any = {}) => {
    const by = Object.entries((Array.isArray(a.orderBy) ? a.orderBy[0] : a.orderBy) || {})[0] as [string, string] | undefined;
    const out = rows().filter(r => fits(r, a.where));
    if (by) out.sort((x, y) => (x[by[0]] > y[by[0]] ? 1 : x[by[0]] < y[by[0]] ? -1 : 0) * (by[1] === 'desc' ? -1 : 1));
    return out;
  };
  const withRelations = (r: any) => (r && name === 'rule' ? { ...copy(r), project: PROJECT, createdBy: { id: 'u1', name: 'U', email: 'u@x' } } : copy(r));
  const add = (d: any) => { const r = { id: `${name.toLowerCase()}${String(++seq).padStart(24 - name.length, '0')}`, createdAt: new Date(1_700_000_000_000 + seq * 1000), updatedAt: new Date(), ...copy(d) }; rows().push(r); return withRelations(r); };
  const set = (r: any, d: any) => { for (const [k, v] of Object.entries(d)) if (v !== undefined) r[k] = copy(v); return withRelations(r); };
  return {
    findMany: async (a: any) => find(a).map(withRelations), findFirst: async (a: any) => withRelations(find(a)[0]) ?? null, findUnique: async (a: any) => withRelations(find(a)[0]) ?? null,
    findUniqueOrThrow: async (a: any) => { const r = find(a)[0]; if (!r) throw new Error('not found'); return withRelations(r); },
    count: async (a: any) => find(a).length, create: async (a: any) => add(a.data), createMany: async (a: any) => ({ count: a.data.map(add).length }),
    update: async (a: any) => set(find(a)[0], a.data), updateMany: async (a: any) => ({ count: find(a).map(r => set(r, a.data)).length }),
    upsert: async (a: any) => { const r = find(a)[0]; return r ? set(r, a.update) : add(a.create); },
    groupBy: async (a: any) => { const m = new Map<any, any>(); for (const r of find(a)) { const k = r[a.by[0]]; const g = m.get(k) || { [a.by[0]]: k, _max: { version: 0 } }; g._max.version = Math.max(g._max.version, r.version); m.set(k, g); } return [...m.values()]; },
  };
};
const WS = { id: 'ws1', slug: 'demo', settings: {} as any };
const PROJECT = { id: 'p1', workspaceId: 'ws1', workspace: WS, slug: 'p1', deletedAt: null };
for (const m of ['rule', 'ruleVersion', 'flow', 'flowVersion', 'topic', 'execution', 'systemSetting', 'environment', 'release', 'reasonCode', 'vocabularyTerm', 'valueSet', 'experiment', 'experimentDecision', 'auditLog', 'testCase', 'reviewRequest', 'user', 'productSetting', 'productSettingValue', 'bulkRun', 'webhook', 'decisionLimit', 'projectFreeze'])
  Object.defineProperty(prisma, m, { value: table(m), configurable: true });
Object.defineProperty(prisma, 'project', { value: { findUnique: async () => PROJECT, findFirst: async () => PROJECT, findMany: async () => [PROJECT] }, configurable: true });
Object.defineProperty(prisma, 'workspace', { value: { findUnique: async () => WS, findFirst: async () => WS }, configurable: true });
Object.defineProperty(prisma, 'workspaceMember', { value: { findFirst: async () => ({ workspaceId: 'ws1', userId: 'u1', role: 'OWNER' }), findUnique: async () => ({ workspaceId: 'ws1', userId: 'u1', role: 'OWNER' }), findMany: async () => [] }, configurable: true });
Object.defineProperty(prisma, 'projectMember', { value: { findFirst: async () => ({ role: 'ADMIN' }), findUnique: async () => ({ role: 'ADMIN' }), findMany: async () => [] }, configurable: true });
Object.defineProperty(prisma, '$transaction', { value: async (x: any) => (typeof x === 'function' ? x(prisma) : Promise.all(x)), configurable: true });
const me = { userId: 'u1', email: 'u@x', tenantId: 'ws1', tenant: { id: 'ws1', slug: 'demo', role: 'OWNER' } } as any;

// ---------------------------------------------------------------- a product with one calculation: approved when the score is over the cut-off
const cut = (n: number) => ({ lines: [{ name: 'approved', expr: `score >= ${n}` }] });
let topic: any; let rule: any;
const addRule = async (d: any = {}) => prisma.rule.create({ data: { projectId: 'p1', topicId: topic.id, name: 'Cut-off', slug: `r${++seq}`, type: 'FORMULA', status: 'DRAFT', version: 1, createdById: 'u1', definition: cut(650), ...d } } as any) as any;
const row = (id: string) => T.rule.find(r => r.id === id);
/** an API flow whose only step is the product */
const api = async (edges: any[] = [], nodes: any[] = []) => {
  const f: any = await prisma.flow.create({ data: { projectId: 'p1', slug: `api${++seq}`, name: 'API', kind: 'API', status: 'PUBLISHED', version: 1, graph: {} } } as any);
  const graph = { nodes: [{ id: 'in', type: 'apiInput', data: {} }, { id: 'd', type: 'topicCall', data: { label: 'Decide', topicId: topic.id, cacheMs: 0 } }, { id: 'out', type: 'apiResponse', data: { from: 'decision' } }, ...nodes],
    edges: [{ source: 'in', target: 'd' }, { source: 'd', target: 'out' }, ...edges] };
  row; T.flow.find(x => x.id === f.id).graph = graph;
  await prisma.flowVersion.create({ data: { flowId: f.id, version: 1, graph, status: 'PUBLISHED' } } as any);
  return f;
};
const call = (f: any, body: any) => runArtifact('p1', f.id, { params: {}, query: {}, body }, { record: { targetType: 'operation', forceTrace: true } });

beforeEach(async () => {
  for (const k of Object.keys(T)) T[k] = [];
  WS.settings = {}; invalidateArtifacts(); forget(); delete process.env.XRULES_REQUIRE_REVIEW;
  topic = await prisma.topic.create({ data: { projectId: 'p1', name: 'Loan', product: null, shape: 'questions', stages: null, settings: null, deletedAt: null } } as any);
  rule = await addRule();
});

// ---------------------------------------------------------------- 1. approved versions only
test('a caller gets the published version while a draft is open; the Studio reads the draft', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2 });
  assert.equal((await runTopic(topic.id, { score: 640 }, { serve: true })).output.approved, false, 'served: published cut-off 650');
  assert.equal((await runTopic(topic.id, { score: 640 })).output.approved, true, 'Studio: draft cut-off 600');
  const f = await api();
  const r = await call(f, { score: 640 });
  assert.equal(r.error, undefined); assert.equal(r.output.body.approved, false);
  const draft = await runArtifact('p1', f.id, { params: {}, query: {}, body: { score: 640 } }, { draft: true });
  assert.equal(draft.output.body.approved, true, 'trying the API in the Studio runs the drafts');
  const c = await compileTopic(topic.id, { serve: true });
  assert.equal((await c.decide({ score: 640 })).output.approved, false, 'a batch runs the published version too');
  assert.equal((await runTopic(topic.id, { score: 640 }, { serve: true })).trace[0].version, 1, 'the trace names the version that ran');
});

test('a step that approves in spite of a reason gives the text of an approval; the reason stays listed', async () => {
  for (const [code, text, outcome, priority] of [['M004', 'Income too low', 'Reject', 18], ['RF00', 'Approve', 'Approve', 999]] as const) await prisma.reasonCode.create({ data: { projectId: 'p1', code, text, outcome, result: null, priority, deletedAt: null } } as any);
  T.topic.find(t => t.id === topic.id)!.settings = { noReason: { outcome: 'Approve', result: 'Refer', code: 'RF00' } };
  const table = (decision?: string) => ({ hitPolicy: 'STANDARD', inputs: [{ name: 'score' }], outputs: [], rules: [{ inputs: ['>= 600'], outputs: [], reasons: ['M004'], ...(decision && { decision }) }] });
  Object.assign(row(rule.id), { type: 'DECISION_TABLE', definition: table() }); invalidateArtifacts();
  const said = async () => { const o = (await runTopic(topic.id, { score: 640 })).output; return [o.outcome, o.reasonText, o.reasons]; };
  assert.deepEqual(await said(), ['Reject', 'Income too low', ['M004']]);
  row(rule.id).definition = table('approve'); invalidateArtifacts();
  assert.deepEqual(await said(), ['approve', 'Approve', ['M004']]);
  row(rule.id).definition = table('Refer'); invalidateArtifacts();
  assert.deepEqual(await said(), ['Refer', 'Income too low', ['M004']], 'any other decision keeps the reason');
});

test('a cached draft run never answers a served call', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2 });
  assert.equal((await runTopic(topic.id, { score: 640 }, { cacheMs: 60_000 })).output.approved, true);
  assert.equal((await runTopic(topic.id, { score: 640 }, { cacheMs: 60_000, serve: true })).output.approved, false);
});

test('a product that was never approved is refused and names the rule; nothing answers "Approve"', async () => {
  await assert.rejects(runTopic(topic.id, { score: 700 }, { serve: true }), (e: any) => e instanceof NotPublishedError && e.code === 'NOT_PUBLISHED' && /"Cut-off" has no published version/.test(e.message));
  const r = await call(await api(), { score: 700 });
  assert.equal(r.failure?.code, 'NOT_PUBLISHED'); assert.equal(r.output, undefined);
  // a second rule approved is not enough: what the missing one would have declined must not go through
  const other = await addRule({ name: 'Limit', definition: { lines: [{ name: 'limit', expr: 'score * 10' }] } });
  await writeLive(other, { message: 'v1', userId: 'u1' });
  await assert.rejects(runTopic(topic.id, { score: 700 }, { serve: true }), /"Cut-off" has no published version/);
});

test('a draft rule added to a live product waits for approval: the product goes on without it and says so', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  await runTopic(topic.id, { score: 700 }, { serve: true });   // every step approved once
  const added = await addRule({ name: 'New check', definition: { lines: [{ name: 'extra', expr: '1' }] } });
  const r: any = await runTopic(topic.id, { score: 700 }, { serve: true });
  assert.equal(r.output.approved, true); assert.equal('extra' in r.output, false);
  assert.deepEqual(r.trace.find((x: any) => x.id === added.id), { id: added.id, name: 'New check', skipped: 'not published yet' });
  await writeLive(added, { message: 'v1', userId: 'u1' });
  assert.equal((await runTopic(topic.id, { score: 700 }, { serve: true })).output.extra, 1);
});

test('approval switched off: a rule nobody published runs as it is, a published one still hides its draft', async () => {
  WS.settings = { requireApproval: false };
  assert.equal((await runTopic(topic.id, { score: 700 }, { serve: true })).output.approved, true);
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2 });
  assert.equal((await runTopic(topic.id, { score: 640 }, { serve: true })).output.approved, false);
});

test('an empty product does not decide', async () => {
  row(rule.id).status = 'ARCHIVED';
  await assert.rejects(runTopic(topic.id, {}, { serve: true }), /nothing published to run/);
});

test('steps without an approved version: refused, left out or run', () => {
  const steps = [{ id: 'a', name: 'A', live: true }, { id: 'b', name: 'B', live: false }];
  assert.deepEqual(settleUnpublished(steps, { required: false, settled: false, product: 'P' }), { run: ['b'], left: [] });
  assert.deepEqual(settleUnpublished(steps, { required: true, settled: true, product: 'P' }), { run: [], left: [steps[1]] });
  assert.throws(() => settleUnpublished(steps, { required: true, settled: false, product: 'P' }), /P cannot decide yet: "B"/);
});

test('a release that is live runs its own rules; one added since is left out', async () => {
  await prisma.release.create({ data: { id: 'rel1', projectId: 'p1', name: 'R1', manifest: { content: { topics: [{ id: topic.id }], rules: [{ key: rule.slug, definition: cut(700) }], pins: [] } } } } as any);
  await prisma.environment.create({ data: { id: 'env1', projectId: 'p1', slug: 'uat', name: 'UAT', overrides: { units: { 'product:Loan': { releaseId: 'rel1' } } } } } as any);
  const { servingPin } = await import('../platform/units.js');
  const served = (score: number) => servingPin.run({ environment: 'uat' }, () => runTopic(topic.id, { score }, { serve: true })) as Promise<any>;
  const r = await served(680);
  assert.equal(r.output.approved, false); assert.equal(r.release.name, 'R1');
  const late = await addRule({ name: 'Late', definition: { lines: [{ name: 'extra', expr: '1' }] } });
  await writeLive(late, { message: 'v1', userId: 'u1' });
  assert.equal('extra' in (await served(680)).output, false, 'published but not in the release that is live');
});

test('a rule called by itself in a served run is its published version', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2 });
  const sys = { userId: '__system__' } as any;
  const run = async () => ((await executeRule(rule.id, { score: 640 }, {}, sys)) as any);
  assert.equal((await inMode('served', run)).output.approved, false);
  assert.equal((await run()).output.approved, true);
  const fresh = await addRule({ name: 'Fresh' });
  await assert.rejects(inMode('served', () => executeRule(fresh.id, { score: 1 }, {}, sys)), /"Fresh" has no published version/);
});

// ---------------------------------------------------------------- 2. a failed step is not a decision
const broken = { source: 'throw new Error("bureau did not answer")' };

test('a call through a published API keeps which release answered and where it is live, also when a step failed', async () => {
  const bad = await addRule({ name: 'Bureau check', type: 'SCRIPT', definition: broken });
  const rel = (id: string, rules: any[]) => prisma.release.create({ data: { id, projectId: 'p1', name: id, status: 'PUBLISHED', manifest: { content: { topics: [{ id: topic.id }], rules, pins: [] } } } } as any);
  const good = { key: rule.slug, definition: cut(700) };
  await rel('rel-ok', [good]); await rel('rel-bad', [good, { key: bad.slug, definition: broken }]);
  await prisma.environment.create({ data: { id: 'env-w', projectId: 'p1', slug: 'uat', name: 'UAT', overrides: { units: { 'product:Loan': { releaseId: 'rel-ok' } } } } } as any);
  const { servingPin, forgetEnvironments } = await import('../platform/units.js'); const f = await api();
  const kept = async (pin: any) => { forgetEnvironments(); const r = await servingPin.run(pin, () => call(f, { score: 710 })); return T.execution.find(x => x.id === r.executionId); };
  const ok = await kept({ environment: 'uat' }); assert.deepEqual([ok.status, ok.lineage.releaseId, ok.lineage.releaseEnv], ['SUCCESS', 'rel-ok', 'UAT']);
  T.environment[0].overrides.units['product:Loan'].releaseId = 'rel-bad';
  const no = await kept({ environment: 'uat' }); assert.deepEqual([no.status, no.lineage.releaseId, no.lineage.releaseEnv], ['FAILED', 'rel-bad', 'UAT']);
  const own = await kept({ releaseId: 'rel-ok' }); assert.deepEqual([own.lineage.releaseId, own.lineage.releaseEnv], ['rel-ok', undefined]);
});

test('a failed step: the call fails, names the step, is recorded as failed with its trace', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  const bad = await addRule({ name: 'Bureau check', type: 'SCRIPT', definition: broken });
  await writeLive(bad, { message: 'v1', userId: 'u1' });
  const f = await api(); const r = await call(f, { score: 700 });
  assert.equal(r.output, undefined, 'no decision');
  assert.equal(r.failure?.code, 'STEP_FAILED'); assert.equal(r.failure?.details?.[0].step, 'Bureau check'); assert.match(r.error!, /step "Bureau check" failed \(.*bureau did not answer/);
  const ex = T.execution.find(x => x.id === r.executionId);
  assert.equal(ex.status, 'FAILED'); assert.equal(ex.output, undefined); assert.equal(ex.lineage.topicId, topic.id, 'counted for its product');
  const step = ex.trace.find((x: any) => x.nodeId === 'd');
  assert.equal(step.status, 'error'); assert.deepEqual(step.children.map((x: any) => [x.label, x.status]), [['Cut-off', 'ok'], ['Bureau check', 'error']]);
  // the Studio still shows the run with the failed step in its trace
  const studio: any = await runTopic(topic.id, { score: 700 });
  assert.equal(studio.output.outcome, 'Approve'); assert.ok(studio.trace.some((x: any) => x.error));
  await assert.rejects((await compileTopic(topic.id, { serve: true })).decide({ score: 700 }), StepFailedError);
});

test('the flow\'s "If it fails" line is the author\'s own answer to a failed decision', async () => {
  await writeLive(await addRule({ name: 'Bureau check', type: 'SCRIPT', definition: broken }), { message: 'v1', userId: 'u1' });
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  const f = await api([{ source: 'd', target: 'refer', sourceHandle: 'error' }], [{ id: 'refer', type: 'apiResponse', data: { status: 202, body: { outcome: 'Refer', why: '{{error.message}}' } } }]);
  const r = await call(f, { score: 700 });
  assert.equal(r.error, undefined); assert.equal(r.output.status, 202); assert.equal(r.output.body.outcome, 'Refer'); assert.match(r.output.body.why, /Bureau check/);
});

test('which steps failed: a whole step, or the line that failed and not the lines that wait for it', () => {
  assert.deepEqual(failedSteps([
    { name: 'A', output: {} }, { name: 'B', error: 'boom' }, { name: 'New', skipped: 'not published yet' },
    { name: 'C', lineErrors: { x: { error: 'bad', line: 2 }, y: { error: 'depends on x (error)', line: 3, dependsOn: 'x' }, 'line 4': { error: 'has a formula but no result name', line: 4 } } },
  ]), [{ step: 'B', message: 'boom' }, { step: 'C', message: 'line 2, x: bad' }]);
});

test('no answer is not a failure: a lookup without that row, a script without a result, a unique table without a match', async () => {
  assert.equal(await tryLocalExecutor({ type: 'LOOKUP', definition: { primaryKey: 'code', rows: [{ code: 'A' }] } }, { code: 'B' }, {}), null);
  assert.equal(await tryLocalExecutor({ type: 'SCRIPT', definition: { source: 'return null' } }, {}, {}), null);
  assert.equal(await tryLocalExecutor({ type: 'DECISION_TABLE', definition: {} }, {}, {}), undefined, 'the engine is asked');
  const t = { type: 'DECISION_TABLE', definition: { hitPolicy: 'UNIQUE', outputs: [{ name: 'rate' }], rules: [{ inputs: ['else'], outputs: [9] }] } };
  assert.equal(noUniqueMatch(t, 'Execution error: UNIQUE policy: expected 1 match, got 0'), true);
  assert.equal(noUniqueMatch(t, 'Execution error: UNIQUE policy: expected 1 match, got 2'), false);
  assert.deepEqual(applyElseRow(t, null), { rate: 9 });
});

// ---------------------------------------------------------------- 3. everything that is approved reaches the callers
const live = async (id: string) => (await liveVersionOf(id)) as any;

test('publishing an older version again gives it a new number, and that is what runs', async () => {
  process.env.XRULES_REQUIRE_REVIEW = '0';
  await prisma.testCase.create({ data: { targetType: 'rule', targetId: rule.id, ruleId: rule.id, projectId: 'p1', name: 'Low score', input: { score: 100 }, expectations: [{ kind: 'equals', path: 'approved', value: false }], lastStatus: 'PASS', deletedAt: null } } as any);
  await publishRule(rule.id, me);
  assert.equal((await live(rule.id)).version, 1);
  await updateRule(rule.id, { definition: cut(700) }, me); await publishRule(rule.id, me);
  assert.equal((await live(rule.id)).version, 2);
  // version 1 restored: the working copy holds its content under the number 2
  Object.assign(row(rule.id), { definition: cut(650), status: 'DRAFT' });
  await publishRule(rule.id, me);
  const v = await live(rule.id);
  assert.equal(v.version, 3); assert.deepEqual(v.definition, cut(650)); assert.equal(row(rule.id).version, 3); assert.equal(row(rule.id).status, 'PUBLISHED');
  await publishRule(rule.id, me);
  assert.equal(T.ruleVersion.length, 3, 'publishing again without a change adds nothing');
});

test('an edit sent with status "published" is still a draft', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  await updateRule(rule.id, { definition: cut(600), status: 'published' }, me);
  assert.equal(row(rule.id).status, 'DRAFT'); assert.deepEqual((await live(rule.id)).definition, cut(650));
});

test('an approved split goes live without the rest of the draft', async () => {
  const split = (a: number) => ({ name: 'arm', table: { kind: 'split', arms: [{ label: 'A', percent: a }, { label: 'B', percent: 100 - a }] } });
  const def = (n: number, a: number) => ({ lines: [...cut(n).lines, split(a)] });
  row(rule.id).definition = def(650, 90); await writeLive(row(rule.id), { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: def(600, 90), status: 'DRAFT', version: 2 });
  await onDecision({ id: 'rv', targetType: 'split_change', targetId: rule.id, submittedBy: 'u@x', snapshot: { lines: { arm: split(50).table } } }, true, me);
  assert.deepEqual((await live(rule.id)).definition, def(650, 50), 'new shares, old cut-off');
  assert.deepEqual(row(rule.id).definition, def(600, 50)); assert.equal(row(rule.id).status, 'DRAFT');
  assert.ok(row(rule.id).version > (await live(rule.id)).version, 'the draft keeps a number of its own');
});

test('an approved promotion is what the API runs, and a rollback goes back to what it ran before', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(1), status: 'DRAFT', version: 2 });   // someone's open draft
  await prisma.experiment.create({ data: { id: 'e1', projectId: 'p1', topicId: topic.id, name: 'Lower', status: 'PROMOTION_PENDING', percent: 0, salt: 's', settings: {}, deletedAt: null, changes: { [rule.id]: { name: 'Cut-off', champion: cut(650), challenger: cut(620) } } } } as any);
  const decide = (action: string) => onDecision({ id: 'rv', targetType: 'experiment', targetId: 'e1', submittedBy: 'u@x', snapshot: { action } }, true, me);
  await decide('promote');
  assert.deepEqual((await live(rule.id)).definition, cut(620));
  await decide('rollback');
  assert.deepEqual((await live(rule.id)).definition, cut(650));
});

test('a split runs the challenger that was approved, not one changed since', async () => {
  const changes = { [rule.id]: { name: 'Cut-off', champion: cut(650), challenger: cut(620) } };
  await prisma.experiment.create({ data: { id: 'e1', projectId: 'p1', topicId: topic.id, name: 'Lower', status: 'DRAFT', percent: 10, salt: 's', settings: {}, deletedAt: null, changes: { [rule.id]: { ...changes[rule.id], challenger: cut(1) } } } } as any);
  await assert.rejects(onDecision({ id: 'rv', targetType: 'experiment', targetId: 'e1', submittedBy: 'u@x', snapshot: { action: 'split', percent: 50, changes } }, true, me), /changed after the split was asked for/);
});

test('a library step: an approved library version goes live in it, a local change waits', async () => {
  const lines = (...n: number[]) => ({ lines: n.map(x => ({ name: `w${x}`, expr: String(x) })) });
  const item: any = await prisma.rule.create({ data: { projectId: 'p1', topicId: null, name: 'Shared', slug: 'shared', type: 'FORMULA', library: true, status: 'PUBLISHED', version: 1, createdById: 'u1', definition: lines(1, 2) } } as any);
  await writeLive(item, { message: 'v1', userId: 'u1' });
  const { id } = await reference({ topicId: topic.id, itemId: item.id }, me);
  assert.deepEqual((await live(id)).definition.lines.map((l: any) => l.name), ['w1', 'w2'], 'live from the start: its lines are approved');
  await toggleLine(id, { key: 'n:w2', off: true }, me);
  assert.equal(row(id).status, 'DRAFT'); assert.deepEqual(row(id).definition.lines.map((l: any) => l.name), ['w1']);
  assert.deepEqual((await live(id)).definition.lines.map((l: any) => l.name), ['w1', 'w2'], 'the switched-off line waits for approval');
  // the library item moves on while the draft is open
  row(item.id).definition = lines(1, 2, 3); await writeLive(row(item.id), { message: 'v2', userId: 'u1' }); await refresh(id);
  assert.deepEqual((await live(id)).definition.lines.map((l: any) => l.name), ['w1', 'w2', 'w3']);
  assert.deepEqual(row(id).definition.lines.map((l: any) => l.name), ['w1', 'w3']); assert.equal(row(id).status, 'DRAFT');
});

// ---------------------------------------------------------------- 4. found by the review
const SERVE = { serve: true };
let uat = '';   // a name of its own each time: environments and releases are kept in memory for a while
const releaseLive = async (content: any) => {
  const n = ++seq; uat = `uat${n}`;
  await prisma.release.create({ data: { id: `rel${n}`, projectId: 'p1', name: 'R1', status: 'PUBLISHED', manifest: { content: { topics: [{ id: topic.id }], rules: [], pins: [], ...content } } } } as any);
  await prisma.environment.create({ data: { id: `env${n}`, projectId: 'p1', slug: uat, name: uat, overrides: { units: { 'product:Loan': { releaseId: `rel${n}` } } } } } as any);
};
const inUat = async (input: any) => { const { servingPin } = await import('../platform/units.js'); return servingPin.run({ environment: uat }, () => runTopic(topic.id, input, SERVE)) as Promise<any>; };

test('variables and schemas come from the approved version, also when it has none', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { ruleVariables: { floor: 1 }, outputSchema: { type: 'object', properties: { x: {} } }, status: 'DRAFT', version: 2 });
  const p = (await servedPlan(topic)).rules[rule.id];
  assert.equal(p.ruleVariables, null); assert.equal(p.outputSchema, null);
  await discardDraft(rule.id, me);
  assert.equal(row(rule.id).status, 'PUBLISHED'); assert.ok(!row(rule.id).ruleVariables?.floor, 'a discarded draft takes its variables along');
});

test('an approval covers the variables and schemas too', async () => {
  const ask = (snapshot: any) => { T.reviewRequest = []; return prisma.reviewRequest.create({ data: { projectId: 'p1', targetType: 'rule', targetId: rule.id, status: 'APPROVED', snapshot } } as any); };
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2, ruleVariables: { floor: 1 } });
  await ask({ definition: cut(600), ruleVariables: { floor: 1 }, inputSchema: null, outputSchema: null });
  await assertPublishable('p1', 'rule', rule.id, me);
  row(rule.id).ruleVariables = { floor: 2 };
  await assert.rejects(assertPublishable('p1', 'rule', rule.id, me), 'variables changed after the approval');
  await ask({ definition: cut(600) });
  await assert.rejects(assertPublishable('p1', 'rule', rule.id, me), 'a request from before variables were kept does not cover new ones');
  row(rule.id).ruleVariables = null;
  await assertPublishable('p1', 'rule', rule.id, me);
});

test('discarding a draft or restoring a version puts the library use back as it was', async () => {
  const lines = (...n: number[]) => ({ lines: n.map(x => ({ name: `w${x}`, expr: String(x) })) });
  const names = (d: any) => d.lines.map((l: any) => l.name);
  const item: any = await prisma.rule.create({ data: { projectId: 'p1', topicId: null, name: 'Shared', slug: 'shared', type: 'FORMULA', library: true, status: 'PUBLISHED', version: 1, createdById: 'u1', definition: lines(1, 2) } } as any);
  await writeLive(item, { message: 'v1', userId: 'u1' });
  const { id } = await reference({ topicId: topic.id, itemId: item.id }, me);
  await toggleLine(id, { key: 'n:w2', off: true }, me);
  await discardDraft(id, me);
  assert.deepEqual(names(row(id).definition), ['w1', 'w2']); assert.equal(row(id).libraryRef.mode, 'use');
  // the library moves on: the discarded line change does not come back
  row(item.id).definition = lines(1, 2, 3); await writeLive(row(item.id), { message: 'v2', userId: 'u1' }); await refresh(id);
  assert.deepEqual(names(row(id).definition), ['w1', 'w2', 'w3']); assert.deepEqual(names((await live(id)).definition), ['w1', 'w2', 'w3']);
  const v1 = T.ruleVersion.filter(v => v.ruleId === id).sort((a, b) => a.version - b.version)[0];
  await restoreRuleVersion(id, v1.version, me);
  assert.deepEqual(names(row(id).definition), ['w1', 'w2']); assert.equal(row(id).status, 'DRAFT');
});

test('a release names its steps: one without any approved version is refused, not skipped', async () => {
  const card = await addRule({ name: 'Score', slug: 'score', type: 'FORMULA', definition: { lines: [{ name: 's', expr: '1' }] } });
  await releaseLive({ rules: [{ key: rule.slug, definition: cut(700), ruleVariables: null }], pins: [{ unit: 'scorecard:score' }], flows: [] });
  await assert.rejects(inUat({ score: 710 }), (e: any) => e.code === 'NOT_PUBLISHED' && /"Score" has no published version/.test(e.message));
  await writeLive(card, { message: 'v1', userId: 'u1' });
  const r = await inUat({ score: 710 }); assert.equal(r.output.approved, true); assert.equal(r.output.s, 1);
});

test('with a release live, its own flow graph runs and a rule outside it is named as left out', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  const g = (n: number) => ({ nodes: [{ id: 'in', type: 'apiInput', data: {} }, { id: 'out', type: 'apiResponse', data: { status: 200, body: { from: n } } }], edges: [{ source: 'in', target: 'out' }], n });
  const fl: any = await prisma.flow.create({ data: { projectId: 'p1', topicId: topic.id, slug: 'steps', name: 'Steps', kind: 'DECISION', status: 'PUBLISHED', version: 2, graph: g(3) } } as any);
  await prisma.flowVersion.create({ data: { flowId: fl.id, version: 2, graph: g(2), status: 'PUBLISHED' } } as any);
  assert.deepEqual((await servedPlan(topic)).flows[fl.id], { version: 2 });
  await releaseLive({ flows: [{ key: 'steps', graph: g(1) }] });
  const { servingPin } = await import('../platform/units.js');
  const p: any = await servingPin.run({ environment: uat }, () => servedPlan(topic));
  assert.equal(p.flows[fl.id].graph.n, 1); assert.deepEqual(p.left, [{ id: rule.id, name: 'Cut-off', why: 'not in the release that is live' }]);
  assert.match(JSON.stringify((await inUat({ score: 1 })).output), /"from":1/, 'the graph of the release is what ran');
});

test('an API pinned to a release that is not approved answers nobody', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  await releaseLive({ rules: [{ key: rule.slug, definition: cut(1), ruleVariables: null }], flows: [] });
  const { servingPin } = await import('../platform/units.js');
  const pinned = () => servingPin.run({ releaseId: T.release[0].id } as any, () => runTopic(topic.id, { score: 5 }, SERVE)) as Promise<any>;
  assert.equal((await pinned()).output.approved, true);
  T.release[0].status = 'DRAFT'; invalidateArtifacts();
  await assert.rejects(pinned(), /is not approved/);
});

test('a whole-project release holds approved content, not the open draft', async () => {
  for (const m of ['connection', 'dataset', 'model', 'apiSpec', 'topicBaseline', 'scenario', 'testSuite', 'template']) if (!T[m]) Object.defineProperty(prisma, m, { value: table(m), configurable: true });
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2 });
  const never = await addRule({ name: 'Never' });
  const b: any = await snapshotFor('p1', 'R');
  const held = b.parts.rules.find((x: any) => x.key === rule.slug);
  assert.deepEqual(held.definition, cut(650)); assert.equal(held.version, 1);
  assert.equal(b.parts.rules.some((x: any) => x.key === never.slug), false);
});

test('a calculation called by itself with a failed line is an error, and names the line that failed', async () => {
  const bad = await addRule({ name: 'Income', definition: { lines: [{ name: 'a', expr: 'nosuch(1)' }, { name: 'b', expr: 'a + 1' }] } });
  await writeLive(bad, { message: 'v1', userId: 'u1' });
  const sys = { userId: '__system__' } as any;
  await assert.rejects(inMode('served', () => executeRule(bad.id, {}, {}, sys)), (e: any) => e instanceof StepFailedError && e.steps.length === 1 && /line 1, a:/.test(e.steps[0].message));
  assert.ok(((await executeRule(bad.id, {}, {}, sys)) as any).output._errors.a, 'the Studio shows the lines');
});

test('a word made in several lines keeps the error of the line that failed first', async () => {
  await writeLive(await addRule({ name: 'Income', definition: { lines: [{ name: 'x', expr: 'nosuch(1)' }, { name: 'x', expr: 'x + 1' }] } }), { message: 'v1', userId: 'u1' });
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  await assert.rejects(runTopic(topic.id, { score: 700 }, SERVE), (e: any) => e instanceof StepFailedError && /line 1, x:/.test(e.steps[0].message) && !/depends on/.test(e.steps[0].message));
  assert.deepEqual(failedSteps([{ name: 'C', lineErrors: { x: { error: 'depends on x (error)', line: 3, dependsOn: 'x' } } }]), [{ step: 'C', message: 'line 3, x: depends on x (error)' }], 'never "no failure" when a line has an error');
});

test('the rules engine does not answer: no decision for a caller', async (c) => {
  const at = env.engineHubUrl; (env as any).engineHubUrl = 'http://127.0.0.1:1'; c.after(() => { (env as any).engineHubUrl = at; });   // whatever runs on this machine
  const t = await addRule({ name: 'Table', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST_MATCH', inputs: [{ name: 'score' }], outputs: [{ name: 'rate' }], rules: [{ id: '1', inputs: ['> 60'], outputs: [9] }] } });
  await writeLive(t, { message: 'v1', userId: 'u1' }); await writeLive(rule, { message: 'v1', userId: 'u1' });
  await assert.rejects(runTopic(topic.id, { score: 700 }, SERVE), (e: any) => e instanceof StepFailedError && e.steps[0].step === 'Table');
});

test('callers read an error without addresses, keys or users', () => {
  assert.equal(callerText(Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' })), 'a service or database this step uses did not answer');
  assert.equal(callerText(new Error('GET https://u:p@bureau.example/v1/score?key=abc&id=1 answered 500')), 'the service answered 500');
  assert.equal(callerText(new Error('Input is missing field "income"')), 'Input is missing field "income"');
});

test('a batch of a product nobody approved fails once and is not tried again', async () => {
  Object.defineProperty(prisma, 'bulkRun', { value: table('bulkRun'), configurable: true });
  const run: any = await prisma.bulkRun.create({ data: { targetId: topic.id, targetType: 'topic', projectId: 'p1', status: 'QUEUED', source: { kind: 'rows', rows: [{ score: 1 }], batch: {} }, summary: {} } } as any);
  await runTopicBatch(run.id, undefined, false);                               // returns: the queue sees a finished job
  assert.equal(T.bulkRun[0].status, 'FAILED'); assert.match(T.bulkRun[0].summary.error, /no published version/);
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  await runTopicBatch(run.id); assert.equal(T.bulkRun[0].status, 'FAILED', 'a failed run does not start over');
});

test('approval switched on: what ran without approval keeps running, as a version', async () => {
  WS.settings = { requireApproval: false };
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  await runTopic(topic.id, { score: 700 }, SERVE);
  const fresh = await addRule({ name: 'Limit', definition: { lines: [{ name: 'limit', expr: '5' }] } });
  assert.equal((await runTopic(topic.id, { score: 700 }, SERVE)).output.limit, 5);
  assert.deepEqual(await keepWhatRuns('ws1', 'u1'), { rules: ['Limit'], flows: [] });
  WS.settings = {}; invalidateArtifacts();
  assert.equal((await runTopic(topic.id, { score: 700 }, SERVE)).output.limit, 5, 'not left out without a word');
  assert.equal(row(fresh.id).status, 'PUBLISHED');
});

test('approval switched on: a product whose rules were never all published keeps its answers too', async () => {
  WS.settings = { requireApproval: false };
  await runTopic(topic.id, { score: 700 }, SERVE);
  const idle = await prisma.topic.create({ data: { projectId: 'p1', name: 'Idle', product: null, shape: 'questions', stages: null, settings: null, deletedAt: null } } as any);
  await addRule({ name: 'Nobody calls it', topicId: idle.id });
  assert.deepEqual(await keepWhatRuns('ws1', 'u1'), { rules: ['Cut-off'], flows: [] }, 'a product no caller ever used is not published');
  WS.settings = {}; invalidateArtifacts();
  assert.equal((await runTopic(topic.id, { score: 700 }, SERVE)).output.approved, true);
});

test('a promotion leaves the variables someone has open in a draft behind', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { ruleVariables: { floor: 9 }, status: 'DRAFT', version: 2 });
  await prisma.experiment.create({ data: { id: 'e1', projectId: 'p1', topicId: topic.id, name: 'Lower', status: 'PROMOTION_PENDING', percent: 0, salt: 's', settings: {}, deletedAt: null, changes: { [rule.id]: { name: 'Cut-off', champion: cut(650), challenger: cut(620) } } } } as any);
  await onDecision({ id: 'rv', targetType: 'experiment', targetId: 'e1', submittedBy: 'u@x', snapshot: { action: 'promote' } }, true, me);
  const v = await live(rule.id); assert.deepEqual(v.definition, cut(620)); assert.ok(!v.ruleVariables, 'nobody approved the variables');
});

test('a deleted flow comes back with its published versions', async () => {
  const f = await api(); const flow = { ...T.flow.find(x => x.id === f.id), versions: T.flowVersion.filter(v => v.flowId === f.id) };
  for (const m of ['deletedItem']) Object.defineProperty(prisma, m, { value: table(m), configurable: true });
  const back = async (snap: any) => {
    const d: any = await record('ws1', 'flow', { id: f.id, name: 'API', projectId: 'p1' }, snap); T.deletedItem.at(-1).restoredAt = null;
    T.flow = []; T.flowVersion = []; await restore('ws1', `item:${d.id}`, me);
    return T.flowVersion.filter(v => v.flowId === f.id && v.status === 'PUBLISHED').length;
  };
  assert.equal(await back(flow), 1);
  const { versions: _v, ...old } = flow; assert.equal(await back(old), 1, 'deleted before versions were kept');
});

test('screens that compare with live see the approved versions, and nothing for a step that is left out', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' }); await runTopic(topic.id, { score: 1 }, SERVE);
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2 }); const added = await addRule({ name: 'New' });
  const o = planOverrides(await servedPlan(topic));
  assert.deepEqual(o[rule.id], cut(650)); assert.deepEqual(o[added.id].lines, []);
});

// ---------------------------------------------------------------- 5. what the second review found
const more = () => { for (const m of ['connection', 'dataset', 'model', 'apiSpec', 'apiOperation', 'topicBaseline', 'scenario', 'testSuite', 'template', 'productSetting', 'alertRule', 'testCase', 'reviewRequest']) if (!T[m]) Object.defineProperty(prisma, m, { value: table(m), configurable: true }); };
const bundle = (rules: any[], x: any = {}) => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'p1', project: 'P', environment: 'dev' }, parts: { rules }, ...x }) as any;

test('a rollback goes by what is live, not by the open draft', async () => {
  more();
  await writeLive(rule, { message: 'v1', userId: 'u1' });                                                     // the release holds this one
  row(rule.id).definition = cut(100); row(rule.id).version = 2; await writeLive(row(rule.id), { message: 'v2 bad', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(650), status: 'DRAFT', version: 3, ruleVariables: { x: 9 } });  // someone put the old lines back, and has variables open
  const res: any = await applyBundle('p1', bundle([{ key: rule.slug, name: 'Cut-off', type: 'FORMULA', topic: null, definition: cut(650) }]), me, { publish: true, approved: true, message: 'Rollback' });
  assert.deepEqual(res.applied, [`rules:${rule.slug}`]);
  const v: any = await liveVersionOf(rule.id);
  assert.deepEqual(v.definition, cut(650)); assert.equal(v.ruleVariables ?? null, null, 'the draft\'s variables were never approved');
});

test('a release remembers the steps nobody had approved: the product is refused, unless it ran without them before', async () => {
  more();
  const never = await addRule({ name: 'Never' });
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  const snap: any = await snapshotFor('p1', 'R'); assert.deepEqual(snap.notApproved, [{ kind: 'rules', key: never.slug, name: 'Never' }]);
  const n = ++seq; uat = `uat${n}`;
  await prisma.release.create({ data: { id: `rel${n}`, projectId: 'p1', name: 'R1', status: 'PUBLISHED', manifest: { bundle: snap } } } as any);
  await prisma.environment.create({ data: { id: `env${n}`, projectId: 'p1', slug: uat, name: uat, releaseId: `rel${n}`, overrides: null } } as any);
  await assert.rejects(inUat({ score: 710 }), (e: any) => e.code === 'NOT_PUBLISHED' && /"Never" was not approved when it was made/.test(e.message));
});

test('an Own copy, a move to the library and an archived step keep to themselves when the library moves on', async () => {
  const lines = (...n: number[]) => ({ lines: n.map(x => ({ name: `w${x}`, expr: String(x) })) });
  const names = async (id: string) => (await liveVersionOf(id))?.definition.lines.map((l: any) => l.name);
  const item: any = await prisma.rule.create({ data: { projectId: 'p1', topicId: null, name: 'Shared', slug: 'shared', type: 'FORMULA', library: true, status: 'PUBLISHED', version: 1, createdById: 'u1', definition: lines(1) } } as any);
  await writeLive(item, { message: 'v1', userId: 'u1' });
  const own = (await reference({ topicId: topic.id, itemId: item.id }, me)).id; const gone = (await reference({ topicId: topic.id, itemId: item.id }, me)).id;
  await setRef(own, { mode: 'own' }, me);
  Object.assign(row(own), { definition: lines(1, 9), status: 'DRAFT', version: 2 });
  row(gone).status = 'ARCHIVED';
  row(item.id).definition = lines(1, 2); await writeLive(row(item.id), { message: 'v2', userId: 'u1' }); await refreshUsers(item.id);
  assert.deepEqual(await names(own), ['w1'], 'an own copy does not take library changes');
  assert.equal(row(gone).status, 'ARCHIVED');
  // moved to the library: discarding a later draft keeps the link
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  await moveToLibrary({ ruleIds: [rule.id] }, me);
  assert.equal((await liveVersionOf(rule.id) as any).changeStats.libraryRef.mode, 'use');
  Object.assign(row(rule.id), { definition: cut(1), status: 'DRAFT', version: 2 });
  await discardDraft(rule.id, me); assert.equal(row(rule.id).libraryRef?.mode, 'use');
});

test('a sub-flow of a Studio draft run reads the drafts; of a call the approved versions', async () => {
  await writeLive(rule, { message: 'v1', userId: 'u1' });
  Object.assign(row(rule.id), { definition: cut(600), status: 'DRAFT', version: 2 });
  const sub: any = await api();
  const outer: any = await prisma.flow.create({ data: { projectId: 'p1', slug: 'outer', name: 'Outer', kind: 'API', status: 'PUBLISHED', version: 1, graph: {
    nodes: [{ id: 'in', type: 'apiInput', data: {} }, { id: 'e', type: 'foreach', data: { list: 'input.body.items', flow: sub.slug, outputAs: 'rows' } }, { id: 'out', type: 'apiResponse', data: { from: 'rows' } }], edges: [{ source: 'in', target: 'e' }, { source: 'e', target: 'out' }] } } } as any);
  await prisma.flowVersion.create({ data: { flowId: outer.id, version: 1, graph: outer.graph, status: 'PUBLISHED' } } as any);
  const input = { params: {}, query: {}, body: { score: 640, items: [{}] } };
  const seen = async (o: any) => { T.execution.length = 0; const r = await runArtifact('p1', outer.id, input, o); return JSON.stringify(r.trace).includes('"approved":true') || JSON.stringify(r.output).includes('"approved":true'); };
  assert.equal(await seen({ draft: true }), true); assert.equal(await seen({}), false);
});

test('For each: an item that fails stops a call, unless the step goes on with the others', async () => {
  const graph = (d: any) => ({ nodes: [{ id: 'in', type: 'apiInput', data: {} }, { id: 'e', type: 'foreach', data: { list: 'input.body.items', rule: 'x', outputAs: 'rows', ...d } }, { id: 'out', type: 'output', data: {} }], edges: [{ source: 'in', target: 'e' }, { source: 'e', target: 'out' }] });
  const solve = async (_: string, p: any) => { if (p.item === 2) throw new StepFailedError([{ step: 'Line 2', message: 'no rate' }], [], 't'); return p.item; };
  const go = (d: any, m: any = 'served') => inMode(m, () => runFlow(graph(d) as any, { body: { items: [1, 2, 3] } }, solve as any, {} as any)) as Promise<any>;
  await assert.rejects(go({}), (e: any) => e.code === 'STEP_FAILED' && e.steps[0].step === 'Line 2');
  const r = await go({ onItemError: 'continue' }); const ctx = r.rows ? r : r.output;
  assert.deepEqual(ctx.rows, [1, null, 3]); assert.equal(ctx.rows_errors[0].index, 1);
  assert.deepEqual(((await go({}, 'draft')) as any).rows, [1, null, 3], 'the Studio shows the others');
});

test('approval switched on publishes the steps that run, not one taken out of every step', async () => {
  const out = await addRule({ name: 'Taken out' });
  Object.assign(T.topic[0], { shape: 'steps', stages: [{ id: 's', items: [rule.id] }] });
  await prisma.systemSetting.create({ data: { key: `served-open:${topic.id}`, value: {} } } as any);
  const done = await keepWhatRuns('ws1', 'u1');
  assert.deepEqual(done.rules, ['Cut-off']); assert.equal(await liveVersionOf(out.id), null);
});

test('a scorecard scored for a caller: a line that fails is an error, one row of a list gets its own', async () => {
  const card: any = await prisma.rule.create({ data: { projectId: 'p1', topicId: null, name: 'Card', slug: 'card', type: 'FORMULA', library: true, status: 'PUBLISHED', version: 1, createdById: 'u1',
    definition: { lines: [{ name: 'points', expr: 'boom(' }] }, outputSchema: { 'x-contract': { code: 'card', outputs: { score: 'points' }, segments: [] } } } } as any);
  await writeLive(card, { message: 'v1', userId: 'u1' });
  await assert.rejects(score('card', undefined, {}, { workspaceId: 'ws1' }), (e: any) => e.code === 'STEP_FAILED');
  const rows: any = await score('card', undefined, [{}], { workspaceId: 'ws1' }); assert.equal(rows[0].code, 'STEP_FAILED');
});
