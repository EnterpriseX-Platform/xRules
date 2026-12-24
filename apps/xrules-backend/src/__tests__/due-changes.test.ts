// npx tsx --test src/__tests__/due-changes.test.ts
// Approved changes of live settings on their date: every one that can be made is made, in order, and none undoes what somebody saved beside it.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as ops from '../platform/ops.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const any: any = prisma; const get = (t: string, id: string) => db(t).find(r => r.id === id); const values = (id = 's1') => get('productSetting', id).values;
const setting = (id: string, o: any = {}) => db('productSetting').push({ id, projectId: 'p1', name: id, values: { Gold: 1, Silver: 1 }, tunable: true, position: 0, deletedAt: null, createdAt: new Date(0), updatedAt: new Date(1000), ...o });
let n = 0;
const due = (id: string, settingId: string, to: any, date: string, o: any = {}) => db('reviewRequest').push({ id, projectId: 'p1', targetType: 'param_change', targetId: 'p1', status: 'APPROVED', submittedBy: 'ann@x', reviewedBy: 'pa@x', createdAt: new Date(1000 * ++n), snapshot: { effectiveAt: date, applied: false, changes: [{ settingId, name: settingId, product: 'Gold', from: 1, to }] }, ...o });
const applied = (id: string) => !!get('reviewRequest', id).snapshot.applied;
const quiet = async (run: () => Promise<any>) => { const was = console.error; let said = ''; console.error = (...a: any[]) => { said += a.join(' '); }; try { await run(); } finally { console.error = was; } return said; };
beforeEach(() => { reset(); n = 0; person('ann'); person('pa'); setting('s1'); setting('s2'); });

test('one change that cannot be made does not hold up the others, and the approver of it is told', async () => {
  due('r1', 'bad', 5, '2020-01-01'); due('r2', 's2', 7, '2020-01-02'); const real = any.productSetting.findUnique; any.productSetting.findUnique = async (a: any) => { if (a.where.id === 'bad') throw new Error('no connection'); return real(a); };
  try { assert.match(await quiet(() => ops.applyDueChanges()), /r1 not applied no connection/); await assert.rejects(ops.applyDueChanges('r1'), /no connection/); } finally { any.productSetting.findUnique = real; }
  assert.deepEqual([values('s2').Gold, applied('r1'), applied('r2')], [7, false, true]);
});
test('changes are made in the order of their dates, and of one date as they were asked for', async () => {
  due('r2', 's1', 30, '2020-02-01'); due('r1', 's1', 20, '2020-01-01'); await ops.applyDueChanges(); assert.equal(values().Gold, 30);
  due('r4', 's2', 5, '2020-02-01', { createdAt: new Date(9000) }); due('r3', 's2', 4, '2020-02-01', { createdAt: new Date(8000) }); await ops.applyDueChanges(); assert.equal(values('s2').Gold, 5);
});
test('what somebody saves in the same setting at that moment stays', async () => {
  due('r1', 's1', 20, '2020-01-01'); const real = any.productSetting.findUnique; let first = true;
  any.productSetting.findUnique = async (a: any) => { const r = await real(a); if (first) { first = false; const s = get('productSetting', 's1'); s.values = { ...s.values, Silver: 9 }; s.updatedAt = new Date(+s.updatedAt + 5); } return r; };
  try { await ops.applyDueChanges(); } finally { any.productSetting.findUnique = real; }
  assert.deepEqual(values(), { Gold: 20, Silver: 9 });
});
test('a setting that is deleted, or no live setting any more, is left and said', async () => {
  get('productSetting', 's1').deletedAt = new Date(); get('productSetting', 's2').tunable = false; due('r1', 's1', 20, '2020-01-01'); due('r2', 's2', 20, '2020-01-01'); await ops.applyDueChanges();
  assert.deepEqual([values().Gold, values('s2').Gold], [1, 1]); assert.ok(applied('r1') && applied('r2')); assert.equal(get('reviewRequest', 'r1').snapshot.skipped[0].settingId, 's1');
  assert.deepEqual(db('auditLog').filter(a => a.action === 'live_param.apply').map(a => [a.details.changes.length, a.details.skipped.length]), [[0, 1], [0, 1]]);
});
test('a change is not made before its date, nor twice', async () => {
  due('r1', 's1', 20, new Date(Date.now() + 60_000).toISOString()); assert.equal(await ops.applyDueChanges(), 0); assert.equal(values().Gold, 1);
  get('reviewRequest', 'r1').snapshot.effectiveAt = '2020-01-01'; assert.equal(await ops.applyDueChanges(), 1); get('productSetting', 's1').values = { Gold: 3 }; assert.equal(await ops.applyDueChanges(), 0); assert.equal(values().Gold, 3);
});
test('a copy of the server that is slower with the same list writes no older value over a newer one', async () => {
  const real = any.reviewRequest.findMany; const slower = async (meanwhile: () => Promise<any>) => { let first = true; any.reviewRequest.findMany = async (a: any) => { const list = await real(a); if (first) { first = false; await meanwhile(); } return list; }; try { return await ops.applyDueChanges(); } finally { any.reviewRequest.findMany = real; } };
  due('r1', 's1', 20, '2020-01-01'); assert.equal(await slower(async () => { await ops.applyDueChanges(); due('r2', 's1', 30, '2020-01-02'); await ops.applyDueChanges(); }), 0);
  assert.equal(values().Gold, 30); assert.deepEqual(db('auditLog').filter(a => a.action === 'live_param.apply').map(a => a.details.request), ['r1', 'r2']);
  due('r3', 's2', 5, '2020-01-01'); assert.equal(await slower(async () => { get('reviewRequest', 'r3').status = 'PENDING'; }), 0, 'its approval was taken back meanwhile'); assert.equal(values('s2').Gold, 1); assert.equal(applied('r3'), false);
});
test('the entry of the change history is written with the change: when it cannot be written, the change is not made and is tried again', async () => {
  due('r1', 's1', 20, '2020-01-01'); const tables = ['productSetting', 'reviewRequest', 'auditLog'], begin = any.$transaction, create = any.auditLog.create; const begins = (value: any) => Object.defineProperty(prisma, '$transaction', { value, configurable: true });
  // a transaction that fails leaves the tables as they were
  begins(async (run: any) => { const was = tables.map(t => structuredClone(db(t))); try { return await run(prisma); } catch (e) { tables.forEach((t, i) => db(t).splice(0, Infinity, ...was[i])); throw e; } });
  any.auditLog.create = async () => { throw new Error('the server stops'); };
  try {
    assert.match(await quiet(() => ops.applyDueChanges()), /r1 not applied the server stops/); assert.deepEqual([values().Gold, applied('r1'), db('auditLog').length], [1, false, 0]);
    any.auditLog.create = create; assert.equal(await ops.applyDueChanges(), 1);
  } finally { any.auditLog.create = create; begins(begin); }
  assert.deepEqual([values().Gold, applied('r1')], [20, true]); assert.deepEqual(db('auditLog').map(a => [a.action, a.resource, a.details.request, a.details.approvedBy, a.details.requestedBy]), [['live_param.apply', 'live_param', 'r1', 'pa@x', 'ann@x']]);
});
