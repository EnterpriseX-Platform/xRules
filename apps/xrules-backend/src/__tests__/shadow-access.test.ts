// npx tsx --test src/__tests__/shadow-access.test.ts
// The requests of an old system belong to one organization: they are opened with that organization active, while it is open to the person.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { tenantGuard } from '../middleware/tenant.js';
import { productFor } from '../routes/experiments.routes.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
beforeEach(() => { reset(); for (const [id, projectId] of [['mine', 'p1'], ['other', 'x1']]) db('topic').push({ id, projectId, name: id, deletedAt: null }); });
/** Ann belongs to both organizations; a token of hers says nothing about being an operator unless asked. */
const ann = (o: any = {}) => { person('ann'); db('workspaceMember').push({ id: 'm2', workspaceId: 'ws2', userId: 'ann', role: 'MEMBER', createdAt: new Date() }); return { userId: 'ann', email: 'ann@x', isSystemAdmin: false, ...o } as any; };
async function guard(method: string, path: string, user: any, tenant: string): Promise<number> {
  let status = 0; const res: any = { status: (s: number) => { status = s; return res; }, json: () => res };
  await tenantGuard({ method, path, url: path, headers: { 'x-tenant': tenant }, query: {}, body: {}, user } as any, res, ((e: any) => { if (e) throw e; status = 200; }) as any); return status;
}
const named = (id: string, claims: any) => productFor({ headers: { authorization: `Bearer ${jwt.sign(claims, env.jwtSecret)}` }, params: { topicId: id } }, {}).then(r => r.t.id, e => e.statusCode);

test('a product is reached in its own organization only', async () => {
  const u = ann(); for (const [m, tail] of [['GET', ''], ['GET', '/rows/r1'], ['POST', '/settle'], ['GET', '/differences.xlsx']]) {
    assert.equal(await guard(m, `/shadow/topics/other${tail}`, u, 'demo'), 404, tail); assert.equal(await guard(m, `/shadow/topics/other${tail}`, u, 'other'), 200, tail); }
  assert.equal(await guard('GET', '/shadow/topics/nobody', u, 'demo'), 404);
});

test('a token opens no product of a suspended organization, for a disabled account, or after the time of an operator', async () => {
  const u = ann(); assert.equal(await named('other', u), 'other'); assert.equal(await named('mine', u), 'mine');
  const org = db('workspace').find(w => w.id === 'ws2'); org.suspended = true; assert.equal(await named('other', u), 404); assert.equal(await named('mine', u), 'mine'); org.suspended = false;
  const entry = (until: number) => { org.settings = { platformEntries: [{ userId: 'ann', email: 'ann@x', status: 'ACTIVE', until: new Date(Date.now() + until).toISOString() }] }; };
  const { isSystemAdmin: _no, ...operator } = u; entry(60_000); assert.equal(await named('other', operator), 'other'); entry(-60_000); assert.equal(await named('other', operator), 404);
  Object.assign(db('user').find(x => x.id === 'ann'), { disabled: true }); assert.equal(await named('mine', u), 404);
});
