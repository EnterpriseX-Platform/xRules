// npx tsx --test src/lib/approvals.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageOf, casesOf, alsoTaken, approvedWords, approveLabel, dueOf, isVersion, versionRows, nextAfter, notYet, rowsOf, sidesOf, tabAddress, tabOf, waitsFor, whenWords, withdrawnWords, contractRows, limitEvidence } from './approvals';
import { mayDo, type Act, type Area, type Perms, type Where } from './perms';

const can = (rights: Record<string, string[]>) => { const p: Perms = { admin: false, integrate: false, write: true, approve: false, tune: false, teams: [{ id: 't', name: 'T', products: [], projects: [], rights }] }; return (a: Area, x: Act = 'edit', at: Where = {}) => mayDo(p, a, x, at); };
const req = (id: string, o: any = {}) => ({ id, status: 'PENDING', targetType: 'rule', targetId: id, createdAt: '2026-01-02T00:00:00Z', submittedBy: 'writer@x', snapshot: { type: 'FORMULA' }, ...o });
const T0 = Date.parse('2026-01-10T00:00:00Z'); const time = (iso: string) => iso.slice(0, 10);

test('old addresses open the tab they meant', () => {
  assert.equal(tabOf(null), 'me'); assert.equal(tabOf('History'), 'decided'); assert.equal(tabOf('history'), 'decided'); assert.equal(tabOf('In review'), 'waiting'); assert.equal(tabOf('waiting'), 'waiting'); assert.equal(tabOf('nonsense'), 'me');
  for (const t of ['me', 'waiting', 'decided'] as const) assert.equal(tabOf(new URLSearchParams(tabAddress('', t)).get('tab')), t);
});
test('another tab keeps the search and drops what names its columns', () => {
  assert.equal(tabAddress('approvals.q=limit&approvals.sort=Age&approvals.dir=desc&review=r1&scope=x', 'decided'), 'approvals.q=limit&scope=x&tab=History');
});
test('for me: what the server says I may approve, and what my team signs off; never my own', () => {
  const none = can({ products: ['edit', 'submit'] }); const validator = can({ models: ['validate'] });
  assert.equal(waitsFor(req('a'), 'me@x', new Set(['a']), none), true); assert.equal(waitsFor(req('b'), 'me@x', new Set(['a']), none), false);
  assert.equal(waitsFor(req('c', { snapshot: { type: 'SCORECARD' } }), 'me@x', new Set(), validator), true); assert.equal(waitsFor(req('c', { snapshot: { type: 'SCORECARD' }, signedOffAt: 'x' }), 'me@x', new Set(), validator), false);
  assert.equal(waitsFor(req('a', { submittedBy: 'me@x' }), 'me@x', new Set(['a']), none), false); assert.equal(waitsFor(req('a', { status: 'APPROVED' }), 'me@x', new Set(['a']), none), false);
  // the list says it itself once the API sends it
  assert.equal(waitsFor(req('a', { forMe: false }), 'me@x', new Set(['a']), none), false);
  // without the feed, the rights decide, in the area of the product the request came from
  const approver = can({ products: ['approve'] }); assert.equal(waitsFor(req('p', { evidence: { product: { id: 't1' } } }), 'me@x', null, approver), true); assert.equal(waitsFor(req('p'), 'me@x', null, approver), false);
});
test('waiting: one row per item, its newest request, oldest first; decided: newest decision first', () => {
  const rows = [req('n', { targetId: 'x', createdAt: '2026-01-05T00:00:00Z' }), req('o', { targetId: 'x' }), req('m', { createdAt: '2026-01-03T00:00:00Z' }), req('d1', { status: 'APPROVED', decidedAt: '2026-01-04T00:00:00Z' }), req('d2', { status: 'REJECTED', decidedAt: '2026-01-06T00:00:00Z' }), req('d3', { status: 'WITHDRAWN', decidedAt: null, createdAt: '2025-01-01T00:00:00Z' })];
  assert.deepEqual(rowsOf(rows, 'waiting', () => false).map(r => r.id), ['m', 'n']); assert.deepEqual(rowsOf(rows, 'me', r => r.id === 'n').map(r => r.id), ['n']); assert.deepEqual(rowsOf(rows, 'decided', () => true).map(r => r.id), ['d2', 'd1', 'd3']);
});
test('after a decision the next one opens, then the first left, then none', () => {
  const l = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]; assert.equal(nextAfter(l, 'a')!.id, 'b'); assert.equal(nextAfter(l, 'c')!.id, 'a'); assert.equal(nextAfter([{ id: 'a' }], 'a'), null); assert.equal(nextAfter(l, 'gone')!.id, 'a');
});
test('the button says what approving does', () => {
  const b = (targetType: string, snapshot: any = {}) => approveLabel({ targetType, snapshot }, time, T0);
  assert.equal(b('rule'), 'Approve'); assert.equal(b('unit_release'), 'Approve'); assert.equal(b('unit_activate', { envName: 'QA' }), 'Approve and put live in QA'); assert.equal(b('unit_activate', { envName: 'QA', at: '2026-01-12T00:00:00Z' }), 'Approve, live from 2026-01-12');
  assert.equal(b('param_change', { effectiveAt: '2026-01-09T00:00:00Z' }), 'Approve and put live'); assert.equal(b('param_change', { effectiveAt: '2026-01-11T00:00:00Z' }), 'Approve, live from 2026-01-11');
  assert.equal(b('rollback', { environment: 'QA' }), 'Approve and roll back QA'); assert.equal(b('unit_activate', { envName: 'QA', canaryPercent: 10 }), 'Approve for 10% of calls'); assert.equal(b('experiment', { action: 'pause' }), 'Approve and stop the split');
  assert.equal(approvedWords({ targetType: 'topic', title: 'Gold' }, time, T0), approvedWords({ targetType: 'rule', title: 'Gold' }, time, T0));
  assert.doesNotMatch(approvedWords({ targetType: 'unit_release', title: 'R1' }, time, T0), /is live/); assert.match(approvedWords({ targetType: 'param_change', title: 'P', snapshot: { effectiveAt: '2026-01-11T00:00:00Z' } }, time, T0), /live from 2026-01-11/);
  assert.equal(whenWords({ targetType: 'unit_activate', snapshot: { envName: 'QA', at: '2026-01-12T00:00:00Z' } }, time, T0), 'in QA, from 2026-01-12'); assert.equal(whenWords({ targetType: 'rule', snapshot: {} }, time, T0), null);
});
test('approving a rule or a product puts it live at once where no release is live', () => {
  const r = { targetType: 'rule', title: 'Age' };
  assert.equal(approveLabel(r, time, T0, true), 'Approve and go live'); assert.equal(approveLabel(r, time, T0, false), 'Approve'); assert.equal(approveLabel({ targetType: 'topic' }, time, T0, true), 'Approve and go live'); assert.equal(approveLabel({ targetType: 'unit_release' }, time, T0, true), 'Approve');
  assert.match(approvedWords(r, time, T0, true), /callers get it now/); assert.match(approvedWords(r, time, T0, false), /it goes live with a release/);
  assert.equal(approveLabel({ targetType: 'model_version' }, time, T0), 'Approve and put live'); assert.equal(approveLabel({ targetType: 'release_promote', snapshot: { stage: 'PROD', release: 'R2' } }, time, T0), 'Approve and promote to PROD'); assert.equal(approveLabel({ targetType: 'release_promote' }, time, T0), 'Approve and promote');
});
test('a model version is compared by its figures, a missing side is not made up', () => {
  assert.deepEqual(versionRows({ targetType: 'model_version', snapshot: { liveVersion: 1, algorithm: 'xgboost', liveMetrics: { auc: 0.7, ks: 0.3 }, metrics: { auc: 0.75, ks: 0.3 } } }), [{ name: 'AUC', change: 'changed', from: 0.7, to: 0.75 }, { name: 'Algorithm', change: 'added', to: 'xgboost' }]);
  assert.deepEqual(versionRows({ targetType: 'adaptive_snapshot', snapshot: { summary: { responses: 10, by: { a: 1 } } } }), [{ name: 'Responses', change: 'added', to: 10 }]);
  assert.equal(versionRows({ targetType: 'model_version' }), null); assert.equal(versionRows({ targetType: 'rule', snapshot: { metrics: { auc: 1 } } }), null); assert.equal(isVersion('scorecard_version'), true); assert.equal(isVersion('rule'), false);
});
test('the first version of a model shows the settings that go live with it; with a version live, callers have them already', () => {
  const m = { targetType: 'model_version', snapshot: { inputMap: { income: 'Applicant.Income' } } }; assert.deepEqual(versionRows(m), [{ name: 'Input income', change: 'added', to: 'Applicant.Income' }]); assert.equal(versionRows({ ...m, snapshot: { ...m.snapshot, liveVersion: 1 } }), null);
  assert.deepEqual(versionRows({ targetType: 'adaptive_snapshot', snapshot: { scoredBy: [{ name: 'age', type: 'numeric' }], prior: 0.05 } }), [{ name: 'Predictor age', change: 'added', to: { type: 'numeric' } }, { name: 'Starting propensity', change: 'added', to: 0.05 }]);
});
test('what an approval takes along, and when it is due, only when the request says so', () => {
  assert.deepEqual(alsoTaken({ evidence: { readsChanged: ['List Provinces changed', 3] } }), ['List Provinces changed']); assert.deepEqual(alsoTaken({}), []);
  assert.deepEqual(dueOf({ due: '2026-01-12T00:00:00Z' }, T0), { late: false, words: 'in 2 d' }); assert.deepEqual(dueOf({ dueAt: '2026-01-09T20:00:00Z' }, T0), { late: true, words: '4 h overdue' }); assert.deepEqual(dueOf({ dueAt: '2026-01-12T00:00:00Z', overdue: true }, T0)?.late, true); assert.equal(dueOf({}, T0), null);
});
test('a release is compared with the release before it, and the columns say so', () => {
  assert.deepEqual(sidesOf({ targetType: 'rule' }), ['Live now', 'After approval']); assert.deepEqual(sidesOf({ targetType: 'unit_release' }), ['Previous release', 'This release']);
  assert.deepEqual(sidesOf({ targetType: 'unit_activate', evidence: {} }), ['Previous release', 'This release']); assert.deepEqual(sidesOf({ targetType: 'unit_activate', evidence: { base: 'live' } }), ['Live now', 'After approval']);
  assert.deepEqual(sidesOf({ targetType: 'experiment', snapshot: { action: 'split' } }), ['Champion', 'Challenger']);
});
test('age in hours, then days', () => { assert.equal(ageOf('2026-01-09T20:00:00Z', T0), '4 h'); assert.equal(ageOf('2026-01-02T00:00:00Z', T0), '8 d'); });
test('a roll back names both releases over its columns, when the request holds them', () => {
  const r = (from: any, to: any) => ({ targetType: 'unit_rollback', snapshot: { changes: { from, to, rules: {}, flows: {}, settings: {} } } });
  assert.deepEqual(sidesOf(r({ id: 'b', name: 'R2' }, { id: 'a', name: 'R1' })), ['Live now · R2', 'After approval · R1']);
  assert.deepEqual(sidesOf(r({ id: null, name: 'What is approved now' }, { id: 'a', name: 'R1' })), ['Live now', 'After approval · R1']); assert.deepEqual(sidesOf({ targetType: 'rollback', snapshot: {} }), ['Live now', 'After approval']);
});
test('a new release says what callers do not get yet; its rows are never read as sentences', () => {
  assert.deepEqual(notYet({ targetType: 'unit_release', evidence: { diff: [], changes: ['Loan: the reason text of R01 is not approved'] } }), ['Loan: the reason text of R01 is not approved']);
  assert.deepEqual(notYet({ targetType: 'unit_release', snapshot: { changes: ['A'] } }), ['A']); assert.deepEqual(notYet({ targetType: 'unit_release', evidence: { changes: [{ name: 'x' }] } }), []); assert.deepEqual(notYet({ targetType: 'topic', snapshot: { changes: ['A'] } }), []);
});

test('the message after a withdrawal says what is true for that kind of request', () => {
  const of = (targetType: string, snapshot = {}) => withdrawnWords({ targetType, title: 'X', snapshot });
  assert.equal(of('rule'), 'Withdrew X · it is a draft again'); assert.equal(of('topic'), 'Withdrew X · it is a draft again');
  assert.equal(of('release_promote', { release: 'May' }), 'Withdrew X · May stays where it is');
  for (const t of ['scorecard_version', 'adaptive_snapshot']) assert.equal(of(t), 'Withdrew X · make a new version to ask again');
  assert.equal(of('model_version'), 'Withdrew X · nothing changed for callers'); assert.equal(of('model_change'), 'Withdrew X · the change was dropped, callers keep what they have'); assert.equal(of('param_change'), 'Withdrew X · nothing changed for callers');
});
test('a change of offers or input names shows each value before and after, and reaches callers on approval', () => {
  const r = { targetType: 'model_change', title: 'Cards: offers', snapshot: { before: { topN: 1, offers: [{ code: 'A', value: 5 }, { code: 'B', value: 1 }], inputMap: null }, after: { topN: 2, offers: [{ code: 'A', value: 7 }, { code: 'C', name: 'Car', value: 2 }], inputMap: { age: 'Customer.Age' } } } };
  assert.deepEqual(versionRows(r)!.map(x => [x.name, x.change, x.from, x.to]), [['Offers given at most', 'changed', 1, 2], ['Offer A: value', 'changed', 5, 7], ['Offer Car', 'added', undefined, { code: 'C', name: 'Car', value: 2 }], ['Offer B', 'removed', { code: 'B', value: 1 }, undefined], ['Input age', 'added', undefined, 'Customer.Age']]);
  assert.equal(approveLabel(r, time, T0), 'Approve and put live'); assert.match(approvedWords(r, time, T0), /callers get it now/);
});
test('a change of the predictors of an adaptive model shows which one, and the starting propensity', () => {
  const r = { targetType: 'model_change', snapshot: { before: { prior: 0.05, predictors: [{ name: 'age', cuts: [30] }, { name: 'city' }] }, after: { prior: 0.1, predictors: [{ name: 'age', cuts: [40] }] } } };
  assert.deepEqual(versionRows(r)!.map(x => [x.name, x.change, x.to]), [['Predictor age', 'changed', { cuts: [40] }], ['Predictor city', 'removed', undefined], ['Starting propensity', 'changed', 0.1]]);
});
test('a scorecard version shows what it gives and its segments when they change', () => {
  const c = (score: string, seg?: any[]) => ({ outputs: { score, band: 'grade' }, segments: seg || [] });
  assert.deepEqual(contractRows({ targetType: 'scorecard_version', snapshot: { contract: c('points2', [{ label: 'New', when: 'a > 1' }]), liveContract: c('points') } }), [{ name: 'Gives: score', change: 'changed', from: 'points', to: 'points2' }, { name: 'Segment New', change: 'added', to: 'a > 1' }]);
  assert.deepEqual(contractRows({ targetType: 'scorecard_version', snapshot: { contract: c('points'), liveContract: c('points') } }), []); assert.deepEqual(contractRows({ targetType: 'rule', snapshot: {} }), []);
});
test('a limit: what the button does, the change beside what counts now, and what the last decisions say', () => {
  const live = { name: 'Highest line', when: 'the Approved line is more than 500000', effect: 'record', reason: null, startsAt: null, owner: 'u1' };
  const ask = (definition: any, o: any = {}) => ({ targetType: 'limit', title: 'Highest line', snapshot: { live, definition, products: [{ id: 't1', name: 'gold', product: 'Gold' }], ...o } });
  const stops = { ...live, effect: 'enforce', reason: { code: 'M900', text: 'Over the limit', outcome: 'Refer' } };
  assert.equal(approveLabel(ask(stops), time, T0), 'Approve and put live'); assert.equal(approveLabel(ask({ ...stops, startsAt: '2026-01-12T00:00:00Z' }), time, T0), 'Approve, live from 2026-01-12');
  assert.equal(approveLabel(ask({ ...live, retired: true, startsAt: '2026-01-12T00:00:00Z' }), time, T0), 'Approve and end the limit'); assert.match(approvedWords(ask({ ...live, retired: true }), time, T0), /it no longer counts$/); assert.match(approvedWords(ask(stops), time, T0), /every decision has to keep it now$/);
  assert.deepEqual(versionRows(ask(stops)), [{ name: 'When it is broken', change: 'changed', from: 'Is recorded', to: 'Changes the decision to Refer (M900 Over the limit)' }]);
  assert.deepEqual(versionRows(ask({ ...live, retired: true })), [{ name: 'Ends', change: 'added', to: 'Yes' }]);
  const first = versionRows(ask({ ...live, startsAt: '2026-02-01T00:00:00.000Z' }, { live: null, everyProduct: true }))!;
  assert.deepEqual(first.map(x => [x.name, x.to]), [['Name', 'Highest line'], ['Broken when', 'the Approved line is more than 500000'], ['When it is broken', 'Is recorded'], ['Starts', '2026-02-01 00:00 UTC'], ['Product', 'All products (Gold)']]);
  assert.equal(versionRows({ targetType: 'limit' }), null);
  const tried = { checked: 10, over: 2, turned: 1 }; assert.deepEqual(limitEvidence({ ...ask(stops), evidence: { limit: tried } }), { of: tried, effect: 'enforce' }); assert.equal(limitEvidence({ ...ask({ ...live, retired: true }), evidence: { limit: tried } }), null); assert.equal(limitEvidence({ targetType: 'rule', evidence: { limit: tried } }), null);
});
test('how many cases passed when it was sent: of the product, or over all products it reaches', () => {
  assert.deepEqual(casesOf({ evidence: { tests: { total: 3, pass: 2 } } }), { passed: 2, total: 3 }); assert.deepEqual(casesOf({ evidence: { tests: { total: 3, passed: 3 } } }), { passed: 3, total: 3 });
  assert.deepEqual(casesOf({ evidence: { cases: [{ total: 4, passedAfter: 3 }, { total: 1, passedAfter: 1 }] } }), { passed: 4, total: 5 }); assert.deepEqual(casesOf({ evidence: { topics: [{ total: 2, passedAfter: 0 }] } }), { passed: 0, total: 2 });
  assert.equal(casesOf({ evidence: { cases: { error: 'x' } } }), null); assert.equal(casesOf({ evidence: { cases: [{ product: 'A' }] } }), null); assert.equal(casesOf({}), null);
});
