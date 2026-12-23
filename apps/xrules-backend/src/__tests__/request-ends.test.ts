// npx tsx --test src/__tests__/request-ends.test.ts
// How a request ends: a request that is left over changes nothing that callers get, a sign-off ends with its request, a person is
// known by who they are and not by their address, and a request can always be decided or taken back, whoever left meanwhile.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as cards from '../platform/scorecards.js';
import * as adaptive from '../platform/adaptive.js';
import * as ml from '../platform/ml.js';
import * as models from '../services/models.service.js';
import * as users from '../services/users.service.js';
import * as ops from '../platform/ops.js';
import { runForTarget } from '../platform/testing.js';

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

const off = () => settings({ access: { ...get('workspace', 'ws1').settings.access, enabled: false } });
const status = (n: number) => db('ruleVersion').find(x => x.version === n)?.status;
const lead = () => (P.lead = person('lead', 'MEMBER', { canApprove: true }));
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });

// ---------------------------------------------------------------- what is left over
test('a scorecard version approved on its page closes its open request, and what is left over does not take it away', async () => {
  for (const end of ['withdraw', 'send back']) {
    db('rule').length = db('ruleVersion').length = db('reviewRequest').length = 0; TEAMS(); card(); await cards.newVersion('card', {}, P.risk); const [q] = open('scorecard_version'); lead(); off();
    await cards.decide('card', 2, { decision: 'approve' }, P.lead); assert.deepEqual([status(2), get('reviewRequest', q.id).status, get('reviewRequest', q.id).reviewedBy], ['PUBLISHED', 'APPROVED', 'lead@x']);
    get('reviewRequest', q.id).status = 'PENDING';                             // one that was left open by an earlier release
    await (end === 'withdraw' ? gov.withdraw(q.id, undefined, P.risk) : gov.decide(q.id, 'REJECTED', 'old', P.admin));
    assert.equal(status(2), 'PUBLISHED', end);
  }
});
test('the same where approval is switched off instead of the teams, and for one that is sent back on its page', async () => {
  card(); await cards.newVersion('card', {}, P.risk); const [q] = open('scorecard_version'); settings({ requireApproval: false });
  await cards.decide('card', 2, { decision: 'reject', note: 'no' }, P.mv); assert.deepEqual([status(2), get('reviewRequest', q.id).status, get('reviewRequest', q.id).decisionNote], ['ARCHIVED', 'REJECTED', 'no']);
});
test('a live adaptive snapshot stays live when its old request ends', async () => {
  learner(); await adaptive.snapshot('ad', {}, P.risk); const [q] = open('adaptive_snapshot'); lead(); off();
  await adaptive.decideSnapshot('ad', 1, { decision: 'approve' }, P.lead); assert.equal(get('reviewRequest', q.id).status, 'APPROVED');
  get('reviewRequest', q.id).status = 'PENDING'; await gov.withdraw(q.id, undefined, P.risk); assert.equal(db('modelVersion')[0].status, 'PUBLISHED');
});
test('a trained model put live on its page closes its open request', async () => {
  trained(); const q = await gov.submit({ targetType: 'model_version', targetId: 'v1' }, P.risk); off();
  await ml.publish('v1', P.none); assert.deepEqual([get('modelVersion', 'v1').status, get('reviewRequest', q.id).status], ['PUBLISHED', 'APPROVED']);
});

// ---------------------------------------------------------------- the sign-off of a model version
for (const how of ['sent back', 'withdrawn']) test(`a model version whose request was ${how} is not put live without the approve right, and is signed off again`, async () => {
  trained(); const q = await gov.submit({ targetType: 'model_version', targetId: 'v1' }, P.risk); await gov.signOff(q.id, 'fine', P.mv);
  await (how === 'withdrawn' ? gov.withdraw(q.id, 'found a bug', P.risk) : gov.decide(q.id, 'REJECTED', 'no', P.pa));
  assert.equal(get('modelVersion', 'v1').report.signOff, undefined); assert.equal(get('modelVersion', 'v1').report.metrics.auc, 0.8);
  await refused(ml.publish('v1', P.none), /not an approver of models/); assert.equal(get('modelVersion', 'v1').status, 'READY'); assert.equal(open('model_version').length, 0);
  const again = await gov.submit({ targetType: 'model_version', targetId: 'v1' }, P.risk); assert.equal(again.signedOffAt, null);
  await refused(ml.publish('v1', P.pa), /Validation has not signed off/); await gov.signOff(again.id, undefined, P.mv); await ml.publish('v1', P.pa); assert.equal(get('modelVersion', 'v1').status, 'PUBLISHED');
});
test('putting a signed-off model version live always goes through a request, and one below its pass mark leaves none', async () => {
  trained({ report: { metrics: { auc: 0.8 }, signOff: { by: 'mv@x', userId: 'mv', at: new Date().toISOString() } } });
  await refused(ml.publish('v1', P.none), /not an approver of models/); await ml.publish('v1', P.pa);
  const [q] = db('reviewRequest'); assert.deepEqual([q.status, q.submittedBy, q.reviewedBy], ['APPROVED', 'risk@x', 'pa@x']);
  db('modelVersion').push({ id: 'v2', modelId: 'm1', version: 2, status: 'READY', config: {}, report: { metrics: { auc: 0.5 }, signOff: { by: 'mv@x', userId: 'mv', at: new Date().toISOString() } }, createdById: 'risk', ...at() });
  await refused(ml.publish('v2', P.pa), /0.5 is below 0.6/, 400); assert.equal(open('model_version').length, 0);
});

// ---------------------------------------------------------------- a person, not an address
const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [], bundle: { parts: {} } }, ...at(), ...o });
const path = (prod: any = {}, uat: any = {}) => settings({ promotionPath: [{ name: 'UAT', ...uat }, { name: 'PROD', ...prod }] });
const shared = () => { db('rule').push({ id: 'r1', projectId: 'p1', slug: 'r1', name: 'Shared', type: 'FORMULA', status: 'DRAFT', version: 2, tags: [], definition: calc('a * 2'), inputSchema: null, outputSchema: null, ruleVariables: null, engine: null, createdById: 'x', locked: false, library: false, topicId: null, libraryRef: null, reviewState: null, ...at() });
  db('ruleVersion').push({ id: 'rv1', ruleId: 'r1', version: 1, status: 'PUBLISHED', definition: calc('a'), createdById: 'x', ...at() }); db('testCase').push({ id: 'tc', projectId: 'p1', name: 'c', targetType: 'rule', targetId: 'r1', lastStatus: 'PASS', input: {}, expectations: [], deletedAt: null, ...at() }); };
test('a new e-mail address does not make an own request somebody else\'s', async () => {
  setTeams([{ name: 'Card releases', members: ['ops', 'ops2'], rights: { release: ['view', 'release', 'approve'] } }]); release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); path({ gate: 'none', approval: true });
  const q = await gov.submit({ targetType: 'release_promote', targetId: 'R1', to: 'PROD' } as any, P.ops); await users.updateProfile('ops', { email: 'ops-new@x' }); const me = { ...P.ops, email: 'ops-new@x' };
  await refused(gov.decide(q.id, 'APPROVED', undefined, me), /you requested this change/, 409); await refused(gov.decide(q.id, 'REJECTED', undefined, me), /cannot decide your own submission/);
  const mine = await gov.pending('p1', me); assert.deepEqual([mine.forMe, mine.mine], [0, 1]);
  await gov.withdraw(q.id, undefined, me); assert.equal(get('reviewRequest', q.id).status, 'WITHDRAWN');
});
test('whoever takes over an address does not take over its requests, and a sign-off stays with its person', async () => {
  shared(); const q = await gov.submit({ targetType: 'rule', targetId: 'r1' }, P.cp); const other = { ...P.none, email: 'cp@x' }; await refused(gov.withdraw(q.id, undefined, other), /Only the person who submitted it/);
  card(); await cards.newVersion('card', {}, P.risk); const [v] = open('scorecard_version'); await gov.signOff(v.id, undefined, P.all); await refused(gov.decide(v.id, 'APPROVED', undefined, { ...P.all, email: 'all-new@x' }), /you signed it off/, 409);
});
test('a request from before the person was kept with it goes by the address', async () => {
  shared(); const q = await gov.submit({ targetType: 'rule', targetId: 'r1' }, P.cp); get('reviewRequest', q.id).submittedById = null; await gov.withdraw(q.id, undefined, P.cp); assert.equal(get('reviewRequest', q.id).status, 'WITHDRAWN');
});

// ---------------------------------------------------------------- the asker left
const flowAsked = () => { db('flow').push({ id: 'f1', projectId: 'p1', slug: 'f1', name: 'Enrich', kind: 'DECISION', status: 'DRAFT', version: 1, topicId: null, tags: [], graph: { nodes: [{ id: 'i', type: 'input', data: {} }, { id: 'o', type: 'output', data: {} }], edges: [{ id: 'e', source: 'i', target: 'o' }] }, inputSchema: null, outputSchema: null, reviewState: null, ...at() });
  db('testCase').push({ id: 'fc', projectId: 'p1', name: 'c', targetType: 'decision_flow', targetId: 'f1', lastStatus: 'PASS', input: {}, expectations: [], deletedAt: null, ...at() }); };
for (const how of ['left the organization', 'became a viewer']) test(`a rule is approved although its asker ${how}`, async () => {
  shared(); const q = await gov.submit({ targetType: 'rule', targetId: 'r1' }, P.cp); const m = db('workspaceMember');
  if (how === 'became a viewer') m.find(x => x.userId === 'cp').role = 'VIEWER'; else m.splice(m.findIndex(x => x.userId === 'cp'), 1);
  await runForTarget('rule', 'r1'); await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.equal(get('reviewRequest', q.id).status, 'APPROVED');
  const live = db('ruleVersion').filter(v => v.ruleId === 'r1' && v.status === 'PUBLISHED').at(-1); assert.deepEqual([live.version, live.createdById], [2, 'pa']);
});
test('a flow is approved although its asker left, by an approver who may not edit it', async () => {
  flowAsked(); setTeams([{ name: 'Integration', members: ['cp'], rights: { integration: ['view', 'edit', 'submit'] } }, { name: 'Second pair of eyes', members: ['pa'], rights: { integration: ['view', 'approve'] } }]);
  const q = await gov.submit({ targetType: 'decision_flow', targetId: 'f1' }, P.cp); db('workspaceMember').splice(db('workspaceMember').findIndex(x => x.userId === 'cp'), 1); db('projectMember').push({ id: 'pm', projectId: 'p1', userId: 'pa', role: 'VIEWER' });
  await runForTarget('decision_flow', 'f1'); await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.equal(get('flow', 'f1').status, 'PUBLISHED');
  // the approval of somebody else gives no right to publish the next draft
  Object.assign(get('flow', 'f1'), { status: 'DRAFT', graph: { nodes: [{ id: 'x' }], edges: [] } }); const { publishFlow } = await import('../services/flows.service.js'); await refused(publishFlow('f1', undefined, P.pa), /./);
});

// ---------------------------------------------------------------- what it was about is gone, or nobody knows who made it
test('a request about a version that was deleted is sent back or withdrawn, without an error', async () => {
  learner(); await adaptive.snapshot('ad', {}, P.risk); const [a] = open('adaptive_snapshot'); db('modelVersion').length = 0; await gov.decide(a.id, 'REJECTED', 'x', P.pa); assert.equal(get('reviewRequest', a.id).status, 'REJECTED');
  card(); await cards.newVersion('card', {}, P.risk); const [c] = open('scorecard_version'); db('ruleVersion').length = 0; await gov.withdraw(c.id, undefined, P.risk); assert.equal(get('reviewRequest', c.id).status, 'WITHDRAWN');
  assert.ok(db('auditLog').some(x => x.action === 'review.withdraw' && x.details.reviewId === c.id));
});
test('deleting a model withdraws the open requests of its versions', async () => {
  trained(); const q = await gov.submit({ targetType: 'model_version', targetId: 'v1' }, P.risk); await models.deleteModel('m1', P.risk);
  assert.deepEqual([get('reviewRequest', q.id).status, get('reviewRequest', q.id).decisionNote], ['WITHDRAWN', 'The model was deleted']);
});
test('a version whose maker is not known any more is approved by the one approver there is', async () => {
  setTeams([{ name: 'Policy Approver', members: ['pa'] }]); card(); db('ruleVersion').push({ id: 'old', ruleId: 'card', version: 2, status: 'DRAFT', message: 'v2', definition: calc('score*2'), createdById: 'gone', ...at() });
  await cards.decide('card', 2, { decision: 'approve' }, P.pa); assert.deepEqual([status(2), db('reviewRequest')[0].submittedBy], ['PUBLISHED', 'gone']);
});

// ---------------------------------------------------------------- a path saved before
test('a path from before keeps its checks: the test cases, and everything only where Approval was ticked', async () => {
  settings({ access: { enabled: false, teams: [] }, requireApproval: false }); release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); env('prod', 'PROD');
  settings({ promotionPath: [{ name: 'UAT', gateTests: true, approval: false }, { name: 'PROD', gateTests: true, approval: false }] }); await ops.promote({ releaseId: 'R1', to: 'PROD' }, P.admin); assert.equal(get('environment', 'prod').releaseId, 'R1');
  settings({ promotionPath: [{ name: 'UAT', gateTests: true }, { name: 'PROD', gateTests: true, approval: true }] }); release('R2'); get('environment', 'uat').releaseId = 'R2'; await refused(ops.promote({ releaseId: 'R2', to: 'PROD' }, P.admin), /Ready to go live/, 400);
});
test('where the organization needs no approval, a path from before asks for no second person; a stage ticked since does', async () => {
  settings({ access: { enabled: false, teams: [] }, requireApproval: false }); db('topic').length = 0; release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); env('prod', 'PROD'); path({ gateTests: false, approval: true });
  await refused(gov.submit({ targetType: 'release_promote', targetId: 'R1', to: 'PROD' } as any, P.admin), /needs no approval/, 400);
  await ops.promote({ releaseId: 'R1', to: 'PROD' }, P.admin); assert.equal(get('environment', 'prod').releaseId, 'R1');
  release('R2'); get('environment', 'uat').releaseId = 'R2'; 
  const waits = async () => { const r: any = await ops.promote({ releaseId: 'R2', to: 'PROD' }, P.admin); assert.ok(r.review); assert.equal(get('environment', 'prod').releaseId, 'R1'); };
  path({ gate: 'none', approval: true }); await waits(); settings({ requireApproval: true }); path({ gateTests: false, approval: true }); await waits();
});

// ---------------------------------------------------------------- releases
test('two releases are compared, and one is exported, with the View right on releases', async () => {
  P.v = person('v'); TEAMS([{ name: 'Desk', members: ['v'], rights: { products: ['view', 'edit'] } }]); const b = (v: string) => ({ manifest: { bundle: { parts: { rules: [{ key: 'r', v }] } } } }); release('R1', b('1')); release('R2', b('2'));
  await refused(ops.compareReleases('R1', 'R2', P.v), /./); await refused(ops.exportBundle({ releaseId: 'R1' }, P.v), /./); assert.equal((await ops.compareReleases('R1', 'R2', P.ops)).full, true);
});

test('a version its maker took back reads Withdrawn, one that was refused reads Sent back', async () => {
  card(); await cards.newVersion('card', {}, P.risk); const [c] = open('scorecard_version'); await gov.withdraw(c.id, undefined, P.risk);
  const said = async () => (await cards.get('card', P.risk) as any).versions[0].status; assert.equal(await said(), 'Withdrawn');
  get('reviewRequest', c.id).status = 'REJECTED'; assert.equal(await said(), 'Sent back');
  learner(); await adaptive.snapshot('ad', {}, P.risk); const [a] = open('adaptive_snapshot'); await gov.withdraw(a.id, undefined, P.risk);
  const snap = async () => (await adaptive.get('ad', P.risk)).snapshots[0].status; assert.equal(await snap(), 'Withdrawn'); get('reviewRequest', a.id).status = 'REJECTED'; assert.equal(await snap(), 'Sent back');
});
