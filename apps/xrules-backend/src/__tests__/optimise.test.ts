// npx tsx --test src/__tests__/optimise.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { patch, grid, frontier, search, measure, loadRows, start, type Param, type Metrics } from '../platform/optimise.js';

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

test('a line cap counts the approved lines above a field of the answer; one without the field allows no line', () => {
  const res = [{ outcome: 'Approve', output: { line: 100, most: 100 } }, { outcome: 'Approve', output: { line: 120, most: '100' } }, { outcome: 'Decline', output: { line: 500, most: 1 } }, { outcome: 'Approve', output: { line: 50 } }, { outcome: 'Approve', output: { line: 0 } }];
  const c = { badField: 'bad', limitField: 'line', approve: ['Approve'] }; const rows = res.map(() => ({}));
  assert.equal(measure(res, rows, { ...c, targets: { lineCap: 'most' } }).overLimit, 2);
  assert.equal('overLimit' in measure(res, rows, c), false, 'not asked for: the figures are as before');
  assert.equal(measure([{ outcome: 'Approve', output: { 'offer.line': 70, offer: { most: 60 } } }], [{ 'loan.bad': 1 }], { badField: 'loan.bad', limitField: 'offer.line', approve: [], targets: { lineCap: 'offer.most' } }).bads, 1, 'a column with a dot in its name');
});

// line factor f in percent: a higher one gives a higher total, and above 100 lines pass the cap
const lines = (f: number): Metrics => ({ ...M(0.5, 0.02), totalLimit: f * 1000, overLimit: Math.max(0, f - 100) });
const bestOf = async (targets: any, o: Partial<Param> = {}, budget = 100) => { const s = await search([P({ current: 80, min: 50, max: 150, step: 10, ...o })], { objective: 'limit', ...targets }, budget, async v => lines(v[0])); return [...s.points].sort((a, b) => b.score - a.score)[0]; };
test('a candidate with one line over the cap, or a total above the most, does not meet the targets', async () => {
  const cap = await bestOf({ lineCap: 'most' }); assert.deepEqual([cap.values[0], cap.feasible], [100, true]);
  const total = await bestOf({ maxTotalLimit: 75_000 }); assert.deepEqual([total.values[0], total.feasible], [70, true]);
  assert.equal((await bestOf({ maxTotalLimit: null, lineCap: null }, { max: 100 })).values[0], 100);
  const none = await bestOf({ lineCap: 'most' }, { min: 110 }); assert.deepEqual([none.values[0], none.feasible], [110, false], 'nothing fits: the nearest comes first');
});

test('a made-up large data set is read, up to a cap; stored rows as before', async () => {
  reset(); const ds = (id: string, rowCount: number, o: any = {}) => db('dataset').push({ id, projectId: 'p1', slug: id, name: id, activeSnapshotId: `sn-${id}`, rowCount, ...o });
  const made = (id: string, n: number) => { ds(id, n); db('datasetSnapshot').push({ id: `sn-${id}`, datasetId: id, rowCount: n, qualityReport: { virtual: true, spread: 0.1, seed: 7, seeds: [{ score: 700, bad_flag: 0 }, { score: 600, bad_flag: 1 }] } }); };
  made('big', 5_000_000); made('few', 30);
  const five = await loadRows('p1', 'big', 5); assert.equal(five.length, 5); assert.ok(five.every(r => r.score > 500 && [0, 1].includes(r.bad_flag)));
  const all = await loadRows('p1', 'big'); assert.equal(all.length, 20_000); assert.deepEqual(all.slice(0, 5), five, 'the same rows every time');
  assert.equal((await loadRows('p1', 'few')).length, 30);
  ds('kept', 3); [1, 2, 3].forEach((n, idx) => db('datasetRow').push({ id: `r${n}`, snapshotId: 'sn-kept', idx, data: { input: { score: n }, bad_flag: 0 } }));
  assert.deepEqual(await loadRows('p1', 'kept', 2), [{ score: 1, bad_flag: 0 }, { score: 2, bad_flag: 0 }]); assert.equal((await loadRows('p1', 'kept')).length, 3);
  ds('none', 0); await assert.rejects(loadRows('p1', 'none'), /no rows/);
});

test('a limit on lines needs the field that holds the line', async () => {
  reset(); const ann = person('ann'); const go = (targets: any) => start('p1', 'S', { topicId: 't1', dataset: 'd', badField: 'bad', approve: [], params: [P({ min: 1, max: 2 })], targets: { objective: 'approval', ...targets } }, ann);
  await assert.rejects(go({ lineCap: 'most' }), /which field of the answer/); await assert.rejects(go({ maxTotalLimit: 100 }), /which field of the answer/); await assert.rejects(go({ maxTotalLimit: 'much' }), /must be a number/);
});
