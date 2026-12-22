// npx tsx --test src/__tests__/edge.test.ts
// Edge of the platform: outbound addresses, triggers, the path guard, the portal sign-in, act as.
import { test, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { gzipSync } from 'node:zlib';
import axios from 'axios';
import pg from 'pg';
import express from 'express';
import jwt from 'jsonwebtoken';
import { safeFetch, assertOutbound, kindOf, safeAgents, SafeSocket, safeSockets } from '../utils/safe-fetch.js';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { tenantGuard } from '../middleware/tenant.js';
import { errorHandler } from '../middleware/errorHandler.js';
import { webhook } from '../platform/triggers.js';
import { signIn } from '../services/connector.service.js';
import * as actas from '../services/actas.service.js';
import adminRoutes from '../routes/admin.routes.js';
import * as jobs from '../services/jobs.service.js';
import * as hooks from '../services/webhooks.service.js';
import { httpGet, oracleHosts, oracleConn, pgClient } from '../data/connectors.js';

const names: Record<string, string[]> = { 'outside.test': ['203.0.113.7'], 'office.test': ['10.9.8.7'], 'inside.test': ['127.0.0.1'], 'half.test': ['203.0.113.7', '169.254.169.254'],
  'engine-svc': ['10.0.0.50'], 'alias.test': ['10.0.0.50'], 'k8s.test': ['10.0.0.1'], 'www.ours.test': ['203.0.113.80'], 'neighbour.test': ['203.0.113.80'], localhost: ['::1', '127.0.0.1'] };
let looked: string[] = []; let hits: Array<{ url: string; method: string; headers: any; body: string }> = [];
let srv: http.Server; let port = 0;
const ENV = ['NODE_ENV', 'ENGINE_HUB_URL', 'XRULES_ML_URL', 'XRULES_PUBLIC_URL', 'XRULES_OUTBOUND_ALLOW', 'XRULES_OUTBOUND_PRIVATE', 'KUBERNETES_SERVICE_HOST', 'LLM_BASE_URL', 'XRULES_IDENTITY_SVC_SERVICE_HOST'];
const saved = Object.fromEntries(ENV.map(k => [k, process.env[k]]));
const setEnv = (e: Record<string, string>) => { for (const k of ENV) delete process.env[k]; Object.assign(process.env, e); };
const LIVE = { NODE_ENV: 'production', ENGINE_HUB_URL: 'http://engine-svc:50051', XRULES_PUBLIC_URL: 'https://www.ours.test', KUBERNETES_SERVICE_HOST: '10.0.0.1' };

before(async () => {
  mock.method(dns.promises, 'lookup', (async (h: string) => { looked.push(h); if (!names[h]) throw new Error(`ENOTFOUND ${h}`); return names[h].map(address => ({ address, family: net.isIP(address) })); }) as any);
  srv = http.createServer((q, s) => {
    let b = ''; q.on('data', c => b += c); q.on('end', () => {
      hits.push({ url: q.url!, method: q.method!, headers: q.headers, body: b });
      const to = /^\/to\?(.*)$/.exec(q.url!)?.[1];
      if (to) { s.writeHead(302, { location: decodeURIComponent(to) }); return s.end(); }
      if (q.url === '/loop') { s.writeHead(307, { location: '/loop' }); return s.end(); }
      if (q.url === '/zip') { s.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'set-cookie': ['a=1', 'b=2'] }); return s.end(gzipSync('{"zip":true}')); }
      if (q.url === '/none') { s.writeHead(204); return s.end(); }
      if (q.url === '/slow') return;
      s.writeHead(q.url === '/bad' ? 502 : 200, { 'content-type': 'application/json' }); s.end(JSON.stringify({ ok: true, got: b }));
    });
  });
  await new Promise<void>(ok => srv.listen(0, '127.0.0.1', ok)); port = (srv.address() as any).port;
});
after(() => { mock.restoreAll(); for (const k of ENV) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; srv.closeAllConnections(); srv.close(); });
beforeEach(() => { looked = []; hits = []; setEnv({}); });
const no = (e: any) => e.statusCode === 400 && !/\d+\.\d+|::|engine/.test(e.message);

test('outbound: kinds of address, also when IPv4 travels inside IPv6', () => {
  for (const a of ['127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '2002:7f00:1::']) assert.equal(kindOf(a), 'loopback', a);
  for (const a of ['0.0.0.0', '169.254.169.254', '224.0.0.1', '255.255.255.255', '192.0.0.192', '100.100.100.200', '::', 'fe80::1', 'fe80::1%eth0', 'ff02::1', 'fd00:ec2::254', '::ffff:169.254.169.254', '::ffff:0:169.254.169.254', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1', '2001:0:1::1']) assert.equal(kindOf(a), 'never', a);
  for (const a of ['10.1.2.3', '172.31.0.1', '192.168.1.1', '100.64.0.1', 'fd12::1', '::ffff:10.0.0.1']) assert.equal(kindOf(a), 'private', a);
  for (const a of ['172.32.0.1', '8.8.8.8', '203.0.113.7', '2606:4700::1111', '::ffff:8.8.8.8']) assert.equal(kindOf(a), 'public', a);
});
test('outbound: refused in every spelling, with one plain sentence', async () => {
  setEnv(LIVE);
  for (const u of ['http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/', 'http://localhost/', 'http://LOCALHOST./', 'http://inside.test/', 'http://half.test/', 'http://169.254.169.254/latest/meta-data',
    'http://0.0.0.0/', 'http://engine-svc:50051/', 'http://ENGINE-svc./', 'http://alias.test:9999/', 'http://10.0.0.50/', 'http://k8s.test/', 'https://www.ours.test/x', 'ftp://outside.test/', 'file:///etc/passwd', 'data:,x', 'nonsense', ''])
    { await assert.rejects(assertOutbound(u), no, u); await assert.rejects(safeFetch(u), no, u); }
  assert.equal(hits.length, 0);
  for (const u of ['https://outside.test/', 'https://neighbour.test/', 'http://office.test:8080/', 'tcp://office.test:1521', 'postgres://office.test/db']) await assertOutbound(u);
  await assert.rejects(assertOutbound('https://nobody.test/'), /not found/); await assertOutbound('https://nobody.test/', { unknownOk: true });
});
test('outbound: settings close the private network and open a named host', async () => {
  setEnv({ ...LIVE, XRULES_OUTBOUND_PRIVATE: 'deny', XRULES_OUTBOUND_ALLOW: ' Inside.test, engine-svc' });
  await assert.rejects(assertOutbound('http://office.test/'), no); await assertOutbound('https://outside.test/');
  await assertOutbound('http://engine-svc:50051/'); assert.equal((await safeFetch(`http://inside.test:${port}/a`)).status, 200);
  setEnv(LIVE); await assertOutbound('https://www.ours.test/', { allow: ['www.ours.test'] });
  setEnv({ ...LIVE, XRULES_IDENTITY_SVC_SERVICE_HOST: '10.9.8.7' }); await assert.rejects(assertOutbound('http://office.test/'), no);
});
test('outbound: developing on one machine keeps working, except for the services of the installation', async () => {
  setEnv({ ENGINE_HUB_URL: `http://localhost:${port + 1}`, XRULES_ML_URL: `http://127.0.0.1:${port + 2}` });
  assert.deepEqual(await (await safeFetch(`http://localhost:${port}/a`)).json(), { ok: true, got: '' });
  for (const p of [port + 1, port + 2]) for (const h of ['localhost', '127.0.0.1', '[::1]']) await assert.rejects(safeFetch(`http://${h}:${p}/`), no);
  await assert.rejects(safeFetch('http://169.254.169.254/'), no);
});
test('safeFetch: connects to the address that was checked, without a second look-up', async () => {
  names['turns.test'] = ['127.0.0.1'];
  const r = await safeFetch(`http://turns.test:${port}/a`); assert.equal(r.status, 200); await r.text();
  assert.equal(looked.filter(h => h === 'turns.test').length, 1); assert.equal(hits[0].headers.host, `turns.test:${port}`);
  setEnv(LIVE); await assert.rejects(safeFetch(`http://turns.test:${port}/a`), no); assert.equal(hits.length, 1);   // not through a connection kept open either
});
test('safeFetch: every redirect is checked, five at most, credentials stay at their origin', async () => {
  const to = (u: string) => `http://inside.test:${port}/to?${encodeURIComponent(u)}`;
  for (const u of ['http://169.254.169.254/', 'http://half.test/', 'file:///etc/passwd', 'http://outside.test:25/']) await assert.rejects(safeFetch(to(u)), no, u);
  await assert.rejects(safeFetch(`http://inside.test:${port}/loop`), no); assert.equal(hits.filter(h => h.url === '/loop').length, 6);
  hits = []; const r: any = await (await safeFetch(to(`http://localhost:${port}/a`), { method: 'POST', body: '{"x":1}', headers: { authorization: 'Bearer t', 'content-type': 'application/json' } })).json();
  assert.equal(r.got, ''); assert.equal(hits[0].headers.authorization, 'Bearer t'); assert.equal(hits[1].method, 'GET'); assert.equal(hits[1].headers.authorization, undefined);
  assert.equal((await safeFetch(to('/a'), { redirect: 'manual' })).status, 302);
});
test('safeFetch: answers like fetch', async () => {
  const at = (p: string) => `http://localhost:${port}${p}`;
  const z = await safeFetch(at('/zip')); assert.deepEqual(await z.json(), { zip: true }); assert.deepEqual(z.headers.getSetCookie(), ['a=1', 'b=2']);
  const p = await safeFetch(at('/a'), { method: 'POST', body: 'สวัสดี', headers: { 'Content-Length': '1' } }); assert.equal(((await p.json()) as any).got, 'สวัสดี');
  const f = await safeFetch(at('/a'), { method: 'POST', body: new URLSearchParams({ a: '1' }) }); assert.equal(((await f.json()) as any).got, 'a=1'); assert.match(hits.at(-1)!.headers['content-type'], /urlencoded/);
  assert.equal((await safeFetch(at('/none'))).status, 204); const b = await safeFetch(at('/bad')); assert.equal(b.ok, false); assert.equal(b.status, 502);
  assert.equal((await safeFetch(at('/a'), { method: 'HEAD' })).status, 200);
  await assert.rejects(safeFetch(at('/slow'), { signal: AbortSignal.timeout(50) }), { name: 'TimeoutError' });
  const c = new AbortController(); setTimeout(() => c.abort(), 30); await assert.rejects(safeFetch(at('/slow'), { signal: c.signal }), { name: 'AbortError' });
});
test('axios, Postgres and Kafka clients connect only where it is allowed', async () => {
  assert.deepEqual((await axios.get(`http://inside.test:${port}/a`, safeAgents())).data, { ok: true, got: '' });
  await assert.rejects(axios.get(`http://inside.test:${port}/to?${encodeURIComponent('http://169.254.169.254/')}`, safeAgents()), /cannot be called/);
  await assert.rejects(axios.get('http://169.254.169.254/', safeAgents()), /cannot be called/);
  setEnv(LIVE); await assert.rejects(axios.get(`http://inside.test:${port}/a`, safeAgents()), /cannot be called/);
  for (const c of [{ host: '127.0.0.1', port }, { host: 'engine-svc' }, { connectionString: 'postgres://u:p@office.test/d?host=127.0.0.1' }, { host: '/var/run/postgresql' }])
    await assert.rejects(new pg.Client({ ...c, stream: () => new SafeSocket() } as any).connect(), /cannot be called/, JSON.stringify(c));
  const kafka = (host: string, ssl?: any) => new Promise((ok, bad) => { const s = safeSockets({ host, port, ssl, onConnect: () => { s.destroy(); ok(1); } }); s.on('error', bad); });
  await assert.rejects(kafka('127.0.0.1'), /cannot be called/); await assert.rejects(kafka('engine-svc', true), /cannot be called/);
  setEnv({}); await kafka('inside.test');
});

test('connections and webhooks of an organization: refused addresses, and ordinary use', async () => {
  assert.deepEqual(oracleHosts('db.test:1521/SVC').map(h => h.replace(/:.*/, '')), ['db.test']); assert.deepEqual(oracleHosts('(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=a.test)(PORT=1))(ADDRESS=(HOST = b.test)(PORT=1)))').map(h => h.replace(/:.*/, '')).sort(), ['a.test', 'b.test']);
  setEnv(LIVE);
  await assert.rejects(oracleConn({ connectString: '169.254.169.254:1521/X', user: 'u', password: 'p' }), no);
  await assert.rejects(pgClient({ host: '127.0.0.1', port, database: 'd', user: 'u', password: 'p' }).connect(), /cannot be called/);
  await assert.rejects(httpGet({ type: 'http', cfg: { baseUrl: `http://inside.test:${port}` } } as any, '/a'), /cannot be called/);
  stub('workspaceMember', { findFirst: async () => ({ role: 'OWNER' }) }); const made: any[] = [];
  stub('webhook', { create: async (q: any) => { made.push(q.data); return { id: 'h', createdAt: new Date(), updatedAt: new Date(), ...q.data }; }, findUnique: async () => ({ id: 'h', workspaceId: 'w1', url: 'http://engine-svc:50051/', events: [], ruleIds: [] }), update: async (q: any) => ({ id: 'h', createdAt: new Date(), updatedAt: new Date(), ...q.data }) });
  const hook = (url: string) => hooks.create({ workspaceId: 'w1', name: 'n', url, events: ['execute.success'] } as any, { userId: 'u1' } as any);
  await assert.rejects(hook('http://engine-svc:50051/'), no); assert.equal(made.length, 0);
  await hook('https://outside.test/in'); await hook('http://office.test/in'); assert.equal(made.length, 2);
  await assert.rejects(hooks.update('h', { url: 'http://127.0.0.1/' }, { userId: 'u1' } as any), no); await hooks.update('h', { active: false }, { userId: 'u1' } as any);
  const deliver = async (url: string, want = 0) => { hits = []; stub('webhook', { findMany: async () => [{ id: 'h', url, secret: 's', ruleIds: [] }] }); hooks.dispatch('execute.success', { a: 1 }, { workspaceId: 'w1' }); for (let i = 0; i < 40 && !(want ? hits.length : i >= 3); i++) await new Promise(ok => setTimeout(ok, 50)); return hits.length; };
  setEnv({}); assert.equal(await deliver(`http://inside.test:${port}/in`, 1), 1); assert.match(hits[0].headers['x-xrules-signature'], /^sha256=/); assert.equal(JSON.parse(hits[0].body).data.a, 1);
  setEnv(LIVE); assert.equal(await deliver(`http://inside.test:${port}/in`), 0);
  setEnv({}); assert.deepEqual(await httpGet({ type: 'http', cfg: { baseUrl: `http://inside.test:${port}` } } as any, '/a'), { ok: true, got: '' });
});

// ---------------------------------------------------------------- one organization (w1: p1, p3 private) beside another (w2: x1)
const stub = (model: string, fns: Record<string, any>) => Object.assign((prisma as any)[model], fns);
const byId = (rows: any[]) => ({ findUnique: async (q: any) => rows.find(r => r.id === q.where.id) || null,
  findFirst: async (q: any) => rows.find(r => org(r.projectId) === q.where.project?.workspaceId && q.where.OR.some((o: any) => (o.slug ?? o.alias) === (o.slug ? r.slug : r.alias))) || null });
const projects = [{ id: 'p1', slug: 'one', workspaceId: 'w1', visibility: 'WORKSPACE' }, { id: 'p3', slug: 'three', workspaceId: 'w1', visibility: 'PRIVATE' }, { id: 'x1', slug: 'theirs', workspaceId: 'w2', visibility: 'WORKSPACE' }];
const org = (id: string) => projects.find(p => p.id === id)?.workspaceId;
const entity = (m: string, slug = true) => [['p1', 'Mine'], ['x1', 'Theirs'], ['p3', 'Hidden']].map(([projectId, n]) => ({ id: `${m}${n}`, projectId, ...(slug ? { slug: `${m}-${n}`.toLowerCase(), alias: null } : {}) }));
let role = 'MEMBER';
function organization() {
  stub('workspaceMember', { findMany: async () => [{ role, workspace: { id: 'w1', slug: 'w', name: 'W' }, user: {} }] });
  stub('workspace', { findUnique: async () => ({ id: 'w1', slug: 'w', settings: {} }) });
  stub('project', { findUnique: async (q: any) => projects.find(p => p.id === q.where.id) || null, findFirst: async (q: any) => projects.find(p => p.slug === q.where.slug && p.workspaceId === q.where.workspaceId) || null });
  stub('projectMember', { findUnique: async () => null });
  for (const m of ['rule', 'flow', 'model', 'connection', 'dataset', 'testSuite', 'scenario', 'environment', 'apiSpec']) stub(m, byId(entity(m)));
  for (const m of ['topic', 'dashboard', 'job', 'folder', 'release', 'simulation', 'reviewRequest', 'bulkRun', 'vocabularyTerm', 'alertRule', 'fileTemplate']) stub(m, byId(entity(m, false)));
  stub('testCase', byId([...entity('testCase', false), { id: 'testCaseOfRule', projectId: null, ruleId: 'ruleMine' }]));
  stub('apiOperation', byId([{ id: 'opMine', specId: 'apiSpecMine' }, { id: 'opTheirs', specId: 'apiSpecTheirs' }]));
  stub('modelVersion', byId([{ id: 'mvMine', modelId: 'modelMine' }, { id: 'mvTheirs', modelId: 'modelTheirs' }]));
}
async function guarded(run: (ask: (method: string, path: string, body?: any) => Promise<{ status: number; url?: string; project?: string }>) => Promise<void>) {
  organization(); const app = express(); app.use(express.json()); app.use(tenantGuard); app.use((q, s) => { s.json({ url: q.url, project: q.projectId }); }); app.use(errorHandler);
  const web = http.createServer(app); await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok));
  const token = jwt.sign({ userId: 'u1', isSystemAdmin: false }, env.jwtSecret);
  try {
    await run(async (method, path, body) => { const r = await fetch(`http://127.0.0.1:${(web.address() as any).port}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) }); return { status: r.status, ...(await r.json() as any) }; });
  } finally { web.closeAllConnections(); web.close(); }
}
const PATHS = (n: string) => [`/rules/rule${n}`, `/flows/flow${n}`, `/folders/folder${n}/rename`, `/test-suites/testSuite${n}`, `/datasets/dataset${n}`, `/scenarios/scenario${n}`, `/connections/connection${n}`, `/models/model${n}`, `/models/versions/mv${n}/api`, `/releases/release${n}`,
  `/environments/environment${n}`, `/simulations/simulation${n}`, `/jobs/start/flow${n}`, `/jobs/cancelAll/rule/flow${n}`, `/jobs/cancel/job${n}`, `/jobs/job${n}`, `/tools/dependencies/rule${n}`, `/platform/specs/apiSpec${n}/openapi.json`, `/platform/operations/op${n}`, `/platform/reviews/reviewRequest${n}`,
  `/platform/bulk/bulkRun${n}/rows`, `/platform/flows/flow${n}`, `/platform/topics/topic${n}`, `/platform/monitor/live/topic${n}/settings`, `/migrate/topics/topic${n}/dmn`, `/platform/dashboards/dashboard${n}`, `/platform/tests/target/topic/topic${n}`, `/platform/tests/target/api_spec/apiSpec${n}`,
  `/platform/tests/target/operation/op${n}`, `/platform/tests/target/decision_flow/flow${n}`, `/platform/tests/testCase${n}`, `/platform/suites/testSuite${n}`, `/platform/vocabulary/vocabularyTerm${n}`, `/platform/alerts/alertRule${n}`, `/platform/triggers/flow${n}/run`, `/data/connections/connection${n}`, `/data/datasets/dataset${n}/used-by`, `/data/flows/flow${n}`, `/data/file-templates/fileTemplate${n}`];
test('guard: another organization, and an id that is not there, are not found in any spelling of the path', () => guarded(async ask => {
  const odd = (p: string) => { const [, a, ...rest] = p.split('/'); const id = rest.map(x => /Mine|Theirs|Nobody/.test(x) ? x : x.toUpperCase()); return [p, `${p}/`, `/${a.toUpperCase()}/${id.join('/')}`, `/${a}//${rest.join('/')}`, `/${a}///${rest.join('//')}//?x=1`]; };
  for (const n of ['Theirs', 'Nobody']) for (const p of PATHS(n)) for (const [i, q] of odd(p).entries()) assert.equal((await ask(i % 2 ? 'POST' : 'GET', q)).status, 404, q);
  for (const p of PATHS('Mine')) for (const q of odd(p)) assert.equal((await ask('GET', q)).project, 'p1', q);
  for (const p of ['/projects/x1', '/Projects//x1/', '/projects/nobody', '/tools/drd/x1', '/tools/drd/nobody', '/JOBS/cancelall/SPACE/x1', '/migrate/projects/x1', '/platform/tests/target/project/x1', '/platform/bulk/bulkRunMine/compare/bulkRunTheirs', '/platform/bulk/bulkRunMine/Compare/nobody', '/rules/%E0%A4%A', '/rules/a%00b', '/rules/rule-theirs', '/platform/topics/topicHidden', '/flows/flowHidden'])
    assert.equal((await ask('GET', p)).status, 404, p);
}));
test('guard: every project named in a request is looked at', () => guarded(async ask => {
  for (const [p, b] of [['/platform/x?projectId=p1&project_id=x1', undefined], ['/platform/x?project_id=p1', { projectId: 'x1' }], ['/platform/x', { projectId: 'p1', project_id: 'x1' }]] as any) assert.equal((await ask('POST', p, b)).status, 404, p);
  assert.equal((await ask('GET', '/platform/x?project_id=p1&project_id=x1')).status, 400); assert.equal((await ask('POST', '/platform/x', { projectId: { not: '' } })).status, 400);
  assert.equal((await ask('GET', '/platform/x?project_id=p1')).project, 'p1'); assert.equal((await ask('GET', '/platform/x?project_id=one')).project, 'p1'); assert.equal((await ask('GET', '/platform/x?project_id=_all')).status, 200); assert.equal((await ask('GET', '/platform/x?project_id=nobody')).status, 200);
}));
test('guard: ordinary use: names of routes, slugs, roles', () => guarded(async ask => {
  for (const p of ['/rules', '/rules/compare?a=1&b=2', '/rules/by-alias/x', '/models/ml/catalogue', '/platform/reviews/counts', '/platform/topics/templates', '/platform/dashboards/templates', '/platform/dashboards/home', '/platform/dashboards/pinned', '/platform/dashboards/pref', '/platform/dashboards/starter:live', '/platform/dashboards/starter%3Alive', '/platform/vocabulary/suggest', '/platform/alerts/events', '/platform/monitor/live/topics', '/projects', '/projects/_deleted', '/platform/tests/target/other/x', '/health'])
    assert.equal((await ask('GET', p)).status, 200, p);
  for (const p of ['/folders/move-item', '/simulations/diff', '/simulations/replay', '/simulations/sweep', '/platform/topics/start', '/platform/topics/assign', '/platform/dashboards/fields', '/platform/dashboards/query', '/platform/dashboards/values', '/platform/dashboards/marks', '/platform/dashboards/export', '/platform/dashboards/pref', '/platform/tests/import', '/platform/tests/remove', '/platform/tests/restore', '/platform/tests/sheet', '/platform/vocabulary/check', '/platform/vocabulary/rules', '/platform/vocabulary/bulk', '/platform/vocabulary/ensure', '/platform/vocabulary/add-value', '/platform/alerts/evaluate', '/platform/alerts/decision', '/platform/monitor/live/rollup', '/data/datasets/upload', '/data/datasets/query'])
    assert.equal((await ask('POST', p, {})).status, 200, p);
  assert.equal((await ask('GET', '/flows/flow-mine/uses?x=/flows/flow-mine')).url, '/flows/flowMine/uses?x=/flows/flow-mine');
  assert.equal((await ask('GET', '/connections/connection-mine/')).url, '/connections/connectionMine'); assert.equal((await ask('GET', '/platform/tests/testCaseOfRule')).project, 'p1');
  role = 'VIEWER';
  assert.equal((await ask('PUT', '/Rules//ruleMine')).status, 403); assert.equal((await ask('POST', '/platform/topics/topicMine/run')).status, 200); assert.equal((await ask('POST', '/platform/Reviews/reviewRequestMine/approve/')).status, 200);
  role = 'MEMBER'; assert.equal((await ask('PUT', '/rules/ruleMine')).status, 200); assert.equal((await ask('PUT', '/PROJECTS//p1/')).status, 403); assert.equal((await ask('DELETE', '/projects/p1/Members/u')).status, 403);
}));

test('a job sends the engine no step that calls an address itself', async () => {
  const flow: any = { id: 'f', projectId: 'p1', kind: 'INTEGRATION', version: 1 }; let job: any; const sent: any[] = [];
  const post = mock.method(axios, 'post', (async (_u: string, b: any) => { sent.push(b.rule.definition); return { data: { output: { ok: 1 } } }; }) as any);
  stub('project', { findUnique: async () => projects[0], findMany: async () => [projects[0]] }); stub('workspaceMember', { findFirst: async () => ({ role: 'OWNER' }) });
  stub('flow', { findUnique: async () => flow }); stub('job', { create: async (q: any) => (job = { id: 'j', createdAt: new Date(), ...q.data }), findUnique: async () => ({ ...job, flow }), update: async (q: any) => Object.assign(job, q.data) });
  const go = async (nodes: any[]) => { flow.graph = { nodes, edges: [] }; await jobs.start('f', undefined, {}, undefined, { userId: 'u1' } as any); await new Promise(ok => setTimeout(ok, 30)); return job.state; };
  try {
    assert.equal(await go([{ id: 'a', type: 'apiInput' }, { id: 'b', type: 'http', data: { method: 'GET', url: 'http://169.254.169.254/' } }]), 'ERROR'); assert.equal(sent.length, 0);
    assert.equal(await go([{ id: 'a', type: 'apiInput' }, { id: 'b', type: 'transform' }]), 'COMPLETED'); assert.equal(sent.length, 1);
  } finally { post.mock.restore(); }
});

test('trigger address: names the organization; the earlier address answers while one trigger has the slug', async () => {
  const start = (secret: string, type = 'webhook') => ({ nodes: [{ type: 'trigger', data: { type, secret } }] });
  let rows: any[] = [{ id: 'a', org: 'one', graph: start('s3cret') }, { id: 'b', org: 'two', graph: start('s3cret') }]; const queued: any[] = [];
  stub('flow', { findFirst: async (q: any) => rows.find(r => !q.where.project || r.org === q.where.project.workspace.slug) || null, findMany: async (q: any) => rows.filter(r => q.where.slug === 'in' && q.where.status === 'PUBLISHED' && (!q.where.project || r.org === q.where.project.workspace.slug)) });
  for (const f of ['create', 'upsert']) stub('queueJob', { [f]: async (q: any) => { queued.push((q.data ?? q.create).payload.flowId); return { id: 'j' }; } });
  const call = async (organization?: string, token: any = 's3cret', slug = 'in') => (await webhook(slug, token, {}, organization)).status;
  assert.equal(await call('two'), 202); assert.equal(await call('one'), 202); assert.deepEqual(queued, ['b', 'a']);
  assert.equal(await call(), 404); assert.equal(await call('three'), 404); assert.equal(await call('one', 's3cret', 'other'), 404);
  rows = rows.slice(0, 1); assert.equal(await call(), 202);
  for (const t of ['s3cre', 's3cret ', 's3cret-and-more', 'S3cret', '', null, ['s3cret'], 'é3cret']) assert.equal(await call('one', t), 401, String(t));
  rows = [{ id: 'a', org: 'one', graph: start('', 'webhook') }, { id: 'c', org: 'one', graph: start('s3cret', 'schedule') }]; assert.equal(await call('one'), 401); assert.equal(await call('one', ''), 401);
  rows = [{ id: 'a', org: 'one', graph: start('x1') }, { id: 'c', org: 'one', graph: start('s3cret') }]; queued.length = 0; assert.equal(await call('one'), 202); assert.deepEqual(queued, ['c']);
  rows[0].graph = start('s3cret'); assert.equal(await call('one'), 409);
});

test('portal sign-in never takes in an account that exists; its own accounts and invited people go on', async () => {
  const { privateKey, publicKey } = (await import('node:crypto')).generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keys = http.createServer((_q, s) => { s.setHeader('content-type', 'application/json'); s.end(JSON.stringify({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', use: 'sig' }] })); });
  await new Promise<void>(ok => keys.listen(0, '127.0.0.1', ok));
  try {
    let user: any = null; let members: any[] = []; let logins: any[] = []; let log: any[] = [];
    stub('systemSetting', { findUnique: async () => ({ value: { enabled: true, issuer: 'https://portal.test', jwksUrl: `http://localhost:${(keys.address() as any).port}/`, allowedClients: ['gw'], trustGateway: true, autoProvision: true, defaultRole: 'MEMBER' } }) });
    stub('workspace', { findUnique: async () => ({ id: 'w1', slug: 'w' }) });
    stub('user', { findFirst: async () => user, create: async (q: any) => (user = { id: 'new', password: null, isSystemAdmin: false, ...q.data }) });
    stub('workspaceMember', { findUnique: async () => members.find(m => m.workspaceId === 'w1') || null, findFirst: async (q: any) => members.find(m => m.workspaceId !== q.where.NOT.workspaceId) || null, create: async (q: any) => { members.push(q.data); return q.data; }, update: async () => ({}) });
    stub('auditLog', { create: async (q: any) => { log.push(q.data); return q.data; }, findFirst: async (q: any) => logins.find(l => l.workspaceId === q.where.workspaceId && l.userId === q.where.userId && q.where.action === 'auth.connector.login') || null });
    const token = jwt.sign({ iss: 'https://portal.test', azp: 'gw', email: 'Person@Office.test' }, privateKey, { algorithm: 'RS256', keyid: 'k', expiresIn: '5m' });
    const enter = async (u: any, ms: any[] = [], ls: any[] = []) => { user = u && { id: 'old', email: 'person@office.test', password: null, isSystemAdmin: false, ...u }; members = ms; logins = ls; log = []; return signIn('w', { 'x-forwarded-access-token': token }) as any; };
    const refused = async (r: Promise<any>) => { const a = await r; assert.equal(a.error, 'no_account'); assert.match(a.message, /ask an administrator/i); assert.equal(a.ticket, undefined); assert.equal(log.at(-1).action, 'auth.connector.refused'); };
    const here = { id: 'm', workspaceId: 'w1', role: 'MEMBER' }, there = { id: 'n', workspaceId: 'w2', role: 'OWNER' };
    await refused(enter({ password: 'hash' })); assert.equal(members.length, 0);
    await refused(enter({ password: 'hash' }, [there])); await refused(enter({}, [there])); await refused(enter({}, [here, there])); await refused(enter({}));
    await refused(enter({ isSystemAdmin: true }, [here])); await refused(enter({ password: 'hash' }, [], [{ workspaceId: 'w1', userId: 'old' }])); await refused(enter({}, [], [{ workspaceId: 'w2', userId: 'old' }]));
    assert.ok((await enter(null)).ticket); assert.equal(user.id, 'new'); assert.equal(members.length, 1);        // first sign-in makes the account
    assert.ok((await enter({}, [here])).ticket); assert.ok((await enter({ password: 'hash' }, [here])).ticket);     // made before; invited by an administrator
    assert.ok((await enter({}, [], [{ workspaceId: 'w1', userId: 'old' }])).ticket); assert.equal(members.length, 1);
  } finally { keys.closeAllConnections(); keys.close(); }
});

test('act as: never a system administrator, and /admin is closed while acting', async () => {
  const people: any[] = [{ id: 'boss', email: 'boss@w.test', isSystemAdmin: false }, { id: 'op', email: 'op@w.test', isSystemAdmin: true }, { id: 'staff', email: 's@w.test', isSystemAdmin: false }];
  const ms = people.map(u => ({ userId: u.id, role: u.id === 'staff' ? 'MEMBER' : 'OWNER', workspace: { id: 'w1', slug: 'w', name: 'W' }, user: u }));
  stub('workspace', { findUnique: async () => ({ id: 'w1', slug: 'w', settings: { allowActAs: true } }) }); stub('auditLog', { create: async () => ({}) });
  stub('user', { findUnique: async (q: any) => people.find(p => p.id === q.where.id), findMany: async () => [] });
  stub('workspaceMember', { findMany: async (q: any) => ms.filter(m => (!q.where.userId || m.userId === q.where.userId) && (q.where.user?.isSystemAdmin === undefined || m.user.isSystemAdmin === q.where.user.isSystemAdmin)), findFirst: async (q: any) => ms.find(m => m.userId === q.where.userId) || null });
  const boss: any = { userId: 'boss', email: 'boss@w.test', tenantId: 'w' };
  await assert.rejects(actas.start(boss, 'op'), (e: any) => e.statusCode === 403);
  const r = await actas.start(boss, 'staff'); assert.equal(r.user.id, 'staff'); assert.equal((r as any).actor.userId, 'boss');
  assert.deepEqual((await actas.users(boss)).map(u => u.userId), ['boss', 'staff']);
  const app = express(); app.use('/admin', adminRoutes); app.use(errorHandler); const web = http.createServer(app); await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok));
  const ask = (claims: any) => fetch(`http://127.0.0.1:${(web.address() as any).port}/admin/users`, { headers: { authorization: `Bearer ${jwt.sign({ userId: 'op', ...claims }, env.jwtSecret)}` } }).then(x => x.status);
  try { assert.equal(await ask({ actor: { userId: 'boss' } }), 403); assert.equal(await ask({}), 200); } finally { web.closeAllConnections(); web.close(); }
});
