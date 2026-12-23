// npx tsx --test src/__tests__/caller-more.test.ts
// The second look at what callers and read-only people reach: addresses written another way, sources of a simulation, Kafka
// connections, a server's own faulty connection, and what a case says about a pinned split.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { tenantGuard } from '../middleware/tenant.js';
import { invalidateArtifacts } from '../platform/runner.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import * as conns from '../services/connections.service.js';
import * as events from '../platform/events.js';
import * as simulation from '../platform/simulation.js';
import * as testing from '../platform/testing.js';
import platformRoutes from '../routes/platform.routes.js';
import publicExecute from '../routes/publicExecute.routes.js';
import publicRead from '../routes/publicRead.routes.js';
import publicTenant from '../routes/publicTenant.routes.js';
import gateway, { invalidateRoutes } from '../routes/gateway.routes.js';
import { decideRoutes } from '../routes/experiments.routes.js';
import flowRoutes from '../routes/flows.routes.js';

let traffic: any[] = [];
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async (q: any) => (/SELECT e\.id, e\."createdAt" AS at, e\.input/.test(String(q)) ? traffic.splice(0) : []), configurable: true });   // no database is reached
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) || 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const row = (...steps: any[]) => { const ids = ['in', ...steps.map((_, i) => `s${i}`), 'out'];
  return { nodes: [{ id: 'in', type: 'input' }, ...steps.map((s, i) => ({ id: `s${i}`, ...s })), { id: 'out', type: 'output' }], edges: ids.slice(1).map((t, i) => ({ source: ids[i], target: t })) }; };
function flow(id: string, steps: any[], o: any = {}) {
  const graph = row(...steps);
  db('flow').push({ id, projectId: 'p1', slug: id, alias: null, name: id, kind: 'DECISION', status: 'PUBLISHED', version: 1, graph, topicId: null, tags: [], locked: false, challenger: null, ...at(), ...o });
  db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph, ...at() });
}
const topic = (id: string, o: any = {}) => db('topic').push({ id, projectId: 'p1', name: id, product: `${id} Card`, shape: 'questions', stages: null, settings: null, deletedAt: null, ...at(), ...o });
const testCase = (id: string, targetType: string, targetId: string, o: any = {}) => db('testCase').push({ id, projectId: 'p1', name: id, targetType, targetId, ruleId: targetType === 'rule' ? targetId : null, input: { a: 1 }, expectations: [{ kind: 'max_ms', value: 1e6 }], suiteIds: [], deletedAt: null, ...at(), ...o });
function key(id: string, o: any = {}) {
  const raw = `xr_live_${id}`;
  db('apiKey').push({ id, keyHash: createHash('sha256').update(raw).digest('hex'), prefix: id, workspaceId: 'ws1', scopes: ['execute'], specIds: [], operationIds: [], projectIds: [], rateLimitPerMin: 1000, active: true, ...o });
  return raw;
}
type Answer = { status: number; body: any };
/** One request straight into a router: no server. `guard` = the path the tenant guard sees it under, as in routes/index.ts. */
function call(router: any, url: string, o: { key?: string; body?: any; as?: any; method?: string; guard?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    const req: any = { method: o.method || 'POST', url, get path() { return this.url.split('?')[0]; }, body: o.body ?? {}, query: {}, ip: '::1', protocol: 'http', get: () => 'x',
      headers: { ...(o.key && { 'x-api-key': o.key }), ...(o.as && { authorization: `Bearer ${jwt.sign({ userId: o.as.userId, email: o.as.email, isSystemAdmin: false }, env.jwtSecret)}` }) } };
    const res: any = { statusCode: 200, setHeader: (k: string, v: any) => { headers[k.toLowerCase()] = String(v); }, getHeader: (k: string) => headers[k.toLowerCase()], status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve({ status: this.statusCode, body: b }); return this; } };
    const run = () => router.handle(req, res, (e?: any) => (e?.statusCode ? resolve({ status: e.statusCode, body: { error: { code: e.code, message: e.message } } }) : e ? reject(e) : resolve({ status: 404, body: null })));
    if (!o.guard) return run();
    req.url = o.guard + url; tenantGuard(req, res, ((e: any) => { if (e) return reject(e); req.url = req.url.slice(o.guard!.length); run(); }) as any);
  });
}
const refused = (p: Promise<any>, code: number, why: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); assert.match(e.message, why); return true; });
const WRITES = { type: 'dbWrite', data: { connection: 'core', table: 't', fields: [] } };

beforeEach(() => { reset(); invalidateArtifacts(); forgetApiKeys(); invalidateRoutes(); traffic = []; });

// ---------------------------------------------------------------- R1: a read-only member and tests that write
test('tests that write to another system need an editor, however the address is written', async () => {
  const v = person('v', 'VIEWER'), ann = person('ann'); flow('call', [WRITES]); flow('plain', []); topic('gold'); topic('silver'); flow('step', [WRITES], { topicId: 'gold' });
  flow('api', [{ type: 'topicCall', data: { topicId: 'gold' } }]); db('apiSpec').push({ id: 'a1', projectId: 'p1' }); db('apiOperation').push({ id: 'o1', specId: 'a1', flowId: 'call' }, { id: 'o2', specId: 'a1', flowId: 'api' }, { id: 'o3', specId: 'a1', flowId: 'gateway' }); flow('gateway', [{ type: 'topicCall', data: {} }]);
  const go = async (path: string, as: any, body: any = {}) => (await call(platformRoutes, path, { as, body, guard: '/platform' })).status;
  const out = ['decision_flow/call', 'decision%5Fflow/call', 'fl%6Fw/call', 'api%5Fspec/a1', 'oper%61tion/o1', 'operation/o2', 'operation/o3', 'topic/gold', 't%6Fpic/gold'].map(x => `/tests/target/${x}/run`);
  for (const p of [...out, ...out.map(x => x.replace('/tests/target', '/Tests/TARGET')), '/topics/gold/tests/run?wait=1', '/topics/gold/run']) { assert.equal(await go(p, v), 403, p); assert.equal(await go(p, ann), 200, p); }
  // the project of something else in the address or the body does not open it
  db('projectMember').push({ id: 'e2', projectId: 'p2', userId: 'v', role: 'EDITOR' }); for (const p of out) assert.equal(await go(p, v, { projectId: 'p2' }), 403, p);
  // a run that a page starts by itself is answered, and starts nothing; the same words at another address open nothing
  testCase('g1', 'topic', 'gold'); const quiet = await call(platformRoutes, '/tests/target/topic/gold/run', { as: v, body: { unasked: true }, guard: '/platform' }); assert.deepEqual([quiet.status, quiet.body.data.asks, quiet.body.data.mayRun], [200, true, false]);
  for (const p of ['/tests/target/topic/gold/run', '/tests/g1/run', '/topics/gold/tests/run?wait=1']) assert.equal(await go(p, v, { request: true, ...(!p.includes('target') && { unasked: true }) }), 403, p); db('testCase').splice(0);
  for (const p of ['decision_flow/plain', 'decision%5Fflow/plain', 'topic/silver']) assert.equal(await go(`/tests/target/${p}/run`, v), 200, p);
  for (const p of ['/topics/silver/tests/run?wait=1', '/topics/silver/run']) assert.equal(await go(p, v), 200, p);
  // a product that a For each runs for every item, and one a decision step names; the flow or the rule a For each names comes before its product, as in the run
  flow('each', [{ type: 'forEach', data: { topicId: 'gold', list: 'input.items' } }]); flow('engine', [{ type: 'decisionEngine', data: { topicId: 'gold' } }]); flow('outer', [{ type: 'callDecisionFlow', data: { flow: 'each' } }]); topic('box'); flow('inbox', [{ type: 'forEach', data: { topicId: 'gold' } }], { topicId: 'box' });
  flow('quiet', [{ type: 'forEach', data: { topicId: 'silver' } }]); flow('named', [{ type: 'forEach', data: { flow: 'plain', topicId: 'gold' } }]);
  for (const [type, id, out] of [['decision_flow', 'each', true], ['decision_flow', 'engine', true], ['decision_flow', 'outer', true], ['topic', 'box', true], ['decision_flow', 'quiet', false], ['decision_flow', 'named', false]] as const) assert.equal(await testing.testsReachOut(type, id), out, id);
  assert.equal(await go('/tests/target/decision_flow/each/run', v), 403); assert.equal(await go('/tests/target/decision_flow/quiet/run', v), 200);
  assert.equal(await testing.testsReachOut('something', 'x'), true, 'a kind nobody knows is not taken for harmless');
});
test('the guard knows an address in any case: the project of what it names is still asked', async () => {
  const v = person('v', 'VIEWER'); testCase('c1', 'rule', 'r1'); db('testSuite').push({ id: 's1', projectId: 'p1', name: 's', deletedAt: null });
  const at = (method: string, path: string) => call({ handle: (_q: any, res: any) => res.json(0) }, path, { as: v, method, guard: '/platform' }).then(r => r.status);
  for (const p of ['/suites/s1/run', '/Suites/s1/run', '/SUITES/s1/remove']) assert.equal(await at('POST', p), 403, p);
  assert.equal(await at('PUT', '/TESTS/c1'), 403); db('project').find(p => p.id === 'p1').visibility = 'PRIVATE'; assert.equal(await at('GET', '/Suites/s1'), 404);
});

// ---------------------------------------------------------------- R2: the sources of a simulation
test('a simulation reads files and recorded calls of its own project only', async () => {
  const v = person('v', 'VIEWER'); topic('gold'); topic('loan', { projectId: 'p2' }); topic('theirs', { projectId: 'x1' });
  for (const [id, projectId] of [['f1', 'p1'], ['f2', 'p2'], ['fx', 'x1']]) db('simFile').push({ id, projectId, name: id, format: 'csv', status: 'READY', rows: 1, bytes: Buffer.from('nationalId,income\n1101,50000\n') });
  const fields = async (source: any) => { traffic = [{ id: 'e', at: new Date(), input: { income: 1 }, output: {} }]; return (await simulation.fields('p1', '', v, source)).fields.map((f: any) => f.field); };
  assert.deepEqual(await fields({ kind: 'file', fileId: 'f1' }), ['nationalId', 'income']); assert.deepEqual(await fields({ kind: 'traffic', topicId: 'gold', days: 7 }), ['income']);
  for (const fileId of ['f2', 'fx', 'nobody', undefined]) await refused(fields({ kind: 'file', fileId }), 404, /^File not found$/);
  for (const topicId of ['loan', 'theirs', 'nobody', undefined]) await refused(fields({ kind: 'traffic', topicId, days: 7 }), 404, /^Product not found$/);
  await refused(simulation.check({ topicId: 'gold', ref: 'draft', source: { kind: 'file', fileId: 'fx' } }, v), 404, /^File not found$/);
  // a query typed here reads another system: an editor's, also when the guard was shown another project
  for (const p of [fields({ kind: 'sql', connection: 'core', sql: 'select 1' }), simulation.check({ topicId: 'gold', ref: 'draft', source: { kind: 'sql', connection: 'core', sql: 'select 1' } }, v)]) await refused(p, 403, /viewer/);
});

// ---------------------------------------------------------------- R9: Kafka connections
test('a Kafka connection that is missing, of another project, without brokers or not readable says so', async () => {
  const kafka = (id: string, cfg: any, o: any = {}) => db('connection').push({ id, projectId: 'p1', slug: `${id}-slug`, name: id, type: 'KAFKA', configEnc: typeof cfg === 'string' ? cfg : conns.encrypt(JSON.stringify(cfg)), ...at(), ...o });
  kafka('loans', { brokers: 'h:1' }, { projectId: 'p2' }); kafka('theirs', { brokers: 'h:1' }, { projectId: 'x1' }); kafka('empty', { envs: { UAT: { clientId: 'x' } } }); kafka('lost', 'A'.repeat(64)); kafka('prod', { envs: { PROD: { brokers: 'h:1' } } });
  const go = (ref: any) => events.testConnection('p1', ref);
  for (const ref of ['loans', 'loans-slug', 'theirs', 'nobody']) await refused(go(ref), 404, new RegExp(`^Kafka connection '${ref}' not found$`));
  for (const ref of ['', undefined]) await refused(go(ref), 400, /^Pick a Kafka connection first$/);
  for (const ref of ['empty', 'empty-slug']) await refused(go(ref), 400, /has no brokers/);
  await refused(go('lost'), 400, /stored settings of lost cannot be read on this server/); await refused(go('prod'), 400, /prod: Connection has no settings for environment UAT/);
  await refused(events.publish({ id: 'f', projectId: 'p1', slug: 'f' }, { type: 'kafka', topic: 't' } as any, [{}]), 400, /Pick a Kafka connection first/);
});

// ---------------------------------------------------------------- R13: the server's own connection is wrong
test('a caller does not hear 404, 400 or the name of a connection that is wrong on the server; the record keeps all of it', async () => {
  const step = (connection: string) => ({ type: 'dbLookup', data: { connection, sql: 'select 1' } }); const k = key('k', { scopes: ['execute', 'read'] }), op = key('op', { operationIds: ['o1'] });
  db('connection').push({ id: 'c1', projectId: 'p1', slug: 'core', name: 'Core', type: 'POSTGRES', configEnc: 'A'.repeat(64), ...at() });
  flow('gone', [step('vault')]); flow('lost', [step('core')]); flow('outer', [{ type: 'callDecisionFlow', data: { flow: 'gone', outputAs: 'x' } }]); topic('gold'); flow('of-gold', [step('vault')], { topicId: 'gold' });
  db('rule').push({ id: 'r1', projectId: 'p1', slug: 'r1', alias: null, name: 'r1', type: 'SCRIPT', status: 'PUBLISHED', version: 1, tags: [], topicId: null, definition: { source: 'return 1' }, ...at() }); db('ruleVersion').push({ id: 'v1', ruleId: 'r1', version: 1, status: 'PUBLISHED', definition: { source: 'return 1' } });
  const mute = /vault|Core|stored settings|not found/;
  for (const [id, kept] of [['gone', /Connection 'vault' not found/], ['lost', /stored settings of Core cannot be read/], ['outer', /Connection 'vault' not found/]] as const) {
    db('execution').length = 0; const r = await call(publicExecute, `/flows/${id}/execute`, { key: k });
    assert.deepEqual([r.status, r.body.success, r.body.error.code], [500, false, 'FLOW_ERROR'], JSON.stringify(r)); assert.match(r.body.error.message, /connection/); assert.doesNotMatch(JSON.stringify(r.body), mute);
    const e = db('execution').find(x => x.flowId === id); assert.match(e.error, kept);
    // read back later: the same words
    e.id = `c${'0'.repeat(24)}`; (prisma.workspace as any).findUnique = async () => ({ id: 'ws1', suspended: false }); (prisma.apiOperation as any).findMany = async () => [];
    try { const past = await call(publicTenant, `/bank-two/v1/decisions/${e.id}`, { key: k, method: 'GET' }); assert.equal(past.status, 200); assert.equal(past.body.error, r.body.error.message); } finally { restore(); }
  }
  const t = await call(decideRoutes, '/topics/gold/decide', { key: k, body: { input: { a: 1 } } }); assert.deepEqual([t.status, t.body.error.code], [500, 'STEP_FAILED']); assert.doesNotMatch(JSON.stringify(t.body), mute);
  db('apiSpec').push({ id: 'a1', workspaceId: 'ws1', projectId: 'p1', status: 'PUBLISHED', basePath: 'calls', version: 1 }); db('apiOperation').push({ id: 'o1', specId: 'a1', flowId: 'gone', method: 'POST', path: '/go' });
  const g = await call(gateway, '/demo/calls/v1/go', { key: op }); assert.equal(g.status, 500); assert.doesNotMatch(JSON.stringify(g.body), mute);
  // what a caller can act on stays as it was, and a person in the Studio reads the full text
  db('flow').push({ ...get('flow', 'gone'), id: 'draft', slug: 'draft', status: 'DRAFT' }); assert.deepEqual([(await call(publicExecute, '/flows/draft/execute', { key: k })).status, (await call(publicExecute, '/flows/nobody/execute', { key: k })).status], [400, 404]);
  await refused(conns.resolveBySlug('p1', 'vault'), 404, /^Connection 'vault' not found$/);
});
const own = { workspace: (prisma.workspace as any).findUnique, operation: (prisma.apiOperation as any).findMany };
const restore = () => { (prisma.workspace as any).findUnique = own.workspace; (prisma.apiOperation as any).findMany = own.operation; };

// ---------------------------------------------------------------- R8: the gateway
test('the gateway: an operation the key does not name is refused as before, one of another organization does not exist', async () => {
  flow('mine', []); flow('theirs', [], { projectId: 'x1' });
  db('apiSpec').push({ id: 'a1', workspaceId: 'ws1', projectId: 'p1', status: 'PUBLISHED', basePath: 'mine', version: 1 }, { id: 'ax', workspaceId: 'ws2', projectId: 'x1', status: 'PUBLISHED', basePath: 'theirs', version: 1 });
  db('apiOperation').push({ id: 'o1', specId: 'a1', flowId: 'mine', method: 'POST', path: '/go' }, { id: 'o2', specId: 'a1', flowId: 'mine', method: 'POST', path: '/other' }, { id: 'ox', specId: 'ax', flowId: 'theirs', method: 'POST', path: '/go' });
  const k = key('k', { operationIds: ['o1'] }); const go = (url: string) => call(gateway, url, { key: k }).then(r => [r.status, r.body.error?.code]);
  assert.equal((await go('/demo/mine/v1/go'))[0], 200); assert.deepEqual(await go('/demo/mine/v1/other'), [403, 'FORBIDDEN']);
  for (const url of ['/other/theirs/v1/go', '/theirs/v1/go']) assert.deepEqual(await go(url), [404, 'NOT_FOUND'], url);
});

test('the catalogue lists the rules of the key\'s projects, and the OpenAPI the APIs a limited key may call', async () => {
  for (const [id, projectId] of [['mine', 'p1'], ['loans', 'p2'], ['theirs', 'x1']]) db('rule').push({ id, projectId, slug: id, alias: null, name: id, type: 'SCRIPT', status: 'PUBLISHED', version: 1, tags: [], ...at() });
  db('apiOperation').push({ id: 'o1', specId: 'a1' }, { id: 'o2', specId: 'a2' }); const scopes = ['read', 'execute'];
  const rules = prisma.rule as any, specs = prisma.apiSpec as any, ws = prisma.workspace as any; const was = [rules.findMany, specs.findMany, specs.findFirst, ws.findUnique]; let asked: any;
  rules.findMany = (a: any) => { const { versions: _v, ...where } = a.where; return was[0]({ ...a, where }); }; specs.findMany = async (a: any) => { asked = a.where.id?.in; return []; }; specs.findFirst = async () => ({ id: 'a2', name: 'Two' }); ws.findUnique = async () => ({ id: 'ws1', suspended: false });
  try {
    const names = async (k: string) => (await call(publicRead, '/rules', { key: k, method: 'GET' })).body.data?.map((x: any) => x.id).sort();
    assert.deepEqual(await names(key('one', { projectIds: ['p1'], scopes })), ['mine']); assert.deepEqual(await names(key('all', { scopes })), ['loans', 'mine']); assert.equal(await names(key('api', { operationIds: ['o1'], scopes })), undefined);
    const docs = async (k: string, path = 'openapi.json') => { asked = 'nothing'; const r = await call(publicTenant, `/bank-three/v1/${path}`, { key: k, method: 'GET' }); return [r.status, asked]; };
    assert.deepEqual(await docs('xr_live_all'), [200, undefined]); assert.deepEqual(await docs(key('both', { specIds: ['a3'], operationIds: ['o1'] })), [200, ['a3', 'a1']]); assert.deepEqual(await docs(key('gone', { operationIds: ['deleted'] })), [200, []]);
    assert.deepEqual(await docs('xr_live_api', 'apis/two/openapi.json'), [404, 'nothing']); assert.deepEqual(await docs('xr_live_all', 'apis/two/openapi.json'), [200, ['a2']]);
  } finally { [rules.findMany, specs.findMany, specs.findFirst, ws.findUnique] = was; }
});

// ---------------------------------------------------------------- a pinned split
test('a case says when a split is pinned to something that is no arm, and keeps its pass or fail', async () => {
  person('ann'); const arms = [{ label: 'A', percent: 50, sets: { rate: 1 } }, { label: 'B', percent: 50, sets: { rate: 2 } }]; topic('gold');
  const rule = (id: string, o: any = {}) => db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: 'Pricing', type: 'FORMULA', status: 'DRAFT', version: 1, tags: [], topicId: null, definition: { lines: [{ name: 'offer', table: { kind: 'split', key: 'id', arms } }] }, ...at(), ...o });
  rule('r1'); rule('r2', { topicId: 'gold' });
  for (const [type, id] of [['rule', 'r1'], ['topic', 'gold']] as const) for (const [pin, want, pass] of [['A', 'A', true], ['Z', 'Z', true], ['Z', 'A', false]] as const) {
    db('testCase').length = 0; testCase('c', type, id, { input: { id: 'c1', 'Split.offer': pin }, expectations: [{ kind: 'equals', path: 'offer', value: want }] });
    const r = await testing.runCase('c'); const notes = r.checks.slice(1); assert.equal(r.pass, pass, JSON.stringify(r)); assert.equal(get('testCase', 'c').lastStatus, pass ? 'PASS' : 'FAIL');
    assert.deepEqual(notes.map((x: any) => [x.ok, x.word, x.message]), pin === 'A' ? [] : [[true, 'offer', `${type === 'topic' ? 'Pricing: ' : ''}Split.offer is pinned to "Z", which is not one of its arms (A, B)`]], type);
  }
  // the note is not counted as an expected value in the history
  await testing.runForTarget('topic', 'gold', 'ann'); assert.deepEqual(Object.keys(db('auditLog').at(-1).details.fields), ['offer']);
});

// ---------------------------------------------------------------- the versions of a flow
test('the versions of a flow, newest first, for whoever may open its project', async () => {
  const ann = person('ann'); flow('call', []); flow('theirs', [], { projectId: 'x1' }); db('flowVersion').push({ id: 'v2', flowId: 'call', version: 2, status: 'PUBLISHED', graph: row(WRITES), message: 'second', ...at() });
  const go = (id: string) => call(flowRoutes, `/${id}/versions`, { as: ann, method: 'GET' });
  const r = await go('call'); assert.deepEqual(r.body.data.map((v: any) => [v.version, v.status, v.graph.nodes.length]), [[2, 'PUBLISHED', 3], [1, 'PUBLISHED', 2]]);
  assert.equal((await go('theirs')).status, 404); assert.equal((await go('nobody')).status, 404);
});
