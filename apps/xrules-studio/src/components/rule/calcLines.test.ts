// npx tsx --test src/components/rule/calcLines.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineToFormula, lineToTable, nameLine, setAt, type CalcLine } from './calcLines';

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
