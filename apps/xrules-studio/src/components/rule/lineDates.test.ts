// npx tsx --test src/components/rule/lineDates.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tableSentences } from '../review/sentences';
import { ruleLines } from '../../lib/rule-lines';
import { importChange, importKinds } from './importChange';
import { dateSign, datesProblem, dateWords, keepDates, readDay, withDates } from './lineDates';
import * as t from './tableDef';
import { linesFromSheet, newColumns, sheetOfLines } from './tableSheet';

const x = (p: string) => p; const o = { label: x, terms: [] }; const num = (_: string, n: number) => String(n);
/** A fee that changes on 1 April 2026, with an Otherwise line for each period. */
const fees = (hitPolicy = 'FIRST_MATCH'): t.TableDef => ({ hitPolicy, inputs: [{ name: 'score', type: 'number' }], outputs: [{ name: 'fee', type: 'number' }], rules: [
  { id: 'a', inputs: ['>= 600'], outputs: [10], validTo: '2026-03-31' }, { id: 'b', inputs: ['>= 600'], outputs: [12], validFrom: '2026-04-01' },
  { id: 'c', inputs: ['_else_'], outputs: [30], validTo: '2026-03-31' }, { id: 'd', inputs: ['_else_'], outputs: [35], validFrom: '2026-04-01' }] });
const plain = (): t.TableDef => ({ ...fees(), rules: fees().rules!.map(r => withDates(r, '', '')) });
const texts = (d: t.TableDef) => t.lineFindings(d, x, num).map(f => f.text);

test('a day is typed in three ways and kept in one', () => {
  assert.deepEqual(['2026-03-31', '20260331', '31/3/2026', ' 2026-3-31 '].map(readDay), Array(4).fill('2026-03-31')); assert.equal(readDay(' '), ''); assert.equal(readDay(null), '');
  for (const bad of ['31/02/2026', 'soon', '2026', '99999999']) assert.equal(readDay(bad), null, bad);
  assert.equal(datesProblem('soon', ''), '"soon" is not a date'); assert.equal(datesProblem('', '31/02/2026'), '"31/02/2026" is not a date');
  assert.equal(datesProblem('2026-04-01', '2026-03-31'), 'The end date is before the start date'); assert.equal(datesProblem('2026-04-01', '1/4/2026'), ''); assert.equal(datesProblem('', ''), '');
});
test('a line that always holds keeps no word of dates', () => {
  assert.deepEqual(withDates({ id: 'a', validFrom: '2026-01-01', validTo: null }, '', ''), { id: 'a' }); assert.deepEqual(withDates({ id: 'a' }, '2026-01-01', ''), { id: 'a', validFrom: '2026-01-01' });
  const d = t.setLineDates(plain(), 1, '2026-04-01', ''); assert.deepEqual(d.rules![1], fees().rules![1]); assert.deepEqual(t.setLineDates(fees(), 1, '', '').rules![1], plain().rules![1]);
  assert.equal(dateSign({ validFrom: null }), ''); assert.equal(dateWords({ validFrom: '2026-01-01', validTo: '2026-06-30' }), 'from 2026-01-01 until 2026-06-30');
});
test('what a line says ends with its days, and an earlier Otherwise is one still', () => {
  assert.deepEqual(tableSentences(fees(), x), ['If score is at least 600 then fee = 10, until 2026-03-31', 'If score is at least 600 then fee = 12, from 2026-04-01', 'Otherwise fee = 30, until 2026-03-31', 'Otherwise fee = 35, from 2026-04-01']);
  assert.equal(tableSentences(plain(), x)[0], 'If score is at least 600 then fee = 10');
  assert.deepEqual(ruleLines({ type: 'DECISION_TABLE', definition: fees() }, x)[1].raw.valid, ['2026-04-01', undefined]); assert.equal('valid' in ruleLines({ type: 'DECISION_TABLE', definition: plain() }, x)[1].raw, false);
});
test('a day that moved is a change of the line, said once', () => {
  const now = t.setLineDates(fees(), 1, '2026-05-01', ''); assert.deepEqual(Array.from(t.lineChanges(now, fees()).of), [[1, 'Changed']]); assert.equal(t.lineChanges(fees(), fees()).of.size, 0);
  const c = importChange(fees(), now, x); assert.deepEqual(importKinds(c), ['changed']); const row = c.rows.find(r => r.kind === 'changed')!;
  assert.equal(row.before, 'If score is at least 600 then fee = 12, from 2026-04-01'); assert.equal(row.after, 'If score is at least 600 then fee = 12, from 2026-05-01');
});
test('lines of two periods do not repeat, hide or overlap each other', () => {
  assert.deepEqual(texts(fees()), []); assert.deepEqual(texts(fees('UNIQUE')), []);
  assert.deepEqual(texts(plain()), ['Lines 1 and 2 have the same conditions', 'Lines 3 and 4 have the same conditions']);
  // the first one still holds when the second starts
  const over = t.setLineDates(fees('UNIQUE'), 0, '', '2026-04-30'); assert.deepEqual(texts(over), ['Lines 1 and 2 both match when score at least 600 from 2026-04-01 until 2026-04-30 · only one may match']);
  // the whole period of a line lies in that of an earlier one
  const hidden = t.setLineDates(t.setLineDates(fees(), 0, '', ''), 1, '2026-04-01', ''); assert.deepEqual(texts(hidden), ['Line 2 is never used: line 1 matches first']);
  assert.deepEqual(Array.from(t.repeats(fees().rules!)), []);
});
test('a gap is told only where the lines have no dates', () => {
  const two: t.TableDef = { ...fees('UNIQUE'), rules: [{ id: 'a', inputs: ['>= 600'], outputs: [1] }, { id: 'b', inputs: ['< 500'], outputs: [2] }] };
  assert.ok(texts(two).some(s => /No line covers score/.test(s))); assert.deepEqual(texts(t.setLineDates(two, 0, '2026-04-01', '')), []);
});
test('a new line goes above the Otherwise lines of every period, and one with days only is not empty', () => {
  assert.equal(t.addLine(fees()).at, 2); assert.equal(t.addLine(plain()).at, 3);
  assert.equal(t.isEmptyLine({ inputs: ['-'], outputs: [null], validFrom: '2026-04-01' }), false); assert.equal(t.isEmptyLine({ inputs: ['-'], outputs: [null] }), true);
  assert.equal(t.copyLine(fees(), 1).rules![2].validFrom, '2026-04-01');
});
test('a sheet has the two columns only when a line has days, and gives the same lines back', () => {
  assert.deepEqual(sheetOfLines(plain(), x)[0], ['No.', 'score', 'fee', 'Reasons']); const s = sheetOfLines(fees(), x);
  assert.deepEqual(s[0], ['No.', 'score', 'fee', 'Reasons', 'Valid from', 'Valid until']); assert.deepEqual(s[2].slice(4), ['2026-04-01', '']);
  assert.deepEqual(newColumns(fees(), s, x), []);
  const back = linesFromSheet(fees(), s, 'replace', o).def!; assert.deepEqual(importKinds(importChange(fees(), back, x)), []); assert.deepEqual(back.rules!.map(dateSign), fees().rules!.map(dateSign));
});
test('blank days clear them, columns left out keep them, a day of Excel is read, and what is no date stops the import', () => {
  const s = sheetOfLines(fees(), x); const read = (rows: any[][]) => linesFromSheet(fees(), rows, 'replace', o);
  assert.deepEqual(read(s.map((r, i) => (i ? [...r.slice(0, 4), '', ''] : r))).def!.rules!.map(dateSign), ['', '', '', '']);
  assert.deepEqual(read(s.map(r => r.slice(0, 4))).def!.rules!.map(dateSign), fees().rules!.map(dateSign));
  assert.equal(read([s[0], [1, '>= 600', 10, '', new Date('2026-01-01T00:00:00Z'), '31/3/2026']]).def!.rules![0].validFrom, '2026-01-01');
  const bad = read([s[0], [...s[1].slice(0, 5), 'soon'], [2, '>= 600', 12, '', '2026-04-01', '2026-03-01']]); assert.equal(bad.def, undefined);
  assert.deepEqual(bad.badDates, ['Line 1: "soon" is not a date', 'Line 2: The end date is before the start date']);
  // new lines beside those that are there
  const added = linesFromSheet(plain(), [['score', 'fee', 'Valid from'], ['> 1', 2, '2026-04-01']], 'add', o).def!; assert.equal(added.rules!.length, 5); assert.equal(added.rules![4].validFrom, '2026-04-01'); assert.equal('validTo' in added.rules![4], false);
});
test('a column of the table that is called the same keeps its own cells', () => {
  const d: t.TableDef = { inputs: [{ name: 'Valid from', type: 'date' }], outputs: [{ name: 'fee', type: 'number' }], rules: [{ id: 'a', inputs: ['>= 20260101'], outputs: [1], validFrom: '2026-04-01' }] };
  const back = linesFromSheet(d, sheetOfLines(d, x), 'replace', o).def!; assert.deepEqual(back.rules, d.rules!.map(r => ({ ...r, reasons: [] })));
  assert.equal(linesFromSheet(d, [['Valid from', 'fee'], ['>= 2026-01-01', 1]], 'add', o).def!.rules![1].validFrom, undefined);
});
test('an editor that knows no dates leaves those of the rule', () => {
  assert.deepEqual(keepDates({ lines: [] }, { lines: [1], validTo: '2026-03-31' }), { lines: [], validTo: '2026-03-31' }); assert.deepEqual(keepDates({ validTo: null }, { validTo: '2026-03-31' }), { validTo: null });
  const same = { lines: [] }; assert.equal(keepDates(same, { lines: [1] }), same); assert.equal(keepDates(same, null), same); assert.equal(keepDates('text', { validTo: '2026-03-31' }), 'text');
});
