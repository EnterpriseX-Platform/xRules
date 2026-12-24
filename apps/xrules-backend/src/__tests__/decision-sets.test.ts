// npx tsx --test src/__tests__/decision-sets.test.ts
// Recorded decisions of a product saved as a data set: which ones, what is written of them, and who may make and read it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { makeSet, scaleSet, seenAs } from '../platform/decision-sets.js';
import * as ml from '../platform/ml.js';
import * as sets from '../services/datasets.service.js';
import { listSnapshots } from '../data/datasets-runtime.js';
import dataRoutes from '../routes/data.routes.js';
import { productionReadOnly } from '../modules/index.js';
import { assertViewItem } from '../services/view.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const X = '••••'; const FROM = '2025-03-01T00:00:00Z', TO = '2025-03-31T00:00:00Z';
const day = (n: number, hour = 9) => new Date(Date.UTC(2025, 2, n, hour));
const refused = (p: Promise<any>, code: number, why?: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); if (why) assert.match(e.message, why); return true; });
function product(id = 't1', projectId = 'p1', o: any = {}) {
  db('topic').push({ id, projectId, name: 'Loan', shape: 'steps', stages: [{ name: 'Decide', items: [`r-${id}`] }], settings: {}, deletedAt: null, product: null, tags: [], ...o });
  db('rule').push({ id: `r-${id}`, slug: `r-${id}`, alias: null, projectId, topicId: id, name: 'Decide', type: 'FORMULA', status: 'PUBLISHED', version: 1, definition: { lines: [{ name: 'Approved', expr: 'Score >= 600' }] }, enabled: true, deletedAt: null, tags: [] });
}
const decided = (id: string, at: Date, o: any = {}) => db('execution').push({ id, projectId: 'p1', ruleId: null, flowId: null, targetType: 'topic', status: 'SUCCESS', lineage: { topicId: 't1' }, createdAt: at,
  input: { Score: 700, applicant: { full_name: 'Ann Lee', age: 30 } }, output: { outcome: 'Approve', reason: null, reasons: [], Approved: true, reasonText: 'Thank you Ann Lee', _note: 1 }, ...o });
/** cp keeps data and may see what decisions were made on; dk keeps data and may not; ck may see the decisions and keeps no data. */
function people() {
  const all = Object.fromEntries(['cp', 'dk', 'ck'].map(id => [id, person(id)])) as Record<string, any>;
  setTeams([{ name: 'Credit', members: ['cp'], rights: { products: ['view', 'edit', 'pii'], data: ['view', 'edit'] } as any }, { name: 'Data', members: ['dk'], rights: { products: ['view'], data: ['view', 'edit'], models: ['view', 'edit'] } as any }, { name: 'Checks', members: ['ck'], rights: { products: ['view', 'pii'], data: ['view'] } as any }],
    { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] });
  return all;
}
beforeEach(() => { reset(); product(); });
const ask = (o: any = {}) => ({ topicId: 't1', name: 'March', from: FROM, to: TO, ...o });

test('the outcome and the reason are the ones Explore shows', () => {
  assert.deepEqual([seenAs({ outcome: 'Decline', reason: 'R1' }), seenAs({ outcome: '', reasons: ['R2', 'R3'], passed: false }), seenAs({ body: { outcome: 'Approve', reason: 'R4' } }), seenAs({ passed: true }), seenAs(null), seenAs({ reasons: 'R5' })],
    [{ outcome: 'Decline', reason: 'R1' }, { outcome: 'fail', reason: 'R2' }, { outcome: 'Approve', reason: 'R4' }, { outcome: 'pass', reason: '—' }, { outcome: 'ok', reason: '—' }, { outcome: 'ok', reason: '—' }]);
});

test('the answered calls of the product itself in that time, the newest first, with what was answered beside the request', async () => {
  const ann = person('ann'); decided('a', day(5)); decided('b', day(7), { targetType: 'release' }); decided('late', new Date(TO)); decided('early', new Date('2025-02-28T23:59:59Z'));
  decided('failed', day(6), { status: 'FAILED', output: null }); decided('flow', day(6), { flowId: 'f1', targetType: 'operation' }); decided('other', day(6), { lineage: { topicId: 't2' } }); decided('tried', day(6), { targetType: 'test' }); decided('far', day(6), { projectId: 'x1' });
  const r = await makeSet(ask(), ann); assert.deepEqual([r.rows, r.found, r.more, r.slug, r.hidden, r.kept], [2, 2, false, 'march', ['applicant.full_name'], []]);
  const ds = db('dataset')[0], rows = db('datasetRow'); assert.deepEqual(rows.map(x => [x.idx, x.key]), [[0, '2025-03-07T09:00:00.000Z|b'], [1, '2025-03-05T09:00:00.000Z|a']]);
  assert.deepEqual(rows[1].data, { Score: 700, applicant: { full_name: X, age: 30 }, _decisionDate: '2025-03-05' }); assert.deepEqual(rows[1].answer, { outcome: 'Approve', reason: '—', reasons: [], Approved: true });
  assert.equal(ds.activeSnapshotId, db('datasetSnapshot')[0].id); assert.deepEqual([ds.rowCount, ds.createdBy, db('datasetSnapshot')[0].status, db('datasetSnapshot')[0].rowCount], [2, 'ann@x', 'ACTIVE', 2]);
  assert.deepEqual([ds.origin.kind, ds.origin.topicId, ds.origin.oldest, ds.origin.newest, ds.origin.snapshotId], ['decisions', 't1', day(5).toISOString(), day(7).toISOString(), ds.activeSnapshotId]);
  const [e] = db('auditLog').filter(x => x.action === 'dataset.from_decisions'); assert.deepEqual([e.userId, e.resourceId, e.details.rows, e.details.topicId], ['ann', ds.id, 2, 't1']); assert.doesNotMatch(JSON.stringify([e, ds]), /Ann Lee|Score/);
});

test('by outcome and by reason; nothing that fits makes nothing', async () => {
  const ann = person('ann'); decided('a', day(5)); decided('b', day(6), { output: { outcome: 'Decline', reason: 'R1', reasons: ['R1'] } }); decided('c', day(7), { output: { outcome: 'Decline', reason: 'R2', reasons: ['R2'] } });
  const keys = async (o: any) => { const r = await makeSet(ask(o), ann); return db('datasetRow').filter(x => x.snapshotId === db('dataset').find(d => d.id === r.id).activeSnapshotId).map(x => x.key.split('|')[1]); };
  assert.deepEqual([await keys({ outcomes: ['Decline'] }), await keys({ outcomes: ['Decline', 'Approve'], reasons: ['R1', '—'] }), await keys({ reasons: 'R2' })], [['c', 'b'], ['b', 'a'], ['c']]);
  const had = db('dataset').length; await refused(makeSet(ask({ outcomes: ['Refer'] }), ann), 400, /No decision matches/); assert.equal(db('dataset').length, had);
});

test('the latest so many, or any of them: the same seed takes the same', async () => {
  const ann = person('ann'); for (let i = 1; i <= 20; i++) decided(`e${i}`, day(i));
  const latest = await makeSet(ask({ rows: 3 }), ann); assert.deepEqual([latest.rows, latest.found], [3, 20]); assert.deepEqual(db('datasetRow').map(x => x.key.split('|')[1]), ['e20', 'e19', 'e18']);
  const pick = async (seed: number) => { db('datasetRow').length = 0; await makeSet(ask({ rows: 6, pick: 'random', seed }), ann); return db('datasetRow').map(x => x.key); };
  const [one, again, two] = [await pick(1), await pick(1), await pick(2)]; assert.equal(one.length, 6); assert.deepEqual(one, again); assert.notDeepEqual(one, two); assert.deepEqual(one, [...one].sort().reverse(), 'the newest first');
  for (const [o, why] of [[{ rows: 0 }, /Rows must be/], [{ rows: 20_001 }, /20,000/], [{ pick: 'best' }, /latest or random/], [{ name: ' ' }, /Name/], [{ from: '2020-01-01' }, /366 days/], [{ from: TO, to: FROM }, /time range/]] as const) await refused(makeSet(ask(o), ann), 400, why);
});

test('a name that is taken gets a data set of its own; a write that fails leaves none', async () => {
  const ann = person('ann'); decided('a', day(5)); db('dataset').push({ id: 'd0', projectId: 'p1', slug: 'march', name: 'March', rowCount: 9 });
  assert.equal((await makeSet(ask(), ann)).slug, 'march-1'); assert.equal(db('dataset')[0].rowCount, 9); assert.equal(db('dataset').length, 2);
  const rows = prisma.datasetRow as any, was = rows.createMany; rows.createMany = async () => { throw new Error('disk full'); };
  try { await assert.rejects(makeSet(ask(), ann), /disk full/); } finally { rows.createMany = was; } assert.equal(db('dataset').length, 2);
});

test('before its first row is written it says where they are and of which days; a decision that is deleted meanwhile is not kept', async () => {
  const ann = person('ann'); decided('a', day(5)); decided('b', day(7)); const rows = prisma.datasetRow as any, was = rows.createMany; let said: any, gone = '';
  rows.createMany = async (x: any) => { said = structuredClone(db('dataset').at(-1).origin); const r = await was(x); if (gone) await prisma.execution.deleteMany({ where: { id: gone } }); return r; };
  try {
    await makeSet(ask(), ann); assert.deepEqual([said.snapshotId, said.oldest, said.newest], [db('datasetSnapshot')[0].id, day(5).toISOString(), day(7).toISOString()]);
    gone = 'a'; await refused(makeSet(ask({ name: 'Again' }), ann), 409, /deleted while/); assert.deepEqual(db('dataset').map(d => d.slug), ['march']);
  } finally { rows.createMany = was; }
});

test('making one asks for the data, the product and the right to see what decisions were made on', async () => {
  const p = people(); decided('a', day(5)); await makeSet(ask(), p.cp); const vic = person('vic', 'VIEWER');
  await refused(makeSet(ask(), p.dk), 403, /may not see the data/); await refused(makeSet(ask(), p.ck), 403); await refused(makeSet(ask(), vic), 403); await refused(makeSet(ask({ topicId: 'none' }), p.cp), 404);
  product('t9', 'x1'); await refused(makeSet(ask({ topicId: 't9' }), p.cp), 404);
  // a member of both organizations, with the first one open
  db('workspaceMember').push({ id: 'm2', workspaceId: 'ws2', userId: 'cp', role: 'OWNER', createdAt: new Date() }); await refused(makeSet(ask({ topicId: 't9' }), p.cp), 404); assert.equal(db('dataset').length, 1);
});

test('its rows are read by who may read the decisions, wherever a data set is read; other data sets stay as they were', async () => {
  const p = people(); decided('a', day(5)); const { id } = await makeSet(ask(), p.cp); db('dataset').push({ id: 'plain', projectId: 'p1', slug: 'plain', name: 'Plain', activeSnapshotId: null, createdAt: new Date(), updatedAt: new Date() });
  await assertViewItem('dataset', id, p.cp); await assertViewItem('dataset', id, p.ck); await refused(assertViewItem('dataset', id, p.dk), 403); await assertViewItem('dataset', 'plain', p.dk);
  const names = async (u: any) => (await sets.list('p1', u)).map(d => d.id).sort(); assert.deepEqual([await names(p.dk), await names(p.cp)], [['plain'], [id, 'plain'].sort()]);
  for (const preview of [true, false]) await refused(ml.prepareDataset(id, { steps: [{ kind: 'drop', column: 'a' }], preview } as any, p.dk), 403); await refused(sets.get(id, p.dk), 403);
});

test('a data set made up from one of decisions, or from their test cases, is closed to the same people', async () => {
  const p = people(); decided('a', day(5)); const { slug } = await makeSet(ask(), p.cp); const open = (id: string, u: any) => assertViewItem('dataset', id, u).then(() => true, () => false);
  await scaleSet({ projectId: 'p1', name: 'Big', rows: 10, fromDataset: slug }, p.cp); const big = db('dataset').find(d => d.slug === 'big');
  assert.deepEqual([big.origin.kind, big.origin.topicId, Object.values(big.origin.made)], ['made', 't1', [{ topics: ['t1'], oldest: day(5).toISOString(), newest: day(5).toISOString() }]]); assert.deepEqual([await open(big.id, p.cp), await open(big.id, p.dk)], [true, false]);
  // a second one of the same name keeps the mark of the first, and the list of the snapshots does not hold the rows they start from
  await scaleSet({ projectId: 'p1', name: 'Big', rows: 20, fromDataset: slug }, p.cp); assert.equal(Object.keys(db('dataset').find(d => d.slug === 'big').origin.made).length, 2);
  const list = await listSnapshots(big.id); assert.equal(list.find(s => s.status === 'ACTIVE')!.qualityReport.rows, 20); assert.doesNotMatch(JSON.stringify(list), /seeds|Score/);
  const use = (dataRoutes as any).stack.find((l: any) => l.route?.path === '/datasets/:id/snapshots/:sid/activate').route.stack.at(-1).handle;
  const uses = async (u: any) => { let out: any; await use({ params: { id: big.id, sid: list[0].id }, user: u }, { status: () => ({ json: (x: any) => { out = x.data; } }) }, (e: any) => { throw e; }); return out.some((s: any) => 'qualityReport' in s); };
  assert.deepEqual([await uses(p.cp), await uses(p.dk)], [true, false], 'who keeps the data and may not read the decisions gets no report');
  db('testCase').push({ id: 'c1', projectId: 'p1', targetType: 'topic', targetId: 't1', input: { Score: 1 }, deletedAt: null }); await scaleSet({ projectId: 'p1', name: 'Plain', rows: 10, fromTopic: 't1' }, p.cp);
  assert.equal(db('dataset').find(d => d.slug === 'plain').origin ?? null, null, 'cases somebody wrote close nothing'); assert.equal(await open(db('dataset').find(d => d.slug === 'plain').id, p.dk), true);
  db('testCase')[0].source = { kind: 'decision', executionId: 'a', at: day(5).toISOString() }; await scaleSet({ projectId: 'p1', name: 'Cases', rows: 10, fromTopic: 't1' }, p.cp); assert.equal(await open(db('dataset').find(d => d.slug === 'cases').id, p.dk), false);
});

test('rows made up from decisions say so before anybody can read them, and are not kept when one of these is deleted meanwhile', async () => {
  const ann = person('ann'); decided('a', day(5)); decided('b', day(6)); const { id, slug } = await makeSet(ask(), ann); const big = () => db('dataset').find(d => d.slug === 'big');
  const snaps = prisma.datasetSnapshot as any, was = { create: snaps.create, updateMany: snaps.updateMany }; let read: any, first = true;
  snaps.updateMany = async (x: any) => { if (first) { first = false; read = structuredClone(big()); } return was.updateMany(x); };                                       // the first step of making it active
  try { await scaleSet({ projectId: 'p1', name: 'Big', rows: 10, fromDataset: slug }, ann); } finally { snaps.updateMany = was.updateMany; }
  // older rows that could not be removed are no reason to take away the new ones, which are in use already
  const all = snaps.findMany; snaps.findMany = async () => { throw new Error('busy'); }; try { await assert.rejects(scaleSet({ projectId: 'p1', name: 'Kept', rows: 10, fromDataset: slug }, ann), /busy/); } finally { snaps.findMany = all; }
  const kept = db('dataset').find(d => d.slug === 'kept'); assert.ok(db('datasetSnapshot').some(x => x.id === kept.activeSnapshotId)); assert.deepEqual(Object.keys(kept.origin.made), [kept.activeSnapshotId]);
  assert.equal(read.activeSnapshotId ?? null, null); assert.deepEqual([read.origin.kind, Object.values(read.origin.made).length], ['made', 1]);
  db('dataset').push({ id: 'plain', projectId: 'p1', slug: 'plain', name: 'Plain', activeSnapshotId: 'old', retention: 30, origin: null }); db('datasetSnapshot').push({ id: 'old', datasetId: 'plain', status: 'ACTIVE' }); db('testCase').push({ id: 'c1', projectId: 'p1', targetType: 'topic', targetId: 't1', input: { Score: 1 }, deletedAt: null, source: { kind: 'decision', executionId: 'b', at: day(6).toISOString() } });
  const lose = async (from: any, name: string, act: () => Promise<any>) => { snaps.create = async (x: any) => { const r = await was.create(x); await act(); return r; }; try { await refused(scaleSet({ projectId: 'p1', name, rows: 10, ...from }, ann), 409, /deleted while/); } finally { snaps.create = was.create; } };
  // of the rows of a data set; a data set made for it goes again, one that was there keeps the rows and the mark it had
  await lose({ fromDataset: slug }, 'New', () => prisma.execution.deleteMany({ where: { id: 'a' } })); assert.ok(!db('dataset').some(d => d.slug === 'new'));
  const both = () => db('dataset').find(d => d.slug === 'both'); await lose({ fromDataset: slug }, 'Both', async () => { db('datasetSnapshot').push({ id: 'theirs', datasetId: both().id, status: 'ACTIVE' }); both().activeSnapshotId = 'theirs'; });   // somebody else made one of the same name
  assert.deepEqual([both().activeSnapshotId, both().origin, db('datasetSnapshot').filter(x => x.datasetId === both().id).map(x => x.id)], ['theirs', null, ['theirs']]);
  await lose({ fromTopic: 't1' }, 'Plain', () => prisma.execution.deleteMany({ where: { id: 'b' } })); const plain = db('dataset').find(d => d.id === 'plain'); assert.deepEqual([plain.activeSnapshotId, plain.origin, db('datasetSnapshot').filter(x => x.datasetId === 'plain').map(x => x.id)], ['old', null, ['old']]);
  // rows that name no decision go as a whole: then the ones they were made from are not there
  await lose({ fromDataset: 'big' }, 'Bigger', async () => { db('datasetSnapshot').splice(db('datasetSnapshot').findIndex(x => x.id === big().activeSnapshotId), 1); }); assert.ok(db('dataset').some(d => d.id === id));
});

test('only the decisions of a segment', async () => {
  const ann = person('ann'); decided('a', day(5)); decided('b', day(6), { input: { Score: 400 } }); db('segment').push({ id: 's1', projectId: 'p1', name: 'High', rules: [{ field: 'Score', op: 'gte', value: 600 }], deletedAt: null }, { id: 's2', projectId: 'p2', name: 'Far', rules: [], deletedAt: null });
  const r = await makeSet(ask({ segment: 's1' }), ann); assert.deepEqual([r.rows, r.found, db('datasetRow').map(x => x.key.split('|')[1]), db('dataset')[0].origin.segment], [1, 1, ['a'], { id: 's1', name: 'High' }]);
  await refused(makeSet(ask({ segment: 's2' }), ann), 404, /Segment/); assert.equal((await makeSet(ask({ segment: '' }), ann)).rows, 2);
});

test('production is read-only, and that is where the decisions are: saving them stays open', () => {
  const was = process.env.XRULES_ENV; process.env.XRULES_ENV = 'PROD'; let on = 0;
  try { for (const x of ['data-set', 'cases']) productionReadOnly({ method: 'POST', path: `/platform/explore/decisions/${x}` }, { status: () => ({ json: () => {} }) }, () => { on++; }); } finally { if (was === undefined) delete process.env.XRULES_ENV; else process.env.XRULES_ENV = was; }
  assert.equal(on, 2);
});
