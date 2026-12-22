// npx tsx --test src/__tests__/table-conditions.test.ts
// Which plain tables the rules engine may answer (only what it reads as evaluateTable does), and what conditions mean.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineAnswers, expandForEngine, matchCell } from '../services/table-eval.js';
import { executeDmnLocally, tryLocalExecutor } from '../services/execute.service.js';

const table = (cell: any, more: any = {}) => ({ hitPolicy: 'FIRST', inputs: [{ name: 'x' }], outputs: [{ name: 'hit' }], rules: [{ id: 'r', inputs: [cell], outputs: [1] }], ...more });
const rule = (definition: any) => ({ type: 'DECISION_TABLE', definition });
const local = (definition: any, input: any) => tryLocalExecutor(rule(definition), input, {});

test('the engine keeps what it reads the same way', async () => {
  for (const [cell, x] of [['-', 1], ['', 1], ['> 5', 6], ['>= 5', '5'], ['<= 5.5', 5.5], ['< -1', -2], ['= A', 'A'], ['!= Self employed', 'B'], ['= ไทย', 'ไทย']] as [any, any][]) {
    assert.equal(engineAnswers(table(cell), { x }), true, `${cell} on ${JSON.stringify(x)}`);
    assert.equal(await local(table(cell), { x }), undefined, 'asks the engine');
  }
});
test('conditions the engine reads wrongly are worked out in the API', async () => {
  const cases: [any, any, boolean][] = [
    ['BTW 20 AND 30', 25, true], ['BTW 20 AND 30', 31, false], ['!BTW 20 AND 30', 31, true], ['IN A, B', 'A', true], ['!IN A, B', 'C', true], ['!null', 'v', true], ['not null', null, false],
    ['null', '', true], ['>= 2024-01-01', '2024-06-01', true], ['= 001', '001', true], ['= 5', 5, true], ['!= 5', 5, false], ['5', 5, true], ['= 5.5', '5.5', true], ['>= 1,000', 1200, true],
    ['any', 'v', true], [5, 5, true], [null, 'v', true], ['= true', 'true', true], ['India', 'India', true],
    // values the engine refuses or compares by type
    ['> 5', '1,200', true], ['> 5', null, false], ['> 5', 'abc', false], ['> 5', '', false], ['= A', ['A'], true],
  ];
  for (const [cell, x, hit] of cases) assert.deepEqual(await local(table(cell), { x }), hit ? { hit: 1 } : null, `${JSON.stringify(cell)} on ${JSON.stringify(x)}`);
});
test('results the engine gives back as written are worked out in the API', async () => {
  const out = (c: any) => table('> 5', { rules: [{ inputs: ['> 5'], outputs: [c] }] });
  assert.deepEqual(await local(out('"A"'), { x: 6 }), { hit: 'A' });
  assert.deepEqual(await local(out('income'), { x: 6, income: 900 }), { hit: 900 });
  assert.equal(await local(out('Approve'), { x: 6 }), undefined);
});
test('a word written with a dot as one name is not found by the engine', async () => {
  const d = { ...table('> 5'), inputs: [{ name: 'App.x' }] };
  assert.deepEqual(await local(d, { 'App.x': 6 }), { hit: 1 });
  assert.equal(await local(d, { App: { x: 6 } }), undefined);
});
test('worked out in the API, a table keeps the hit policy and refusals of the engine', () => {
  const two = (hitPolicy: string | undefined, b: any = 2) => ({ hitPolicy, inputs: [{ name: 'x' }], outputs: [{ name: 'hit' }], rules: [{ inputs: ['BTW 1 AND 9'], outputs: [1] }, { inputs: ['BTW 5 AND 9'], outputs: [b] }] });
  const run = (d: any, input: any) => executeDmnLocally(rule(d), input);
  assert.throws(() => run(two('UNIQUE'), { x: 6 }), /UNIQUE policy: expected 1 match, got 2/);
  assert.deepEqual(run(two('UNIQUE'), { x: 2 }), { hit: 1 }); assert.equal(run(two('UNIQUE'), { x: 20 }), null);
  assert.throws(() => run(two('ANY'), { x: 6 }), /ANY policy: different outputs found/);
  assert.deepEqual(run(two('ANY', 1), { x: 6 }), { hit: 1 });
  assert.deepEqual(run(two(undefined), { x: 6 }), { hit: 1 }); assert.deepEqual(run(two('COLLECT'), { x: 6 }), [{ hit: 1 }, { hit: 2 }]);
  // a missing field is refused where a line gets to it, as in the engine; "is blank" has its answer
  const d = { hitPolicy: 'FIRST', inputs: [{ name: 'a' }, { name: 'b' }], outputs: [{ name: 'hit' }], rules: [{ inputs: ['= A', 'BTW 1 AND 2'], outputs: [1] }, { inputs: ['= B', '-'], outputs: [2] }] };
  assert.throws(() => run(d, { a: 'A' }), /Input is missing field "b"/);
  assert.deepEqual(run(d, { a: 'B' }), { hit: 2 });
  assert.deepEqual(run(table('null'), {}), { hit: 1 }); assert.equal(run(table('!null'), {}), null);
  // a blank result of the Else row is null, as after an engine answer
  assert.deepEqual(run({ ...table('BTW 1 AND 2'), outputs: [{ name: 'hit' }, { name: 'why' }], rules: [{ inputs: ['BTW 1 AND 2'], outputs: [1, 'w'] }, { inputs: ['else'], outputs: [0, ''] }] }, { x: 9 }), { hit: 0, why: null });
});
test('the Else row is never sent as a condition', () => {
  assert.deepEqual(expandForEngine({ inputs: [{ name: 'x' }], rules: [{ inputs: ['> 5'], outputs: [1] }, { inputs: ['else'], outputs: [0] }] }).map(r => r.id), ['row-1']);
});

test('dates compare as dates, however each side is written', () => {
  for (const [cell, v, hit] of [
    ['= 2024-01-01', '20240101', true], ['= 20240101', '2024-01-01', true], ['2024-01-01', 20240101, true], ['= 2024-01-01', '2024-01-02', false], ['!= 20240101', '2024-01-01', false], ['!= 20240101', '2024-01-02', true],
    ['IN 20240101, 2024-02-01', '2024-01-01', true], ['IN 20240101, 2024-02-01', 20240201, true], ['!IN 20240101', '2024-01-01', false],
    ['BTW 2024-01-01 AND 2024-12-31', '2024-06-01', true], ['BTW 2024-01-01 AND 2024-12-31', '20250101', false], ['BTW 20240101 AND 2024-12-31', '2024-12-31', true], ['BTW RO 2024-01-01 AND 2024-12-31', '2024-12-31', false], ['!BTW 20240101 AND 20241231', '2025-01-01', true],
    ['>= "2024-01-01"', '20240101', true],
  ] as [string, any, boolean][]) assert.equal(matchCell(cell, v), hit, `${cell} on ${v}`);
});
test('eight digits that are no date are amounts', () => {
  assert.equal(matchCell('>= 20000000', 19999999), false); assert.equal(matchCell('< 20000000', 19999999), true);
  assert.equal(matchCell('= 10001301', 10010101), false); assert.equal(matchCell('BTW 10000000 AND 20000000', 19999999), true);
});
test('a text that begins like an operator is a text; "!BTW LO" is the opposite of "BTW LO"', () => {
  for (const c of ['India', 'Individual', 'In progress']) { assert.equal(matchCell(c, c), true, c); assert.equal(matchCell(c, 'x'), false, c); }
  assert.equal(matchCell('IN "A", B', 'A'), true); assert.equal(matchCell('in A, B', 'B'), true); assert.equal(matchCell('IN[A, B]', 'B'), true);
  assert.equal(matchCell('!BTW LO 20 AND 30', 20), true); assert.equal(matchCell('!BTW RO 20 AND 30', 30), true); assert.equal(matchCell('!BTW LO 20 AND 30', 30), false);
});
