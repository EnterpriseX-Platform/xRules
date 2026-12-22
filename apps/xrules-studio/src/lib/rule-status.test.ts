// npx tsx --test src/lib/rule-status.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { casesByRule, failingNowhere, fails, listState, stepOver } from './rule-status';

const ran = (lastStatus: string, ...t: any[]) => ({ lastStatus, lastResult: { output: { _trace: t } } });
test('a rule counts the cases it had a part in, and its own', () => {
  const cs = [ran('FAIL', { id: 'a', lines: [1] }, { id: 'b', lines: [] }), ran('PASS', { id: 'a', lines: [2] }), ran('PASS', { id: 'b', lines: [1] }), { lastStatus: 'PENDING' }, { ...ran('FAIL', { id: 'b', lines: [1] }), _removed: true }];
  const m = casesByRule([{ id: 'a' }, { id: 'b', tests: { total: 3, fail: 1 } }, { id: 'c' }], cs);
  assert.deepEqual(m.get('a'), { fail: 1, total: 2 }); assert.deepEqual(m.get('b'), { fail: 1, total: 4 }); assert.deepEqual(m.get('c'), { fail: 0, total: 0 });
  assert.equal(fails(m.get('a')), true); assert.equal(fails(m.get('c')), false); assert.equal(fails(undefined), false);
});
test('a line that stops the run marks its rule, though the rule did nothing', () => {
  const m = casesByRule([{ id: 'a' }], [ran('ERROR', { id: 'a', name: 'A', lineErrors: { x: { line: 4, error: 'no value' } } })]);
  assert.equal(m.get('a')?.broken, 4); assert.equal(fails(m.get('a')), true);
});
test('a failing case no rule had a part in is counted apart', () => {
  assert.equal(failingNowhere([{ id: 'a' }], [ran('FAIL', { id: 'a', lines: [] }), ran('FAIL', { id: 'a', lines: [1] }), ran('PASS', { id: 'a', lines: [] })]), 1);
});
test('one state per rule', () => {
  assert.deepEqual(listState({ status: 'published', version: 3 }), { tone: 'pass', words: 'Live v3' }); assert.equal(listState({ status: 'draft', reviewState: 'PENDING' }).words, 'In approval'); assert.equal(listState({ status: 'DRAFT' }).words, 'Draft');
});
test('moving passes the next rule the list shows', () => {
  const on = (id: string) => id !== 'x'; const xs = ['a', 'x', 'b', 'c'];
  assert.equal(stepOver(xs, on, 'b', -1), -2); assert.equal(stepOver(xs, on, 'a', 1), 2); assert.equal(stepOver(xs, on, 'b', 1), 1); assert.equal(stepOver(xs, on, 'a', -1), 0); assert.equal(stepOver(xs, on, 'c', 1), 0); assert.equal(stepOver(xs, on, 'q', 1), 0);
});
