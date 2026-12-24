// npx tsx --test src/__tests__/decision-cleanup.test.ts
// Copies of recorded decisions go when the decisions go: with the period of the organization, counted from the day of the decision, and when somebody deletes one.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { rowKey } from '../platform/decision-cases.js';
import { cleanCopies } from '../platform/decision-cleanup.js';
import * as keep from '../platform/retention.js';
import { deleteAudits } from '../services/bi.service.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const now = new Date('2026-12-20T10:30:00Z'); const ago = (days: number) => new Date(+now - days * 86_400_000); const BEFORE = new Date('2026-11-20T00:00:00Z');
let boss: any; beforeEach(() => { reset(); boss = person('boss', 'OWNER'); });
/** A data set of decisions as decision-sets.ts leaves it: [id, days ago], the newest first. */
function set(id: string, rows: [string, number][], o: any = {}) {
  const at = rows.map(([, d]) => ago(d).toISOString()); const snap = `s-${id}`;
  db('dataset').push({ id, projectId: 'p1', slug: id, name: id, rowCount: rows.length, activeSnapshotId: snap, origin: { kind: 'decisions', topicId: 't1', snapshotId: snap, rows: rows.length, newest: at[0], oldest: at.at(-1) }, ...o });
  db('datasetSnapshot').push({ id: snap, datasetId: id, status: 'ACTIVE', rowCount: rows.length, qualityReport: { decisions: true }, createdAt: ago(1) });
  rows.forEach(([e, d], idx) => db('datasetRow').push({ id: `${id}-${e}`, snapshotId: snap, idx, key: rowKey({ id: e, createdAt: ago(d) }), data: { who: e }, answer: { outcome: 'Approve' } }));
}
const snapshot = (datasetId: string, id: string, qualityReport: any, status = 'KEPT') => db('datasetSnapshot').push({ id, datasetId, status, rowCount: 7, qualityReport, createdAt: ago(1) });
const testCase = (id: string, days: number, o: any = {}) => db('testCase').push({ id, name: id, projectId: 'p1', targetType: 'topic', targetId: 't1', input: { who: id }, source: { kind: 'decision', executionId: `x-${id}`, at: ago(days).toISOString() }, deletedAt: null, ...o });
const who = (id: string) => db('datasetRow').filter(r => r.snapshotId === `s-${id}`).sort((a, b) => a.idx - b.idx).map(r => [r.idx, r.data.who]);
const one = (id: string) => db('dataset').find(d => d.id === id); const log = (action: string) => db('auditLog').filter(a => a.action === action);
const span = (topics: string[], oldest: number, newest: number) => ({ topics, oldest: ago(oldest).toISOString(), newest: ago(newest).toISOString() });

test('the period counts from the day of the decision: older rows and cases go, the others keep their places', async () => {
  set('a', [['new', 3], ['mid', 20], ['old', 40], ['older', 60]]); set('young', [['n', 2]]); testCase('c-old', 40); testCase('c-gone', 40, { deletedAt: ago(1) }); testCase('c-new', 3); testCase('own', 0, { source: null }); testCase('far', 40, { projectId: 'x1' });
  await cleanCopies('ws1', 'boss', BEFORE); assert.deepEqual(who('a'), [[0, 'new'], [1, 'mid']]); assert.deepEqual(db('testCase').map(c => c.id), ['c-new', 'own', 'far']);
  assert.deepEqual([one('a').rowCount, one('a').origin.rows, one('a').origin.oldest, db('datasetSnapshot')[0].rowCount, one('young').rowCount], [2, 2, ago(20).toISOString(), 2, 1]);
  assert.deepEqual(log('dataset.clean').map(a => [a.userId, a.resourceId, a.details]), [['boss', 'a', { projectId: 'p1', name: 'a', removed: 2, snapshots: 0, before: BEFORE.toISOString(), automatic: true }]]);
  assert.deepEqual(log('case.clean').map(a => [a.details.projectId, a.details.removed]), [['p1', 2]]); assert.doesNotMatch(JSON.stringify(db('auditLog')), /older|who/);
  await cleanCopies('ws1', 'boss', BEFORE); assert.equal(db('auditLog').length, 2, 'a pass that removes nothing says nothing');
});

test('what was prepared or made up from such rows goes as a whole; what somebody uploaded into the data set stays', async () => {
  set('a', [['new', 3], ['old', 40]]); snapshot('a', 'prepared', { prepared: { from: 's-a', steps: [] } }, 'ACTIVE'); snapshot('a', 'up', { uploaded: { file: 'x.xlsx' } }); db('datasetSnapshot')[0].status = 'KEPT'; one('a').activeSnapshotId = 'prepared';
  db('dataset').push({ id: 'big', projectId: 'p1', slug: 'big', name: 'big', rowCount: 7, activeSnapshotId: 'v-old', origin: { kind: 'made', topicId: 't1', made: { 'v-old': span(['t1'], 40, 3), 'v-new': span(['t1'], 5, 3) } } }); snapshot('big', 'v-old', { virtual: true }, 'ACTIVE'); snapshot('big', 'v-new', { virtual: true });
  await cleanCopies('ws1', 'boss', BEFORE); assert.deepEqual(db('datasetSnapshot').map(s => s.id), ['s-a', 'up', 'v-new']);
  assert.deepEqual([one('a').activeSnapshotId, one('a').rowCount, db('datasetSnapshot')[0].status], ['s-a', 1, 'ACTIVE'], 'the decisions that are left are read again'); assert.deepEqual([one('big').activeSnapshotId, one('big').rowCount, Object.keys(one('big').origin.made)], [null, 0, ['v-new']]);
});

test('a data set that a run still reads waits; one that lost all its rows is empty', async () => {
  set('a', [['old', 40]]); db('bulkRun').push({ id: 'b', projectId: 'p2', status: 'PAUSED', source: { kind: 'dataset', dataset: 'cards/a' } });
  await cleanCopies('ws1', 'boss', BEFORE); assert.equal(who('a').length, 1); db('bulkRun')[0].status = 'SUCCESS'; await cleanCopies('ws1', 'boss', BEFORE);
  assert.deepEqual([who('a'), one('a').rowCount, one('a').origin.oldest], [[], 0, null]); await cleanCopies('ws1', 'boss', BEFORE); assert.equal(log('dataset.clean').length, 1);
});

test('one that a server left by half is cleaned as well and is never read; one that fails does not keep the others', async t => {
  set('half', [['new', 3], ['old', 40]], { activeSnapshotId: null, rowCount: 0 }); db('datasetSnapshot')[0].status = 'RUNNING'; set('bad', [['old', 40]]); set('last', [['old', 40]]);
  const said = t.mock.method(console, 'error', () => {}); const sets = prisma.dataset as any, was = sets.updateMany; sets.updateMany = async (a: any) => { if (a.where.id === 'bad') throw new Error('no connection'); return was(a); };
  try { await cleanCopies('ws1', 'boss', BEFORE); } finally { sets.updateMany = was; }
  assert.deepEqual([who('half'), one('half').activeSnapshotId, db('datasetSnapshot')[0].status], [[[0, 'new']], null, 'RUNNING']); assert.deepEqual([who('bad').length, who('last').length], [1, 0]); assert.equal(said.mock.callCount(), 1);
});

test('what another server wrote about a data set meanwhile stays', async () => {
  set('a', [['new', 3], ['old', 40]]); const sets = prisma.dataset as any, was = sets.updateMany; sets.updateMany = async (a: any) => { one('a').origin.made = { v9: span(['t1'], 5, 3) }; return was(a); };
  try { await cleanCopies('ws1', 'boss', BEFORE); } finally { sets.updateMany = was; } assert.deepEqual([who('a').length, Object.keys(one('a').origin.made)], [1, ['v9']]);
});

test('the clean-up of an organization takes the copies along, once it keeps decisions for a period', async () => {
  set('a', [['new', 3], ['old', 40]]); testCase('c-old', 40); await keep.clean({ now, pauseMs: 0 }); assert.equal(who('a').length, 2, 'kept for good');
  db('systemSetting').push({ key: 'decisions-keep:ws1', value: { keepDays: 30, by: 'boss', at: ago(5).toISOString() } }); db('auditLog').push({ id: 'set', workspaceId: 'ws1', userId: 'boss', action: 'tenant.decisions_keep', details: { after: 30 }, createdAt: ago(5) });
  await keep.clean({ now, pauseMs: 0 }); assert.deepEqual([who('a'), db('testCase').length], [[[0, 'new']], 0]);
});

test('what was prepared from rows that are not kept any more goes when a decision of their time is deleted', async () => {
  db('execution').push({ id: 'e2', projectId: 'p1', targetType: 'topic', status: 'SUCCESS', lineage: { topicId: 't1' }, input: {}, createdAt: ago(2) }, { id: 'e9', projectId: 'p1', targetType: 'topic', status: 'SUCCESS', lineage: { topicId: 't1' }, input: {}, createdAt: ago(9) });
  set('a', [['e1', 1], ['e2', 2], ['e3', 3]]); snapshot('a', 'prepared', { prepared: { from: 's-a' } }, 'ACTIVE'); one('a').activeSnapshotId = 'prepared'; await prisma.datasetSnapshot.deleteMany({ where: { id: 's-a' } });
  await deleteAudits(['e9'], boss, 'ws1'); assert.equal(db('datasetSnapshot').length, 1, 'of another time'); await deleteAudits(['e2'], boss, 'ws1'); assert.deepEqual([db('datasetSnapshot').length, one('a').activeSnapshotId, one('a').rowCount], [0, null, 0]);
});

test('a decision an administrator deletes is gone from its copies as well, and the rows behind it close up', async () => {
  const add = (id: string, days: number, o: any = {}) => db('execution').push({ id, projectId: 'p1', targetType: 'topic', status: 'SUCCESS', lineage: { topicId: 't1' }, input: {}, createdAt: ago(days), ...o });
  add('e1', 1); add('e2', 2); add('e3', 3); set('a', [['e1', 1], ['e2', 2], ['e3', 3]]); snapshot('a', 'prepared', { prepared: { from: 's-a' } }); set('b', [['e1', 1]]); snapshot('b', 'kept', { prepared: { from: 's-b' } });
  db('dataset').push({ id: 'big', projectId: 'p1', slug: 'big', name: 'big', rowCount: 7, activeSnapshotId: 'v1', origin: { kind: 'made', topicId: 't1', made: { v1: span(['t1'], 3, 1), v2: span(['t1'], 9, 4), v3: span(['t2'], 3, 1) } } }); for (const v of ['v1', 'v2', 'v3']) snapshot('big', v, { virtual: true });
  testCase('c2', 2, { source: { kind: 'decision', executionId: 'e2', at: ago(2).toISOString() } }); testCase('c3', 3, { source: { kind: 'decision', executionId: 'e3', at: ago(3).toISOString() } });
  assert.deepEqual(await deleteAudits(['e2'], boss, 'ws1'), { deleted: 1 }); assert.deepEqual([who('a'), who('b')], [[[0, 'e1'], [1, 'e3']], [[0, 'e1']]]); assert.deepEqual(db('testCase').map(c => c.id), ['c3']);
  assert.deepEqual(db('datasetRow').find(r => r.data.who === 'e3').answer, { outcome: 'Approve' }); assert.deepEqual([one('a').rowCount, one('a').origin.rows], [2, 2]);
  assert.deepEqual(db('datasetSnapshot').map(s => s.id).sort(), ['kept', 's-a', 's-b', 'v2', 'v3']); assert.deepEqual(log('decisions.delete')[0].details, { removed: 1, ids: ['e2'], copies: { cases: 1, rows: 1, snapshots: 2 } });
});
