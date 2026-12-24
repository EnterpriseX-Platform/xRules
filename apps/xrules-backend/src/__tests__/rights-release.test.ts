// npx tsx --test src/__tests__/rights-release.test.ts
// Who may change integrations, models, releases and environments, and what an import may write. Every change is tried by one
// person of each team: the right teams get through, the others get 403 and nothing is written, people in no team work as before.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import kafka from 'kafkajs';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as flows from '../services/flows.service.js';
import * as specs from '../services/apispecs.service.js';
import * as apiops from '../services/apiops.service.js';
import * as conns from '../services/connections.service.js';
import * as models from '../services/models.service.js';
import * as jobs from '../services/jobs.service.js';
import * as envs from '../services/environments.service.js';
import * as releases from '../services/releases.service.js';
import * as ml from '../platform/ml.js';
import * as adaptive from '../platform/adaptive.js';
import * as bulk from '../platform/bulk.js';
import * as integration from '../platform/integration.js';
import * as gateway from '../platform/gateway-flow.js';
import * as topicApi from '../platform/topic-api.js';
import * as ops from '../platform/ops.js';
import * as units from '../platform/units.js';
import * as migrate from '../platform/migrate/index.js';
import { localStamp } from '../utils/stamp.js';
import platformRoutes from '../routes/platform.routes.js';
import eventsRoutes from '../routes/events.routes.js';

const TEAM: Record<string, string> = { risk: 'Risk Modeling', mv: 'Model Validation', cp: 'Credit Policy', appr: 'Policy Approver', arch: 'Architecture', ops: 'Ops / Release', audit: 'Audit / Management' };
let P: Record<string, any>;
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const calc = (n: number) => ({ lines: [{ name: 'approved', expr: `score >= ${n}` }] });
const settings = (o: any) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, ...o }; };
const secret = (id = 'c1') => JSON.parse(conns.decrypt(get('connection', id).configEnc));

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
// what the small database does not do: the defaults of the schema, and a filter through the API of an operation
const defaults: Record<string, any> = { flow: { status: 'DRAFT', version: 0, reviewState: null }, apiSpec: { status: 'DRAFT', reviewState: null }, model: { status: 'DRAFT', version: '1.0.0' }, modelVersion: { status: 'TRAINING' }, reviewRequest: { status: 'PENDING' }, rule: { status: 'DRAFT', version: 0 } };
for (const [t, d] of Object.entries(defaults)) { const make = (prisma as any)[t].create; Object.assign((prisma as any)[t], { create: (a: any) => make({ ...a, data: { ...d, ...a.data } }) }); }
for (const k of ['findMany', 'findFirst']) { const find = (prisma.apiOperation as any)[k]; Object.assign(prisma.apiOperation, { [k]: async (a: any = {}) => { const { spec, ...where } = a.where || {}; if (!spec) return find(a); const ids = await prisma.apiSpec.findMany({ where: spec }); return find({ ...a, where: { ...where, specId: { in: ids.map(x => x.id) } } }); } }); }
function world() {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV;
  P = Object.fromEntries(Object.keys(TEAM).map(k => [k, person(k)]));
  // in no team: a member (editor of the project), a viewer and an administrator
  P.none = person('none'); P.viewer = person('viewer', 'VIEWER'); P.admin = person('admin', 'ADMIN');
  setTeams(Object.entries(TEAM).map(([k, name]) => ({ name, members: [k] })));
  const at = { createdAt: new Date(), updatedAt: new Date() };
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, ...at }, { id: 't2', projectId: 'p1', name: 'Silver', product: 'Silver Card', shape: 'steps', stages: null, settings: null, deletedAt: null, ...at });
  const rule = (id: string, o: any = {}) => db('rule').push({ id, projectId: 'p1', slug: id, name: id, type: 'FORMULA', status: 'DRAFT', version: 1, tags: [], definition: calc(650), createdById: 'x', locked: false, library: false, topicId: null, libraryRef: null, reviewState: null, versions: [], ...at, ...o });
  rule('calc', { topicId: 't1' }); rule('free'); rule('card', { type: 'SCORECARD', definition: { attributes: [] } });
  const flow = (id: string, o: any) => db('flow').push({ id, projectId: 'p1', slug: id, alias: id, name: id, kind: 'DECISION', status: 'DRAFT', topicId: null, version: 1, graph: { nodes: [], edges: [] }, inputSchema: null, outputSchema: null, tags: [], schedule: null, locked: false, reviewState: null, lastRunAt: null, challenger: null, ...at, ...o });
  flow('call', {}); flow('step', { topicId: 't1' }); flow('load', { kind: 'DATA' });
  db('apiSpec').push({ id: 'a1', projectId: 'p1', slug: 'a1', name: 'API', basePath: 'loans', version: 1, status: 'DRAFT', tags: [], requestSchema: null, responseSchema: null, reviewState: null, locked: false, ...at }, { id: 'a2', projectId: 'p1', slug: 'a2', name: 'API 2', basePath: 'cards', version: 1, status: 'DRAFT', tags: [], reviewState: null, locked: false, ...at });
  db('apiOperation').push({ id: 'o1', specId: 'a1', method: 'POST', path: '/x', flowId: 'call', targetType: 'flow', targetId: 'call', position: 0, ...at });
  db('connection').push({ id: 'c1', projectId: 'p1', slug: 'core', name: 'Core', type: 'HTTP', meta: {}, configEnc: conns.encrypt(JSON.stringify({ host: 'db.local', user: 'app', password: 'S3cret-1', envs: { UAT: { host: 'uat.local', password: 'S3cret-2' } } })), ...at });
  db('model').push({ id: 'm1', projectId: 'p1', slug: 'm1', name: 'Score', type: 'ML', status: 'DRAFT', version: '0', config: { gate: { metric: 'auc', min: 0.6 } }, createdById: 'risk', ...at });
  db('modelVersion').push({ id: 'v1', modelId: 'm1', version: 1, status: 'READY', config: { algorithm: 'logistic' }, report: { metrics: { auc: 0.8 } }, error: null, createdById: 'risk', trainedAt: new Date(), publishedAt: null, ...at });
  db('dataset').push({ id: 'd1', projectId: 'p1', slug: 'd1', name: 'Applicants', format: 'json', inline: [{ a: 1, y: 1 }, { a: 2, y: 0 }], rowCount: 2, schema: null, ...at });
  db('alertRule').push({ id: 'al1', projectId: 'hub', name: 'Errors', metric: 'error_rate', target: null, threshold: 5, windowMin: 60, enabled: true, channels: [], ...at });
}
beforeEach(world);

const status = (e: any) => e?.statusCode ?? e?.status;
const TABLES = ['flow', 'flowVersion', 'apiSpec', 'apiOperation', 'connection', 'model', 'modelVersion', 'dataset', 'environment', 'release', 'reviewRequest', 'alertRule', 'job', 'bulkRun', 'rule', 'topic', 'testCase', 'testSuite', 'vocabularyTerm', 'productSetting', 'project'];
const written = () => JSON.stringify(TABLES.map(t => db(t)));
const EVERY = [...Object.keys(TEAM), 'none', 'viewer', 'admin'];
/**
 * Tried by everyone. `may` = the teams that get through; `alone` = who does without a team: an editor and the administrators
 * ('write'), or the administrators only ('admin'). `past` = what the person is told who gets past the right and is stopped by the
 * request itself (a 400 or 404, never a crash); without it the change must work. `made` checks what an allowed person leaves behind.
 */
function change(name: string, may: string[], run: (user: any) => Promise<any>, o: { before?: () => void; audit?: string; past?: RegExp; made?: (out: any, who: string) => void; alone?: 'write' | 'admin' } = {}) {
  test(name, async () => {
    const ok = [...may, 'admin', ...(o.alone === 'admin' ? [] : ['none'])];
    // the last three once more in an organization that has no teams at all
    for (const [who, teams] of [...EVERY.map(w => [w, true]), ['none', false], ['viewer', false], ['admin', false]] as [string, boolean][]) {
      world(); if (!teams) get('workspace', 'ws1').settings.access.enabled = false; o.before?.(); const was = written();
      if (ok.includes(who)) {
        let out: any, told: any = null; await run(P[who]).then(x => { out = x; }, e => { told = e; });
        if (o.past) { assert.ok(told, `${who}: stopped by the request itself`); assert.ok([400, 404].includes(status(told)), told.stack); assert.match(told.message, o.past); }
        else if (told) throw new Error(`${who} should be allowed: ${told.stack}`);
        o.made?.(out, who);
        if (o.audit) assert.ok(db('auditLog').some(a => a.action === o.audit), `${who}: ${o.audit} is in the audit trail, found ${db('auditLog').map(a => a.action)}`);
      } else {
        await assert.rejects(run(P[who]), (e: any) => { assert.equal(status(e), 403, `${who}: ${e.stack}`); return true; }, `${who} should be refused`);
        assert.equal(written(), was, `${who}: nothing is written when refused`);
      }
    }
  });
}
const refused = (p: Promise<any>, why: RegExp, code = 403) => assert.rejects(p, (e: any) => { assert.equal(status(e), code, e.stack); assert.match(e.message, why); return true; });
/** The handlers of one route, run in order the way express does. */
async function route(router: any, method: string, path: string, req: any) {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route.methods[method]); assert.ok(layer, `${method} ${path} exists`);
  let out: any;
  for (const f of layer.route.stack.map((s: any) => s.handle).slice(1)) await new Promise<void>((yes, no) => {
    const res: any = { status: () => res, json: (x: any) => { out = x; yes(); return res; }, send: () => { yes(); return res; } };
    Promise.resolve(f({ query: {}, body: {}, headers: {}, params: {}, ...req }, res, (e?: any) => (e ? no(e) : yes()))).catch(no);
  });
  return out?.data;
}

// ---------------------------------------------------------------- 1. flows, APIs, operations, triggers, alerts, connections
change('flow: create', ['arch'], u => flows.createFlow({ projectId: 'p1', name: 'New' }, u), { audit: 'flow.create' });
change('flow: create as a step of a product', ['cp'], u => flows.createFlow({ projectId: 'p1', name: 'New', topicId: 't1' } as any, u), { audit: 'flow.create' });
change('flow: change', ['arch'], u => flows.updateFlow('call', { name: 'Call 2' }, u), { audit: 'flow.update' });
change('flow of a product: change', ['cp'], u => flows.updateFlow('step', { name: 'Step 2' }, u), { audit: 'flow.update' });
change('flow: archive', ['arch'], u => flows.archiveFlow('call', u), { audit: 'flow.archive' });
change('flow: remove', ['arch'], u => flows.deleteFlow('call', u), { audit: 'flow.delete' });
change('flow: bring back', ['arch'], u => flows.restoreFlow('call', { status: 'DRAFT' }, u), { audit: 'flow.restore', before: () => { get('flow', 'call').status = 'ARCHIVED'; } });
change('flow: publish without the approval step', ['arch'], u => flows.publishFlow('call', undefined, u), { audit: 'flow.publish', before: () => settings({ requireApproval: false }) });
change('flow: challenger', ['arch'], u => route(platformRoutes, 'put', '/flows/:id/challenger', { params: { id: 'call' }, body: { sampleRate: 0.1 }, user: u }), { audit: 'flow.challenger' });
change('API: create', ['arch'], u => specs.create({ projectId: 'p1', name: 'New API' }, u), { audit: 'api.create' });
change('API: change', ['arch'], u => specs.update('a1', { name: 'API 1' }, u), { audit: 'api.update' });
change('API: remove', ['arch'], u => specs.remove('a1', u), { audit: 'api.delete' });
change('API: draft', ['arch'], u => apiops.saveDraft('a1', {} as any, u));
change('API: throw the draft away', ['arch'], u => apiops.discardDraft('a1', u), { audit: 'api.draft_discard' });
change('API: details', ['arch'], u => apiops.saveDetails('a1', { description: 'x' }, u), { audit: 'api.update' });
change('operation: add', ['arch'], u => specs.addOperation('a1', { method: 'POST', path: '/y' }, u), { audit: 'operation.create' });
change('operation: change', ['arch'], u => specs.updateOperation('o1', { summary: 'x' }, u), { audit: 'operation.update' });
change('operation: remove', ['arch'], u => specs.removeOperation('o1', u), { audit: 'operation.delete' });
change('operation: move', ['arch'], u => apiops.moveOperation('o1', 'a2', u), { audit: 'operation.move' });
change('product behind an API', ['arch'], u => topicApi.exposeTopic('t1', { mode: 'own' }, u));
change('product behind the gateway API', ['arch'], u => gateway.addToGateway('t1', {}, u));
change('trigger: start by hand', ['arch'], u => route(platformRoutes, 'post', '/triggers/:id/run', { params: { id: 'call' }, user: u }), { audit: 'trigger.run' });
change('data flow: start by hand (also those who keep the data)', ['arch', 'cp'], u => route(platformRoutes, 'post', '/triggers/:id/run', { params: { id: 'load' }, user: u }), { audit: 'trigger.run' });
change('alert: change', ['arch'], u => route(platformRoutes, 'put', '/alerts/:id', { params: { id: 'al1' }, body: { threshold: 9 }, user: u }), { audit: 'alert.update' , before: hubMembers });
change('alert: remove', ['arch'], u => route(platformRoutes, 'post', '/alerts/:id/remove', { params: { id: 'al1' }, user: u }), { audit: 'alert.delete', before: () => { hubMembers(); Object.assign(get('alertRule', 'al1'), { metric: 'decision_approval_rate', target: 't1' }); } });
change('events: test a Kafka address', ['arch'], u => route(eventsRoutes, 'post', '/kafka/test', { body: { projectId: 'p1', connection: 'bus' }, user: u }), { before: () => { db('connection').push({ ...get('connection', 'c1'), id: 'k1', slug: 'bus', type: 'KAFKA', configEnc: conns.encrypt('{"brokers":"127.0.0.1:1"}') }); }, made: o => assert.equal(o.error, 'nobody answers') });
Object.assign(kafka.Kafka.prototype, { admin: () => ({ connect: async () => { throw new Error('nobody answers'); }, disconnect: async () => {} }) });   // no broker is reached
/** The integration project is open for changing to its own members only: make everyone one, so the team decides. */
function hubMembers() { for (const id of EVERY) if (id !== 'viewer') db('projectMember').push({ id: `h-${id}`, projectId: 'hub', userId: id, role: 'EDITOR' }); }

test('a flow is not published by writing its state', async () => {
  await refused(flows.updateFlow('call', { status: 'published' }, P.arch), /Publish the flow/, 400);
  assert.equal(get('flow', 'call').status, 'DRAFT');
});
test('an approved flow goes live for the person who submitted it, although the approver may not edit it', async () => {
  get('flow', 'call').graph = { nodes: [{ id: 'in', type: 'input', data: {} }, { id: 's', type: 'stop', data: { body: { ok: 1 } } }], edges: [{ id: 'e', source: 'in', target: 's' }] };
  const r = await gov.submit({ projectId: 'p1', targetType: 'decision_flow', targetId: 'call' } as any, P.arch);
  db('testCase').push({ id: 'tc', projectId: 'p1', name: 'a', targetType: 'decision_flow', targetId: 'call', input: {}, expectations: [], lastStatus: 'PASS', deletedAt: null }); await (await import('../platform/testing.js')).runForTarget('decision_flow', 'call');
  setTeams([{ name: 'Integration approver', members: ['appr'], rights: { integration: ['view', 'approve'] } }, { name: 'Credit Policy', members: ['arch', 'risk'] }]);   // the submitter changed teams while it waited
  const out: any = await gov.decide(r.id, 'APPROVED', undefined, P.appr);
  assert.equal(out.publishError, undefined); assert.equal(get('flow', 'call').status, 'PUBLISHED');
  await refused(flows.publishFlow('call', undefined, P.risk), /Credit Policy cannot edit in integration/);   // for nobody else
});

change('connection: create', ['arch'], u => conns.create({ projectId: 'p1', name: 'N', type: 'HTTP', config: { host: 'h', password: 'S3cret-9' } }, u), { alone: 'admin', audit: 'connection.create' });
change('connection: change', ['arch'], u => conns.update('c1', { name: 'Core 2' }, u), { alone: 'admin', audit: 'connection.update' });
change('connection: test it', ['arch'], u => conns.testConnection('c1', u), { alone: 'admin', before: () => { get('connection', 'c1').configEnc = conns.encrypt('{}'); } });
change('connection: remove', ['arch'], u => conns.remove('c1', u), { alone: 'admin', audit: 'connection.delete' });
test('connection: a blank, masked or missing password keeps the stored one while the address stays; the answer says which are set, never what they are', async () => {
  for (const password of ['', '   ', conns.MASK, undefined]) {
    world();
    const out: any = await conns.update('c1', { config: { host: 'db.local', user: 'app2', password, envs: { UAT: { host: 'uat.local' } } } }, P.arch);
    assert.equal(secret().user, 'app2'); assert.equal(secret().password, 'S3cret-1'); assert.equal(secret().envs.UAT.password, 'S3cret-2');
    assert.deepEqual(out.secretsSet.sort(), ['UAT.password', 'password']);
    assert.ok(!JSON.stringify(out).includes('S3cret')); assert.ok(!JSON.stringify(db('auditLog')).includes('S3cret'));
    assert.deepEqual(db('auditLog').at(-1).details?.changed ?? db('auditLog').at(-1).meta?.changed, ['user']);
  }
  const out: any = await conns.update('c1', { config: { host: 'new.local', password: 'S3cret-3', envs: { UAT: { password: null } } } }, P.arch);
  assert.equal(secret().password, 'S3cret-3'); assert.equal(secret().envs.UAT.password, undefined); assert.deepEqual(out.secretsSet, ['password']);
});
test('connection: settings are shown to those who may change them, secrets to nobody on that page', async () => {
  const a: any = await conns.get('c1', P.arch), b: any = await conns.get('c1', P.cp);
  assert.equal(a.settings.host, 'db.local'); assert.equal(a.settings.password, conns.MASK); assert.equal(b.settings, undefined);
  assert.deepEqual(b.secretsSet.sort(), ['UAT.password', 'password']); assert.ok(!JSON.stringify([a, b]).includes('S3cret'));
  await refused(conns.get('c1', P.arch, true), /./);                       // the passwords themselves: an administrator, and it is on the record
  assert.equal(((await conns.get('c1', P.admin, true)) as any).config.password, 'S3cret-1'); assert.equal(db('auditLog').at(-1).action, 'connection.reveal');
});

// ---------------------------------------------------------------- 2. models
change('model: create', ['risk'], u => models.createModel({ projectId: 'p1', name: 'N', type: 'ML' } as any, u), { audit: 'model.create' });
change('model: change', ['risk'], u => models.updateModel('m1', { name: 'Score 2' } as any, u), { audit: 'model.update' });
change('model: pass mark', ['risk'], u => ml.setGate('m1', { metric: 'auc', min: 0.7 }, u), { audit: 'model.gate' });
change('model: input names', ['risk'], u => ml.setInputMap('m1', { a: 'b' }, u), { audit: 'model.input_map' });
change('model: train', ['risk'], u => ml.train('m1', { datasetId: 'd1', target: 'y', algorithm: 'logistic', features: ['a'] }, u), { past: /no active snapshot yet/ });
change('model: remove', ['risk'], u => models.deleteModel('m1', u), { audit: 'model.delete' });
change('training data: prepare', ['risk', 'cp', 'arch'], u => ml.prepareDataset('d1', { steps: [{ kind: 'drop', column: 'a' }] }, u), { past: /no active snapshot yet/ });
change('adaptive model: create', ['risk'], u => adaptive.create({ projectId: 'p1', name: 'A', predictors: [{ key: 'age', type: 'number' }] as any }, u));
change('offer set: create', ['risk'], u => adaptive.createSet({ projectId: 'p1', name: 'A', offers: [] } as any, u), { past: /at least one offer/ });
const ADAPTIVE = () => { const at = { createdAt: new Date(), updatedAt: new Date() }; const state = { pos: 1, neg: 3, preds: {} };
  db('model').push({ id: 'ad', projectId: 'p1', slug: 'ad', name: 'Offers', type: 'ADAPTIVE', status: 'ACTIVE', version: '1', config: { kind: 'adaptive', predictors: [] }, metadata: { state }, createdById: 'risk', ...at }, { id: 'nb', projectId: 'p1', slug: 'nb', name: 'Set', type: 'NBO', status: 'ACTIVE', version: '1', config: { kind: 'nbo', offers: [] }, createdById: 'risk', ...at });
  db('modelVersion').push({ id: 'sn', modelId: 'ad', version: 1, status: 'READY', config: { kind: 'adaptive-snapshot', predictors: [] }, report: {}, createdById: 'risk', artifact: Buffer.from(JSON.stringify(state)), ...at }); };
const past = { before: ADAPTIVE };
change('adaptive model: learn from rows', ['risk'], u => adaptive.learnFromApi('ad', [], u), { ...past, past: /rows: / });
change('adaptive model: take a snapshot', ['risk'], u => adaptive.snapshot('ad', {}, u), past);
change('offer set: change', ['risk'], u => adaptive.updateSet('nb', { name: 'Set 2' }, u), { ...past, past: /at least one offer/ });
test('adaptive model: a snapshot is decided by who may sign off or approve, never by who took it, and not on the versions page', async () => {
  ADAPTIVE(); for (const u of [P.risk, P.cp, P.none, P.viewer]) await refused(adaptive.decideSnapshot('ad', 1, { decision: 'reject' }, u), /may sign off models/);
  get('modelVersion', 'sn').createdById = 'mv'; await refused(adaptive.decideSnapshot('ad', 1, { decision: 'reject' }, P.mv), /your own submission/); db('reviewRequest').length = 0;
  await refused(ml.publish('sn', P.appr), /Adaptive models/, 400);
  get('modelVersion', 'sn').createdById = 'risk'; await adaptive.decideSnapshot('ad', 1, { decision: 'reject' }, P.mv).catch(e => { if (status(e)) throw e; }); assert.equal(get('modelVersion', 'sn').status, 'FAILED');
});
change('training data: from a file', ['risk', 'cp', 'arch'], u => ml.uploadDataset({ projectId: 'p1', name: 'N', fileName: 'a.csv', contentBase64: 'YQ==' }, u), { past: /no data rows/ });
change('training data: from SQL', ['risk', 'cp', 'arch'], u => ml.queryDataset({ projectId: 'p1', name: 'N', connectionId: 'c1', sql: 'select 1' }, u), { past: /SQL is not supported for http/ });
change('training data: a look at a query, also when no project is named', ['risk', 'cp', 'arch'], u => ml.queryDataset({ connectionId: 'c1', sql: 'select 1', preview: true } as any, u), { past: /SQL is not supported for http/ });
test('a trained model is not put live by writing its state', async () => {
  await refused(models.updateModel('m1', { status: 'active' } as any, P.risk), /Publish a version/, 400);
  assert.equal(get('model', 'm1').status, 'DRAFT');
});
test('model version: an approver publishes it, after the sign-off of Validation, never its maker', async () => {
  await refused(ml.publish('v1', P.appr), /Validation has not signed off/);
  await refused(ml.signOffVersion('v1', undefined, P.risk), /Risk Modeling cannot validate in models/);
  await refused(ml.publish('v1', P.mv), /not an approver of models/);
  await route(platformRoutes, 'post', '/models/versions/:vid/signoff', { params: { vid: 'v1' }, body: { note: 'checked' }, user: P.mv });
  assert.deepEqual([get('modelVersion', 'v1').report.signOff.by, get('modelVersion', 'v1').report.signOff.note, get('modelVersion', 'v1').report.metrics.auc], ['mv@x', 'checked', 0.8]);
  await refused(ml.signOffVersion('v1', undefined, P.mv), /already signed off by mv@x/, 400);
  await refused(ml.publish('v1', P.risk), /not an approver of models here; you made this version/);
  await ml.publish('v1', P.appr);
  assert.equal(get('modelVersion', 'v1').status, 'PUBLISHED'); assert.equal(get('model', 'm1').status, 'ACTIVE');
  assert.ok(['model.signoff', 'model.publish'].every(a => db('auditLog').some(x => x.action === a)));
});
test('model version: approver and maker in one person, and the validator who made it', async () => {
  get('modelVersion', 'v1').report.signOff = { by: 'mv@x' }; get('modelVersion', 'v1').createdById = 'appr';
  await refused(ml.publish('v1', P.appr), /you made this version, so someone else publishes it/);
  world(); get('modelVersion', 'v1').createdById = 'mv'; await refused(ml.signOffVersion('v1', undefined, P.mv), /You made this version/);
  // testing mode outside PROD: an administrator may, and it is noted
  world(); settings({ testingMode: true }); get('modelVersion', 'v1').createdById = 'admin'; get('modelVersion', 'v1').report.signOff = { by: 'mv@x' };
  await ml.publish('v1', P.admin);
});
test('model version: nobody signs off here, and people in no team', async () => {
  setTeams([{ name: 'Risk Modeling', members: ['risk'] }, { name: 'Policy Approver', members: ['appr'] }]);
  await refused(ml.publish('v1', P.risk), /not an approver/); await ml.publish('v1', P.appr); assert.equal(get('model', 'm1').status, 'ACTIVE');
  world(); setTeams([{ name: 'Risk Modeling', members: ['risk'] }]); await refused(ml.publish('v1', P.none), /not an approver/); P.lead = person('lead', 'MEMBER', { canApprove: true }); await ml.publish('v1', P.lead); assert.equal(get('model', 'm1').status, 'ACTIVE');
  world(); setTeams([{ name: 'Risk Modeling', members: ['risk'] }]); await refused(ml.publish('v1', P.viewer), /./);
});
test('model version: an organization without approval works as before', async () => {
  settings({ requireApproval: false }); await refused(ml.publish('v1', P.cp), /not an approver/); await ml.publish('v1', P.risk);
  assert.equal(get('model', 'm1').status, 'ACTIVE');
});
test('model version: the page shows the same reasons the server refuses for', async () => {
  assert.deepEqual((await ml.getVersion('v1', P.appr) as any).publishBlocks, ['Validation has not signed off']);
  assert.equal((await ml.listVersions('m1', P.risk) as any)[0].publishBlocks.length, 3);
});

// ---------------------------------------------------------------- 3. release units
const env = (id: string, name: string, unitsHere: any = {}, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: { units: unitsHere }, createdAt: new Date(), updatedAt: new Date(), ...o });
const unitRelease = (id: string, unit = 'product:Gold Card', o: any = {}) => { const [kind, key] = unit.split(':'); db('release').push({ id, projectId: 'p1', name: id, status: 'PUBLISHED', createdById: 'ops', createdAt: new Date(), updatedAt: new Date(),
  manifest: { format: 'xrules-unit-release', unit, kind, key, unitVersion: 1, content: { kind, key, topics: [], rules: [], flows: [], contract: { inputs: [], outputs: [] } }, pins: [], requiredEnv: [], overridable: [], checksum: 'x' }, ...o }); };
const UNITS = () => { env('eu', 'UAT', { 'product:Gold Card': { releaseId: 'r1', history: [{ releaseId: 'r0' }, { releaseId: 'r1' }] } }); env('ep', 'PROD'); unitRelease('r0'); unitRelease('r1'); unitRelease('r2'); };
const path = (o: any = {}, uat: any = {}) => settings({ promotionPath: [{ name: 'UAT', ...uat }, { name: 'PROD', ...o }] });

/** The release and the request for its approval are there: the change was made, not stopped on the way. */
const asked = (type: string) => (out: any, who: string) => { const q = db('reviewRequest').find(x => x.id === out.review); assert.deepEqual([q?.targetType, q?.status, q?.submittedBy], [type, 'PENDING', `${who}@x`]); assert.ok(get('release', q.targetId)); };
/** A release file as another installation with the same signing key writes it. */
const file = (o: any = {}, unit = 'product:Gold Card') => { const [kind, key] = unit.split(':'); const body = { format: 'xrules-unit-release', unit, kind, key, unitVersion: 7, content: { kind, key, name: key, topics: [], rules: [], flows: [], contract: { inputs: [], outputs: [] } }, pins: [], requiredEnv: [], overridable: [] };
  const sign = (t: string) => crypto.createHmac('sha256', process.env.XRULES_SIGNING_KEY!).update(t).digest('hex'); const checksum = units.checksumOf(body);
  return { format: 'xrules-release-bundle', release: { name: 'Gold Card r7', approved: true, createdBy: 'them@x' }, body, checksum, signature: sign(checksum), approval: sign(`${checksum}|approved`), ...o }; };
change('unit: make a release', ['ops'], u => units.createRelease({ projectId: 'p1', unit: 'product:Gold Card' }, u), { alone: 'admin', before: UNITS, audit: 'unit.release.create', made: asked('unit_release') });
change('unit: import a release file', ['ops'], u => units.importRelease({ projectId: 'p1', env: 'UAT', file: file(), apply: true }, u), { alone: 'admin', before: UNITS, audit: 'unit.import.apply', made: asked('unit_activate') });
change('unit: send a shared rule to every product', ['ops'], u => units.sendToAll('sh', u), { alone: 'admin', audit: 'unit.shared.send-to-all', made: (o, who) => { assert.deepEqual(o.products.map((x: any) => [x.product, x.error]), [['Gold Card', undefined]]); asked('unit_release')(o.products[0], who); },
  before: () => { UNITS(); unitRelease('sh', 'shared_rule:free'); get('release', 'sh').manifest.content = { key: 'free', rules: [{ key: 'free', definition: calc(600) }] }; get('rule', 'free').library = true; get('rule', 'calc').libraryRef = { itemId: 'free', mode: 'same', pin: 'latest' }; } });
change('unit: ask to put a release live', ['ops'], u => units.requestActivate({ releaseId: 'r2', env: 'UAT' }, u), { alone: 'admin', before: UNITS });
change('unit: ask to roll back', ['ops'], u => units.requestRollback({ projectId: 'p1', env: 'UAT', unit: 'product:Gold Card' }, u), { alone: 'admin', before: UNITS });
change('unit: take back a planned go-live', ['ops'], u => units.cancelPlan({ projectId: 'p1', env: 'UAT', unit: 'product:Gold Card' }, u), { alone: 'admin', audit: 'unit.activate.cancelled', before: () => { UNITS(); get('environment', 'eu').overrides.units['product:Gold Card'].scheduled = { releaseId: 'r2', at: new Date(Date.now() + 3_600_000).toISOString() }; } });
change('unit: finish a canary', ['ops'], u => units.completeCanary({ projectId: 'p1', env: 'UAT', unit: 'product:Gold Card' }, u), { alone: 'admin', before: () => { UNITS(); get('environment', 'eu').overrides.units['product:Gold Card'].canary = { releaseId: 'r2', percent: 10 }; } });
change('unit: values of an environment', ['ops'], u => units.setEnvValues({ projectId: 'p1', env: 'UAT', values: [{ key: 'url', value: 'x' }] }, u), { alone: 'admin', before: UNITS });
change('unit: mark a rule as an API rule', ['cp'], u => units.classify({ ruleId: 'free', unit: 'api' }, u));

test('unit: a team of one product releases that product only', async () => {
  UNITS(); unitRelease('s1', 'product:Silver Card'); setTeams([{ name: 'Gold release', members: ['ops'], products: ['Gold Card'], rights: { release: ['view', 'release'] } }]);
  await units.requestActivate({ releaseId: 'r2', env: 'UAT' }, P.ops);
  await refused(units.requestActivate({ releaseId: 's1', env: 'UAT' }, P.ops), /Gold release cannot release Silver Card/);
});
test('unit: the order of the path, freeze days and promoters', async () => {
  const ask = (u = P.ops, o: any = {}) => units.requestActivate({ releaseId: 'r2', env: 'PROD', ...o }, u);
  UNITS(); path(); await refused(ask(), /r2 is not live in UAT yet/, 400);
  const inUat = () => { get('environment', 'eu').overrides.units['product:Gold Card'].releaseId = 'r2'; };
  inUat(); await ask();
  const today = localStamp().slice(0, 10), next = new Date(Date.now() + 5 * 86_400_000), later = localStamp(next).slice(0, 10);
  path({ freeze: `${today}, year end` }); await refused(ask(), /PROD is frozen today/, 400);
  path({ freeze: later }); await ask(); await refused(ask(P.ops, { at: next.toISOString() }), new RegExp(`PROD is frozen on ${later}`), 400);   // the day it goes live counts
  path({ promoters: 'Head of Release, boss@x' }); await refused(ask(), /Only Head of Release, boss@x may promote to PROD/);
  path({ promoters: 'ops / release' }); await ask(); path({ promoters: 'OPS@X' }); await ask();
  await refused(ask(P.admin), /Only OPS@X may promote to PROD/); path({ promoters: '' }); await ask(P.admin);
  path({}, { promoters: 'boss@x' }); await refused(units.requestRollback({ projectId: 'p1', env: 'UAT', unit: 'product:Gold Card' }, P.ops), /Only boss@x may promote to UAT/);
});
test('unit: back only to a release of the same unit that ran there', async () => {
  UNITS(); unitRelease('s1', 'product:Silver Card'); const back = (toReleaseId: string) => units.requestRollback({ projectId: 'p1', env: 'UAT', unit: 'product:Gold Card', toReleaseId }, P.ops);
  await refused(back('r2'), /never ran in UAT/, 400); await assert.rejects(back('s1'), /not found/i); await back('r0');
});
test('unit: who approves is asked by the same rule as every request, before anything goes live', async () => {
  UNITS(); path(); const { review } = await units.requestActivate({ releaseId: 'r2', env: 'UAT' }, P.ops) as any; const r = () => get('reviewRequest', review);
  await refused(units.assertDecidable(r(), P.ops), /cannot approve in products/); await units.assertDecidable(r(), P.appr);
  await refused(units.onDecision(r(), true, P.cp), /cannot approve in products/); assert.equal(get('environment', 'eu').overrides.units['product:Gold Card'].releaseId, 'r1');
  setTeams([{ name: 'Silver approver', members: ['appr'], products: ['Silver Card'], rights: { products: ['view', 'approve'] } }]);
  await refused(units.assertDecidable(r(), P.appr), /for Gold Card/);
  world(); UNITS(); path(); const q = await units.requestActivate({ releaseId: 'r2', env: 'UAT' }, P.ops) as any;
  path({}, { freeze: localStamp().slice(0, 10) }); await refused(units.assertDecidable(get('reviewRequest', q.review), P.appr), /frozen today/, 400);
  path({}, { promoters: 'ops@x' }); await units.assertDecidable(get('reviewRequest', q.review), P.appr);   // the approver need not be a promoter
  const out: any = await gov.decide(q.review, 'APPROVED', undefined, P.appr); assert.equal(out.publishError, undefined, out.publishError);
  assert.equal(get('environment', 'eu').overrides.units['product:Gold Card'].releaseId, 'r2');
});

// ---------------------------------------------------------------- 4 and 5. environments and releases
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', createdAt: new Date(), updatedAt: new Date(), manifest: { rules: [], flows: [], models: [] }, ...o });
const PINS = () => { release('R1'); env('eu', 'UAT'); env('ep', 'PROD'); };
change('environment: create', ['ops'], u => envs.create({ projectId: 'p1', name: 'QA' }, u), { alone: 'admin', audit: 'environment.create' });
change('environment: remove', ['ops'], u => envs.remove('eu', u), { alone: 'admin', audit: 'environment.remove', before: PINS });
change('environment: change its release', ['ops'], u => envs.pinRelease('eu', 'R1', u), { alone: 'admin', audit: 'environment.pin', before: PINS });
change('release: promote', ['ops'], u => ops.promote({ releaseId: 'R1', to: 'uat' }, u), { alone: 'admin', audit: 'release.promote', before: () => { PINS(); path(); } });
change('release: create', ['ops'], u => releases.create({ projectId: 'p1', name: 'R2' }, u), { alone: 'admin', audit: 'release.create' });
change('release: revoke', ['ops'], u => releases.revoke('R1', u), { alone: 'admin', audit: 'release.revoke', before: PINS });
change('release: undo a revoke', ['ops'], u => releases.restore('R1', u), { alone: 'admin', audit: 'release.restore', before: () => { PINS(); get('release', 'R1').status = 'REVOKED'; } });
change('release: ask to roll back', ['ops'], u => ops.requestRollback('R1', undefined, u), { alone: 'admin', audit: 'rollback.request', before: () => { PINS(); get('release', 'R1').manifest.bundle = { parts: {} }; } });
for (const [how, go] of [['change the release', (u: any, to: string) => envs.pinRelease(to === 'PROD' ? 'ep' : 'eu', 'R1', u)], ['promote', (u: any, to: string) => ops.promote({ releaseId: 'R1', to }, u)]] as [string, (u: any, to: string) => Promise<any>][])
  test(`environment on the promotion path: ${how} follows it`, async () => {
    PINS(); path(); await refused(go(P.ops, 'PROD'), /R1 is not live in UAT yet: promote it there first/, 400); assert.equal(get('environment', 'ep').releaseId, null);
    await go(P.ops, 'UAT'); await go(P.ops, 'PROD'); assert.equal(get('environment', 'ep').releaseId, 'R1');
    path({ freeze: localStamp().slice(0, 10) }); await refused(go(P.ops, 'PROD'), /PROD is frozen today/, 400);
    path({ promoters: 'Policy Approver; lead@x' }); await refused(go(P.ops, 'PROD'), /Only Policy Approver, lead@x may promote to PROD/); await refused(go(P.admin, 'PROD'), /may promote to PROD/);
    path({ promoters: 'lead@x, OPS / release' }); await go(P.ops, 'PROD');
    path({ gate: 'all' }); db('auditLog').length = 0; await refused(go(P.ops, 'PROD'), /PROD needs (Gold|Silver) Card to pass Ready to go live/, 400);   // as if it never ran there
    path(); get('release', 'R1').status = 'REVOKED'; await refused(go(P.ops, 'UAT'), /is revoked/, 400);
  });
test('environment outside the path has no order; a release of one unit is not pinned as a whole', async () => {
  PINS(); path(); env('ex', 'Demo'); await envs.pinRelease('ex', 'R1', P.ops); assert.equal(get('environment', 'ex').releaseId, 'R1');
  unitRelease('u1'); await refused(envs.pinRelease('ex', 'u1', P.ops), /release of one unit/, 400);
});
test('release: one that an environment runs is not revoked; the one of a unit never approved does not come back', async () => {
  PINS(); get('environment', 'eu').releaseId = 'R1'; await refused(releases.revoke('R1', P.ops), /R1 is live in UAT/, 400);
  unitRelease('u1', undefined, { status: 'REVOKED' }); await refused(releases.restore('u1', P.ops), /never approved/, 400);
  db('reviewRequest').push({ id: 'q', targetType: 'unit_release', targetId: 'u1', status: 'APPROVED' }); await releases.restore('u1', P.ops); assert.equal(get('release', 'u1').status, 'PUBLISHED');
});

// ---------------------------------------------------------------- 6. import and export
const bundle = (parts: any, o: any = {}): any => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date(Date.now() + 60_000).toISOString(), source: { projectId: 'elsewhere', project: 'X', environment: 'UAT', product: null }, parts, ...o });
const aRule = (key: string, o: any = {}) => ({ key, name: key, type: 'FORMULA', tags: [], definition: calc(700), topic: null, ...o });
const aWord = { key: 'income', term: 'income', path: 'income', type: 'number' };
change('import: rules of a shared kind', ['cp', 'ops'], u => ops.applyBundle('p1', bundle({ rules: [aRule('free')] }), u));
change('import: a scorecard', ['risk', 'ops'], u => ops.applyBundle('p1', bundle({ rules: [aRule('card', { type: 'SCORECARD', definition: { attributes: [{ name: 'a' }] } })] }), u));
change('import: a flow', ['arch', 'ops'], u => ops.applyBundle('p1', bundle({ flows: [{ key: 'call', name: 'Call 2', kind: 'DECISION', graph: { nodes: [{ id: 'n' }], edges: [] }, tags: [] }] }), u));
change('import: words', ['cp', 'arch', 'ops'], u => ops.applyBundle('p1', bundle({ words: [aWord] }), u));
change('import: values of a product', ['cp', 'ops'], u => ops.applyBundle('p1', bundle({ productSettings: [{ key: 'max DSR', values: { 'Gold Card': 0.5 } }] }), u));
test('import: refused as a whole, naming the kinds, and the preview says so first', async () => {
  const b = bundle({ words: [aWord], rules: [aRule('free'), aRule('new')] }); const was = written();
  const p: any = await ops.previewImport('p1', b, P.arch); assert.deepEqual(p.notAllowed.map((x: any) => [x.kind, x.keys]), [['rules', ['free', 'new']]]);
  await refused(ops.applyBundle('p1', b, P.arch), /Nothing was imported\. You may not change: rules \(2\): Architecture cannot edit in shared rules/); assert.equal(written(), was);
  await ops.applyBundle('p1', b, P.arch, { skip: ['rules:free', 'rules:new'] }); assert.equal(db('vocabularyTerm').length, 1);
  assert.deepEqual(((await ops.previewImport('p1', b, P.ops)) as any).notAllowed, []);
});
test('import: a rule waiting for approval stays as it was submitted', async () => {
  get('rule', 'free').reviewState = 'PENDING'; const b = bundle({ rules: [aRule('free')] });
  const p: any = await ops.previewImport('p1', b, P.ops); assert.equal(p.rows.find((r: any) => r.key === 'free').waiting, true);
  const out: any = await ops.applyBundle('p1', b, P.ops); assert.deepEqual(out.waiting, ['rules:free']); assert.deepEqual(get('rule', 'free').definition, calc(650));
});
test('an approved rollback is written without the rights of the person it is done for', async () => {
  const b = bundle({ rules: [aRule('free')] });
  await refused(ops.applyBundle('p1', b, P.arch), /Nothing was imported/); await ops.applyBundle('p1', b, P.arch, { approved: true }); assert.deepEqual(get('rule', 'free').definition, calc(700));
});
test('export: the capability is asked in the service, for a release and for a unit too', async () => {
  release('R1', { manifest: { bundle: { parts: {} } } }); unitRelease('u1');
  setTeams([{ name: 'Exporters', members: ['ops'], rights: { products: ['view', 'take_out'] as any, release: ['view'], shared_rules: ['view'], integration: ['view'], models: ['view'] } }, { name: 'Credit Policy', members: ['cp'] }], { actions: [{ key: 'take_out', label: 'Take out', capabilities: ['export_data'] }] });
  for (const go of [(u: any) => ops.exportBundle({ releaseId: 'R1' }, u), (u: any) => ops.exportBundle({ projectId: 'p1' }, u), (u: any) => units.exportRelease('u1', u)]) { await refused(go(P.cp), /You need Take out/); await go(P.ops); await go(P.none); }
});

// ---------------------------------------------------------------- 7. approved live values stay
const LIVE = (o: any = {}) => {
  db('productSetting').push({ id: 'ps', projectId: 'p1', name: 'max DSR', values: { 'Gold Card': 0.6, 'Silver Card': 0.4 }, tunable: true, position: 0, deletedAt: null, createdAt: new Date(), updatedAt: new Date() });
  db('reviewRequest').push({ id: 'pc', projectId: 'p1', targetType: 'param_change', targetId: 'p1', status: 'APPROVED', submittedBy: 'cp@x', decidedAt: new Date(), snapshot: { applied: true, appliedAt: new Date().toISOString(), changes: [{ settingId: 'ps', name: 'max DSR', product: 'Gold Card', from: 0.5, to: 0.6 }] }, ...o });
};
const old = () => bundle({ productSettings: [{ key: 'max DSR', values: { 'Gold Card': 0.5, 'Silver Card': 0.3 }, tunable: false }] }, { exportedAt: new Date(Date.now() - 86_400_000).toISOString(), source: { projectId: 'p1', project: 'Cards', environment: 'UAT', product: null } });
const KEPT = [{ name: 'max DSR', product: 'Gold Card', value: 0.6, inRelease: 0.5 }];
const noApproval = () => settings({ requireApproval: false });
test('import: a value approved through Live settings is not put back by an older release, also where nothing needs approval', async () => {
  LIVE(); noApproval(); const p: any = await ops.previewImport('p1', old(), P.ops); assert.deepEqual(p.keptLive, KEPT);
  const out: any = await ops.applyBundle('p1', old(), P.ops); assert.deepEqual(out.keptLive, KEPT);
  assert.deepEqual(get('productSetting', 'ps').values, { 'Gold Card': 0.6, 'Silver Card': 0.3 }); assert.equal(get('productSetting', 'ps').tunable, true);
});
test('import where nothing needs approval: a value nobody approved, or a release made after the approval, is written', async () => {
  LIVE({ status: 'PENDING' }); noApproval(); assert.deepEqual(((await ops.applyBundle('p1', old(), P.ops)) as any).keptLive, []); assert.equal(get('productSetting', 'ps').values['Gold Card'], 0.5);
  world(); LIVE(); noApproval(); const b = { ...old(), exportedAt: new Date(Date.now() + 60_000).toISOString() }; await ops.applyBundle('p1', b, P.ops); assert.equal(get('productSetting', 'ps').values['Gold Card'], 0.5);
});
test('rollback: the approver sees the live values that stay, and they stay', async () => {
  LIVE(); env('eu', 'UAT'); release('R1', { manifest: { rules: [], flows: [], models: [], bundle: old() } });
  const r: any = await ops.requestRollback('R1', undefined, P.ops); assert.deepEqual(r.snapshot.keptLive, KEPT);
  const out: any = await gov.decide(r.id, 'APPROVED', undefined, P.appr); assert.equal(out.publishError, undefined, out.publishError);
  assert.deepEqual(out.rollback.keptLive, KEPT); assert.deepEqual(get('productSetting', 'ps').values, { 'Gold Card': 0.6, 'Silver Card': 0.3 });
  assert.ok(db('auditLog').some(a => a.action === 'environment.pin'));
});

const DMN = `<?xml version="1.0"?><definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="d" name="Loan" namespace="x"><inputData id="i2" name="Income"><variable name="Income" typeRef="number"/></inputData>
  <decision id="limit" name="Limit"><variable name="Limit" typeRef="number"/><informationRequirement id="r1"><requiredInput href="#i2"/></informationRequirement><literalExpression id="le"><text>min(Income * 5, 100000)</text></literalExpression></decision></definitions>`;
// ---------------------------------------------------------------- 9. jobs, bulk runs, writing to other systems
change('job: start a flow', ['arch'], u => jobs.start('call', undefined, {}, undefined, u), { past: /Only Integration Flows/ });
change('job: stop one', ['arch'], u => jobs.cancel('j1', u), { before: () => { db('job').push({ id: 'j1', projectId: 'p1', flowId: 'call', flowVersion: 1, state: 'RUNNING', input: {}, createdAt: new Date(), updatedAt: new Date() }); } });
change('job: stop every job of a flow', ['arch'], u => jobs.cancelAllForFlow('call', undefined, u));
change('job: stop every job of the project', ['arch'], u => jobs.cancelAllInSpace('p1', u), { alone: 'admin' });
change('decide and write the result into another system', ['arch'], u => integration.decide('t1', { input: {}, writeBack: { connection: 'core', table: 't', columns: { a: 'b' } } as any }, u), { past: /read-only: add the table/ });
change('publish a bundle into a table of the core system', ['ops'], u => integration.publishToDb({ projectId: 'p1', connection: 'core', table: 't' }, u), { alone: 'admin', past: /read-only: add the table/ });
change('bulk run: results written into another system', ['arch'], u => bulk.createBulkRun({ projectId: 'p1', targetType: 'decision_flow', target: 'call', source: { kind: 'inline', rows: [] }, writeBack: { connection: 'core', table: 't', columns: { a: 'b' } } } as any, u), { past: /read-only: add the table/ });
change('bulk run: any team that works in the project', Object.keys(TEAM), u => bulk.createBulkRun({ projectId: 'p1', targetType: 'decision_flow', target: 'call', source: { kind: 'inline', rows: [{ a: 1 }] } } as any, u), { past: /no published version/ });
change('migration: a file of another system', ['cp'], u => migrate.importFile({ projectId: 'p1', text: DMN, name: 'Loan' } as any, u, { id: 'ws1', role: 'MEMBER' } as any), { audit: 'project.import' });
change('migration: run the old cases and keep them', ['cp'], u => migrate.compare('t1', { cases: [] }, u), { past: /No cases/ });
change('test suite: create', ['risk', 'cp', 'arch'], u => route(platformRoutes, 'post', '/suites', { body: { projectId: 'p1', name: 'S' }, user: u }));
test('tests run for people who can open the project, not for another organization', async () => {
  db('testCase').push({ id: 'tc', projectId: 'x1', name: 'a', targetType: 'rule', targetId: 'zz', input: {}, expectations: [], deletedAt: null });
  await assert.rejects(route(platformRoutes, 'post', '/tests/:id/run', { params: { id: 'tc' }, user: P.admin }), (e: any) => [403, 404].includes(status(e)));
});
