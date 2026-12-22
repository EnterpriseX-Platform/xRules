// npx tsx --test src/__tests__/access-by-id.test.ts
// The access check of a project, adding members, and the expressions of data flows. The database is replaced by an in-memory fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { assertProjectAccess } from '../services/_access.js';
import { addMember } from '../services/workspaces.service.js';
import { compile } from '../data/expr.js';

const OTHER = 'c0000000aaaaaaaaaaaaaaaaa';   // a project of organization one
const projects = [{ id: OTHER, slug: 'cards', workspaceId: 'one', visibility: 'WORKSPACE', kind: 'DECISION' }, { id: 'mine', slug: OTHER, workspaceId: 'two', visibility: 'WORKSPACE', kind: 'DECISION' }];
const members = [{ workspaceId: 'one', userId: 'ann', role: 'OWNER' }, { workspaceId: 'two', userId: 'bob', role: 'OWNER' }, { workspaceId: 'two', userId: 'adi', role: 'ADMIN' }, { workspaceId: 'two', userId: 'mem', role: 'MEMBER' }];
const added: any[] = [];
const fake: Record<string, any> = {
  project: { findUnique: async ({ where }: any) => projects.find(p => p.id === where.id) ?? null,
    findMany: async ({ where }: any) => projects.filter(p => (where.OR ? where.OR.some((c: any) => c.id === p.id || c.slug === p.slug) : where.id ? where.id === p.id : where.slug === p.slug) && members.some(m => m.workspaceId === p.workspaceId && m.userId === where.workspace.members.some.userId)) },
  workspace: { findUnique: async ({ where }: any) => ({ id: where.id, settings: {} }) },
  workspaceMember: { findFirst: async ({ where }: any) => members.find(m => m.workspaceId === where.workspaceId && m.userId === where.userId) ?? null, findUnique: async () => null, create: async ({ data }: any) => { added.push(data); return { ...data, user: { id: data.userId, email: 'x@y', name: 'x' } }; }, count: async () => 0 },
  projectMember: { findMany: async () => [], findFirst: async () => null, findUnique: async () => null },
  user: { findUnique: async () => null, create: async ({ data }: any) => { added.push(data); return { id: 'new', ...data }; } },
  auditLog: { create: async () => ({}) },
};
for (const [k, v] of Object.entries(fake)) Object.defineProperty(prisma, k, { value: v, configurable: true });
const as = (userId: string): any => ({ userId, email: `${userId}@x` });

test('a project whose slug reads like the id of another one does not open that one', async () => {
  await assert.rejects(assertProjectAccess(OTHER, as('bob')), (e: any) => e.statusCode === 404 || e.status === 404 || /not found/i.test(e.message));
  assert.equal((await assertProjectAccess(OTHER, as('ann'))).id, OTHER);
  assert.equal((await assertProjectAccess('cards', as('ann'))).id, OTHER); assert.equal((await assertProjectAccess('mine', as('bob'))).id, 'mine');
});
test('nobody adds a member with a role above their own, or with an unknown one', async () => {
  await assert.rejects(addMember('two', { email: 'x@y', role: 'owner' }, as('adi')), /Only an owner/); await assert.rejects(addMember('two', { email: 'x@y', role: 'root' }, as('bob')), /Unknown role/);
  await assert.rejects(addMember('two', { email: 'x@y' }, as('mem')), /Insufficient/); await assert.rejects(addMember('one', { email: 'x@y' }, as('bob')), /not found/i);
  assert.deepEqual(added, []);
});
test('an expression of a data flow reads its row and nothing of the server', () => {
  assert.equal(compile('unitPrice * qty')({ unitPrice: 5, qty: 3 }), 15); assert.equal(compile("row['Order Id'].slice(0, 2) + '-' + n")({ 'Order Id': 'AB12' }, { n: 7 }), 'AB-7'); assert.equal(compile('Math.round(a) > 2 && !b')({ a: 2.6, b: '' }), true);
  for (const x of ['process', 'globalThis', 'require', "Math.constructor", "row.constructor.constructor('return 1')()", "[].map.constructor('return 1')()"]) {
    let got: any; try { got = compile(x)({ a: 1 }); } catch { got = undefined; } assert.equal(got, undefined, x);
  }
});
