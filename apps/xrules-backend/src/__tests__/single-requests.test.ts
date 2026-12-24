// npx tsx --test src/__tests__/single-requests.test.ts
// The request of one rule or one flow is judged on what goes live with it: as it was sent, with the approved version of everything it calls and of the
// product around it. A draft of a colleague neither holds it up nor lets it through, and a step that sends runs once. A server of this test counts the calls.
import * as rules from '../services/rules.service.js';
import * as flows from '../services/flows.service.js';
import { emergencyFix } from '../services/breakglass.service.js';
import * as ops from '../platform/ops.js';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as topics from '../platform/topics.js';
import * as testing from '../platform/testing.js';
import { keepLive } from '../platform/product-live.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
let calls = 0, url = ''; const other = http.createServer((q, r) => { q.resume(); q.on('end', () => { calls++; r.setHeader('content-type', 'application/json'); r.end('{"ok":1}'); }); });
before(() => new Promise<void>(r => other.listen(0, '127.0.0.1', () => { url = `http://127.0.0.1:${(other.address() as any).port}/x`; r(); }))); after(() => { other.close(); other.closeAllConnections(); });
beforeEach(() => { reset(); calls = 0; }); const took = () => { const n = calls; calls = 0; return n; };

const at = () => ({ createdAt: new Date(), updatedAt: new Date() }), get = (t: string, id: string) => db(t).find(r => r.id === id), eq = (path: string, value: any) => ({ kind: 'equals', path, value });
const graph = (...nodes: any[]) => { const all = [{ id: 'i', type: 'input' }, ...nodes.map((d, n) => ({ id: `n${n}`, ...d })), { id: 'o', type: 'output' }]; return { nodes: all, edges: all.slice(1).map((n, k) => ({ id: `e${k}`, source: all[k].id, target: n.id })) }; };
const sends = () => ({ type: 'http', data: { method: 'POST', url, body: { a: 1 }, outputAs: 'h' } }), sets = (value: number) => ({ type: 'setValues', data: { fields: [{ name: 'n', value }] } });
const publish = (id: string, version: number) => { Object.assign(get('rule', id), { status: 'PUBLISHED', version }); db('ruleVersion').push({ id: `v${version}-${id}`, ruleId: id, version, status: 'PUBLISHED', definition: structuredClone(get('rule', id).definition), inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() }); };
const rule = (id: string, source: string, o: any = {}, live = true) => { db('rule').push({ id, slug: id, alias: null, projectId: 'p1', topicId: 't1', name: id, type: 'SCRIPT', status: 'DRAFT', reviewState: 'NONE', version: 1, definition: { source }, ruleVariables: null, inputSchema: null, outputSchema: null, tags: [], createdById: 'dan', ...at(), ...o }); if (live) publish(id, 1); };
const flow = (id: string, g: any, o: any = {}) => { db('flow').push({ id, slug: id, alias: null, projectId: 'p1', topicId: 't1', name: id, kind: 'DECISION', status: 'PUBLISHED', reviewState: 'NONE', version: 1, graph: g, tags: [], createdById: 'dan', ...at(), ...o }); db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph: structuredClone(g), createdAt: new Date() }); };
const kase = (id: string, targetType: string, targetId: string, expectations: any[], input: any = { score: 700 }) => db('testCase').push({ id, projectId: 'p1', targetType, targetId, ruleId: targetType === 'rule' ? targetId : null, name: id, input, expectations, lastStatus: 'PENDING', lastResult: null, deletedAt: null, ...at() });
const draft = (id: string, source: string) => Object.assign(get('rule', id), { definition: { source }, status: 'DRAFT' });
const people = () => ({ ann: person('ann', 'INTEGRATOR', { project: 'EDITOR' }), cat: person('cat', 'MEMBER', { project: 'EDITOR' }), paul: person('paul', 'MEMBER', { project: 'VIEWER', canApprove: true }), vic: person('vic', 'MEMBER', { project: 'VIEWER' }) });
/** A live product with these steps; `calc` belongs to it as well, and only other rules call it. */
async function product(steps: Record<string, string>, calc = 'return { x: 1 }', flows: Record<string, any> = {}) {
  const who = people(); db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [{ id: 's', name: 'Decide', items: [...Object.keys(steps), ...Object.keys(flows)] }], settings: {}, deletedAt: null, product: 'Loan', approved: { before: '2020-01-01T00:00:00.000Z' }, approvedVersion: 0, tags: [], ...at() });
  rule('calc', calc); for (const [id, source] of Object.entries(steps)) rule(id, source); for (const [id, g] of Object.entries(flows)) flow(id, g); await keepLive('p1', 't1'); return who;
}
const idle = async () => { for (const end = Date.now() + 20000; Date.now() < end;) { await new Promise(r => setTimeout(r, 2)); if (!db('reviewRequest').some(r => testing.requestRuns(r.id))) return; } assert.fail('a run goes on'); };
/** Sends one rule or flow and waits for what that started. */
const send = async (id: string, by: any, targetType = 'rule') => { const r = await gov.submit({ targetType, targetId: id }, by); await idle(); return r.id as string; };
const run = (type: string, id: string, by = 'ann') => testing.runForTarget(type, id, by); const blocks = async (id: string, by: any) => (await gov.gate(id, by)).blocks as string[];
const calls_ = 'return { y: (await DR.solve("calc", input)).x }', no = (name: string) => `without the draft of "${name}", which is no part of this request, `;

for (const kind of ['rule', 'flow'] as const) test(`own cases of a ${kind}: a failing draft of a colleague in a rule it calls does not hold it up`, async () => {
  const { ann, paul } = await product({ a: 'return {}' }); const type = kind === 'rule' ? 'rule' : 'decision_flow', id = kind === 'rule' ? 'a' : 'f';
  if (kind === 'rule') draft('a', calls_); else { flow('f', graph(sets(1)), { topicId: null }); Object.assign(get('flow', 'f'), { status: 'DRAFT', graph: graph({ type: 'ruleCall', data: { rule: 'calc', outputAs: 'c' } }) }); }
  kase('k', type, id, [eq(kind === 'rule' ? 'y' : 'c.x', 1)]); assert.equal((await run(type, id)).passed, 1, JSON.stringify(get('testCase', 'k').lastResult)); const r = await send(id, ann, type); assert.deepEqual(await blocks(r, paul), []);
  draft('calc', 'throw new Error("not ready")'); assert.deepEqual(await blocks(r, paul), [], 'its own result from before still holds'); assert.equal((await run(type, id, 'cat')).passed, 0); assert.equal(get('testCase', 'k').lastStatus === 'PASS', false);
  const g = await gov.gate(r, paul); assert.deepEqual([g.blocks, g.tests?.passed, g.tests?.total, g.tests?.old], [[], 1, 1, 0]);
  await gov.decide(r, 'APPROVED', undefined, paul); assert.equal(get('reviewRequest', r).status, 'APPROVED');
});

for (const kind of ['rule', 'flow'] as const) test(`own cases of a ${kind}: a passing draft of a colleague does not hide what fails without it`, async () => {
  const { ann, cat, paul } = await product({ a: 'return {}' }); const type = kind === 'rule' ? 'rule' : 'decision_flow', id = kind === 'rule' ? 'a' : 'f';
  if (kind === 'rule') draft('a', calls_); else { flow('f', graph(sets(1)), { topicId: null }); Object.assign(get('flow', 'f'), { status: 'DRAFT', graph: graph({ type: 'ruleCall', data: { rule: 'calc', outputAs: 'c' } }) }); }
  draft('calc', 'return { x: 5 }'); kase('k', type, id, [eq(kind === 'rule' ? 'y' : 'c.x', 5)]); assert.equal((await run(type, id)).passed, 1);
  const r = await send(id, ann, type); const g = await gov.gate(r, paul); assert.deepEqual([g.blocks, g.tests?.fails], [[`${no('calc')}1 of 1 test cases fail`], ['k']]); await assert.rejects(gov.decide(r, 'APPROVED', undefined, paul), /1 of 1 test cases fail/);
  // sent by the colleague as well it is still another request; approved, it answers callers, and the result on both counts
  const c = await send('calc', cat); assert.deepEqual(await blocks(r, paul), [`${no('calc')}1 of 1 test cases fail`]); Object.assign(get('reviewRequest', c), { status: 'APPROVED' }); publish('calc', 2); assert.deepEqual(await blocks(r, paul), []);
});

test('own cases: a rule that nobody approved is missing for callers, whatever its draft gives', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); rule('new', 'return { x: 7 }', { topicId: null }, false); draft('a', 'return { y: (await DR.solve("new", input)).x }'); kase('k', 'rule', 'a', [eq('y', 7)]); assert.equal((await run('rule', 'a')).passed, 1);
  const r = await send('a', ann); assert.deepEqual(await blocks(r, paul), [`${no('new')}1 of 1 test cases fail`]); assert.match(JSON.stringify(Object.values<any>(get('testCase', 'k').lastResult.onRequest)[0].checks), /has no published version/);
});

test('a rule that calls one the same person sent as well: it counts as it was sent, and is approved first', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); draft('calc', 'return { x: 5 }'); draft('a', calls_); kase('k', 'rule', 'a', [eq('y', 5)]); kase('c', 'rule', 'calc', [eq('x', 5)]); await run('rule', 'a'); await run('rule', 'calc');
  const c = await send('calc', ann), r = await send('a', ann); const first = 'it calls "calc", which waits for approval too: approve that one first'; assert.deepEqual(await blocks(r, paul), [first]); assert.deepEqual(await blocks(c, paul), []); await assert.rejects(gov.decide(r, 'APPROVED', undefined, paul), /approve that one first/);
  // beside the draft of somebody else too, which the approved version stands in for
  rule('far', 'return { z: 1 }', { topicId: null }); draft('a', 'return { y: (await DR.solve("calc", input)).x + (await DR.solve("far", input)).z }'); get('reviewRequest', r).status = 'WITHDRAWN'; get('testCase', 'k').expectations = [eq('y', 6)]; get('rule', 'a').reviewState = 'NONE'; draft('far', 'return { z: 90 }'); await run('rule', 'a');
  const again = await send('a', ann); assert.deepEqual(await blocks(again, paul), [first]); assert.equal((await gov.gate(again, paul)).tests?.passed, 1); await gov.decide(c, 'APPROVED', undefined, paul); assert.deepEqual(await blocks(again, paul), []); await gov.decide(again, 'APPROVED', undefined, paul);
});

test('cases of the product: a failing draft of a colleague in another step does not hold up a rule', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }' }); kase('k', 'topic', 't1', [eq('p', 2), eq('q', 1)]); draft('a', 'return { p: 2 }'); assert.equal((await run('topic', 't1')).passed, 1);
  const r = await send('a', ann); draft('c', 'return { q: 9 }'); assert.equal((await run('topic', 't1', 'cat')).passed, 0); const g = await gov.gate(r, paul); assert.deepEqual([g.blocks, g.tests?.of, g.tests?.passed], [[], { type: 'topic', id: 't1' }, 1]);
  await gov.decide(r, 'APPROVED', undefined, paul);
});

test('cases of the product: a passing draft of a colleague does not hide what fails without it, in a step or in a rule a step calls', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }', d: calls_ }); draft('a', 'return { p: 2 }');
  for (const [id, source, path] of [['c', 'return { q: 2 }', 'q'], ['calc', 'return { x: 2 }', 'y']]) {
    db('testCase').splice(0); kase('k', 'topic', 't1', [eq('p', 2), eq(path, 2)]); const was = get('rule', id).definition; draft(id, source); assert.equal((await run('topic', 't1')).passed, 1);
    const r = await send('a', ann); assert.deepEqual(await blocks(r, paul), [`${no(id)}1 of 1 test cases fail`], id); get('reviewRequest', r).status = 'WITHDRAWN'; Object.assign(get('rule', id), { definition: was, status: 'PUBLISHED' });
  }
});

test('a rule that steps call, without cases of its own, is run as it was sent by the cases of the product', async () => {
  const { ann, paul } = await product({ d: calls_, c: 'return { q: 1 }' }); draft('calc', 'return { x: 5 }'); draft('c', 'return { q: 9 }'); kase('k', 'topic', 't1', [eq('y', 5), eq('q', 1)]); assert.equal((await run('topic', 't1')).passed, 0);
  const r = await send('calc', ann); assert.deepEqual([await blocks(r, paul), (await gov.gate(r, paul)).tests?.passed], [[], 1]);
});

test('a change of the product that was not sent is no part of the request of a step', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }' }); draft('a', 'return { p: 2 }'); get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; kase('k', 'topic', 't1', [eq('p', 2), eq('outcome', 'Refer')]); assert.equal((await run('topic', 't1')).passed, 1);
  const r = await send('a', ann); assert.deepEqual(await blocks(r, paul), [`${no('Loan')}1 of 1 test cases fail`]);
  // the same person sends the product as well: then it is
  await gov.decide(r, 'REJECTED', 'together', paul); await run('topic', 't1'); await topics.submitProduct('t1', {}, ann); await idle(); for (const x of db('reviewRequest').filter(x => x.status === 'PENDING')) assert.deepEqual(await blocks(x.id, paul), [], x.targetType);
});

test('a step that only the change of the product brings in is judged with that change', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }' }); rule('b', 'return { r: 1 }', {}, false); get('topic', 't1').stages = [{ id: 's', name: 'Decide', items: ['a', 'c', 'b'] }]; draft('c', 'return { q: 9 }');
  kase('k', 'topic', 't1', [eq('p', 1), eq('q', 1), eq('r', 1)]); const r = await send('b', ann); assert.deepEqual(await blocks(r, paul), []); get('testCase', 'k').expectations = [eq('q', 9)]; get('testCase', 'k').lastResult = null; await testing.runAsked('rule', 'b', ann, { request: r }); assert.deepEqual(await blocks(r, paul), [`${no('c')}1 of 1 test cases fail`]);
});

test('a rule that only the draft of a colleague runs needs cases of its own', async () => {
  const { ann, paul } = await product({ c: 'return { q: 1 }' }); rule('new', 'return { x: 7 }', {}, false); draft('c', 'return { q: (await DR.solve("new", input)).x }'); kase('k', 'topic', 't1', [eq('q', 7)]); assert.equal((await run('topic', 't1')).passed, 1);
  const r = await send('new', ann); assert.deepEqual(await blocks(r, paul), [`no test cases: ${no('c')}no step of its product runs it, so it needs its own`]);
});

test('two people wait at once: each has a result on what goes live with their own request, and none pushes the other out', async () => {
  const { ann, cat, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }' }); kase('k', 'topic', 't1', [{ kind: 'max_ms', value: 100000 }]); draft('a', 'return { p: 2 }'); draft('c', 'return { q: 2 }');
  const r = await send('a', ann), s = await send('c', cat); for (const x of [r, s, r]) assert.deepEqual((await gov.gate(x, paul)).tests?.passed, 1); assert.equal(Object.keys(get('testCase', 'k').lastResult.onRequest).length, 2);
  await run('topic', 't1', 'cat'); for (const x of [r, s]) assert.deepEqual(await blocks(x, paul), []); assert.equal(Object.keys(get('testCase', 'k').lastResult.onRequest).length, 2);
});

test('nothing is sent twice: one run for all parts of a submission, none on opening, none after another edit of the colleague', async () => {
  const { ann, cat, paul } = await product({ a: 'return { p: 1 }', d: calls_ }, 'return { x: 1 }', { fl: graph(sends()) }); for (const k of ['k1', 'k2']) kase(k, 'topic', 't1', [eq('p', 2), eq('y', 1)]);
  draft('a', 'return { p: 2 }'); draft('calc', 'return { x: 1, z: 1 }'); get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; await run('topic', 't1'); assert.equal(took(), 2);
  get('rule', 'calc').reviewState = 'PENDING'; db('reviewRequest').push({ id: 'cats', projectId: 'p1', targetType: 'rule', targetId: 'calc', title: 'calc', status: 'PENDING', submittedBy: 'cat@x', submittedById: 'cat', snapshot: {}, createdAt: new Date() });
  assert.deepEqual((await topics.readiness('t1', ann) as any).again, { cases: 2, without: no('calc').slice(0, -2) }); assert.equal(took(), 0); await topics.submitProduct('t1', {}, ann); await idle(); assert.equal(took(), 2, 'the rule and the product were sent, the cases ran once');
  const mine = db('reviewRequest').filter(r => r.submittedBy === 'ann@x'); assert.equal(mine.length, 2); for (const r of mine) assert.deepEqual(await blocks(r.id, paul), [], r.targetType);
  for (const r of mine) for (const by of [ann, paul]) { await testing.runAsked(r.targetType, r.targetId, by, { unasked: true, request: r.id }); await testing.runAsked('topic', 't1', by, { unasked: true, request: r.id }); } assert.equal(took(), 0, 'opening them');
  draft('calc', 'return { x: 77 }'); for (const r of mine) assert.deepEqual(await blocks(r.id, paul), []); await run('topic', 't1', 'cat'); assert.equal(took(), 2, 'the run of the colleague, on the working copy'); for (const r of mine) assert.deepEqual(await blocks(r.id, paul), []);
  for (const r of mine) await testing.runAsked('topic', 't1', ann, { request: r.id }); assert.equal(took(), 0, 'what passed is not run again');
  for (const r of mine) await gov.decide(r.id, 'APPROVED', undefined, paul); assert.equal(took(), 0, 'approving them'); assert.ok(cat);
});

test('a flow that sends: the person is told before, submitting runs its cases once on what goes live, and a reader starts none', async () => {
  const { ann, paul, vic } = await product({ a: 'return {}' }); flow('f', graph(sets(1)), { topicId: null }); Object.assign(get('flow', 'f'), { status: 'DRAFT', graph: graph(sends(), { type: 'ruleCall', data: { rule: 'calc', outputAs: 'c' } }) }); draft('calc', 'return { x: 5 }'); kase('k', 'decision_flow', 'f', [eq('c.x', 1)]);
  assert.deepEqual(await testing.runsBeforeAsking('decision_flow', 'f', ann), { cases: 1, without: no('calc').slice(0, -2) }); assert.equal(took(), 0); const r = await send('f', ann, 'decision_flow'); assert.equal(took(), 1); assert.deepEqual(await blocks(r, paul), []);
  get('testCase', 'k').lastResult = null; assert.deepEqual(await blocks(r, paul), [`${no('calc')}1 of 1 test cases were not run on this change yet`, 'ann@x or another editor of the project has to run them, since they write to or call another system']);
  const open = await testing.runAsked('decision_flow', 'f', paul, { unasked: true, request: r }); assert.deepEqual([open.asks, open.mayRun], [true, false]); await assert.rejects(testing.runAsked('decision_flow', 'f', vic, { request: r }), /needs the editor role/); assert.equal(took(), 0);
  await Promise.all([testing.runAsked('decision_flow', 'f', ann, { request: r }), testing.runAsked('decision_flow', 'f', ann, { request: r })]); assert.equal(took(), 1); assert.deepEqual(await blocks(r, paul), []); assert.ok(db('execution').every(x => x.targetType === 'step'), 'no record of a decision');
  assert.equal(await testing.runsBeforeAsking('rule', 'a', ann), null); await assert.rejects(testing.runsBeforeAsking('decision_flow', 'f', { ...vic, userId: 'nobody' }));
});

test('the gate names only the drafts the reader may open', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); rule('far', 'return { x: 1 }', { projectId: 'p2', topicId: null }); draft('a', 'return { y: (await DR.solve("p2/far", input)).x }'); draft('far', 'return { x: 5 }'); kase('k', 'rule', 'a', [eq('y', 5)]); const r = await send('a', ann); assert.match((await blocks(r, paul))[0], /^without the draft of "far", /);
  get('project', 'p2').visibility = 'PRIVATE'; db('projectMember').push({ id: 'm', projectId: 'p2', userId: 'ann', role: 'EDITOR' }); assert.match((await blocks(r, paul))[0], /^without 1 draft you cannot open, which is no part of this request, /); assert.match((await gov.gate(r, ann)).blocks.join(), /"far"/);
});

test('a request says which others it was made with only through the server', async () => {
  const { ann } = await product({ a: 'return {}' }); draft('a', 'return { p: 1 }'); kase('k', 'rule', 'a', [{ kind: 'max_ms', value: 100000 }]); const r = await gov.submit({ targetType: 'rule', targetId: 'a', evidence: { submission: 'theirs', note: 1 } }, ann); assert.deepEqual(get('reviewRequest', r.id).evidence, { note: 1 });
});

// ---------------------------------------------------------------- what the same person has waiting, and the order of approval
test('sent from the bottom up: the called rule counts with the one that calls it, and both are approved in that order', async () => {
  const { ann, paul } = await product({ a: calls_ }); draft('calc', 'return { x: 5 }'); draft('a', 'return { y: (await DR.solve("calc", input)).x + 1 }'); kase('k', 'topic', 't1', [eq('y', 6)]); assert.equal((await run('topic', 't1')).passed, 1);
  const c = await send('calc', ann), r = await send('a', ann); assert.deepEqual(await blocks(c, paul), []); assert.deepEqual(await blocks(r, paul), ['it calls "calc", which waits for approval too: approve that one first']);
  await gov.decide(c, 'APPROVED', undefined, paul); assert.deepEqual(await blocks(r, paul), []); await gov.decide(r, 'APPROVED', undefined, paul); assert.deepEqual(get('reviewRequest', r).evidence.counted, { total: 1, passed: 1, of: { type: 'topic', id: 't1' } });
});

test('one part sent back and the product sent again: the part that still waits stays approvable', async () => {
  const { ann, paul } = await product({ a: calls_ }); draft('calc', 'return { x: 5 }'); draft('a', 'return { y: (await DR.solve("calc", input)).x + 1 }'); kase('k', 'topic', 't1', [eq('y', 6)]); await run('topic', 't1'); await topics.submitProduct('t1', {}, ann); await idle();
  const of = (id: string) => db('reviewRequest').find(x => x.targetId === id && x.status === 'PENDING').id as string; assert.deepEqual(await blocks(of('calc'), paul), []); await gov.decide(of('a'), 'REJECTED', 'again', paul); await topics.submitProduct('t1', {}, ann); await idle(); assert.deepEqual(await blocks(of('calc'), paul), []);
});

for (const [how, a, b] of [['by a name that is worked out', 'const n = input.none || "calc"; return { p: (await DR.solve(n, input)).x }', 'const n = input.none || "calc"; return { q: (await DR.solve(n, input)).x }'],
  ['under a condition', 'return { p: input.deep ? 1 : (await DR.solve("b", { deep: 1 })).q }', 'return { q: input.deep ? 1 : (await DR.solve("a", { deep: 1 })).p }']] as const)
  test(`two steps that can call each other ${how} do not wait for each other`, async () => {
    const { ann, paul } = await product({ a: 'return { p: 0 }', b: 'return { q: 0 }' }); draft('a', a); draft('b', b); kase('k', 'topic', 't1', [eq('p', 1), eq('q', 1)]); assert.equal((await run('topic', 't1')).passed, 1, JSON.stringify(get('testCase', 'k').lastResult.checks));
    await topics.submitProduct('t1', {}, ann); await idle(); const rs = db('reviewRequest').filter(x => x.status === 'PENDING'); assert.equal(rs.length, 2); for (const r of rs) assert.deepEqual(await blocks(r.id, paul), []); for (const r of rs) await gov.decide(r.id, 'APPROVED', undefined, paul);
  });

test('a new rule outside a product waits for the one it calls; what the draft of a colleague calls sets no order', async () => {
  const { ann, paul } = await product({ s: 'return {}' }); rule('n', 'return { y: (await DR.solve("calc", input)).x }', { topicId: null }, false); draft('calc', 'return { x: 5 }'); kase('k', 'rule', 'n', [eq('y', 5)]); kase('c', 'rule', 'calc', [eq('x', 5)]); await run('rule', 'n'); await run('rule', 'calc');
  const c = await send('calc', ann); assert.deepEqual(await blocks(await send('n', ann), paul), ['it calls "calc", which waits for approval too: approve that one first']); assert.deepEqual(await blocks(c, paul), []);
  rule('m', 'return { z: 1 }', { topicId: null }); rule('u', 'return {}', { topicId: null }); draft('u', 'return { y: (await DR.solve("m", input)).z }'); draft('m', 'return { z: (await DR.solve("calc", input)).x }'); kase('u1', 'rule', 'u', [eq('y', 1)]); assert.deepEqual(await blocks(await send('u', ann), paul), []);
});

// ---------------------------------------------------------------- the drafts of colleagues come and go
test('a colleague who stops calling a rule, or takes the step out, does not hold that rule up', async () => {
  for (const go of [() => draft('d', 'return { y: 9 }'), () => { get('topic', 't1').stages = [{ id: 's', name: 'Decide', items: ['c'] }]; }]) {
    reset(); const { ann, paul } = await product({ d: calls_, c: 'return { q: 1 }' }); draft('calc', 'return { x: 5 }'); kase('k', 'topic', 't1', [eq('y', 5)]); assert.equal((await run('topic', 't1')).passed, 1); const r = await send('calc', ann); assert.deepEqual(await blocks(r, paul), []);
    go(); await testing.runAsked('topic', 't1', ann, { request: r }); const g = await gov.gate(r, paul); assert.deepEqual([g.blocks, g.tests?.passed], [[], 1]);
  }
});

test('a draft that is taken back leaves the request as it was: the run for it counts, and nothing is sent again', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); flow('f', graph(sets(1)), { topicId: null }); Object.assign(get('flow', 'f'), { status: 'DRAFT', graph: graph(sends(), { type: 'ruleCall', data: { rule: 'calc', outputAs: 'c' } }) }); draft('calc', 'return { x: 5 }'); kase('k', 'decision_flow', 'f', [eq('c.x', 1)]);
  await run('decision_flow', 'f'); assert.equal(took(), 1); const r = await send('f', ann, 'decision_flow'); assert.equal(took(), 1); draft('calc', 'return { x: 1 }'); const g = await gov.gate(r, paul); assert.deepEqual([g.blocks, g.tests?.passed, g.tests?.fails], [[], 1, []]); assert.equal(took(), 0);
});

test('approving one request does not make the result of the next one old', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }' }, undefined, { fl: graph(sends()) }); get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; draft('a', 'return { p: 2 }'); draft('c', 'return { q: 2 }'); kase('k', 'topic', 't1', [{ kind: 'max_ms', value: 100000 }]);
  const r = await send('a', ann), s = await send('c', ann); assert.equal(took(), 2); await gov.decide(r, 'APPROVED', undefined, paul); await keepLive('p1', 't1'); assert.ok(get('topic', 't1').approvedVersion > 1); assert.deepEqual(await blocks(s, paul), []); assert.equal(took(), 0);
});

test('the person is told of a run that sends also where a colleague took the sending step out', async () => {
  const { ann } = await product({ a: 'return { p: 1 }' }); rule('mail', '', { type: 'RULE_FLOW', definition: graph(sends()) }); get('topic', 't1').stages[0].items.push('mail'); get('topic', 't1').approved = { before: '2020-01-01T00:00:00.000Z' }; await keepLive('p1', 't1'); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2)]);
  get('topic', 't1').stages = [{ id: 's', name: 'Decide', items: ['a'] }]; assert.equal((await testing.runsBeforeAsking('rule', 'a', ann))?.cases, 1); assert.equal(took(), 0); await send('a', ann); assert.equal(took(), 1);
});

// ---------------------------------------------------------------- results
test('a result does not count once a rule it called was deleted, or another version of its model answers', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); draft('a', calls_); kase('k', 'rule', 'a', [eq('y', 1)]); await run('rule', 'a'); const r = await send('a', ann); assert.deepEqual(await blocks(r, paul), []); db('rule').splice(db('rule').findIndex(x => x.id === 'calc'), 1); assert.match((await blocks(r, paul)).join(), /have to be run once more/);
  await run('rule', 'a'); assert.deepEqual(await blocks(r, paul), ['1 of 1 test cases fail']);
  const { ranOn } = await import('../platform/ran-on.js'); db('model').push({ id: 'mo', slug: 'risk', projectId: 'p1', name: 'Risk', config: {}, ...at() }); const version = (v: number, status: string) => db('modelVersion').push({ id: `mo${v}`, modelId: 'mo', version: v, status, ...at() }); version(1, 'PUBLISHED');
  const step = graph({ type: 'model', data: { model: 'risk' } }); rule('mc', '', { type: 'MODEL_CALL', definition: { model: 'risk' }, topicId: null }); rule('pin', '', { type: 'MODEL_CALL', definition: { model: 'risk', version: 1 }, topicId: null }); flow('mf', step, { topicId: null }); const marks = async (type: string, id: string) => JSON.stringify(await (await ranOn(type, id))!.marks({}));
  const was = [await marks('rule', 'mc'), await marks('decision_flow', 'mf'), await marks('rule', 'pin')]; get('modelVersion', 'mo1').status = 'RETIRED'; version(2, 'PUBLISHED'); const now = [await marks('rule', 'mc'), await marks('decision_flow', 'mf'), await marks('rule', 'pin')]; assert.deepEqual(was.map((x, i) => x === now[i]), [false, false, true]);
});

test('the newest run on the same content counts, also where an older one passed', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); draft('a', 'return { y: input.score }'); draft('calc', 'return { x: 2 }'); kase('k', 'rule', 'a', [eq('y', 700)]); await run('rule', 'a'); const r = await send('a', ann); assert.deepEqual(await blocks(r, paul), []); const c = get('testCase', 'k'); const { ranOn } = await import('../platform/ran-on.js'); assert.ok(await ranOn('rule', 'a'));
  c.lastResult.onRequest = Object.fromEntries([[(await import('node:crypto')).createHash('sha1').update(JSON.stringify((await import('../services/live-version.js')).stable(c.lastResult.ranOn))).digest('hex'), { at: '2024-01-01T00:00:00Z', pass: true, checks: [] }]]); c.expectations = [eq('y', 1)]; await run('rule', 'a'); assert.deepEqual(await blocks(r, paul), ['1 of 1 test cases fail']);
});

test('the kept result names no rule of a project that the reader cannot open', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); rule('far', 'return { x: 1 }', { projectId: 'p2', topicId: null, name: 'Merger watch list' }, false); draft('a', 'return { y: (await DR.solve("p2/far", input)).x }'); kase('k', 'rule', 'a', [eq('y', 1)]); get('project', 'p2').visibility = 'PRIVATE'; db('projectMember').push({ id: 'm', projectId: 'p2', userId: 'ann', role: 'EDITOR' });
  await run('rule', 'a'); await send('a', ann); const seen = JSON.stringify(await testing.listForTarget('rule', 'a', paul)); assert.match(seen, /A rule of another project has no published version/); assert.doesNotMatch(seen, /Merger/);
});

test('Run for a request that was decided meanwhile runs nothing', async () => {
  const { ann } = await product({ a: 'return {}' }); flow('f', graph(sends()), { topicId: null }); kase('k', 'decision_flow', 'f', [{ kind: 'max_ms', value: 100000 }]); const r = await send('f', ann, 'decision_flow'); took(); get('reviewRequest', r).status = 'APPROVED';
  await assert.rejects(testing.runAsked('decision_flow', 'f', ann, { request: r }), /decided or withdrawn meanwhile/); assert.equal((await testing.runAsked('decision_flow', 'f', ann, { request: r, unasked: true })).total, 0); assert.equal(took(), 0);
});

test('sending a product works out once what goes live with it, however many steps changed', async () => {
  const asks = async (n: number) => { reset(); const ids = Array.from({ length: n }, (_, i) => `s${i}`); const { ann } = await product(Object.fromEntries(ids.map(i => [i, 'return {}']))); for (const i of ids) draft(i, 'return { n: 1 }'); draft('calc', 'return { x: 3 }'); kase('k', 'topic', 't1', [{ kind: 'max_ms', value: 100000 }]); await run('topic', 't1');
    let rows = 0; const was = (prisma as any).rule.findMany; (prisma as any).rule.findMany = async (a: any) => { const l = await was(a); rows += l.length; return l; }; try { await testing.runsOnAsking(ids.map(targetId => ({ targetType: 'rule', targetId, submittedBy: 'ann@x', submittedById: 'ann', createdAt: new Date(), along: ids })), ann); } finally { (prisma as any).rule.findMany = was; } return rows / n; };
  const few = await asks(4), many = await asks(16); assert.ok(many <= few * 1.5, `${few} rows a step with 4 steps, ${many} with 16`);
});

// ---------------------------------------------------------------- found by a second review
for (const between of ['a step', 'a setting of the product'] as const) test(`a called rule, ${between} and the caller sent one by one: one of them can always be approved`, async () => {
  const { ann, paul } = await product({ q: 'return { q: 1 }', y: calls_ }); draft('calc', 'return { x: 5 }'); draft('y', 'return { y: (await DR.solve("calc", input)).x + 1 }');
  if (between === 'a step') draft('q', 'return { q: 2 }'); else get('topic', 't1').settings = { noReason: { outcome: 'Refer' } };
  kase('k', 'topic', 't1', [eq('y', 6), between === 'a step' ? eq('q', 2) : eq('outcome', 'Refer')]); assert.equal((await run('topic', 't1')).passed, 1, JSON.stringify(get('testCase', 'k').lastResult.checks));
  await send('calc', ann); await (between === 'a step' ? send('q', ann) : send('t1', ann, 'topic')); await send('y', ann);
  await approveAll(paul);
});

test('a step of a product that is not live yet waits for a rule it calls that is no step of it', async () => {
  const { ann, paul } = await product({ s: 'return {}' }); db('topic').push({ ...structuredClone(get('topic', 't1')), id: 't2', name: 'New', product: 'New', approved: null, approvedVersion: 0, stages: [{ id: 's', name: 'Decide', items: ['n', 'm'] }] }); rule('far', 'return { z: 1 }', { topicId: null }); draft('far', 'return { z: 7 }');
  rule('m', 'return { w: 1 }', { topicId: 't2' }, false); rule('n', 'return { y: (await DR.solve("far", input)).z + (await DR.solve("m", input)).w }', { topicId: 't2' }, false); kase('k', 'topic', 't2', [eq('y', 8)]); kase('z', 'rule', 'far', [eq('z', 7)]); await run('topic', 't2'); await run('rule', 'far');
  const c = await send('far', ann); await send('m', ann); const r = await send('n', ann); assert.deepEqual(await blocks(r, paul), ['it calls "far", which waits for approval too: approve that one first']); await gov.decide(c, 'APPROVED', undefined, paul); assert.deepEqual(await blocks(r, paul), []);
});

// ---------------------------------------------------------------- a step that reads what another step works out
const line = (name: string, expr: string) => ({ lines: [{ name, expr }] }), change = (id: string, expr: string) => Object.assign(get('rule', id), { definition: line(id, expr), status: 'DRAFT' });
const uses = (name: string) => `it uses what "${name}" works out, which waits for approval too: approve that one first`;
/** A live product with these calculations as its steps, each named after the word it works out; a script beside them, where one is given. */
async function calculations(steps: Record<string, string>, scripts: Record<string, string> = {}) {
  const who = await product(scripts); for (const [id, expr] of Object.entries(steps)) rule(id, '', { type: 'FORMULA', definition: line(id, expr) });
  Object.assign(get('topic', 't1'), { stages: [{ id: 's', name: 'Decide', items: [...Object.keys(steps), ...Object.keys(scripts)] }], approved: { before: '2020-01-01T00:00:00.000Z' } }); await keepLive('p1', 't1'); return who;
}
/** Approves what can be approved until nothing waits: at every moment something has to be open. */
async function approveAll(paul: any) {
  for (let left = db('reviewRequest').filter(x => x.status === 'PENDING'); left.length; left = left.filter(x => x.status === 'PENDING')) {
    const open: any[] = []; for (const r of left) if (!(await blocks(r.id, paul)).length) open.push(r); assert.ok(open.length, JSON.stringify(await Promise.all(left.map(async r => [r.targetId, await blocks(r.id, paul)])))); await gov.decide(open[0].id, 'APPROVED', undefined, paul);
  }
}
test('a step waits for the step whose word it reads, where the same person sent both', async () => {
  const { ann, paul } = await calculations({ p: 'score + 1', q: 'p * 2' }); change('p', 'score + 2'); change('q', 'p * 3'); kase('k', 'topic', 't1', [eq('p', 702), eq('q', 2106)]); assert.equal((await run('topic', 't1')).passed, 1, JSON.stringify(get('testCase', 'k').lastResult.checks));
  const p = await send('p', ann), q = await send('q', ann); assert.deepEqual([await blocks(p, paul), await blocks(q, paul)], [[], [uses('p')]]); await assert.rejects(gov.decide(q, 'APPROVED', undefined, paul), /it uses what "p" works out/);
  await gov.decide(p, 'APPROVED', undefined, paul); assert.deepEqual(await blocks(q, paul), []); await gov.decide(q, 'APPROVED', undefined, paul);
});
test('steps that read each other wait for neither', async () => {
  const { ann, paul } = await calculations({ p: 'q + 1', q: 'p + 1' }); change('p', 'q + 2'); change('q', 'p + 2'); kase('kp', 'rule', 'p', [eq('p', 5)], { q: 3 }); kase('kq', 'rule', 'q', [eq('q', 5)], { p: 3 }); await run('rule', 'p'); await run('rule', 'q');
  const p = await send('p', ann), q = await send('q', ann); assert.deepEqual([await blocks(p, paul), await blocks(q, paul)], [[], []]);
});
test('no order for the step of somebody else, for a rule that no step runs, and for a product nobody gets yet', async () => {
  const ready = async () => { const who = await calculations({ p: 'score + 1', q: 'p * 2' }); change('p', 'score + 2'); change('q', 'p * 3'); kase('kp', 'rule', 'p', [eq('p', 702)]); kase('kq', 'rule', 'q', [eq('q', 9)], { p: 3 }); await run('rule', 'p'); await run('rule', 'q'); return who; };
  const one = await ready(); await send('p', one.cat); assert.deepEqual(await blocks(await send('q', one.ann), one.paul), []);
  reset(); const { ann, paul } = await ready(); await send('p', ann); const q = await send('q', ann); assert.deepEqual(await blocks(q, paul), [uses('p')]);
  get('topic', 't1').stages[0].items = ['q']; assert.deepEqual(await blocks(q, paul), []); get('topic', 't1').stages[0].items = ['p', 'q']; assert.deepEqual(await blocks(q, paul), [uses('p')]);
  Object.assign(get('topic', 't1'), { approved: null }); for (const v of db('ruleVersion')) v.status = 'DRAFT'; assert.deepEqual((await blocks(q, paul)).filter(b => /it uses/.test(b)), []);
});
for (const order of [['p', 'q', 'y'], ['y', 'q', 'p'], ['q', 'y', 'p'], ['q', 'p', 'y']]) test(`steps that read and call each other, sent ${order.join(', ')}: one of them can always be approved`, async () => {
  const more = 'return { y: (await DR.solve("q", input)).q + '; const { ann, paul } = await calculations({ p: 'score + 1', q: 'p * 2' }, { y: `${more}0 }` }); change('p', 'score + 2'); change('q', 'p * 3'); draft('y', `${more}1 }`);
  kase('k', 'topic', 't1', [eq('p', 702), eq('q', 2106), eq('y', 2107)]); assert.equal((await run('topic', 't1')).passed, 1, JSON.stringify(get('testCase', 'k').lastResult.checks)); for (const id of order) await send(id, ann); await approveAll(paul);
  assert.deepEqual(['p', 'q', 'y'].map(id => get('rule', id).status), ['PUBLISHED', 'PUBLISHED', 'PUBLISHED']);
});
test('what a request waits for is said once for what it calls and once for what it reads', async () => {
  const { ann } = await product({ a: 'return {}' }); const { firstWords } = await import('../platform/goes-live.js'); const left = (id: string, why: 'calls' | 'reads') => ({ id, kind: 'rule' as const, name: id, projectId: 'p1', why }); rule('b', 'return {}');
  assert.equal(await firstWords([], ann), ''); assert.equal(await firstWords([left('calc', 'calls'), left('a', 'reads'), left('b', 'reads')], ann), 'it calls "calc", which waits for approval too: approve that one first; it uses what "a" and "b" work out, which wait for approval too: approve those first');
});

test('a flow of a product: the draft of a rule that a script calls by a worked-out name does not count', async () => {
  const { ann, paul } = await product({ s: 'const n = input.none || "calc"; return DR.solve(n, input)' }); flow('f', graph(sets(1))); Object.assign(get('flow', 'f'), { status: 'DRAFT', graph: graph({ type: 'ruleCall', data: { rule: 's', outputAs: 'c' } }) });
  draft('calc', 'return { x: 5 }'); kase('k', 'decision_flow', 'f', [eq('c.x', 5)]); assert.equal((await run('decision_flow', 'f')).passed, 1, JSON.stringify(get('testCase', 'k').lastResult)); assert.deepEqual(await blocks(await send('f', ann, 'decision_flow'), paul), [`${no('calc')}1 of 1 test cases fail`]);
});

const reason = (code: string, outcome: string) => db('reasonCode').push({ id: code, projectId: 'p1', code, text: code, outcome, result: null, priority: 1, deletedAt: null, ...at() });
test('a reason that comes to mean something else for callers makes the result old', async () => {
  const { ann, paul } = await product({ s: 'return { reasons: ["R9"] }', a: 'return { p: 1 }' }); reason('R9', 'Refer'); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2)]); await run('topic', 't1'); const r = await send('a', ann); assert.deepEqual(await blocks(r, paul), []);
  const was = Object.keys(get('testCase', 'k').lastResult.onRequest ?? {}).length; const kept = get('topic', 't1').approved; kept.reasons = [{ code: 'R9', text: 'R9', outcome: 'Refer', result: null, priority: 1 }]; get('topic', 't1').settings = { noReason: { outcome: 'Refer' } };
  assert.ok(was >= 0); await testing.runAsked('topic', 't1', ann, { request: r }); assert.deepEqual(await blocks(r, paul), []); kept.reasons[0].outcome = 'Approve'; assert.match((await blocks(r, paul)).join(), /not run on this change yet/);
});

const score = (cut: string) => ({ lines: [{ name: "ok", expr: `score >= ${cut}` }] });
test('a setting value that waits for approval makes no result of a request old, and nothing is sent again', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }' }, undefined, { fl: graph(sends()) }); rule('t', '', { type: 'FORMULA', definition: score('Min score of this product') }); get('topic', 't1').stages[0].items.push('t'); db('productSetting').push({ id: 'ms', projectId: 'p1', name: 'Min score', values: { Loan: 600 }, tunable: false, deletedAt: null, position: 0, ...at() });
  get('topic', 't1').approved = { before: '2020-01-01T00:00:00.000Z' }; await keepLive('p1', 't1'); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2)]); await run('topic', 't1'); took(); const r = await send('a', ann); assert.equal(took(), 0); assert.deepEqual(await blocks(r, paul), []);
  // a colleague starts a change of the product: what goes live with the request is still what its cases ran on
  for (const v of [610, 620]) { get('productSetting', 'ms').values = { Loan: v }; assert.deepEqual(await blocks(r, paul), [], String(v)); } get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; assert.deepEqual(await blocks(r, paul), []); assert.equal(took(), 0);
  // approved, it is what callers get
  get('topic', 't1').approved.values = [{ name: 'Min score', values: { Loan: 620 }, tunable: false }]; get('topic', 't1').settings = { noReason: { outcome: 'Decline' } }; assert.match((await blocks(r, paul)).join(), /not run on this change yet/);
});

test('the offers of a step in a flow are part of what its result stands on', async () => {
  await product({ a: 'return {}' }); db('model').push({ id: 'set', slug: 'set', projectId: 'p1', name: 'Offers', config: { offers: [{ name: 'A' }] }, ...at() }); flow('o', graph({ type: 'nextBestOffer', data: { setId: 'set' } }), { topicId: null });
  const { ranOn } = await import('../platform/ran-on.js'); const marks = async () => JSON.stringify(await (await ranOn('decision_flow', 'o'))!.marks({})); const was = await marks(); assert.equal(await marks(), was); get('model', 'set').config = { offers: [{ name: 'B' }] }; assert.notEqual(await marks(), was);
});

test('a new step that only the waiting change of a colleague brings in runs its cases when it is sent with others', async () => {
  const { ann, cat, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }' }, undefined, { fl: graph(sends()) }); draft('a', 'return { p: 2 }'); rule('b', 'return { r: 1 }', {}, false); get('topic', 't1').stages[0].items.push('b'); draft('c', 'return { q: 2 }'); kase('k', 'topic', 't1', [eq('p', 2)]); await run('topic', 't1');
  await topics.submitProduct('t1', {}, cat); await idle(); const of = (id: string) => db('reviewRequest').find(x => x.targetId === id && x.status === 'PENDING').id as string; for (const id of ['a', 'b']) await gov.decide(of(id), 'REJECTED', 'again', paul); draft("a", "return { p: 2, again: 1 }"); await run("topic", "t1"); await topics.submitProduct('t1', {}, ann); await idle();
  for (const id of ['a', 'b']) assert.doesNotMatch((await blocks(of(id), paul)).join(), /not run on this change/, id);
});

test('one closed draft is counted once in the notice; approving keeps what was attached meanwhile, and the audit pack says the count in words', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); const { withoutWords } = await import('../platform/goes-live.js'); rule('far', 'return {}', { projectId: 'p2', topicId: null }); get('project', 'p2').visibility = 'PRIVATE'; const x = { id: 'far', kind: 'rule' as const, name: 'far', projectId: 'p2' }; assert.match(await withoutWords([x, { ...x }], ann), /without 1 draft you cannot open, which is/);
  draft('a', 'return { y: 1 }'); kase('k', 'rule', 'a', [eq('y', 1)]); await run('rule', 'a'); const r = await send('a', ann); const rows = (prisma as any).ruleVersion, was = rows.findMany; let once = false; rows.findMany = async (a: any) => { if (!once) { once = true; get('reviewRequest', r).evidence = { ...(get('reviewRequest', r).evidence || {}), simulationRuns: ['s1'] }; } return was(a); };
  try { await gov.decide(r, 'APPROVED', undefined, paul); } finally { rows.findMany = was; } assert.deepEqual(get('reviewRequest', r).evidence.simulationRuns, ['s1']); assert.deepEqual(get('reviewRequest', r).evidence.counted, { total: 1, passed: 1 });
});

// ---------------------------------------------------------------- what callers get, not what the rows of the project say
const formula = (name: string, expr: string) => ({ lines: [{ name, expr }] }), setting = (id: string, name: string, values: any, o: any = {}) => db('productSetting').push({ id, projectId: 'p1', name, values, tunable: false, position: 0, deletedAt: null, ...at(), ...o });
const again = async () => { get('topic', 't1').approved = { before: '2020-01-01T00:00:00.000Z' }; await keepLive('p1', 't1'); }, waiting = () => { get('topic', 't1').settings = { noReason: { outcome: 'Decline' } }; };

test('a product that a step decides with: what is approved there counts, also once nothing waits in it any more', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }' }); reason('R1', 'Refer'); db('topic').push({ ...structuredClone(get('topic', 't1')), id: 't2', name: 'Other', product: 'Other', approved: { before: '2020-01-01T00:00:00.000Z' }, stages: [{ id: 's', name: 'Decide', items: ['r'] }] }); rule('r', 'return { reasons: ["R1"] }', { topicId: 't2' }); await keepLive('p1', 't2');
  flow('fl', graph({ type: 'topicCall', data: { topicId: 't2', outputAs: 'n' } })); get('topic', 't1').stages[0].items.push('fl'); await again(); assert.equal(get('topic', 't2').approved.reasons[0].outcome, 'Refer');
  waiting(); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2), eq('n.outcome', 'Refer')]); const r = await send('a', ann); await testing.runAsked('topic', 't1', ann, { request: r }); assert.deepEqual(await blocks(r, paul), [], JSON.stringify(get('testCase', 'k').lastResult));
  get('reasonCode', 'R1').outcome = 'Decline'; assert.deepEqual(await blocks(r, paul), [], 'nobody approved that yet'); get('topic', 't2').approved.reasons[0].outcome = 'Decline'; assert.match((await blocks(r, paul)).join(), /not run on this change yet/);
  await testing.runAsked('topic', 't1', ann, { request: r }); assert.match((await blocks(r, paul)).join(), /1 of 1 test cases fail/);
});

test('a live setting that only a called rule brings is part of the result', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }', d: 'return await DR.solve("calc", input)' }); setting('cut', 'Cut', { Loan: 600 }, { tunable: true }); get('rule', 'calc').type = 'FORMULA'; get('rule', 'calc').definition = formula('y', 'score >= Cut of this product'); publish('calc', 2);
  waiting(); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2), eq('y', true)], { score: 650 }); const r = await send('a', ann); await testing.runAsked('topic', 't1', ann, { request: r }); assert.deepEqual(await blocks(r, paul), [], JSON.stringify(Object.values(get('testCase', 'k').lastResult.onRequest)));
  get('productSetting', 'cut').values = { Loan: 700 }; assert.match((await blocks(r, paul)).join(), /not run on this change yet/); await testing.runAsked('topic', 't1', ann, { request: r }); assert.match((await blocks(r, paul)).join(), /1 of 1 test cases fail/);
});

test('a called rule of another project counts with what was approved there', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }', d: 'return await DR.solve("p2/far", input)' }); db('productSetting').push({ id: 'ms', projectId: 'p2', name: 'Min score', values: { Loan: 600 }, tunable: false, position: 0, deletedAt: null, ...at() }); rule('far', '', { projectId: 'p2', topicId: null, type: 'FORMULA', definition: formula('y', 'score >= Min score of this product') });
  const { ruleVersion } = prisma as any; assert.ok(ruleVersion); const v = db('ruleVersion').find(x => x.ruleId === 'far')!; const { readsWith } = await import('../platform/product-live.js'); await readsWith({ id: 'far', projectId: 'p2', type: 'FORMULA' }, v); assert.ok(db('ruleVersion').find(x => x.ruleId === 'far')!.reads);
  get('productSetting', 'ms').values = { Loan: 700 }; draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2), eq('y', false)], { score: 650, product: 'Loan' }); assert.equal((await run('topic', 't1')).passed, 1, JSON.stringify(get('testCase', 'k').lastResult.checks));
  draft('c', 'return { q: 2 }'); assert.match((await blocks(await send('a', ann), paul)).join(), /1 of 1 test cases fail/);
});

test('three products read the same reason: when a second one of them gets the new meaning, the result is old again', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }' }); reason('R1', 'Refer'); const inner = (id: string) => { db('topic').push({ ...structuredClone(get('topic', 't1')), id, name: id, product: id, approved: { before: '2020-01-01T00:00:00.000Z' }, stages: [{ id: 's', name: 'Decide', items: [`r-${id}`] }] }); rule(`r-${id}`, 'return { reasons: ["R1"] }', { topicId: id }); };
  inner('t2'); inner('t3'); await keepLive('p1'); flow('fl', graph(...['t2', 't3'].map(topicId => ({ type: 'topicCall', data: { topicId, outputAs: topicId } })))); get('topic', 't1').stages[0].items.push('fl'); await again(); waiting(); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2), eq('t3.outcome', 'Refer')]); const r = await send('a', ann);
  get('reasonCode', 'R1').outcome = 'Decline'; get('topic', 't2').approved.reasons[0].outcome = 'Decline'; await testing.runAsked('topic', 't1', ann, { request: r }); assert.deepEqual(await blocks(r, paul), [], JSON.stringify(Object.values(get('testCase', 'k').lastResult.onRequest)));
  get('topic', 't3').approved.reasons[0].outcome = 'Decline'; assert.match((await blocks(r, paul)).join(), /not run on this change yet/); await testing.runAsked('topic', 't1', ann, { request: r }); assert.match((await blocks(r, paul)).join(), /1 of 1 test cases fail/);
});

test('what was approved with a called rule and it does not read makes no result old: nothing is sent once more', async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }', c: 'return { q: 1 }', d: 'return await DR.solve("calc", input)' }, undefined, { fl: graph(sends()) }); reason('R5', 'Refer'); const { readsWith } = await import('../platform/product-live.js'); const v = db('ruleVersion').find(x => x.ruleId === 'calc')!; await readsWith({ id: 'calc', projectId: 'p1', type: 'SCRIPT' }, v);
  assert.equal(db('ruleVersion').find(x => x.ruleId === 'calc')!.reads.reasons.length, 1); db('reasonCode').length = 0; await again(); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2)]); assert.equal((await run('topic', 't1')).passed, 1); assert.equal(took(), 1);
  draft('c', 'return { q: 2 }'); const r = await send('a', ann); assert.equal(took(), 0); assert.deepEqual(await blocks(r, paul), []);
});

test('the content for called rules is one object where they bring the same, and the content itself where they bring nothing', async () => {
  const { calledContent } = await import('../platform/product-live.js'); const r = (code: string) => ({ code, text: code, outcome: 'Refer', result: null, priority: 1 }), of = (...codes: string[]) => ({ reasons: codes.map(r), lists: { words: [], sets: {} }, values: [{ name: 'Cut', values: { Loan: 1 }, tunable: false }] }) as any;
  const p = of('A', 'B'), get = calledContent(p); assert.equal(get(of('A')), p); assert.equal(get(of('A', 'C')), get(of('C'))); assert.deepEqual(get(of('C')).reasons.map((x: any) => x.code), ['A', 'B', 'C']);
  assert.deepEqual(get({ ...of(), values: [{ name: 'Cut', values: { Loan: 2, Card: 3 }, tunable: false }] }).values, [{ name: 'Cut', values: { Loan: 1, Card: 3 }, tunable: false }]); assert.equal(get({ ...of(), values: [{ name: 'cut', values: { Loan: 9 }, tunable: false }] }), p);
});

for (const what of ['reason', 'setting'] as const) test(`a called rule sent by itself with a ${what} that is new with it: it brings that, as it will once it is approved`, async () => {
  const { ann, paul } = await product({ d: 'return await DR.solve("calc", input)' }); if (what === 'reason') { reason('R7', 'Refer'); draft('calc', 'return { reasons: ["R7"] }'); } else { setting('cut', 'Cut', { Loan: 600 }); Object.assign(get('rule', 'calc'), { type: 'FORMULA', status: 'DRAFT', definition: formula('y', 'score >= Cut of this product') }); }
  kase('k', 'topic', 't1', [what === 'reason' ? eq('outcome', 'Refer') : eq('y', true)]); assert.equal((await run('topic', 't1')).passed, 1, JSON.stringify(get('testCase', 'k').lastResult.checks)); const r = await send('calc', ann); assert.deepEqual(await blocks(r, paul), []);
  get('testCase', 'k').lastResult = null; get('testCase', 'k').lastStatus = 'PENDING'; await testing.runAsked('topic', 't1', ann, { request: r }); assert.deepEqual(await blocks(r, paul), [], JSON.stringify(Object.values(get('testCase', 'k').lastResult?.onRequest ?? {})));
  // what is changed in it meanwhile is another content
  if (what === 'reason') get('reasonCode', 'R7').outcome = 'Decline'; else get('productSetting', 'cut').values = { Loan: 900 }; assert.match((await blocks(r, paul)).join(), /not run on this change yet/); await testing.runAsked('topic', 't1', ann, { request: r }); assert.match((await blocks(r, paul)).join(), /1 of 1 test cases fail/);
});

test('a rule that calls an archived one: a pass from before is out of date, a new run fails, and it is not approved', async () => {
  const { ann, paul } = await product({ a: 'return {}' }); draft('a', calls_); kase('k', 'rule', 'a', [eq('y', 1)]); assert.equal((await run('rule', 'a')).passed, 1);
  const r = await send('a', ann); assert.deepEqual(await blocks(r, paul), []);
  get('rule', 'calc').status = 'ARCHIVED'; assert.match((await blocks(r, paul)).join(), /have to be run once more/);
  assert.equal((await run('rule', 'a')).passed, 0); assert.match(get('testCase', 'k').lastResult.checks[0].message, /"calc" is archived/);
  assert.match((await blocks(r, paul)).join(), /1 of 1 test cases fail/); await assert.rejects(gov.decide(r, 'APPROVED', undefined, paul), /1 of 1 test cases fail/);
  get('rule', 'calc').status = 'PUBLISHED'; assert.equal((await run('rule', 'a')).passed, 1); assert.deepEqual(await blocks(r, paul), []);
});

for (const kind of ['rule', 'flow'] as const) test(`an archived ${kind} is not sent, approved or published, though its cases pass`, async () => {
  const { ann, paul } = await product({ a: 'return { p: 1 }' }); const type = kind === 'rule' ? 'rule' : 'decision_flow', id = kind === 'rule' ? 'a' : 'f', why = new RegExp(`"${id}" is archived: restore it first`);
  if (kind === 'rule') draft('a', 'return { p: 2 }'); else { flow('f', graph(sets(1)), { topicId: null }); Object.assign(get('flow', 'f'), { status: 'DRAFT', graph: graph(sets(2)) }); }
  kase('k', type, id, [{ kind: 'max_ms', value: 100000 }]); assert.equal((await run(type, id)).passed, 1); const r = await send(id, ann, type); assert.deepEqual(await blocks(r, paul), []);
  get(kind, id).status = 'ARCHIVED'; assert.match((await blocks(r, paul)).join(), why); await assert.rejects(gov.decide(r, 'APPROVED', undefined, paul), why); assert.equal(get(kind, id).status, 'ARCHIVED');
  await gov.withdraw(r, undefined, ann); const plain = (e: any) => e.statusCode === 400 && why.test(e.message); await assert.rejects(gov.submit({ targetType: type, targetId: id }, ann), plain);
  await assert.rejects(kind === 'rule' ? rules.publishRule(id, ann) : flows.publishFlow(id, undefined, ann), plain); assert.equal(get(kind, id).status, 'ARCHIVED');
});

test('an emergency fix of an archived rule stops before anything is written', async () => {
  const { ann } = await product({ a: 'return { p: 1 }' }); get('rule', 'a').status = 'ARCHIVED'; const w = get('workspace', 'ws1'), now = new Date().toISOString();
  w.settings = { ...w.settings, breakglass: { members: ['ann'], sessions: [{ id: 's', userId: 'ann', email: 'ann@x', reason: 'x', minutes: 60, status: 'ACTIVE', requestedAt: now, startedAt: now, expiresAt: new Date(Date.now() + 3600000).toISOString() }] } };
  await assert.rejects(emergencyFix({ projectId: 'p1', ruleId: 'a', definition: { source: 'return { p: 9 }' } }, ann), /"a" is archived: restore it first/);
  assert.equal(db('release').length, 0); assert.deepEqual(get('rule', 'a').definition, { source: 'return { p: 1 }' });
});

test('an archived rule with passing cases of its own is not sent with its product', async () => {
  const { ann } = await product({ a: 'return { p: 1 }', b: 'return { q: 1 }' }); draft('a', 'return { p: 2 }'); kase('k', 'topic', 't1', [eq('p', 2)]); kase('own', 'rule', 'b', [eq('q', 1)]);
  get('rule', 'b').status = 'ARCHIVED'; await run('topic', 't1'); assert.equal((await run('rule', 'b')).passed, 1);
  const ready = await topics.readiness('t1', ann); assert.deepEqual([ready.changed, ready.left], [['a'], []], JSON.stringify(ready.blocks));
  await topics.submitProduct('t1', {}, ann); await idle(); assert.ok(!db('reviewRequest').some(r => r.targetId === 'b')); assert.equal(get('rule', 'b').status, 'ARCHIVED');
});

test('the test run of a project leaves out the cases of archived rules and flows', async () => {
  const { ann } = await product({ a: calls_ }); kase('k', 'topic', 't1', [eq('y', 1)]); const away = { topicId: null, status: 'ARCHIVED' };
  rule('gone', 'return { x: 1 }', away, false); rule('old', 'return { y: (await DR.solve("gone", input)).x }', away, false); flow('oldf', graph(sets(1)), away);
  kase('k1', 'rule', 'gone', [eq('x', 1)]); kase('k2', 'rule', 'old', [eq('y', 1)]); kase('k3', 'decision_flow', 'oldf', [{ kind: 'max_ms', value: 100000 }]);
  const r = await ops.runSuites('p1', ann); assert.deepEqual([r.total, r.passed, r.ok], [1, 1, true], JSON.stringify(r.results));
});
