// npx tsx --test src/__tests__/split-of-work.test.ts
// Who does what inside one project, enforced by the server: versions of scorecards and models are signed off by one person and
// approved by another, a stage ticked Approval waits for somebody else, a product that waits stays as it was sent, and teams keep
// their products and their rights whatever they are called.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as access from '../services/access.service.js';
import * as cards from '../platform/scorecards.js';
import * as adaptive from '../platform/adaptive.js';
import * as ml from '../platform/ml.js';
import * as promotion from '../platform/promotion.js';
import * as gate from '../platform/gate.js';
import { hasTeam, TEAMS as ROLE, teamsFor } from '../platform/teams.js';
import { assertNotWaiting, assertView } from '../services/_access.js';
import * as envs from '../services/environments.service.js';
import tenantRoutes from '../routes/tenant.routes.js';
import * as testing from '../platform/testing.js';
import * as breakglass from '../services/breakglass.service.js';
import { home } from '../platform/home.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const any: any = prisma;
// the defaults of the schema; every new row a little later than the one before, as in life
let clock = 0; const tick = () => new Date(clock = Math.max(clock + 2, Date.now()));
const defaults: Record<string, any> = { reviewRequest: { status: 'PENDING', signedOffAt: null, decidedAt: null }, auditLog: {}, ruleVersion: {}, modelVersion: { status: 'TRAINING' }, environment: { releaseId: null }, testCase: { deletedAt: null } };
for (const [t, d] of Object.entries(defaults)) { const make = any[t].create; Object.assign(any[t], { create: async (a: any) => { const createdAt = tick(); await new Promise(r => setTimeout(r, 4)); return make({ ...a, data: { ...d, createdAt, ...a.data } }); } }); }

let P: Record<string, any>;
const at = () => ({ createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const settings = (o: any) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, ...o }; };
const calc = (expr: string) => ({ lines: [{ name: 'points', expr }] });
const refused = (p: Promise<any>, why: RegExp, code = 403) => assert.rejects(p, (e: any) => { assert.equal(e?.statusCode ?? e?.status, code, e.stack); assert.match(e.message, why); return true; });
const contract = { code: 'C', ownerTeam: 'Risk Modeling', approverTeam: 'Model Validation', outputs: { score: 'points' } };
const card = (o: any = {}) => { db('rule').push({ id: 'card', projectId: 'p1', slug: 'card', name: 'Card score', type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: calc('score'), inputSchema: null, outputSchema: { 'x-contract': contract }, ruleVariables: null, engine: null, createdById: 'x', locked: false, library: true, topicId: null, libraryRef: null, reviewState: null, ...at(), ...o });
  db('ruleVersion').push({ id: 'c1', ruleId: 'card', version: 1, status: 'PUBLISHED', message: 'v1', definition: calc('score'), createdById: 'x', ...at() }); };
const STATE = { pos: 1, neg: 3, preds: {} };
const learner = () => { db('model').push({ id: 'ad', projectId: 'p1', slug: 'ad', name: 'Offers', type: 'ADAPTIVE', status: 'ACTIVE', version: '1', config: { kind: 'adaptive', predictors: [] }, metadata: { state: STATE }, createdById: 'risk', ...at() }); };
const trained = (o: any = {}) => { db('model').push({ id: 'm1', projectId: 'p1', slug: 'm1', name: 'Default risk', type: 'ML', status: 'DRAFT', version: '0', config: { gate: { metric: 'auc', min: 0.6 } }, createdById: 'risk', ...at() });
  db('modelVersion').push({ id: 'v1', modelId: 'm1', version: 1, status: 'READY', config: { algorithm: 'logistic' }, report: { metrics: { auc: 0.8 } }, error: null, createdById: 'risk', publishedAt: null, ...at(), ...o }); };
const open = (type: string) => db('reviewRequest').filter(r => r.targetType === type && r.status === 'PENDING');
const TEAMS = (more: any[] = []) => setTeams([{ name: 'Risk Modeling', members: ['risk', 'all'] }, { name: 'Model Validation', members: ['mv', 'all'] }, { name: 'Credit Policy', members: ['cp'] }, { name: 'Policy Approver', members: ['pa', 'all'] }, { name: 'Ops / Release', members: ['ops', 'ops2'] }, ...more]);

beforeEach(() => {
  reset(); clock = 0; process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV; settings({ requireApproval: true });
  P = Object.fromEntries(['risk', 'mv', 'cp', 'pa', 'ops', 'ops2', 'all', 'none'].map(k => [k, person(k)])); P.admin = person('admin', 'ADMIN'); P.boss = person('boss', 'OWNER');
  TEAMS();
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...at() });
});

// ---------------------------------------------------------------- versions of scorecards and models
test('a scorecard version: Validation signs off, then somebody else approves, all in Approvals', async () => {
  card(); await cards.newVersion('card', { note: 'New bins' }, P.risk); const [q] = open('scorecard_version'); const v = () => db('ruleVersion').find(x => x.version === 2);
  assert.deepEqual([q.targetId, q.title, q.submittedBy, q.note], [v().id, 'Card score version 2', 'risk@x', 'New bins']);
  // both see it as theirs, one after the other
  const mine = async (u: any) => (await home(u)).toApprove.map((x: any) => x.targetType); assert.deepEqual([await mine(P.mv), await mine(P.risk), await mine(P.cp)], [['scorecard_version'], [], []]);
  await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), /Validation has not signed off/, 409); await refused(gov.decide(q.id, 'APPROVED', undefined, P.mv), /not an approver/);
  await gov.signOff(q.id, 'checked', P.mv); assert.equal(v().status, 'DRAFT'); assert.deepEqual(await mine(P.pa), ['scorecard_version']);
  await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.deepEqual([v().status, v().changeStats.approvedBy, get('reviewRequest', q.id).status], ['PUBLISHED', 'pa@x', 'APPROVED']);
  assert.ok(['scorecard.version', 'scorecard.approve'].every(a => db('auditLog').some(x => x.action === a)));
});
test('the Scorecards page does the same in two steps, and one person never does both', async () => {
  card(); await cards.newVersion('card', {}, P.risk); const v = () => db('ruleVersion').find(x => x.version === 2);
  await refused(cards.decide('card', 2, { decision: 'approve' }, P.risk), /may sign off models, or approve them/); await refused(cards.decide('card', 2, { decision: 'approve' }, P.pa), /Validation has not signed off/, 409);
  const seen: any = await cards.decide('card', 2, { decision: 'approve', note: 'ok' }, P.all); assert.equal(v().status, 'DRAFT'); assert.equal(seen.versions[0].status, 'Waiting for approval'); assert.equal(open('scorecard_version')[0].signedOffBy, 'all@x');
  await refused(cards.decide('card', 2, { decision: 'approve' }, P.all), /signed it off/, 409);
  const done: any = await cards.decide('card', 2, { decision: 'approve' }, P.pa); assert.equal(v().status, 'PUBLISHED');
  assert.equal(done.versions[0].review.signedOffBy, 'all@x'); assert.ok(done.versions[0].review.signedOffAt); assert.equal(done.versions[0].approvedBy, 'pa@x');   // who signed off stays with the version
});
test('whoever edited a scorecard signs off nor approves the version a colleague made of it', async () => {
  card(); await cards.update('card', { definition: calc('score * 9') } as any, P.all); await cards.newVersion('card', {}, P.risk); const [q] = open('scorecard_version');
  await refused(gov.signOff(q.id, undefined, P.all), /You changed this/); await gov.signOff(q.id, undefined, P.mv); await refused(gov.decide(q.id, 'APPROVED', undefined, P.all), /you changed this/, 409);
  await gov.decide(q.id, 'APPROVED', undefined, P.pa);
});
test('a version is sent back by either of them, or withdrawn by who sent it', async () => {
  card(); const status = (n: number) => db('ruleVersion').find(x => x.version === n).status;
  await cards.newVersion('card', {}, P.risk); await gov.decide(open('scorecard_version')[0].id, 'REJECTED', 'wrong bins', P.mv); assert.equal(status(2), 'ARCHIVED');
  await cards.newVersion('card', {}, P.risk); await cards.decide('card', 3, { decision: 'reject', note: 'no' }, P.pa); assert.equal(status(3), 'ARCHIVED'); assert.equal(open('scorecard_version').length, 0);
  await cards.newVersion('card', {}, P.risk); await gov.withdraw(open('scorecard_version')[0].id, undefined, P.risk); assert.equal(status(4), 'ARCHIVED');
  await refused(cards.decide('card', 4, { decision: 'approve' }, P.pa), /is not waiting/, 400);
});
test('a scorecard version made before there were requests is decided in the same two steps', async () => {
  card(); db('ruleVersion').push({ id: 'old', ruleId: 'card', version: 2, status: 'DRAFT', message: 'v2', definition: calc('score*2'), createdById: 'risk', ...at() });
  await cards.decide('card', 2, { decision: 'approve' }, P.mv); const [q] = open('scorecard_version'); assert.deepEqual([q.submittedBy, q.signedOffBy], ['risk@x', 'mv@x']);
  await cards.decide('card', 2, { decision: 'approve' }, P.pa); assert.equal(get('ruleVersion', 'old').status, 'PUBLISHED');
});
test('an adaptive snapshot: signed off by one, put live by another', async () => {
  learner(); await adaptive.snapshot('ad', { note: 'October' }, P.risk); const v = () => db('modelVersion')[0]; const [q] = open('adaptive_snapshot'); assert.equal(q.title, 'Offers version 1');
  await adaptive.decideSnapshot('ad', 1, { decision: 'approve' }, P.mv); assert.equal(v().status, 'READY'); assert.equal((await adaptive.get('ad', P.pa) as any).snapshots[0].status, 'Waiting for approval');
  await refused(adaptive.decideSnapshot('ad', 1, { decision: 'approve' }, P.mv), /not an approver/); await gov.decide(q.id, 'APPROVED', undefined, P.pa);
  assert.equal(v().status, 'PUBLISHED'); assert.equal((await adaptive.get('ad', P.pa) as any).snapshots[0].approvedBy, 'pa@x'); assert.equal((await adaptive.get('ad', P.pa) as any).snapshots[0].review.signedOffBy, 'mv@x');
  await adaptive.snapshot('ad', {}, P.risk); await gov.decide(open('adaptive_snapshot')[0].id, 'REJECTED', 'drift', P.pa); assert.deepEqual([db('modelVersion')[1].status, db('modelVersion')[1].error], ['FAILED', 'drift']); assert.equal(v().status, 'PUBLISHED');
});
test('a trained model is sent for approval and goes live when it is approved', async () => {
  trained(); await refused(gov.submit({ targetType: 'model_version', targetId: 'v1' }, P.cp), /cannot submit in models/); const q = await gov.submit({ targetType: 'model_version', targetId: 'v1', note: 'first' }, P.risk); assert.equal(q.title, 'Default risk version 1');
  await gov.signOff(q.id, 'auc is fine', P.mv); assert.deepEqual([get('modelVersion', 'v1').report.signOff.by, get('modelVersion', 'v1').report.signOff.note], ['mv@x', 'auc is fine']);
  await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.deepEqual([get('modelVersion', 'v1').status, get('model', 'm1').status, get('model', 'm1').version], ['PUBLISHED', 'ACTIVE', '1']);
});
test('a trained model below its pass mark is not approved, and stays ready when the request is sent back', async () => {
  trained({ report: { metrics: { auc: 0.5 } } }); const q = await gov.submit({ targetType: 'model_version', targetId: 'v1' }, P.risk); await gov.signOff(q.id, undefined, P.mv);
  await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), /auc 0.5 is below 0.6/, 409); await gov.decide(q.id, 'REJECTED', 'too weak', P.pa); assert.equal(get('modelVersion', 'v1').status, 'READY');
});
test('the buttons of the model page and the request are the same two steps', async () => {
  trained(); await ml.signOffVersion('v1', 'fine', P.mv); const [q] = open('model_version'); assert.deepEqual([q.signedOffBy, q.targetId], ['mv@x', 'v1']);
  await refused(ml.publish('v1', P.mv), /not an approver of models/); await ml.publish('v1', P.pa); assert.deepEqual([get('modelVersion', 'v1').status, get('reviewRequest', q.id).status, get('reviewRequest', q.id).reviewedBy], ['PUBLISHED', 'APPROVED', 'pa@x']);
});
test('where no team signs models off, the approver decides at once', async () => {
  setTeams([{ name: 'Risk Modeling', members: ['risk'] }, { name: 'Policy Approver', members: ['pa'] }]); card(); await cards.newVersion('card', {}, P.risk);
  assert.equal((await cards.get('card', P.pa) as any).versions[0].status, 'Waiting for approval'); await cards.decide('card', 2, { decision: 'approve' }, P.admin); assert.equal(db('ruleVersion')[1].status, 'PUBLISHED');
});
test('without teams versions go on as before: one person decides on the page, and there is no request', async () => {
  settings({ access: { enabled: false, teams: [] } }); P.lead = person('lead', 'MEMBER', { canApprove: true }); card(); learner(); trained();
  await cards.newVersion('card', {}, P.risk); await adaptive.snapshot('ad', {}, P.risk); assert.equal(db('reviewRequest').length, 0);
  await refused(gov.submit({ targetType: 'model_version', targetId: 'v1' }, P.risk), /on the page of the model/, 400);
  await cards.decide('card', 2, { decision: 'approve' }, P.lead); await adaptive.decideSnapshot('ad', 1, { decision: 'approve' }, P.lead); await ml.publish('v1', P.none);
  assert.deepEqual([db('ruleVersion')[1].status, db('modelVersion').map(v => v.status)], ['PUBLISHED', ['PUBLISHED', 'PUBLISHED']]);
});

// ---------------------------------------------------------------- stages of the release path
const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [], bundle: { parts: {} } }, ...at(), ...o });
const path = (prod: any = {}, uat: any = {}) => settings({ promotionPath: [{ name: 'UAT', ...uat }, { name: 'PROD', ...prod }] });
/** A request to a route of the organization, as the server handles it. */
async function call(method: 'get' | 'put', url: string, user: any, body: any = {}) {
  const layer = (tenantRoutes as any).stack.find((l: any) => l.route?.path === url && l.route.methods[method]); let out: any, err: any;
  await layer.route.stack.at(-1).handle({ params: {}, query: {}, body, user, tenant: { ...user.tenant, canApprove: true } }, { status() { return this; }, json(x: any) { out = x; } }, (e: any) => { err = e; }); if (err) throw err; return out.data;
}
const ORG = () => Object.assign(get('workspace', 'ws1'), { name: 'Demo', plan: 'FREE', createdAt: new Date(), _count: { projects: 1, members: 1, apiKeys: 0 } });
test('a stage says what is checked before it: nothing, the test cases, or everything; an older path is read the same way', async () => {
  const of = (...stages: any[]) => stages.map((_, i) => promotion.gateOf(stages, i));
  assert.deepEqual(of({ name: 'QA', gateTests: true }, { name: 'UAT', gateTests: false }, { name: 'PROD', gateTests: true }), ['tests', 'none', 'tests']);
  assert.deepEqual(of({ name: 'QA', gateTests: true, approval: true }, { name: 'PROD', gateTests: false, approval: true }), ['tests', 'all']);   // Approval asked for every check, and only the last stage can have them
  assert.deepEqual(of({ name: 'QA', gate: 'all', gateTests: false }, { name: 'PROD', gate: 'none', gateTests: true }), ['all', 'none']);
  const saved = await call('put', '/promotion-path', P.admin, { stages: [{ name: 'QA', gateTests: true }, { name: 'UAT', gate: 'all' }, { name: 'PROD', gateTests: true, approval: true }] });
  assert.deepEqual(saved.map((s: any) => [s.name, s.gate, s.gateTests, s.approval]), [['QA', 'tests', true, false], ['UAT', 'all', true, false], ['PROD', 'all', true, true]]);
  await refused(call('put', '/promotion-path', P.admin, { stages: [{ name: 'QA', gate: 'some' }] }), /none, tests or all/, 400);
  settings({ promotionPath: [{ name: 'QA', gateTests: true }, { name: 'PROD', gateTests: true }], promotionPathByProject: { p1: [{ name: 'PROD', gateTests: false }] } });
  ORG(); const t = await call('get', '/', P.admin); assert.deepEqual([t.promotionPath.map((s: any) => s.gate), t.promotionPathByProject.p1.map((s: any) => s.gate)], [['tests', 'tests'], ['none']]);
});
test('a stage with every check asks for Ready to go live, one with the test cases does not, whether or not it needs approval', async () => {
  release('R1'); env('uat', 'UAT'); env('prod', 'PROD'); path({ gate: 'all' }, { gate: 'tests' });
  await envs.pinRelease('uat', 'R1', P.ops); await refused(envs.pinRelease('prod', 'R1', P.ops), /PROD needs Gold Card to pass Ready to go live/, 400);
  path({ gate: 'none' }); await envs.pinRelease('prod', 'R1', P.ops); assert.equal(get('environment', 'prod').releaseId, 'R1');
});
const ask = (u: any, to = 'PROD', releaseId = 'R1') => gov.submit({ targetType: 'release_promote', targetId: releaseId, to, note: 'please' } as any, u);
test('a stage ticked Approval: the move is asked for, somebody else decides, and it happens then', async () => {
  release('R0'); release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); env('prod', 'PROD', { releaseId: 'R0' }); path({ gate: 'none', approval: true });
  await refused(envs.pinRelease('prod', 'R1', P.ops), /PROD needs approval: ask for it/, 409); await refused(ask(P.cp), /cannot release/); await refused(ask(P.ops, 'UAT'), /UAT needs no approval/, 400);
  const q = await ask(P.ops); assert.deepEqual([q.title, (q.snapshot as any).stage, (q.snapshot as any).fromName, get('environment', 'prod').releaseId], ['R1 to PROD', 'PROD', 'R0', 'R0']);
  assert.deepEqual((await home(P.pa)).toApprove.map((x: any) => x.id), [q.id]); await refused(gov.decide(q.id, 'APPROVED', undefined, P.ops), /not an approver/); await refused(gov.decide(q.id, 'APPROVED', undefined, P.cp), /not an approver/);
  await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.equal(get('environment', 'prod').releaseId, 'R1');
  const a = db('auditLog').find(x => x.action === 'release.promote'); assert.deepEqual([a.resourceId, a.details.to, a.details.environmentId, a.details.from, a.details.requestedBy], ['R1', 'PROD', 'prod', 'R0', 'ops@x']);
});
test('a move is decided by somebody other than who asked, also for an approver who may release', async () => {
  setTeams([{ name: 'Card releases', members: ['ops', 'ops2'], rights: { release: ['view', 'release', 'approve'] } }]); release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); path({ gate: 'none', approval: true });
  const q = await ask(P.ops); await refused(gov.decide(q.id, 'APPROVED', undefined, P.ops), /you requested this change/, 409); await gov.decide(q.id, 'APPROVED', undefined, P.ops2);
  assert.equal(db('environment').find(e => e.name === 'PROD').releaseId, 'R1');   // the environment of the stage is made when there is none
});
test('what changed since a move was asked for still counts when it is decided, and nothing is half done', async () => {
  release('R1'); release('R2'); env('uat', 'UAT', { releaseId: 'R1' }); env('prod', 'PROD'); path({ gate: 'none', approval: true, promoters: 'ops@x' }); const q = await ask(P.ops);
  get('environment', 'uat').releaseId = 'R2'; await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), /R1 is not live in UAT yet/, 409); get('environment', 'uat').releaseId = 'R1';
  path({ gate: 'all', approval: true }); assert.match((await gov.gate(q.id, P.pa)).blocks.join(), /Ready to go live/); path({ gate: 'none', approval: true, promoters: 'ops@x' });
  get('release', 'R1').status = 'REVOKED'; assert.match((await gov.gate(q.id, P.pa)).blocks.join(), /is revoked/); get('release', 'R1').status = 'PUBLISHED';
  await gov.decide(q.id, 'REJECTED', 'not today', P.pa); assert.equal(get('environment', 'prod').releaseId, null); const again = await ask(P.ops); await gov.decide(again.id, 'APPROVED', undefined, P.pa); assert.equal(get('environment', 'prod').releaseId, 'R1');
});
test('a release that ran in a stage earlier goes back there at once, and one that was asked for is not listed as work twice', async () => {
  release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); env('prod', 'PROD'); path({ gate: 'none', approval: true }); assert.equal((await home(P.ops)).toPromote.length, 1); await ask(P.ops); assert.equal((await home(P.ops)).toPromote.length, 0);
  db('auditLog').push({ id: 'x', workspaceId: 'ws1', action: 'environment.pin', resourceId: 'prod', details: { releaseId: 'R1' } }); await envs.pinRelease('prod', 'R1', P.ops); assert.equal(get('environment', 'prod').releaseId, 'R1');
});
test('the release of one unit passes the same checks of its product before a stage', async () => {
  const unit = (id: string, key: string, o: any = {}) => release(id, { manifest: { format: 'xrules-unit-release', unit: `product:${key}`, kind: 'product', key, content: { topics: [{ id: 't1' }], rules: [], flows: [] }, ...o } }); unit('u1', 'Gold Card'); unit('u2', 'Gold Card', { imported: { file: 'x' } });
  env('uat', 'UAT'); env('prod', 'PROD', { overrides: { units: { 'product:Gold Card': { history: [{ releaseId: 'u3' }] } } } }); unit('u3', 'Gold Card'); path({ gate: 'all' }, { gate: 'tests' });
  const go = (id: string, e: string, o: any = {}) => promotion.assertUnitReady(get('release', id), get('environment', e), o);
  await go('u1', 'uat'); await refused(go('u1', 'prod'), /PROD needs Gold Card to pass Ready to go live/, 400); await go('u3', 'prod'); await go('u2', 'prod');   // ran there before; checked in another installation
  db('testCase').push({ id: 'tc', projectId: 'p1', name: 'c', targetType: 'topic', targetId: 't1', lastStatus: 'PASS', input: {}, expectations: [{ kind: 'equals', path: 'x', value: 1 }], deletedAt: null });
  await go('u1', 'uat', { cases: false }); await refused(go('u1', 'uat'), /UAT needs the test cases to pass: 1 of 1 fails \(c\)/, 400); path({ gate: 'none' }); await go('u1', 'prod');
});

// ---------------------------------------------------------------- a product that waits, teams by their rights
test('a product that waits for approval is not changed until the request is withdrawn or decided', async () => {
  db('topic').push({ ...get('topic', 't1'), id: 't2', name: 'Silver', product: 'Silver Card' }); await assertNotWaiting({ topicIds: ['t1', null] });
  db('reviewRequest').push({ id: 'q', projectId: 'p1', targetType: 'topic', targetId: 't1', status: 'PENDING', submittedBy: 'cp@x', createdAt: new Date() });
  for (const of of [{ topicIds: ['t2', 't1'] }, { projectId: 'p1', products: ['Gold Card'] }]) await assert.rejects(assertNotWaiting(of), (e: any) => { assert.deepEqual([e.statusCode, e.code], [409, 'LOCKED_PENDING_APPROVAL']); assert.match(e.message, /Gold is waiting for approval.*cp@x asked for it.*withdraw/); return true; });
  await assertNotWaiting({ topicIds: ['t2'] }); await assertNotWaiting({ projectId: 'p1', products: ['Silver Card'] }); await assertNotWaiting({ projectId: 'p2', products: ['Gold Card'] });
  get('reviewRequest', 'q').status = 'WITHDRAWN'; await assertNotWaiting({ topicIds: ['t1'] });
});
test('an own team with the right counts, also while a team with the standard name exists', async () => {
  P.q = person('q'); P.z = person('z'); TEAMS([{ name: 'Quants', members: ['q'], rights: { models: ['view', 'edit', 'submit'] } }, { name: 'Desk', members: ['z'], rights: { products: ['view', 'approve'] } }]);
  assert.deepEqual([await hasTeam(P.q, 'p1', ROLE.RISK), await hasTeam(P.q, 'p1', ROLE.MV), await hasTeam(P.z, 'p1', ROLE.APPROVER), await hasTeam(P.z, 'p1', ROLE.CP)], [true, false, true, false]);
  card(); await cards.newVersion('card', {}, P.q); assert.equal(open('scorecard_version').length, 1);
});
test('a scorecard of a team that was renamed since stays with the people who may change models', async () => {
  card({ outputSchema: { 'x-contract': { ...contract, ownerTeam: 'Old quants' } } }); await refused(cards.newVersion('card', {}, P.cp), /Old quants/); await cards.newVersion('card', {}, P.risk);
  TEAMS([{ name: 'Old quants', members: ['none'], rights: { models: ['view'] } }]); await refused(cards.newVersion('card', {}, P.risk), /Old quants/); await cards.newVersion('card', {}, P.none);   // while the team is there it is theirs
});
test('a team of some products signs off the impact of those only', async () => {
  P.g = person('g'); TEAMS([{ name: 'Silver approvers', members: ['g'], products: ['Silver Card'], rights: { products: ['view', 'approve'] } }]);
  const sign = (u: any, product = 'Gold Card') => gate.record({ projectId: 'p1', product, kind: 'signoff', artifact: 't1' }, u);
  for (const product of ['Gold Card', 't1']) await refused(sign(P.g, product), /Policy Approver signs off the impact/); await refused(sign(P.pa), /Run the checks first/, 400);
  get('topic', 't1').product = 'Silver Card'; await refused(sign(P.g, 't1'), /Run the checks first/, 400);
  assert.deepEqual([await teamsFor(P.g, 'p1', 'Gold Card'), await teamsFor(P.g, 'p1', 'Silver Card')], [[], [ROLE.APPROVER]]);
});
test('a new name of a team is the name of the promoters of a stage too', async () => {
  path({ promoters: 'Ops / Release, lead@x' }); settings({ promotionPathByProject: { p2: [{ name: 'PROD', promoters: 'ops / release' }] } }); const teams = structuredClone(get('workspace', 'ws1').settings.access.teams); teams.find((t: any) => t.name === 'Ops / Release').name = 'Card releases';
  await access.saveConfig('ws1', { enabled: true, teams }, P.boss); const st = get('workspace', 'ws1').settings; assert.deepEqual([st.promotionPath[1].promoters, st.promotionPathByProject.p2[0].promoters], ['Card releases, lead@x', 'Card releases']);
});

// ---------------------------------------------------------------- View
test('models, releases and the audit trail are read with View; every standard team that has it keeps it', async () => {
  trained(); card(); P.v = person('v'); TEAMS([{ name: 'Desk', members: ['v'], rights: { products: ['view', 'edit'] } }, { name: 'Audit / Management', members: ['boss'] }]);
  await refused(ml.listVersions('m1', P.v), /Desk cannot view in models/); await refused(ml.getVersion('v1', P.v), /cannot view/); await refused(cards.get('card', P.v), /cannot view/); await refused(cards.list('p1', P.v), /cannot view/); await refused(adaptive.list('p1', P.v), /cannot view/); await refused(assertView('p1', P.v, 'release'), /cannot view in release/);
  for (const u of [P.risk, P.mv, P.cp, P.pa, P.ops, P.boss, P.none]) { await ml.listVersions('m1', u); await cards.get('card', u); await adaptive.list('p1', u); await assertView('p1', u, 'release'); }
  await refused(gov.trail('p1', P.cp), /cannot view in audit/); for (const u of [P.boss, P.none, P.admin]) await gov.trail('p1', u);
});
test('a right to change something includes the right to see it', async () => {
  P.v = person('v'); TEAMS([{ name: 'Desk', members: ['v'], rights: { models: ['edit'] } }]); await assertView('p1', P.v, 'models'); assert.ok((await access.mine('ws1', P.v)).rights.models.includes('view'));
});
test('Use is gone from the actions: it never had an effect, and a team saved with it is read as before', async () => {
  assert.ok(!(access.ACTIONS as readonly string[]).includes('use')); assert.ok(!access.defaultTeams().some(t => Object.values(t.rights).some(l => (l as string[]).includes('use'))));
  const c = await access.saveConfig('ws1', { enabled: true, teams: [{ name: 'A', rights: { models: ['view', 'use'] } }] }, P.boss); assert.deepEqual(c.teams[0].rights.models, ['view']);
});
test('a member and an approver in no team may see what Monitor shows', async () => {
  P.lead = person('lead', 'MEMBER', { canApprove: true }); for (const u of [P.none, P.lead]) { const { rights } = await access.mine('ws1', u); assert.ok(['products', 'models', 'shared_rules'].every(a => rights[a].includes('view'))); }
});

// ---------------------------------------------------------------- who is told, what is written down, when it is due
test('the owners of a project are told when a fix session that touched it ends', async () => {
  db('user').push({ id: 'sys', email: 'sys@x', isSystemAdmin: true }); const m = { ...P.none, userId: 'sys', email: 'sys@x' }; db('workspaceMember').push({ id: 'm-sys', workspaceId: 'ws1', userId: 'sys', role: 'MEMBER' });
  P.own = person('own', 'MEMBER', { project: 'ADMIN' });
  settings({ breakglass: { members: ['sys'], requireSecond: false, sessions: [{ id: 'fs', userId: 'sys', email: 'sys@x', reason: 'Wrong limit', minutes: 60, status: 'ACTIVE', startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 9e5).toISOString() }] } });
  await gov.audit('p1', m, 'rule.update', 'rule', 'r1', { name: 'r' }); assert.deepEqual((await home(P.own) as any).fixSessions, []); await breakglass.end('ws1', 'fs', m);
  const [f] = (await home(P.own) as any).fixSessions; assert.deepEqual([f.id, f.projectId, f.project, f.reason, f.by, f.actions], ['fs', 'p1', 'Cards', 'Wrong limit', 'sys@x', 1]); assert.ok(f.endedAt);
  assert.deepEqual((await home(P.cp) as any).fixSessions, []); assert.deepEqual((await home(m) as any).fixSessions, []);
  db('auditLog').find(a => a.action === 'fixsession.summary').createdAt = new Date(Date.now() - 30 * 864e5); assert.deepEqual((await home(P.own) as any).fixSessions, []);
});
test('one test case, a sheet of them and a scorecard leave an entry that names them', async () => {
  const log = (action: string) => db('auditLog').filter(a => a.action === action).map(a => [a.resource, a.resourceId, a.details.cases, a.userId]); const exp: any = [{ kind: 'equals', path: 'x', value: 1 }];
  const c = await testing.createCase({ name: 'Young', targetType: 'topic', targetId: 't1', input: { age: 20 }, expectations: exp }, P.cp); await testing.updateCase(c.id, { input: { age: 21 } }, P.cp); await testing.updateCase(c.id, { input: { age: 21 } }, P.cp);
  assert.deepEqual([log('case.create'), log('case.update')], [[['topic', 't1', ['Young'], 'cp']], [['topic', 't1', ['Young'], 'cp']]]); db('auditLog').length = 0;
  await testing.saveSheet({ targetType: 'topic', targetId: 't1', rows: [{ id: c.id, name: 'Young', input: { age: 21 }, expectations: exp }, { name: 'A', input: {}, expectations: exp }, { name: 'B', input: {}, expectations: exp }] }, P.cp);
  assert.deepEqual([log('case.create'), log('case.update')], [[['topic', 't1', ['A', 'B'], 'cp']], []]);
});
test('a change of team rights says which rights, before and after', async () => {
  const teams = structuredClone(get('workspace', 'ws1').settings.access.teams); teams[0].rights.models = ['view', 'submit']; teams[0].members = ['risk', 'none']; teams.pop(); teams.push({ name: 'New', rights: { data: ['view'] } });
  await access.saveConfig('ws1', { enabled: true, teams }, P.boss); const d = db('auditLog').find(a => a.action === 'access.update').details;
  assert.deepEqual(d.rights.filter((r: any) => r.team === 'Risk Modeling'), [{ team: 'Risk Modeling', area: 'models', from: ['view', 'edit', 'submit'], to: ['view', 'submit'] }]);
  assert.deepEqual([d.added, d.removed, d.members], [['New'], ['Ops / Release'], [{ team: 'Risk Modeling', added: ['none@x'], removed: ['all@x'] }, { team: 'Ops / Release', added: [], removed: ['ops@x', 'ops2@x'] }]]);
  assert.ok(d.rights.some((r: any) => r.team === 'New' && r.area === 'data' && !r.from.length && r.to.includes('view')));
});
test('a request is due after the days set for the organization, and says whether evidence is attached', async () => {
  const q = (id: string, days: number, o: any = {}) => db('reviewRequest').push({ id, projectId: 'p1', targetType: 'topic', targetId: id, title: id, status: 'PENDING', submittedBy: 'cp@x', createdAt: new Date(Date.now() - days * 864e5), ...o });
  q('old', 5, { evidence: { tests: { total: 1, passed: 1 } } }); q('new', 1, { evidence: { product: 'Gold Card' } }); q('move', 1, { targetType: 'release_promote', evidence: { checks: { gate: 'none' } } }); q('done', 9, { status: 'APPROVED' }); const seen = async () => Object.fromEntries((await gov.list('p1', P.pa) as any[]).map(r => [r.id, [r.due && Math.round((+r.due - +r.createdAt) / 864e5), r.overdue, r.hasEvidence]]));
  assert.deepEqual(await seen(), { old: [null, false, true], new: [null, false, false], move: [null, false, false], done: [null, false, false] });
  await refused(call('put', '/', P.admin, { approvalDays: 0 }), /1 to 90 days/, 400); ORG(); await call('put', '/', P.admin, { approvalDays: 3 }); assert.equal((await call('get', '/', P.admin)).approvalDays, 3);
  assert.deepEqual(await seen(), { old: [3, true, true], new: [3, false, false], move: [3, false, false], done: [null, false, false] }); const a = db('auditLog').find(x => x.action === 'tenant.approval_days'); assert.deepEqual([a.details.before, a.details.after], [null, 3]);
  await call('put', '/', P.admin, { approvalDays: null }); assert.equal((await call('get', '/', P.admin)).approvalDays, null);
});
test('the most days an API key may last: off until somebody sets it, and in the audit trail', async () => {
  ORG(); assert.equal((await call('get', '/', P.admin)).apiKeyMaxDays, null); await refused(call('put', '/', P.admin, { apiKeyMaxDays: 0 }), /1 to 3650 days/, 400);
  await call('put', '/', P.admin, { apiKeyMaxDays: 90 }); assert.equal((await call('get', '/', P.admin)).apiKeyMaxDays, 90); await call('put', '/', P.admin, { approvalDays: 3 }); assert.equal((await call('get', '/', P.admin)).apiKeyMaxDays, 90);
  await call('put', '/', P.admin, { apiKeyMaxDays: '' }); assert.deepEqual(db('auditLog').filter(x => x.action === 'tenant.api_key_days').map(a => [a.details.before, a.details.after]), [[null, 90], [90, null]]);
});
