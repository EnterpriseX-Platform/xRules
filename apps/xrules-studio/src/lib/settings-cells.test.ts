// npx tsx --test src/lib/settings-cells.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayCell } from './settings-cells';

test('a team of some products changes its own columns only', () => {
  const may = (p: string) => p === 'Gold'; const products = ['Gold', 'Silver'];
  const row = { id: 's1', values: { Gold: 1, Silver: 2 } };
  assert.deepEqual([0, 1, 2].map(ci => mayCell(may, products, row, ci)), [false, true, false]);
  assert.equal(mayCell(may, products, { id: 's2', values: { Gold: 1, Silver: '' } }, 0), true);     // the name of a setting only its own product uses
  assert.deepEqual([0, 1, 2].map(ci => mayCell(may, products, { values: {} }, ci)), [true, true, false]);   // a new row
});
test('a setting that a product out of view also reads keeps its name', () => {
  assert.equal(mayCell(() => true, ['Gold'], { id: 's1', values: { Gold: 1 }, hidden: 1 }, 0), false); assert.equal(mayCell(() => true, ['Gold'], { id: 's1', values: { Gold: 1 }, hidden: 1 }, 1), true);
});
