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

const plain: (CaseCol & { head?: string })[] = [{ role: 'input', path: 'Applicant.Age', head: 'Age' }, { role: 'input', path: 'Applicant.MonthlyIncome', head: 'Monthly income' }, { role: 'input', path: 'Applicant.Country' }, { role: 'expected', path: 'outcome' }];
test('a sheet without a name column names each case from the data that differs', () => {
  const rows = [[34, 65000, 'TH', 'Approve'], [51, 65000, 'TH', 'Decline'], [34, 9000, 'TH', 'Decline']];
  // the country is the same on every row, so it says nothing about a case; an expected result is not its name
  assert.deepEqual(caseRows(plain, rows, false).map(r => r.name), ['age 34, monthly income 65000', 'age 51, monthly income 65000', 'age 34, monthly income 9000']);
});
test('a third value is used only when two leave cases with the same name', () => {
  const cols: CaseCol[] = [{ role: 'input', path: 'a' }, { role: 'input', path: 'b' }, { role: 'input', path: 'c' }];
  assert.deepEqual(caseRows(cols, [[1, 5, 'x'], [2, 6, 'x'], [2, 6, 'y'], [3, 7, 'x']], false).map(r => r.name), ['a 1, b 5, c x', 'a 2, b 6, c x', 'a 2, b 6, c y', 'a 3, b 7, c x']);
});
test('two cases never get one name: the server would put the second over the first', () => {
  const names = caseRows([{ role: 'input', path: 'a' }], [[1], [1], [2]], false).map(r => r.name);
  assert.deepEqual(names, ['a 1', 'a 1 (2)', 'a 2']);
  // a name typed in the sheet is kept as it is, and a made one never takes it
  assert.deepEqual(caseRows([{ role: 'name', path: '' }, { role: 'input', path: 'a' }], [['', 1], ['a 1', 2]], false).map(r => r.name), ['a 1 (2)', 'a 1']);
});
test('long texts and lists are no name; with nothing to go by a case keeps its number', () => {
  assert.equal(caseRows([{ role: 'input', path: 'Note' }, { role: 'input', path: 'Age' }], [['a remark that goes on and on and on for a while', 40]], false)[0].name, 'age 40');
  assert.equal(caseRows([{ role: 'input', path: 'Note' }], [[{ a: 1 }]], false)[0].name, 'Case 1');
});
