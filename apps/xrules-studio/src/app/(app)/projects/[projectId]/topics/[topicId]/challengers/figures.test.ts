// npx tsx "src/app/(app)/projects/[projectId]/topics/[topicId]/challengers/figures.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gapOf, numbersKept, points } from './figures';

test('the difference of two rates with its 95% range', () => {
  // 56 of 70 against 48 of 80: the example of Newcombe (1998), 0.0524 to 0.3339
  const g = gapOf({ hits: 48, n: 80 }, { hits: 56, n: 70 })!;
  assert.ok(Math.abs(g.by - 0.2) < 1e-9); assert.ok(Math.abs(g.low - 0.0524) < 5e-4, String(g.low)); assert.ok(Math.abs(g.high - 0.3339) < 5e-4, String(g.high));
  const back = gapOf({ hits: 56, n: 70 }, { hits: 48, n: 80 })!; assert.ok(Math.abs(back.low + g.high) < 1e-9, 'the other way round it is the same range');
});
test('no range without cases on both sides; no hits at all still gives one', () => {
  assert.equal(gapOf({}, { hits: 1, n: 2 }), null); assert.equal(gapOf({ hits: 0, n: 0 }, { hits: 1, n: 2 }), null);
  const g = gapOf({ hits: 0, n: 20 }, { hits: 0, n: 10 })!; assert.equal(g.by, 0); assert.ok(g.low < 0 && g.high > 0);
});
test('points say the direction, and nothing for no difference', () => {
  assert.deepEqual([0.0321, -0.004, 0, -0.0001].map(points), ['+3.2', '−0.4', '0.0', '0.0']);
});
test('a number typed into a result stays a number, a text stays a text', () => {
  const saved = { hitPolicy: 'FIRST', rules: [{ inputs: ['>= 600'], outputs: [16, 'A'] }, { inputs: ['-'], outputs: [null, '7'] }, { inputs: ['-'], outputs: ['15', 'B'] }] };
  const type = (i: number, k: number, v: string) => ({ ...saved, rules: saved.rules.map((r, j) => (j === i ? { ...r, outputs: r.outputs.map((x, q) => (q === k ? v : x)) } : r)) });
  const kept = (i: number, k: number, v: string) => numbersKept(type(i, k, v), saved).rules[i].outputs[k];
  assert.equal(kept(0, 0, '15.5'), 15.5); assert.equal(kept(1, 0, ' -2 '), -2); assert.equal(kept(0, 0, 'income * 2'), 'income * 2'); assert.equal(kept(0, 0, ''), ''); assert.equal(kept(0, 1, '9'), '9');
  assert.equal(JSON.stringify(numbersKept(type(0, 0, '16'), saved)), JSON.stringify(saved), 'typed back to what it was: nothing to save, and an old text cell is left alone');
  assert.equal(numbersKept({ ...saved, rules: [{ outputs: ['3'] }] }, { rules: [{ outputs: ['2'] }] }, { rules: [{ outputs: [2] }] }).rules[0].outputs[0], 3, 'the champion holds a number there');
  const calc = { lines: [{ name: 'x', expr: '1' }] }; assert.equal(numbersKept(calc, calc), calc);
});
