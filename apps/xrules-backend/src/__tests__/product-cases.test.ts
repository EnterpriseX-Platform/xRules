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
import { raisesNamedOnly } from '../platform/raised.js';
import { importCases } from '../platform/topic-run.js';
import { runAllTests } from '../services/testcases.service.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
// the newest version of each rule, which serving asks for
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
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
/** Callers get this rule already, as it is here: a request that calls it counts on that. */
const approvedAs = (id: string, definition = get('rule', id).definition) => { get('rule', id).status = 'PUBLISHED'; db('ruleVersion').push({ id: `v1-${id}`, ruleId: id, version: 1, status: 'PUBLISHED', definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() }); };
const ask = async (id: string, by: any) => { const r = asked(await gov.submit({ targetType: 'rule', targetId: id }, by)).id; await testing.requestRuns(r); return r; };   // and what that started came to its end

test('an old result does not pass a change; the same cases run on it do', async () => {
  product(); approvedAs('called'); const ann = person('ann'), bob = person('bob', 'ADMIN'); const id = await ask('step', ann); const gate = () => gov.gate(id, bob);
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
  const called = await ask('called', ann), step = await ask('step', ann); const blocks = async (id: string) => (await gov.gate(id, bob)).blocks.filter(b => !b.startsWith('it changed') && !b.startsWith('it calls "called", which waits')).join();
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
  product(); const ann = person('ann'), bob = person('bob', 'ADMIN'); db('topic').push({ id: 't2', projectId: 'p1', name: 'Item', shape: 'steps', stages: [{ id: 's', name: 'Decide', items: ['inner'] }], settings: {}, deletedAt: null, product: null, tags: [], ...at() }); script('inner', 'return { x: await DR.solve("called", input) }', { topicId: 't2' }); approvedAs('inner');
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
  for (const id of asked(await topics.submitProduct('t1', {}, ann)).reviews.filter(x => get('reviewRequest', x).targetType === 'rule')) assert.deepEqual((await gov.gate(id, bob)).blocks, get('reviewRequest', id).targetId === 'step' ? ['it calls "called", which waits for approval too: approve that one first'] : []);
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

// ---- what a run reads beside its rules and flows
const table = (cell: string, o: any = {}) => ({ hitPolicy: 'FIRST', inputs: [{ name: 'score', type: 'number' }], outputs: [{ name: 'decision', type: 'string' }], rules: [{ inputs: [cell], outputs: ['Approve'] }, { inputs: ['-'], outputs: ['Decline'] }], ...o });
const eq = (value: any, path = 'decision') => [{ kind: 'equals', path, value }];
const setting = (id: string, name: string, values: any, o: any = {}) => db('productSetting').push({ id, projectId: 'p1', name, values, tunable: false, deletedAt: null, ...at(), ...o });
/** One draft step in the product, and one case of the product. */
function one(type: string, definition: any, expectations: any[], input: any = { score: 700 }) { product(); db('rule').splice(0); script('step', '', { type, definition }); Object.assign(get('testCase', 'c1'), { input, expectations }); return [person('ann'), person('bob', 'ADMIN')]; }
const run = () => testing.runForTarget('topic', 't1', 'ann').then(r => r.passed === r.total); const old = async () => (await testing.productCases('t1', ['step'])).old;
const BLOCKED = ['1 of 1 test cases were not run since the last change'];

test('a setting that changed after the run makes its result old, up to approval; what the run did not read does not', async () => {
  const [ann, bob] = one('DECISION_TABLE', table('>= Min score of this product'), eq('Approve')); setting('a', 'Min score', { Loan: 600, Card: 1 }); setting('b', 'Score', { Loan: 5 }); assert.equal(await run(), true); assert.deepEqual((await topics.readiness('t1', ann)).blocks, []);
  get('productSetting', 'a').values = { Loan: 600, Card: 2 }; get('productSetting', 'b').values = { Loan: 6 }; assert.equal(await old(), 0, 'the column of another product, and a shorter name in the longer one');
  const id = await ask('step', ann); get('rule', 'step').reviewState = 'NONE'; get('productSetting', 'a').values = { Loan: 800 }; assert.deepEqual((await topics.readiness('t1', ann)).blocks, BLOCKED);
  assert.ok((await gov.gate(id, bob)).blocks.includes('1 of 1 test cases of the product were not run on this change yet')); await assert.rejects(gov.decide(id, 'APPROVED', undefined, bob), /not run on this change/);
  assert.equal(await run(), false); assert.equal(await old(), 0);
  // a case that names its product reads the column of that one
  get('testCase', 'c1').input = { score: 700, product: 'Card' }; get('productSetting', 'a').values = { Loan: 1, Card: 600 }; assert.equal(await run(), true); get('productSetting', 'a').values = { Loan: 2, Card: 600 }; assert.equal(await old(), 0); get('productSetting', 'a').values = { Loan: 2, Card: 800 }; assert.equal(await old(), 1);
});

test('a setting behind a call counts for the product the call may run for', async () => {
  one('SCRIPT', { source: 'return await DR.solve("inner", input)' }, eq('Approve')); script('inner', '', { type: 'DECISION_TABLE', definition: table('>= Min score of this product') }); setting('a', 'Min score', { Loan: 600, Card: 1 });
  assert.equal(await run(), true, JSON.stringify(get('testCase', 'c1').lastResult)); get('productSetting', 'a').values = { Loan: 600, Card: 2 }; assert.equal(await old(), 0); get('productSetting', 'a').values = { Loan: 601, Card: 2 }; assert.equal(await old(), 1);
  // the script names a product itself: it may be any of them
  get('rule', 'step').definition = { source: 'return await DR.solve("inner", {\nproduct: "Card", score: input.score })' }; assert.equal(await run(), true); get('productSetting', 'a').values = { Loan: 601, Card: 900 }; assert.equal(await old(), 1);
  // the same for a rule tested by its own cases
  db('testCase').push({ id: 'own', projectId: 'p1', targetType: 'rule', targetId: 'inner', ruleId: 'inner', name: 'own', input: { score: 700 }, expectations: eq('Approve'), lastStatus: 'PENDING', deletedAt: null, ...at() });
  await testing.runCase('own'); const own = async () => (await testing.ownCases('rule', 'inner')).old; assert.equal(await own(), 0); get('productSetting', 'a').values = { Loan: 601, Card: 5 }; assert.equal(await own(), 0); get('productSetting', 'a').values = { Loan: 800 }; assert.equal(await own(), 1);
});

test('a list, a word or a reason that changed after the run makes its result old; others do not', async () => {
  const lines = [{ inputs: ['GROUP:Good'], outputs: ['Approve'], reasons: ['R1'], note: 'R3' }, { inputs: ['-'], outputs: ['Decline'], reasons: ['R10'] }]; one('DECISION_TABLE', table('', { inputs: [{ name: 'area', type: 'string' }], rules: lines }), eq('Approve'), { area: 'A' });
  const list = (id: string, word: string) => { db('valueSet').push({ id, projectId: 'p1', name: id, columns: [], rows: [{ code: 'A' }, { code: 'B' }], groups: { Good: ['A'], Far: ['B'] }, deletedAt: null, ...at() }); db('vocabularyTerm').push({ id: `w-${id}`, projectId: 'p1', term: word, path: word, type: 'string', valueSetId: id, aggregate: null, deletedAt: null, ...at() }); };
  list('areas', 'area'); list('towns', 'town'); get('valueSet', 'towns').groups = { Far: ['B'] }; const reason = (code: string, priority: number) => db('reasonCode').push({ id: code, projectId: 'p1', code, text: code, outcome: 'Refer', result: null, priority, deletedAt: null, ...at() }); reason('R1', 1); reason('R3', 3); reason('R100', 100);
  assert.equal(await run(), true, JSON.stringify(get('testCase', 'c1').lastResult));
  get('valueSet', 'areas').groups = { Good: ['A'], Far: [] }; get('valueSet', 'towns').rows = []; get('reasonCode', 'R3').priority = 4; get('reasonCode', 'R100').outcome = 'Decline'; get('vocabularyTerm', 'w-towns').path = 'city'; reason('R7', 7); assert.equal(await old(), 0, 'none of these is read');
  const undo: [string, string, any][] = [['valueSet', 'areas', { groups: { Good: ['B'] } }], ['valueSet', 'areas', { rows: [{ code: 'B' }] }], ['reasonCode', 'R1', { outcome: 'Decline' }], ['reasonCode', 'R1', { deletedAt: new Date() }], ['vocabularyTerm', 'w-areas', { valueSetId: null }]];
  for (const [t, id, now] of undo) { const was = { ...get(t, id) }; Object.assign(get(t, id), now); assert.equal(await old(), 1, `${t} ${JSON.stringify(now)}`); Object.assign(get(t, id), was); assert.equal(await old(), 0); }
  // a script that puts its reasons together may raise any; one that names them raises these
  Object.assign(get('rule', 'step'), { type: 'SCRIPT', definition: { source: 'return { decision: "Approve", reasons: ["R" + input.n] }' } }); await run(); get('reasonCode', 'R7').priority = 8; assert.equal(await old(), 1);
  get('rule', 'step').definition = { source: 'return { decision: "Approve", reasons: ["R1"] } // R7' }; await run(); get('reasonCode', 'R7').priority = 9; assert.equal(await old(), 0); get('reasonCode', 'R1').priority = 9; assert.equal(await old(), 1);
});

test('a counted word is followed to what it counts', async () => {
  one('DECISION_TABLE', table('', { inputs: [{ name: '@late', type: 'number' }], rules: [{ inputs: ['>= 1'], outputs: ['Decline'] }, { inputs: ['-'], outputs: ['Approve'] }] }), eq('Decline'), { loans: [{ kind: 'A' }] });
  const word = (path: string, o: any = {}) => db('vocabularyTerm').push({ id: path, projectId: 'p1', term: path, path, type: 'string', valueSetId: null, aggregate: null, deletedAt: null, ...at(), ...o }); db('valueSet').push({ id: 'k', projectId: 'p1', name: 'Kinds', columns: [], rows: [{ code: 'A' }], groups: { Bad: ['A'], Fine: [] }, deletedAt: null, ...at() });
  word('loans[].kind', { valueSetId: 'k' }); word('@late', { aggregate: { fn: 'count', list: 'loans[]', where: { field: 'loans[].kind', cell: 'GROUP:Bad' } } }); assert.equal(await run(), true, JSON.stringify(get('testCase', 'c1').lastResult));
  get('valueSet', 'k').groups = { Bad: ['A'], Fine: ['B'] }; assert.equal(await old(), 0); get('valueSet', 'k').groups = { Bad: ['B'] }; assert.equal(await old(), 1); get('valueSet', 'k').groups = { Bad: ['A'] }; get('vocabularyTerm', '@late').aggregate.fn = 'sum'; assert.equal(await old(), 1);
});

test('the order of the steps and the settings of the product count; the name of a step does not', async () => {
  const [ann, bob] = one('SCRIPT', { source: 'return { n: 1 }' }, eq(2, 'n')); script('b', 'return { n: 2 }'); const stages = (...l: string[][]) => { get('topic', 't1').stages = l.map((items, i) => ({ id: `s${i}`, name: `S${i}`, items })); }; stages(['step', 'b']); assert.equal(await run(), true);
  get('topic', 't1').stages[0].name = 'Other'; get('topic', 't1').stages.push({ id: 'z', name: 'Empty', items: [] }); Object.assign(get('topic', 't1'), { name: 'Loans', description: 'x' }); assert.equal(await old(), 0); const id = await ask('step', ann); get('rule', 'step').reviewState = 'NONE';
  for (const l of [[['b', 'step']], [['step']]]) { stages(...l); assert.equal(await old(), 1); assert.ok((await topics.readiness('t1', ann)).blocks.includes(BLOCKED[0])); await assert.rejects(gov.decide(id, 'APPROVED', undefined, bob), /not run on this change/); }
  stages(['step', 'b']); assert.equal(await old(), 0); script('new', 'return {}'); assert.equal(await old(), 0, 'no step holds it'); for (const settings of [{ noReason: { outcome: 'Refer' } }, { decisionDate: '2025-01-01' }, { decisionDateField: 'application.date' }, { outcomes: [{ name: 'Approve', sentAs: 'A', priority: 1 }] }]) { get('topic', 't1').settings = settings; assert.equal(await old(), 1, JSON.stringify(settings)); }
  // results from before a field could be named keep their marks
  get('topic', 't1').settings = { decisionDateField: null }; assert.equal(await old(), 0);
  // a case with a day of its own does not read the one of the product
  get('testCase', 'c1').input = { _decisionDate: '2024-01-01' }; get('topic', 't1').settings = { decisionDate: '2025-01-01' }; await run(); get('topic', 't1').settings = { decisionDate: '2025-02-01' }; assert.equal(await old(), 0);
});

test('a live product of which only a setting, a list or the order changed is approved on results of that change', async () => {
  const pl = await import('../platform/product-live.js'); const [ann, bob] = one('DECISION_TABLE', table('>= Min score of this product'), eq('Approve')); script('b', 'return { n: 2 }'); script('c', 'return { n: 3 }'); Object.assign(get('topic', 't1'), { stages: [{ id: 's', name: 'Decide', items: ['step', 'b', 'c'] }], approved: { before: '2020-01-01T00:00:00.000Z' }, approvedVersion: 0 }); setting('a', 'Min score', { Loan: 600 });
  for (const r of db('rule')) { r.status = 'PUBLISHED'; db('ruleVersion').push({ id: `v-${r.id}`, ruleId: r.id, version: 1, status: 'PUBLISHED', definition: r.definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() }); } assert.equal(await run(), true); await pl.keepLive('p1', 't1');
  const send = async () => asked(await gov.submit({ targetType: 'topic', targetId: 't1' }, ann)).id; const withdraw = () => { for (const r of db('reviewRequest')) r.status = 'WITHDRAWN'; };
  get('productSetting', 'a').values = { Loan: 800 }; let ready = await topics.readiness('t1', ann); assert.deepEqual([ready.canSubmit, ready.product.changed, ready.blocks], [false, true, BLOCKED]);
  let id = await send(); assert.deepEqual([(await gov.gate(id, bob)).tests, (await gov.gate(id, bob)).blocks], [{ total: 1, passed: 0, of: { type: 'topic', id: 't1' }, old: 1 }, ['1 of 1 test cases of the product were not run on this change yet']]); await assert.rejects(gov.decide(id, 'APPROVED', undefined, bob), /not run on this change/);
  assert.equal(await run(), false); assert.deepEqual((await gov.gate(id, bob)).blocks, ['1 of 1 test cases fail']); withdraw(); get('productSetting', 'a').values = { Loan: 600 };
  assert.equal(await run(), true); get('topic', 't1').stages = [{ id: 's', name: 'Decide', items: ['step', 'c', 'b'] }]; ready = await topics.readiness('t1', ann); assert.deepEqual([ready.product.changed, ready.blocks], [true, BLOCKED]); assert.equal(await run(), true); assert.equal((await topics.readiness('t1', ann)).canSubmit, true);
  id = await send(); assert.deepEqual((await gov.gate(id, bob)).blocks, []); await gov.decide(id, 'APPROVED', undefined, bob); assert.equal(get('reviewRequest', id).status, 'APPROVED');
});

test('the questions to the database do not grow with the number of cases', async () => {
  const asks = async (n: number) => { reset(); one('DECISION_TABLE', table('>= Min score of this product', { rules: [{ inputs: ['>= Min score of this product'], outputs: ['Approve'], reasons: ['R1'] }] }), eq('Approve')); setting('a', 'Min score', { Loan: 600, Card: 600 }); const c = get('testCase', 'c1');
    for (let i = 0; i < n; i++) db('testCase').push({ ...structuredClone(c), id: `n${i}`, name: `n${i}`, input: { score: 700, product: i % 2 ? 'Card' : 'Loan' } }); await run(); let q = 0; const back: (() => void)[] = [];
    for (const t of ['rule', 'flow', 'topic', 'testCase', 'productSetting', 'valueSet', 'vocabularyTerm', 'reasonCode', 'ruleVersion', 'flowVersion']) for (const m of ['findMany', 'findFirst', 'findUnique']) { const was = (prisma as any)[t][m]; back.push(() => { (prisma as any)[t][m] = was; }); (prisma as any)[t][m] = (a: any) => { q++; return was(a); }; }
    try { assert.deepEqual(await testing.productCases('t1', ['step']), { runs: new Set(['step']), total: n + 1, old: 0, passed: n + 1 }); } finally { back.forEach(f => f()); } return q; };
  const few = await asks(2); assert.equal(await asks(40), few); assert.ok(few < 20, String(few));
});

test('a test run reads a flow itself, not the copy this server remembers', async () => {
  const graph = (type: string, data: any) => ({ nodes: [{ id: 'i', type: 'input' }, { id: 'x', type, data }, { id: 'o', type: 'output' }], edges: [{ id: 'a', source: 'i', target: 'x' }, { id: 'b', source: 'x', target: 'o' }] }); const set = (value: number) => graph('setValues', { fields: [{ name: 'n', value }] });
  person('ann', 'ADMIN'); const flow = (id: string, g: any) => { db('flow').push({ id, slug: id, alias: null, projectId: 'p1', topicId: null, name: id, kind: 'DECISION', status: 'PUBLISHED', reviewState: 'NONE', version: 1, graph: g, tags: [], ...at() }); db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph: g, ...at() }); }; flow('main', set(1)); flow('sub', set(1));
  flow('calls', graph('callDecisionFlow', { flow: 'sub' }));
  const kase = (id: string, targetType: string, targetId: string) => db('testCase').push({ id, projectId: 'p1', targetType, targetId, ruleId: targetType === 'rule' ? targetId : null, name: id, input: {}, expectations: [{ kind: 'max_ms', value: 100000 }], lastStatus: 'PENDING', deletedAt: null, ...at() }); kase('f', 'decision_flow', 'main'); kase('r', 'decision_flow', 'calls');
  const n = async (id: string) => { await testing.runCase(id); const out = JSON.stringify(get('testCase', id).lastResult.output); return Number(/"n":(\d+)/.exec(out)?.[1] ?? assert.fail(out + get('testCase', id).lastResult.checks?.[0]?.message)); };
  assert.deepEqual([await n('f'), await n('r')], [1, 1]); get('flow', 'main').graph = set(2); get('flowVersion', 'v-sub').graph = set(2);   // as another copy of the server saves them
  assert.deepEqual([await n('f'), await n('r')], [2, 2]); assert.deepEqual([(await testing.ownCases('decision_flow', 'main')).old, (await testing.ownCases('decision_flow', 'calls')).old], [0, 0]);
});

test('a product behind a rule runs its working copy in a test of the rule, as its mark says', async () => {
  product(); const v = (id: string, source: string) => { get('rule', id).status = 'PUBLISHED'; db('ruleVersion').push({ id: `v-${id}`, ruleId: id, version: 1, status: 'PUBLISHED', definition: { source }, inputSchema: null, outputSchema: null, ruleVariables: null, ...at() }); }; get('rule', 'step').definition = { source: 'return { n: 2 }' }; v('step', 'return { n: 1 }'); v('called', 'return {}'); v('aside', 'return {}');
  script('calls', '', { topicId: null, type: 'RULE_FLOW', definition: { nodes: [{ id: 'i', type: 'input' }, { id: 'x', type: 'topicCall', data: { topicId: 't1' } }, { id: 'o', type: 'output' }], edges: [{ id: 'a', source: 'i', target: 'x' }, { id: 'b', source: 'x', target: 'o' }] } });
  db('testCase').push({ id: 'r', projectId: 'p1', targetType: 'rule', targetId: 'calls', ruleId: 'calls', name: 'r', input: {}, expectations: [], lastStatus: 'PENDING', deletedAt: null, ...at() });
  await testing.runCase('r'); assert.match(JSON.stringify(get('testCase', 'r').lastResult), /"n":2/);
});

/** A product that answers callers: each of these scripts is a step with an approved version. */
async function live(steps: Record<string, string>, expectations: any[]) {
  const [ann, bob] = one('SCRIPT', { source: steps.step }, expectations); for (const [id, source] of Object.entries(steps)) if (id !== 'step') script(id, source);
  Object.assign(get('topic', 't1'), { stages: [{ id: 's', name: 'Decide', items: Object.keys(steps) }], approved: { before: '2020-01-01T00:00:00.000Z' }, approvedVersion: 0 });
  for (const r of db('rule')) { r.status = 'PUBLISHED'; db('ruleVersion').push({ id: `v-${r.id}`, ruleId: r.id, version: 1, status: 'PUBLISHED', definition: r.definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() }); }
  await run(); await (await import('../platform/product-live.js')).keepLive('p1', 't1'); const draft = (id: string, source: string) => Object.assign(get('rule', id), { definition: { source }, status: 'DRAFT' });
  const send = async () => { asked(await topics.submitProduct('t1', {}, ann)); return db('reviewRequest').find(r => r.targetType === 'topic').id as string; }; return { ann, bob, draft, send, gate: async (id: string) => { const g = await gov.gate(id, bob); return [g.blocks, g.tests?.passed, g.tests?.old]; } };
}
test('a request of a product is judged on what goes live with it, not on a draft somebody else begins meanwhile', async () => {
  const { bob, draft, send, gate } = await live({ step: 'return { a: 1 }', b: 'return { n: 2 }', c: 'return {}' }, [...eq('Refer', 'outcome'), ...eq(2, 'n'), ...eq(5, 'a')]);
  draft('step', 'return { a: 5 }'); get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; assert.equal(await run(), true); const id = await send(); assert.deepEqual(await gate(id), [[], 1, 0]);
  // the step sent along counts as sent; the other one stands in no request, and its draft fails the case
  draft('b', 'return { n: 3 }'); assert.deepEqual(await gate(id), [[], 1, 0]); assert.equal(await run(), false); assert.deepEqual(await gate(id), [[], 1, 0], 'run again on the working copy');
  // no result on it is left: the gate says which draft it leaves out, and one more run gives one
  const without = 'without the draft of "b", which is no part of this request, '; get('testCase', 'c1').lastResult = {}; assert.deepEqual(await gate(id), [[`${without}1 of 1 test cases of the product were not run on this change yet`], 0, 1]);
  await testing.startRun('topic', 't1', 'bob'); while ((testing.runState('topic', 't1') as any).running) await new Promise(r => setTimeout(r, 5)); assert.deepEqual([get('testCase', 'c1').lastStatus, Object.values<any>(get('testCase', 'c1').lastResult.onRequest).map(x => x.pass)[0]], ['FAIL', true]); assert.deepEqual(await gate(id), [[], 1, 0]);
  await gov.decide(id, 'APPROVED', undefined, bob); assert.equal(get('reviewRequest', id).status, 'APPROVED');
});

test('a draft of somebody else does not make a request pass that fails without it', async () => {
  const { bob, draft, send, gate } = await live({ step: 'return { n: 1 }', b: 'return { m: 1 }' }, [...eq('Refer', 'outcome'), ...eq(1, 'm')]);
  get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; await run(); const id = await send(); get('testCase', 'c1').expectations = eq(2, 'm'); get('testCase', 'c1').lastStatus = 'PENDING'; draft('b', 'return { m: 2 }');
  assert.equal(await run(), true); assert.deepEqual(await gate(id), [['without the draft of "b", which is no part of this request, 1 of 1 test cases fail'], 0, 0]); await assert.rejects(gov.decide(id, 'APPROVED', undefined, bob), /1 of 1 test cases fail/);
  // approved meanwhile, that step answers callers: the result on it is one of what goes live
  Object.assign(get('rule', 'b'), { status: 'PUBLISHED', version: 2 }); db('ruleVersion').push({ ...db('ruleVersion').find(v => v.ruleId === 'b'), id: 'v2-b', version: 2, definition: get('rule', 'b').definition }); assert.deepEqual(await gate(id), [[], 1, 0]);
});

test('a product that a step decides with answers a request with its approved settings, not with a change that waits there', async () => {
  const { draft, send, gate } = await live({ step: 'return { n: 1 }', b: 'return { m: 1 }' }, [...eq('Refer', 'outcome'), ...eq('Approve', 'b.outcome')]); const pl = await import('../platform/product-live.js');
  db('topic').push({ ...structuredClone(get('topic', 't1')), id: 't2', name: 'Inner', product: 'Inner', stages: [{ id: 's', name: 'Decide', items: ['inner'] }], approved: { before: '2020-01-01T00:00:00.000Z' }, approvedVersion: 0, ...at() }); script('inner', 'return { x: 1 }', { topicId: 't2', status: 'PUBLISHED' });
  Object.assign(get('rule', 'b'), { type: 'RULE_FLOW', definition: { nodes: [{ id: 'i', type: 'input' }, { id: 'x', type: 'topicCall', data: { topicId: 't2', outputAs: 'b' } }, { id: 'o', type: 'output' }], edges: [{ id: 'a', source: 'i', target: 'x' }, { id: 'b', source: 'x', target: 'o' }] } }); db('ruleVersion').find(v => v.ruleId === 'b').definition = get('rule', 'b').definition;
  db('ruleVersion').push({ id: 'v-inner', ruleId: 'inner', version: 1, status: 'PUBLISHED', definition: { source: 'return { x: 1 }' }, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() }); await pl.keepLive('p1');
  get('topic', 't1').settings = { noReason: { outcome: 'Refer' } }; assert.equal(await run(), true, JSON.stringify(get('testCase', 'c1').lastResult.checks) + JSON.stringify(get('testCase', 'c1').lastResult.output)); const id = await send(); assert.deepEqual(await gate(id), [[], 1, 0]);
  // its cases ran on just what is approved there, so nothing has to run again
  get('topic', 't2').settings = { noReason: { outcome: 'Decline' } }; assert.deepEqual(await gate(id), [[], 1, 0]);
  assert.equal(await run(), false); assert.deepEqual(await gate(id), [[], 1, 0]); draft('inner', 'throw new Error("not ready")'); assert.deepEqual(await gate(id), [[], 1, 0]);
});

test('every reason of the project counts, unless a step can only raise the ones that stand in it', async () => {
  const both = async (type: string, def: any, input: any, code: string, count: number) => { reset(); one(type, def, eq('Refer', 'outcome')); for (const c of ['R01', 'B2', 'Z9']) db('reasonCode').push({ id: c, projectId: 'p1', code: c, text: c, outcome: 'Refer', result: null, priority: 1, deletedAt: null, ...at() });
    get('testCase', 'c1').input = input; assert.equal(await run(), true, JSON.stringify(def)); get('reasonCode', code).outcome = 'Decline'; assert.equal(await old(), count, `${JSON.stringify(def)} ${code}`); if (count) assert.equal(await run(), false); };
  await both('SCRIPT', { source: 'const reasons = []; if (input.score < 300) reasons.push("R01"); for (const h of input.hits) reasons.push("B" + h); return { reasons };' }, { score: 700, hits: [2] }, 'B2', 1);
  await both('SCRIPT', { source: 'return { reasons: input.codes.filter(c => c !== "R01") };' }, { codes: ['B2'] }, 'B2', 1); await both('FORMULA', { lines: [{ name: 'reasons', expr: 'codes' }] }, { codes: ['B2'] }, 'B2', 1);
  await both('SCRIPT', { source: 'const out = {}; out["reas" + "ons"] = [input.c, "R01"]; return out;' }, { c: 'B2' }, 'B2', 1);
  await both('SCRIPT', { source: 'const reasons = []; if (input.score < 300) reasons.push("R01"); return { reasons };' }, { score: 100 }, 'Z9', 0);
});

test('a script raises only the reasons that stand in it where each of them is a plain text', () => {
  for (const code of ['return { reasons: ["R1"] }', 'const reasons = []\nif (input.a) reasons.push("R1")\nreturn { a: 1, reasons }', 'return { reasons: input.a ? ["R1"] : [] }', 'return { reasons: [input.a && "R1", input.b && "R2"].filter(Boolean) }', 'const out = {}; out.reasons = ["R1"]; return out', 'const r = await DR.solve("q", input); return { x: r.ok }', 'return { ok: input.score >= 600 }', 'const f = x => { return x.map(y => y + 1) }; return { n: f(input.a) }'])
    assert.equal(raisesNamedOnly(code), true, code);
  for (const code of ['return input', 'return { ...input }', 'return Object.assign({}, input)', 'const { reasons } = input; return { reasons }', 'const reasons = ["R1"]; add(reasons); return { reasons }', 'const reasons = ["R1"]; const b = reasons; b.push(input.c); return { reasons }', 'const reasons = ["R1"]; reasons[0] = input.c; return { reasons }', 'return { reasons: [`R${input.n}`] }', 'return { reasons: ["R1", input.c] }', 'return { lines: input.lines }',
    'const out = { reasons: [] }; const o = out; o.reasons.push(input.c); return out', 'const reasons = ["R1"]; const k = { reasons }; k.reasons.push(input.c); return { reasons }', 'return input.a ? { reasons: ["R1"] } : input', 'const o = {}; ({ a: o.reasons } = input); return o', 'let out = { reasons: ["R1"] }\nout = input\nreturn out', 'return {\n  reasons: ["R1"]\n    .concat(input.c) }']) assert.equal(raisesNamedOnly(code), false, code);
});

test('a test run of a flow reads the product it decides with again, not the copy of the run before', async () => {
  one('DECISION_TABLE', table('>= 600'), eq('Approve')); const g = { nodes: [{ id: 'i', type: 'input' }, { id: 'x', type: 'topicCall', data: { topicId: 't1' } }, { id: 'o', type: 'output' }], edges: [{ id: 'a', source: 'i', target: 'x' }, { id: 'b', source: 'x', target: 'o' }] };
  db('flow').push({ id: 'f', slug: 'f', alias: null, projectId: 'p1', topicId: null, name: 'f', kind: 'DECISION', status: 'DRAFT', reviewState: 'NONE', version: 1, graph: g, tags: [], ...at() }); db('testCase').push({ ...get('testCase', 'c1'), id: 'f1', targetType: 'decision_flow', targetId: 'f', expectations: eq('Approve', 'decision.decision') });
  const flow = async () => { await testing.runCase('f1'); return get('testCase', 'f1').lastStatus; }; assert.equal(await flow(), 'PASS'); get('rule', 'step').definition = table('>= 800'); assert.equal(await flow(), 'FAIL', 'the table as it is now');
});

test('a test run reads the type of a data field again, not the one of the run before', async () => {
  one('FORMULA', { lines: [{ name: 'y', expr: 'Zip + "-" + Zip' }] }, eq('012-012', 'y')); get('testCase', 'c1').input = { Zip: '012' }; db('vocabularyTerm').push({ id: 'z', projectId: 'p1', term: 'Zip', path: 'Zip', type: 'text', valueSetId: null, aggregate: null, deletedAt: null, ...at() });
  assert.equal(await run(), true); get('vocabularyTerm', 'z').type = 'number'; assert.equal(await run(), false, 'the field as it is now');
});

test('a group that a setting names counts where a script names the product itself', async () => {
  one('SCRIPT', { source: 'return await DR.solve("s", { product: "Loan", area: input.area })' }, eq('Approve')); setting('g', 'Area group', { Loan: 'Good' }); get('testCase', 'c1').input = { area: 'A' };
  db('valueSet').push({ id: 'v', projectId: 'p1', name: 'Areas', columns: [], rows: [{ code: 'A' }], groups: { Good: ['A'], Other: ['A'] }, deletedAt: null, ...at() }); db('vocabularyTerm').push({ id: 'w', projectId: 'p1', term: 'area', path: 'area', type: 'string', valueSetId: 'v', aggregate: null, deletedAt: null, ...at() });
  script('s', '', { type: 'DECISION_TABLE', topicId: null, definition: { hitPolicy: 'FIRST', inputs: [{ name: 'area' }], outputs: [{ name: 'decision' }], rules: [{ inputs: ['GROUP:Area group of this product'], outputs: ['Approve'] }, { inputs: ['-'], outputs: ['Decline'] }] } });
  assert.equal(await run(), true); get('valueSet', 'v').groups = { Good: ['A'], Other: ['B'] }; assert.equal(await old(), 0, 'a group no setting names'); get('valueSet', 'v').groups = { Good: ['B'], Other: ['B'] }; assert.equal(await old(), 1); assert.equal(await run(), false);
});

test('the marks of a large project are worked out in a fraction of a second of processor time', async () => {
  const ids = Array.from({ length: 40 }, (_, i) => `r${i}`), of = <T>(length: number, f: (i: number) => T) => Array.from({ length }, (_, i) => f(i)); one('SCRIPT', { source: 'return {}' }, eq(1, 'x')); get('topic', 't1').stages[0].items = ids;
  for (let i = 0; i < 1500; i++) db('vocabularyTerm').push({ id: `w${i}`, projectId: 'p1', term: `Field ${i}`, path: `Application.Part${i % 30}.Field ${i}`, type: 'number', valueSetId: null, aggregate: null, deletedAt: null }); for (let i = 0; i < 20; i++) setting(`s${i}`, `Limit ${i}`, Object.fromEntries(of(10, k => [`P${k}`, i])));
  ids.forEach((id, i) => script(id, '', { type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST', inputs: of(10, k => ({ name: `Application.Part${k}.Field ${k + i}`, type: 'number' })), outputs: [{ name: `o${i}` }], rules: of(200, l => ({ inputs: of(10, k => (k ? `>= ${l * k}` : `>= Limit ${l % 20} of this product`)), outputs: [String(l)], reasons: [`R${l % 100}`] })) } }));
  for (let i = 0; i < 100; i++) db('testCase').push({ ...get('testCase', 'c1'), id: `n${i}`, name: `n${i}`, input: { product: `P${i % 4}` }, lastStatus: 'PASS', lastResult: { ranOn: {} } });
  const from = process.cpuUsage(); assert.equal((await testing.productCases('t1', ['r0'], true)).old, 101); const ms = process.cpuUsage(from).user / 1000; assert.ok(ms < 2000, `${Math.round(ms)} ms`);   // far above what it takes, far below a search per field, table and product
});
