// npx tsx --test src/__tests__/product-live.test.ts
// What callers get from a live product is its approved content: steps, settings, reasons, lists and settings-table values wait for
// approval like a rule does. Also: a live setting is not changed by renaming the product, a scorecard kept as a library
// calculation belongs to Models, and the settings of a running challenger stay as they were approved.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as live from '../platform/product-live.js';
import * as topics from '../platform/topics.js';
import * as reasons from '../platform/reasons.js';
import * as sets from '../platform/value-sets.js';
import * as table from '../platform/product-settings.js';
import * as library from '../platform/library.js';
import * as exp from '../platform/experiments.js';
import { compileTopic, runTopic, standIn } from '../platform/topic-run.js';
import { keepWhatRuns, planOrNull } from '../platform/served.js';
import { forgetEnvironments, servingPin } from '../platform/units.js';
import { areaOf } from '../services/access.service.js';

// the newest version of each rule, which serving asks for
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });

// the default of the schema
{ const make = prisma.reviewRequest.create as any; Object.assign(prisma.reviewRequest, { create: (a: any) => make({ ...a, data: { status: 'PENDING', ...a.data } }) }); }

const row = (t: string, id: string) => db(t).find(r => r.id === id); const now = () => ({ createdAt: new Date(), updatedAt: new Date() });
const T = () => row('topic', 't1');
const calc = (name: string, expr: string) => ({ lines: [{ name, expr }] });
const raises = (code: string, below: number) => ({ hitPolicy: 'EVALUATE_ALL', inputs: [{ id: 'i', name: 'score', type: 'number' }], outputs: [{ id: 'o', name: 'reasons' }],
  rules: [{ id: 'r', inputs: [`< ${below}`], outputs: [code], reasons: [code] }] });
function rule(id: string, topicId: string | null, definition: any, o: any = {}) { db('rule').push({ id, projectId: 'p1', slug: id, name: id, type: definition.lines ? 'FORMULA' : 'DECISION_TABLE', status: 'DRAFT', version: 1, tags: [], definition, createdById: 'cp', locked: false, library: false, topicId, libraryRef: null, reviewState: null, ...now(), ...o }); }
function publish(id: string, version = 1) { const r = row('rule', id); r.status = 'PUBLISHED'; r.version = version; db('ruleVersion').push({ id: `v-${id}-${version}`, ruleId: id, version, status: 'PUBLISHED', definition: structuredClone(r.definition), inputSchema: null, outputSchema: null, ruleVariables: null, ...now() }); }
const reason = (code: string, outcome: string, o: any = {}) => db('reasonCode').push({ id: `rc-${code}`, projectId: 'p1', code, text: `Reason ${code}`, outcome, result: null, priority: 1, deletedAt: null, ...now(), ...o });
const setting = (id: string, name: string, values: any, tunable = false) => db('productSetting').push({ id, projectId: 'p1', name, values, tunable, position: 0, deletedAt: null, ...now() });
const approval = (on: boolean) => { const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: on }; };
const ask = async (input: any = { score: 100 }, topicId = 't1') => (await runTopic(topicId, input, { serve: true, scorecards: false })).output;
const studio = async (input: any = { score: 100 }) => (await runTopic('t1', input)).output;
const submit = (user = cp) => gov.submit({ targetType: 'topic', targetId: 't1' }, user);
const yes = async (id: string, user = appr) => { await live.approveProduct('t1', id, user); row('reviewRequest', id).status = 'APPROVED'; };   // Approvals closes the request
const refused = (status: number, words: RegExp) => (e: any) => { assert.equal(e.statusCode, status, e.message); assert.match(e.message, words); return true; };
const changes = async (id = 't1') => (await live.productChanged(id)).changes;
let cp: any, appr: any, arch: any, risk: any;

beforeEach(() => {
  // an environment is remembered for three seconds: the release of one test would answer the next ones, or not be seen in its own
  reset(); forgetEnvironments(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV;
  [cp, appr, arch, risk] = ['cp', 'appr', 'arch', 'risk'].map(x => person(x));
  setTeams([['Credit Policy', 'cp'], ['Policy Approver', 'appr'], ['Architecture', 'arch'], ['Risk Modeling', 'risk']].map(([name, m]) => ({ name, members: [m] })));
  approval(true);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 'a', name: 'Policy', items: ['ko'] }, { id: 'b', name: 'Score', items: ['calc'] }], settings: null, deletedAt: null, approved: { before: '2026-01-01T00:00:00.000Z' }, approvedVersion: 0, ...now() });
  rule('ko', 't1', calc('ko', 'score < 500')); rule('calc', 't1', calc('approved', 'score >= 650'));
  publish('ko'); publish('calc');
});

// ---------------------------------------------------------------- A3
test('steps: a step taken out keeps running until the product is approved', async () => {
  assert.equal((await ask()).ko, true);
  await topics.setStages('t1', { stages: [{ id: 'a', name: 'Policy', items: [] }, { id: 'b', name: 'Score', items: ['calc'] }] }, cp);
  assert.equal((await ask()).ko, true); assert.equal('ko' in (await studio()), false);
  assert.deepEqual(await live.productChanged('t1').then(c => [c.changed, c.changes]), [true, ['Step Policy: ko removed']]);
  const r = await submit(); assert.deepEqual((r.snapshot as any).changes, ['Step Policy: ko removed']);
  await yes(r.id);
  assert.equal('ko' in (await ask()), false); assert.deepEqual(await changes(), []);
  assert.ok(db('auditLog').some(a => a.action === 'product.approve'));
});

test('the first edit after the upgrade waits too, when nobody called the product before it', async () => {
  await topics.setStages('t1', { stages: [{ name: 'Score', items: ['calc'] }] }, cp);
  assert.equal((await ask()).ko, true);
});

test('the answer when no reason fires, the output words and the outcomes wait', async () => {
  const before = await ask();
  await topics.update('t1', { settings: { outputs: { result: 'final' }, noReason: { outcome: 'VIP', result: 'VIP' } } }, cp);
  assert.deepEqual(await ask(), before); assert.equal((await studio()).outcome, 'VIP');
  assert.deepEqual(await changes(), ['Data the answer goes into: result nothing → final', 'Answer when no reason fires: outcome nothing → VIP, result nothing → VIP']);
  await yes((await submit()).id); const after = await ask(); assert.equal(after.outcome, 'VIP'); assert.equal(after.final, 'VIP');
});

test('a rule moved out goes on in the live product, at the version that was approved there', async () => {
  await topics.assign({ topicId: null, kind: 'rule', id: 'ko' }, cp).catch(() => {}); if (row('rule', 'ko').topicId) await topics.assign({ topicId: null, kind: 'rule', id: 'ko' }, person('boss', 'ADMIN'));
  assert.equal(row('rule', 'ko').topicId, null); assert.equal((await ask()).ko, true);
  // its new owner publishes another version: not approved for this product
  row('rule', 'ko').definition = calc('ko', 'score < 1'); publish('ko', 2); assert.equal((await ask()).ko, true);
  assert.deepEqual(await changes(), ['Step Policy: ko removed']);
  await yes((await submit()).id); assert.equal('ko' in (await ask()), false);
});

test('a published rule moved in does not start before the product is approved, with steps or without', async () => {
  for (const shape of ['steps', 'questions']) {
    Object.assign(T(), { shape, approved: null, approvedVersion: 0 }); rule(`in-${shape}`, null, calc(shape, '1')); publish(`in-${shape}`);
    await ask(); await topics.assign({ topicId: 't1', kind: 'rule', id: `in-${shape}` }, person(`boss-${shape}`, 'ADMIN'));
    if (shape === 'steps') await topics.setStages('t1', { stages: [...T().stages, { name: 'New', items: ['in-steps'] }] }, cp);
    assert.equal(shape in (await ask()), false); assert.equal((await studio())[shape], 1);
    assert.deepEqual(await changes(), [shape === 'steps' ? 'Step New added: in-steps' : 'in-questions added']);
    await yes((await submit()).id); assert.equal((await ask())[shape], 1);
  }
});

test('a rule made in the product starts with its own approval, and brings the reasons it uses', async () => {
  Object.assign(T(), { shape: 'questions' }); reason('N001', 'Refer'); await ask();
  rule('fresh', 't1', raises('N001', 500)); assert.equal((await ask()).outcome, 'Approve');
  publish('fresh'); assert.deepEqual([(await ask()).outcome, (await ask()).reason], ['Refer', 'N001']);
  assert.deepEqual(await changes(), []);
});

test('reasons: another outcome waits, in every product that uses the reason', async () => {
  reason('M001', 'Decline'); row('ruleVersion', 'v-ko-1').definition = row('rule', 'ko').definition = raises('M001', 500); row('rule', 'ko').type = 'DECISION_TABLE';
  db('topic').push({ id: 't2', projectId: 'p1', name: 'Silver', product: 'Silver Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approvedVersion: 0, ...now() });
  rule('ko2', 't2', raises('M001', 500)); publish('ko2');
  assert.deepEqual([(await ask()).outcome, (await ask({ score: 500 })).outcome], ['Decline', 'Approve']);
  await reasons.save({ id: 'rc-M001', projectId: 'p1', code: 'M001', text: 'Reason M001', outcome: 'Refer', priority: 1 }, arch);
  assert.equal((await ask()).outcome, 'Decline'); assert.equal((await ask(undefined, 't2')).outcome, 'Decline'); assert.equal((await studio()).outcome, 'Refer');
  assert.deepEqual(await changes(), ['Reason M001: outcome Decline → Refer (also used by Silver Card, approved there on its own)']);
  await yes((await submit()).id); assert.equal((await ask()).outcome, 'Refer'); assert.equal((await ask(undefined, 't2')).outcome, 'Decline');
  // an import and a removal wait as well
  await reasons.bulk({ projectId: 'p1', rows: [{ code: 'M001', text: 'x', outcome: 'Cancel' }] }, arch); assert.equal((await ask()).outcome, 'Refer');
  await reasons.remove('rc-M001', arch); assert.equal((await ask()).outcome, 'Refer'); assert.deepEqual(await changes('t2'), ['Reason M001 removed (also used by Gold Card, approved there on its own)']);
});

test('a reason nobody uses is no change of the product', async () => {
  await ask(); await reasons.save({ projectId: 'p1', code: 'Z999', text: 'New', outcome: 'Decline' }, arch); assert.deepEqual(await changes(), []);
});

test('lists: the values and groups a rule decides by wait', async () => {
  db('valueSet').push({ id: 'vs', projectId: 'p1', name: 'Occupations', rows: [{ code: '1', label: 'One' }], groups: { risky: ['1'] }, columns: [], version: 1, deletedAt: null, ...now() });
  db('vocabularyTerm').push({ id: 'w', projectId: 'p1', term: 'Occupation', path: 'occ', type: 'string', aggregate: null, valueSetId: 'vs', deletedAt: null, ...now() });
  row('ruleVersion', 'v-ko-1').definition = row('rule', 'ko').definition = { ...raises('M001', 500), inputs: [{ id: 'i', name: 'occ', type: 'string' }], rules: [{ id: 'r', inputs: ['GROUP: risky'], outputs: ['M001'], reasons: ['M001'] }] }; row('rule', 'ko').type = 'DECISION_TABLE';
  reason('M001', 'Decline'); const two = { score: 1, occ: '2' }; assert.deepEqual([(await ask({ ...two, occ: '1' })).outcome, (await ask(two)).outcome], ['Decline', 'Approve']);
  await sets.saveSet({ id: 'vs', projectId: 'p1', name: 'Occupations', rows: [{ code: '1', label: 'One' }, { code: '2', label: 'Two' }], groups: { risky: ['1', '2'] } }, arch);
  assert.deepEqual(await changes(), ['List Occupations: 1 value added, groups changed']);
  assert.deepEqual([(await ask(two)).outcome, (await studio(two)).outcome], ['Approve', 'Decline']);
  await yes((await submit()).id); assert.equal((await ask(two)).outcome, 'Decline');
});

test('settings table: a value waits for the product it belongs to; a live setting has its own approval', async () => {
  row('ruleVersion', 'v-calc-1').definition = row('rule', 'calc').definition = calc('approved', 'score >= min score of this product + extra of this product');
  setting('s1', 'min score', { 'Gold Card': 650, 'Silver Card': 600 }); setting('s2', 'extra', { 'Gold Card': 0 }, true);
  assert.equal((await ask()).approved, false);
  await table.save({ projectId: 'p1', rows: [{ id: 's1', name: 'min score', values: { 'Gold Card': 1, 'Silver Card': 600 } }, { id: 's2', name: 'extra', values: { 'Gold Card': 0 } }] }, cp);
  assert.equal((await ask()).approved, false); assert.equal((await studio()).approved, true);
  assert.deepEqual(await changes(), ['Setting min score for Gold Card: 650 → 1']);
  // Live settings writes an approved value: callers get it without an approval of the product
  row('productSetting', 's2').values = { 'Gold Card': -600 }; assert.equal((await ask()).approved, true); row('productSetting', 's2').values = { 'Gold Card': 0 };
  // marked as a live setting, the value nobody approved still waits
  row('productSetting', 's1').tunable = true; assert.equal((await ask()).approved, false); assert.deepEqual(await changes(), ['Setting min score for Gold Card: 650 → 1']);
  await yes((await submit()).id); assert.equal((await ask()).approved, true);
});

test('a library item used in a live product waits like a rule that is moved in', async () => {
  Object.assign(T(), { shape: 'questions' }); rule('item', null, calc('shared', '1'), { library: true }); publish('item'); await ask();
  const { id } = await library.reference({ topicId: 't1', itemId: 'item' }, cp);
  assert.equal('shared' in (await ask()), false); assert.deepEqual(await changes(), ['item added']);
  await yes((await submit()).id); assert.equal((await ask()).shared, 1); assert.ok(id);
});

test('an approval covers what was asked for: refused when the product changed since', async () => {
  await ask(); await topics.update('t1', { settings: { noReason: { outcome: 'Refer' } } }, cp); const r = await submit();
  // the product stays as it was sent; when it changed all the same, nothing goes live
  await assert.rejects(topics.update('t1', { settings: { noReason: { outcome: 'VIP' } } }, cp), refused(409, /waiting for approval/)); T().settings = { ...T().settings, noReason: { outcome: 'VIP' } };
  await assert.rejects(yes(r.id), refused(409, /changed after this approval was asked for/)); assert.equal((await ask()).outcome, 'Approve');
  await assert.rejects(live.approveProduct('t1', 'nothing', appr), refused(404, /not found/));
  const again = await submit(); await yes(again.id); await yes(again.id); assert.equal((await ask()).outcome, 'VIP');
});

test('a new step approved between the request and the approval of the product does not send it back', async () => {
  reason('N001', 'Refer'); await ask(); rule('fresh', 't1', raises('N001', 500));
  await topics.setStages('t1', { stages: [...T().stages, { name: 'New', items: ['fresh'] }] }, cp); const r = await submit();
  publish('fresh'); assert.equal((await ask()).outcome, 'Approve'); await yes(r.id); assert.equal((await ask()).outcome, 'Refer');
});

test('through the review: asked, approved by somebody else, live', async () => {
  await ask(); db('testCase').push({ id: 'c', projectId: 'p1', targetType: 'topic', targetId: 't1', name: 'c', input: { score: 700 }, expectations: [{ kind: 'equals', path: 'outcome', value: 'Refer' }], lastStatus: 'PENDING', deletedAt: null, ...now() });
  await topics.update('t1', { settings: { noReason: { outcome: 'Refer' } } }, cp); await (await import('../platform/testing.js')).runForTarget('topic', 't1', 'cp'); assert.equal(row('testCase', 'c').lastStatus, 'PASS');
  const ready = await topics.readiness('t1', cp); assert.deepEqual([ready.canSubmit, ready.changed, ready.product.changes], [true, [], ['Answer when no reason fires: outcome nothing → Refer']]);
  const { reviews } = await topics.submitProduct('t1', {}, cp); assert.equal(reviews.length, 1);
  assert.deepEqual((await topics.readiness('t1', cp)).blocks, ['already waiting for approval']);
  await gov.decide(reviews[0], 'APPROVED', 'ok', appr);
  assert.equal((await ask()).outcome, 'Refer'); assert.deepEqual((await topics.get('t1', cp)).approval.changes, []);
});

test('every row of a batch gets the approved content', async () => {
  await ask(); await topics.setStages('t1', { stages: [{ name: 'Score', items: ['calc'] }] }, cp);
  const plan = structuredClone(await planOrNull(T()))!; const c = await compileTopic('t1', { serve: true, plan }); assert.equal((await c.decide({ score: 100 })).output.ko, true);
});

test('a deleted approved step stops the product instead of deciding without it', async () => {
  await ask(); await assert.rejects(live.assertNotLive('p1', 'ko'), refused(409, /Gold Card answers callers with "ko"/)); await live.assertNotLive('p1', 'other');
  db('rule').splice(db('rule').findIndex(r => r.id === 'ko'), 1); await assert.rejects(ask(), (e: any) => e.statusCode < 500 && /"ko" was deleted/.test(e.message));
});

test('without approval an edit is live at once; switched on, what runs is what waits', async () => {
  approval(false); await ask(); await topics.setStages('t1', { stages: [{ name: 'Score', items: ['calc'] }] }, cp);
  assert.equal('ko' in (await ask()), false); assert.deepEqual(await live.productChanged('t1').then(c => c.changed), false); assert.equal(live.keptOf(T()), null);
  await keepWhatRuns('ws1', 'cp'); approval(true); assert.ok(live.keptOf(T()));
  await topics.update('t1', { settings: { noReason: { outcome: 'VIP' } } }, cp); assert.equal((await ask()).outcome, 'Approve');
  // off and on again: an old copy never comes back
  approval(false); assert.equal((await ask()).outcome, 'VIP'); assert.equal(live.keptOf(T()), null); approval(true); assert.equal((await ask()).outcome, 'VIP');
});

test('a product release made since then answers with the steps and settings it holds', async () => {
  await ask(); T().approved.before = undefined;
  const p = (await planOrNull(T()))!.product!;
  db('release').push({ id: 'rel', projectId: 'p1', manifest: { content: { key: 'Gold Card', topics: [{ id: 't1', shape: 'steps', stages: [{ id: 'b', name: 'Score', items: ['calc'] }], settings: { noReason: { outcome: 'Held' } } }], settings: [] } }, ...now() });
  const r = await live.inRelease(p, 'rel', 't1'); assert.deepEqual([(r.stages as any[]).length, r.settings.noReason.outcome], [1, 'Held']);
  // one from before the copies answered with the live rows, which are the copy now
  db('release').push({ ...row('release', 'rel'), id: 'old', createdAt: new Date('2020-01-01') });
  assert.equal(await live.inRelease({ ...p, before: '2026-01-01T00:00:00.000Z' } as any, 'old', 't1').then(x => (x.stages as any[]).length), 2);
});

test('with a release of the whole project live, a step moved out goes on and one moved in waits', async () => {
  Object.assign(T(), { shape: 'questions' }); rule('late', null, calc('late', '1')); publish('late');
  const rules = ['ko', 'calc', 'late'].map(k => ({ key: k, definition: structuredClone(row('rule', k).definition) }));
  db('release').push({ id: 'all', projectId: 'p1', name: 'R1', status: 'PUBLISHED', manifest: { bundle: { parts: { rules, flows: [] } } }, ...now() }); db('environment').push({ id: 'env-all', projectId: 'p1', slug: 'uat', name: 'UAT', releaseId: 'all', overrides: null, ...now() });
  const served = () => servingPin.run({ environment: 'UAT' }, ask); assert.equal((await planOrNull(T()))!.release?.name, 'R1');
  const before = await served(); assert.equal(before.ko, true); const boss = person('boss', 'ADMIN');
  await topics.assign({ topicId: null, kind: 'rule', id: 'ko' }, boss); await topics.assign({ topicId: 't1', kind: 'rule', id: 'late' }, boss);
  forgetEnvironments(); assert.deepEqual(await served(), before);
});

test('an older release brings no step back into the approved product', async () => {
  await ask(); await topics.setStages('t1', { stages: [{ name: 'Score', items: ['calc'] }] }, cp); await yes((await submit()).id);
  const plan: any = { release: { id: 'old', name: 'Old', scope: 'product' }, rules: { ko: { definition: calc('ko', '1'), version: null }, calc: { definition: calc('approved', '1'), version: null } }, flows: {}, left: [] };
  await live.contentFor(T(), plan, [{ id: 'ko', type: 'FORMULA', name: 'ko' }, { id: 'calc', type: 'FORMULA', name: 'calc' }]);
  assert.deepEqual(live.keptOf(T())!.items.map(x => x.id), ['calc']); assert.deepEqual(await changes(), []);
});

test('a rule approved later does not bring a word along with another meaning', async () => {
  const w = { id: 'w', projectId: 'p1', term: 'Total debt', path: 'debt', type: 'number', aggregate: { fn: 'sum', of: 'loans.balance' }, valueSetId: null, deletedAt: null as any, ...now() }; db('vocabularyTerm').push(w);
  row('ruleVersion', 'v-ko-1').definition = row('rule', 'ko').definition = calc('ko', 'debt + 1'); Object.assign(T(), { shape: 'questions' }); await ask({ score: 1, debt: 1 });
  Object.assign(row('vocabularyTerm', 'w'), { term: 'All debt', aggregate: { fn: 'max', of: 'loans.balance' } }); rule('fresh', 't1', calc('fresh', 'debt + 2')); publish('fresh');
  const p = (await planOrNull(T()))!.product!; assert.deepEqual(p.lists.words.map(x => [x.term, x.aggregate.fn]), [['Total debt', 'sum'], ['All debt', 'sum']]);
});

// ---------------------------------------------------------------- A4
const minScore = () => { row('ruleVersion', 'v-calc-1').definition = row('rule', 'calc').definition = calc('approved', 'score >= min score of this product'); setting('s1', 'min score', { 'Gold Card': 650 }, true); };
test('renaming a product does not change a live setting', async () => {
  minScore(); assert.equal((await ask()).approved, false);
  await table.save({ projectId: 'p1', rows: [{ id: 's1', name: 'min score', values: { 'Gold Card': 650, 'Gold  Card': 1 } }] }, cp);
  await assert.rejects(topics.update('t1', { product: 'Gold  Card' }, cp), refused(409, /"min score" is a live setting with another value for Gold {2}Card \(1\) than for Gold Card \(650\)/));
  assert.equal(T().product, 'Gold Card'); assert.equal((await ask()).approved, false);
});
test('a renamed product keeps its settings, and callers get it under the new name once it is approved', async () => {
  minScore(); await ask(); const out = await topics.update('t1', { product: 'Gold Plus' }, cp); assert.equal('approved' in out, false);
  assert.deepEqual(row('productSetting', 's1').values, { 'Gold Card': 650, 'Gold Plus': 650 }); assert.equal((await ask()).approved, false);
  assert.deepEqual(await changes(), ['Product: Gold Card → Gold Plus']);
  await assert.rejects(table.save({ projectId: 'p1', rows: [{ id: 's1', name: 'min score', values: { 'Gold Card': 650, 'Gold Plus': 1 } }] }, cp), refused(409, /live setting/));
  await yes((await submit()).id); assert.equal((await ask()).approved, false); assert.equal((await ask({ score: 700 })).approved, true);
});

// ---------------------------------------------------------------- A5
test('a library calculation with a contract is a scorecard: it belongs to Models', async () => {
  rule('pd', null, calc('pd', 'score'), { library: true, outputSchema: { 'x-contract': { code: 'PD', outputs: { score: 'pd' } } } }); rule('plain', null, calc('x', '1'), { library: true, outputSchema: { type: 'object' } });
  assert.equal((await areaOf('rule', 'pd')).area, 'models'); assert.equal((await areaOf('rule', 'plain')).area, 'shared_rules');
  const { updateRule } = await import('../services/rules.service.js');
  await assert.rejects(updateRule('pd', { definition: calc('pd', '1') } as any, cp), (e: any) => e.statusCode === 403); await updateRule('pd', { definition: calc('pd', '1') } as any, risk);
  await assert.rejects(gov.submit({ targetType: 'rule', targetId: 'pd' }, cp), (e: any) => e.statusCode === 403);
});

// ---------------------------------------------------------------- A6
const challenger = (o: any = {}) => db('experiment').push({ id: 'e1', topicId: 't1', projectId: 'p1', name: 'E', status: 'DRAFT', percent: 10, stickyBy: null, salt: 's', changes: { calc: { name: 'calc', type: 'FORMULA', champion: calc('approved', 'score >= 650'), challenger: calc('approved', 'score >= 600') } }, settings: { arm: 'TestGroup' }, deletedAt: null, ...now(), ...o });
test('the settings of a running challenger stay as they were approved', async () => {
  challenger({ status: 'RUNNING' });
  for (const d of [{ settings: { arm: 'side' } }, { stickyBy: 'x' }, { stickyBy: null }]) await assert.rejects(exp.change('e1', d as any, cp), refused(400, /answering live calls: stop the split first/));
  await exp.change('e1', { name: 'New name' } as any, cp); assert.deepEqual([row('experiment', 'e1').name, row('experiment', 'e1').settings], ['New name', { arm: 'TestGroup' }]);
});
test('the split is approved with its settings', async () => {
  challenger({ stickyBy: 'customer' }); const r = await exp.request('e1', { action: 'split', percent: 10 }, cp); assert.deepEqual([(r.snapshot as any).settings, (r.snapshot as any).stickyBy], [{ arm: 'TestGroup' }, 'customer']);
  await exp.change('e1', { settings: { arm: 'side' }, stickyBy: 'other' } as any, cp); await assert.rejects(exp.onDecision(r, true, appr), refused(400, /changed after the split was asked for/));
  const again = await exp.request('e1', { action: 'split', percent: 10 }, cp); await exp.onDecision(again, true, appr); assert.deepEqual([row('experiment', 'e1').status, row('experiment', 'e1').stickyBy], ['RUNNING', 'other']);
});
test('the arm is not named like a part of the answer', async () => {
  challenger(); for (const arm of ['approved', 'Outcome', 'ko']) await assert.rejects(exp.change('e1', { settings: { arm } } as any, cp), refused(400, /already part of the answer/));
  await assert.rejects(exp.create({ topicId: 't1', ruleIds: ['calc'], settings: { arm: 'decisionResult' } }, cp), refused(400, /already part of the answer/));
  row('experiment', 'e1').settings = { arm: 'approved' }; await assert.rejects(exp.request('e1', { action: 'split', percent: 10 }, cp), refused(400, /already part of the answer/));
});

// ---------------------------------------------------------------- the go-live check's stand-ins
test('a stand-in takes the place of a rule of any type: it gives its values or ends with its error', async () => {
  const table = raises('LOW', 900); reason('LOW', 'Decline'); db('rule').find(r => r.id === 'ko')!.definition = table; db('rule').find(r => r.id === 'ko')!.type = 'DECISION_TABLE';
  assert.deepEqual((await studio({ score: 700 })).reasons, ['LOW']);
  const stopped: any = await runTopic('t1', { score: 700 }, { overrides: { ko: standIn({ fails: 'Stopped by the check' }) } });
  assert.equal(stopped.trace.find((s: any) => s.id === 'ko').error, 'Stopped by the check'); assert.deepEqual(stopped.output.reasons ?? [], []);
  const given: any = await runTopic('t1', { score: 700 }, { overrides: { ko: standIn({ gives: { score: 100, note: { a: [1] } } }) } });
  assert.equal(given.output.approved, false); assert.deepEqual(given.output.note, { a: [1] }); assert.equal(given.trace.some((s: any) => s.error), false);
});
