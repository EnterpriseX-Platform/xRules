// npx tsx --test src/__tests__/audit-filter.test.ts
// The change history by person and by item: filters beside the others of the list, never wider than the project.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';

const any: any = prisma; let boss: any; let n = 0;
const entry = (by: string, action: string, resourceId: string, o: any = {}) => db('auditLog').push({ id: `a${++n}`, workspaceId: 'ws1', userId: by, action, resource: 'rule', resourceId, details: { projectId: 'p1' }, createdAt: new Date(1_700_000_000_000 + n * 1000), ...o });
const list = async (q: Record<string, string>, project = 'p1') => (await gov.trail(project, boss, { list: { size: '50', page: '1', ...q } })) as any;
const ids = async (q: Record<string, string>) => (await list(q)).items.map((a: any) => a.id);
beforeEach(() => {
  reset(); n = 0; boss = person('boss', 'OWNER'); person('ann'); person('bob'); db('user').push({ id: 'far', email: 'far@y', name: 'Far' });
  entry('ann', 'rule.update', 'r1'); entry('bob', 'rule.update', 'r2'); entry('ann', 'review.submit', 'r1'); entry('bob', 'review.approved', 'r1');
  entry('ann', 'rule.update', 'r9', { details: { projectId: 'p2' } }); entry('far', 'rule.update', 'r1', { workspaceId: 'ws2' });
});

test('the changes of one person, or of several', async () => {
  const one = await list({ 'f.by': 'ann@x' }); assert.deepEqual([one.items.map((a: any) => a.id), one.total], [['a3', 'a1'], 2]); assert.deepEqual([one.items[0].by, one.items[0].userId], ['ann@x', 'ann']);
  assert.deepEqual(await ids({ 'f.by': 'ann@x, bob@x' }), ['a4', 'a3', 'a2', 'a1']); assert.deepEqual(await ids({ 'f.by': '' }), ['a4', 'a3', 'a2', 'a1'], 'nobody chosen: everybody');
});
test('an address that nobody has here finds nothing, also one of another organization', async () => {
  for (const by of ['nobody@x', 'far@y']) assert.deepEqual([(await list({ 'f.by': by })).total, await ids({ 'f.by': by })], [0, []], by);
});
test('the changes of one item: edits, requests and decisions together', async () => {
  assert.deepEqual(await ids({ 'f.resourceId': 'r1' }), ['a4', 'a3', 'a1']); assert.deepEqual(await ids({ 'f.resourceId': 'r1', 'f.by': 'ann@x', 'f.action': 'review.submit' }), ['a3']); assert.deepEqual(await ids({ 'f.resourceId': 'r9' }), [], 'an item of another project');
});
test('the people to choose from are given by address, most entries first', async () => {
  const was = any.auditLog.groupBy; let asked: any; any.auditLog.groupBy = async (a: any) => { asked = a; return [{ userId: 'bob', _count: { _all: 2 } }, { userId: 'ann', _count: { _all: 5 } }]; };
  try { assert.deepEqual((await list({ groupBy: 'by' })).groups, [{ value: 'ann@x', count: 5 }, { value: 'bob@x', count: 2 }]); assert.deepEqual(asked.by, ['userId']); } finally { any.auditLog.groupBy = was; }
});
test('sorted by person, the newest of each first', async () => {
  const was = any.auditLog.findMany; const seen: any[] = []; any.auditLog.findMany = async (a: any) => { seen.push(a.orderBy); return was(a); };
  try { await list({ sort: 'by' }); await list({ sort: '-by' }); await list({}); } finally { any.auditLog.findMany = was; }
  assert.deepEqual(seen.map(o => o[0]), [{ user: { email: 'asc' } }, { user: { email: 'desc' } }, { createdAt: 'desc' }]); assert.deepEqual(seen[0][1], { createdAt: 'desc' });
  await assert.rejects(list({ sort: 'details' }), /Cannot sort by/); await assert.rejects(list({ 'f.details': 'x' }), /Cannot filter by/);
});
test('the plain list says who as well, and nobody reads the history without the right', async () => {
  const rows = (await gov.trail('p1', boss)) as any[]; assert.deepEqual(rows.map(a => a.userId), ['bob', 'ann', 'bob', 'ann']);
  await assert.rejects(gov.trail('x1', boss, { list: { 'f.by': 'far@y' } }));
});
