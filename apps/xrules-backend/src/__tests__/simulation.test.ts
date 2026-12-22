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
