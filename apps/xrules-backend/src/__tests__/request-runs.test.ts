// npx tsx --test src/__tests__/request-runs.test.ts
// Test cases of a product whose steps write to or call another system: who may start such a run, how often a run performs a step, what opening
// a request starts, and what an approver who may only read needs from others. A server of this test counts the calls.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as topics from '../platform/topics.js';
import * as testing from '../platform/testing.js';
import { mayRunTests, rehearse } from '../platform/reach-out.js';
import { withoutWords } from '../platform/goes-live.js';
import { keepLive } from '../platform/product-live.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
let calls = 0, url = ''; const other = http.createServer((q, r) => { q.resume(); q.on('end', () => { calls++; r.setHeader('content-type', 'application/json'); r.end('{"ok":1}'); }); });
before(() => new Promise<void>(r => other.listen(0, '127.0.0.1', () => { url = `http://127.0.0.1:${(other.address() as any).port}/x`; r(); }))); after(() => { other.close(); other.closeAllConnections(); });
beforeEach(() => { reset(); calls = 0; });
const took = () => { const n = calls; calls = 0; return n; };

const at = () => ({ createdAt: new Date(), updatedAt: new Date() }); const get = (t: string, id: string) => db(t).find(r => r.id === id);
const graph = (...nodes: any[]) => { const all = [{ id: 'i', type: 'input' }, ...nodes.map((d, n) => ({ id: `n${n}`, ...d })), { id: 'o', type: 'output' }]; return { nodes: all, edges: all.slice(1).map((n, k) => ({ id: `e${k}`, source: all[k].id, target: n.id })) }; };
const sends = () => ({ type: 'http', data: { method: 'POST', url, body: { a: 1 }, outputAs: 'h' } }), sets = (value: number) => ({ type: 'setValues', data: { fields: [{ name: 'n', value }] } });
const rule = (id: string, source: string, o: any = {}) => { db('rule').push({ id, slug: id, alias: null, projectId: 'p1', topicId: 't1', name: id, type: 'SCRIPT', status: 'PUBLISHED', reviewState: 'NONE', version: 1, definition: { source }, ruleVariables: null, inputSchema: null, outputSchema: null, tags: [], createdById: 'cat', ...at(), ...o });
  db('ruleVersion').push({ id: `v-${id}`, ruleId: id, version: 1, status: 'PUBLISHED', definition: get('rule', id).definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() }); };
const N = 3;
/** A live product: a rule, a rule that calls a shared one of another project, and a flow that sends for every case. ann and cat may edit, paul and vic only read; paul approves. */
async function world(flow = graph(sends(), sets(1))) {
  const ann = person('ann', 'MEMBER', { project: 'EDITOR' }), cat = person('cat', 'MEMBER', { project: 'EDITOR' }), paul = person('paul', 'MEMBER', { project: 'VIEWER', canApprove: true }), vic = person('vic', 'MEMBER', { project: 'VIEWER' });
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [{ id: 's', name: 'Decide', items: ['a', 'c', 'fl'] }], settings: {}, deletedAt: null, product: 'Loan', approved: { before: '2020-01-01T00:00:00.000Z' }, approvedVersion: 0, tags: [], ...at() });
  rule('a', 'return { ok: input.score >= 600 }'); rule('shared', 'return { extra: 1 }', { projectId: 'p2', topicId: null }); rule('c', 'return { extra: (await DR.solve("p2/shared", input)).extra }');
  db('flow').push({ id: 'fl', slug: 'fl', alias: null, projectId: 'p1', topicId: 't1', name: 'fl', kind: 'DECISION', status: 'PUBLISHED', reviewState: 'NONE', version: 1, graph: flow, tags: [], createdById: 'cat', ...at() }); db('flowVersion').push({ id: 'v-fl', flowId: 'fl', version: 1, status: 'PUBLISHED', graph: flow, createdAt: new Date() });
  for (let i = 0; i < N; i++) db('testCase').push({ id: `c${i}`, projectId: 'p1', targetType: 'topic', targetId: 't1', ruleId: null, name: `c${i}`, input: { score: 700 + i }, expectations: [{ kind: 'equals', path: 'ok', value: true }, { kind: 'equals', path: 'extra', value: 1 }], lastStatus: 'PENDING', deletedAt: null, ...at() });
  await run('ann'); await keepLive('p1', 't1'); took(); return { ann, cat, paul, vic };
}
const run = (by: string) => testing.runForTarget('topic', 't1', by); const change = () => { get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; };
const draft = (id: string, source: string) => Object.assign(get('rule', id), { definition: { source }, status: 'DRAFT' }); const foreign = () => draft('shared', 'return { extra: 1, z: 2 }');
/** Sends the product and waits for what submitting started. */
const send = async (by: any) => { await topics.submitProduct('t1', {}, by); const id = db('reviewRequest').filter(r => r.targetType === 'topic' && r.status === 'PENDING').at(-1).id as string; await testing.requestRuns(id); return id; };
const REFUSED = /needs the editor role/; const without = 'without the draft of "shared", which is no part of this request, ';

test('who may only read starts no run that sends: not on the working copy, not on what goes live, not through a rule', async () => {
  const { ann, vic } = await world(); change(); await run('ann'); await send(ann); took();
  await assert.rejects(mayRunTests('topic', 't1', 'p1', vic), REFUSED);
  // a draft that sends nothing, before an approved flow that does: the run of the draft is open to them and performs only that
  Object.assign(get('flow', 'fl'), { graph: graph(sets(5)), status: 'DRAFT' }); Object.assign(get('testCase', 'c0'), { lastStatus: 'PENDING', lastResult: null });
  await testing.runAsked('topic', 't1', vic); await testing.runCase('c0', vic); assert.equal(took(), 0); assert.equal(get('testCase', 'c0').lastStatus, 'PASS');
  await assert.rejects(testing.runAsked('topic', 't1', vic, { request: true }), REFUSED); assert.equal(took(), 0);
  assert.equal((await testing.runAsked('topic', 't1', vic, { request: true, unasked: true })).mayRun, false); assert.equal(took(), 0);
  await testing.runAsked('topic', 't1', ann, { request: true }); assert.ok(took() > 0, 'an editor may');
  // a rule that is a flow of its own sends as a flow does, also where another rule calls it
  assert.equal(await testing.testsReachOut('topic', 't1'), false); Object.assign(get('rule', 'shared'), { type: 'RULE_FLOW', definition: graph(sends()) });
  for (const [type, id] of [['rule', 'shared'], ['rule', 'c'], ['topic', 't1']]) assert.equal(await testing.testsReachOut(type, id), true, id); assert.equal(await testing.testsReachOut('rule', 'a'), false);
  await assert.rejects(mayRunTests('rule', 'c', 'p1', vic), REFUSED);
});

test('one run performs a step that sends once for each case, also while a request waits beside a draft of somebody else', async () => {
  const { ann } = await world(); change(); await run('ann'); const id = await send(ann); foreign(); for (const c of db('testCase')) Object.assign(c, { lastStatus: 'PENDING', lastResult: null }); took();
  await run('cat'); assert.equal(took(), N); let g = await gov.gate(id, ann); assert.deepEqual([g.tests?.old, g.tests?.passed], [N, 0], 'not run there: neither passed nor failed'); assert.ok(g.blocks.includes(`${without}${N} of ${N} test cases of the product were not run on this change yet`), g.blocks.join());
  await testing.startRun('topic', 't1', 'cat'); while ((testing.runState('topic', 't1') as any).running) await new Promise(r => setTimeout(r, 5)); assert.equal(took(), N);
  // asked for by name, by two people at once
  await Promise.all([testing.runAsked('topic', 't1', ann, { request: true }), testing.runAsked('topic', 't1', ann, { request: true })]); assert.equal(took(), N); g = await gov.gate(id, ann); assert.deepEqual([g.tests?.old, g.tests?.passed], [0, N]);
  await testing.runAsked('topic', 't1', ann, { request: true }); assert.equal(took(), 0, 'what passed there is not run again'); await run('cat'); assert.equal(took(), N); assert.equal((await gov.gate(id, ann)).tests?.passed, N, 'the result there stays');
  assert.ok(db('auditLog').some(a => a.action === 'review.cases' && a.details.ran === N));
});

test('where what goes live sends nothing, its run goes along with the one of the working copy', async () => {
  const { ann } = await world(graph(sets(1))); change(); await run('ann'); const id = await send(ann); foreign(); for (const c of db('testCase')) c.lastResult = {};
  assert.equal((await gov.gate(id, ann)).tests?.old, N); await run('cat'); assert.deepEqual([(await gov.gate(id, ann)).tests?.old, (await gov.gate(id, ann)).tests?.passed], [0, N]);
});

test('a run in which steps were left out is no result of a case', async () => {
  await world(); const was = structuredClone(get('testCase', 'c0')); get('testCase', 'c0').input = { score: 1 }; const r = await rehearse(new Set(), () => run('vic'));
  assert.equal(took(), 0); assert.equal(r.results.find(x => x.id === 'c0')!.pass, false); assert.deepEqual([get('testCase', 'c0').lastStatus, get('testCase', 'c0').lastResult], [was.lastStatus, was.lastResult]);
});

test('opening a request starts no run that sends, for a product, a flow or a rule; where nothing is sent the cases run', async () => {
  const { ann, paul } = await world(); db('testCase').push({ ...structuredClone(get('testCase', 'c0')), id: 'f', targetType: 'decision_flow', targetId: 'fl', expectations: [{ kind: 'max_ms', value: 100000 }] }, { ...structuredClone(get('testCase', 'c0')), id: 'r', targetType: 'rule', targetId: 'a', ruleId: 'a', lastStatus: 'PENDING', expectations: [{ kind: 'equals', path: 'ok', value: true }] });
  const open = (type: string, id: string, by: any) => testing.runAsked(type, id, by, { unasked: true, ...(type === 'topic' && { request: true }) });
  for (const [type, id] of [['topic', 't1'], ['decision_flow', 'fl']]) for (const by of [ann, paul]) { const r = await open(type, id, by); assert.deepEqual([r.asks, r.mayRun, r.total], [true, by === ann, 0], `${type} ${by.userId}`); }
  assert.equal(took(), 0); assert.equal((await open('rule', 'a', paul)).passed, 1); Object.assign(get('rule', 'a'), { type: 'RULE_FLOW', definition: graph(sends()) }); assert.equal((await open('rule', 'a', ann)).asks, true); assert.equal(took(), 0);
  // what has no cases has nothing to ask for
  assert.deepEqual(await open('rule', 'c', paul), { total: 0, passed: 0, results: [] }); assert.deepEqual(await open('release', 'x', paul), { total: 0, passed: 0, results: [] });
  await testing.runAsked('decision_flow', 'fl', ann); assert.equal(took(), 1, 'asked for');
  Object.assign(get('rule', 'a'), { type: 'SCRIPT', definition: { source: 'return { ok: true }' } }); get('flow', 'fl').graph = graph(sets(1)); assert.equal((await open('topic', 't1', paul)).passed, N); assert.equal(took(), 0);
});

test('an approver who may only read approves once the person who asked has run the cases, whoever else has a draft', async () => {
  const { ann, paul } = await world(); foreign(); change(); await run('ann'); assert.deepEqual((await topics.readiness('t1', ann) as any).again, { cases: N, without: without.slice(0, -2) }); took();
  const id = await send(ann); assert.equal(took(), N, 'submitting runs them once on what was sent'); const g = await gov.gate(id, paul); assert.deepEqual([g.blocks, g.tests?.passed], [[], N]);
  await run('cat'); took(); await gov.decide(id, 'APPROVED', undefined, paul); assert.equal(get('reviewRequest', id).status, 'APPROVED'); assert.equal(took(), 0);
});

test('a draft that somebody begins after the request asks nothing more of the person who sent it', async () => {
  const { ann, paul } = await world(); change(); await run('ann'); assert.equal((await topics.readiness('t1', ann) as any).again, undefined); took(); const id = await send(ann); assert.equal(took(), 0);
  draft('shared', 'return { extra: 9 }'); await run('cat'); assert.equal(get('testCase', 'c0').lastStatus, 'FAIL'); assert.deepEqual((await gov.gate(id, paul)).blocks, []); await gov.decide(id, 'APPROVED', undefined, paul);
});

test('cases that are to run again: who may only read is told who runs them, and a run that is going on is named', async () => {
  const { ann, paul } = await world(); change(); await run('ann'); const id = await send(ann); for (const c of db('testCase')) c.lastResult = {};
  const who = 'ann@x or another editor of the project has to run them, since they write to or call another system'; assert.deepEqual((await gov.gate(id, paul)).blocks, [`${N} of ${N} test cases of the product were not run on this change yet`, who]);
  assert.ok(!(await gov.gate(id, ann)).blocks.includes(who)); await assert.rejects(gov.decide(id, 'APPROVED', undefined, paul), /ann@x or another editor of the project has to run them/);
  foreign(); const going = testing.runAsked('topic', 't1', ann, { request: true }); while (!testing.requestRuns(id)) await new Promise(r => setTimeout(r, 1)); const g = await gov.gate(id, paul); assert.equal(g.tests?.running, true); assert.ok(!g.blocks.includes(who)); await going; assert.deepEqual((await gov.gate(id, paul)).blocks, []);
});

test('the gate names the drafts the reader may open, and counts the others', async () => {
  const { ann, vic } = await world(graph(sets(1))); change(); await run('ann'); const id = await send(ann); foreign(); for (const c of db('testCase')) c.lastResult = {};
  const said = async (by: any) => (await gov.gate(id, by)).blocks.find(b => b.startsWith('without')); assert.match((await said(vic))!, /^without the draft of "shared", which is no part/);
  get('project', 'p2').visibility = 'PRIVATE'; db('projectMember').push({ id: 'm', projectId: 'p2', userId: 'ann', role: 'EDITOR' });
  assert.equal(await said(vic), `without 1 draft you cannot open, which is no part of this request, ${N} of ${N} test cases of the product were not run on this change yet`); assert.match((await said(ann))!, /"shared"/);
  draft('a', 'return { ok: input.score >= 600, k: 1 }'); assert.match((await said(vic))!, /^without the drafts of "a" and 1 you cannot open, which are no part of this request, /);
  assert.equal(await withoutWords([], vic), '');
});

test('a run on the working copy that ends while the one of the request is kept: no half of one result beside the other', async t => {
  const { ann } = await world(); foreign(); change(); await run('ann'); const model = (prisma as any).testCase, read = model.findUnique; let crossed = 0; t.after(() => { model.findUnique = read; });
  model.findUnique = async (a: any) => {
    const seen = structuredClone(await read(a)); if (!a.select?.lastResult || !a.select?.input || crossed++) return seen;
    const row = get('testCase', a.where.id); row.lastStatus = 'FAIL'; row.lastResult = { at: 'meanwhile', ranOn: { other: 1 }, checks: [{ ok: false, message: 'meanwhile' }] }; return seen;
  };
  await send(ann); const c = get('testCase', 'c0'); assert.ok(crossed > 1, 'read once more');
  assert.deepEqual([c.lastStatus, c.lastResult.at, c.lastResult.ranOn, Object.values<any>(c.lastResult.onRequest)[0].pass], ['FAIL', 'meanwhile', { other: 1 }, true]);
});
