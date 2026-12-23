// npx tsx --test src/__tests__/product-cases.test.ts
// The cases of a product stand in for the ones its rules and flows do not have: only where the product runs them, and only with a
// result on their present content. A product tested on its Test tab alone goes all the way to approved.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as topics from '../platform/topics.js';
import * as testing from '../platform/testing.js';
import { importCases } from '../platform/topic-run.js';
import { runAllTests } from '../services/testcases.service.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
beforeEach(reset);
const asked = <T>(x: T): T => { for (const r of db('reviewRequest')) r.status ??= 'PENDING'; return x; };   // as the database fills it in
const at = () => ({ createdAt: new Date(), updatedAt: new Date() }); const get = (t: string, id: string) => db(t).find(r => r.id === id);
const script = (id: string, source: string, o: any = {}) => db('rule').push({ id, slug: id, alias: null, projectId: 'p1', topicId: 't1', name: id, type: 'SCRIPT', status: 'DRAFT', reviewState: 'NONE', version: 1, definition: { source }, ruleVariables: null, inputSchema: null, outputSchema: null, tags: [], createdById: 'ann', ...at(), ...o });
/** A product as an import leaves it: its steps, a table to read that no step holds, a rule a script calls, and cases of the product only. */
function product() {
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [{ id: 's', name: 'Decide', items: ['step'] }], settings: {}, deletedAt: null, product: 'Loan', tags: [], ...at() });
  script('step', 'const r = DR.solve("called", input); return { ok: input.score >= 600 }'); script('called', 'return {}'); script('aside', 'return {}');
  db('testCase').push({ id: 'c1', projectId: 'p1', targetType: 'topic', targetId: 't1', ruleId: null, name: 'good', input: { score: 700 }, expectations: [{ kind: 'max_ms', value: 100000 }], lastStatus: 'PASS', lastResult: { at: '2024-01-01T00:00:00Z' }, deletedAt: null, ...at() });
}
const ask = async (id: string, by: any) => asked(await gov.submit({ targetType: 'rule', targetId: id }, by)).id;

test('an old result does not pass a change; the same cases run on it do', async () => {
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN'); const id = await ask('step', ann); const gate = () => gov.gate(id, bob);
  assert.deepEqual((await gate()).blocks, ['1 of 1 test cases of the product were not run on this change yet']); await assert.rejects(gov.decide(id, 'APPROVED', undefined, bob), /not run on this change/);
  await testing.runForTarget('topic', 't1', 'bob'); const g = await gate(); assert.deepEqual([g.blocks, g.tests], [[], { total: 1, passed: 1, of: { type: 'topic', id: 't1' }, old: 0 }]);
  // asking for approval writes the rule and changes nothing in it: only other content makes the result old
  get('rule', 'step').updatedAt = new Date(Date.now() + 60_000); assert.deepEqual((await gate()).blocks, []);
  get('rule', 'step').definition = { source: 'return { ok: true }' }; assert.match((await gate()).blocks.join(), /not run on this change yet/);
});

test('what the product never runs is not tested by its cases; what a step calls is', async () => {
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN'); await testing.runCase('c1');
  const aside = await ask('aside', ann); assert.deepEqual((await gov.gate(aside, bob)).blocks, ['no test cases: no step of its product runs it, so it needs its own']); assert.deepEqual((await gov.gate(await ask('called', ann), bob)).blocks, []);
  db('testCase').push({ id: 'own', projectId: 'p1', targetType: 'rule', targetId: 'aside', ruleId: 'aside', name: 'own', input: {}, expectations: [], lastStatus: 'PASS', deletedAt: null, ...at() });
  // a result from before it was kept what a case ran on: the case is run once more, and that is enough
  assert.deepEqual((await gov.gate(aside, bob)).blocks, ['1 of 1 test cases have to be run once more: their results may be from before the last change']); await testing.runForTarget('rule', 'aside', 'bob'); assert.deepEqual((await gov.gate(aside, bob)).blocks, []);
});

test('a change behind a call makes results old: for the rule that calls, and for the called one with cases of its own', async () => {
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN'); db('rule').splice(db('rule').findIndex(r => r.id === 'aside'), 1);
  get('rule', 'step').definition = { source: 'const r = await DR.solve("called", input); return { ok: r.ok }' }; get('rule', 'called').definition = { source: 'return { ok: 1 }' }; get('testCase', 'c1').expectations = [{ kind: 'equals', path: 'ok', value: 1 }];
  const own = (id: string) => db('testCase').push({ id: `own-${id}`, projectId: 'p1', targetType: 'rule', targetId: id, ruleId: id, name: 'own', input: {}, expectations: [{ kind: 'max_ms', value: 100000 }], lastStatus: 'PENDING', deletedAt: null, ...at() }); own('called');
  const step = await ask('step', ann), called = await ask('called', ann); const blocks = async (id: string) => (await gov.gate(id, bob)).blocks.filter(b => !b.startsWith('it changed')).join();
  await testing.runForTarget('topic', 't1', 'ann'); await testing.runForTarget('rule', 'called', 'ann'); for (const r of db('rule')) r.reviewState = 'NONE';
  assert.deepEqual([await blocks(step), await blocks(called), (await topics.readiness('t1', ann)).blocks], ['', '', []]);
  get('rule', 'called').definition = { source: 'return { ok: 2 }' };
  assert.match(await blocks(step), /^1 of 1 test cases of the product were not run on this change yet$/); assert.match(await blocks(called), /^1 of 1 test cases have to be run once more/); const ready = await topics.readiness('t1', ann); assert.deepEqual([ready.canSubmit, ready.blocks], [false, ['1 of 1 test cases were not run since the last change']]);
  await testing.runForTarget('topic', 't1', 'ann'); assert.equal(await blocks(step), '1 of 1 test cases fail');
  // the same for cases of the rule that calls, and when only what is called with cases of its own was sent
  own('step'); await testing.runCase('own-step'); assert.equal(await blocks(step), ''); get('rule', 'called').definition = { source: 'return { ok: 3 }' }; assert.match(await blocks(step), /have to be run once more/);
  get('testCase', 'c1').expectations = [{ kind: 'equals', path: 'ok', value: 3 }]; await testing.runForTarget('topic', 't1', 'ann'); get('rule', 'step').status = 'PUBLISHED'; assert.equal((await topics.readiness('t1', ann)).canSubmit, true);
  get('rule', 'called').definition = { source: 'return { ok: 4 }' }; assert.equal((await topics.readiness('t1', ann)).canSubmit, false);
});

test('own cases of a flow count for the flow as it is and for the published flow it calls', async () => {
  const ann = person('ann', 'ADMIN'), bob = person('bob', 'ADMIN'); const graph = (type: string, data: any = {}) => ({ nodes: [{ id: 'i', type: 'input' }, { id: 'x', type, data }, { id: 'o', type: 'output' }], edges: [{ id: 'a', source: 'i', target: 'x' }, { id: 'b', source: 'x', target: 'o' }] }); const set = (value: number) => graph('setValues', { fields: [{ name: 'n', value }] });
  const flow = (id: string, g: any) => db('flow').push({ id, slug: id, alias: null, projectId: 'p1', topicId: null, name: id, kind: 'DECISION', status: 'DRAFT', reviewState: 'NONE', version: 1, graph: g, tags: [], ...at() }); flow('main', graph('callDecisionFlow', { flow: 'sub' })); flow('sub', set(1)); db('flowVersion').push({ id: 'v', flowId: 'sub', version: 1, status: 'PUBLISHED', graph: set(1), ...at() });
  db('testCase').push({ id: 'f1', projectId: 'p1', targetType: 'decision_flow', targetId: 'main', ruleId: null, name: 'f', input: {}, expectations: [{ kind: 'max_ms', value: 100000 }], lastStatus: 'PASS', deletedAt: null, ...at() });
  const own = async () => { const { old, passed } = await testing.ownCases('decision_flow', 'main'); return [old, passed]; }; assert.deepEqual(await own(), [1, 0]); await testing.runForTarget('decision_flow', 'main', 'ann'); assert.deepEqual(await own(), [0, 1], JSON.stringify(get('testCase', 'f1').lastResult));
  get('flow', 'sub').graph = set(2); assert.deepEqual(await own(), [0, 1], 'a draft of the called flow does not run'); get('flowVersion', 'v').graph = set(2); assert.deepEqual(await own(), [1, 0]);
  await testing.runCase('f1'); assert.deepEqual(await own(), [0, 1]); const id = asked(await gov.submit({ targetType: 'decision_flow', targetId: 'main' }, ann)).id; assert.deepEqual((await gov.gate(id, bob)).blocks, []); get('flow', 'main').graph = set(3); assert.match((await gov.gate(id, bob)).blocks.join(), /have to be run once more/);
});

test('a rule behind a product that a For each runs is run by the cases', async () => {
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN'); db('topic').push({ id: 't2', projectId: 'p1', name: 'Item', shape: 'steps', stages: [{ id: 's', name: 'Decide', items: ['inner'] }], settings: {}, deletedAt: null, product: null, tags: [], ...at() }); script('inner', 'return { x: await DR.solve("called", input) }', { topicId: 't2' });
  Object.assign(get('rule', 'step'), { type: 'RULE_FLOW', definition: { nodes: [{ id: 'i', type: 'input' }, { id: 'f', type: 'forEach', data: { topicId: 't2', list: 'input.items' } }, { id: 'o', type: 'output' }], edges: [{ id: 'a', source: 'i', target: 'f' }, { id: 'b', source: 'f', target: 'o' }] } }); get('testCase', 'c1').input = { items: [{}] };
  await testing.runForTarget('topic', 't1', 'ann'); const ready = await topics.readiness('t1', ann); assert.deepEqual([ready.changed.sort(), ready.left.map(x => x.id)], [['called', 'step'], ['aside']]); assert.deepEqual((await gov.gate(await ask('called', ann), bob)).blocks, []);
});

test('cases that name only their rule, as the older address makes them, are cases of the rule', async () => {
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN'); db('testCase').push({ id: 'old', projectId: null, targetType: null, targetId: null, ruleId: 'aside', name: 'old', input: {}, expected: null, lastStatus: 'PASS', deletedAt: null, ...at() });
  await testing.runForTarget('topic', 't1', 'ann'); await testing.runForTarget('rule', 'aside', 'ann'); const ready = await topics.readiness('t1', ann); assert.deepEqual([ready.changed.sort(), ready.left], [['aside', 'called', 'step'], []]);
  assert.deepEqual((await topics.testsFor('rule', ['aside', 'called'])).get('aside'), { total: 1, pass: 1, fail: 0, run: 1 }); assert.deepEqual((await gov.gate(await ask('aside', ann), bob)).blocks, []);
});

test('a product tested on its Test tab only is sent as a whole once its cases ran on it as it is now', async () => {
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN');
  assert.deepEqual((await topics.readiness('t1', ann)).blocks, ['1 of 1 test cases were not run since the last change']);
  await testing.startRun('topic', 't1', 'ann'); while ((testing.runState('topic', 't1') as any).running) await new Promise(r => setTimeout(r, 5));
  const ready = await topics.readiness('t1', ann); assert.deepEqual([ready.canSubmit, ready.changed.sort()], [true, ['called', 'step']], JSON.stringify(ready.blocks));
  for (const id of asked(await topics.submitProduct('t1', {}, ann)).reviews.filter(x => get('reviewRequest', x).targetType === 'rule')) assert.deepEqual((await gov.gate(id, bob)).blocks, []);
  // the table that no step runs was not sent, and is named: nobody could approve it on these cases
  assert.deepEqual(ready.left, [{ id: 'aside', name: 'aside', why: 'no step runs it, so it needs test cases of its own' }]);
  assert.equal(get('rule', 'aside').reviewState, 'NONE'); assert.ok(!db('reviewRequest').some(r => r.targetId === 'aside'));
});

test('a rule is found by whatever way a step calls it, and nothing is left out in silence', async () => {
  const ann = person('ann'), bob = person('bob', 'ADMIN'); const flow = (id: string, ...nodes: any[]) => { const all = [{ id: 'i', type: 'input' }, ...nodes.map((data, n) => ({ id: `n${n}`, ...data })), { id: 'o', type: 'output' }]; return { nodes: all, edges: all.slice(1).map((n, k) => ({ id: `${id}${k}`, source: all[k].id, target: n.id })) }; };
  const known = ['called', 'step'], any = ['aside', 'called', 'step']; const ways: [string, any, string[]][] = [
    ['by the name of its project', { definition: { source: 'const r = await DR.solve("p1/called", input); return { ok: true }' } }, known],
    ['by a rule flow', { type: 'RULE_FLOW', definition: { graph: flow('a', { type: 'ruleCall', data: { ruleSlug: 'called' } }) } }, known],
    ['by a rule flow, for each item', { type: 'RULE_FLOW', definition: flow('b', { type: 'forEach', data: { rule: 'called', list: 'input.items' } }) }, known],
    ['by a library of rules', { type: 'RULE_FLOW', definition: flow('c', { type: 'decisionEngine', data: { mode: 'rules', rules: ['p1/called'] } }) }, known],
    // a name that is worked out may be any: every draft of the product is sent, the one nobody calls too
    ['by a name in a variable', { definition: { source: 'const n = "called"; const r = await DR.solve(n, input); return { ok: true }' } }, any],
    ['by a name that is put together', { definition: { source: 'const r = await DR.solve("cal" + "led", input); return { ok: true }' } }, any],
  ];
  for (const [how, step, sent] of ways) {
    reset(); person('ann'); person('bob', 'ADMIN'); product(); Object.assign(get('rule', 'step'), step); get('testCase', 'c1').input = { score: 700, items: [{}] };
    await testing.runForTarget('topic', 't1', 'ann'); const ready = await topics.readiness('t1', ann); assert.deepEqual([ready.canSubmit, ready.changed.sort(), ready.left.map(x => x.id)], [true, sent, any.filter(x => !sent.includes(x))], `${how}: ${ready.blocks.join()}`);
    assert.deepEqual((await gov.gate(await ask('called', ann), bob)).blocks, [], how);
  }
});

test('a rule is found behind a rule of another project and behind the published flow a step calls', async () => {
  product(); const ann = person('ann'); script('far', 'return await DR.solve("p1/called", input)', { projectId: 'p2', topicId: null }); get('rule', 'step').definition = { source: 'await DR.solve("p2/far", input); return {}' };
  assert.equal((await testing.productCases('t1', ['called', 'aside'])).runs.has('called'), true); const graph = (rule: string) => ({ nodes: [{ id: 'i', type: 'input' }, { id: 'r', type: 'ruleCall', data: { rule } }], edges: [{ id: 'e', source: 'i', target: 'r' }] });
  get('rule', 'step').type = 'RULE_FLOW'; get('rule', 'step').definition = { nodes: [{ id: 'i', type: 'input' }, { id: 'f', type: 'callDecisionFlow', data: { flow: 'sub' } }], edges: [{ id: 'e', source: 'i', target: 'f' }] };
  db('flow').push({ id: 'sub', slug: 'sub', projectId: 'p1', topicId: null, name: 'sub', kind: 'DECISION', status: 'PUBLISHED', version: 1, graph: graph('aside'), ...at() }); db('flowVersion').push({ id: 'v', flowId: 'sub', version: 1, status: 'PUBLISHED', graph: graph('called'), ...at() });
  assert.deepEqual([...(await testing.productCases('t1', ['called', 'aside'])).runs], ['called']); assert.deepEqual((await topics.readiness('t1', ann)).left.map(x => x.id), ['aside']);
});

test('the older way to run the cases of a rule keeps the same result, and it counts for an approval', async () => {
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN'); const own = (id: string, expected: any, o: any = {}) => db('testCase').push({ id, projectId: null, targetType: 'rule', targetId: null, ruleId: 'aside', name: id, input: { a: 1 }, expected, expectations: null, lastStatus: 'PENDING', deletedAt: null, ...at(), ...o });
  get('rule', 'aside').definition = { source: 'if (input.a === 2) throw new Error("no such a"); return { b: { d: 1, c: [{ x: 1 }] }, ok: true }' }; const right = { ok: true, b: { c: [{ x: 1 }], d: 1 } }; own('right', right); own('any', null); own('gone', { ok: false }, { deletedAt: new Date() });
  assert.deepEqual(await runAllTests('aside', ann), { total: 2, passed: 2, failed: 0, errors: 0, results: ['right', 'any'].map(id => ({ id, name: id, status: 'pass', output: { b: { d: 1, c: [{ x: 1 }] }, ok: true } })) });
  const id = await ask('aside', ann); assert.deepEqual((await gov.gate(id, bob)).blocks, []); get('rule', 'aside').definition = { source: 'return { ok: 2 }' }; assert.match((await gov.gate(id, bob)).blocks.join(), /have to be run once more/);
  // a value that is another, also deep inside, and a run that stops are told apart
  get('rule', 'aside').definition = { source: 'if (input.a === 2) throw new Error("no such a"); return { b: { d: 1, c: [{ x: 2 }] }, ok: true }' }; own('stops', null, { input: { a: 2 } });
  const r = await runAllTests('aside', ann); assert.deepEqual([r.total, r.passed, r.failed, r.errors, r.results.map(x => x.status)], [3, 1, 1, 1, ['fail', 'pass', 'error']]); assert.match((r.results[2] as any).error, /no such a/); assert.deepEqual(['right', 'any', 'stops'].map(x => get('testCase', x).lastStatus), ['FAIL', 'PASS', 'ERROR']);
  await assert.rejects(runAllTests('aside', { userId: 'nobody' } as any), /not found/i);
});

test('a case that is edited has no result until it runs again; another name or suite leaves it', async () => {
  product(); const ann = person('ann'); const c = () => get('testCase', 'c1'), stands = () => [c().lastStatus, !!c().lastResult], exps = [{ kind: 'max_ms', value: 100000 }]; const run = async () => { await testing.runCase('c1'); assert.deepEqual(stands(), ['PASS', true]); };
  const sheet = (o: any) => testing.saveSheet({ targetType: 'topic', targetId: 't1', rows: [{ id: 'c1', name: 'good', input: c().input, expectations: c().expectations, ...o }] }, ann); await run();
  await testing.updateCase('c1', { name: 'fine', input: { score: 700 }, suiteIds: [] }, ann); await sheet({}); assert.deepEqual(stands(), ['PASS', true]);
  const ways: [string, () => Promise<any>][] = [['input', () => testing.updateCase('c1', { input: { score: 1 } }, ann)], ['expected', () => testing.updateCase('c1', { expectations: [{ kind: 'equals', path: 'ok', value: true }] }, ann)],
    ['input in the sheet', () => sheet({ input: { score: 2 } })], ['expected in the sheet', () => sheet({ expectations: [...exps, { kind: 'equals', path: 'ok', value: false }] })], ['import', () => importCases({ topicId: 't1', rows: [{ name: 'good', input: { score: 3 }, expected: { ok: false } }] }, ann)]];
  for (const [how, edit] of ways) { c().expectations = exps; await run(); await edit(); assert.deepEqual(stands(), ['PENDING', false], how); }
});

test('a case edited while it runs does not keep the result of what it was', async () => {
  product(); const ann = person('ann'); const c = get('testCase', 'c1'); Object.assign(c, { lastStatus: 'PENDING', lastResult: null }); const find = (prisma as any).topic.findFirst; let edited = false;
  Object.assign((prisma as any).topic, { findFirst: async (a: any) => { if (!edited) { edited = true; await testing.updateCase('c1', { input: { score: 5 } }, ann); } return find(a); } });
  try { await testing.runForTarget('topic', 't1', 'ann'); } finally { Object.assign((prisma as any).topic, { findFirst: find }); }
  assert.deepEqual([edited, c.input, c.lastStatus, c.lastResult], [true, { score: 5 }, 'PENDING', null]); await testing.runForTarget('topic', 't1', 'ann'); assert.equal(c.lastStatus, 'PASS');
});
