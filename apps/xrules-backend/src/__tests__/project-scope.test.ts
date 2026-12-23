// npx tsx --test src/__tests__/project-scope.test.ts
// A member of project A (not B) must not see project B's executions, traces, connections, API keys, webhooks,
// monitor data or alerts through the API. The database is replaced by an in-memory fake with two projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';

const WS = 'ws1', A = 'projA', B = 'projB', HUB = 'hub';
const user: any = { userId: 'u1', email: 'u1@x', tenant: { id: WS, slug: 'demo', name: 'Demo', role: 'MEMBER' } };
const projects = [{ id: A, slug: 'a', workspaceId: WS, visibility: 'PRIVATE', kind: 'DECISION' }, { id: B, slug: 'b', workspaceId: WS, visibility: 'PRIVATE', kind: 'DECISION' }, { id: HUB, slug: '_integration', workspaceId: WS, visibility: 'PRIVATE', kind: 'INTEGRATION' }];
const ids = (w: any) => w?.OR?.flatMap((c: any) => [c.id, c.slug]).filter(Boolean) ?? (w?.id?.in ?? (w?.id ? [w.id] : null));
const pick = (w: any) => projects.filter(p => { const k = ids(w); return !k || k.includes(p.id) || k.includes(p.slug); });
let lastExecWhere: any = null;
const fake: Record<string, any> = {
  project: { findMany: async (a: any) => pick(a?.where), findUnique: async (a: any) => projects.find(p => p.id === a.where.id) ?? null, findFirst: async (a: any) => projects.find(p => (a.where.kind ? p.kind === a.where.kind : true)) ?? null },
  workspaceMember: { findFirst: async () => ({ workspaceId: WS, userId: 'u1', role: 'MEMBER' }) },
  projectMember: { findMany: async () => [{ projectId: A }, { projectId: HUB }], findFirst: async (a: any) => [A, HUB].includes(a?.where?.projectId) ? { projectId: a.where.projectId, role: 'EDITOR' } : null, findUnique: async (a: any) => { const pid = a?.where?.projectId_userId?.projectId ?? a?.where?.projectId; return [A, HUB].includes(pid) ? { projectId: pid, role: 'EDITOR' } : null; } },
  workspace: { findUnique: async () => ({ id: WS, slug: 'demo', settings: {} }) },
  user: { findUnique: async () => ({ id: 'u1', isSystemAdmin: false }) },
  execution: { findMany: async (a: any) => { lastExecWhere = a.where; return []; }, count: async () => 0 },
  apiOperation: { findMany: async () => [{ specId: 'specA', flow: { projectId: A } }, { specId: 'specB', flow: { projectId: B } }] },
  apiKey: { findMany: async (a: any) => { lastExecWhere = a.where; return []; } },
  webhook: { findMany: async () => [{ id: 'wA', ruleIds: ['rA'], workspaceId: WS, events: [], createdAt: new Date(), updatedAt: new Date() }, { id: 'wB', ruleIds: ['rB'], workspaceId: WS, events: [], createdAt: new Date(), updatedAt: new Date() }, { id: 'wAll', ruleIds: [], workspaceId: WS, events: [], createdAt: new Date(), updatedAt: new Date() }] },
  rule: { findMany: async (a: any) => [{ id: 'rA', projectId: A }, { id: 'rB', projectId: B }].filter(r => r.projectId === a.where.projectId && a.where.id.in.includes(r.id)) },
  dataset: { findMany: async (a: any) => [{ id: 'dA', projectId: A }, { id: 'dB', projectId: B }].filter(d => a.where.projectId.in.includes(d.projectId)) },
  datasetSnapshot: { findFirst: async () => null, findUnique: async () => null },
};
for (const [k, v] of Object.entries(fake)) Object.defineProperty(prisma, k, { value: v, configurable: true });

test('a single item of another project is not found (executions, traces, connections)', async () => {
  const { assertInScope } = await import('../platform/scope.js');
  await assert.doesNotReject(assertInScope(A, A, user));
  await assert.rejects(assertInScope(B, A, user), /not found/i);
  await assert.rejects(assertInScope(B, B, user), /not found/i);           // no access to B at all
  await assert.rejects(assertInScope(B, undefined, user), /not found/i);   // tenant view: only visible projects
});

test('execution list is always limited to visible projects, and to the selected one', async () => {
  const { listExecutions } = await import('../services/executions.service.js');
  await listExecutions({ project_id: A }, user, user.tenant);
  assert.deepEqual(lastExecWhere.OR[0].rule.projectId.in, [A]);
  await listExecutions({}, user, user.tenant);
  assert.ok(!lastExecWhere.OR[0].rule.projectId.in.includes(B));
  await assert.rejects(listExecutions({}, user, undefined), /project/i);
  await assert.rejects(listExecutions({ project_id: B }, user, user.tenant), /not found/i);
});

test('API keys seen from a project: only keys that may call that project', async () => {
  const { listApiKeys } = await import('../services/apikeys.service.js');
  await listApiKeys('demo', user, A);
  const or = lastExecWhere.OR;
  assert.deepEqual(or[0], { projectIds: { has: A } });
  assert.deepEqual(or[1].specIds.hasSome, ['specA']);
  await assert.rejects(listApiKeys('demo', user, B), /not found/i);
});

test('a project no API runs for still lists its keys (PostgreSQL refuses a NUL character in the query)', async () => {
  const ops = (prisma as any).apiOperation;
  Object.defineProperty(prisma, 'apiOperation', { configurable: true, value: { findMany: async () => [{ specId: 'specB', flow: { projectId: B } }] } });
  const { listApiKeys } = await import('../services/apikeys.service.js');
  await listApiKeys('demo', user, A);
  assert.deepEqual(lastExecWhere.OR[1], { specIds: { hasSome: [] } });
  assert.deepEqual(lastExecWhere.OR[2], { AND: [{ projectIds: { isEmpty: true } }, { specIds: { isEmpty: true } }] });
  assert.ok(!JSON.stringify(lastExecWhere).includes('\\u0000'));
  Object.defineProperty(prisma, 'apiOperation', { configurable: true, value: ops });
});

test('webhooks seen from a project: that project\'s and tenant-wide ones only', async () => {
  const wh = (prisma as any).webhook; let where: any = null;
  Object.defineProperty(prisma, 'webhook', { configurable: true, value: { ...wh, findMany: async (a: any) => { if (!a.select) where = a.where; return wh.findMany(a); }, count: async () => 2 } });
  const { list } = await import('../services/webhooks.service.js');
  await list(WS, user, A);
  assert.deepEqual(where.OR[1], { ruleIds: { hasSome: ['rA'] } });
  const r: any = await list(WS, user, A, { page: '1', size: '10' });
  assert.equal(r.total, 2); assert.equal(r.page, 1);
  Object.defineProperty(prisma, 'webhook', { configurable: true, value: wh });
});

test('audit and alert specs whitelist columns', async () => {
  const { parseList, SPECS } = await import('../platform/listquery.js');
  const a = parseList(SPECS.audit, { 'f.action': 'review.approve', cursor: 'x' }, { workspaceId: WS });
  assert.deepEqual(a.where.AND[0], { workspaceId: WS });
  assert.throws(() => parseList(SPECS.alerts, { 'f.details': 'x' }), /Cannot filter/);
  const third = parseList(SPECS.audit, { page: '3', size: '50' }, { workspaceId: WS }); assert.deepEqual([third.page, third.skip, third.take, third.cursor], [3, 100, 50, undefined]);   // numbered pages of a list that can also go by cursor
  assert.deepEqual(parseList(SPECS.webhooks, { 'f.active': 'true' }, {}).where.AND[1], { active: { in: [true] } });
});

test('monitor, traces and live decisions resolve to the selected project only', async () => {
  // overview, traffic, decisions, data health, live topics and Explore all start from projectScope
  const { projectScope } = await import('../platform/scope.js');
  assert.deepEqual(await projectScope(A, user), [A]);
  await assert.rejects(projectScope(B, user), /not found/i);
  assert.ok(!(await projectScope(undefined, user)).includes(B));
  assert.ok(!(await projectScope('_all', user)).includes(B));
});

test('list helper: filters, range, q, sort, group-by sit on top of the scope', async () => {
  const { parseList, SPECS, wantsEnvelope } = await import('../platform/listquery.js');
  const base = { projectId: A };
  const lq = parseList(SPECS.executions, { 'f.status': 'success,failed', 'f.duration.from': '10', q: 'x', sort: 'duration', groupBy: 'status', cursor: 'c1', size: '20' }, base);
  assert.deepEqual(lq.where.AND[0], base);                                 // scope first, never replaced
  assert.deepEqual(lq.where.AND[1], { status: { in: ['SUCCESS', 'FAILED'] } });
  assert.deepEqual(lq.where.AND[2], { duration: { gte: 10 } });
  assert.deepEqual(lq.orderBy[0], { duration: 'asc' });
  assert.equal(lq.take, 21); assert.deepEqual(lq.cursor, { id: 'c1' }); assert.equal(lq.groupBy, 'status');
  assert.throws(() => parseList(SPECS.executions, { 'f.input': 'x' }), /Cannot filter/);
  assert.throws(() => parseList(SPECS.executions, { sort: 'secret' }), /Cannot sort/);
  assert.equal(wantsEnvelope({ project_id: A }), false);
  const pg = parseList(SPECS.connections, { page: '3', size: '10' }, base);
  assert.equal(pg.skip, 20);
});

