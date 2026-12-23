// npx tsx --test src/__tests__/caller-safety.test.ts
// What a caller reaches: an API key on every public route, a person who tries a flow or brings one back, a read-only member who
// runs tests, and a bulk run that reads recorded inputs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { tenantGuard } from '../middleware/tenant.js';
import { invalidateArtifacts } from '../platform/runner.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import * as bulk from '../platform/bulk.js';
import * as flows from '../services/flows.service.js';
import * as testing from '../platform/testing.js';
import { addAlert, recordOutcomes } from '../platform/decision-monitor.js';
import publicExecute from '../routes/publicExecute.routes.js';
import { decideRoutes } from '../routes/experiments.routes.js';
import { adaptivePublic } from '../routes/adaptive.routes.js';
import flowRoutes from '../routes/flows.routes.js';
import eventsRoutes from '../routes/events.routes.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) || 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const row = (steps: any[]) => { const ids = ['in', ...steps.map((_, i) => `s${i}`), 'out'];
  return { nodes: [{ id: 'in', type: 'input' }, ...steps.map((s, i) => ({ id: `s${i}`, ...s })), { id: 'out', type: 'output' }], edges: ids.slice(1).map((t, i) => ({ source: ids[i], target: t })) }; };
function rule(id: string, text: string, o: any = {}) {
  const definition = { source: `return ${JSON.stringify(text)}` };
  db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: id, type: 'SCRIPT', status: 'PUBLISHED', version: 1, tags: [], topicId: null, definition, ...at(), ...o });
  db('ruleVersion').push({ id: `v-${id}`, ruleId: id, version: 1, status: 'PUBLISHED', definition });
}
function flow(id: string, steps: any[], o: any = {}) {
  const graph = row(steps);
  db('flow').push({ id, projectId: 'p1', slug: id, alias: null, name: id, kind: 'DECISION', status: 'PUBLISHED', version: 1, graph, topicId: null, tags: [], locked: false, challenger: null, ...at(), ...o });
  db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph });
}
const topic = (id: string, o: any = {}) => db('topic').push({ id, projectId: 'p1', name: id, product: `${id} Card`, shape: 'questions', stages: null, settings: null, deletedAt: null, ...at(), ...o });
function key(id: string, o: any = {}) {
  const raw = `xr_live_${id}`;
  db('apiKey').push({ id, keyHash: createHash('sha256').update(raw).digest('hex'), prefix: id, workspaceId: 'ws1', scopes: ['execute'], specIds: [], operationIds: [], projectIds: [], rateLimitPerMin: 100, active: true, ...o });
  return raw;
}
type Answer = { status: number; body: any; headers: Record<string, string> };
/** One request straight into a router: no server. */
function call(router: any, url: string, o: { key?: string; body?: any; user?: any; auth?: string; method?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    const req: any = { method: o.method || 'POST', url, get path() { return this.url; }, headers: { ...(o.key && { 'x-api-key': o.key }), ...(o.auth && { authorization: o.auth }) }, body: o.body ?? {}, query: {}, ip: '::1', protocol: 'http', get: () => 'x', user: o.user };
    const res: any = { statusCode: 200, setHeader: (k: string, v: any) => { headers[k.toLowerCase()] = String(v); }, getHeader: (k: string) => headers[k.toLowerCase()],
      status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve({ status: this.statusCode, body: b, headers }); return this; } };
    router.handle(req, res, (e?: any) => (e?.statusCode ? resolve({ status: e.statusCode, body: { error: { code: e.code, message: e.message } }, headers }) : reject(e || new Error('no answer'))));
  });
}
/** A signed-in route without its first handler (the sign-in), as its person. */
async function route(router: any, path: string, user: any, body: any, params: any = {}): Promise<any> {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route.methods.post); let out: any;
  await new Promise<void>((yes, no) => { const res: any = { status: () => res, json: (x: any) => { out = x.data; yes(); } }; layer.route.stack.at(-1).handle({ headers: {}, query: {}, params, body, user }, res, (e: any) => (e ? no(e) : yes())); });
  return out;
}
const refused = (p: Promise<any>, code: number, why?: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); if (why) assert.match(e.message, why); return true; });

beforeEach(() => { reset(); invalidateArtifacts(); forgetApiKeys(); });

// ---------------------------------------------------------------- one check for every public route
/** Everything in this organization a key can name, one of another organization, and one nobody has: [router, path of an id, body] */
function publicWorld() {
  for (const [p, n] of [['p1', 'mine'], ['p2', 'loans'], ['x1', 'theirs']] as const) {
    rule(`r-${n}`, n, { projectId: p }); flow(`f-${n}`, [], { projectId: p }); topic(`t-${n}`, { projectId: p }); rule(`tr-${n}`, n, { projectId: p, topicId: `t-${n}` });
    db('model').push({ id: `s-${n}`, projectId: p, name: n, config: { kind: 'nbo', offers: [{ code: 'A', value: 1 }], topN: 1, keyPath: 'customerId' }, ...at() });
    db('adaptiveDecision').push({ id: `d-${n}`, projectId: p, setId: `s-${n}`, input: {}, offers: [{ offer: 'A', presented: true }], outcome: null, ...at() });
  }
}
const ROUTES: [any, (n: string) => string, (n: string) => any][] = [
  [publicExecute, n => `/rules/r-${n}/execute`, () => ({ input: {} })], [publicExecute, n => `/rules/r-${n}/batch-execute`, () => ({ inputs: [{}] })], [publicExecute, n => `/rules/r-${n}/v/1/execute`, () => ({ input: {} })],
  [publicExecute, n => `/flows/f-${n}/execute`, () => ({})], [decideRoutes, n => `/topics/t-${n}/decide`, () => ({ input: { a: 1 } })],
  [adaptivePublic, n => `/offer-sets/s-${n}/decide`, () => ({ input: { customerId: 'c' } })], [adaptivePublic, () => '/adaptive/outcomes', n => ({ decisionId: `d-${n}`, outcome: 'accepted' })]];

test('every route of the public routers is in the list these tests go through', () => {
  const paths = [publicExecute, decideRoutes, adaptivePublic].flatMap((r: any) => r.stack.filter((l: any) => l.route).flatMap((l: any) => l.route.path));
  assert.equal(paths.length, ROUTES.length, `a new public route needs a line in ROUTES: ${paths}`);
});
test('a key reaches what is in its organization and projects; the rest answers 404 like an id nobody has', async () => {
  for (const [router, path, body] of ROUTES) {
    publicWorld(); const all = key('all'), one = key('one', { projectIds: ['p1'] });
    const go = (n: string, k: string) => call(router, path(n), { key: k, body: body(n) });
    assert.equal((await go('mine', one)).status, 200, `${path('mine')}: ${JSON.stringify((await go('mine', all)).body)}`);
    assert.equal((await go('loans', all)).status, 200, path('loans'));
    const nobody = await go('nobody', all); assert.equal(nobody.status, 404, path('nobody'));
    assert.deepEqual([await go('theirs', all).then(r => [r.status, r.body]), await go('loans', one).then(r => [r.status, r.body])], [[404, nobody.body], [404, nobody.body]], path('theirs'));
    reset(); forgetApiKeys(); invalidateArtifacts();
  }
});
test('the execute scope, the limit to chosen REST APIs and the calls a minute hold on every one of them', async () => {
  publicWorld();
  for (const [i, [router, path, body]] of ROUTES.entries()) {
    const go = (k: string, n = 'mine') => call(router, path(n), { key: k, body: body(n) });
    for (const n of ['mine', 'nobody']) {                                       // the refusal does not tell which names exist
      assert.deepEqual((await go(key(`read-${i}${n}`, { scopes: ['read'] }), n)).body.error.code, 'FORBIDDEN', path(n));
      for (const o of [{ specIds: ['a'] }, { operationIds: ['o'] }]) { const r = await go(key(`api-${i}${n}${Object.keys(o)}`, o), n); assert.deepEqual([r.status, r.body.error.code], [403, 'KEY_LIMITED_TO_APIS'], path(n)); }
    }
    const k = key(`slow-${i}`, { rateLimitPerMin: 1 });
    const first = await go(k); assert.notEqual(first.status, 429); assert.equal(first.headers['ratelimit-limit'], '1', path('mine'));
    const second = await go(k); assert.deepEqual([second.status, second.body.error.code], [429, 'RATE_LIMITED'], path('mine')); assert.ok(second.headers['retry-after']);
    assert.equal((await go('')).status, 401); assert.equal((await go('xr_live_nobody')).status, 401);
    assert.equal((await go('', 'nobody')).status, 401, 'without a key the answer does not tell which names exist');
  }
});
test('a refused call writes nothing: no decision counted, nothing learnt', async () => {
  publicWorld(); const was = JSON.stringify([db('adaptiveDecision'), db('model')]);
  for (const [k, n] of [[key('a', { specIds: ['s'] }), 'mine'], [key('b', { projectIds: ['p2'] }), 'mine'], [key('c'), 'theirs']] as const) for (const [router, path, body] of ROUTES.slice(5)) assert.ok((await call(router, path(n), { key: k, body: body(n) })).status >= 400);
  assert.equal(JSON.stringify([db('adaptiveDecision'), db('model')]), was);
});
test('deciding a product with a sign-in: another organization and an unknown id are the same answer', async () => {
  publicWorld(); person('ann'); const { default: jwt } = await import('jsonwebtoken'); const { env } = await import('../config/env.js');
  const auth = `Bearer ${jwt.sign({ userId: 'ann', email: 'ann@x' }, env.jwtSecret)}`;
  const go = (n: string) => call(decideRoutes, `/topics/t-${n}/decide`, { auth, body: { input: { a: 1 } } });
  assert.equal((await go('mine')).status, 200);
  assert.deepEqual([(await go('theirs')).status, (await go('theirs')).body], [404, (await go('nobody')).body]);
});
test('outcomes of a limited key: only for decisions of its own APIs and projects, the others are not found', async () => {
  const q = (prisma as any).$queryRawUnsafe;
  const e = (id: string, o: any) => ({ id, req: null, at: new Date(), output: {}, topic: 't1', ws: 'ws1', project: 'p1', spec: 's1', op: 'o1', ...o });
  Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (sql: string) => (/FROM executions e/.test(sql) ? [e('a', {}), e('b', { spec: 's2', op: 'o2' }), e('c', { spec: null, op: null, project: 'p2', topic: 't2' }), e('d', { ws: 'ws2' })] : []), configurable: true });
  try {
    topic('t1'); topic('t2', { projectId: 'p2' }); for (const [t, p] of [['t1', 'p1'], ['t2', 'p2']]) db('decisionMonitorProfile').push({ topicId: t, projectId: p, approveOutcomes: [], keyFields: [], cuts: {} });
    const stored = async (k?: any) => (await recordOutcomes('ws1', ['a', 'b', 'c', 'd'].map(decisionId => ({ decisionId, outcome: 'good' })), k)).results.filter(r => r.status === 'stored').map(r => r.decisionId).join('');
    assert.equal(await stored(), 'abc'); assert.equal(await stored({ specIds: [], operationIds: [], projectIds: [] }), 'abc');
    assert.equal(await stored({ specIds: ['s1'] }), 'a'); assert.equal(await stored({ operationIds: ['o2'] }), 'b'); assert.equal(await stored({ projectIds: ['p2'] }), 'c');
  } finally { Object.defineProperty(prisma, '$queryRawUnsafe', { value: q, configurable: true }); }
});

// ---------------------------------------------------------------- the other public routes use the same check
test('the catalogue, scorecards, a past decision, its outcome and the address with the tenant keep to the same limits', async () => {
  const [{ default: read }, { default: tenant }, { default: spec }, { pub }] = await Promise.all([import('../routes/publicRead.routes.js'), import('../routes/publicTenant.routes.js'), import('../routes/openapi.routes.js'), import('../routes/gate.routes.js')]);
  const apis = { op: prisma.apiOperation.findMany, spec: prisma.apiSpec.findFirst }; Object.assign(prisma.apiOperation, { findMany: async () => [] }); Object.assign(prisma.apiSpec, { findFirst: async () => null });   // no API is published here
  const SCORE = { lines: [{ name: 'score', expr: '650' }] };
  const id = (n: number) => `c${String(n).padStart(24, '0')}`; const ws = prisma.workspace as any; const slug = 'bank-one'; const was = ws.findUnique, rules = prisma.rule as any, first = rules.findFirst;
  rules.findFirst = (a: any) => { const { versions: _v, ...where } = a.where; return first({ ...a, where }); };   // every rule here has a published version
  ws.findUnique = async () => ({ id: 'ws1', suspended: false });
  try {
    for (const [p, n] of [['p1', 'mine'], ['p2', 'loans'], ['x1', 'theirs']] as const) { rule(`r-${n}`, n, { projectId: p }); rule(`sc-${n}`, n, { projectId: p, library: true, type: 'FORMULA', definition: SCORE, outputSchema: { 'x-contract': { code: `sc-${n}`, outputs: { score: 'score' } } } }); }
    db('execution').push({ id: id(1), projectId: 'p1', operationId: 'o1', apiKeyId: 'maker', status: 'SUCCESS', output: {}, ...at() }, { id: id(2), projectId: 'p2', operationId: null, apiKeyId: 'maker', status: 'SUCCESS', output: {}, ...at() });
    const scopes = ['read', 'execute']; const one = key('one', { projectIds: ['p1'], scopes }), all = key('all', { scopes }), api = key('api', { operationIds: ['o1'], scopes }), other = key('other', { operationIds: ['o9'], scopes }), maker = key('maker', { projectIds: ['p9'] });
    const go = async (router: any, method: string, url: string, k: string, body: any = {}) => (await call(router, url, { key: k, body, method })).status;
    for (const [router, method, url] of [[read, 'GET', (n: string) => `/rules/r-${n}/versions`], [spec, 'GET', (n: string) => `/rules/r-${n}/openapi.json`], [pub, 'POST', (n: string) => `/score/sc-${n}`], [tenant, 'POST', (n: string) => `/${slug}/v1/scores/sc-${n}`]] as [any, string, (n: string) => string][]) {
      assert.notEqual(await go(router, method, url('mine'), one), 404, url('mine')); assert.notEqual(await go(router, method, url('loans'), all), 404, url('loans'));
      assert.deepEqual([await go(router, method, url('loans'), one), await go(router, method, url('theirs'), all), await go(router, method, url('nobody'), all)], [404, 404, 404], url('loans'));
      assert.equal(await go(router, method, url('mine'), api), 403, url('mine'));
    }
    const past = (n: number, k: string) => go(tenant, 'GET', `/${slug}/v1/decisions/${id(n)}`, k);
    assert.deepEqual([await past(1, one), await past(1, api), await past(1, maker), await past(2, all)], [200, 200, 200, 200]);
    assert.deepEqual([await past(2, one), await past(1, other), await past(2, api), await past(9, all)], [404, 404, 404, 404]);
    assert.equal(await go(tenant, 'POST', `/${slug}/v1/decisions/r-loans`, one), 404); assert.equal(await go(tenant, 'POST', `/${slug}/v1/decisions/r-mine`, api), 403);
    const slow = key('slow', { rateLimitPerMin: 1, scopes }); assert.deepEqual([await go(read, 'GET', '/rules/r-mine/versions', slow), await go(tenant, 'POST', `/${slug}/v1/outcomes`, slow, { decisionId: 'x', outcome: 'good' })], [200, 429]);
  } finally { ws.findUnique = was; rules.findFirst = first; Object.assign(prisma.apiOperation, { findMany: apis.op }); Object.assign(prisma.apiSpec, { findFirst: apis.spec }); }
});

// ---------------------------------------------------------------- bringing an archived flow back
test('an archived flow comes back with the right where it was and where it goes', async () => {
  const cp = person('cp'), arch = person('arch'), gold = person('gold'), both = person('both');
  setTeams([{ name: 'Credit Policy', members: ['cp', 'both'] }, { name: 'Architecture', members: ['arch', 'both'] }, { id: 'g', name: 'Gold team', members: ['gold'], products: ['gold Card'], rights: { products: ['view', 'edit'] } } as any]);
  topic('gold'); topic('silver'); flow('call', []); flow('step', [], { topicId: 'gold' }); flow('other', [], { topicId: 'silver' });
  // in no product: integration only, and nobody takes it into a product on their word
  await flows.archiveFlow('call', arch);
  await refused(flows.restoreFlow('call', { status: 'PUBLISHED', topicId: 'gold' }, cp), 403, /cannot edit in integration/);
  await refused(flows.restoreFlow('call', { status: 'PUBLISHED', topicId: 'gold' }, arch), 403, /cannot edit in products/);
  assert.deepEqual([get('flow', 'call').status, get('flow', 'call').topicId], ['ARCHIVED', null]);
  await flows.restoreFlow('call', { status: 'PUBLISHED', topicId: 'gold' }, both);
  assert.deepEqual([get('flow', 'call').status, get('flow', 'call').topicId], ['PUBLISHED', 'gold']);
  // a step of a product: its own people undo the archive, also without naming the place; the people of integration do not get it
  const { was } = await flows.archiveFlow('step', cp);
  await refused(flows.restoreFlow('step', { status: 'DRAFT', topicId: null }, arch), 403, /cannot edit in products/);
  await refused(flows.restoreFlow('step', {}, arch), 403, /cannot edit in products/);
  await refused(flows.updateFlow('step', { status: 'draft' }, arch), 403, /cannot edit in products/);
  await refused(flows.restoreFlow('step', { status: 'DRAFT', topicId: null }, cp), 403, /cannot edit in integration/);
  await flows.restoreFlow('step', was, cp); assert.equal(get('flow', 'step').topicId, 'gold');
  await flows.archiveFlow('step', cp); await flows.restoreFlow('step', {}, cp); assert.equal(get('flow', 'step').topicId, 'gold');
  // a team of one product does not take a step of another one
  await flows.archiveFlow('other', cp);
  await refused(flows.restoreFlow('other', { status: 'PUBLISHED', topicId: 'gold' }, gold), 403, /for silver Card/);
  await refused(flows.restoreFlow('other', { topicId: { not: 'x' } } as any, cp), 404);
});
test('archived by a change of status, and archived again elsewhere: the last place counts', async () => {
  const cp = person('cp'), both = person('both'); setTeams([{ name: 'Credit Policy', members: ['cp', 'both'] }, { name: 'Architecture', members: ['both'] }]);
  topic('gold'); flow('step', [], { topicId: 'gold' });
  await flows.archiveFlow('step', cp); await flows.restoreFlow('step', { status: 'DRAFT', topicId: null }, both);
  await flows.updateFlow('step', { status: 'archived' }, both);
  await refused(flows.restoreFlow('step', { status: 'DRAFT', topicId: 'gold' }, cp), 403, /cannot edit in integration/);
});
test('without teams an editor archives a flow and brings it back as before', async () => {
  const ann = person('ann'); topic('gold'); flow('step', [], { topicId: 'gold' }); flow('call', []);
  for (const id of ['step', 'call']) { const { was } = await flows.archiveFlow(id, ann); await flows.restoreFlow(id, was, ann); assert.equal(get('flow', id).status, 'PUBLISHED'); }
  assert.equal(get('flow', 'step').topicId, 'gold');
  topic('gone', { deletedAt: new Date() }); flow('left', [], { topicId: 'gone' }); await flows.archiveFlow('left', ann); await flows.restoreFlow('left', {}, ann);
  assert.deepEqual([get('flow', 'left').status, get('flow', 'left').topicId], ['DRAFT', null]);
});

// ---------------------------------------------------------------- trying a flow
test('trying a flow uses the rules of its own project and organization, on the drafts, and runs its sub-flows', async () => {
  const ann = person('ann'); const ruleStep = (ref: string) => ({ type: 'ruleCall', data: { ruleSlug: ref, outputAs: 'got' } });
  rule('theirs', 'theirs', { projectId: 'x1', slug: 'limit' }); rule('loans', 'loans', { projectId: 'p2', slug: 'limit' }); rule('ours', 'published', { slug: 'limit' }); get('rule', 'ours').definition = { source: 'return "draft"' };
  flow('top', [ruleStep('limit')]); flow('sub', [ruleStep('limit')]); flow('with-sub', [{ type: 'callDecisionFlow', data: { flow: 'sub', outputAs: 'sub' } }]); flow('round', [{ type: 'callDecisionFlow', data: { flow: 'round', outputAs: 'x' } }]);
  const run = (id: string, body: any = {}) => route(flowRoutes, '/:id/run', ann, { input: { a: 1 }, ...body }, { id });
  assert.equal((await run('top')).output.got, 'draft');
  const r = await run('with-sub'); assert.equal(r.output?.sub?.got, 'draft', JSON.stringify(r)); assert.ok(r.trace.some((t: any) => t.kind === 'subflow') && r.duration_ms >= 0);
  assert.match((await run('round')).error, /"round" ends up calling itself: round → round/);
  // the graph on screen, not the saved one
  assert.equal((await run('top', { graph: row([{ type: 'setValues', data: { fields: [{ name: 'x', value: 1 }] } }]) })).error, undefined);
  assert.match((await run('top', { graph: row([ruleStep('theirs')]) })).error, /Rule 'theirs' not found in this organization/);
  // a project this person cannot open is the same as none
  rule('hidden', 'hidden', { projectId: 'p2' }); flow('hidden-flow', [], { projectId: 'p2' }); const step = row([ruleStep('hidden')]), sub = row([{ type: 'callDecisionFlow', data: { flow: 'hidden-flow', outputAs: 'x' } }]);
  assert.equal((await run('top', { graph: step })).output.got, 'hidden'); assert.equal((await run('top', { graph: sub })).error, undefined);
  db('project').find(p => p.id === 'p2').visibility = 'PRIVATE';
  assert.match((await run('top', { graph: step })).error, /Rule 'hidden' not found/); assert.match((await run('top', { graph: sub })).error, /Flow 'hidden-flow' not found/);
  assert.equal(db('execution').filter(e => e.flowId).length, 0, 'trying is not a call');
});

// ---------------------------------------------------------------- read-only members
const GUARD = async (method: string, path: string, body: any, user: any) => {
  let out: any = 200; const res: any = { status(c: number) { out = c; return res; }, json: () => res };
  await tenantGuard({ method, path, url: path, headers: {}, query: {}, body, user: { ...user, isSystemAdmin: false } } as any, res, ((e: any) => { if (e) throw e; }) as any); return out;
};
test('a read-only member reads the fields of a run, uploads its file and runs tests, and still changes nothing', async () => {
  const v = person('v', 'VIEWER', { canApprove: true }); rule('r1', 'x'); flow('plain', [{ type: 'ruleCall', data: { ruleSlug: 'r1' } }]);
  db('testCase').push({ id: 'c1', projectId: 'p1', name: 'c', targetType: 'rule', targetId: 'r1', input: { a: 1 }, expectations: [{ kind: 'max_ms', value: 1e6 }], deletedAt: null });
  for (const [path, body] of [['/platform/sim-runs/fields', { projectId: 'p1', source: { kind: 'dataset', dataset: 'd' } }], ['/platform/sim-runs/files', { projectId: 'p1' }], ['/platform/tests/c1/run', {}], ['/platform/tests/target/rule/r1/run', {}], ['/platform/tests/target/decision_flow/plain/run', {}]] as const)
    assert.equal(await GUARD('POST', path, body, v), 200, path);
  for (const [m, path, body] of [['POST', '/platform/tests', { projectId: 'p1' }], ['PUT', '/platform/tests/c1', {}], ['POST', '/platform/sim-runs/datasets/scale', { projectId: 'p1' }], ['POST', '/flows/plain/run', {}],
    ['POST', '/platform/sim-runs/fields', { projectId: 'p1', source: { kind: 'sql', connection: 'core', sql: 'select 1' } }]] as const) assert.equal(await GUARD(m, path, body, v), 403, path);
  db('project').find(p => p.id === 'p1').visibility = 'PRIVATE';
  assert.equal(await GUARD('POST', '/platform/tests/target/rule/r1/run', {}, v), 404);
});
test('a read-only member does not run tests that send or write something to another system', async () => {
  const v = person('v', 'VIEWER'), ann = person('ann'); const step = (type: string, data: any) => ({ type, data });
  const out = [step('dbWrite', { connection: 'core', table: 't' }), step('http', { method: 'POST', url: 'http://x' }), step('notify', { url: 'http://x' }), step('decisionLog', { webhook: 'http://x' })];
  out.forEach((s, i) => flow(`w${i}`, [s])); flow('nested', [step('callDecisionFlow', { flow: 'w0' })]); flow('round', [step('callDecisionFlow', { flow: 'round' })]); flow('read', [step('http', { url: 'http://x' }), step('notify', {})]);
  flow('load', [], { kind: 'DATA' }); db('apiSpec').push({ id: 'a1', projectId: 'p1' }); db('apiOperation').push({ id: 'o1', specId: 'a1', flowId: 'w1' });
  db('testCase').push({ id: 'cw', projectId: 'p1', targetType: 'decision_flow', targetId: 'w0', deletedAt: null }, { id: 'co', projectId: 'p1', targetType: 'operation', targetId: 'o1', deletedAt: null });
  const of = (id: string) => `/platform/tests/target/decision_flow/${id}/run`;
  for (const p of [...out.map((_, i) => of(`w${i}`)), of('nested'), of('load'), '/platform/tests/target/operation/o1/run', '/platform/tests/target/api_spec/a1/run', '/platform/tests/cw/run', '/platform/tests/co/run']) { assert.equal(await GUARD('POST', p, {}, v), 403, p); assert.equal(await GUARD('POST', p, {}, ann), 200, p); }
  for (const p of [of('read'), of('round')]) assert.equal(await GUARD('POST', p, {}, v), 200, p);
});

// ---------------------------------------------------------------- people in no team
test('without teams, integration test cases and Kafka events still need the integration role', async () => {
  const mem = person('mem'), integ = person('integ', 'INTEGRATOR'), admin = person('admin', 'ADMIN'); topic('gold'); rule('r1', 'x');
  flow('trg', [], { kind: 'TRIGGER', graph: { nodes: [{ id: 't', type: 'trigger', data: { type: 'schedule' } }], edges: [] } }); flow('step', [], { topicId: 'gold' });
  db('apiSpec').push({ id: 'a1', projectId: 'p1' }); db('apiOperation').push({ id: 'o1', specId: 'a1', flowId: 'trg' });
  const add = (targetType: string, targetId: string, u: any) => testing.createCase({ name: 'x', targetType, targetId, input: {}, expectations: [{ kind: 'max_ms', value: 1 }] }, u);
  for (const [type, id] of [['decision_flow', 'trg'], ['operation', 'o1']]) {
    await refused(add(type, id, mem), 403, /Your role \(member\) cannot edit in integration/); const c = await add(type, id, integ); await add(type, id, admin);
    await refused(testing.updateCase(c.id, { name: 'y' }, mem), 403); await refused(testing.stampCases([c.id], mem, true), 403);
  }
  for (const [type, id] of [['rule', 'r1'], ['topic', 'gold'], ['decision_flow', 'step']]) await add(type, id, mem);
  const send = (u: any) => route(eventsRoutes, '/events/:id/send', u, { count: 1 }, { id: 'trg' });
  await refused(send(mem), 403, /cannot edit in integration/); await refused(send(integ), 400, /does not start on events/);
});
test('a decision alert needs the integration right of the team, in the service too', async () => {
  const cp = person('cp', 'INTEGRATOR'), arch = person('arch', 'INTEGRATOR'), none = person('none', 'INTEGRATOR'); topic('gold');
  setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'Architecture', members: ['arch'] }]);
  const add = (u: any) => addAlert({ metric: 'decision_psi', topicId: 'gold', threshold: 0.2 }, u);
  await refused(add(cp), 403, /cannot edit in integration/); assert.equal(db('alertRule').length, 0);
  await add(arch); await add(none); assert.equal(db('alertRule').length, 2);
});

// ---------------------------------------------------------------- bulk runs
test('a bulk run reads and runs only what its person may open', async () => {
  const ann = person('ann'); rule('r1', 'x'); db('project').find(p => p.id === 'p2').visibility = 'PRIVATE';
  db('dataset').push({ id: 'd2', projectId: 'p2', slug: 'closed', activeSnapshotId: 'sn' }); db('datasetRow').push({ snapshotId: 'sn', idx: 0, data: { nationalId: 'SECRET' } });
  flow('closed-flow', [], { projectId: 'p2' }); flow('their-flow', [], { projectId: 'x1' });
  db('apiSpec').push({ id: 'ax', projectId: 'x1' }, { id: 'a2', projectId: 'p2' }); db('apiOperation').push({ id: 'ox', specId: 'ax', flowId: 'their-flow' }, { id: 'o2', specId: 'a2', flowId: 'closed-flow' });
  const run = (o: any) => bulk.createBulkRun({ projectId: 'p1', targetType: 'rule', target: 'r1', source: { kind: 'rows', rows: [{ a: 1 }] }, ...o } as any, ann);
  await run({});
  for (const batch of [undefined, true]) await refused(run({ source: { kind: 'dataset', dataset: 'closed', batch }, ...(batch && { targetType: 'topic', target: 'gold' }) }), 404);
  for (const o of [{ targetType: 'decision_flow', target: 'closed-flow' }, { targetType: 'decision_flow', target: 'their-flow' }, { targetType: 'decision_flow', target: 'nobody' }]) await refused(run(o), 404, /^Flow not found$/);
  for (const target of ['o2', 'ox', 'nobody']) await refused(run({ targetType: 'operation', target }), 404, /^Operation not found$/);
  for (const source of [undefined, { kind: 'rows', rows: { length: 1 } }, { kind: 'file' }, { kind: 'executions', flowId: 'closed-flow', since: 'soon' }]) await assert.rejects(run({ source }), (e: any) => [400, 404].includes(e.statusCode));
  assert.equal(db('bulkRun').length, 1);
});
test('recorded inputs in a bulk run follow the right to see inputs, when it starts and when it is read', async () => {
  const cp = person('cp'), aud = person('aud'); rule('r1', 'x'); flow('call', []);
  setTeams([{ name: 'Credit Policy', members: ['cp'], rights: { integration: ['view', 'pii'] } as any }, { name: 'Audit / Management', members: ['aud'] }], { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] });
  db('execution').push({ id: 'e1', flowId: 'call', targetType: 'operation', input: { nationalId: 'SECRET' }, ...at() });
  const run = (u: any) => bulk.createBulkRun({ projectId: 'p1', targetType: 'rule', target: 'r1', source: { kind: 'executions', flowId: 'call', since: new Date(0).toISOString() } }, u);
  await refused(run(aud), 403, /See inputs/); const r = await run(cp);
  assert.equal(((await bulk.rows(r.id, cp, {}))[0].input as any).nationalId, 'SECRET');
  await refused(bulk.rows(r.id, aud, {}), 403); await refused(bulk.compare(r.id, r.id, aud), 403); await refused(bulk.resultsCsv(r.id, aud).next(), 403);
});
test('trying the failed rows again: the right to write into the other system is asked, and a simulation is not a bulk run', async () => {
  const cp = person('cp'), arch = person('arch'); setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'Architecture', members: ['arch'] }]);
  const add = (id: string, o: any) => db('bulkRun').push({ id, projectId: 'p1', targetType: 'rule', targetId: 'r1', status: 'COMPLETED', source: { kind: 'rows' }, ...at(), ...o });
  add('plain', {}); add('wb', { source: { kind: 'rows', writeBack: { connection: 'core', table: 't' } } }); add('sim', { targetType: 'simulation', status: 'RUNNING' });
  await bulk.setStatus('plain', 'retry_errors', cp);
  await refused(bulk.setStatus('wb', 'retry_errors', cp), 403, /cannot edit in integration/);
  assert.deepEqual(Object.keys(await bulk.setStatus('wb', 'retry_errors', arch)).sort(), ['id', 'processed', 'projectId', 'status', 'total'], 'the team retries it, without what is inside a rule it may not view');
  await refused(bulk.setStatus('sim', 'cancel', cp), 404); assert.equal(get('bulkRun', 'sim').status, 'RUNNING');
});
