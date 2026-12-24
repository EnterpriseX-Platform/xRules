// npx tsx --test src/components/simulation/figures.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impactOf, lossGiven } from './figures';

const live = { label: 'Live', approvalRate: 0.375, approved: 3, totalLine: 410000, avgLine: 136666.7, revenue: 69400, expectedLoss: 8842.5, profit: 60557.5, noRate: 0, noRisk: 0 };
const draft = { label: 'Draft', approvalRate: 0.5, approved: 4, totalLine: 430000, avgLine: 107500, revenue: 74400, expectedLoss: 11542.5, profit: 62857.5, noRate: 0, noRisk: 0 };
const run = (o: any = {}, versions: any[] = [live, draft]) => ({ lineField: 'approved_line', rateField: 'interest_rate', riskField: 'probability_of_default', lgd: 0.75, summary: { versions }, ...o });
const cells = (r: any, label: string) => impactOf(r).rows.find(x => x.label === label)?.cells;

test('each version stands beside the first with its change', () => {
  assert.deepEqual(impactOf(run()).head, ['Live', 'Draft', 'Change']);
  assert.deepEqual(cells(run(), 'Approval rate'), ['37.5%', '50.0%', '+12.5 pts']); assert.deepEqual(cells(run(), 'Average limit'), ['136,667', '107,500', '−29,167']);
  assert.deepEqual(cells(run(), 'Interest revenue a year'), ['69,400', '74,400', '+5,000']); assert.deepEqual(cells(run(), 'Expected loss at 75% loss given default')?.[2], '+2,700'); assert.deepEqual(cells(run(), 'Profit')?.[2], '+2,300');
  assert.deepEqual(impactOf(run({}, [live, draft, { ...draft, label: 'Baseline' }])).head, ['Live', 'Draft', 'Change', 'Baseline', 'Change']);
  assert.deepEqual([impactOf(run({}, [live])).head, cells(run({}, [live]), 'Approved')], [['Live'], ['3']]);
});
test('only what the run measured has a row; a figure that is not known is a dash', () => {
  const labels = (r: any) => impactOf(r).rows.map(x => x.label);
  assert.deepEqual(labels(run({ rateField: null, riskField: null })), ['Approval rate', 'Approved', 'Total limit', 'Average limit']); assert.deepEqual(labels(run({ lineField: null })), ['Approval rate', 'Approved']);
  // a run of before: no rate, the whole limit is lost
  assert.deepEqual(labels(run({ rateField: undefined, lgd: undefined })), ['Approval rate', 'Approved', 'Total limit', 'Average limit', 'Expected loss']);
  const gone = { ...draft, revenue: null, profit: null, noRate: 4 }; assert.deepEqual(cells(run({}, [live, gone]), 'Profit'), ['60,558', '—', '']); assert.deepEqual(cells(run({}, [live, gone]), 'Approved, not counted in revenue'), ['0', '4', '+4']);
  assert.deepEqual(impactOf({ summary: null }).head, []);
});
test('broken limits: a row for each limit of the run, and the decisions a limit changed only when there are any', () => {
  const summary = { limits: [{ id: 'l1', name: 'Highest line' }, { id: 'l2', name: 'Age' }], versions: [{ ...live, limits: { l1: 3 }, turned: 0 }, { ...draft, limits: { l1: 1 }, turned: 2 }] };
  assert.deepEqual(cells(run({ summary }), 'Broke limit "Highest line"'), ['3', '1', '−2']); assert.deepEqual(cells(run({ summary }), 'Broke limit "Age"'), ['0', '0', '0']); assert.deepEqual(cells(run({ summary }), 'Changed by a limit'), ['0', '2', '+2']);
  assert.equal(cells(run(), 'Changed by a limit'), undefined);
});
test('manual review: the share, and what it is on a usual day beside the capacity where the run knows it', () => {
  const of = (a: any, b: any) => run({}, [{ ...live, review: a }, { ...draft, review: b }]);
  const r = of({ share: 0.2, perDay: 100, over: 0 }, { share: 0.25, perDay: 125, over: 5 });
  assert.deepEqual([cells(r, 'Manual review'), cells(r, 'Manual reviews a day'), cells(r, 'Over the daily capacity')], [['20.0%', '25.0%', '+5.0 pts'], ['100', '125', '+25'], ['0', '5', '+5']]);
  const bare = of({ share: 0.2, perDay: null, over: null }, { share: 0.2, perDay: null, over: null }); assert.deepEqual([cells(bare, 'Manual review'), cells(bare, 'Manual reviews a day'), cells(bare, 'Over the daily capacity')], [['20.0%', '20.0%', '0'], undefined, undefined]);
  assert.equal(cells(run(), 'Manual review'), undefined);
});
test('loss given default is typed in percent', () => {
  assert.deepEqual(['75', ' 0.5 ', '0', '100', ''].map(lossGiven), [0.75, 0.005, 0, 1, null]); assert.deepEqual(['-1', '101', 'most'].map(lossGiven), [undefined, undefined, undefined]);
});
