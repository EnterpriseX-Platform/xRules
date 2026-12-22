import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseRows, type CaseCol } from './case-rows';

const cols: CaseCol[] = [{ role: 'name', path: '' }, { role: 'input', path: 'Applicant.Age' }, { role: 'expected', path: 'outcome' }, { role: 'expected', path: 'reasons' }, { role: 'skip', path: 'note' }];

test('an empty expected cell is not checked unless it must be blank', () => {
  const rows = [['A', 30, 'Approve', '', 'x'], ['', 40, 'Decline', undefined, 'y'], ['C', 50, '  ', null, '']];
  assert.deepEqual(caseRows(cols, rows, false).map(r => r.expected), [{ outcome: 'Approve', reasons: '' }, { outcome: 'Decline', reasons: '' }, { outcome: '', reasons: '' }]);
  assert.deepEqual(caseRows(cols, rows, true).map(r => r.expected), [{ outcome: 'Approve', reasons: null }, { outcome: 'Decline', reasons: null }, { outcome: null, reasons: null }]);
});
test('zero and false are values, not empty cells', () => {
  assert.deepEqual(caseRows([{ role: 'expected', path: 'line' }, { role: 'expected', path: 'ok' }], [[0, false]], true)[0].expected, { line: 0, ok: false });
});
test('an empty input cell is not sent, whatever the choice; a row without a name gets its number', () => {
  for (const blank of [true, false]) assert.deepEqual(caseRows(cols, [['', '', 'Approve', 'R1', '']], blank)[0], { name: 'Case 1', input: {}, expected: { outcome: 'Approve', reasons: 'R1' } });
  assert.deepEqual(caseRows(cols, [['A', 30, 'Approve', 'R1', '']], true)[0].input, { Applicant: { Age: 30 } });
});
