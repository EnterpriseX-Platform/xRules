// npx tsx --test src/components/rule/cellText.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cellShort, parseShort, cellArgs, COMPARISONS, isUnfinished } from './cellText';
import { lineWords } from './lineWords';
import { parseCellExpression } from './operators';

test('conditions read short in the table', () => {
  const show: [any, string][] = [['-', ''], [null, ''], ['any', ''], ['>= 30', '>= 30'], ['BTW 20 AND 30', '20 to 30'], ['BTW RO 20 AND 30', '20 to under 30'], ['BTW LO 20 AND 30', 'over 20 to 30'], ['!BTW 1 AND 2', 'not 1 to 2'],
    ['= A', 'A'], ['A', 'A'], [5, '5'], ['!= A', 'not A'], ['IN A, B', 'A, B'], ['!IN A,B', 'not A, B'], ['null', 'empty'], ['!null', 'has a value'], ['_else_', 'else'], ['C TXT nut', 'contains nut'], ['WITHIN DAYS 365', 'WITHIN DAYS 365']];
  show.forEach(([cell, text]) => assert.equal(cellShort(cell), text));
});
test('typed text becomes a condition', () => {
  const read: [string, string][] = [['>=30', '>= 30'], ['≥ 30', '>= 30'], ['15,000', '= 15000'], ['>15,000', '> 15000'], ['1,000 to 2,000', 'BTW 1000 AND 2000'], ['', '-'], ['any', '-'], ['not Gold', '!= Gold'], ['Gold, Silver', 'IN Gold, Silver'], ['in progress', '= in progress'], ['= a, b', '= a, b'], ['BTW 1 AND 2', 'BTW 1 AND 2']];
  read.forEach(([text, cell]) => assert.equal(parseShort(text), cell));
});
test('what is shown always reads back as the same condition, so leaving a cell never changes it', () => {
  const same = (c: any) => { const p = parseCellExpression(c); return JSON.stringify([p.operator, p.args.map(a => String(a).replace(/\s*,\s*/g, ', '))]); };
  for (const c of ['IN A', '!IN A', '= in progress', '= IN stock', '= A, B', '= 10 to 20', '= not sure', '= empty', '= any', '= contains x', '= "A, B"', '= ', '> income * 2', 'EQ ARR a,b', '!C IN M1', 'SINCE DAYS > 30', 'WHERE code IN 001, 002; COUNT > 0', 'STARTS ab', 'BTW low AND high', 'BTW 1 AND ', '= 001', '= else', '= -'])
    assert.equal(same(parseShort(cellShort(c))), same(c), c);
});
test('codes show their names and are stored as codes', () => {
  const names = { show: (v: string) => (v === 'C003' ? 'Retail' : v), read: (v: string) => (v === 'Retail' ? 'C003' : v) };
  assert.equal(cellShort('IN C003, C004', names), 'Retail, C004'); assert.equal(parseShort('Retail', names), '= C003'); assert.equal(parseShort('not Retail', names), '!= C003');
});
test('picking another comparison keeps the values', () => {
  const [a, b] = cellArgs('20 to 30'); const to = (l: string) => COMPARISONS.find(c => c.label === l)!.text(a, b);
  assert.equal(parseShort(to('is over, up to')), 'BTW LO 20 AND 30'); assert.equal(parseShort(to('is at least')), '>= 20'); assert.equal(parseShort(to('is empty')), 'null');
});
test('results: words are linked, codes keep their zeros, text stays quoted', () => {
  const w = lineWords([{ term: 'monthly income', path: 'income' }], [{ label: 'max loan', path: 'max_loan' }]);
  assert.equal(w.toResult('15,000'), 15000); assert.equal(w.toResult('001'), '"001"'); assert.equal(w.toResult('0'), 0); assert.equal(w.toResult('0.5'), 0.5); assert.equal(w.toResult('true'), true); assert.equal(w.toResult(''), null);
  assert.equal(w.toResult('Max loan'), 'max_loan'); assert.equal(w.toResult('monthly income × 2'), 'income * 2'); assert.equal(w.toResult('"Reject"'), '"Reject"');
  assert.equal(w.resultText('max_loan'), 'max loan'); assert.equal(w.resultText('income * 2'), 'monthly income × 2'); assert.equal(w.resultKind('nope'), 'unknown'); assert.equal(w.resultKind(3), null);
  assert.equal(w.toPaths('monthly income'), 'monthly income'); assert.equal(w.toPaths('monthly income * 2'), 'income * 2');
  assert.equal(w.cellWords('> income * 2'), '> monthly income × 2'); assert.equal(w.cellWords('A/B'), 'A/B'); assert.equal(w.cellWords('income'), 'income');
});
test('a comparison picked without a value is not a condition yet', () => {
  for (const x of ['not ', 'contains ', '>= ', ' to ', '20 to ', 'over 20 to', ' to 30', 'not  to ', ' to under ', 'C IN ']) assert.equal(isUnfinished(x), true, x);
  for (const x of ['', 'empty', 'has a value', 'else', '20 to 30', 'over 1 to 2', 'not Gold', '>= 3', 'Gold', 'back to school', '20 to under 30']) assert.equal(isUnfinished(x), false, x);
});
