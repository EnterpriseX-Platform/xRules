// npx tsx --test src/__tests__/optimise.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patch, grid, frontier, search, measure, type Param, type Metrics } from '../platform/optimise.js';

const P = (o: Partial<Param>): Param => ({ id: 'x', label: 'x', kind: 'cell', current: 0, min: 0, max: 0, step: 1, ...o });

test('patch puts numbers into the right place, right to left, and refuses a changed rule', () => {
  const def = { lines: [{ name: 'a', expr: 'IF(x >= 683, 10, IF(x >= 627, 22, 50))' }], rules: [{ inputs: ['< 900', '-'] }] };
  const s = def.lines[0].expr; const a = s.indexOf('683'); const b = s.indexOf('627');
  const out = patch(def, [
    { p: P({ path: 'lines.0.expr', from: a, to: a + 3, original: '683' }), v: 700 },
    { p: P({ path: 'lines.0.expr', from: b, to: b + 3, original: '627' }), v: 615.5 },
    { p: P({ path: 'rules.0.inputs.0', from: 2, to: 5, original: '900' }), v: 880 },
  ]);
  assert.equal(out.lines[0].expr, 'IF(x >= 700, 10, IF(x >= 615.5, 22, 50))');
  assert.equal(out.rules[0].inputs[0], '< 880');
  assert.equal(def.rules[0].inputs[0], '< 900', 'the source is not changed');
  assert.throws(() => patch(def, [{ p: P({ path: 'rules.0.inputs.0', from: 2, to: 5, original: '950' }), v: 1 }]), /changed/);
});

test('grid walks min..max by step', () => {
  assert.deepEqual(grid(P({ min: 0.5, max: 1, step: 0.1 })), [0.5, 0.6, 0.7, 0.8, 0.9, 1]);
  assert.deepEqual(grid(P({ min: 3, max: 3, step: 1 })), [3]);
});

test('measure: approval, bad rate among approved, limit and profit', () => {
  const rows = [{ bad: 1 }, { bad: 0 }, { bad: 'N' }, { bad: 'Y' }];
  const res = [{ outcome: 'Approve', output: { line: 100 } }, { outcome: 'Approve', output: { line: 200 } }, { outcome: 'Reject', output: {} }, { outcome: 'Approve', output: { line: 50 } }];
  const m = measure(res, rows, { badField: 'bad', limitField: 'line', approve: ['Approve'], economics: { margin: 0.1, loss: 1 } });
  assert.equal(m.approved, 3); assert.equal(m.approvalRate, 0.75); assert.equal(m.bads, 2); assert.equal(m.badRate, 2 / 3);
  assert.equal(m.totalLimit, 350); assert.equal(m.profit, Math.round(200 * 0.1 - 100 - 50));
});

const M = (a: number, b: number): Metrics => ({ n: 100, approved: a * 100, approvalRate: a, bads: 0, badRate: b, totalLimit: 0, profit: 0, errors: 0 });

test('frontier keeps only points nothing beats on both approval and bad rate', () => {
  const pts = [M(0.5, 0.02), M(0.6, 0.03), M(0.55, 0.035), M(0.7, 0.05), M(0.6, 0.04), M(0.6, 0.03)].map(m => ({ values: [], metrics: m, feasible: true, score: 0, how: '' }));
  assert.deepEqual(frontier(pts), [0, 1, 3]);
});

// a toy portfolio: cut-off c approves score >= c; lower cut-off approves more and lets more bads in
const toy = (vals: number[]) => { const c = vals[0], k = vals[1] ?? 0; const a = Math.max(0, Math.min(1, (900 - c) / 400)); return M(a, 0.01 + a * a * 0.05 + Math.abs(k - 3) * 0.001); };

test('grid search finds the most approval within the bad rate cap', async () => {
  const s = await search([P({ current: 700, min: 500, max: 900, step: 20 })], { objective: 'approval', maxBadRate: 0.03 }, 100, async v => toy(v));
  assert.equal(s.method, 'grid'); assert.equal(s.points.length, 21);
  const best = [...s.points].sort((a, b) => b.score - a.score)[0];
  assert.ok(best.feasible); assert.ok(best.metrics.badRate <= 0.03);
  assert.equal(best.values[0], 680);   // a = 0.55 → 0.01 + 0.0151 + 0.003 (k off by 3) ≤ 0.03; 660 → 0.031
});

test('over budget: coordinate + evolutionary stays within budget and reaches the same answer', async () => {
  let r = 1; const rand = () => { r = (r * 16807) % 2147483647; return r / 2147483647; };
  const params = [P({ current: 800, min: 500, max: 900, step: 5 }), P({ current: 1, min: 0, max: 6, step: 0.5 }), P({ current: 1, min: 0, max: 10, step: 1 }), P({ current: 2, min: 0, max: 10, step: 1 })];
  const s = await search(params, { objective: 'approval', maxBadRate: 0.03 }, 120, async v => toy(v), undefined, rand);
  assert.equal(s.method, 'coordinate + evolutionary'); assert.ok(s.points.length <= 120);
  const best = [...s.points].sort((a, b) => b.score - a.score)[0];
  assert.ok(best.feasible); assert.ok(best.metrics.approvalRate >= 0.58, `approval ${best.metrics.approvalRate}`);
});
