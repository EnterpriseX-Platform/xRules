// npx tsx --test src/__tests__/simulation.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateSlice, emptyAgg, mergeAgg, summarise, maskRow, bandOf, type SimSpec } from '../platform/sim-agg.js';

// two toy versions: A approves score >= 600, B approves score >= 650; line = income * 3; pd from the row
const version = (cut: number) => ({ decide: async (i: any) => ({ output: i.score >= cut ? { outcome: 'Approve', reason: null, reasons: [], line: i.income * 3 } : { outcome: 'Decline', reason: 'R01', reasons: ['R01'], line: null } }) });
const spec: SimSpec = { topicId: 't', overridesA: {}, overridesB: {}, approve: ['Approve'], lineField: 'line', riskField: 'pd', segments: [{ field: 'score', bands: [600, 650] }, { field: 'region' }], mask: ['customer'], samplesPerSlice: 5 };
const rows = Array.from({ length: 1000 }, (_, k) => ({ score: 500 + (k % 250), income: 10000 + k, pd: 0.02, region: k % 2 ? 'North' : 'South', customer: `C${k}`, name: 'Someone' }));

test('A vs B totals match a recount by hand', async () => {
  const half1 = await aggregateSlice(spec, version(600), version(650), rows.slice(0, 400), 0);
  const half2 = await aggregateSlice(spec, version(600), version(650), rows.slice(400), 400);
  const g = mergeAgg(mergeAgg(emptyAgg(), half1.agg), half2.agg);
  const s = summarise(g, true); const A = s.versions[0], B = s.versions[1];
  const aOk = rows.filter(r => r.score >= 600); const bOk = rows.filter(r => r.score >= 650);
  assert.equal(s.rows, 1000);
  assert.equal(A.approved, aOk.length); assert.equal(B.approved, bOk.length);
  assert.equal(A.avgLine, aOk.reduce((x, r) => x + r.income * 3, 0) / aOk.length);
  assert.ok(Math.abs(B.expectedLoss! - bOk.reduce((x, r) => x + r.income * 3 * 0.02, 0)) < 1e-6);
  assert.equal(s.swaps[0].approvedToDeclined, rows.filter(r => r.score >= 600 && r.score < 650).length);
  assert.equal(s.swaps[0].declinedToApproved, 0);
  const band = s.segments.find(x => x.field === 'score')!.rows;
  assert.deepEqual(band.map(b => b.value), ['< 600', '600 to < 650', '≥ 650']);
  assert.equal(band[1].rates[0], 1); assert.equal(band[1].rates[1], 0);
  assert.equal(s.reasons.find(r => r.code === 'R01')!.raised[1], rows.length - bOk.length);
});

// the same rows and totals as in sim/agg.rs of the engine
const priced = [
  { __recorded: { outcome: 'Approve', line: 100000, rate: 16, pd: 0.02 } },
  { __recorded: { outcome: 'Approve', line: 50000, pd: 0.1 } },
  { __recorded: { outcome: 'Decline', line: 70000, rate: 20, pd: 0.5 } },
  { __recorded: { outcome: 'Approve', rate: 20, pd: 0.5 } },
  { rate: '0.25', __recorded: { outcome: 'Approve', line: 20000, pd: 5 } },
];
const recorded = { decide: async (i: any) => ({ output: i.__recorded }) };
const money: SimSpec = { topicId: 't', overridesA: {}, overridesB: {}, approve: ['Approve'], lineField: 'line', rateField: 'rate', riskField: 'pd', segments: [{ field: 'rate' }], mask: [], samplesPerSlice: 5 };
const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-6, `${a} is not ${b}`);

test('revenue, expected loss and profit of the approved rows match a recount by hand', async () => {
  const { agg } = await aggregateSlice(money, recorded, recorded, priced, 0); const g = mergeAgg(mergeAgg(emptyAgg(), agg), agg); const v = g.v[0];
  assert.deepEqual([v.approved, v.lineN, v.revN, v.elN], [8, 6, 4, 6]); near(v.line, 340000); near(v.rev, 42000); near(v.el, 16000);
  const s = summarise(g, true, true, 0.75).versions[0];
  near(s.revenue, 42000); near(s.expectedLoss, 12000); near(s.profit, 30000); near(s.lossRate, 12000 / 340000);
  assert.deepEqual([s.noRate, s.noRisk], [4, 2], 'approved rows that are in neither figure are counted');
  near(summarise(g, true, true, 0.75).segments[0].rows.reduce((x, r) => x + (r.losses[0] || 0), 0), 12000);
});

test('without an interest rate and a loss given default the figures are those of before', async () => {
  const { agg } = await aggregateSlice({ ...money, rateField: undefined }, recorded, recorded, priced, 0); const s = summarise(agg, true).versions[0];
  near(s.expectedLoss, 8000); assert.deepEqual([s.revenue, s.profit, s.noRate], [null, null, 0]);
  const none = summarise(agg, false).versions[0]; assert.deepEqual([none.expectedLoss, none.lossRate, none.noRisk], [null, null, 0]);
});

test('a part kept before revenue was counted adds up with the others', async () => {
  const { agg } = await aggregateSlice(money, recorded, recorded, priced, 0); const old = JSON.parse(JSON.stringify(agg)); for (const v of old.v) { delete v.rev; delete v.revN; }
  const g = mergeAgg(mergeAgg(emptyAgg(), old), agg); near(g.v[1].rev, 21000); assert.equal(g.v[1].revN, 2); near(g.v[1].el, 16000);
  const s = summarise(mergeAgg(emptyAgg(), old), true, true).versions[0]; assert.deepEqual([s.revenue, s.profit, s.noRate], [null, null, 4], 'not known, and no zero');
});

test('a version that approves nobody earns and loses nothing', async () => {
  const { agg } = await aggregateSlice(money, recorded, { decide: async () => ({ output: { outcome: 'Decline' } }) }, priced, 0); const s = summarise(agg, true, true, 0.75).versions[1];
  assert.deepEqual([s.approved, s.revenue, s.expectedLoss, s.profit], [0, 0, 0, 0]);
});

test('loss given default is a share or a percentage, and nothing else', async () => {
  const { lossShare } = await import('../platform/simulation.js');
  assert.deepEqual([undefined, null, '', 0, 0.75, 75, '75', 1, 100].map(lossShare), [1, 1, 1, 0, 0.75, 0.75, 0.75, 1, 1]);
  for (const v of [-1, 101, 'most', NaN, {}, true]) assert.throws(() => lossShare(v), /from 0 to 100/);
});

test('broken limits are counted per version, and a part kept before they were counted adds up with the others', async () => {
  const trace = (turned?: string) => [{ id: 'limits', limits: [{ id: 'a' }, { id: 'b' }], ...(turned && { turned }) }]; const over = (i: any) => i.score >= 700;
  const A = { decide: async (i: any) => ({ output: { outcome: 'Approve' }, trace: over(i) ? trace('b') : [] }) }, B = { decide: async (i: any) => { if (i.score < 600) throw new Error('no'); return { output: { outcome: 'Approve' }, trace: over(i) ? trace() : undefined }; } };
  const { agg } = await aggregateSlice(spec, A, B, rows, 0); const n = rows.filter(over).length; const old = JSON.parse(JSON.stringify(agg)); for (const v of old.v) { delete v.limits; delete v.turned; }
  const [a, b] = summarise(mergeAgg(mergeAgg(emptyAgg(), agg), old), true).versions; assert.deepEqual([a.limits, a.turned], [{ a: n, b: n }, n]); assert.deepEqual([b.limits, b.turned], [{ a: n, b: n }, 0]);
});

// the same rows and totals as in sim/agg.rs of the engine
test('a segment of the project counts its rows and the others', async () => {
  const row = (amount: any, __recorded: any) => ({ amount, __recorded }); const list = [row(5000, { outcome: 'Approve', line: 100, pd: 0.1 }), row('1000', { outcome: 'Decline', line: 900 }), row(10, { outcome: 'Approve', line: 50, pd: 0.2 })];
  const named = [{ id: 's1', name: 'Large', rules: [{ field: 'amount', op: 'gte' as const, value: 1000 }] }, { id: 's2', name: 'None', rules: [{ field: 'amount', op: 'empty' as const }] }];
  const { agg } = await aggregateSlice({ ...money, rateField: null, segments: [], named }, recorded, recorded, list, 0); const g = mergeAgg(mergeAgg(emptyAgg(), agg), agg);
  assert.deepEqual(g.seg, { 'segment:s1': { Large: { n: 4, ap: [2, 2], line: [200, 200], el: [20, 20] }, 'All others': { n: 2, ap: [2, 2], line: [100, 100], el: [20, 20] } }, 'segment:s2': { 'All others': { n: 6, ap: [4, 4], line: [300, 300], el: [40, 40] } } });
  assert.deepEqual(summarise(g, true).segments[0].rows.map(r => [r.value, r.n, r.rates]), [['Large', 4, [0.5, 0.5]], ['All others', 2, [1, 1]]]);
});

test('samples are capped per slice and personal fields are masked', async () => {
  const { samples } = await aggregateSlice(spec, version(600), version(650), rows, 0);
  assert.equal(samples.length, 5);
  for (const x of samples) { assert.equal(x.dir, 'ad'); assert.equal(x.input.customer, '••••'); assert.equal(x.input.name, '••••'); assert.equal(typeof x.input.score, 'number'); }
  assert.deepEqual(maskRow({ applicant: { mobile: '0812345678', age: 30 } }, new Set()), { applicant: { mobile: '••••', age: 30 } });
});

test('bands', () => {
  assert.equal(bandOf(5, [10, 20]), '< 10'); assert.equal(bandOf(10, [10, 20]), '10 to < 20'); assert.equal(bandOf(25000, [10, 20000]), '≥ 20,000');
  assert.equal(bandOf(null), '(blank)'); assert.equal(bandOf('Gold'), 'Gold');
});

test('a run that needs the rules engine says so in words, and as 503 when the engine does not answer', async () => {
  const { notStarted } = await import('../platform/simulation.js');
  const away: any = notStarted('A run of one version', 'the rules engine does not answer. Try again in a few minutes');
  assert.equal(away.statusCode, 503); assert.match(away.message, /^A run of one version needs the rules engine, so nothing was started: the rules engine does not answer/);
  assert.equal((notStarted('A comparison of 3 versions', 'Age is a script') as any).statusCode, 400);
});

test('the engine makes the rows of a made-up data set itself and is sent the rows of a stored one', async () => {
  const { db, reset } = await import('./fakes.js'); reset();
  const { enginePage } = await import('../platform/simulation.js');
  db('datasetSnapshot').push({ id: 'made', qualityReport: { virtual: true, seeds: [{ score: 1 }] } }, { id: 'kept', qualityReport: { source: 'template' } });
  for (let i = 0; i < 5; i++) db('datasetRow').push({ id: `r${i}`, snapshotId: 'kept', idx: i, data: { score: 600 + i } });
  assert.deepEqual(await enginePage('made', 0, 100), { from: 0, to: 100 });
  assert.deepEqual(await enginePage('kept', 1, 3), { from: 1, rows: [{ score: 601 }, { score: 602 }] });
  await assert.rejects(enginePage('kept', 10, 20), /no longer there/);
});

test('bands of a number are round and hold every value', async () => {
  const { bandsOf } = await import('../platform/sim-results.js');
  const ages = bandsOf(19, 45, 12); assert.equal(ages.labels[0], '17.5 to < 20'); assert.equal(ages.labels[ages.band(20)], '20 to < 22.5'); assert.equal(ages.labels[ages.band(45)], '45 to < 47.5');
  const money = bandsOf(8000, 325000, 15); assert.equal(money.labels[0], '0 to < 25,000'); assert.equal(money.labels[money.band(325000)], '325,000 to < 350,000');
  assert.deepEqual(bandsOf(7, 7, 12).labels, ['7 to < 8']); assert.equal(bandsOf(0, 0.3, 3).labels[2], '0.2 to < 0.3');
  const cut = bandsOf(100, 200, 10); assert.equal(cut.band(5), 0); assert.equal(cut.band(9999), cut.labels.length - 1);   // beyond the range asked for: the end bands
});
