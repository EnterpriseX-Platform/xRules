// npx tsx --test src/__tests__/governance-safety.test.ts
// An approval says no before anything changes, or it is carried out completely: never "approved" with nothing live. Whoever wrote
// a change does not approve it. Counts, home and the journey ask a fixed number of questions, and their links lead where the action is.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { areaOf, can } from '../services/access.service.js';
import { assertEdit } from '../services/_access.js';
import * as gov from '../services/governance.service.js';
import * as rules from '../services/rules.service.js';
import * as flows from '../services/flows.service.js';
import * as experiments from '../platform/experiments.js';
import * as units from '../platform/units.js';
import * as live from '../platform/product-live.js';
import { assertReleaser } from '../platform/promotion.js';
import { rightsFor } from '../platform/teams.js';
import { sweep } from '../services/breakglass.service.js';
import { journey } from '../platform/journey.js';
import { home } from '../platform/home.js';
import { runForTarget } from '../platform/testing.js';
import { localStamp } from '../utils/stamp.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const any: any = prisma;
{ const make = any.reviewRequest.create; Object.assign(any.reviewRequest, { create: (a: any) => make({ ...a, data: { status: 'PENDING', ...a.data } }) }); }   // the default of the schema
{ const make = any.auditLog.create; Object.assign(any.auditLog, { create: (a: any) => make({ ...a, data: { createdAt: new Date(), ...a.data } }) }); }
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return Array.from(m, ([id, version]) => ({ [k]: id, _max: { version } })); } });
/** Every question to the database, by table, while fn runs. */
async function asked(fn: () => Promise<any>): Promise<{ n: number; by: Record<string, any[]>; out: any }> {
  const by: Record<string, any[]> = {}; const undo: (() => void)[] = [];
  for (const name of Object.keys(any._runtimeDataModel.models)) { const t = any[name[0].toLowerCase() + name.slice(1)];
    for (const k of ['findMany', 'findFirst', 'findUnique', 'count', 'groupBy']) { const was = t[k]; t[k] = (a: any) => { (by[name] ||= []).push(a); return was(a); }; undo.push(() => { t[k] = was; }); } }
  // the clean-up of ended fix sessions asks one question every 5 seconds: not while counting
  await sweep('ws1'); for (const k of Object.keys(by)) delete by[k]; const clock = Date.now, t = clock(); Date.now = () => t; undo.push(() => { Date.now = clock; });
  try { const out = await fn(); return { n: Object.values(by).flat().length, by, out }; } finally { undo.forEach(f => f()); }
}
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const calc = (n: number) => ({ lines: [{ name: 'approved', expr: `score >= ${n}` }] });
const settings = (o: any) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, ...o }; };
const at = { createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) };
const rule = (id: string, o: any = {}) => { db('rule').push({ id, projectId: 'p1', slug: id, name: id, type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: calc(650), inputSchema: null, outputSchema: null, ruleVariables: null, engine: null, createdById: 'x', locked: false, library: false, topicId: null, libraryRef: null, reviewState: null, ...at, ...o });
  if (o.status !== 'DRAFT') db('ruleVersion').push({ id: `rv-${id}`, ruleId: id, version: 1, status: 'PUBLISHED', message: 'v1', definition: o.definition || calc(650), inputSchema: null, outputSchema: null, ruleVariables: null, engine: null, ...at }); };
const flow = (id: string, o: any = {}) => db('flow').push({ id, projectId: 'p1', slug: id, alias: id, name: id, kind: 'DECISION', status: 'DRAFT', topicId: null, version: 1, graph: { nodes: [{ id: 'in', type: 'input', data: {} }, { id: 'out', type: 'output', data: {} }], edges: [{ id: 'e', source: 'in', target: 'out' }] }, inputSchema: null, outputSchema: null, tags: [], locked: false, reviewState: null, createdById: 'x', ...at, ...o });
const env = (id: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name: id.toUpperCase(), slug: id, releaseId: null, overrides: null, ...at, ...o });
const ask = (targetType: string, targetId: string, snapshot: any = {}, o: any = {}) => { const r = { id: `q${db('reviewRequest').length + 1}`, projectId: 'p1', targetType, targetId, title: targetId, status: 'PENDING', submittedBy: 'cp@x', createdAt: new Date(), decidedAt: null, signedOffAt: null, snapshot, ...o }; db('reviewRequest').push(r); return r; };
const edited = (who: string, action: string, resourceId: string, details: any = {}, when = new Date(), resource = 'rule') => db('auditLog').push({ id: `a${db('auditLog').length}`, workspaceId: 'ws1', userId: who, action, resource, resourceId, details: { projectId: 'p1', ...details }, createdAt: when });
const green = (targetId: string, targetType = 'rule') => db('testCase').push({ id: `k-${targetId}`, projectId: 'p1', targetType, targetId, ruleId: targetType === 'rule' ? targetId : null, name: 'ok', input: { score: 700 }, expectations: [{ kind: 'max_ms', value: 100000 }], lastStatus: 'PASS', deletedAt: null, ...at });
const unitRel = (id: string, o: any = {}, content: any = {}) => db('release').push({ id, projectId: 'p1', name: id, status: 'PUBLISHED', createdById: 'ops', ...at, manifest: { format: 'xrules-unit-release', unit: 'product:Gold Card', kind: 'product', key: 'Gold Card', unitVersion: 1, content: { kind: 'product', key: 'Gold Card', name: 'Gold Card', topics: [{ id: 't1' }], rules: [{ id: 'calc', key: 'calc', name: 'calc', definition: calc(650) }], flows: [], settings: [], contract: { inputs: [], outputs: [] }, ...content }, pins: [], requiredEnv: [], overridable: [], checksum: id, rules: [], flows: [], models: [] }, ...o });
const tables = ['rule', 'ruleVersion', 'flow', 'flowVersion', 'experiment', 'environment', 'release', 'topic', 'productSetting', 'apiSpec', 'apiOperation'];
const state = () => JSON.stringify(tables.map(t => db(t).map(({ updatedAt, ...r }) => r)));
const refused = async (p: Promise<any>, status: number, why: RegExp) => { const e: any = await p.then(() => assert.fail('it went through'), x => x); assert.match(e.message, why); assert.equal(e.statusCode, status, e.message); };

let P: Record<string, any>;
beforeEach(() => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV; settings({ requireApproval: true });
  P = Object.fromEntries(['cp', 'pa', 'ops', 'both'].map(k => [k, person(k)])); P.none = person('none'); P.admin = person('admin', 'ADMIN');
  setTeams([{ name: 'Credit Policy', members: ['cp', 'both'] }, { name: 'Policy Approver', members: ['pa', 'both'] }, { name: 'Ops / Release', members: ['ops'] }]);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 's1', name: 'Policy', items: ['calc'] }], settings: {}, deletedAt: null, ...at });
  rule('calc', { topicId: 't1' });
});

// ------------------------------------------------------------------------------------------------ no, or completely
test('a unit release asked for before a freeze day: the button says why, the decision is refused, the request still waits', async () => {
  settings({ promotionPath: [{ name: 'PROD' }] }); env('prod'); unitRel('u1');
  const q: any = await units.requestActivate({ releaseId: 'u1', env: 'PROD' }, P.ops);
  assert.deepEqual((await gov.gate(q.review, P.pa)).blocks, []);
  settings({ promotionPath: [{ name: 'PROD', freeze: localStamp().slice(0, 10) }] }); const was = state();
  assert.match((await gov.gate(q.review, P.pa)).blocks.join(), /froz|freeze/i);
  await refused(gov.decide(q.review, 'APPROVED', undefined, P.pa), 409, /Cannot approve.*(froz|freeze)/i);
  assert.equal(get('reviewRequest', q.review).status, 'PENDING'); assert.equal(state(), was);
  settings({ promotionPath: [{ name: 'PROD' }] });
  assert.ok((await gov.decide(q.review, 'APPROVED', undefined, P.pa) as any).unit.activated); assert.equal(get('environment', 'prod').overrides.units['product:Gold Card'].releaseId, 'u1');
});
test('a release that was withdrawn meanwhile is not approved', async () => {
  unitRel('u1', { status: 'REVOKED' }); const q = ask('unit_release', 'u1', { unit: 'product:Gold Card', area: 'products' }, { submittedBy: 'ops@x' });
  assert.ok((await gov.gate(q.id, P.pa)).blocks.includes('the release is revoked')); await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), 409, /revoked/); assert.equal(get('release', 'u1').status, 'REVOKED');
});
const challenger = (o: any = {}) => { const e = { id: 'e1', projectId: 'p1', topicId: 't1', name: 'Lower', status: 'DRAFT', percent: 0, changes: { calc: { champion: calc(650), challenger: calc(600) } }, before: null, deletedAt: null, ...at, ...o }; db('experiment').push(e); return e; };
test('a split whose challenger changed since it was asked for is refused before it counts as approved', async () => {
  const e = challenger(); const q = ask('experiment', 'e1', { action: 'split', percent: 10, changes: structuredClone(e.changes) });
  assert.deepEqual((await gov.gate(q.id, P.pa)).blocks, []);
  e.changes = { calc: { champion: calc(650), challenger: calc(1) } };
  assert.match((await gov.gate(q.id, P.pa)).blocks.join(), /challenger changed after the split was asked for/);
  await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), 409, /challenger changed/); assert.equal(q.status, 'PENDING'); assert.equal(get('experiment', 'e1').status, 'DRAFT');
  e.deletedAt = new Date() as any; assert.match((await gov.gate(q.id, P.pa)).blocks.join(), /removed/);
  await gov.decide(q.id, 'REJECTED', 'gone', P.pa); assert.equal(get('reviewRequest', q.id).status, 'REJECTED');                                  // what is gone can still be sent back
});
test('a promotion that stops half way leaves nothing behind: the first rule is back, the request waits, the reason is said', async () => {
  rule('limit', { topicId: 't1', definition: calc(10) }); const c = { calc: { champion: calc(650), challenger: calc(600) }, limit: { champion: calc(10), challenger: calc(5) } };
  challenger({ changes: c, status: 'PROMOTION_PENDING' }); const q = ask('experiment', 'e1', { action: 'promote', changes: c }); const was = state();
  const update = any.rule.update; any.rule.update = (a: any) => { if (a.where.id === 'limit') throw new Error('connect ECONNREFUSED 10.0.0.1'); return update(a); };
  try { await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), 409, /^It could not be carried out, so nothing changed and the request still waits/); } finally { any.rule.update = update; }
  assert.equal(state(), was); assert.deepEqual([q.status, q.decidedAt], ['PENDING', null]);
  assert.ok(db('auditLog').some(a => a.action === 'review.not_done')); assert.ok(!db('auditLog').some(a => a.action === 'review.approved'));
  await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.deepEqual(get('rule', 'limit').definition, calc(5)); assert.equal(get('experiment', 'e1').status, 'PROMOTED');
});
test('a rule that cannot be published keeps its request, its state and its versions; the reason is a sentence', async () => {
  rule('draft', { status: 'DRAFT', reviewState: 'PENDING', definition: calc(7) }); green('draft'); await runForTarget('rule', 'draft'); const { snapshot } = await gov.snapshotOf('rule', 'draft'); const q = ask('rule', 'draft', snapshot); const was = state();
  const make = any.ruleVersion.create, upsert = any.ruleVersion.upsert; const stop = () => { throw Object.assign(new Error('This rule is locked by ann'), { statusCode: 403, code: 'LOCKED' }); }; any.ruleVersion.create = stop; any.ruleVersion.upsert = stop;
  setTeams([{ name: 'Shared', id: 'sh', members: ['pa'], rights: { shared_rules: ['view', 'approve'] } } as any]);
  try { await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), 403, /^This rule is locked by ann\. The request still waits/); } finally { any.ruleVersion.create = make; any.ruleVersion.upsert = upsert; }
  assert.equal(state(), was); assert.equal(q.status, 'PENDING');
  await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.equal(get('rule', 'draft').status, 'PUBLISHED');
});
test('webhooks hear that a rule went live when its approval is complete, not when it failed half way or was sent back', async () => {
  const told = async () => { await new Promise(f => setTimeout(f, 60)); return db('webhookDelivery').map(d => d.event); }; const { warn } = console; console.warn = () => {};   // the address is refused, so nothing leaves the test
  await told();   // what the tests before this one still tell finds no webhook
  db('webhook').push({ id: 'w1', workspaceId: 'ws1', name: 'CRM', url: 'http://127.0.0.1:1/', events: ['rule.published'], ruleIds: ['draft'], active: true, secret: 's', ...at });
  rule('draft', { status: 'DRAFT', topicId: 't1', reviewState: 'PENDING' }); green('draft'); await runForTarget('rule', 'draft'); const snapshot = (await gov.snapshotOf('rule', 'draft')).snapshot;
  const make = any.ruleVersion.create, upsert = any.ruleVersion.upsert; const stop = () => { throw new Error('away'); }; any.ruleVersion.create = stop; any.ruleVersion.upsert = stop;
  try {
    try { await assert.rejects(gov.decide(ask('rule', 'draft', snapshot).id, 'APPROVED', undefined, P.pa)); } finally { any.ruleVersion.create = make; any.ruleVersion.upsert = upsert; }
    assert.deepEqual(await told(), []); await gov.decide(get('reviewRequest', 'q1').id, 'REJECTED', 'no', P.pa); assert.deepEqual(await told(), []);
    get('rule', 'draft').reviewState = 'PENDING'; await gov.decide(ask('rule', 'draft', snapshot).id, 'APPROVED', undefined, P.pa); assert.deepEqual(await told(), ['rule.published']);
  } finally { console.warn = warn; }
});
test('two approvers at once: one decides, the other is told', async () => {
  rule('draft', { status: 'DRAFT', topicId: 't1', reviewState: 'PENDING' }); green('draft'); await runForTarget('rule', 'draft'); const q = ask('rule', 'draft', (await gov.snapshotOf('rule', 'draft')).snapshot);
  const out = await Promise.allSettled([gov.decide(q.id, 'APPROVED', undefined, P.pa), gov.decide(q.id, 'APPROVED', undefined, P.both)]);
  assert.equal(out.filter(o => o.status === 'fulfilled').length, 1); assert.equal(db('ruleVersion').filter(v => v.ruleId === 'draft').length, 1); assert.equal(get('reviewRequest', q.id).status, 'APPROVED');
});

// ------------------------------------------------------------------------------------------------ who wrote it does not approve it
const OWN = /you changed this since it was last approved/;
test('whoever edited the content does not approve it, also when a colleague pressed Submit', async () => {
  green('calc'); await rules.updateRule('calc', { definition: calc(1) } as any, P.both);
  await runForTarget('rule', 'calc'); const r: any = await gov.submit({ targetType: 'rule', targetId: 'calc' }, P.cp);
  assert.match((await gov.gate(r.id, P.both)).blocks.join(), OWN); await refused(gov.decide(r.id, 'APPROVED', undefined, P.both), 409, OWN);
  assert.deepEqual((await gov.gate(r.id, P.pa)).blocks, []); await gov.decide(r.id, 'APPROVED', undefined, P.pa);
  // the next change is somebody else's: the old edit was approved
  await new Promise(f => setTimeout(f, 5)); await rules.updateRule('calc', { definition: calc(2) } as any, P.cp); await runForTarget('rule', 'calc'); const next = ask('rule', 'calc', (await gov.snapshotOf('rule', 'calc')).snapshot);
  assert.deepEqual((await gov.gate(next.id, P.both)).blocks, []);
});
test('an edit counts by what it changed, and since the last approval of the content', async () => {
  green('calc'); const q = ask('rule', 'calc', (await gov.snapshotOf('rule', 'calc')).snapshot); const blocked = async () => OWN.test((await gov.gate(q.id, P.both)).blocks.join());
  edited('both', 'rule.update', 'calc', { fields: ['name', 'tags'] }); assert.equal(await blocked(), false);
  edited('both', 'rule.update', 'calc', { fields: ['definition'] }, new Date(at.createdAt.getTime() - 1000)); assert.equal(await blocked(), false);       // before version 1
  edited('both', 'rule.update', 'calc', { fields: ['name', 'definition'] }, new Date(Date.now() - 60_000)); assert.equal(await blocked(), true);
  db('ruleVersion').push({ id: 'lib', ruleId: 'calc', version: 2, status: 'PUBLISHED', message: 'Library Rates 1.2', definition: calc(650), createdAt: new Date() }); assert.equal(await blocked(), true);     // approved nothing of the open draft
  edited('cp', 'rule.discard_draft', 'calc'); assert.equal(await blocked(), false);
  edited('both', 'bundle.import', 'p1', { items: ['rules:calc'] }, new Date(Date.now() + 5), 'project'); assert.equal(await blocked(), true);
});
test('the exception of an own submission holds for an own change: an administrator in Testing mode, never in PROD', async () => {
  green('calc'); await runForTarget('rule', 'calc'); for (const w of ['both', 'admin']) edited(w, 'rule.update', 'calc', { fields: ['definition'] }); const q = ask('rule', 'calc', (await gov.snapshotOf('rule', 'calc')).snapshot);
  assert.deepEqual((await gov.gate(q.id, P.admin)).blocks.filter(b => OWN.test(b)).length, 1);
  settings({ testingMode: true }); assert.deepEqual((await gov.gate(q.id, P.admin)).blocks, []); assert.match((await gov.gate(q.id, P.both)).blocks.join(), OWN);
  process.env.XRULES_ENV = 'PROD'; assert.match((await gov.gate(q.id, P.admin)).blocks.join(), OWN); delete process.env.XRULES_ENV;
});
test('decision flows, APIs and challengers follow the same rule', async () => {
  flow('f1', { topicId: 't1' }); green('f1', 'flow'); db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', slug: 'a1', name: 'API', basePath: 'loans', version: 1, status: 'DRAFT', tags: [], draft: null, ...at }); flow('call'); db('apiOperation').push({ id: 'o1', specId: 'a1', method: 'POST', path: '/x', flowId: 'call', ...at }); challenger();
  setTeams([{ name: 'All', id: 'all', members: ['both', 'pa'], rights: { products: ['view', 'approve'], integration: ['view', 'approve'] } } as any]);
  for (const [type, id, action, on, details] of [['decision_flow', 'f1', 'flow.update', 'f1', { changed: ['graph'] }], ['api_spec', 'a1', 'flow.update', 'call', { changed: ['graph'] }], ['api_spec', 'a1', 'bundle.import', 'p1', { items: ['apis:a1'] }], ['experiment', 'e1', 'experiment.change', 'e1', {}]] as const) {
    db('auditLog').length = 0; const q = ask(type, id, type === 'experiment' ? { action: 'pause' } : (await gov.snapshotOf(type, id)).snapshot);
    assert.doesNotMatch((await gov.gate(q.id, P.both)).blocks.join(), OWN, type); edited('both', action, on, details, new Date(), type);
    assert.match((await gov.gate(q.id, P.both)).blocks.join(), OWN, type); assert.doesNotMatch((await gov.gate(q.id, P.pa)).blocks.join(), OWN, type);
  }
});

// ------------------------------------------------------------------------------------------------ the product itself
const reason = (o: any = {}) => ({ id: 'rc1', projectId: 'p1', code: 'R1', text: 'Too low', outcome: 'Decline', result: null, priority: 100, deletedAt: null, ...at, ...o });
async function productChange() { db('reasonCode').push(reason()); await live.keepLive('p1', 't1'); assert.ok(live.keptOf(get('topic', 't1')), 'the product has an approved copy'); get('topic', 't1').settings = { outcomes: ['Approve', 'Refer', 'Decline'] }; get('topic', 't1').stages[0].name = 'Credit policy'; }
test('a change of the product itself is asked for with the submit right and goes live with its approval', async () => {
  await refused(gov.submit({ targetType: 'topic', targetId: 'missing' }, P.cp), 404, /not found/i);
  await productChange(); await refused(gov.submit({ targetType: 'topic', targetId: 't1' }, P.pa), 403, /./);
  const r: any = await gov.submit({ targetType: 'topic', targetId: 't1' }, P.cp); assert.ok(r.snapshot.changes.length); assert.equal(r.title, 'Gold');
  await refused(gov.decide(r.id, 'APPROVED', undefined, P.ops), 403, /not an approver/);
  assert.deepEqual(await gov.counts('p1', P.pa), { waiting: 1, forMe: 1, mine: 0 }); assert.deepEqual(await gov.counts('p1', P.ops), { waiting: 1, forMe: 0, mine: 0 });
  let j = await journey('t1', P.pa); assert.match(j.steps.approval.missing.join(), /The product itself waits for approval/); assert.equal(j.steps.approval.waitingOn, 'you'); assert.equal(j.state.key, 'review');
  await gov.decide(r.id, 'APPROVED', undefined, P.pa); assert.equal((await live.productChanged('t1')).changed, false); assert.equal(get('reviewRequest', r.id).status, 'APPROVED');
  j = await journey('t1', P.cp); assert.equal(j.steps.approval.done, true);
  await refused(gov.submit({ targetType: 'topic', targetId: 't1' }, P.cp), 400, /Nothing to approve/);
});
test('a product changed after it was submitted, or by the approver, is not approved', async () => {
  await productChange(); assert.match((await journey('t1', P.cp)).steps.approval.missing.join(), /The product itself .*not sent for approval/);
  const r: any = await gov.submit({ targetType: 'topic', targetId: 't1' }, P.cp);
  edited('both', 'reason.update', 'rc9', { name: 'R9' }, new Date(Date.now() + 5), 'reason'); assert.deepEqual((await gov.gate(r.id, P.both)).blocks, []);          // a reason of another product
  edited('both', 'product.steps', 't1', {}, new Date(Date.now() + 5), 'topic'); assert.match((await gov.gate(r.id, P.both)).blocks.join(), OWN);
  get('topic', 't1').stages[0].name = 'Something else'; assert.match((await gov.gate(r.id, P.pa)).blocks.join(), /changed after it was submitted/);
  await refused(gov.decide(r.id, 'APPROVED', undefined, P.pa), 409, /changed after/); assert.equal(get('reviewRequest', r.id).status, 'PENDING'); assert.equal((await live.productChanged('t1')).changed, true);
});

// ------------------------------------------------------------------------------------------------ what the approver sees
test('a decision flow request shows the graph that is live next to the one asked for', async () => {
  flow('f1', { topicId: 't1' }); assert.deepEqual([(await gov.snapshotOf('decision_flow', 'f1')).snapshot.live, (await gov.snapshotOf('decision_flow', 'f1')).snapshot.liveVersion], [null, null]);
  const g = (n: number) => ({ nodes: [{ id: `n${n}` }], edges: [] }); db('flowVersion').push(...[1, 2].map(n => ({ id: `fv${n}`, flowId: 'f1', version: n, status: 'PUBLISHED', graph: g(n), ...at })), { id: 'fv3', flowId: 'f1', version: 3, status: 'DRAFT', graph: g(3), ...at });
  const { snapshot } = await gov.snapshotOf('decision_flow', 'f1'); assert.deepEqual([snapshot.live, snapshot.liveVersion], [g(2), 2]); assert.deepEqual(snapshot.graph, get('flow', 'f1').graph);
});
test('a rollback lists what changes between the release that runs and the one asked for', async () => {
  const whole = (id: string, parts: any) => db('release').push({ id, projectId: 'p1', name: id, status: 'PUBLISHED', ...at, manifest: { rules: [], flows: [], bundle: { format: 'x', parts } } });
  const r = (key: string, version: number, n: number) => ({ key, name: key, version, definition: calc(n) });
  whole('R1', { rules: [r('calc', 1, 600), r('gone', 1, 1), r('same', 2, 3)], flows: [{ key: 'f', name: 'f', version: 1, graph: { nodes: [1] } }], productSettings: [{ key: 'Max age', name: 'Max age', values: { Gold: 60 }, tunable: false }] });
  whole('R2', { rules: [r('calc', 4, 650), r('new', 1, 1), r('same', 2, 3)], flows: [{ key: 'f', name: 'f', version: 2, graph: { nodes: [2] } }], productSettings: [{ key: 'Max age', name: 'Max age', values: { Gold: 65 }, tunable: false }, { key: 'Fee', name: 'Fee', values: { Gold: 1 }, tunable: false }] });
  env('uat', { releaseId: 'R2' }); ask('rollback', 'R1', { releaseId: 'R1', release: 'R1', environment: 'UAT' }, { submittedBy: 'ops@x' });
  const c: any = (await gov.list('p1', P.ops, 'PENDING') as any[])[0].snapshot.changes;
  assert.deepEqual([c.from.name, c.to.name], ['R2', 'R1']); assert.deepEqual(c.rules, { added: [{ key: 'gone', name: 'gone', version: 1 }], removed: [{ key: 'new', name: 'new', version: 1 }], changed: [{ key: 'calc', name: 'calc', from: 4, to: 1 }] });
  assert.deepEqual(c.flows, { added: [], removed: [], changed: [{ key: 'f', name: 'f', from: 2, to: 1 }] });
  assert.deepEqual(c.settings, { added: [], removed: [{ key: 'Fee', name: 'Fee' }], changed: [{ key: 'Max age', name: 'Max age', values: [{ product: 'Gold', from: 65, to: 60 }] }] });
});
test('a rollback of one product names the versions its rules had', async () => {
  db('ruleVersion').push({ id: 'rv2', ruleId: 'calc', version: 2, status: 'PUBLISHED', definition: calc(700), ...at }); unitRel('u1'); unitRel('u2', {}, { rules: [{ id: 'calc', key: 'calc', name: 'calc', definition: calc(700) }] });
  const c: any = await gov.rollbackChanges({ targetType: 'unit_rollback', targetId: 'u1', projectId: 'p1', snapshot: { unit: 'product:Gold Card', env: 'e', from: 'u2', to: 'u1' } });
  assert.deepEqual(c.rules.changed, [{ key: 'calc', name: 'calc', from: 2, to: 1 }]); assert.deepEqual([c.from.name, c.to.name], ['u2', 'u1']);
});

// ------------------------------------------------------------------------------------------------ a fixed number of questions
test('the approvals count asks the same number of questions for 5 and for 60 waiting, without reading their contents', async () => {
  const fill = (n: number) => { for (let i = db('rule').length; i < n; i++) { rule(`w${i}`, { topicId: i % 2 ? 't1' : null, status: 'DRAFT' }); ask('rule', `w${i}`, { definition: calc(1) }); } };
  fill(5); const few = await asked(() => gov.counts(undefined as any, P.pa)); fill(60); const many = await asked(() => gov.counts(undefined as any, P.pa));
  assert.equal(many.n, few.n); assert.ok(many.n < 20, `${many.n}`); assert.ok(many.out.waiting > few.out.waiting);
  for (const q of many.by.ReviewRequest) assert.ok(q.select && (!q.select.snapshot || q.where.OR), 'contents are read only for the few kinds placed by them');
});
test('the places of many requests are those areaOf gives one by one, and so is who may approve', async () => {
  rule('free'); rule('card', { type: 'SCORECARD', topicId: 't1' }); flow('f1', { topicId: 't1' }); flow('f2', { topicId: 't1', kind: 'DATA' }); flow('f3'); challenger(); unitRel('u1'); db('model').push({ id: 'm1', projectId: 'p1' });
  const s = (product: string) => ({ settingId: 's', product });
  for (const [t, id, snap] of [['rule', 'calc'], ['rule', 'free'], ['rule', 'card'], ['rule', 'missing'], ['split_change', 'calc'], ['decision_flow', 'f1'], ['decision_flow', 'f2'], ['decision_flow', 'f3'], ['decision_flow', 'missing'], ['experiment', 'e1'], ['experiment', 'missing'], ['topic', 't1'], ['model', 'm1'], ['api_spec', 'a1'],
    ['release', 'u1'], ['rollback', 'u1'], ['unit_release', 'u1', { unit: 'product:Gold Card', area: 'products' }], ['unit_activate', 'u1', { unit: 'scorecard:card', area: 'models' }], ['unit_release', 'u1', {}], ['unit_release', 'u1', { unit: 'shared_rule:x', area: 'nonsense' }], ['param_change', 'p1', { changes: [s('Gold Card')] }], ['param_change', 'p1', { changes: [s('Gold Card'), s('Other')] }]] as any[]) ask(t, id, snap || {});
  const rows = db('reviewRequest'); const many = await gov.areasOf(rows); 
  for (const [i, r] of rows.entries()) { const one = await areaOf(r.targetType, r.targetId, r.snapshot); const plain = (a: any) => JSON.stringify([a.area, a.product ?? null, a.topicId ?? null, a.tags ?? null, a.resourceId ?? null]); assert.equal(plain(many[i]), plain(one), `${r.targetType} ${r.targetId}`); }
  for (const k of ['pa', 'cp', 'ops', 'none', 'admin']) { const got = (await gov.pending('p1', P[k])).toDecide.map(r => r.id).sort(); const want: string[] = [];
    for (const r of (await gov.pending('p1', P[k])).rows) { const row = get('reviewRequest', r.id); if (r.submittedBy !== P[k].email && !(await gov.gate(r.id, P[k])).blocks.includes('you are not an approver here')) want.push(row.id); } assert.deepEqual(got, want.sort(), k); }
});
test('a rule is not in the queue of who made it: the approval would refuse them', async () => {
  rule('mine', { createdById: 'pa' }); rule('theirs', { createdById: 'cp' }); ask('rule', 'mine'); ask('rule', 'theirs');
  const queue = async (k: string) => (await gov.pending('p1', P[k])).toDecide.map(r => r.targetId).sort(); const mine = db('reviewRequest').find(r => r.targetId === 'mine');
  assert.deepEqual(await queue('pa'), ['theirs']); assert.ok((await gov.gate(mine.id, P.pa)).blocks.some((b: string) => /you created this/.test(b)));
});
test('home reads no contents of versions, and as much for 3 products as for 30', async () => {
  settings({ promotionPath: [{ name: 'DEV' }, { name: 'PROD' }] }); env('dev'); env('prod');
  const fill = (n: number) => { for (let i = db('topic').length; i < n; i++) { db('topic').push({ ...structuredClone(get('topic', 't1')), id: `t${i + 1}`, product: `Card ${i}`, stages: [] }); rule(`h${i}`, { topicId: `t${i + 1}` }); } };
  fill(3); const few = await asked(() => home(P.ops)); fill(30); const many = await asked(() => home(P.ops));
  assert.equal(many.n, few.n); for (const t of ['RuleVersion', 'FlowVersion']) for (const q of many.by[t] || []) assert.ok(q.select && !q.select.definition && !q.select.graph, `${t} without contents`);
});

// ------------------------------------------------------------------------------------------------ the check of the action
test('rights asked for many projects at once are those the actions ask', async () => {
  person('lead', 'MEMBER', { project: 'ADMIN' }); P.lead = { userId: 'lead', email: 'lead@x', tenantId: 'demo', tenant: { id: 'ws1', slug: 'demo', role: 'MEMBER' } }; P.view = person('view', 'VIEWER'); P.gold = person('gold');
  const teamsOff = () => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, access: undefined }; };
  setTeams([{ name: 'Credit Policy', members: ['cp', 'both'] }, { name: 'Policy Approver', members: ['pa', 'both'] }, { name: 'Ops / Release', members: ['ops'] }, { name: 'Gold only', id: 'g', products: ['Gold Card'], members: ['gold'], rights: { products: ['view', 'edit'], release: ['view', 'release'] } } as any]);
  const ps = db('project').filter(p => p.workspaceId === 'ws1'); const yes = (p: Promise<any>) => p.then(() => true, () => false);
  for (const mode of ['teams', 'no teams']) { if (mode === 'no teams') teamsOff();
    for (const [k, u] of Object.entries(P)) { const may = await rightsFor(ps, u);
      for (const p of ps) for (const product of ['Gold Card', 'Other']) { const ctx = { workspaceId: 'ws1', projectId: p.id, product };
        for (const [area, action] of [['products', 'approve'], ['release', 'release'], ['integration', 'edit'], ['models', 'validate']] as const) assert.equal(may.can(p.id, area, action, ctx), (await can(u, area, action, ctx)).allowed, `${mode} ${k} ${p.id} ${area} ${action} ${product}`);
        assert.equal(may.edit(p.id, 'products', { product }), await yes(assertEdit(p.id, u, 'products', { product })), `${mode} ${k} edits ${product} in ${p.id}`); assert.equal(may.edit(p.id, 'integration'), await yes(assertEdit(p.id, u, 'integration')), `${mode} ${k} ${p.id} integration`);
        assert.equal(may.release(p.id, [product]), await yes(assertReleaser(p.id, u, product)), `${mode} ${k} releases ${product} in ${p.id}`); } } }
});
test('with approvals off a team that may only edit publishes, for every kind; with approvals on nobody does past them', async () => {
  settings({ requireApproval: false }); setTeams([{ name: 'Editors', id: 'ed', members: ['cp'], rights: { products: ['view', 'edit'], shared_rules: ['view', 'edit'] } }, { name: 'Lookers', id: 'lo', members: ['pa'], rights: { products: ['view'] } }] as any);
  rule('draft', { status: 'DRAFT', topicId: 't1' }); flow('f1', { topicId: 't1' });
  await refused(rules.publishRule('draft', P.pa), 403, /./); await rules.publishRule('draft', P.cp); assert.equal(get('rule', 'draft').status, 'PUBLISHED');
  await flows.publishFlow('f1', undefined, P.cp); assert.equal(get('flow', 'f1').status, 'PUBLISHED');
});

// ------------------------------------------------------------------------------------------------ links and the right to release
test('the journey leads to the page that holds the release: its own releases, or those of the whole project', async () => {
  env('prod'); unitRel('u1', { status: 'DRAFT' }); const q = ask('unit_release', 'u1', { unit: 'product:Gold Card', area: 'products' }, { submittedBy: 'ops@x' });
  let j = await journey('t1', P.pa); assert.deepEqual([j.next!.kind, j.next!.href, j.next!.allowed], ['approve_release', `/p/p1/approvals?review=${q.id}`, true]);
  assert.equal((await journey('t1', P.ops)).next!.allowed, false);
  get('release', 'u1').status = 'PUBLISHED'; q.status = 'APPROVED'; j = await journey('t1', P.ops); assert.deepEqual([j.next!.kind, j.next!.href, j.release!.href], ['promote', '/p/p1/units', '/p/p1/units']);
  db('release').length = 0; db('release').push({ id: 'whole-1', projectId: 'p1', name: 'R1', status: 'PUBLISHED', ...at, manifest: { rules: [{ ruleId: 'calc', slug: 'calc', version: 1 }], flows: [] } });
  j = await journey('t1', P.ops); assert.deepEqual([j.next!.href, j.release!.href], ['/p/p1/releases', '/p/p1/releases']);
});
test('a project administrator in no team may release here, and the journey says so', async () => {
  const lead = person('lead', 'MEMBER', { project: 'ADMIN' }); const j = await journey('t1', lead); assert.equal(j.may.release, true); assert.deepEqual([j.next!.kind, j.next!.allowed], ['release', true]);
  const editor = person('editor', 'MEMBER', { project: 'EDITOR' }); assert.equal((await journey('t1', editor)).may.release, false);
});

test('something sent for approval without saying what is a plain 400, and no request is made', async () => {
  for (const targetType of ['rule', 'decision_flow', 'topic', 'api_spec', 'release_promote', 'scorecard_version', 'model_version'])
    for (const targetId of [undefined, null, '', '  ', 7, { not: 'x' }]) await refused(gov.submit({ targetType, targetId } as any, P.cp), 400, /targetId is missing/);
  assert.equal(db('reviewRequest').length, 0);
});
