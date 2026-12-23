// npx tsx --test src/__tests__/other-organizations.test.ts
// Nothing named by id reaches into another organization: past inputs, offer models, library items, the assistant's rules.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { createBulkRun } from '../platform/bulk.js';
import { createSet, decide, outcome } from '../platform/adaptive.js';
import { info } from '../platform/library.js';
import { sameOrganization } from '../platform/scope.js';

const user: any = { userId: 'u1', tenant: { id: 'w1' } };
const projects: any[] = [{ id: 'p1', slug: 'p1', workspaceId: 'w1' }, { id: 'p2', slug: 'p2', workspaceId: 'w1' }, { id: 'x1', slug: 'x1', workspaceId: 'w2' }];
const org = (id: string) => projects.find(p => p.id === id)?.workspaceId;
const flows = [{ id: 'f1', slug: 'mine', projectId: 'p1' }, { id: 'fx', slug: 'theirs', projectId: 'x1' }];
const operations = [{ id: 'o1', projectId: 'p1' }, { id: 'ox', projectId: 'x1' }];
const rules: any[] = [
  { id: 'r1', projectId: 'p1', slug: 'r1', name: 'Mine', type: 'FORMULA', version: 1, topicId: null, definition: { lines: [] }, libraryRef: { itemId: 'rx', mode: 'extend', pin: 'latest' } },
  { id: 'r2', projectId: 'p1', slug: 'r2', name: 'Shared use', type: 'FORMULA', version: 1, topicId: null, definition: { lines: [] }, libraryRef: { itemId: 'rs', mode: 'use', pin: 'latest' } },
  { id: 'rs', projectId: 'p2', slug: 'rs', name: 'Shared item', type: 'FORMULA', version: 1, library: true, definition: { lines: [{ name: 'a', expr: '1' }] } },
  { id: 'rx', projectId: 'x1', slug: 'rx', name: 'Secret rule', type: 'FORMULA', version: 1, library: true, definition: { lines: [{ name: 'secret', expr: 'score * 42' }] } }];
const models: any[] = [{ id: 'm1', projectId: 'p1', name: 'Own model', config: { kind: 'adaptive', predictors: [], positives: ['yes'] }, metadata: {} }, { id: 'mx', projectId: 'x1', name: 'Foreign model', config: { kind: 'adaptive', predictors: [], positives: ['yes'] }, metadata: {} }];
const executions = [{ flowId: 'f1', input: { id: 'mine' } }, { flowId: 'fx', input: { nationalId: 'SECRET' } }, { operationId: 'ox', input: { body: { nationalId: 'SECRET' } } }];
const saved: any[] = []; const decisions: any[] = []; let asked: any = null;
const stub = (model: string, fns: Record<string, any>) => Object.assign((prisma as any)[model], fns);

before(() => {
  const member = { id: 'm', userId: 'u1', workspaceId: 'w1', role: 'OWNER' };
  stub('project', { findMany: async (q: any) => projects.filter(p => q.where.id?.in ? q.where.id.in.includes(p.id) : p.workspaceId === 'w1' && (q.where.id ? q.where.id === p.id : q.where.slug === p.slug)), findUnique: async (q: any) => projects.find(p => p.id === q.where.id) || null, findFirst: async (q: any) => projects.find(p => p.id === q.where.id) || null });
  stub('workspaceMember', { findUnique: async () => member, findFirst: async () => member, findMany: async () => [member] });
  stub('workspace', { findUnique: async () => ({ id: 'w1', slug: 'w', settings: {} }), findFirst: async () => ({ id: 'w1', slug: 'w', settings: {} }) });
  stub('projectMember', { findUnique: async () => null, findFirst: async () => null, findMany: async () => [] });
  stub('user', { findUnique: async () => ({ id: 'u1' }), findFirst: async () => ({ id: 'u1' }) });
  stub('flow', { findMany: async (q: any) => flows.filter(f => q.where.id?.in?.includes(f.id)), findUnique: async (q: any) => flows.find(f => f.id === q.where.id) || null, findFirst: async (q: any) => flows.find(f => f.projectId === q.where.projectId && q.where.OR.some((o: any) => o.id === f.id || o.slug === f.slug)) || null });
  stub('apiOperation', { findFirst: async (q: any) => operations.find(o => o.id === q.where.id && o.projectId === q.where.spec.projectId) || null });
  stub('rule', { findMany: async (q: any) => rules.filter(r => q.where.id?.in?.includes(r.id)), findUnique: async (q: any) => rules.find(r => r.id === q.where.id) || null, findFirst: async (q: any) => rules.find(r => (!q.where.projectId || r.projectId === q.where.projectId) && (q.where.OR ? q.where.OR.some((o: any) => o.id === r.id || o.slug === r.slug) : r.id === q.where.id)) || null });
  stub('ruleVersion', { findFirst: async () => ({ id: 'v1', version: 1, definition: { lines: [] } }), findMany: async () => [] });
  stub('vocabularyTerm', { findMany: async () => [] });
  stub('execution', { findMany: async (q: any) => { asked = q.where; return executions.filter(e => (q.where.flowId === undefined || e.flowId === q.where.flowId) && (q.where.operationId === undefined || e.operationId === q.where.operationId)); } });
  stub('model', { findUnique: async (q: any) => models.find(m => m.id === q.where.id) || null, findMany: async (q: any) => models.filter(m => q.where.id.in.includes(m.id) && org(m.projectId) === org(q.where.project.workspace.projects.some.id)), create: async (q: any) => { const m = { id: `s${models.length}`, metadata: {}, ...q.data }; models.push(m); return m; }, update: async (q: any) => { saved.push(q.where.id); return {}; } });
  stub('modelVersion', { findFirst: async () => null, findMany: async () => [] });
  stub('adaptiveDecision', { findMany: async () => [], create: async (q: any) => { const d = { id: `d${decisions.length}`, ...q.data }; decisions.push(d); return d; }, findUnique: async (q: any) => decisions.find(d => d.id === q.where.id) || null, update: async () => ({}) });
});

const run = (source: any) => createBulkRun({ projectId: 'p1', targetType: 'rule', target: 'r1', source: { kind: 'executions', ...source } }, user);
test('a bulk run reads past inputs of a named flow or operation of its own project only', async () => {
  for (const s of [{}, { flowId: undefined }, { flowId: '' }, { flowId: { not: 'x' } }, { operationId: { not: 'x' } }]) { asked = null; await assert.rejects(run(s), /name a flow/); assert.equal(asked, null); }
  for (const s of [{ flowId: 'fx' }, { flowId: 'theirs' }, { operationId: 'ox' }, { flowId: 'f1', operationId: 'ox' }]) { asked = null; await assert.rejects(run(s), /not found/i); assert.equal(asked, null); }
  await run({ flowId: 'mine' }).catch(() => {});                       // what follows the read is not the subject here
  assert.equal(asked.flowId, 'f1');
});
test('an offer set takes models of its own organization, and never scores or teaches another one', async () => {
  await assert.rejects(createSet({ projectId: 'p1', name: 'S', offers: [{ code: 'A', modelId: 'mx' }] } as any, user), /not found/i);
  models.push({ id: 'old', projectId: 'p1', name: 'Saved before', metadata: {}, config: { kind: 'nbo', offers: [{ code: 'A', modelId: 'mx', value: 1 }, { code: 'B', modelId: 'm1', value: 1 }], topN: 2, contact: {}, keyPath: 'customerId' } });
  const r: any = await decide('old', { customerId: 'c' });
  assert.deepEqual(r.ranked.map((x: any) => [x.offer, x.modelId]).sort(), [['A', null], ['B', 'm1']]);
  await outcome({ decisionId: r.decisionId, outcome: 'yes', offer: 'A' });
  decisions.push({ id: 'kept', projectId: 'p1', input: {}, offers: [{ offer: 'A', modelId: 'mx', presented: true }] });
  await outcome({ decisionId: 'kept', outcome: 'yes' });
  assert.deepEqual(saved, []);
  await outcome({ decisionId: (await decide('old', {}) as any).decisionId, outcome: 'yes', offer: 'B' });
  assert.deepEqual(saved, ['m1']);
});
test('a library reference shows an item of the same organization, not of another one', async () => {
  assert.equal(await sameOrganization('p1', 'p2'), true); assert.equal(await sameOrganization('p1', 'x1'), false); assert.equal(await sameOrganization('p1', undefined), false);
  const foreign: any = await info('r1', user); assert.equal(foreign.kind, 'missing'); assert.ok(!JSON.stringify(foreign).includes('ecret'));
  assert.equal((await info('r2', user) as any).item, 'Shared item');
});
