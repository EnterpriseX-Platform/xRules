// npx tsx --test src/__tests__/case-cause.test.ts
// Why a test case fails, from what is kept with its last pass and its last result: which parts are named, and when it is certain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { causeOf, expectedChanges, type LastPass, type NowFails } from '../platform/case-cause.js';
import { onlyParts, partKey, partOf, readsDay, settingsNamed, type Parts } from '../platform/case-parts.js';

const RULE = partKey('rule', 'p1', 'r1'), RULE2 = partKey('rule', 'p1', 'r2'), LIST = partKey('list', 'p1', 'v1'), GOOD = partKey('list', 'p1', 'v1', 'group Good'), NAMES = partKey('names', 'p1', ''), LINES = partKey('lines', 'p1', 'r1');
const MAX = partKey('setting', 'p1', 'max', 'Loan'), DAY = partKey('day', '', ''), STEPS = partKey('product', 'p1', 't1', 'steps'), SET = partKey('product', 'p1', 't1', 'settings'), LIMIT = partKey('limit', 'p1', 'l1');
const BASE: Parts = { [RULE]: 'a', [LIST]: 'a', [GOOD]: 'a', [NAMES]: 'a', [STEPS]: 'a', [SET]: 'a' }; const EXPECT = [{ kind: 'equals', path: 'outcome', value: 'Approve' }];
const kept = (marks: Parts, all = true) => ({ from: '2026-01-01T00:00:00.000Z', all, whole: JSON.stringify(marks), marks });
const passed = (marks: Parts, o: Partial<LastPass> = {}): LastPass => ({ at: '2026-01-01T00:00:01.000Z', input: 'i', expectations: EXPECT, parts: kept(marks), app: '1.0.0', ...o });
const fails = (marks: Parts, o: Partial<NowFails> = {}): NowFails => ({ input: 'i', expectations: EXPECT, parts: kept(marks), app: '1.0.0', exact: true, ...o });
/** [certain, its items as "kind id how"] */
const why = (was: LastPass | null, now: NowFails, still = false) => { const c = causeOf(was, now, still); return c && [c.certain, c.items.map(x => [x.kind, x.aspect ?? x.id, x.how === 'changed' ? '' : x.how].filter(Boolean).join(' '))]; };
const from = (was: Parts, now: Parts) => why(passed(was), fails(now)); const without = (p: Parts, ...keys: string[]): Parts => Object.fromEntries(Object.entries(p).filter(([k]) => !keys.includes(k)));

test('a case that never passed has no cause, and one where nothing differs says so', () => {
  assert.equal(causeOf(null, fails(BASE), false), null); assert.equal(causeOf(undefined, fails(BASE), true), null);
  assert.deepEqual(causeOf(passed(BASE), fails(BASE), false), { since: '2026-01-01T00:00:01.000Z', certain: false, items: [] });
});

test('one part that changed is certain, two are not, and the sides of one part are one', () => {
  assert.deepEqual(from(BASE, { ...BASE, [RULE]: 'b' }), [true, ['rule r1']]); assert.deepEqual(from(BASE, { ...BASE, [LIST]: 'b', [GOOD]: 'b' }), [true, ['list v1']]);
  assert.deepEqual(from(BASE, { ...BASE, [LIST]: 'b', [RULE]: 'b' }), [false, ['rule r1', 'list v1']]); assert.deepEqual(from(BASE, { ...BASE, [STEPS]: 'b', [SET]: 'b' }), [false, ['product steps', 'product settings']]);
});

test('certain needs all parts, the same released program, and a wrong value', () => {
  const now = { ...BASE, [RULE]: 'b' }; const certain = (p: Partial<LastPass>, n: Partial<NowFails>) => causeOf(passed(BASE, p), fails(now, n), false)!.certain;
  assert.equal(certain({}, {}), true); assert.equal(certain({ parts: kept(BASE, false) }, {}), false); assert.equal(certain({}, { parts: kept(now, false) }), false); assert.equal(certain({}, { exact: false }), false);
  for (const app of ['1.0.0-dev', 'dev', null, undefined]) assert.equal(certain({ app }, { app }), false, String(app));
  const c = causeOf(passed(BASE), fails(now, { app: '1.1.0' }), false)!; assert.deepEqual([c.certain, c.items.map(x => x.kind), c.items[1].from, c.items[1].to], [false, ['rule', 'program'], '1.0.0', '1.1.0']);
  // the program alone: no part of the installation has a name for what is another one in it
  assert.deepEqual(why(passed(BASE), fails(BASE, { app: '1.1.0' })), [false, ['program']]);
});

test('other expected values are certain while those of the last pass still pass, whatever else changed', () => {
  const now = fails({ ...BASE, [RULE]: 'b' }, { expectations: [{ kind: 'equals', path: '$.outcome', value: 'Decline' }] });
  const c = causeOf(passed(BASE), { ...now, app: 'dev' }, true)!; assert.deepEqual([c.certain, c.items], [true, [{ kind: 'expected', how: 'changed', names: ['outcome'] }]]); assert.deepEqual(why(passed(BASE), now), [false, ['expected', 'rule r1']]);
  assert.deepEqual(why(passed(BASE), { ...now, input: 'j' }, true), [false, ['input', 'expected', 'rule r1']], 'another input: the old values say nothing about it');
  // the old values do not come either, and nothing else is another one: something that is not compared
  assert.deepEqual(why(passed(BASE), fails(BASE, { expectations: now.expectations })), [false, ['expected']]);
});

test('the expected values that changed, by their path', () => {
  const e = (path: string, value: any, o: any = {}) => ({ kind: 'equals', path, value, ...o });
  assert.deepEqual(expectedChanges([e('a', 1), e('b', 2)], [e('b', 2), e('$.a', 1)]), [], 'their order and the $ are no change'); assert.deepEqual(expectedChanges([e('a', 1), e('b', 2)], [e('a', 3), e('c', null)]), ['a', 'b', 'c']);
  assert.deepEqual(expectedChanges([{ kind: 'max_ms', value: 5 }], [{ kind: 'max_ms', value: 6 }, { kind: 'has_finding', code: 'E01', severity: 'high' }]), ['time', 'E01']); assert.deepEqual(expectedChanges(undefined as any, []), []);
});

test('another input is a cause of its own, and likely where it reads what the last pass did not', () => {
  assert.deepEqual(why(passed({ ...BASE, [MAX]: 'a' }), fails(BASE, { input: 'j' })), [true, ['input']]);
  const other = partKey('setting', 'p1', 'max', 'Card'); assert.deepEqual(why(passed({ ...BASE, [MAX]: 'a' }), fails({ ...BASE, [other]: 'b' }, { input: 'j' })), [false, ['input']]);
  assert.deepEqual(why(passed(BASE), fails({ ...BASE, [LIST]: 'b' }, { input: 'j' })), [false, ['input', 'list v1']]);
});

test('what goes with an edit is part of it; what comes with it may have been edited since then, so it is likely; a rule is still named', () => {
  assert.deepEqual(from({ ...BASE, [MAX]: 'a' }, { ...BASE, [RULE]: 'b' }), [true, ['rule r1']]); assert.deepEqual(from({ ...BASE, [RULE2]: 'a' }, { ...BASE, [STEPS]: 'b' }), [true, ['product steps', 'rule r2 gone']]);
  assert.deepEqual(from(BASE, { ...BASE, [RULE]: 'b', [partKey('reason', 'p1', 'R1')]: 'x' }), [false, ['rule r1']]); assert.deepEqual(from(BASE, { ...BASE, [RULE]: 'b', [RULE2]: 'a' }), [false, ['rule r1', 'rule r2 new']]);
  // unless a name stands for something else now: then the setting that came may be the reason
  assert.deepEqual(from(BASE, { ...BASE, [NAMES]: 'b', [RULE]: 'b', [MAX]: 'x' }), [false, ['rule r1', 'setting max new']]); assert.deepEqual(from({ ...BASE, [MAX]: 'a' }, { ...BASE, [NAMES]: 'b' }), [true, ['setting max gone']]);
  assert.deepEqual(from(without(BASE, GOOD), { ...BASE, [RULE]: 'b' }), [false, ['rule r1']], 'a group that is read now'); assert.deepEqual(from(without(BASE, GOOD), { ...BASE, [RULE]: 'b', [NAMES]: 'b' }), [false, ['rule r1']]);
  assert.deepEqual(from(without(BASE, GOOD), { ...BASE, [NAMES]: 'b' }), [true, ['list v1']]); assert.deepEqual(from({ [RULE]: 'a' }, { [RULE]: 'a', [STEPS]: 'a', [SET]: 'a' }), [true, ['product t1 new']], 'the sides of a product that came are one');
});

test('a limit counts beside an edit, and the value of a setting has the product it is for', () => {
  assert.deepEqual(from(BASE, { ...BASE, [LIMIT]: 'a' }), [true, ['limit l1 new']]); assert.deepEqual(from({ ...BASE, [LIMIT]: 'a' }, { ...BASE, [RULE]: 'b' }), [false, ['rule r1', 'limit l1 gone']]);
  assert.deepEqual(causeOf(passed({ ...BASE, [MAX]: 'a' }), fails({ ...BASE, [MAX]: 'b' }), false)!.items, [{ kind: 'setting', how: 'changed', projectId: 'p1', id: 'max', products: ['Loan'] }]);
});

test('dated lines are told while the rule is the same one; beside an edit of it nothing is certain', () => {
  assert.deepEqual(from({ ...BASE, [LINES]: '10' }, { ...BASE, [LINES]: '01' }), [true, ['lines r1']]); assert.deepEqual(from({ ...BASE, [LINES]: '10' }, { ...BASE, [LINES]: '01', [RULE]: 'b' }), [false, ['rule r1']]);
});

test('the day is told with its dates, and is no reason where it is only read now', () => {
  const ms = (d: string) => String(Date.parse(d)); const c = causeOf(passed({ ...BASE, [DAY]: ms('2026-01-01') }), fails({ ...BASE, [DAY]: ms('2026-02-03') }), false)!;
  assert.deepEqual([c.certain, c.items[0].kind, c.items[0].from, c.items[0].to], [true, 'day', '2026-01-01', '2026-02-03']); assert.deepEqual(from(BASE, { ...BASE, [RULE]: 'b', [DAY]: ms('2026-02-03') }), [false, ['rule r1']]);
});

test('a called flow is told apart from its draft; a name that finds nothing is said', () => {
  const live = partKey('flow', 'p1', 'f1', 'live'), draft = partKey('flow', 'p1', 'f1'); const flow = (was: Parts, now: Parts) => causeOf(passed(was), fails(now), false)!.items;
  assert.deepEqual(flow({ [live]: 'a' }, { [live]: 'b' }), [{ kind: 'flow', how: 'changed', projectId: 'p1', id: 'f1', live: true }]); assert.deepEqual(flow({ [draft]: 'a' }, { [draft]: 'b' }), [{ kind: 'flow', how: 'changed', projectId: 'p1', id: 'f1' }]);
  assert.deepEqual(from(BASE, { ...BASE, [partKey('missing', 'p1', 'far', 'rule')]: 'none' }), [true, ['missing rule new']]);
});

test('a mark that differs without a part is said and never certain; without parts only the case itself is compared', () => {
  const now = fails(BASE); now.parts!.whole = 'z'; assert.deepEqual(why(passed(BASE), now), [false, ['other']]);
  assert.deepEqual(why(passed(BASE, { parts: undefined }), fails(BASE, { input: 'j' })), [false, ['input']]); assert.deepEqual(why(passed(BASE, { parts: undefined }), fails(BASE)), [false, []]);
});

// ---------------------------------------------------------------- the parts
test('a key says what it is of, whatever stands in the names', () => {
  assert.deepEqual(partOf(partKey('setting', 'p1', 'a "b", c|d', 'Loan')), { kind: 'setting', projectId: 'p1', id: 'a "b", c|d', aspect: 'Loan' }); assert.deepEqual(partOf(partKey('setting', 'p1', 'x', null)), { kind: 'setting', projectId: 'p1', id: 'x' });
});

test('the settings that cells name: the longest name first, and those that a value names', () => {
  const rows = [{ name: 'Highest max DSR', values: { Loan: 1 } }, { name: 'max DSR', values: { Loan: 'base of this product' } }, { name: 'base', values: { Loan: 'max DSR of this product' } }, { name: 'other', values: {} }]; const named = (...t: string[]) => settingsNamed(t, rows).map(s => s.name);
  assert.deepEqual(named('<= Highest MAX DSR of this product'), ['Highest max DSR']); assert.deepEqual(named('<= max DSR of this product'), ['max DSR', 'base'], 'also where they name each other'); assert.deepEqual(named('nothing'), []);
});

test('what reads the calendar, and what is not a day', () => {
  for (const x of ['>= today', '< 30 days ago', 'in 2 months', 'WITHIN 30 DAYS', 'SINCE MONTH > 3', 'YEARS(birth, day)', 'new Date()', 'Date.now()']) assert.equal(readsDay({ cell: x }), true, x);
  for (const x of ['score >= 600', 'days past due', 'GROUP:Good', 'term in months', null]) assert.equal(readsDay({ cell: x }), false, String(x));
});

test('what depends on nothing but its parts', () => {
  const body = (type: string, content: any = {}, o: any = {}): any => ({ kind: 'rule', type, content, vars: null, ...o }); const sure = (b: any, unset: any = null) => onlyParts(b, unset);
  assert.deepEqual([sure(body('FORMULA', { lines: [] })), sure(body('SCORECARD')), sure(body('LOOKUP')), sure(body('DECISION_TREE', { root: {} }))], [true, true, true, true]);
  assert.deepEqual([sure(body('DECISION_TREE')), sure(body('SCRIPT')), sure(body('MODEL_CALL')), sure(body('RULE_FLOW')), sure(body('FORMULA', {}, { kind: 'flow' }))], [false, false, false, false, false]);
  assert.equal(sure(body('FORMULA', { lines: [{ expr: 'random() > 0.5' }] })), false); const cells = (cell: string) => ({ rules: [{ inputs: [cell] }] }); assert.deepEqual([sure(body('DECISION_TABLE'), cells('GROUP:Good')), sure(body('DECISION_TABLE'), cells('>= 5'))], [true, false]);
});
