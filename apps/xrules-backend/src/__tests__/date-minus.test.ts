// npx tsx --test src/__tests__/date-minus.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCalc } from '../services/execute.service.js';
import { evalExpression } from '../services/sandbox.service.js';
import { matchCell, resultValue, withDecisionDate } from '../services/table-eval.js';

const input = { Paid_date: '2025-03-01', Due_date: '2025-02-01', a: 7, b: 3 };
const calc = (expr: string, data: any = input, words: any = []) => runCalc({ lines: [{ name: 'r', expr }] }, data, words).r;
const forms: [string, any][] = [['Paid_date - Due_date', 28], ['(Paid_date - Due_date) * 10', 280], ['10 * (Paid_date − Due_date)', 280], ['(Paid_date - Due_date) + (Paid_date - Due_date)', 56], ['(Paid_date - Due_date) / 7', 4],
  ['Paid_date - Due_date > 5', true], ['IF(Paid_date - Due_date > 5, 1, 0)', 1], ['ROUND((Paid_date - Due_date) / 7, 0)', 4], ['MAX(0, Due_date - Paid_date)', 0], ['MAX(0, Paid_date - Due_date)', 28], ['DATE(Paid_date) - DATE(Due_date)', 28], ['DAYS(Due_date, Paid_date)', 28], ['a - b - 1', 3]];

test('the days between two dates are the same in every form, in a calculation and in a table', () => {
  for (const [f, want] of forms) { assert.equal(calc(f), want, f); assert.equal(resultValue(f, input), want, `result ${f}`); }
  assert.equal(matchCell('> Paid_date - Due_date', 40, input), true); assert.equal(matchCell('> Paid_date - Due_date', 20, input), false);
  assert.equal(withDecisionDate('2025-03-11', () => calc('TODAY() - Paid_date')), 10);
});
const typed = Object.assign(['x', 'y'], { types: { x: 'date', y: 'date' } });
test('dates in other spellings', () => {
  assert.equal(calc('(x - y) * 2', { x: '20250301', y: '20250201' }, typed), 56); assert.equal(calc('x - y', { x: '1/3/2025', y: '2025-02-01' }, typed), 28);
});
test('a date less one that was not sent gives no number', () => {
  for (const f of ['DATE(Paid_date) - Missing', 'Missing - DATE(Paid_date)', 'Paid_date - Missing']) for (const Missing of [undefined, null, '']) assert.ok(Number.isNaN(calc(f, { ...input, Missing })), `${f} with ${Missing}`);
  assert.ok(Number.isNaN(calc('x - y', { x: '20250301', y: null }, typed)));
});
test('script expressions keep milliseconds, and a __minus in the data that is no function is not called', () => {
  assert.equal(evalExpression('new Date(1000) - new Date(0)', {}), 1000); assert.equal(evalExpression('"5" - 2', { __minus: 1 }), 3);
});
