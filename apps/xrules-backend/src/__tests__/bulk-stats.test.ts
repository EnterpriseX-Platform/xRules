// npx tsx --test src/__tests__/bulk-stats.test.ts
// What a finished run over past rows says about who turned bad.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { compare, summarize } from '../platform/bulk.js';

Object.defineProperty(prisma, '$queryRawUnsafe', { value: async () => [], configurable: true });   // no database is reached
beforeEach(() => { reset(); db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', product: null, deletedAt: null, settings: {} }); });
const rows = (xs: any[], runId = 'b1') => xs.forEach((x, i) => db('bulkRunRow').push({ id: `${runId}-${i}`, runId, idx: i, input: x.input, output: x.output ?? null, status: x.status ?? 'PASSED' }));
const run = (o: any = {}) => ({ id: 'b1', targetType: 'topic', targetId: 't1', source: { kind: 'rows' }, ...o });
const past = [
  { input: { score: 700, bad_flag: 0 }, output: { outcome: 'Approve', FinalScore: 710 } }, { input: { score: 680, bad_flag: 'no' }, output: { outcome: 'Approve', FinalScore: 690 } },
  { input: { score: 640, bad_flag: 1 }, output: { outcome: 'Approve', FinalScore: 640 } }, { input: { score: 500, bad_flag: 'Yes' }, output: { outcome: 'Decline', FinalScore: 510 } },
];
const profile = (o: any = {}) => db('decisionMonitorProfile').push({ id: 'm1', topicId: 't1', projectId: 'p1', scoreField: 'FinalScore', approveOutcomes: ['Approve'], keyFields: [], cuts: {}, expectedBad: { overall: 0.3 }, ...o });

test('the column is found by its name, the score and the expected bad rate come from monitoring', async () => {
  profile(); rows(past); const { stats: s } = await summarize(run()) as any;
  assert.deepEqual([s.badField, s.scoreField, s.known, s.bads, s.approved, s.badApproved, s.scored], ['bad_flag', 'FinalScore', 4, 2, 3, 1, 4]); assert.deepEqual([s.ks, s.auc, s.gini], [1, 1, 1]);
  assert.equal(s.expected, 0.3); assert.equal(s.gap, 0.033333);
});
test('an unknown word, a blank and a row that ended with an error count for nothing', async () => {
  profile({ expectedBad: null }); rows([...past, { input: { bad_flag: null }, output: { outcome: 'Approve' } }, { input: { bad_flag: 1 }, status: 'ERROR' }]); let s: any = (await summarize(run())).stats;
  assert.deepEqual([s.known, s.expected, s.gap], [4, null, null]);
  // named by the person who started the run, a column may hold other words too
  db('bulkRunRow').at(-1).status = 'PASSED'; db('bulkRunRow').forEach((r, i) => { r.input = { after: { status: i === 0 ? 'pending' : i % 2 ? 'defaulted' : 'paid' } }; }); assert.equal('stats' in await summarize(run()), false, 'no name that says it');
  s = (await summarize(run({ source: { stats: { bad: 'after.status', score: ' ' } } }))).stats; assert.deepEqual([s.badField, s.known, s.bads], ['after.status', 5, 3]);
});
test('without a profile the usual words for yes count, and without a score there is no KS', async () => {
  rows(past.map(x => ({ ...x, output: { decision: 1, outcome: x.output.outcome === 'Approve' ? 'Accepted' : 'Refused' } }))); const s: any = (await summarize(run())).stats;
  assert.deepEqual([s.scoreField, s.approved, s.scored, s.ks, s.gini], [null, 3, 0, null, null]);
  const f: any = (await summarize(run({ targetType: 'decision_flow', targetId: 'f1', source: { stats: { score: 'score' } } }))).stats; assert.deepEqual([f.scoreField, f.scored, f.ks], ['score', 4, 1], 'a score the rows bring themselves');
});
test('rows that do not tell who turned bad give the findings only, and two runs are held beside each other where both do', async () => {
  rows([{ input: { a: 1 }, output: { findings: [{ ruleCode: 'R1', severity: 'ERROR' }] }, status: 'FAILED' }]); assert.deepEqual(await summarize(run()), { byRule: { R1: { ERROR: 1 } } });
  const ann = person('ann', 'ADMIN'); const keep = (id: string, summary: any) => db('bulkRun').push({ id, projectId: 'p1', targetType: 'topic', targetId: 't1', source: { kind: 'rows' }, status: 'COMPLETED', createdBy: ann.email, summary });
  keep('now', { byRule: {}, stats: { badRateApproved: 0.05 } }); keep('before', { byRule: {}, stats: { badRateApproved: 0.03 } }); keep('old', { byRule: {} });
  assert.equal((await compare('now', 'before', ann)).stats!.badRateGap, 0.02); assert.equal((await compare('now', 'old', ann)).stats, null);
});
