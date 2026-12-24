// npx tsx --test src/__tests__/long-tables.test.ts
// A table reads its conditions once (rowMatches). What it answers is what matchCell answers cell by cell, for every kind of
// condition and value, and a long table answers in milliseconds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineAnswers, evaluateTable, LONG_TABLE, matchCell, rowMatches, usesGroupsOrReasons } from '../services/table-eval.js';

const CELLS = ['> 5', '>= 5', '< 5.5', '<= -3', '>5', '= 5', '!= 5', '5', '05', '5.0', 'BTW 1 AND 10', 'BTW LO 5 AND 10', 'BTW RO 1 AND 5', 'btw 1 and 5', '!BTW 1 AND 10', 'BTW 20250101 AND 20251231', 'BTW 1,000 AND 2,000',
  '= Gold', 'Gold', '"Gold"', '= "Gold"', '!= Gold', 'IN Gold, Silver', 'IN 1, 5, 9', '!IN Gold, Silver', '!IN 1, 5', 'IN [Gold, "5"]', 'in gold, 5', 'IN', 'India', 'In progress', 'IN progress', '= ', '!=', '= -', 'true', '= true', '= false',
  'null', '!null', 'not null', 'NULL', '= null', '= 2025-01-15', '2025-01-15', '20250115', '> 20250101', '<= 2025-06-30', '> today', '> 30 days ago', 'WITHIN 30 DAYS', 'SINCE DAYS > 3', 'STARTS Go', 'Start', 'C TXT old', '!C TXT old', 'C IN Gold', 'Contract',
  '> income * 2', '= income', '= income * 1', '>= income', '= A/B', 'A/B', '= m^2', '= GROUP: Top', 'IN GROUP: Top, Silver', 'North - South', '= North - South', '= Infinity', '= 1e3', '1,000', '= 1,000', '=5', '==5', '!5', '=> 5', 'BTW a AND b', 5, 0, true, false, '-', '', null, undefined, 'any'];
const VALUES = [5, 5.5, 0, -3, -4, 10, 1, 1000, 20250115, NaN, '5', '05', '5.0', ' 5', '1,000', '1e3', 'Gold', 'gold', 'Silver', 'Gold:Silver', '', ' ', 'India', 'In progress', 'IN progress', 'A/B', 'm^2', '-', 'true', 'null', 'undefined', '2025-01-15', '20250115', '15/01/2025', '2025-01-15T10:00:00Z', 'North - South',
  true, false, null, undefined, [], ['Gold'], ['Silver', 5], [5, 7], { a: 1 }, new Date(Date.UTC(2025, 0, 15)), 'Infinity', Infinity];

test('a line answers as its conditions do one by one', () => {
  const seen = (v: any) => (typeof v === 'object' && v ? JSON.stringify(v) : String(v));
  for (const cell of CELLS) for (const v of VALUES) {
    const input = { x: v, income: 2.5 }; const def = { inputs: [{ name: 'x' }], outputs: [], rules: [{ inputs: [cell] }] };
    const one = matchCell(cell, v, input);
    // read for the first time, and again from what was kept
    assert.equal(rowMatches(def, def.rules[0], input), one, `${seen(cell)} on ${seen(v)}`); assert.equal(rowMatches(def, def.rules[0], input), one, `${seen(cell)} on ${seen(v)}, again`);
  }
});

test('groups, further conditions and nested fields are read the same way', () => {
  const def = { inputs: [{ name: 'a.score' }, { name: 'tier' }], outputs: [{ name: 'out' }], hitPolicy: 'FIRST_MATCH', rules: [
    { inputs: ['> 700', '= Gold'], outputs: ['one'], or: [{ when: { tier: '= Vip' } }] }, { inputs: ['> 700', '= Silver'], match: 'any', more: [{ name: 'a.score', cell: '< 900' }], outputs: ['two'] }, { inputs: ['else', ''], outputs: ['three'] }] };
  const out = (score: any, tier: any) => evaluateTable(def, { a: { score }, tier })?.out;
  assert.equal(out(720, 'Gold'), 'one'); assert.equal(out(1, 'Vip'), 'one'); assert.equal(out(950, 'Iron'), 'two'); assert.equal(out(100, 'Iron'), 'two'); assert.equal(evaluateTable({ ...def, rules: [def.rules[0], def.rules[2]] }, { a: { score: 1 }, tier: 'x' }).out, 'three');
  // the same line under other columns is read anew
  const line = { inputs: ['> 5'] }; assert.equal(rowMatches({ inputs: [{ name: 'p' }] }, line, { p: 9, q: 1 }), true); assert.equal(rowMatches({ inputs: [{ name: 'q' }] }, line, { p: 9, q: 1 }), false);
});

test('a request with a table inside a table run, or per item of a list, reads its own values', () => {
  const per = { perItem: { list: 'loans' }, inputs: [{ name: 'loans[].amount' }, { name: 'limit' }], outputs: [{ name: 'flag' }], rules: [{ inputs: ['> 100', '> 1'], outputs: ['big'] }] };
  assert.equal(evaluateTable(per, { limit: 5, loans: [{ amount: 50 }, { amount: 500 }, { amount: 900 }] }).result.length, 2);
  assert.deepEqual(evaluateTable(per, { limit: 0, loans: [{ amount: 500 }] }), []);
});

/** `n` lines: branch, product, a band of the score and a limit of the amount. */
const long = (n: number) => ({ hitPolicy: 'FIRST_MATCH', inputs: [{ name: 'branch' }, { name: 'product' }, { name: 'score' }, { name: 'amount' }], outputs: [{ name: 'rate' }],
  rules: Array.from({ length: n }, (_, i) => ({ id: `r${i}`, inputs: [`= B${Math.floor(i / 20)}`, `IN P${i % 4}, Q${i % 4}`, `BTW RO ${300 + (i % 5) * 100} AND ${400 + (i % 5) * 100}`, `<= ${1000 + i}`], outputs: [i / 100] })) });

test('a table of 20,000 lines answers in milliseconds', () => {
  const def: any = long(20_000);
  const ask = (i: number) => ({ branch: `B${Math.floor(i / 20)}`, product: `Q${i % 4}`, score: 350 + (i % 5) * 100, amount: 900 + i });
  assert.equal(usesGroupsOrReasons(def), false); assert.equal(engineAnswers(def, ask(0)), false);   // never sent to the engine with a request
  for (const i of [0, 7, 9_999, 19_999]) { const at = def.rules.findIndex((r: any) => r.inputs.every((c: any, k: number) => matchCell(c, (ask(i) as any)[def.inputs[k].name]))); assert.equal(evaluateTable(def, ask(i)).rate, at / 100); }
  const t = performance.now(); for (let k = 0; k < 50; k++) evaluateTable(def, ask(19_999 - k)); const each = (performance.now() - t) / 50;
  console.log(`# 20,000 lines: ${each.toFixed(2)} ms per request, the last lines first`);
  assert.ok(each < 5, `${each.toFixed(1)} ms per request`);
});

test('found by the value they name, the lines answer as gone through one by one', () => {
  const cells = ['-', '= A', '!= A', 'IN A, B', 'IN 1, C', '1', '= 1.0', 'C', '> 0', 'null', 'IN', '= income', 'C TXT A', 'true', '1,000', '']; const n = LONG_TABLE + 60;
  for (const hitPolicy of ['FIRST_MATCH', 'STANDARD', 'ARRAY', 'EVALUATE_ALL']) {
    // most lines name a value of their own; between them stand lines of every other kind
    const rules = Array.from({ length: n }, (_, i): any => ({ inputs: [i % 3 ? `IN K${i}, K${i + 1}` : cells[(i / 3) % cells.length], i % 7 ? '-' : '> 2'], outputs: [i], ...(i % 41 === 0 && { or: [{ when: { b: '= 9' } }] }), ...(i % 43 === 0 && { match: 'any' }), ...(i === 90 && { inputs: ['else', ''] }) }));
    const def = { hitPolicy, inputs: [{ name: 'a' }, { name: 'b' }], outputs: [{ name: 'out' }], rules };
    for (const a of ['K7', 'K100', 'A', 'B', 'C', 1, '1', '1.0', 1000, '1,000', true, 'true', null, undefined, '', 'IN', 'none', ['A'], ['K7', 'K8'], NaN]) for (const b of [1, 5, 9]) {
      const input = { a, b, income: 1 };
      // new lines are gone through one by one, the same lines asked again are looked up
      const plain = evaluateTable({ ...def, rules: rules.map(r => ({ ...r })) }, input); for (let k = 0; k < 3; k++) assert.deepEqual(evaluateTable(def, input), plain, `${hitPolicy}, a ${JSON.stringify(a)}, b ${b}`);
    }
  }
});

test('a short plain table still goes to the engine, a long one stays here', () => {
  const small = { inputs: [{ name: 'score' }], outputs: [{ name: 'rate' }], rules: long(3).rules.map((r, i) => ({ inputs: [`> ${i}`], outputs: [i] })) };
  assert.equal(engineAnswers(small, { score: 5 }), true);
  assert.equal(engineAnswers({ ...small, rules: Array.from({ length: LONG_TABLE }, () => small.rules[0]) }, { score: 5 }), false);
});
