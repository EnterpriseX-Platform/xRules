// npx tsx --test src/__tests__/ways-around-live.test.ts
// A live product and the pages that write beside it: a name it calls is not taken, a flow it calls and a live setting it reads are not
// removed, its address behind the gateway goes on through a rename, an import says what it cannot do, and a rollback brings back what rules read.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as specs from '../services/apispecs.service.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import * as live from '../platform/product-live.js';
import * as gateway from '../platform/gateway-flow.js';
import * as ops from '../platform/ops.js';
import * as table from '../platform/product-settings.js';
import * as topics from '../platform/topics.js';
import * as words from '../platform/vocabulary.js';
import { invalidateArtifacts, callsFrom } from '../platform/runner.js';
import { inMode } from '../platform/served.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { runTopic } from '../platform/topic-run.js';
import publicExecute from '../routes/publicExecute.routes.js';
import openapiRoutes from '../routes/openapi.routes.js';
import { mayRunCases } from '../platform/reach-out.js';
import * as reasons from '../platform/reasons.js';
import * as sets from '../platform/value-sets.js';
import { emergencyRevert } from '../services/breakglass.service.js';
import { restore } from '../services/trash.service.js';

const any: any = prisma;
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });
const defaults: Record<string, any> = { reviewRequest: { status: 'PENDING', signedOffAt: null, decidedAt: null }, rule: { status: 'DRAFT', version: 0, tags: [], topicId: null, folderId: null, alias: null, locked: false, library: false, libraryRef: null }, flow: { status: 'DRAFT', version: 0, tags: [], locked: false }, vocabularyTerm: { deletedAt: null }, reasonCode: { deletedAt: null }, deletedItem: { restoredAt: null, deletedAt: new Date() }, apiSpec: { status: 'DRAFT', revision: 1, reviewState: null, draft: null, locked: false }, release: {}, ruleVersion: { reads: null, readsAt: null } };
for (const [t, d] of Object.entries(defaults)) { const make = any[t].create; Object.assign(any[t], { create: async (a: any) => { await new Promise(r => setTimeout(r, 3)); return make({ ...a, data: { ...d, createdAt: new Date(), ...a.data } }); } }); }
{ const find = any.ruleVersion.findMany; Object.assign(any.ruleVersion, { findMany: (q: any = {}) => { const { rule: of, ...where } = q.where || {}; return find({ ...q, where: of ? { ...where, ruleId: { in: db('rule').filter(r => r.projectId === of.projectId).map(r => r.id) } } : where }); } }); }
{ const find = any.flowVersion.findMany; Object.assign(any.flowVersion, { findMany: (q: any = {}) => { const { flow: of, ...where } = q.where || {}; return find({ ...q, where: of ? { ...where, flowId: { in: db('flow').filter(r => r.projectId === of.projectId).map(r => r.id) } } : where }); } }); }

const row = (t: string, id: string) => db(t).find(r => r.id === id); const wait = () => new Promise(r => setTimeout(r, 3));
const now = () => ({ createdAt: new Date(), updatedAt: new Date() }); const T = () => row('topic', 't1');
const calc = (name: string, expr: string) => ({ lines: [{ name, expr }] }); const call = (ref: string) => ({ source: `const r = await DR.solve('${ref}', input); return { said: r.said };` });
const typeOf = (d: any) => (d.lines ? 'FORMULA' : d.source ? 'SCRIPT' : 'DECISION_TABLE');
const graphOf = (...steps: any[]) => { const nodes = [{ id: 'i', type: 'input' }, ...steps.map((s, n) => ({ id: `s${n}`, ...s })), { id: 'o', type: 'output' }]; return { nodes, edges: nodes.slice(1).map((n, k) => ({ id: `e${k}`, source: nodes[k].id, target: n.id })) }; };
function made(id: string, topicId: string | null, definition: any, o: any = {}) {
  db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: id, type: typeOf(definition), status: 'PUBLISHED', version: 1, tags: [], definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdById: 'boss', locked: false, library: false, topicId, libraryRef: null, reviewState: null, folderId: null, ...now(), ...o });
  db('ruleVersion').push({ id: `v-${id}-1`, ruleId: id, version: 1, status: 'PUBLISHED', definition: structuredClone(definition), inputSchema: null, outputSchema: null, ruleVariables: null, changeStats: null, reads: null, readsAt: null, createdById: 'boss', ...now() });
}
function flow(id: string, topicId: string | null, graph: any = graphOf(), o: any = {}) {
  db('flow').push({ id, projectId: 'p1', slug: id, alias: null, name: id, kind: 'DECISION', status: 'PUBLISHED', topicId, version: 1, graph, inputSchema: null, outputSchema: null, tags: [], locked: false, reviewState: null, folderId: null, ...now(), ...o });
  db('flowVersion').push({ id: `fv-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph: structuredClone(graph), ...now() });
}
const setting = (id: string, name: string, values: any, tunable: boolean, o: any = {}) => db('productSetting').push({ id, projectId: 'p1', name, values, tunable, position: 0, deletedAt: null, ...now(), ...o });
const ask = async (input: any = { score: 700, product: 'Gold Card' }) => { invalidateArtifacts(); return (await runTopic('t1', input, { serve: true, scorecards: false })).output; };
const closed = () => { for (const q of db('reviewRequest')) if (q.targetType === 'topic' && q.status === 'PENDING') q.status = 'APPROVED'; };   // as Approvals closes the request: an open one keeps the product as it was sent
const approve = async () => { await wait(); await live.approveProduct('t1', ((await gov.submit({ targetType: 'topic', targetId: 't1' }, boss)) as any).id, second); closed(); gateway.invalidateGateway(); await wait(); };
const refused = (words: RegExp, status = 409) => (e: any) => { assert.equal(e.statusCode, status, e.stack); assert.match(e.message, words); return true; };
const bundle = (parts: any): any => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'elsewhere', project: 'x', environment: 'UAT' }, parts });
let boss: any, second: any;

beforeEach(() => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV; gateway.invalidateGateway(); invalidateArtifacts(); forgetApiKeys(); boss = person('boss', 'ADMIN'); second = person('second', 'ADMIN', { canApprove: true });
  setTeams([]); const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: true };
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...now() });
});

// ---------------------------------------------------------------- names
test('a sentence rule does not take the name a live product calls, and is found again when it is saved again', async () => {
  made('far', null, calc('said', '3'), { projectId: 'p2' }); made('scr', 't1', call('far')); assert.equal((await ask()).said, 3);
  db('vocabularyTerm').push({ id: 'w', projectId: 'p1', term: 'amount', path: 'amount', type: 'number', values: [], deletedAt: null, ...now() }); const save = (n: number) => words.saveRule({ projectId: 'p1', name: 'far', sentence: `IF amount is greater than ${n} THEN FAIL "x"` }, boss);
  const a: any = await save(1); assert.notEqual(a.slug, 'far'); assert.equal((await ask()).said, 3);
  const b: any = await save(2); assert.equal(b.id, a.id); assert.equal(db('rule').filter(r => r.name === 'far' && r.projectId === 'p1').length, 1);
});
test('the flow of a new API operation does not take the name of a flow a live product calls', async () => {
  flow('shop-post-pay', null, graphOf(), { projectId: 'p2' }); flow('main', 't1', graphOf({ type: 'callDecisionFlow', data: { flow: 'shop-post-pay' } })); await ask();
  db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', name: 'Shop', slug: 'shop', basePath: 'shop', version: 1, status: 'DRAFT', revision: 1, ...now() });
  const o: any = await specs.addOperation('a1', { method: 'POST', path: '/pay' }, boss); assert.notEqual(row('flow', o.flowId).slug, 'shop-post-pay');
});
test('an API or an operation whose flow a live product calls is not removed', async () => {
  flow('api-flow', null, graphOf(), { kind: 'API' }); flow('main', 't1', graphOf({ type: 'callDecisionFlow', data: { flow: 'api-flow' } })); await ask();
  db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', name: 'Shop', slug: 'shop', basePath: 'shop', version: 1, status: 'DRAFT', revision: 1, ...now() }); db('apiOperation').push({ id: 'o1', specId: 'a1', method: 'POST', path: '/', flowId: 'api-flow', ...now() });
  await assert.rejects(specs.removeOperation('o1', boss), refused(/"api-flow" cannot be deleted.*Gold Card/)); await assert.rejects(specs.remove('a1', boss), refused(/"api-flow" cannot be deleted.*Gold Card/));
  assert.ok(row('flow', 'api-flow')); assert.ok(row('apiSpec', 'a1')); assert.equal(db('deletedItem').length, 0); await ask();
});

test('the flows of a restored API come back under free names: a live product goes on calling the one it called', async () => {
  flow('pay', null, graphOf(), { projectId: 'p2' }); flow('kin', null, graphOf(), { projectId: 'p2', alias: 'k' }); flow('main', 't1', graphOf({ type: 'callDecisionFlow', data: { flow: 'pay' } }, { type: 'callDecisionFlow', data: { flow: 'k' } })); await ask();
  const old = (id: string, slug: string, alias: string | null) => ({ id, projectId: 'p1', slug, alias, name: id, kind: 'API', status: 'PUBLISHED', version: 1, graph: graphOf(), topicId: null, tags: [], versions: [], ...now() });
  flow('here', null, graphOf(), { slug: 'mine', kind: 'API' });
  db('deletedItem').push({ id: 'd', workspaceId: 'ws1', kind: 'api_spec', itemId: 'a1', name: 'Shop', projectId: 'p1', restoredAt: null, snapshot: { id: 'a1', projectId: 'p1', workspaceId: 'ws1', name: 'Shop', slug: 'shop', basePath: 'shop', version: 1, status: 'DRAFT', operations: [{ id: 'o1', specId: 'a1', method: 'POST', path: '/', flowId: 'f1' }], flows: [old('f1', 'pay', 'k'), old('f2', 'mine', null), old('f3', 'free', 'f')] } });
  await restore('ws1', 'item:d', boss); const got = ['f1', 'f2', 'f3'].map(id => row('flow', id));
  assert.match(got[0].slug, /^pay-restored-/); assert.equal(got[0].alias, null); assert.match(got[1].slug, /^mine-restored-/); assert.deepEqual([got[2].slug, got[2].alias], ['free', 'f']); assert.equal(row('apiOperation', 'o1').flowId, 'f1');
});

// ---------------------------------------------------------------- settings
const reading = () => calc('approved', 'score >= floor of this product');
test('an ordinary setting of another project is renamed freely: the rule keeps what it was approved with', async () => {
  setting('s', 'floor', { 'Gold Card': 650 }, false, { projectId: 'p2' }); made('far', null, reading(), { projectId: 'p2' }); made('scr', 't1', { source: 'return { ok: (await DR.solve("p2/far", input)).approved }' }); assert.equal((await ask()).ok, true);
  await table.save({ projectId: 'p2', rows: [{ id: 's', name: 'lowest', values: { 'Gold Card': 650 } }] }, boss); assert.equal(row('productSetting', 's').name, 'lowest'); assert.equal((await ask()).ok, true);
});
test('a live setting that a live product reads is not removed; an ordinary one is, and callers keep its value', async () => {
  setting('s', 'floor', {}, true); setting('n', 'other', {}, false); made('step', 't1', reading()); Object.assign(row('productSetting', 's'), { values: { 'Gold Card': 650 } }); assert.equal((await ask()).approved, true);
  const w = row('workspace', 'ws1'); const values = row('productSetting', 's');                                   // a live setting with values has its own approval first; one without is the way around
  const REMOVE = /"floor" is a live setting that Gold Card reads \(in "step"\).*it stays.*then remove it/; assert.ok(w && values);
  Object.assign(row('productSetting', 's'), { values: {} });
  await assert.rejects(table.remove(['s'], boss), refused(REMOVE)); await assert.rejects(table.save({ projectId: 'p1', rows: [], removed: ['s'] }, boss), refused(REMOVE)); assert.equal(row('productSetting', 's').deletedAt, null);
  await table.remove(['n'], boss); assert.ok(row('productSetting', 'n').deletedAt);
});

// ---------------------------------------------------------------- the gateway
const through = async (key: string, graph: any) => { gateway.invalidateGateway(); invalidateArtifacts(); const run = { projectId: 'p1' }; const { solve, callFlow } = callsFrom(run, []); return inMode('served', () => runFlow(graph, { params: {}, headers: {}, body: { product: key, score: 700 } }, solve, { ...run, trace: [], callFlow })) as any; };
const product = async (key: string) => { gateway.invalidateGateway(); return (await gateway.route('p1', { body: { product: key } })).route?.topicId ?? null; };
const gate = () => { const g = gateway.gatewayGraph('Gateway', 'decisions'); g.nodes[1].data.branches = [gateway.productBranch('gold-card', 'Gold Card')] as any; g.edges.push({ id: 'r1', source: 'route', target: 'check', sourceHandle: 'p-gold-card', targetHandle: 'l' }); return g; };
test('after a rename is approved the new address works through the gateway flow, and a product nobody has is still unknown', async () => {
  made('step', 't1', calc('approved', '1')); T().settings = { gateway: { enabled: true } }; const g = gate(); assert.equal((await through('gold-card', g)).status, 200);
  await topics.update('t1', { product: 'Gold Plus' }, boss); await approve();
  for (const key of ['gold-plus', 'gold-card']) { const r = await through(key, g); assert.deepEqual([r.status, r.body.product], [200, 'gold-plus'], key); }
  assert.equal((await through('none', g)).body.error.code, 'UNKNOWN_PRODUCT');
});
test('a product renamed before addresses were noted answers at both while it waits, and at both after its approval', async () => {
  made('step', 't1', calc('approved', '1')); T().settings = { gateway: { enabled: true } }; await ask(); T().product = 'Gold Plus';      // as the version before left it
  assert.deepEqual([await product('gold-card'), await product('gold-plus')], ['t1', 't1']); assert.equal((await through('gold-plus', gate())).status, 200);
  await approve(); assert.deepEqual([await product('gold-card'), await product('gold-plus')], ['t1', 't1']);
  // the waiting name never takes the address of another product
  T().settings.gateway.aliases = undefined; await topics.update('t1', { product: 'Silver Card' }, boss); T().settings.gateway.aliases = undefined;
  db('topic').push({ id: 't2', projectId: 'p1', name: 'Silver', product: 'Silver Card', shape: 'questions', stages: null, settings: { gateway: { enabled: true } }, deletedAt: null, approved: null, approvedVersion: 0, ...now() }); assert.equal(await product('silver-card'), 't2');
});

// ---------------------------------------------------------------- import
test('the preview says on the row why it cannot be imported, and the file goes in without it', async () => {
  made('far', null, calc('said', '3'), { projectId: 'p2' }); made('scr', 't1', call('far')); made('ko', null, calc('ko', '1')); assert.equal((await ask()).said, 3);
  const b = bundle({ rules: [{ key: 'far', name: 'far', type: 'FORMULA', definition: calc('said', '9') }, { key: 'fresh', name: 'fresh', type: 'FORMULA', definition: calc('x', '1') }, { key: 'ko', name: 'ko', type: 'SCRIPT', definition: { source: 'return 1' } }] });
  const rows = (await ops.previewImport('p1', b, boss)).rows as any[]; const of = (k: string) => rows.find(r => r.key === k);
  assert.match(of('far').blocked, /name of another one.*Gold Card/); assert.match(of('ko').blocked, /approved version/); assert.equal(of('fresh').blocked, undefined);
  await assert.rejects(ops.applyBundle('p1', b, boss), refused(/Nothing was imported/));
  const r = await ops.applyBundle('p1', b, boss, { skip: rows.filter(x => x.blocked).map(x => `${x.kind}:${x.key}`) }); assert.deepEqual(r.applied, ['rules:fresh']); assert.equal((await ask()).said, 3);
});

// ---------------------------------------------------------------- a rollback
for (const [how, back] of [['a rollback', () => ops.performRollback('R1', boss)], ['an emergency revert', () => emergencyRevert({ releaseId: 'R1' }, boss)]] as const) test(`${how} of the project gives a rule back the list and the reasons it read, also when its own lines are the same`, async () => {
  const raises = { hitPolicy: 'EVALUATE_ALL', inputs: [{ id: 'i', name: 'branch', type: 'string' }], outputs: [{ id: 'o', name: 'hit' }], rules: [{ id: 'r', inputs: ['GROUP: North'], outputs: ['yes'], reasons: ['M1'] }] };
  db('valueSet').push({ id: 'l', projectId: 'p2', name: 'Branches', columns: [], rows: [{ code: 'B1', label: 'B1' }, { code: 'B2', label: 'B2' }], groups: { North: ['B1'] }, version: 1, deletedAt: null, ...now() });
  db('vocabularyTerm').push({ id: 'w', projectId: 'p2', term: 'branch', path: 'branch', type: 'text', values: [], valueSetId: 'l', aggregate: null, deletedAt: null, ...now() }); db('reasonCode').push({ id: 'm', projectId: 'p2', code: 'M1', text: 'x', outcome: 'Decline', result: null, priority: 1, deletedAt: null, ...now() });
  made('far', null, raises, { projectId: 'p2' }); made('scr', 't1', { source: 'const a = await DR.solve("p2/far", input); return { was: a.outcome }' }); const was = async (branch: string) => (await ask({ branch })).was;
  await wait(); assert.deepEqual([await was('B1'), await was('B2')], ['Decline', 'Approve']);
  const snap = await ops.snapshotFor('p2', 'R1'); db('release').push({ id: 'R1', projectId: 'p2', name: 'R1', status: 'PUBLISHED', manifest: { bundle: snap }, ...now() });
  await wait(); Object.assign(row('valueSet', 'l'), { groups: { North: ['B2'] }, updatedAt: new Date() }); await live.readAgain('far'); assert.deepEqual([await was('B1'), await was('B2')], ['Approve', 'Decline']);
  const w = row('workspace', 'ws1'); w.settings = { ...w.settings, breakglass: { members: ['boss'], sessions: [{ id: 's', userId: 'boss', email: 'boss@x', reason: 'x', minutes: 60, status: 'ACTIVE', requestedAt: new Date().toISOString(), startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600000).toISOString() }] } };
  await back(); assert.deepEqual([await was('B1'), await was('B2')], ['Decline', 'Approve']); assert.equal(db('ruleVersion').filter(v => v.ruleId === 'far').length, 1);
});

// ---------------------------------------------------------------- the key that called
function key(id: string) { const raw = `xr_live_${id}`; db('apiKey').push({ id, keyHash: createHash('sha256').update(raw).digest('hex'), prefix: id, workspaceId: 'ws1', scopes: ['execute'], specIds: [], operationIds: [], projectIds: [], rateLimitPerMin: 100, active: true }); return raw; }
const http = (router: any, method: string, url: string, headers: any, body: any = {}): Promise<{ status: number; body: any }> => new Promise((resolve, reject) => {
  const req: any = { method, url, get path() { return this.url; }, headers, body, query: {}, ip: '::1', protocol: 'http', get: () => 'x' }; const res: any = { statusCode: 200, setHeader: () => {}, getHeader: () => undefined, status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve({ status: this.statusCode, body: b }); return this; } };
  router.handle(req, res, (e?: any) => (e?.statusCode ? resolve({ status: e.statusCode, body: e }) : reject(e || new Error('no answer')))); });
test('an execution shows which key called: a rule, a rule that failed, a flow, a flow that failed', async () => {
  const k = { 'x-api-key': key('k1'), 'x-audit': 'true' }; made('r', null, { source: 'return { a: 1 }' }); made('bad', null, { source: 'throw new Error("no")' }); flow('f', null, graphOf({ type: 'ruleCall', data: { ruleSlug: 'r', outputAs: 'x' } })); flow('fbad', null, graphOf({ type: 'ruleCall', data: { ruleSlug: 'bad' } })); flow('ff', null, graphOf({ type: 'setValues', data: { outputAs: 'findings', fields: [] } }, { type: 'assign', data: { target: 'findings', expression: '[]' } }));
  const of = async (url: string) => { const n = db('execution').length; await http(publicExecute, 'POST', url, k, { input: { a: 1 } }).catch(() => null); const mine = db('execution').slice(n).filter(e => 'apiKeyId' in e); assert.ok(mine.length, url); for (const e of mine) assert.equal(e.apiKeyId, 'k1', url); };
  for (const url of ['/rules/r/execute', '/rules/r/v/1/execute', '/rules/bad/execute', '/flows/f/execute', '/flows/fbad/execute', '/flows/ff/execute']) await of(url);
});
test('the description of a rule asks for a key or a sign-in at both its addresses', async () => {
  made('r', null, { source: 'return { a: 1 }' }); const k = key('k1');
  for (const url of ['/rules/r/openapi.json', '/rules/r/openapi.public.json']) { assert.equal((await http(openapiRoutes, 'GET', url, {})).status, 401, url); assert.equal((await http(openapiRoutes, 'GET', url, { 'x-api-key': 'xr_live_nobody' })).status, 401, url); assert.equal((await http(openapiRoutes, 'GET', url, { 'x-api-key': k })).status, 200, url); }
});

// ---------------------------------------------------------------- tests that reach out, and what a save answers
test('many cases at once, and trying an operation, ask the same right as one test that sends something', async () => {
  const viewer = person('v', 'VIEWER'); flow('send', null, graphOf({ type: 'http', data: { method: 'POST', url: 'http://127.0.0.1:9' } }), { kind: 'API' }); made('calm', null, calc('a', '1'));
  db('testCase').push({ id: 'c0', projectId: 'p1', targetType: 'rule', targetId: 'calm', suiteIds: ['s'], name: 'x', input: {}, deletedAt: null, ...now() }); await mayRunCases({ projectId: 'p1' }, viewer);
  db('testCase').push({ id: 'c1', projectId: 'p1', targetType: 'decision_flow', targetId: 'send', suiteIds: ['s'], name: 'y', input: {}, deletedAt: null, ...now() });
  for (const where of [{ projectId: 'p1' }, { suiteIds: { has: 's' } }]) await assert.rejects(mayRunCases(where, viewer), refused(/needs the editor role/, 403));
  db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', name: 'Shop', slug: 'shop', basePath: 'shop', version: 1, status: 'DRAFT', revision: 1, ...now() }); db('apiOperation').push({ id: 'o1', specId: 'a1', method: 'POST', path: '/', flowId: 'send', ...now() });
  await assert.rejects(specs.tryOperation('o1', {}, viewer), refused(/needs the editor role/, 403)); assert.equal(db('execution').length, 0);
});
test('saving a reason, a list, a word or a setting that a live product reads says that callers wait for the approval', async () => {
  setting('n', 'floor', { 'Gold Card': 650 }, false); db('reasonCode').push({ id: 'm', projectId: 'p1', code: 'M1', text: 'x', outcome: 'Decline', result: null, priority: 1, deletedAt: null, ...now() });
  made('step', 't1', { hitPolicy: 'EVALUATE_ALL', inputs: [{ id: 'i', name: 'score', type: 'number' }], outputs: [{ id: 'o', name: 'hit' }], rules: [{ id: 'r', inputs: ['< floor of this product'], outputs: ['yes'], reasons: ['M1'] }] }); await ask();
  const plain: any = await sets.saveSet({ projectId: 'p2', name: 'Other', rows: [] }, boss); assert.ok(!plain.note);
  const a: any = await reasons.save({ id: 'm', projectId: 'p1', code: 'M1', text: 'y' }, boss); assert.match(a.note, /Gold Card/);
  const b: any = await reasons.bulk({ projectId: 'p1', rows: [{ code: 'M1', text: 'z' }] }, boss); assert.match(b.note, /Gold Card/);
  const c: any = await table.save({ projectId: 'p1', rows: [{ id: 'n', name: 'floor', values: { 'Gold Card': 600 } }] }, boss); assert.match(c.note, /Gold Card/); assert.equal(c.rows.length, 1);
});
