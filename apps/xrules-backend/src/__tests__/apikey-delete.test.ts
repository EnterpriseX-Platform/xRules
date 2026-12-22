// npx tsx --test src/__tests__/apikey-delete.test.ts
// Deleting an API key: admins of the key's own tenant only, never across tenants, and never without its audit entry.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';

const WS = 'ws1', OTHER = 'ws2';
const key = (id: string, workspaceId: string) => ({ id, workspaceId, name: `name-${id}`, prefix: 'xr_live_abc...', keyHash: 'secret-hash', systemName: 'CRM', scopes: ['execute'], active: false, lastUsedAt: null, createdAt: new Date('2026-12-01') });
let keys: any[] = []; let log: any[] = []; let role = 'ADMIN'; let auditFails = false;
const fake: Record<string, any> = {
  apiKey: {
    findFirst: async (a: any) => keys.find(k => k.id === a.where.id && k.workspaceId === a.where.workspaceId) ?? null,
    delete: (a: any) => () => { keys = keys.filter(k => k.id !== a.where.id); },
    update: async (a: any) => Object.assign(keys.find(k => k.id === a.where.id), a.data),
  },
  auditLog: { create: (a: any) => () => { if (auditFails) throw new Error('audit down'); log.push(a.data); } },
  workspace: { findUnique: async () => ({ id: WS, slug: 'demo', settings: {} }) },
  workspaceMember: { findFirst: async (a: any) => (a.where.userId === 'u1' ? { workspaceId: a.where.workspaceId, userId: 'u1', role } : null), findUnique: async () => ({ workspaceId: WS, userId: 'u1', role }) },
  user: { findUnique: async () => ({ id: 'u1', isSystemAdmin: false }) },
  $transaction: async (steps: any[]) => { const before = keys; try { for (const s of steps) s(); } catch (e) { keys = before; throw e; } },
};
for (const [k, v] of Object.entries(fake)) Object.defineProperty(prisma, k, { value: v, configurable: true });
const svc = () => import('../services/apikeys.service.js');
const deleteApiKey = async (...a: any[]) => (await svc()).deleteApiKey(...(a as [any, any, any]));
const updateApiKey = async (...a: any[]) => (await svc()).updateApiKey(...(a as [any, any, any, any]));
const user: any = { userId: 'u1', email: 'u1@x', tenant: { id: WS, slug: 'demo', name: 'Demo', role: 'ADMIN' } };
beforeEach(() => { keys = [key('k1', WS), key('k2', OTHER)]; log = []; role = 'ADMIN'; auditFails = false; });

test('an admin deletes a key of the tenant; the audit names it and never holds its hash', async () => {
  await deleteApiKey('k1', user, WS);
  assert.deepEqual(keys.map(k => k.id), ['k2']);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, 'api_key.delete'); assert.equal(log[0].workspaceId, WS); assert.equal(log[0].userId, 'u1');
  assert.equal(log[0].details.name, 'name-k1');
  assert.ok(!JSON.stringify(log[0]).includes('secret-hash'));
});

test('a key of another tenant is not found, even for an admin of both', async () => {
  await assert.rejects(deleteApiKey('k2', user, WS), /not found/i);
  await assert.rejects(updateApiKey('k2', { active: true }, user, WS), /not found/i);
  await assert.rejects(deleteApiKey('k1', user, undefined), /not found/i);
  assert.equal(keys.length, 2); assert.equal(log.length, 0);
});

test('members, viewers and integrators cannot delete', async () => {
  for (const r of ['MEMBER', 'VIEWER', 'INTEGRATOR']) { role = r; await assert.rejects(deleteApiKey('k1', user, WS), /OWNER\/ADMIN/); }
  assert.equal(keys.length, 2); assert.equal(log.length, 0);
});

test('no audit entry, no deletion', async () => {
  auditFails = true;
  await assert.rejects(deleteApiKey('k1', user, WS), /audit down/);
  assert.equal(keys.length, 2);
});
