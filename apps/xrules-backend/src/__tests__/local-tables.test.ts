// npx tsx --test src/__tests__/local-tables.test.ts
// Tables decided in the API (the engine is away, or "every row" tables) read their conditions as the engine does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeDmnLocally } from '../services/execute.service.js';
import { fillSettings } from '../platform/product-settings.js';

const def = (hitPolicy?: string) => ({ hitPolicy, inputs: [{ name: 'grade' }, { name: 'score' }], outputs: [{ name: 'rate' }],
  rules: [{ inputs: ['= A', '-'], outputs: [16] }, { inputs: ['-', '>= 600'], outputs: [25] }, { inputs: ['else', 'else'], outputs: [0] }] });
const run = (hitPolicy: string | undefined, input: any) => executeDmnLocally({ type: 'DECISION_TABLE', definition: def(hitPolicy) }, input);

test('conditions with an operator match, first line wins, else only when nothing matched', () => {
  assert.deepEqual(run('FIRST', { grade: 'A', score: 700 }), { rate: 16 });
  assert.deepEqual(run(undefined, { grade: 'B', score: 600 }), { rate: 25 });
  assert.deepEqual(run('FIRST', { grade: 'B', score: 599 }), { rate: 0 });
});

test('all matches, columns, and every row with its match flag', () => {
  assert.deepEqual(run('STANDARD', { grade: 'A', score: 700 }), [{ rate: 16 }, { rate: 25 }]);
  assert.deepEqual(run('ARRAY', { grade: 'A', score: 700 }), { rate: [16, 25] });
  assert.deepEqual(run('EVALUATE_ALL', { grade: 'A', score: 500 }).map((r: any) => r._match), [true, false]);
});

test('a setting is found by the product name or its API code', () => {
  const d = { rules: [{ outputs: ['interest rate of this product'] }] };
  const rows = [{ name: 'interest rate', values: { 'Personal loan': 15.5, 'Credit card': 16 } }];
  for (const p of ['Personal loan', 'personal-loan']) assert.equal(fillSettings(d, rows, p).rules[0].outputs[0], '15.5');
  assert.throws(() => fillSettings(d, rows, 'car-loan'), /no value for product car-loan/);
  assert.throws(() => fillSettings(d, [{ name: 'interest rate', values: { 'A B': 1, 'A-B': 2 } }], 'a-b'), /no value/);   // two products with one code: not guessed
});

test('a result cell that is only a setting is a number in a column of numbers, where the table asks for it', () => {
  const rows = [{ name: 'interest rate', values: { 'Personal loan': 15.5 } }, { name: 'offer', values: { 'Personal loan': 'Gold' } }];
  const table = (type: string | undefined, cell: any, o: any = { settingNumbers: true }) => ({ ...o, hitPolicy: 'FIRST', inputs: [{ name: 'grade', type: 'string' }], outputs: [{ name: 'rate', type }], rules: [{ inputs: ['= A'], outputs: [cell] }, { inputs: ['else'], outputs: [0] }] });
  const rate = (type: string | undefined, cell: any, o?: any) => executeDmnLocally({ type: 'DECISION_TABLE', definition: fillSettings(table(type, cell, o), rows, 'Personal loan') }, { grade: 'A' }).rate;
  assert.equal(rate('number', 'interest rate of this product'), 15.5); assert.equal(rate('number', ' Interest rate of this product '), 15.5); assert.equal(rate('number', 16), 16);
  assert.equal(rate('number', 'interest rate of this product', {}), '15.5', 'a table made before answers as it did');
  assert.equal(rate('string', 'interest rate of this product'), '15.5'); assert.equal(rate(undefined, 'interest rate of this product'), '15.5');   // no column of numbers: as before
  assert.equal(rate('number', 'offer of this product'), 'Gold');                                    // a text stays a text
  assert.equal(rate('number', 'interest rate of this product + 1'), 16.5);                          // a formula is worked out as before
  const cond = { settingNumbers: true, hitPolicy: 'FIRST', inputs: [{ name: 'x', type: 'number' }], outputs: [{ name: 'n', type: 'number' }], rules: [{ inputs: ['interest rate of this product'], outputs: [1] }] };
  assert.equal(fillSettings(cond, rows, 'Personal loan').rules[0].inputs[0], '15.5');                // conditions keep their text
});
