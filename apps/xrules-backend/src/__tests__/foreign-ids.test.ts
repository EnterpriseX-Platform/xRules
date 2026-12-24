// npx tsx --test src/__tests__/foreign-ids.test.ts
// An id in a path or a body names something of the caller's own organization, or nothing (404): members, places of a
// rule or flow, test targets and suites, snapshots, releases, connections, simulation sources, dashboards, rule specs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';

process.env.XRULES_SIGNING_KEY ||= 'a-key-for-tests-of-foreign-ids-1';

// ---- a small database behind the prisma delegates; organization 1 (w1, the caller) and 2 (w2)
const db: Record<string, any[]> = {}; let seq = 0;
const PARENT: Record<string, [string, string]> = { project: ['project', 'projectId'], workspace: ['workspace', 'workspaceId'], user: ['user', 'userId'], rule: ['rule', 'ruleId'], spec: ['apiSpec', 'specId'] };
const KIDS: Record<string, [string, string]> = { members: ['workspaceMember', 'workspaceId'], projects: ['project', 'workspaceId'] };
const eq = (v: any, c: any): boolean => c === null || typeof c !== 'object' ? (v ?? null) === c
  : Object.entries<any>(c).every(([k, x]) => k === 'equals' ? String(v).toLowerCase() === String(x).toLowerCase() : k === 'in' ? x.includes(v) : k === 'not' ? !eq(v, x) : k === 'has' ? (v || []).includes(x)
    : k === 'path' || k === 'mode' ? true : k === 'gte' ? v >= x : k === 'lt' ? v < x : false);
const hit = (row: any, w: any): boolean => Object.entries<any>(w || {}).every(([k, c]) => {
  if (c === undefined) return true;
  if (k === 'OR') return c.some((x: any) => hit(row, x));
  if (PARENT[k] && c && typeof c === 'object') { const p = (db[PARENT[k][0]] || []).find(x => x.id === row[PARENT[k][1]]); return !!p && hit(p, c); }
  if (KIDS[k] && c?.some) return (db[KIDS[k][0]] || []).some(x => x[KIDS[k][1]] === row.id && hit(x, c.some));
  if (c?.path) return c.path.reduce((o: any, p: string) => o?.[p], row[k]) === c.equals;
  if (k.includes('_') && c && typeof c === 'object') return hit(row, c);
  return eq(row[k], c);
});
const out = (row: any, q: any): any => {
  if (!row) return null; const r = { ...row };
  for (const [k, o] of Object.entries<any>({ ...q?.include, ...q?.select })) if (o && PARENT[k]) r[k] = out((db[PARENT[k][0]] || []).find(x => x.id === row[PARENT[k][1]]), o);
  return r;
};
// every model, so that no call reaches a real database
for (const m of Prisma.dmmf.datamodel.models.map(x => x.name[0].toLowerCase() + x.name.slice(1))) {
  const t = () => (db[m] ||= []); const one = async (q: any = {}) => out(t().find(r => hit(r, q.where)), q);
  const many = async (q: any = {}) => t().filter(r => hit(r, q.where)).map(r => out(r, q));
  const need = (q: any) => { const r = t().find(x => hit(x, q.where)); if (!r) throw new Error('P2025'); return r; };
  Object.assign((prisma as any)[m], { findUnique: one, findFirst: one, findMany: many, count: async (q: any) => (await many(q)).length,
    create: async (q: any) => { const r = { id: `new${++seq}`, createdAt: new Date(), updatedAt: new Date(), ...(m === 'flow' && { status: 'DRAFT', version: 1 }), ...q.data }; t().push(r); return out(r, q); },
    update: async (q: any) => out(Object.assign(need(q), q.data), q), updateMany: async (q: any) => ({ count: t().filter(r => hit(r, q.where)).map(r => Object.assign(r, q.data)).length }),
    groupBy: async (q: any) => { const m = new Map<string, any>(); for (const r of (await many(q))) { const k = q.by.map((b: string) => r[b]).join('|'); const g = m.get(k) || { ...Object.fromEntries(q.by.map((b: string) => [b, r[b]])), _max: {} }; for (const c of Object.keys(q._max || {})) if (g._max[c] === undefined || r[c] > g._max[c]) g._max[c] = r[c]; m.set(k, g); } return [...m.values()]; },
    delete: async (q: any) => { const r = need(q); db[m] = t().filter(x => x !== r); return r; } });
}
let sql: any[] = [];
Object.assign(prisma as any, { $queryRawUnsafe: async (_q: string, ...p: any[]) => { sql.push(p); return p[0] === 't1' && sql.length === 1 ? [{ id: 'e1', at: new Date(), input: { income: 1 }, output: {} }] : []; }, $executeRawUnsafe: async () => 0,
  $transaction: async (f: any) => (typeof f === 'function' ? f(prisma) : Promise.all(f)) });

const me: any = { userId: 'u1', email: 'me@one.example', tenantId: 'one', tenant: { id: 'w1', slug: 'one', role: 'OWNER' } };
const other: any = { userId: 'u2', email: 'them@two.example', tenantId: 'two', tenant: { id: 'w2', slug: 'two', role: 'OWNER' } };
const now = new Date('2026-01-01');
const rule = (id: string, projectId: string, o: any = {}) => ({ id, name: id, slug: id, alias: id, projectId, type: 'FORMULA', engine: 'rules', solver: 'rules', status: 'DRAFT', version: 1, topicId: null, folderId: null, tags: [], definition: { lines: [{ name: 'limit', expr: '777' }] }, inputSchema: {}, outputSchema: {}, createdAt: now, updatedAt: now, ...o });
const flow = (id: string, projectId: string, o: any = {}) => ({ id, name: id, slug: id, projectId, kind: 'DECISION', status: 'DRAFT', version: 1, tags: [], topicId: null, folderId: null, graph: { nodes: [], edges: [] }, createdAt: now, updatedAt: now, ...o });
const topic = (id: string, projectId: string) => ({ id, name: id, projectId, product: id, deletedAt: null, settings: {}, stages: null, shape: 'questions', createdAt: now, updatedAt: now });
const release = (id: string, projectId: string, unit: string, content: any, o: any = {}) => ({ id, name: id, projectId, status: 'PUBLISHED', createdAt: now, manifest: { format: 'xrules-unit-release', unit, kind: unit.split(':')[0], key: unit.split(':')[1], unitVersion: 1, content, pins: [], ...o } });
beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k]; sql = [];
  Object.assign(db, {
    user: [{ id: 'u1', email: me.email, name: 'Me' }, { id: 'u2', email: other.email, name: 'Them' }, { id: 'u3', email: 'third@one.example', name: 'Third' }, { id: 'u4', email: 'fourth@two.example', name: 'Fourth' }],
    workspace: [{ id: 'w1', slug: 'one', name: 'One', settings: {} }, { id: 'w2', slug: 'two', name: 'Two', settings: {} }],
    workspaceMember: [{ id: 'm1', userId: 'u1', workspaceId: 'w1', role: 'OWNER', createdAt: now }, { id: 'm3', userId: 'u3', workspaceId: 'w1', role: 'MEMBER', createdAt: now }, { id: 'm2', userId: 'u2', workspaceId: 'w2', role: 'OWNER', createdAt: now }, { id: 'm4', userId: 'u4', workspaceId: 'w2', role: 'VIEWER', createdAt: now }],
    // p1 and its sibling h1 (the shared hub) in one organization, x1 in the other
    project: [{ id: 'p1', slug: 'p1', name: 'P1', workspaceId: 'w1', visibility: 'WORKSPACE', kind: 'DECISION' }, { id: 'h1', slug: 'h1', name: 'Hub', workspaceId: 'w1', visibility: 'WORKSPACE', kind: 'INTEGRATION' }, { id: 'x1', slug: 'x1', name: 'X1', workspaceId: 'w2', visibility: 'WORKSPACE', kind: 'DECISION' }],
    topic: [topic('t1', 'p1'), topic('tx', 'x1')], folder: [{ id: 'f1', projectId: 'p1' }, { id: 'fx', projectId: 'x1' }],
    rule: [rule('r1', 'p1', { topicId: 't1' }), rule('rx', 'x1', { topicId: 'tx', definition: { lines: [{ name: 'secret', expr: 'SECRETTEXT' }] } })], flow: [flow('fl1', 'p1'), flow('flx', 'x1')],
  });
});
const gone = (e: any) => { assert.equal(e.statusCode, 404, e.stack); assert.ok(!/SECRET/.test(e.message), e.message); return true; };
const refused = (status: number) => (e: any) => { assert.equal(e.statusCode, status, e.stack); return true; };

test('members: only those of the named tenant, no role above your own, one owner stays', async () => {
  const S = await import('../services/users.service.js');
  await assert.rejects(S.updateMemberRole('w1', 'm4', 'OWNER', me), gone); await assert.rejects(S.removeMember('w1', 'm2', me), gone);
  await assert.rejects(S.updateMemberRole('w1', 'nothing', 'VIEWER', me), gone);
  await assert.rejects(S.updateMemberRole('w2', 'm4', 'ADMIN', me), gone); await assert.rejects(S.removeMember('w2', 'm4', me), gone); await assert.rejects(S.listMembers('w2', me), gone);
  assert.deepEqual(db.workspaceMember.map(m => [m.id, m.role]), [['m1', 'OWNER'], ['m3', 'MEMBER'], ['m2', 'OWNER'], ['m4', 'VIEWER']]);
  await assert.rejects(S.removeMember('w1', 'm1', me), refused(400)); await assert.rejects(S.updateMemberRole('one', 'm1', 'ADMIN', me), refused(400)); await assert.rejects(S.updateMemberRole('w1', 'm3', 'KING', me), refused(400));
  const third: any = { userId: 'u3', email: 'third@one.example' };
  await assert.rejects(S.updateMemberRole('w1', 'm3', 'ADMIN', third), refused(403));
  assert.equal((await S.updateMemberRole('one', 'm3', 'admin', me)).role, 'ADMIN');
  await assert.rejects(S.updateMemberRole('w1', 'm3', 'OWNER', third), refused(403)); await assert.rejects(S.updateMemberRole('w1', 'm1', 'VIEWER', third), refused(403)); await assert.rejects(S.removeMember('w1', 'm1', third), refused(403));
  assert.equal((await S.updateMemberRole('w1', 'm3', 'OWNER', me)).role, 'OWNER'); assert.equal((await S.updateMemberRole('w1', 'm1', 'OWNER', me)).role, 'OWNER');
  await S.removeMember('w1', 'm1', third); assert.deepEqual((await S.listMembers('w1', third)).map(m => m.id), ['m3']);
});

test('a rule goes into a topic and a folder of its own project', async () => {
  const S = await import('../services/rules.service.js'); const n = db.rule.length;
  for (const at of [{ topic_id: 'tx' }, { topic_id: 'nothing' }, { topic_id: { not: 'x' } }, { folder_id: 'fx' }]) await assert.rejects(S.createRule({ project_id: 'p1', name: 'New', ...at } as any, me), gone);
  assert.equal(db.rule.length, n);
  await assert.rejects(S.updateRule('r1', { folderId: 'fx' } as any, me), gone); assert.equal(db.rule[0].folderId, null);
  const r = await S.createRule({ project_id: 'p1', name: 'New', topic_id: 't1', folder_id: 'f1' } as any, me); assert.deepEqual([r.topicId, r.folderId], ['t1', 'f1']);
  assert.equal((await S.createRule({ project_id: 'p1', name: 'Alone' }, me)).topicId, null);
  assert.equal((await S.updateRule('r1', { folderId: 'f1', description: 'd' } as any, me)).folderId, 'f1'); assert.equal((await S.updateRule('r1', { folderId: null } as any, me)).folderId, null);
});
test('a rule of another organization answers as one that does not exist, locked or not', async () => {
  const S = await import('../services/rules.service.js'); db.rule[1].locked = true; db.rule[1].type = 'AI_AGENT';
  for (const f of [S.getRule, S.deleteRule, S.publishRule, S.getRuleVersions, S.discardDraft]) await assert.rejects(f('rx', me), gone, f.name);
  await assert.rejects(S.updateRule('rx', { name: 'x' }, me), gone); await assert.rejects(S.restoreRuleVersion('rx', 1, me), gone); await assert.rejects(S.setLock('rx', false, me), gone); await assert.rejects(S.setAlias('rx', 'a', me), gone);
  await assert.rejects(S.listRules('x1', me), gone); await assert.rejects(S.findByAlias('x1', 'rx', me), gone);
  assert.deepEqual((await S.listRules('p1', me)).map(r => r.id), ['r1']); assert.equal((await S.findByAlias('p1', 'r1', me)).id, 'r1');
});
test('a flow is created in, and restored to, a topic of its own project', async () => {
  const S = await import('../services/flows.service.js');
  for (const at of [{ topicId: 'tx' }, { folderId: 'fx' }]) await assert.rejects(S.createFlow({ projectId: 'p1', name: 'New', ...at } as any, me), gone);
  assert.equal((await S.createFlow({ projectId: 'p1', name: 'New', topicId: 't1', folderId: 'f1' } as any, me)).topicId, 't1');
  db.flow[0].status = 'ARCHIVED';
  await assert.rejects(S.restoreFlow('fl1', { topicId: 'tx' }, me), gone); assert.equal(db.flow[0].status, 'ARCHIVED');
  await S.restoreFlow('fl1', { status: 'DRAFT', topicId: 't1' }, me); assert.deepEqual([db.flow[0].status, db.flow[0].topicId], ['DRAFT', 't1']);
  db.flow[0].status = 'ARCHIVED'; await S.restoreFlow('fl1', { topicId: null }, me); assert.equal(db.flow[0].topicId, null);
});
test('moving a rule or flow keeps it within its project, also for a person of both organizations', async () => {
  const S = await import('../platform/topics.js');
  await assert.rejects(S.assign({ topicId: 'tx', kind: 'rule', id: 'r1' }, me), gone); await assert.rejects(S.assign({ topicId: 't1', kind: 'rule', id: 'rx' }, me), gone);
  db.workspaceMember.push({ id: 'm5', userId: 'u1', workspaceId: 'w2', role: 'OWNER', createdAt: now });
  for (const [kind, id] of [['rule', 'r1'], ['flow', 'fl1']] as const) await assert.rejects(S.assign({ topicId: 'tx', kind, id }, me), gone);
  await S.assign({ topicId: null, kind: 'rule', id: 'r1' }, me); assert.equal(db.rule[0].topicId, null);
  await S.assign({ topicId: 't1', kind: 'rule', id: 'r1' }, me); await S.assign({ topicId: 't1', kind: 'flow', id: 'fl1' }, me); assert.deepEqual([db.rule[0].topicId, db.flow[0].topicId], ['t1', 't1']);
});

const kase = (id: string, projectId: string, targetType: string, targetId: string, o: any = {}) => ({ id, name: id, projectId, targetType, targetId, ruleId: targetType === 'rule' ? targetId : null, input: { income: id }, expectations: [], suiteIds: [], deletedAt: null, createdAt: now, ...o });
test('test cases of a target are shown and run for people of its organization', async () => {
  const S = await import('../platform/testing.js');
  db.apiSpec = [{ id: 's1', projectId: 'p1' }, { id: 'sx', projectId: 'x1' }]; db.apiOperation = [{ id: 'o1', specId: 's1' }, { id: 'ox', specId: 'sx' }];
  db.testCase = [kase('c1', 'p1', 'topic', 't1'), kase('cx', 'x1', 'topic', 'tx'), kase('cp', 'x1', 'project', 'x1'), kase('co', 'x1', 'operation', 'ox'), kase('old', null as any, 'rule', 'rx')];
  for (const [type, id] of [['topic', 'tx'], ['topic', 'nothing'], ['project', 'x1'], ['operation', 'ox'], ['api_spec', 'sx'], ['rule', 'rx'], ['decision_flow', 'flx'], ['flow', 'flx']]) {
    await assert.rejects(S.runForTarget(type, id, 'u1'), gone); await assert.rejects(S.listForTarget(type, id, me), gone); await assert.rejects(S.saveSheet({ targetType: type, targetId: id, rows: [] }, me), gone);
  }
  await assert.rejects(S.runCase('cx', me), gone); await assert.rejects(S.runCase('old', me), gone); const { whyFails } = await import('../platform/case-changes.js'); await assert.rejects(whyFails('cx', me), gone); await assert.rejects(whyFails('old', me), gone); assert.ok(!db.auditLog?.length); assert.ok(db.testCase.every(c => !c.lastResult));
  const r = await S.runForTarget('topic', 't1', 'u1'); assert.deepEqual([r.total, r.passed, r.results[0].name, r.results[0].output.limit], [1, 1, 'c1', 777]); assert.equal(db.auditLog.length, 1);
  assert.equal((await S.runCase('c1', me)).pass, true); assert.deepEqual((await S.listForTarget('topic', 't1', me)).map(c => c.id), ['c1']);
  assert.equal((await S.saveSheet({ targetType: 'topic', targetId: 't1', rows: [{ id: 'c1', name: 'renamed', expectations: [{ kind: 'equals', path: 'limit', value: 777 }] }] }, me)).cases[0].name, 'renamed');
  assert.deepEqual(await S.listForTarget('unit_release', 'rel', me), []);                    // an approval of a release asks too: it has no cases
  assert.equal((await S.runForTarget('topic', 'tx')).total, 1);                               // the server's own run (gate, nightly) names no person
});
test('a suite runs cases of its own organization, and a case joins only those suites', async () => {
  const S = await import('../platform/testing.js'); const exp: any = [{ kind: 'equals', path: 'limit', value: 777 }];
  db.testSuite = [{ id: 'su1', projectId: 'h1', name: 'Ours' }, { id: 'sux', projectId: 'x1', name: 'Theirs' }];
  await assert.rejects(S.createCase({ name: 'n', targetType: 'rule', targetId: 'r1', input: {}, expectations: exp, suiteIds: ['sux'] }, me), gone); assert.ok(!db.testCase?.length);
  const c = await S.createCase({ name: 'n', targetType: 'rule', targetId: 'r1', input: {}, expectations: exp, suiteIds: ['su1'] }, me);
  await assert.rejects(S.updateCase(c.id, { suiteIds: ['su1', 'sux'] }, me), gone);
  db.testCase[0].suiteIds = ['su1', 'removed-suite']; assert.deepEqual((await S.updateCase(c.id, { suiteIds: ['su1', 'removed-suite'] }, me)).suiteIds, ['su1', 'removed-suite']);
  db.testCase[0].suiteIds = ['su1', 'sux'];                                                    // saved before the check was there
  assert.equal((await S.runSuite('sux', null)).totalRows, 0); assert.equal((await S.runSuite('su1', me)).totalRows, 1); await assert.rejects(S.runSuite('sux', me), gone);
});

/** one request through a router, without a server */
const ask = (router: any, url: string, headers: any = {}, user?: any) => new Promise<{ status: number; body: any }>((ok, no) => {
  const req: any = { method: 'GET', url, originalUrl: url, headers, query: {}, protocol: 'http', get: () => 'api.example', ...(user && { user, tenant: user.tenant }) };
  const res: any = { statusCode: 200, setHeader() {}, getHeader() {}, status(c: number) { this.statusCode = c; return this; }, json(b: any) { ok({ status: this.statusCode, body: b }); } };
  router(req, res, (e: any) => (e?.statusCode ? ok({ status: e.statusCode, body: e.message }) : no(e || new Error('no route'))));
});
test('rows of a snapshot are read through its own data set', async () => {
  const R = (await import('../routes/data.routes.js')).default;
  db.dataset = [{ id: 'd1', projectId: 'p1', slug: 'd1' }, { id: 'dx', projectId: 'x1', slug: 'dx' }]; db.datasetSnapshot = [{ id: 'sn1', datasetId: 'd1' }, { id: 'snx', datasetId: 'dx' }];
  db.datasetRow = [{ snapshotId: 'sn1', idx: 0, key: '1', data: { a: 1 } }, { snapshotId: 'snx', idx: 0, key: '1', data: { a: 'SECRET' } }];
  for (const p of ['d1/snapshots/snx', 'd1/snapshots/nothing', 'dx/snapshots/snx']) assert.equal((await ask(R, `/datasets/${p}/rows`, {}, me)).status, 404);
  const r = await ask(R, '/datasets/d1/snapshots/sn1/rows', {}, me); assert.deepEqual([r.status, r.body.data[0].data], [200, { a: 1 }]);
});
test('the OpenAPI of a rule asks for a key or a signed-in person of its organization, on both addresses', async () => {
  const R = (await import('../routes/openapi.routes.js')).default; const { createHash } = await import('node:crypto');
  const S = await import('../services/openapi.service.js'); await assert.rejects(S.ruleOpenapi('r1'), gone);
  const prefix = 'xr_live_';
  const key = (ws: string) => { const raw = `${prefix}test-${ws}`; (db.apiKey ||= []).push({ id: `k-${ws}`, keyHash: createHash('sha256').update(raw).digest('hex'), workspaceId: ws, active: true, scopes: ['execute'] }); return { 'x-api-key': raw }; };
  const person = (u: any) => ({ authorization: `Bearer ${jwt.sign({ userId: u.userId, email: u.email }, env.jwtSecret)}` }); const [k1, k2] = [key('w1'), key('w2')];
  for (const file of ['openapi.json', 'openapi.public.json']) {
    const url = `/rules/r1/${file}`;
    assert.equal((await ask(R, url)).status, 401); assert.equal((await ask(R, url, { 'x-api-key': `${prefix}wrong` })).status, 401);
    assert.equal((await ask(R, url, k2)).status, 404); assert.equal((await ask(R, url, person(other))).status, 404); assert.equal((await ask(R, `/rules/nothing/${file}`, k1)).status, 404);
    for (const h of [k1, person(me)]) { const r = await ask(R, url, h); assert.deepEqual([r.status, r.body.openapi, r.body['x-xrules'].ruleId], [200, '3.1.0', 'r1']); }
  }
  db.apiSpec = [{ id: 'sx', projectId: 'x1', name: 'SECRET', operations: [], basePath: 'b', version: 1, revision: 1 }]; const A = await import('../services/apispecs.service.js');
  await assert.rejects(A.openapi('sx', undefined, me), gone); assert.equal((await A.openapi('sx', 'http://h', other)).info.title, 'SECRET');
});

test('releases: adopting, sending and rolling back take a release of the project', async () => {
  const U = await import('../platform/units.js');
  db.rule.push(rule('shared', 'p1', { library: true }));
  const sharedBy = (id: string, p: string, text: string) => release(id, p, 'shared_rule:shared', { key: 'shared', rules: [{ key: 'shared', type: 'FORMULA', definition: { lines: [{ name: 'a', expr: text }] } }] });
  db.release = [sharedBy('s1', 'p1', '2'), sharedBy('sx', 'x1', 'SECRET'), release('old', 'p1', 'product:t1', { key: 't1', rules: [], topics: [] }), release('live', 'p1', 'product:t1', { key: 't1', rules: [], topics: [] }), release('relx', 'x1', 'product:t1', { key: 't1', rules: [], topics: [] })];
  db.environment = [{ id: 'e1', projectId: 'p1', name: 'UAT', slug: 'uat', overrides: { units: { 'product:t1': { releaseId: 'live', history: [{ releaseId: 'old' }, { releaseId: 'live' }] } } } }];
  await assert.rejects(U.createRelease({ projectId: 'p1', unit: 'product:t1', sharedFrom: 'sx' }, me), gone); await assert.rejects(U.adopt({ projectId: 'p1', product: 't1', sharedReleaseId: 'sx' }, me), gone); await assert.rejects(U.sendToAll('sx', me), gone);
  const back = { projectId: 'p1', env: 'UAT', unit: 'product:t1' };
  await assert.rejects(U.requestRollback({ ...back, toReleaseId: 'relx' }, me), gone); assert.ok(!db.reviewRequest?.length);
  assert.equal((await U.requestRollback({ ...back, toReleaseId: 'old' }, me)).to, 'old'); assert.equal((await U.requestRollback(back, me)).to, 'old');
  assert.equal((await U.adopt({ projectId: 'p1', product: 't1', sharedReleaseId: 's1' }, me)).sharedFrom.name, 's1'); assert.deepEqual((await U.sendToAll('s1', me)).products, []);
  db.workspaceMember[1].role = 'VIEWER'; await assert.rejects(U.sendToAll('s1', { userId: 'u3' } as any), refused(403));
  // an approval asked for before the check was there
  await assert.rejects(U.onDecision({ targetType: 'unit_rollback', projectId: 'p1', targetId: 'relx', submittedBy: 'x', snapshot: { unit: 'product:t1', area: 'products', env: 'e1', to: 'relx' } }, true, me), gone);
  assert.equal(db.environment[0].overrides.units['product:t1'].releaseId, 'live');
});
test('a release runs the topic of its own organization, whatever its content names', async () => {
  const U = await import('../platform/units.js'); const content = (id: string) => ({ unit: 'product:t1', kind: 'product', key: 't1', rules: id === 't1' ? [{ key: 'r1', id: 'r1', topic: 't1', name: 'r1', type: 'FORMULA', version: 1, definition: db.rule[0].definition }] : [], topics: [{ id, product: 't1' }], contract: { inputs: [], outputs: [] } });
  db.ruleVersion = [{ id: 'v1', ruleId: 'r1', version: 1, status: 'PUBLISHED', definition: db.rule[0].definition }];
  db.testCase = [kase('c1', 'p1', 'topic', 't1', { expectations: [{ kind: 'equals', path: 'limit', value: 1 }] }), kase('SECRET case', 'x1', 'topic', 'tx', { expectations: [{ kind: 'equals', path: 'a', value: 1 }] })];
  db.release = [release('mine', 'p1', 'product:t1', content('t1')), release('odd', 'p1', 'product:t1', content('tx'))];
  db.environment = [{ id: 'e2', projectId: 'p1', name: 'UAT', slug: 'uat', overrides: { units: { 'product:t1': { releaseId: 'odd' } } } }];
  const file = (id: string) => ({ format: 'xrules-release-bundle', body: { unit: 'product:t1', kind: 'product', key: 't1', content: content(id), pins: [], requiredEnv: [] } });
  const dry = async (id: string) => (await U.importRelease({ projectId: 'p1', env: 'UAT', file: file(id) }, me)).steps.find((s: any) => s.step === 'Dry run on target').detail;
  assert.deepEqual(await dry('tx'), { total: 0, passed: 0, failed: [] }); assert.deepEqual(await dry('t1'), { total: 1, passed: 0, failed: ['c1'] });
  await assert.rejects(U.decide({ projectId: 'p1', env: 'UAT', product: 't1', input: {} }, me), refused(400));
  db.environment[0].overrides.units['product:t1'].releaseId = 'mine'; const d = await U.decide({ projectId: 'p1', env: 'UAT', product: 't1', input: {} }, me); assert.equal(d.releaseId, 'mine'); assert.ok(d.output);
});
test('a Kafka connection is one of the organization: by slug in the project, by id also in the shared hub', async () => {
  const { encrypt } = await import('../services/connections.service.js') as any; const E = await import('../platform/events.js');
  const conn = (id: string, projectId: string) => ({ id, slug: id, projectId, type: 'KAFKA', configEnc: encrypt(JSON.stringify({ brokers: '' })) });
  db.connection = [conn('k1', 'p1'), conn('kh', 'h1'), conn('kx', 'x1')];
  await assert.rejects(E.testConnection('p1', 'kx'), /'kx' not found/); await assert.rejects(E.testConnection('p1', 'nothing'), /'nothing' not found/);
  for (const id of ['k1', 'kh']) await assert.rejects(E.testConnection('p1', id), /no brokers|settings/i);       // found; nothing to connect to in a test
});
test('simulation: fields come from traffic and files of the project', async () => {
  const S = await import('../platform/simulation.js'); const file = (id: string, projectId: string, text: string) => ({ id, projectId, name: id, format: 'csv', status: 'READY', rows: 1, bytes: Buffer.from(`${text}\n1`) });
  db.simFile = [file('file1', 'p1', 'income'), file('filex', 'x1', 'SECRET')];
  for (const s of [{ kind: 'traffic', topicId: 'tx' }, { kind: 'traffic' }, { kind: 'traffic', topicId: { not: 'x' } }, { kind: 'file', fileId: 'filex' }]) await assert.rejects(S.fields('p1', '', me, s), gone);
  for (const source of [{ kind: 'file', fileId: 'filex' }, { kind: 'traffic', topicId: 'tx', days: 7, until: now.toISOString() }] as any[]) await assert.rejects(S.check({ topicId: 't1', ref: 'draft', source }, me), gone);
  await assert.rejects(S.create({ topicId: 't1', a: 'draft', source: { kind: 'file', fileId: 'filex' } }, me), gone); assert.deepEqual(sql, []);
  assert.deepEqual((await S.fields('p1', '', me, { kind: 'file', fileId: 'file1' })).fields.map(f => f.field), ['income']);
  assert.deepEqual((await S.fields('p1', '', me, { kind: 'traffic', topicId: 't1', days: 7 })).fields.map(f => f.field), ['income']);
});
test('an optimisation varies numbers of rules of its project', async () => {
  const O = await import('../platform/optimise.js'); const param = (ruleId: string) => ({ id: 'n', label: 'n', kind: 'cell' as const, ruleId, path: 'lines.0.expr', from: 0, to: 3, original: '777', current: 777, min: 1, max: 2, step: 1 });
  const cfg = (ruleId: string): any => ({ topicId: 't1', dataset: 'd', badField: 'bad', approve: [], params: [param(ruleId)], targets: { objective: 'approval' } });
  await assert.rejects(O.start('p1', 'o', cfg('rx'), me), gone); assert.ok(!db.simulation?.length);
  db.simulation = [['rx', 'ox'], ['r1', 'o1']].map(([r, id]) => ({ id, name: id, kind: 'OPTIMISE', projectId: 'p1', status: 'SUCCESS', config: cfg(r), result: { points: [{ v: [2] }] } }));   // kept from before
  await assert.rejects(O.candidateOverrides('ox', 0, me), gone); await assert.rejects(O.createDraft('ox', 0, me), gone);
  assert.equal((await O.candidateOverrides('o1', 0, me)).definitions.r1.lines[0].expr, '2');
  await O.createDraft('o1', 0, me); assert.equal(db.rule[0].definition.lines[0].expr, '2');
});
test('a dashboard report is sent by people who may open the dashboard, and by the schedule', async () => {
  const D = await import('../platform/dashboards.js'); const dash = (id: string, projectId: string, owner: string, shared: boolean) => ({ id, name: id, projectId, owner, shared, source: { kind: 'decisions' }, spec: { widgets: [] } });
  db.dashboard = [dash('d1', 'p1', me.email, false), dash('d3', 'p1', 'third@one.example', false), dash('dx', 'x1', other.email, true)];
  for (const id of ['dx', 'd3', 'nothing']) await assert.rejects(D.sendReport(id, me), gone); assert.ok(!db.monitorNotification?.length);
  assert.deepEqual(await D.sendReport('d1', me), { sent: true }); assert.deepEqual(await D.sendReport('dx'), { sent: true }); assert.deepEqual(db.monitorNotification.map(n => n.workspaceId), ['w1', 'w2']);
});
