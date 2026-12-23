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
  db('testCase').push({ id: 'own', projectId: 'p1', targetType: 'rule', targetId: 'aside', ruleId: 'aside', name: 'own', input: {}, expectations: [], lastStatus: 'PASS', deletedAt: null, ...at() }); assert.deepEqual((await gov.gate(aside, bob)).blocks, []);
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
