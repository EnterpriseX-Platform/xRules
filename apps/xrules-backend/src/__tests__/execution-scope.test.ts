// npx tsx --test src/__tests__/execution-scope.test.ts
// A run reaches only what its organization has and its person may open: rules named in scripts and flows, products, offer
// sets, models, data sets, sub-flows and simulations. What a caller sends never stands in for what the server hands over.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { executeRule, tryLocalExecutor, transformDefinitionForEngine } from '../services/execute.service.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { runArtifact, invalidateArtifacts } from '../platform/runner.js';
import { runTopic } from '../platform/topic-run.js';
import { runDiff, runReplay, runSweep } from '../services/simulations.service.js';
import executeRoutes from '../routes/execute.routes.js';
import publicRoutes from '../routes/publicExecute.routes.js';

// ---- a small database: w1 has p1, p2 and a private p3; w2 is another organization with x1
const db: Record<string, any[]> = {}; let made = 0;
const parent: Record<string, [string, string]> = { project: ['project', 'projectId'], workspace: ['workspace', 'workspaceId'] };
const children: Record<string, [string, string]> = { members: ['workspaceMember', 'workspaceId'], projects: ['project', 'workspaceId'] };
const value = (v: any, c: any): boolean => c === undefined || (c === null || typeof c !== 'object' ? (v ?? null) === c
  : Object.entries<any>(c).every(([k, x]) => (k === 'in' ? x.includes(v) : k === 'not' ? !value(v, x) : k === 'equals' ? v === x : k === 'gte' ? v >= x : k === 'mode')));
const match = (row: any, w: any = {}): boolean => Object.entries<any>(w).every(([k, c]) => {
  if (c === undefined) return true;
  if (k === 'OR') return c.some((x: any) => match(row, x));
  if (parent[k]) { const p = (db[parent[k][0]] || []).find(x => x.id === row[parent[k][1]]); return !!p && match(p, c); }
  if (children[k]) return (db[children[k][0]] || []).some(x => x[children[k][1]] === row.id && match(x, c.some));
  if (k.includes('_')) return match(row, c);                              // compound keys
  return value(row[k], c);
});
const shape = (r: any) => r && ({ ...r, ...(r.projectId && { project: (() => { const p = db.project.find(x => x.id === r.projectId); return p && { ...p, workspace: db.workspace.find(w => w.id === p.workspaceId) }; })() }), ...(r.workspaceId && { workspace: db.workspace.find(w => w.id === r.workspaceId) }) });
before(() => {
  for (const t of Prisma.dmmf.datamodel.models.map(x => x.name[0].toLowerCase() + x.name.slice(1))) {
    const rows = () => (db[t] ||= []);
    Object.assign((prisma as any)[t], {
      findUnique: async (q: any) => shape(rows().find(r => match(r, q.where))) || null, findFirst: async (q: any = {}) => shape(rows().find(r => match(r, q.where))) || null,
      findMany: async (q: any = {}) => rows().filter(r => match(r, q.where)).slice(0, q.take || 1e6).map(shape), count: async (q: any = {}) => rows().filter(r => match(r, q.where)).length,
      create: async (q: any) => { const r = { id: `new${++made}`, createdAt: new Date(), ...q.data }; rows().push(r); return shape(r); }, createMany: async () => ({ count: 0 }),
      groupBy: async (q: any) => { const m = new Map<string, any>(); for (const r of (rows().filter(r => match(r, q.where)))) { const k = q.by.map((b: string) => r[b]).join('|'); const g = m.get(k) || { ...Object.fromEntries(q.by.map((b: string) => [b, r[b]])), _max: {} }; for (const c of Object.keys(q._max || {})) if (g._max[c] === undefined || r[c] > g._max[c]) g._max[c] = r[c]; m.set(k, g); } return [...m.values()]; },
      update: async (q: any) => shape(Object.assign(rows().find(r => match(r, q.where)) || {}, q.data)), updateMany: async (q: any) => ({ count: rows().filter(r => match(r, q.where)).map(r => Object.assign(r, q.data)).length }),
      upsert: async (q: any) => { const r = { ...q.create }; rows().push(r); return r; },
    });
  }
});
const calc = (name: string, expr: string) => ({ lines: [{ name, expr }] });
const rule = (id: string, projectId: string, type: string, definition: any, o: any = {}) => ({ id, slug: id, alias: null, name: id, projectId, type, definition, version: 1, status: 'DRAFT', ruleVariables: {}, topicId: null, libraryRef: null, createdAt: new Date(), ...o });
const live = (r: any) => ({ id: `v-${r.id}`, ruleId: r.id, version: 1, status: 'PUBLISHED', definition: r.definition });
const graph = (...steps: any[]) => { const ns = [{ id: 'in', type: 'input', data: {} }, ...steps.map((s, i) => ({ id: `s${i}`, ...s })), { id: 'out', type: 'output', data: {} }]; return { nodes: ns, edges: ns.slice(1).map((n, i) => ({ id: `e${i}`, source: ns[i].id, target: n.id })) }; };
const call = (ruleSlug: string) => ({ type: 'ruleCall', data: { ruleSlug, outputAs: 'got' } });
const flow = (id: string, projectId: string, g: any, o: any = {}) => ({ id, slug: id, alias: null, name: id, projectId, graph: g, version: 1, status: 'PUBLISHED', kind: 'DECISION', topicId: null, createdAt: new Date(), ...o });
const topic = (id: string, projectId: string) => ({ id, projectId, name: id, product: null, deletedAt: null, settings: {}, stages: [] });
const offers = (id: string, projectId: string, code: string) => ({ id, slug: id, projectId, name: id, metadata: {}, config: { kind: 'nbo', offers: [{ code, value: 5 }], topN: 1, contact: {}, keyPath: 'customerId' } });
const FOREIGN = 'xforeignxforeignxforeignx';                              // looks like an id
beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k];
  invalidateArtifacts();
  Object.assign(db, {
    workspace: [{ id: 'w1', slug: 'one', settings: {} }, { id: 'w2', slug: 'two', settings: {} }],
    project: [{ id: 'p1', slug: 'p1', workspaceId: 'w1' }, { id: 'p2', slug: 'p2', workspaceId: 'w1' }, { id: 'p3', slug: 'p3', workspaceId: 'w1', visibility: 'PRIVATE' }, { id: 'x1', slug: 'x1', workspaceId: 'w2' }].map(p => ({ visibility: 'WORKSPACE', kind: 'DECISION', ...p })),
    workspaceMember: [{ id: 'm1', userId: 'u1', workspaceId: 'w1', role: 'MEMBER' }, { id: 'mx', userId: 'ux', workspaceId: 'w2', role: 'OWNER' }],
    projectMember: [], user: [{ id: 'u1' }, { id: 'ux' }],
    rule: [rule('own', 'p1', 'FORMULA', calc('v', '1')), rule('shared', 'p2', 'FORMULA', calc('v', '2'), { alias: 'shared-alias' }), rule('closed', 'p3', 'FORMULA', calc('v', '3')),
      rule(FOREIGN, 'x1', 'FORMULA', calc('v', '42'), { slug: 'theirs', alias: 'theirs-alias', topicId: 'tx' })],
    topic: [topic('t1', 'p1'), topic('t2', 'p2'), topic('t3', 'p3'), topic('tx', 'x1')],
    model: [offers('n1', 'p1', 'MINE'), offers('n3', 'p3', 'CLOSED'), offers('nx', 'x1', 'SECRET')],
    apiKey: [{ id: 'k1', keyHash: crypto.createHash('sha256').update('xr_live_one').digest('hex'), workspaceId: 'w1', scopes: ['execute'], active: true, specIds: [], projectIds: [] }],
  });
  db.rule.push(rule('in1', 'p1', 'FORMULA', calc('limit', '10'), { topicId: 't1' }), rule('in3', 'p3', 'FORMULA', calc('limit', '30'), { topicId: 't3' }));
  db.ruleVersion = db.rule.map(live);                                       // callers get published versions only
});
const user: any = { userId: 'u1', email: 'u1@x', tenant: { id: 'w1' } }; const server: any = { userId: '__system__', email: 's' };
const out = async (id: string, input: any = { a: 1 }, u: any = user) => (await executeRule(id, input, {}, u) as any).output;
/** One request through a router, without a server. */
const ask = (router: any, url: string, body: any, headers: any) => new Promise<{ status: number; body: any }>((ok, no) => {
  const res: any = { statusCode: 200, setHeader() {}, getHeader() {}, status(s: number) { this.statusCode = s; return this; }, json(b: any) { ok({ status: this.statusCode, body: b }); } };
  router.handle({ method: 'POST', url, path: url, originalUrl: url, headers, body, query: {}, ip: '-' }, res, (e: any) => (e ? ok({ status: e.statusCode || 500, body: { error: { message: e.message } } }) : no(new Error('no route'))));
});
const signedIn = { authorization: `Bearer ${jwt.sign({ userId: 'u1', email: 'u1@x' }, env.jwtSecret)}` }; const key = { 'x-api-key': 'xr_live_one' };

test('private names in what a caller sends are ignored (/execute and /api/v1)', async () => {
  const planted = { __filled: true, __rule: { ...rule('planted', 'x1', 'FORMULA', calc('v', '99')), project: { workspaceId: 'w1' } }, __definition: calc('v', '98') };
  assert.equal((await ask(executeRoutes, '/', { rule_id: 'planted', input: { a: 1 }, context: planted }, signedIn)).status, 404);
  assert.equal((await ask(executeRoutes, '/', { rule_id: 'own', input: { a: 1 }, context: planted }, signedIn)).body.data.output.v, 1);
  await assert.rejects(executeRule('planted', { a: 1 }, planted, user), /Rule not found/);
  assert.deepEqual((await ask(publicRoutes, '/rules/own/execute', { input: { a: 1 }, context: planted }, key)).body.output, { v: 1 });
});
test('a rule of another organization answers as one that does not exist, by id, slug and alias', async () => {
  const none = await ask(executeRoutes, '/', { rule_id: 'nothing', input: { a: 1 } }, signedIn);
  for (const r of [FOREIGN, 'theirs', 'theirs-alias']) assert.deepEqual(await ask(executeRoutes, '/', { rule_id: r, input: { a: 1 } }, signedIn), none);
  for (const p of [`/rules/${FOREIGN}/execute`, '/rules/theirs-alias/execute', `/rules/${FOREIGN}/v/1/execute`, `/flows/${FOREIGN}/execute`]) assert.equal((await ask(publicRoutes, p, { input: { a: 1 } }, key)).status, 404);
  await assert.rejects(out('closed'), /Rule not found/);                 // same organization, a project closed to this person
  assert.deepEqual([(await out('own')).v, (await out('shared')).v, (await out('shared-alias')).v], [1, 2, 2]);
  db.rule.unshift(rule('other-shared', 'x1', 'FORMULA', calc('v', '77'), { slug: 'shared' }));   // the same slug elsewhere does not get in the way
  assert.equal((await out('shared')).v, 2);
});
test('a rule flow finds rules of its organization, own project first, and never another one', async () => {
  const run = async (ref: string, u: any = user) => { db.rule = db.rule.filter(r => r.id !== 'rf'); db.rule.push(rule('rf', 'p1', 'RULE_FLOW', graph(call(ref)))); return (await out('rf', { a: 1 }, u)).got.v; };
  assert.deepEqual([await run('own'), await run('shared'), await run('shared-alias')], [1, 2, 2]);
  for (const r of [FOREIGN, 'theirs', 'theirs-alias']) for (const u of [user, server]) await assert.rejects(run(r, u), /not found/);
  await assert.rejects(run('closed'), /not found/); assert.equal(await run('closed', server), 3);
  db.rule.unshift(rule('copy', 'p2', 'FORMULA', calc('v', '5'), { slug: 'own' })); db.rule.unshift(rule('copyx', 'x1', 'FORMULA', calc('v', '6'), { slug: 'own' }));
  assert.equal(await run('own'), 1);
  assert.ok(!db.execution.some(e => e.ruleId === FOREIGN));
});
test('DR.solve finds rules of its organization, own project first, and never another one', async () => {
  const run = async (ref: string, u: any = user) => { db.rule = db.rule.filter(r => r.id !== 'sc'); db.rule.push(rule('sc', 'p1', 'SCRIPT', { source: `return await DR.solve(${JSON.stringify(ref)}, input)` })); return (await out('sc', { a: 1 }, u)).v; };
  assert.deepEqual([await run('own'), await run('shared'), await run('shared-alias')], [1, 2, 2]);
  for (const r of [FOREIGN, 'theirs', 'theirs-alias']) for (const u of [user, server]) await assert.rejects(run(r, u), /not found/);
  await assert.rejects(run('closed'), /not found/); assert.equal(await run('closed', server), 3);
});
const publishFlows = () => { db.flowVersion = db.flow.map(f => ({ id: `v${f.id}`, flowId: f.id, version: 1, status: 'PUBLISHED', graph: f.graph })); invalidateArtifacts(); };
test('the public flow address runs rules of the key\'s organization only', async () => {
  db.flow = [flow('f1', 'p1', graph(call('shared'))), flow('f2', 'p1', graph(call(FOREIGN)))]; publishFlows();
  assert.equal((await ask(publicRoutes, '/flows/f1/execute', { input: { a: 1 } }, key)).body.output.got.v, 2);
  const r = await ask(publicRoutes, '/flows/f2/execute', { input: { a: 1 } }, key);
  assert.notEqual(r.status, 200); assert.ok(!JSON.stringify(r.body).includes('42'));
});
test('flow steps run products and offer sets of their own organization only, and record nothing elsewhere', async () => {
  const none = async () => ({}); const run = (step: any, o: any = {}) => runFlow(graph(step), { body: { items: [{ n: 1 }] } }, none, { projectId: 'p1', ...o }) as Promise<any>;
  const product = (topicId: string) => ({ type: 'topicCall', data: { topicId, cacheMs: 0 } });
  assert.equal((await run(product('t1'))).decision.limit, 10);
  assert.equal((await run(product('t3'))).decision.limit, 30);
  db.experiment = [{ id: 'e1', projectId: 'x1', topicId: 'tx', status: 'RUNNING', deletedAt: null, percent: 0, salt: 's', changes: {} }];
  for (const s of [product('tx'), { type: 'decisionEngine', data: { topicId: 'tx' } }]) await assert.rejects(run(s), /(Topic|Product 'tx') not found/);
  assert.equal((db.experimentDecision || []).length, 0);
  const each = await run({ type: 'forEach', data: { topicId: 'tx' } }); assert.deepEqual(each.results, [null]);
  await assert.rejects(run(product('t3'), { userId: 'u1' }), /(Topic|Product 'tx') not found/);
  await assert.rejects(run(product('t1'), { projectId: undefined }), /not found/);
  const nbo = (setId: string) => ({ type: 'nextBestOffer', data: { setId } });
  assert.equal((await run(nbo('n1'))).offers.offers[0].offer, 'MINE');
  await assert.rejects(run(nbo('nx')), /Offer set( 'nx')? not found/); await assert.rejects(run(nbo('n3'), { userId: 'u1' }), /Offer set( 'nx')? not found/);
  await assert.rejects(tryLocalExecutor(rule('nr', 'p1', 'NEXT_BEST_OFFER', { setId: 'nx' }), {}, {}), /Offer set( 'nx')? not found/);
  assert.deepEqual(db.adaptiveDecision.map(d => d.projectId), ['p1']);
});
test('data set, model, connection and branch steps need a project and stay inside it', async () => {
  const none = async () => ({}); db.dataset = [{ id: 'd2', slug: 'rates', projectId: 'p2' }, { id: 'd3', slug: 'hidden', projectId: 'p3' }, { id: 'dx', slug: 'customers', projectId: 'x1' }].map(d => ({ ...d, activeSnapshotId: `s${d.id}` }));
  db.datasetSnapshot = db.dataset.map(d => ({ id: d.activeSnapshotId, datasetId: d.id, status: 'ACTIVE', createdAt: new Date() })); db.datasetRow = db.dataset.map(d => ({ snapshotId: d.activeSnapshotId, key: '7', data: { from: d.slug } }));
  const look = (dataset: string, o: any = {}) => { const g = graph({ type: 'lookup', data: { dataset, key: ['7'], outputAs: 'row' } }); g.nodes[2].data = { return: { row: '{{row}}' } }; return runFlow(g, {}, none, { projectId: 'p1', userId: 'u1', ...o }) as Promise<any>; };
  assert.equal((await look('rates')).row.from, 'rates');
  assert.equal((await look('hidden', { userId: undefined })).row.from, 'hidden');
  await assert.rejects(look('customers'), /not found/); await assert.rejects(look('hidden'), /not found/); await assert.rejects(look('rates', { projectId: undefined }), /project/);
  for (const s of [{ type: 'model', data: { model: 'nx' } }, { type: 'dblookup', data: { connection: 'c', sql: 'select 1' } }, { type: 'dbwrite', data: { connection: 'c', table: 't' } },
    { type: 'condition', data: { gateway: true, branches: [] } }, { type: 'condition', data: { branches: [{ id: 'b', condition: 'true', product: 'tx' }] } }]) await assert.rejects(runFlow(graph(s), { body: {} }, none, {}), /project|not found/);
  await assert.rejects(runFlow(graph({ type: 'model', data: { model: 'n3' } }), { body: {} }, none, { projectId: 'p1', userId: 'u1' }), /Model n3 not found/);
});
test('a sub-flow is one of the organization, open to the person it runs for', async () => {
  const sub = (f: string) => ({ type: 'callDecisionFlow', data: { flow: f } });
  db.flow = [flow('a', 'p1', graph(sub('b'))), flow('b', 'p2', graph(call('shared'))), flow('c', 'p1', graph(sub('d'))), flow('d', 'p3', graph(call('closed'))), flow('e', 'p1', graph(sub('fx'))), flow('fx', 'x1', graph())];
  assert.equal((await runArtifact('p1', 'a', { a: 1 }, { draft: true, userId: 'u1' })).error, "Flow 'b' has no published version");
  db.flowVersion = db.flow.map(f => ({ id: `v${f.id}`, flowId: f.id, version: 1, status: 'PUBLISHED', graph: f.graph })); invalidateArtifacts();
  assert.equal((await runArtifact('p1', 'a', { a: 1 }, { userId: 'u1' })).output.decision.got.v, 2);
  assert.equal((await runArtifact('p1', 'c', { a: 1 })).output.decision.got.v, 3);
  assert.match((await runArtifact('p1', 'c', { a: 1 }, { userId: 'u1' })).error!, /not found/);
  assert.match((await runArtifact('p1', 'e', { a: 1 })).error!, /not found/);
});
test('the steps of a product come from its own project only', async () => {
  db.rule.push(rule('planted', 'x1', 'FORMULA', calc('limit', '1'), { topicId: 't1' })); db.flow = [flow('pf', 'x1', graph(call('theirs')), { topicId: 't1' })];
  const r = await runTopic('t1', {}); assert.equal(r.output.limit, 10); assert.deepEqual(r.trace.map((t: any) => t.id), ['in1']);
});
test('a simulation runs a rule of its own organization that the person may open', async () => {
  db.execution = [{ id: 'ex', ruleId: FOREIGN, status: 'SUCCESS', input: { nationalId: 'SECRET' }, createdAt: new Date() }];
  const sweep = (ruleId: any, o: any = {}) => runSweep('p1', 's', { ruleId, version: 'draft', baseInput: {}, axis: 'a.b', values: [1], ...o }, user);
  for (const id of [FOREIGN, 'nothing', 'closed']) {
    for (const scope of ['rule', 'topic'] as const) await assert.rejects(sweep(id, { scope }), /Rule not found/);
    await assert.rejects(runDiff('p1', 's', { ruleId: id, versionA: 'draft', versionB: 'draft', input: {} }, user), /Rule not found/);
    await assert.rejects(runReplay('p1', 's', { ruleId: id, versionA: 'draft', versionB: 'draft' }, user), /Rule not found/);
  }
  await assert.rejects(runReplay('p1', 's', { ruleId: { not: 'x' } as any, versionA: 1, versionB: 1 }, user), /Rule not found/);
  assert.equal((db.simulation || []).length, 0);
  await assert.rejects(sweep('own', { axis: '__proto__.planted' }), /axis/); assert.equal(({} as any).planted, undefined);
  const done = (await sweep('in1', { scope: 'topic' })).result as any; assert.equal(done.points[0].output.limit, 10);
  await assert.rejects(sweep('shared'), /Rule not found/);                // the result is kept in the project: its rules only
  assert.equal(((await runDiff('p1', 's', { ruleId: 'own', versionA: 'draft', versionB: 'draft', input: { a: 1 } }, user)).result as any).diverged, false);
  assert.ok(!db.execution.some(e => e.ruleId === 'own'));                 // still a dry run
});
test('rules, flows and products that call each other in a circle end with a plain error', async () => {
  db.rule.push(rule('ra', 'p1', 'RULE_FLOW', graph({ ...call('rb'), data: { ...call('rb').data, retries: 3, retryWaitMs: 1 } })), rule('rb', 'p1', 'RULE_FLOW', graph(call('ra'))));
  await assert.rejects(out('ra'), /ends up calling itself|call each other in a circle/); assert.ok(db.execution.length <= 20);
  db.flow = [flow('la', 'p1', graph({ type: 'callDecisionFlow', data: { flow: 'la' } }))]; db.flowVersion = [{ id: 'v', flowId: 'la', version: 1, status: 'PUBLISHED', graph: db.flow[0].graph }];
  assert.match((await runArtifact('p1', 'la', {})).error!, /ends up calling itself|call each other in a circle/);
  db.rule.push(rule('tr', 'p2', 'RULE_FLOW', graph({ type: 'topicCall', data: { topicId: 't2', cacheMs: 0 } }), { topicId: 't2' }));
  await assert.rejects(runTopic('t2', {}), /ends up calling itself|call each other in a circle/);
  for (let i = 0; i < 9; i++) db.rule.push(rule(`d${i}`, 'p1', 'RULE_FLOW', graph(call(i < 8 ? `d${i + 1}` : 'own'))));
  assert.match(JSON.stringify(await out('d0')), /"v":1/);                 // a long chain without a circle still answers
});
test('a script\'s circle ends too', async () => {
  db.rule.push(rule('sa', 'p1', 'SCRIPT', { source: 'return await DR.solve("sa", input)' }));
  await assert.rejects(out('sa'), /ends up calling itself/);
});
test('names in a flow read and set data only', async () => {
  const none = async () => ({});
  await assert.rejects(runFlow(graph({ type: 'transform', data: { target: '__proto__.planted', expression: '1' } }), {}, none, { projectId: 'p1' }), /not a name/); assert.equal(({} as any).planted, undefined);
  const r: any = await runFlow(graph({ type: 'setValues', data: { fields: [{ name: 'c', from: 'input.constructor' }, { name: 'l', from: 'input.list.constructor' }, { name: 'n', from: 'input.list.n' }, { name: 'len', from: 'input.word.length' }] } }), { list: [{ n: 1 }, { n: 2 }], word: 'abc' }, none, { projectId: 'p1' });
  assert.equal(r.values.c, undefined); assert.ok(!r.values.l.some(Boolean)); assert.deepEqual(r.values.n, [1, 2]); assert.equal(r.values.len, 3);
});
test('flow steps call addresses through the checked fetch', async () => {
  const none = async () => ({});
  for (const s of [{ type: 'http', data: { url: 'http://169.254.169.254/latest' } }, { type: 'notify', data: { url: 'http://169.254.169.254/latest', wait: true } }]) await assert.rejects(runFlow(graph(s), {}, none, { projectId: 'p1' }), /cannot be called from here/);
  assert.throws(() => transformDefinitionForEngine(rule('dt', 'p1', 'DECISION_TREE', { nodes: [{ id: 'h', type: 'http', data: { url: 'http://169.254.169.254/' } }], edges: [] })), /does not run/);
  const plain = { nodes: [{ id: 'c', type: 'condition', data: {} }], edges: [] }; assert.equal(transformDefinitionForEngine(rule('dt', 'p1', 'DECISION_TREE', plain)), plain);
});
