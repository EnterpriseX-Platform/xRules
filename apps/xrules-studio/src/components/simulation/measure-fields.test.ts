// npx tsx --test src/components/simulation/measure-fields.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guessField, measureFields } from './measure-fields';

const m = (path: string, label = path, order = 0) => ({ path, label, by: 'x', byId: 'x', order });
test('the values the product works out are offered once each, the last steps first', () => {
  assert.deepEqual(measureFields([m('Income', 'monthly income', 0), m('Limit', 'credit limit', 2), m('Limit', 'credit limit', 1)]), [{ value: 'Limit', label: 'credit limit' }, { value: 'Income', label: 'monthly income' }]);
});
test('the limit and the risk are found by their names, and left open when nothing fits', () => {
  const f = measureFields([m('FinalCreditLine', 'final credit line', 3), m('LineBeforeRound', 'line before rounding', 1), m('Pd', 'chance of default', 2), m('Deadline', 'deadline', 5)]);
  assert.equal(guessField(f, 'limit'), 'FinalCreditLine'); assert.equal(guessField(f, 'risk'), 'Pd');
  assert.equal(guessField(measureFields([m('DefaultLimit'), m('RiskGrade')]), 'risk'), '', 'a grade or a limit is no chance');
  assert.equal(guessField(measureFields([m('Deadline'), m('Decision')]), 'limit'), ''); assert.equal(guessField([], 'risk'), '');
});
