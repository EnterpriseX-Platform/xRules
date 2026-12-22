// npx tsx --test src/components/rule/calcLines.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineToFormula, lineToTable, loadLines, nameLine, noteOf, setAt, setNote, type CalcLine } from './calcLines';

const table = { kind: 'points', base: 0, attrs: [] } as any;
const lines = (): CalcLine[] => [{ id: 'l1', name: 'score', label: 'score so far', expr: '', table, formula: 'IF(a, 1, 2)', note: 'n' }, { id: 'l2', name: 'b', expr: 'a + 1' }];

test('naming a line with a word of the project keeps its table, its formula and its id', () => {
  assert.deepEqual(nameLine(lines(), 0, 'risk_score')[0], { id: 'l1', name: 'risk_score', expr: '', table, formula: 'IF(a, 1, 2)', note: 'n' });
});
test('a name that is no word yet is kept as its label', () => {
  assert.deepEqual(nameLine(lines(), 1, 'debt_ratio', 'debt ratio')[1], { id: 'l2', name: 'debt_ratio', label: 'debt ratio', expr: 'a + 1' }); assert.deepEqual(nameLine(lines(), 1, 'x')[0], lines()[0]);
});
test('the first result of a lookup table takes the new name of its line', () => {
  const l: CalcLine[] = [{ name: 'looked_up', expr: '', table: { kind: 'lookup', inputs: ['a'], outputs: ['looked_up', 'rate'], rows: [] } }];
  assert.deepEqual((nameLine(l, 0, 'price')[0].table as any).outputs, ['price', 'rate']); assert.deepEqual((l[0].table as any).outputs, ['looked_up', 'rate']);
});
test('a formula goes into a table and back unchanged', () => {
  const t = lineToTable(lines(), 1, table); assert.deepEqual(t[1], { id: 'l2', name: 'b', expr: '', table, formula: 'a + 1' });
  assert.deepEqual(lineToFormula(t, 1)[1], lines()[1]); assert.deepEqual(lineToFormula(lines(), 1), lines());
  assert.deepEqual(setAt(lines(), 1, { expr: 'a' })[1], { id: 'l2', name: 'b', expr: 'a' });
});
test('a calculation whose table lines were saved without a formula opens, with everything else as it was saved', () => {
  const saved = [{ id: 't', name: 'score', table, note: 'p. 4', future: 1 }, { id: 'l', name: 'b', expr: 'a + 1' }]; const got = loadLines({ lines: saved });
  assert.deepEqual(got, [{ ...saved[0], expr: '' }, saved[1]]); assert.equal(got[1], saved[1]); assert.equal('expr' in saved[0], false);
  assert.deepEqual(loadLines({ lines: [{ name: 'a', expr: 5 }, { name: 'b', expr: null }] }).map(l => l.expr), ['5', '']);
  for (const d of [undefined, {}, { lines: [] }, { lines: 'x' }]) assert.deepEqual(loadLines(d), [{ name: '', expr: '' }]);
});
test('the note of a line is kept as annotation, and an older note shows there too', () => {
  assert.equal(noteOf({ annotation: 'Policy 4.2' }), 'Policy 4.2'); assert.equal(noteOf({ note: 'p. 4' }), 'p. 4'); assert.equal(noteOf({ annotation: 'a', note: 'b' }), 'a · b'); assert.equal(noteOf({ annotation: 'a', note: 'a' }), 'a'); assert.equal(noteOf({}), ''); assert.equal(noteOf({ note: { x: 1 } }), '');
  assert.deepEqual(setNote(lines(), 0, ' Policy 4.2 ')[0], { id: 'l1', name: 'score', label: 'score so far', expr: '', table, formula: 'IF(a, 1, 2)', annotation: 'Policy 4.2' }); assert.deepEqual(setNote(lines(), 0, 'x')[1], lines()[1]);
  const none = setNote(lines(), 0, '')[0]; assert.equal(noteOf(none), ''); assert.equal('annotation' in none, false);
  assert.equal(nameLine(setNote(lines(), 1, 'why'), 1, 'c')[1].annotation, 'why');
});
