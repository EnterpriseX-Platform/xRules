// npx tsx --test src/lib/save-decisions.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { casesSaid, productsIn, savable, setSaid, type TraceRow } from './save-decisions';

const row = (id: string, o: Partial<TraceRow> = {}): TraceRow => ({ id, kind: 'decision', at: '2025-03-05T09:00:00Z', outcome: 'Approve', reason: '—', topic: 'Loan', item: 't1', about: 't1', error: false, ...o });
test('only answered calls of a product itself can be saved', () => {
  const rows = savable([row('a'), row('flow', { item: 'f1' }), row('rule', { item: 'r1', about: null }), row('sim', { kind: 'simulation' }), row('failed', { error: true }), row('b', { item: 't2', about: 't2', topic: 'Card' }), row('c')]);
  assert.deepEqual(rows.map(r => r.id), ['a', 'b', 'c']); assert.deepEqual(productsIn(rows), [{ value: 't1', label: 'Loan' }, { value: 't2', label: 'Card' }]);
});
test('what was saved, and how much of it', () => {
  assert.equal(setSaid({ name: 'March', rows: 1, found: 1, more: false }), 'Saved 1 decision as March'); assert.equal(setSaid({ name: 'March', rows: 12, found: 12, more: false }), 'Saved 12 decisions as March');
  assert.equal(setSaid({ name: 'March', rows: 5000, found: 7200, more: false }), 'Saved 5,000 of 7,200 decisions as March'); assert.equal(setSaid({ name: 'March', rows: 1, found: 2000, more: true }), 'Saved 1 of more than 2,000 decisions as March');
  assert.equal(casesSaid({ created: 1, updated: 0, skipped: [] }), 'Saved 1 test case');
  assert.equal(casesSaid({ created: 2, updated: 1, skipped: [{ why: 'It has no answer' }, { why: 'It has no answer' }] }), 'Saved 3 test cases · 2 left out: it has no answer');
});
