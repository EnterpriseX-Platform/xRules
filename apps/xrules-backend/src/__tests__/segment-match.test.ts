// npx tsx --test src/__tests__/segment-match.test.ts
// The condition of a segment: which requests are in it, the same ones as in the rules engine, and what can be said in one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { addSegments, checkRules, matches, OTHERS, revOf, partly, segKey, segmentsStep, withNames } from '../platform/segment-match.js';
import type { Bins } from '../platform/drift.js';

// the engine reads the same list (src/sim/segments.rs)
const cases: { rules: any[]; in: any[]; out: any[] }[] = JSON.parse(readFileSync(resolve(process.cwd(), '../xrules-engine/tests/fixtures/segments.json'), 'utf8'));
test('the same rows as in the rules engine', () => {
  let seen = 0;
  for (const c of cases) for (const [rows, want] of [[c.in, true], [c.out, false]] as const) for (const row of rows) { assert.equal(matches(checkRules(c.rules), row), want, `${JSON.stringify(c.rules)} ${JSON.stringify(row)}`); seen++; }
  assert.ok(seen > 100, String(seen));
});
test('all conditions hold, and what is on the prototype of an object is no field', () => {
  const rules = checkRules([{ field: 'age', op: 'gte', value: '20' }, { field: 'tier', op: 'in', value: ['Gold', 'Black'] }]);
  assert.deepEqual([{ age: 20, tier: 'black' }, { age: 19, tier: 'gold' }, { age: 30 }].map(x => matches(rules, x)), [true, false, false]);
  for (const field of ['constructor', 'toString.name']) assert.equal(matches([{ field, op: 'filled' }], {}), false, field);
  assert.deepEqual([null, undefined, 'text', 5, []].map(x => matches([{ field: 'a', op: 'empty' }], x)), [true, true, true, true, true]);
});
test('a number that is none is blank, as it is once it was sent to the rules engine', () => {
  for (const a of [NaN, Infinity]) for (const [op, value] of [['filled'], ['empty'], ['ne', 1], ['gt', 1]] as [any, any?][]) assert.equal(matches([{ field: 'a', op, value }], { a }), matches([{ field: 'a', op, value }], JSON.parse(JSON.stringify({ a }))), `${a} ${op}`);
});
test('a segment that a part of the run was not asked about has no figures', () => {
  const s = (id: string) => ({ id, name: id, rules: [] }); const seg = { 'segment:all': { all: { n: 3 }, [OTHERS]: { n: 7 } }, 'segment:part': { [OTHERS]: { n: 5 } }, region: { North: { n: 1 } } };
  assert.deepEqual(partly(seg, [s('all'), s('part'), s('none')], 10).map(x => x.id), ['part', 'none']); assert.deepEqual(partly(seg, [], 10), []);
});
test('conditions are kept in one form', () => {
  assert.deepEqual(checkRules([{ field: ' age ', op: 'gt', value: ' 5 ', more: 1 }, { field: 'x', op: 'filled', value: 9 }, { field: 'd', op: 'between', value: ['2026-01-01', '2026-02-01'] }, { field: 'y', op: 'eq', value: false }]),
    [{ field: 'age', op: 'gt', value: 5 }, { field: 'x', op: 'filled' }, { field: 'd', op: 'between', value: ['2026-01-01', '2026-02-01'] }, { field: 'y', op: 'eq', value: false }]);
  const no = (rules: any, why: RegExp) => assert.throws(() => checkRules(rules), (e: any) => { assert.equal(e.statusCode, 400); assert.match(e.message, why); return true; });
  no([], /Add a condition/); no(null, /Add a condition/); no('x', /Add a condition/); no(Array.from({ length: 21 }, () => ({ field: 'a', op: 'filled' })), /at most 20/); no([null], /Choose a field/); no([{ field: '_decisionDate', op: 'filled' }], /Choose a field/); no([{ field: 'a', op: 'like', value: 1 }], /unknown condition/);
  no([{ field: 'a', op: 'eq' }], /value of up to 200/); no([{ field: 'a', op: 'eq', value: {} }], /value of up to 200/); no([{ field: 'a', op: 'in', value: [] }], /1 to 200 values/); no([{ field: 'a', op: 'in', value: 'x' }], /1 to 200 values/);
  no([{ field: 'a', op: 'gt', value: 'many' }], /number or a day/); no([{ field: 'a', op: 'lt', value: '2026-02-30' }], /number or a day/); for (const value of [[2, 1], [1, 1], [1], ['2026-01-01', 5]]) no([{ field: 'a', op: 'between', value }], /a start and a later end/);
});
test('figures of an hour belong to the conditions they were counted by', () => {
  const a = checkRules([{ field: 'a', op: 'eq', value: 1 }]), b = checkRules([{ field: 'a', op: 'eq', value: 2 }]);
  assert.equal(revOf(a), revOf(checkRules([{ value: 1, op: 'eq', field: 'a' }]))); assert.notEqual(revOf(a), revOf(b)); assert.equal(segKey({ id: 's1', rules: a }), `s1:${revOf(a)}`);
  const to: Record<string, Bins> = {}; const p = { scoreField: null, limitField: 'line', approveOutcomes: ['approve'], keyFields: [], cuts: {} } as any, list = [{ key: 'one', rules: a }, { key: 'two', rules: b }];
  addSegments(to, list, p, { a: 1 }, { outcome: 'Approve', line: 100 }, false); addSegments(to, list, p, { a: 1 }, { outcome: 'Decline' }, false); addSegments(to, list, p, { params: {}, body: { a: 1 } }, null, true);
  assert.deepEqual(to, { one: { of: 3, n: 3, errors: 1, approved: 1, limitSum: 100, limitN: 1 }, two: { of: 3, n: 0, errors: 0, approved: 0, limitSum: 0, limitN: 0 } }, 'a segment nobody was in says that it was counted');
});
test('the step for the engine, and the names on the figures of a run', () => {
  const s = { id: 's1', name: 'Large', rules: checkRules([{ field: 'a', op: 'gt', value: 1 }]) };
  assert.deepEqual(segmentsStep([s]), { kind: 'segments', name: 'Segments', list: [{ key: 'segment:s1', name: 'Large', rules: s.rules }] });
  assert.deepEqual(withNames([{ field: 'segment:s1', rows: [{ value: OTHERS }, { value: 'Large' }] }, { field: 'region', rows: [{ value: OTHERS }, { value: 'North' }] }], [s]),
    [{ field: 'segment:s1', name: 'Large', rows: [{ value: 'Large' }, { value: OTHERS }] }, { field: 'region', rows: [{ value: OTHERS }, { value: 'North' }] }]);
});
