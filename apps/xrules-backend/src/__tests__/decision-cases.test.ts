// npx tsx --test src/__tests__/decision-cases.test.ts
// Test cases made from recorded decisions: what they expect, who reads them, and that they never leave the installation.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { makeCases } from '../platform/decision-sets.js';
import { bareCheck, withoutDecisions } from '../platform/decision-cases.js';
import { importCases } from '../platform/topic-run.js';
import { exportBundle } from '../platform/ops.js';
import { schemasFor } from '../platform/topic-api.js';
import { suggest } from '../platform/vocabulary.js';
import * as testing from '../platform/testing.js';
import * as topics from '../platform/topics.js';
import * as cards from '../platform/scorecards.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const X = '••••'; const at = new Date('2025-03-05T09:10:11.000Z');
const refused = (p: Promise<any>, code: number, why?: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); if (why) assert.match(e.message, why); return true; });
const decided = (id: string, o: any = {}) => db('execution').push({ id, projectId: 'p1', ruleId: null, flowId: null, targetType: 'topic', status: 'SUCCESS', lineage: { topicId: 't1' }, createdAt: at,
  input: { Score: 717, applicant: { full_name: 'Ann Lee', age: 31 } }, output: { outcome: 'Approve', reason: null, reasons: [], decisionResult: 'Approve', reasonText: 'Thank you', Approved: true, _note: 1 }, ...o });
beforeEach(() => {
  reset(); const dates = { createdAt: new Date(), updatedAt: new Date() };
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [{ id: 's', name: 'Decide', items: ['r1'] }], settings: {}, deletedAt: null, product: null, tags: [], ...dates });
  db('rule').push({ id: 'r1', slug: 'r1', alias: null, projectId: 'p1', topicId: 't1', name: 'Decide', type: 'FORMULA', status: 'DRAFT', reviewState: 'NONE', version: 1, definition: { lines: [{ name: 'Approved', expr: 'Score >= 600' }] }, ruleVariables: null, inputSchema: null, outputSchema: null, enabled: true, deletedAt: null, tags: [], ...dates });
});
/** cp may see what decisions were made on; mk changes the product and may not. */
function people() {
  const cp = person('cp'), mk = person('mk');
  setTeams([{ name: 'Credit', members: ['cp'], rights: { products: ['view', 'edit', 'pii'] } as any }, { name: 'Makers', members: ['mk'], rights: { products: ['view', 'edit'] } as any }], { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] });
  return { cp, mk };
}
/** As text, without the times: their digits say nothing. */
const said = (x: any) => JSON.stringify(x, (k, v) => (['at', 'createdAt', 'updatedAt', 'startedAt', 'finishedAt', 'ms', 'ranOn'].includes(k) ? undefined : v));
const rule = () => db('rule')[0]; const only = () => db('testCase')[0];

test('a chosen decision becomes a case that expects what was answered, and it passes as long as the product answers the same', async () => {
  const ann = person('ann'); decided('dec-abcdef'); const r = await makeCases({ topicId: 't1', ids: ['dec-abcdef'] }, ann); assert.deepEqual(r, { created: 1, updated: 0, skipped: [], hidden: ['applicant.full_name'], kept: [] });
  const c = only(); assert.deepEqual([c.name, c.targetType, c.targetId, c.projectId], ['Decision 2025-03-05 09:10 abcdef', 'topic', 't1', 'p1']); assert.deepEqual(c.source, { kind: 'decision', executionId: 'dec-abcdef', at: at.toISOString() });
  assert.deepEqual(c.input, { Score: 717, applicant: { full_name: X, age: 31 }, _decisionDate: '2025-03-05' });
  assert.deepEqual(c.expectations.map((e: any) => [e.path, e.value]), [['outcome', 'Approve'], ['reasons', []], ['decisionResult', 'Approve'], ['Approved', true]]);
  assert.equal((await testing.runCase(c.id, ann)).pass, true); rule().definition = { lines: [{ name: 'Approved', expr: 'Score >= 800' }] };
  const bad = await testing.runCase(c.id, ann); assert.equal(bad.pass, false); assert.ok(bad.checks.some((x: any) => /^Approved = false/.test(x.message)));
  // the same decision again is the same case, and it has to run again
  assert.deepEqual([(await makeCases({ topicId: 't1', ids: ['dec-abcdef'], expect: 'decision' }, ann)).updated, db('testCase').length, only().lastStatus], [1, 1, 'PENDING']); assert.deepEqual(only().expectations.map((e: any) => e.path), ['outcome', 'reasons', 'decisionResult']);
  const log = db('auditLog').filter(x => x.action === 'case.from_decisions'); assert.equal(log.length, 2); assert.doesNotMatch(said(log), /717|Ann Lee/);
});

test('a case that got another name is still the case of its decision; a decision deleted meanwhile leaves none', async () => {
  const ann = person('ann'); decided('d1'); decided('d2'); await makeCases({ topicId: 't1', ids: ['d1'] }, ann); only().name = 'Ann, the first'; const r = await makeCases({ topicId: 't1', ids: ['d1'] }, ann);
  assert.deepEqual([r.created, r.updated, db('testCase').map(c => c.name)], [0, 1, ['Ann, the first']]);
  const cases = prisma.testCase as any, was = cases.create; cases.create = async (a: any) => { const c = await was(a); await prisma.execution.deleteMany({ where: { id: 'd2' } }); return c; };
  try { await refused(makeCases({ topicId: 't1', ids: ['d1', 'd2'] }, ann), 409, /deleted while/); } finally { cases.create = was; } assert.deepEqual(db('testCase').map(c => c.source.executionId), ['d1']);
});

test('what cannot be a case is left out with the reason', async () => {
  const ann = person('ann'); decided('good'); decided('failed', { status: 'FAILED', output: null }); decided('flow', { flowId: 'f1', targetType: 'operation' }); decided('other', { lineage: { topicId: 't2' } }); decided('empty', { output: { reasonText: 'x' } }); decided('side', { lineage: { topicId: 't1', arm: 'challenger' } });
  const r = await makeCases({ topicId: 't1', ids: ['good', 'failed', 'flow', 'other', 'none', 'side', 'empty', 'good'] }, ann); assert.equal(r.created, 1);
  assert.deepEqual(r.skipped, [{ id: 'failed', why: 'It has no answer' }, { id: 'flow', why: 'It was not a call of the product itself' }, { id: 'other', why: 'It is not a decision of this product' }, { id: 'none', why: 'It is not a decision of this product' }, { id: 'side', why: 'It was answered by the challenger of an experiment' }, { id: 'empty', why: 'Its answer holds nothing to compare' }]);
  await refused(makeCases({ topicId: 't1', ids: ['failed'] }, ann), 400, /Nothing was saved: it has no answer/); await refused(makeCases({ topicId: 't1', ids: [] }, ann), 400, /Choose the decisions/);
  await refused(makeCases({ topicId: 't1', ids: Array.from({ length: 201 }, (_, i) => `x${i}`) }, ann), 400, /at most 200/); await refused(makeCases({ topicId: 't1', ids: ['good'], expect: 'some' }, ann), 400);
});

test('personal data in the answer: a result of the product stays and is named, what it only hands back goes; the side of an experiment is no result', async () => {
  const ann = person('ann'); rule().definition = { lines: [{ name: 'phone_checked', expr: 'Score >= 600' }] }; db('experiment').push({ id: 'x', projectId: 'p1', topicId: 't1', settings: { arm: 'Side' } });
  decided('d1', { output: { outcome: 'Approve', phone_checked: true, full_name: 'Ann Lee', Side: 'Champion' } }); const r = await makeCases({ topicId: 't1', ids: ['d1'] }, ann);
  assert.deepEqual([only().expectations.map((e: any) => e.path), r.kept], [['outcome', 'phone_checked'], ['phone_checked']]);
});

test('making one needs the right to change the product and to see what its decisions were made on', async () => {
  const { cp, mk } = people(); decided('d1'); await refused(makeCases({ topicId: 't1', ids: ['d1'] }, mk), 403, /may not see the data/); await refused(makeCases({ topicId: 't1', ids: ['d1'] }, person('vic', 'VIEWER')), 403);
  assert.equal(db('testCase').length, 0); assert.equal((await makeCases({ topicId: 't1', ids: ['d1'] }, cp)).created, 1);
});

test('who may not read the decision sees that the case is there and whether it passes, and no value of it', async () => {
  const { cp, mk } = people(); decided('d1'); await makeCases({ topicId: 't1', ids: ['d1'] }, cp); rule().definition = { lines: [{ name: 'Approved', expr: 'Score >= 800' }] };
  db('testCase').push({ id: 'own', name: 'own', projectId: 'p1', targetType: 'topic', targetId: 't1', input: { Score: 5 }, expectations: [{ kind: 'equals', path: 'Approved', value: true }], suiteIds: [], deletedAt: null, createdAt: new Date(), updatedAt: new Date() });
  const id = only().id; const mine = await testing.runCase(id, cp); assert.match(said(mine), /"Approve"/);
  const theirs = await testing.runCase(id, mk); assert.deepEqual([theirs.pass, theirs.output, theirs.checks.filter((x: any) => !x.ok).map((x: any) => x.message)], [false, undefined, ['Approved']]);
  for (const list of [await testing.listForTarget('topic', 't1', mk), await testing.listCases('p1', mk, {})] as any[][]) {
    const c: any = list.find(x => x.id === id), own: any = list.find(x => x.id === 'own'); assert.deepEqual([c.inputHidden, c.input, c.expectations, c.lastStatus], [true, {}, [], 'FAIL']); assert.deepEqual(c.lastResult.checks.filter((x: any) => !x.ok).map((x: any) => x.message), ['Approved']);
    assert.deepEqual([own.inputHidden, own.input], [undefined, { Score: 5 }]); assert.doesNotMatch(said(c), /717|"Approve"/); }
  const open: any = (await testing.listForTarget('topic', 't1', cp)).find(x => x.id === id); assert.deepEqual([open.inputHidden, open.input.Score], [undefined, 717]);
  // the page sends back what it got: the name changes, the request and what is expected stay
  const was = structuredClone(only()); const r = await testing.saveSheet({ targetType: 'topic', targetId: 't1', rows: [{ id, name: 'Renamed', input: {}, expectations: [] }] }, mk); assert.deepEqual([only().name, only().input, only().expectations, only().lastStatus], ['Renamed', was.input, was.expectations, 'FAIL']);
  assert.equal((r.cases as any[]).find(c => c.id === id).inputHidden, true); assert.equal((await testing.updateCase(id, { name: 'Again', input: { Score: 1 } }, mk) as any).inputHidden, true); assert.equal(only().input.Score, 717);
});

test('a run of many keeps no value of a recorded decision, whoever starts it: in the answer, in the history, in a suite, in a dry run', async () => {
  const { cp } = people(); decided('d1'); await makeCases({ topicId: 't1', ids: ['d1'] }, cp); rule().definition = { lines: [{ name: 'Approved', expr: 'Score >= 800' }] }; only().suiteIds = ['s1']; db('testSuite').push({ id: 's1', projectId: 'p1', name: 'Nightly', deletedAt: null });
  const r = await testing.runForTarget('topic', 't1', 'cp'); const [entry] = db('auditLog').filter(x => x.action === 'topic.cases.run'); assert.equal(r.results[0].recorded, true);
  assert.deepEqual(entry.details.results[0].checks, ['Approved']); assert.deepEqual(entry.details.fields.Approved, [0, 1]);
  const suite = await testing.runSuite('s1', cp); assert.equal(suite.failed, 1); for (const x of [r, entry, suite]) assert.doesNotMatch(said(x), /717|"Approve"|expected/);
  const over = { r1: { lines: [{ name: 'Approved', expr: 'Score >= 100' }] } }; const [byId] = await testing.dryRunTopic('t1', over, 'cp'), [nobody] = await testing.dryRunTopic('t1', over), [byPerson] = await testing.dryRunTopic('t1', over, cp);
  assert.deepEqual([byId.pass, byId.result, nobody.result, byPerson.result.Approved], [true, {}, {}, true]);
});

test('what a change does: of a recorded decision somebody may not read it says that the answer changes, and no figure gives it away', async () => {
  const { cp, mk } = people(); rule().definition = { lines: [{ name: 'Limit', expr: 'Score * 10' }] }; decided('d1', { output: { outcome: 'Approve', Limit: 7170 } }); await makeCases({ topicId: 't1', ids: ['d1'] }, cp); const id = only().id;
  db('testCase').push({ id: 'own', name: 'own', projectId: 'p1', targetType: 'topic', targetId: 't1', input: { Score: 5 }, expectations: [], suiteIds: [], deletedAt: null, createdAt: new Date(), updatedAt: new Date() });
  db('topicBaseline').push({ id: 'b', topicId: 't1', takenAt: new Date(), takenBy: 'x', rules: { r1: { definition: { lines: [{ name: 'Limit', expr: 'Score * 20' }] } } } });
  const ask = (by: any) => topics.impact('t1', { lineWord: 'Limit' }, by); const all = await ask(cp), less = await ask(mk);
  assert.deepEqual([all.hidden, all.before.cases, all.after.totalApprovedLine, all.changed.length], [0, 2, 7220, 2]); assert.equal(all.changed.find((c: any) => c.id === id).after.line, 7170);
  assert.deepEqual([less.hidden, less.before.cases, less.after.totalApprovedLine, less.after.outcomes], [1, 1, 50, { Approve: 1 }]);
  assert.deepEqual(less.changed.find((c: any) => c.id === id), { id, name: only().name, inputHidden: true, before: null, after: null, changed: true, why: [] }); assert.doesNotMatch(JSON.stringify(less), /7170|14340|7220/);
  // a new version of a scorecard says it the same way
  db('rule').push({ ...structuredClone(rule()), id: 'card', slug: 'card', topicId: null, library: true, status: 'PUBLISHED', definition: { lines: [{ name: 'Limit', expr: 'Score * 20' }] }, outputSchema: { 'x-contract': { code: 'card', inputs: [], outputs: { score: 'Limit' } } } }); rule().libraryRef = { itemId: 'card', pin: 'latest', version: 1, mode: 'use' };
  const card = async (by: any) => { const r = await cards.impact('card', { topicId: 't1' }, by); return [r.total, r.hidden, r.rows.find((x: any) => x.id === id)]; };
  assert.equal((await card(cp))[2].scoreAfter, 14340); assert.deepEqual(await card(mk), [2, 1, { id, name: only().name, inputHidden: true, changed: false }]);
});

test('a check without its values', () => {
  const m = (message: string, o: any = {}) => bareCheck({ ok: false, message, ...o }).message;
  assert.deepEqual([m('Line = 100 (expected 200)'), m('a.b = "x = (y)"\n (expected "z")'), m('missing E01 at high'), m('status 500 (expected 200)'), m('Income: 1234 is no number', { step: 's' }), m('Calc · line 2 Rate: 5 is too much', { step: 's', word: 'Rate' }), m('No row for Ann Lee')],
    ['Line', 'a.b', 'missing E01 at high', 'status 500 (expected 200)', 'Income', 'Calc · line 2 Rate', 'Could not run']);
});

test('a copy of such a case is one too, and nobody says of a case that it is not', async () => {
  const ann = person('ann'); decided('d1'); await makeCases({ topicId: 't1', ids: ['d1'] }, ann); const { input, source, expectations, name } = only(); const last = () => db('testCase').at(-1);
  await testing.createCase({ name: 'copy', targetType: 'topic', targetId: 't1', input: Object.fromEntries(Object.entries(input).reverse()), expectations } as any, ann); assert.deepEqual(last().source, source);
  await importCases({ topicId: 't1', rows: [{ name: 'sheet', input, expected: { outcome: 'Approve' } }, { name: 'new', input: { Score: 1 }, expected: { outcome: 'Approve' }, source: { kind: 'decision', executionId: 'z', at: 'now' } }, { name, input: { Score: 2 }, expected: { outcome: 'Approve' }, source: {} }] as any }, ann);
  const of = (n: string) => db('testCase').find(c => c.name === n); assert.deepEqual([of('sheet').source, of('new').source ?? null, of(name).source, of(name).input], [source, null, source, { Score: 2 }]);
});

test('it is in no bundle, in no schema of an API and in no suggestion', async () => {
  const boss = person('boss', 'OWNER'); decided('d1'); await makeCases({ topicId: 't1', ids: ['d1'] }, boss); await testing.createCase({ name: 'own', targetType: 'topic', targetId: 't1', input: { Score: 5 }, expectations: [{ kind: 'equals', path: 'outcome', value: 'Approve' }] } as any, boss);
  const b: any = await exportBundle({ projectId: 'p1', parts: 'testCases' }, boss); assert.deepEqual(b.parts.testCases.map((c: any) => c.name), ['own']);
  const s = await schemasFor({ id: 't1', name: 'Loan' }); assert.deepEqual([s.cases.length, Object.keys(s.requestSchema.properties)], [1, ['Score']]); assert.doesNotMatch(said(s), /717|Ann/);
  db('execution').length = 0; assert.deepEqual((await suggest('p1', boss)).map(x => [x.path, x.example]), [['Score', 5]]);
  assert.deepEqual(withoutDecisions([{ id: 1, source: { kind: 'decision' } }, { id: 2, source: null }, { id: 3 }]).map(c => c.id), [2, 3]);
});
