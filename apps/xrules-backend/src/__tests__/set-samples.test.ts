// npx tsx --test src/__tests__/set-samples.test.ts
// A sample of a data set or of an uploaded file as a data set of its own: which rows, and what it says of them when they are decisions.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { makeSet, scaleSet } from '../platform/decision-sets.js';
import { sampleSet } from '../platform/set-samples.js';
import { assertViewItem } from '../services/view.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const refused = (p: Promise<any>, code: number, why?: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); if (why) assert.match(e.message, why); return true; });
function dataset(id: string, rows: any[], o: any = {}) {
  db('dataset').push({ id, projectId: 'p1', slug: id, name: `Set ${id}`, activeSnapshotId: `sn-${id}`, rowCount: rows.length, keyFields: ['no'], piiFields: [], retention: 30, origin: null, createdAt: new Date(), ...o }); db('datasetSnapshot').push({ id: `sn-${id}`, datasetId: id, status: 'ACTIVE', rowCount: rows.length });
  rows.forEach((data, idx) => db('datasetRow').push({ id: `${id}-${idx}`, snapshotId: `sn-${id}`, idx, key: String(data.no), data }));
}
const file = (csv: string, o: any = {}) => db('simFile').push({ id: 'f1', projectId: 'p1', name: 'past.csv', format: 'csv', status: 'READY', bytes: Buffer.from(csv), rows: 1, createdBy: 'ann@x', ...o });
const segment = (id: string, rules: any[]) => db('segment').push({ id, projectId: 'p1', name: `Segment ${id}`, rules, deletedAt: null });
const list = (n: number) => Array.from({ length: n }, (_, i) => ({ no: i, amount: i * 10 }));
const rowsOf = (id: string) => db('datasetRow').filter(r => r.snapshotId === db('dataset').find(d => d.id === id).activeSnapshotId);
let ann: any; const ask = (o: any = {}) => ({ projectId: 'p1', name: 'Sample', dataset: 'past', ...o });
beforeEach(() => { reset(); ann = person('ann'); segment('large', [{ field: 'amount', op: 'gte', value: 100 }]); });

test('the first rows, or any of them: the same seed takes the same, in the order of the source', async () => {
  dataset('past', list(50)); const first = await sampleSet(ask({ rows: 3 }), ann); assert.deepEqual([first.rows, first.slug, first.more], [3, 'sample', true]); assert.deepEqual(rowsOf(first.id).map(r => [r.idx, r.key, r.data.no]), [[0, '0', 0], [1, '1', 1], [2, '2', 2]]);
  const pick = async (seed: number) => { const r = await sampleSet(ask({ rows: 10, pick: 'random', seed }), ann); assert.deepEqual([r.rows, r.found, r.more], [10, 50, false]); return rowsOf(r.id).map(x => x.data.no); };
  const [one, again, two] = [await pick(1), await pick(1), await pick(2)]; assert.deepEqual(one, again); assert.notDeepEqual(one, two); assert.deepEqual(one, [...one].sort((a, b) => a - b));
  const ds = db('dataset').find(d => d.id === first.id); assert.deepEqual([ds.rowCount, ds.keyFields, ds.createdBy, ds.origin.kind, ds.origin.datasetId], [3, ['no'], 'ann@x', 'dataset', 'past']); assert.doesNotMatch(JSON.stringify(ds.origin), /Set past/, 'who reads the sample may not see the other one');
  const log = db('auditLog').filter(a => a.action === 'dataset.sample'); assert.deepEqual([log.length, log[0].details.from, log[0].details.rows], [4, 'Set past', 3]);
});
test('of a segment, from a data set and from a file', async () => {
  dataset('past', list(50)); const r = await sampleSet(ask({ segment: 'large', rows: 5 }), ann); assert.deepEqual(rowsOf(r.id).map(x => x.data.no), [10, 11, 12, 13, 14]); assert.deepEqual(db('dataset').find(d => d.id === r.id).origin.segment, { id: 'large', name: 'Segment large' });
  file('no,amount\n1,99\n2,100\n3,2500\n'); const f = await sampleSet(ask({ dataset: undefined, fileId: 'f1', segment: 'large' }), ann); assert.deepEqual([f.rows, f.found, f.looked, f.slug], [2, 2, 3, 'sample-1']); assert.deepEqual(rowsOf(f.id).map(x => x.data), [{ no: '2', amount: '100' }, { no: '3', amount: '2500' }]);
  assert.deepEqual([db('dataset').find(d => d.id === f.id).origin.kind, db('dataset').find(d => d.id === f.id).origin.file], ['file', 'past.csv']);
});
test('what cannot be sampled is refused and leaves nothing', async () => {
  dataset('past', list(5)); dataset('empty', []); file('no\n1\n', { status: 'UPLOADING' }); segment('none', [{ field: 'amount', op: 'gt', value: 9999 }]); const had = db('dataset').length, vic = person('vic', 'VIEWER');
  for (const [o, code, why] of [[{ name: ' ' }, 400, /Name/], [{ dataset: '' }, 400, /Choose the data set or the file/], [{ fileId: 'f1' }, 400, /Choose the data set or the file/], [{ pick: 'best' }, 400, /first or random/], [{ rows: 20_001 }, 400, /20,000/], [{ rows: 0 }, 400, /Rows/], [{ seed: 1.5 }, 400, /seed/],
    [{ dataset: 'nothing' }, 404, /Data Set/], [{ dataset: undefined, fileId: 'x' }, 404, /File/], [{ dataset: undefined, fileId: 'f1' }, 400, /not complete/], [{ segment: 'x' }, 404, /Segment/], [{ segment: 'none' }, 400, /No row matches/], [{ dataset: 'empty' }, 400, /no rows/]] as const) await refused(sampleSet(ask(o), ann), code, why);
  await refused(sampleSet(ask(), vic), 403); assert.equal(db('dataset').length, had);
  const rows = prisma.datasetRow as any, was = rows.createMany; rows.createMany = async () => { throw new Error('disk full'); }; try { await assert.rejects(sampleSet(ask(), ann), /disk full/); } finally { rows.createMany = was; } assert.equal(db('dataset').length, had);
});
test('a segment on personal data is not a way to find one person', async () => {
  dataset('past', Array.from({ length: 60 }, (_, no) => ({ no, email: no < 25 ? 'a@x' : no === 30 ? 'c@x' : 'b@x' }))); segment('one', [{ field: 'email', op: 'eq', value: 'c@x' }]); segment('zero', [{ field: 'email', op: 'eq', value: 'z@x' }]); segment('but', [{ field: 'email', op: 'ne', value: 'c@x' }]); segment('many', [{ field: 'email', op: 'eq', value: 'a@x' }]);
  const plain = person('plain'), seer = person('seer'), rights = { data: ['view', 'edit'] }; setTeams([{ name: 'Data', members: ['plain'], rights: rights as any }, { name: 'Credit', members: ['seer'], rights: { data: ['view', 'edit', 'pii'] } as any }], { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] });
  for (const s of ['one', 'zero', 'but']) await refused(sampleSet(ask({ segment: s, rows: 5 }), plain), 403, /fewer than 20 rows/); assert.equal((await sampleSet(ask({ segment: 'many', rows: 5 }), plain)).found, 25); assert.equal((await sampleSet(ask({ segment: 'one' }), seer)).rows, 1);
});

// ---------------------------------------------------------------- decisions
const day = (n: number) => new Date(Date.UTC(2025, 2, n, 9)); const decided = (id: string, at: Date, Score: number) => db('execution').push({ id, projectId: 'p1', ruleId: null, flowId: null, targetType: 'topic', status: 'SUCCESS', lineage: { topicId: 't1' }, createdAt: at, input: { Score }, output: { outcome: 'Approve' } });
async function march() {
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [{ name: 'Decide', items: ['r1'] }], settings: {}, deletedAt: null, product: null, tags: [] });
  db('rule').push({ id: 'r1', slug: 'r1', alias: null, projectId: 'p1', topicId: 't1', name: 'Decide', type: 'FORMULA', status: 'PUBLISHED', version: 1, definition: { lines: [{ name: 'Approved', expr: 'Score >= 600' }] }, enabled: true, deletedAt: null, tags: [] }); for (let i = 1; i <= 6; i++) decided(`e${i}`, day(i), i * 100);
  segment('high', [{ field: 'Score', op: 'gte', value: 400 }]); return makeSet({ topicId: 't1', name: 'March', from: '2025-03-01', to: '2025-03-31' }, ann);
}
test('a sample of decisions is one of them: their keys and answers, their days, closed to the same people', async () => {
  const { slug } = await march(); const r = await sampleSet(ask({ dataset: slug, segment: 'high', rows: 2 }), ann); const ds = db('dataset').find(d => d.id === r.id);
  assert.deepEqual(rowsOf(r.id).map(x => [x.idx, x.key.split('|')[1], x.answer.outcome]), [[0, 'e6', 'Approve'], [1, 'e5', 'Approve']]); assert.deepEqual([ds.origin.kind, ds.origin.topicId, ds.origin.snapshotId, ds.origin.oldest, ds.origin.newest], ['decisions', 't1', ds.activeSnapshotId, day(5).toISOString(), day(6).toISOString()]);
  const dk = person('dk'); setTeams([{ name: 'Data', members: ['dk'], rights: { products: ['view'], data: ['view', 'edit'] } as any }], { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] });
  await refused(assertViewItem('dataset', r.id, dk), 403); await refused(sampleSet(ask({ dataset: slug }), dk), 403);
});
test('a sample of rows made up from decisions says of which time, and nothing is kept of a decision that is deleted meanwhile', async () => {
  const { slug } = await march(); await scaleSet({ projectId: 'p1', name: 'Big', rows: 100, fromDataset: slug }, ann); const big = db('dataset').find(d => d.slug === 'big');
  const r = await sampleSet(ask({ dataset: 'big', rows: 10 }), ann), ds = db('dataset').find(d => d.id === r.id); assert.equal(r.rows, 10); assert.equal(ds.origin.kind, 'made'); assert.deepEqual(ds.origin.made, { [ds.activeSnapshotId]: { topics: ['t1'], oldest: day(1).toISOString(), newest: day(6).toISOString() } });
  const rows = prisma.datasetRow as any, was = rows.createMany, had = db('dataset').length; const lose = async (from: string, act: () => any) => { rows.createMany = async (x: any) => { await act(); return was(x); }; try { await refused(sampleSet(ask({ dataset: from }), ann), 409, /deleted while/); } finally { rows.createMany = was; } assert.equal(db('dataset').length, had); };
  await lose(slug, () => prisma.execution.deleteMany({ where: { id: 'e3' } })); await lose('big', () => { const all = db('datasetSnapshot'); all.splice(all.findIndex(x => x.id === big.activeSnapshotId), 1); });
});
