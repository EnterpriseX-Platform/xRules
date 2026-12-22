// npx tsx --test src/__tests__/split-needs.test.ts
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
import * as ops from '../platform/ops.js';
import * as units from '../platform/units.js';
import * as topics from '../platform/topics.js';
import * as prodset from '../platform/product-settings.js';
import * as rel from '../services/releases.service.js';
import * as models from '../services/models.service.js';
import * as suites from '../services/testsuites.service.js';
import platformRoutes from '../routes/platform.routes.js';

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

const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [], bundle: { parts: {} } }, ...at(), ...o });
const path = (prod: any = {}, uat: any = {}) => settings({ promotionPath: [{ name: 'UAT', ...uat }, { name: 'PROD', ...prod }] });

test('Move to a stage that needs approval asks for it; the others move at once', async () => {
  release('R0'); release('R1'); env('uat', 'UAT'); env('prod', 'PROD', { releaseId: 'R0' }); path({ gate: 'none', approval: true }, { gate: 'tests' });
  const a: any = await ops.promote({ releaseId: 'R1', to: 'UAT' }, P.ops); assert.deepEqual([a.release, a.environment, a.review, get('environment', 'uat').releaseId], ['R1', 'UAT', null, 'R1']);
  const b: any = await ops.promote({ releaseId: 'R1', to: 'PROD', note: 'go' }, P.ops); assert.equal(get('environment', 'prod').releaseId, 'R0'); assert.equal(get('reviewRequest', b.review).note, 'go');
  await gov.decide(b.review, 'APPROVED', undefined, P.pa); assert.equal(get('environment', 'prod').releaseId, 'R1');
});
test('a release of one product meets the check of the stage when asked for and when decided', async () => {
  const unit = (id: string) => release(id, { manifest: { format: 'xrules-unit-release', unit: 'product:Gold Card', kind: 'product', key: 'Gold Card', content: { topics: [{ id: 't1' }], rules: [], flows: [] } } }); unit('u1'); env('prod', 'PROD');
  settings({ promotionPath: [{ name: 'PROD', gate: 'all' }] }); await refused(units.requestActivate({ releaseId: 'u1', env: 'PROD' }, P.ops), /Ready to go live/, 400); assert.equal(open('unit_release').length, 0);
  settings({ promotionPath: [{ name: 'PROD', gate: 'none' }] }); const q: any = await units.requestActivate({ releaseId: 'u1', env: 'PROD' }, P.ops);
  settings({ promotionPath: [{ name: 'PROD', gate: 'all' }] }); assert.match((await gov.gate(q.review, P.pa)).blocks.join(), /Ready to go live/); await refused(gov.decide(q.review, 'APPROVED', undefined, P.pa), /Ready to go live/, 409);
  settings({ promotionPath: [{ name: 'PROD', gate: 'none' }] }); await gov.decide(q.review, 'APPROVED', undefined, P.pa); assert.equal(get('environment', 'prod').overrides.units['product:Gold Card'].releaseId, 'u1');
});
test('steps, settings and parts of a product that waits stay; its description does not', async () => {
  db('productSetting').push({ id: 's1', projectId: 'p1', name: 'Min', position: 0, values: { 'Gold Card': 1, 'Silver Card': 1 }, deletedAt: null, ...at() }, { id: 's2', projectId: 'p1', name: 'Old', position: 1, values: { 'Gold Card': 1 }, deletedAt: new Date(), ...at() });
  db('rule').push({ id: 'r1', projectId: 'p1', slug: 'r1', name: 'r1', type: 'FORMULA', status: 'DRAFT', version: 0, tags: [], definition: calc('1'), topicId: 't1', deletedAt: null, ...at() });
  const waits = (p: Promise<any>) => refused(p, /Gold is waiting for approval/, 409); const row = (gold: number, silver: number, name = 'Min') => prodset.save({ projectId: 'p1', rows: [{ id: 's1', name, values: { 'Gold Card': gold, 'Silver Card': silver } }] }, P.cp);
  db('reviewRequest').push({ id: 'q', projectId: 'p1', targetType: 'topic', targetId: 't1', status: 'PENDING', submittedBy: 'cp@x', createdAt: new Date() });
  await waits(topics.setStages('t1', { stages: [] }, P.cp)); await waits(topics.update('t1', { name: 'Other' }, P.cp)); await waits(topics.update('t1', { product: 'Silver Card' }, P.cp)); await waits(topics.assign({ topicId: null, kind: 'rule', id: 'r1' }, P.cp)); await waits(topics.remove('t1', P.cp));
  await waits(row(2, 1)); await waits(row(1, 1, 'Minimum')); await waits(prodset.remove(['s1'], P.cp)); await waits(prodset.restore(['s2'], P.cp));
  await topics.update('t1', { description: 'words', name: 'Gold' }, P.cp); await row(1, 2); assert.equal(get('productSetting', 's1').values['Silver Card'], 2);
  get('reviewRequest', 'q').status = 'WITHDRAWN'; await row(2, 2); await topics.setStages('t1', { stages: [] }, P.cp);
});
test('View counts for releases and models on their pages', async () => {
  trained(); Object.assign(get('model', 'm1'), { tags: [], versions: [], createdBy: null }); release('R1'); Object.assign(get('release', 'R1'), { pinnedIn: [] }); P.v = person('v'); TEAMS([{ name: 'Desk', members: ['v'], rights: { products: ['view', 'edit'] } }]);
  for (const f of [(u: any) => rel.list('p1', u), (u: any) => rel.get('R1', u), (u: any) => units.listReleases('p1', u), (u: any) => models.listModels('p1', u), (u: any) => models.getModel('m1', u)]) { await refused(f(P.v), /cannot view/); for (const u of [P.cp, P.none]) await f(u); }
});
for (const k of ['create', 'update']) { const f = any.testSuite[k]; any.testSuite[k] = async (a: any) => { const { rules, ...data } = a.data; return { createdAt: new Date(), updatedAt: new Date(), ...(await f({ ...a, data })), rules: [] }; }; }
test('a test suite made, changed or removed is in the audit trail', async () => {
  const s = await suites.createSuite({ name: 'Night', projectId: 'p1' }, P.cp); await suites.updateSuite(s.id, { name: 'Day' }, P.cp); await suites.deleteSuite(s.id, P.cp);
  assert.deepEqual(db('auditLog').filter(a => a.resource === 'test_suite').map(a => [a.action, a.details.name]), [['suite.create', 'Night'], ['suite.update', 'Day'], ['suite.remove', 'Day']]); db('auditLog').length = 0;
  const go = async (url: string, req: any) => { const l = (platformRoutes as any).stack.find((x: any) => x.route?.path === url && x.route.methods.post); let e: any; await l.route.stack.at(-1).handle({ params: {}, query: {}, body: {}, user: P.cp, ...req }, { status() { return this; }, json() {} }, (x: any) => { e = x; }); if (e) throw e; };
  await go('/suites', { body: { projectId: 'p1', name: 'Page' } }); await go('/suites/:id/remove', { params: { id: db('testSuite').at(-1)!.id } }); assert.deepEqual(db('auditLog').map(a => [a.action, a.details.name]), [['suite.create', 'Page'], ['suite.remove', 'Page']]);
});
