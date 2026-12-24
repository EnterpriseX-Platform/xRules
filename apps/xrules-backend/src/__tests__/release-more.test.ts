// npx tsx --test src/__tests__/release-more.test.ts
// Releases and approvals, second round: one environment for one stage, a release team of some products, a product renamed by an
// import, live settings that reach callers, and nobody approves his own change through a release, a move or a scorecard.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as rules from '../services/rules.service.js';
import * as envs from '../services/environments.service.js';
import * as releases from '../services/releases.service.js';
import * as conns from '../services/connections.service.js';
import * as experiments from '../platform/experiments.js';
import * as cards from '../platform/scorecards.js';
import * as topics from '../platform/topics.js';
import * as ops from '../platform/ops.js';
import * as units from '../platform/units.js';
import * as live from '../platform/product-live.js';
import { publishToDb } from '../platform/integration.js';
import { invalidateArtifacts } from '../platform/runner.js';
import { runTopic } from '../platform/topic-run.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const any: any = prisma;
// the defaults of the schema; every new row a little later than the one before, as in life
let clock = 0; const tick = () => new Date(clock = Math.max(clock + 2, Date.now()));
const defaults: Record<string, any> = { reviewRequest: { status: 'PENDING', signedOffAt: null, decidedAt: null }, rule: { status: 'DRAFT', version: 0 }, flow: { status: 'DRAFT', version: 0 }, auditLog: {}, release: {}, ruleVersion: {} };
for (const [t, d] of Object.entries(defaults)) { const make = any[t].create; Object.assign(any[t], { create: async (a: any) => { const createdAt = tick(); await new Promise(r => setTimeout(r, 4)); return make({ ...a, data: { ...d, createdAt, ...a.data } }); } }); }
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (q: any) => { const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: q.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return Array.from(m, ([id, version]) => ({ [k]: id, _max: { version } })); } });

{ const find = any.ruleVersion.findMany; Object.assign(any.ruleVersion, { findMany: (q: any = {}) => { const { rule: of, ...where } = q.where || {}; return find({ ...q, where: of ? { ...where, ruleId: { in: db('rule').filter(r => r.projectId === of.projectId).map(r => r.id) } } : where }); } }); }   // versions by the project of their rule
let P: Record<string, any>;
const at = () => ({ createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const settings = (o: any) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, ...o }; };
const calc = (expr: string) => ({ lines: [{ name: 'approved', expr }] });
const refused = (p: Promise<any>, why: RegExp, code = 403) => assert.rejects(p, (e: any) => { assert.equal(e?.statusCode ?? e?.status, code, e.stack); assert.match(e.message, why); return true; });
const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [], bundle: { parts: {} } }, ...at(), ...o });
const path = () => settings({ promotionPath: [{ name: 'UAT' }, { name: 'PROD' }] });
const bundle = (parts: any, o: any = {}): any => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'elsewhere', project: 'x', environment: 'UAT' }, parts, ...o });
const rule = (id: string, o: any = {}) => { const r = { id, projectId: 'p1', slug: id, name: id, type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: calc('score >= 650'), inputSchema: null, outputSchema: null, ruleVariables: null, engine: null, createdById: 'x', locked: false, library: false, topicId: null, libraryRef: null, reviewState: null, ...at(), ...o }; db('rule').push(r);
  if (r.status === 'PUBLISHED') db('ruleVersion').push({ id: `v-${id}`, ruleId: id, version: 1, status: 'PUBLISHED', message: 'v1', definition: structuredClone(r.definition), inputSchema: null, outputSchema: null, ruleVariables: null, engine: null, createdById: 'x', ...at() }); };
const topic = (id: string, name: string, product: string | null, items: string[], o: any = {}) => db('topic').push({ id, projectId: 'p1', name, product, shape: 'steps', stages: items.length ? [{ id: 'a', name: 'Policy', items }] : null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...at(), ...o });
const setting = (values: any, o: any = {}) => db('productSetting').push({ id: 's1', projectId: 'p1', name: 'min score', values, tunable: true, position: 0, deletedAt: null, ...at(), ...o });
const served = async (score = 100) => { invalidateArtifacts(); return (await runTopic('t1', { score }, { serve: true, scorecards: false } as any)).output.approved; };
const blocks = async (id: string, who: any) => (await gov.gate(id, who)).blocks.filter(b => !/test case/.test(b));
const OWN = /you changed this since it was last approved/;
const team = (name: string, members: string[], o: any = {}): any => ({ name, members, ...o });
const releasing = (products: string[], members = ['ops']) => team('Card release', members, { products, rights: { release: ['view', 'release'] } });

beforeEach(async () => {
  reset(); clock = 0; process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV; settings({ requireApproval: true });
  P = Object.fromEntries(['cp', 'pa', 'ops', 'both', 'risk', 'mv', 'late', 'none'].map(k => [k, person(k)])); P.admin = person('admin', 'ADMIN');
  setTeams([team('Credit Policy', ['cp', 'both', 'late']), team('Policy Approver', ['pa', 'both', 'late']), team('Ops / Release', ['ops']), team('Risk Modeling', ['risk', 'both']), team('Model Validation', ['mv', 'both'])]);
  topic('t1', 'Gold', 'Gold Card', ['calc']); topic('t2', 'Silver', 'Silver Card', []);
  rule('calc', { topicId: 't1' }); rule('ko', { topicId: 't1', status: 'PUBLISHED', definition: { lines: [{ name: 'ko', expr: 'score < 500' }] } });
});

// ---------------------------------------------------------------- the promotion path (R3, R10)
test('one environment does not stand for two stages, and a stage has one environment', async () => {
  path(); release('R3');
  await refused(envs.create({ projectId: 'p1', name: 'UAT', slug: 'prod' } as any, P.ops), /two stages of the promotion path \(UAT and PROD\)/, 400); assert.equal(db('environment').length, 0);
  await envs.create({ projectId: 'p1', name: 'UAT' } as any, P.ops);
  await refused(envs.create({ projectId: 'p1', name: 'uat', slug: 'uat-2' } as any, P.ops), /The stage UAT has an environment already: UAT/, 409);
  await envs.create({ projectId: 'p1', name: 'Demo' } as any, P.ops); await envs.create({ projectId: 'p1', name: 'PROD' } as any, P.ops); assert.equal(db('environment').length, 3);
});
test('an environment made before under two stages counts as the later one', async () => {
  path(); release('R3'); env('mix', 'UAT', { slug: 'prod' });
  await refused(ops.promote({ releaseId: 'R3', to: 'PROD' }, P.ops), /not live in UAT/, 400); await refused(envs.pinRelease('mix', 'R3', P.ops), /not live in UAT/, 400); assert.equal(get('environment', 'mix').releaseId, null);
});
test('an environment off the path that answers nobody is deleted with its release; one that answers callers is not', async () => {
  path(); release('R1'); const row = () => env('demo', 'Demo', { releaseId: 'R1' });
  row(); await envs.remove('demo', P.ops); assert.equal(get('environment', 'demo'), undefined);
  row(); process.env.XRULES_ENV = 'DEMO'; await refused(envs.remove('demo', P.ops), /has a release live or planned that answers callers/, 409); delete process.env.XRULES_ENV;
  db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', slug: 'a1', name: 'Loans', ...at() }); db('apiOperation').push({ id: 'o1', specId: 'a1', environment: 'demo', flowId: 'f', ...at() });
  await refused(envs.remove('demo', P.admin), /answers callers/, 409); db('apiOperation')[0].environment = null; await envs.remove('demo', P.ops);
});

// ---------------------------------------------------------------- a release team of some products (R4, R5, R6)
const goldRule = () => bundle({ rules: [{ key: 'calc', name: 'calc', type: 'FORMULA', topic: 'Gold', definition: calc('score >= 1'), tags: [] }] });
test('a release team of one product does not import another product', async () => {
  for (const requireApproval of [true, false]) { settings({ requireApproval }); setTeams([releasing(['Silver Card'])]); const was = JSON.stringify([db('rule'), db('ruleVersion')]);
    await refused(ops.applyBundle('p1', goldRule(), P.ops, { publish: true }), /Nothing was imported.*rule/i); assert.equal(JSON.stringify([db('rule'), db('ruleVersion')]), was);
    assert.equal((await ops.previewImport('p1', goldRule(), P.ops) as any).notAllowed.length, 1); }
  // its own product, and what is new here
  const b = bundle({ topics: [{ key: 'Silver', name: 'Silver', product: 'Silver Card', shape: 'steps', goal: 'new' }], rules: [{ key: 'fresh', name: 'fresh', type: 'FORMULA', topic: 'Silver', definition: calc('score >= 2'), tags: [] }], reasonCodes: [{ key: 'N1', text: 'New', outcome: 'Refer' }] });
  await ops.applyBundle('p1', b, P.ops); assert.equal(get('topic', 't2').goal, 'new'); assert.ok(db('rule').find(r => r.slug === 'fresh'));
});
test('a release team of all products, or of every one by name, imports the whole bundle', async () => {
  for (const products of [[], ['Gold Card', 'Silver Card']]) { setTeams([releasing(products)]); get('rule', 'calc').definition = calc('score >= 650'); await ops.applyBundle('p1', goldRule(), P.ops); assert.deepEqual(get('rule', 'calc').definition, calc('score >= 1')); }
});
test('the table of the core system: the whole project, or a kept release, needs the right on every product', async () => {
  release('R1'); release('X', { projectId: 'other' }); setTeams([releasing(['Silver Card'])]);
  db('connection').push({ id: 'c1', projectId: 'p1', slug: 'core', name: 'Core', type: 'POSTGRES', meta: {}, configEnc: conns.encrypt(JSON.stringify({ host: 'h' })), ...at() });
  const to = { projectId: 'p1', connection: 'core', table: 'rules' };
  for (const o of [{}, { releaseId: 'R1' }, { releaseId: 'R1', product: 'Silver Card' }, { product: 'Gold Card' }]) await refused(publishToDb({ ...to, ...o }, P.ops), /cannot release Gold Card/);
  // allowed: it goes on to the next check, the tables this connection may write
  await refused(publishToDb({ ...to, product: 'Silver Card' }, P.ops), /write|read-only/i, 400);
  setTeams([releasing([])]); await refused(publishToDb({ ...to, releaseId: 'R1' }, P.ops), /write|read-only/i, 400); await refused(publishToDb({ ...to, releaseId: 'X' }, P.ops), /Release/, 404);
});
test('a topic without a product limits nobody: a team of every product releases the project', async () => {
  settings({ requireApproval: false }); topic('t3', 'Shared checks', null, []); setTeams([releasing(['Gold Card', 'Silver Card'])]);
  await releases.create({ projectId: 'p1', name: 'All' } as any, P.ops); await units.createRelease({ projectId: 'p1', unit: 'product:Shared checks' }, P.ops);
  setTeams([releasing(['Silver Card'])]); await refused(releases.create({ projectId: 'p1', name: 'No' } as any, P.ops), /cannot release Gold Card/); await refused(units.createRelease({ projectId: 'p1', unit: 'product:Gold Card' }, P.ops), /cannot release Gold Card/);
});

// ---------------------------------------------------------------- import (R7, R11, moves, audit)
const renamedGold = () => ({ key: 'Gold', name: 'Gold', product: 'Gold Card 2', shape: 'steps', stages: [{ id: 'a', name: 'Policy', items: ['calc'] }] });
const usesSetting = () => { const d = calc('score >= min score of this product'); get('rule', 'calc').definition = d; get('ruleVersion', 'v-calc').definition = structuredClone(d); };
for (const inFile of [true, false]) test(`a product renamed by an import keeps its live settings (${inFile ? 'the file has another value' : 'the file has none'})`, async () => {
  usesSetting(); setting({ 'Gold Card': 650 }); assert.equal(await served(), false);
  const b = bundle({ topics: [renamedGold()], ...(inFile && { productSettings: [{ key: 'min score', values: { 'Gold Card 2': 1 }, tunable: true }] }) });
  const seen: any = await ops.previewImport('p1', b, P.cp); await ops.applyBundle('p1', b, P.cp);
  if (inFile) assert.deepEqual(seen.keptLive.filter((k: any) => k.product === 'Gold Card 2'), [{ name: 'min score', product: 'Gold Card 2', value: 650, inRelease: 1 }]);
  assert.equal(get('productSetting', 's1').values['Gold Card 2'], 650); assert.equal(await served(), false);
  const q: any = await gov.submit({ targetType: 'topic', targetId: 't1' } as any, P.cp); await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.deepEqual([await served(), await served(700)], [false, true]);
});
test('a rename to a name whose live setting has another value is refused before anything is written', async () => {
  usesSetting(); setting({ 'Gold Card': 650, 'Gold Card 2': 1 }); await served(); const was = JSON.stringify([db('topic').map(t => t.product), db('productSetting'), db('reasonCode')]);
  await refused(ops.applyBundle('p1', bundle({ topics: [renamedGold()], reasonCodes: [{ key: 'N1', text: 'x', outcome: 'Refer' }] }), P.cp), /renames Gold Card to Gold Card 2.*"min score" is a live setting/, 409);
  assert.equal(JSON.stringify([db('topic').map(t => t.product), db('productSetting'), db('reasonCode')]), was);
});
test('test cases of a flow come in by import with the right they need by hand', async () => {
  db('flow').push({ id: 'call', projectId: 'p1', slug: 'call', name: 'call', kind: 'DECISION', status: 'DRAFT', topicId: null, version: 1, graph: { nodes: [], edges: [] }, tags: [], locked: false, reviewState: null, ...at() });
  const cases = (targetType: string, target: string) => bundle({ testCases: [{ key: `k-${target}`, name: 'k', targetType, target, input: {}, expectations: [] }] });
  get('workspace', 'ws1').settings.access.enabled = false; settings({ roles: undefined });
  const { can } = await import('../services/access.service.js'); const may = (await can(P.none, 'integration', 'edit', { workspaceId: 'ws1', projectId: 'p1' })).allowed;
  if (may) { await ops.applyBundle('p1', cases('decision_flow', 'call'), P.none); assert.equal(db('testCase').length, 1); }
  else { await refused(ops.applyBundle('p1', cases('decision_flow', 'call'), P.none), /Nothing was imported.*cannot edit in integration/i); assert.equal(db('testCase').length, 0); }
  await ops.applyBundle('p1', cases('rule', 'calc'), P.none); assert.ok(db('testCase').some(c => c.targetType === 'rule')); await ops.applyBundle('p1', cases('decision_flow', 'call'), P.admin); assert.ok(db('testCase').some(c => c.targetType === 'decision_flow'));
});
test('an import that changes a test case takes its old result away, and only then', async () => {
  const cases = (input: any, value: any) => bundle({ testCases: [{ key: 'k', name: 'k', targetType: 'rule', target: 'calc', input, expectations: [{ kind: 'equals', path: 'approved', value }] }] }); await ops.applyBundle('p1', cases({ score: 1 }, true), P.admin);
  const c = db('testCase')[0], put = async (b: any) => { Object.assign(c, { lastStatus: 'PASS', lastResult: { status: 200 } }); await ops.applyBundle('p1', b, P.admin); return [c.lastStatus, !!c.lastResult]; };
  assert.deepEqual(await put(cases({ score: 1 }, true)), ['PASS', true]); assert.deepEqual(await put(cases({ score: 2 }, true)), ['PENDING', false]); assert.deepEqual(await put(cases({ score: 2 }, false)), ['PENDING', false]); assert.deepEqual([db('testCase').length, c.input], [1, { score: 2 }]);
});
test('a rule an import moves into a live product is held in its copy before the row is written', async () => {
  rule('free'); await served(); const was = any.rule.update; let atWrite: any;
  Object.assign(any.rule, { update: async (a: any) => { if (a.data.topicId === 't1') atWrite = structuredClone(get('topic', 't1').approved?.held); return was(a); } });
  try { await ops.applyBundle('p1', bundle({ rules: [{ key: 'free', name: 'free', type: 'FORMULA', topic: 'Gold', definition: calc('score >= 650'), tags: ['x'] }] }), P.cp); } finally { Object.assign(any.rule, { update: was }); }
  assert.deepEqual(atWrite, ['free']); assert.equal(get('rule', 'free').topicId, 't1');
});
test('whoever imported a change does not approve it: a rule, and a product', async () => {
  await served(); await ops.applyBundle('p1', bundle({ ...goldRule().parts, topics: [{ key: 'Gold', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 'a', name: 'Policy', items: [] }] }] }), P.both);
  assert.deepEqual(db('auditLog').find(a => a.action === 'bundle.import').details.items.sort(), ['rules:calc', 'topics:Gold']);
  const a: any = await gov.submit({ targetType: 'rule', targetId: 'calc' } as any, P.cp), b: any = await gov.submit({ targetType: 'topic', targetId: 't1' } as any, P.cp);
  for (const q of [a, b]) { assert.match((await blocks(q.id, P.both)).join(), OWN); assert.deepEqual(await blocks(q.id, P.pa), []); }
});

// ---------------------------------------------------------------- own change (R18, R21)
test('whoever changed a product does not approve it through a release; the request says what it changes', async () => {
  await served(); await topics.setStages('t1', { stages: [{ id: 'a', name: 'Policy', items: [] }] } as any, P.both); await topics.update('t1', { settings: { noReason: { outcome: 'VIP' } } } as any, P.both);
  await units.createRelease({ projectId: 'p1', unit: 'product:Gold Card' }, P.ops); const q = db('reviewRequest').find(r => r.targetType === 'unit_release');
  assert.match((await blocks(q.id, P.both)).join(), OWN); await refused(gov.decide(q.id, 'APPROVED', undefined, P.both), OWN, 409);
  assert.equal(get('reviewRequest', q.id).status, 'PENDING'); assert.ok(q.evidence.changes.some((c: string) => /VIP/.test(c)), JSON.stringify(q.evidence.changes)); assert.deepEqual(q.snapshot.changes, q.evidence.changes);
  // an edit made after the release was asked for is not in it
  await topics.update('t1', { goal: 'g', settings: { noReason: { outcome: 'Later' } } } as any, P.late); assert.deepEqual(await blocks(q.id, P.late), []);
  await gov.decide(q.id, 'APPROVED', undefined, P.pa);
  // nothing new since: the next release may be approved by the first editor
  await units.createRelease({ projectId: 'p1', unit: 'product:Silver Card' }, P.ops); const s = db('reviewRequest').filter(r => r.targetType === 'unit_release').pop(); assert.deepEqual(await blocks(s.id, P.both), []);
});
test('whoever moved or archived a rule does not approve the product without it', async () => {
  get('topic', 't1').stages[0].items = ['ko', 'calc']; await served(); await topics.assign({ topicId: 't2', kind: 'rule', id: 'ko' } as any, P.both); const q: any = await gov.submit({ targetType: 'topic', targetId: 't1' } as any, P.cp);
  assert.match((await blocks(q.id, P.both)).join(), OWN); assert.deepEqual(await blocks(q.id, P.pa), []);
});
test('the same for one that was archived; a new draft of a rule is not a change of the product', async () => {
  get('topic', 't1').stages = null; await served(); await rules.updateRule('ko', { status: 'ARCHIVED' } as any, P.both); const q: any = await gov.submit({ targetType: 'topic', targetId: 't1' } as any, P.cp);
  assert.match((await blocks(q.id, P.both)).join(), OWN); assert.deepEqual(await blocks(q.id, P.pa), []);
});
const contract = { code: 'C', ownerTeam: 'Risk Modeling', approverTeam: 'Model Validation', outputs: { score: 'approved' } };
const card = () => rule('card', { library: true, definition: calc('score'), outputSchema: { 'x-contract': contract } });
test('whoever edited a scorecard does not approve the version a colleague made of it', async () => {
  card(); await cards.update('card', { definition: calc('score * 9') } as any, P.both); assert.deepEqual(db('auditLog').find(a => a.action === 'rule.update' && a.resourceId === 'card')?.details.fields, ['definition']);
  await cards.newVersion('card', {}, P.risk); await refused(cards.decide('card', 2, { decision: 'approve' }, P.both), /You changed this version, so someone else signs it off/);
  assert.equal(db('ruleVersion').find(v => v.ruleId === 'card' && v.version === 2).status, 'DRAFT'); for (const who of [P.mv, P.pa]) await cards.decide('card', 2, { decision: 'approve' }, who);
  // approved: the next version is somebody else's work
  await cards.update('card', { definition: calc('score * 10') } as any, P.risk); await cards.newVersion('card', {}, P.risk); for (const who of [P.both, P.pa]) await cards.decide('card', 3, { decision: 'approve' }, who);
});

// ---------------------------------------------------------------- live settings, scorecards, splits, rollback, counts (R23, R24, R26)
test('a value approved in Live settings reaches callers after the setting is marked live', async () => {
  usesSetting(); setting({ 'Gold Card': 650 }, { tunable: false }); assert.equal(await served(600), false); await ops.markTunable({ projectId: 'p1', ids: ['s1'], tunable: true }, P.admin);
  get('productSetting', 's1').values = { 'Gold Card': 50 }; assert.equal(await served(600), true); assert.deepEqual((await live.productChanged('t1')).changes, []);
});
test('a value that waits for approval does not go live because the setting is marked live', async () => {
  usesSetting(); setting({ 'Gold Card': 650 }, { tunable: false }); await served(); get('productSetting', 's1').values = { 'Gold Card': 50 }; assert.equal(await served(600), false);
  await ops.markTunable({ projectId: 'p1', ids: ['s1'], tunable: true }, P.admin).catch(e => { assert.equal(e.statusCode, 409); }); assert.equal(await served(600), false);
});
test('Live settings says which release or person a value came from', async () => {
  setting({ 'Gold Card': 650 }, { tunable: true }); const at = (d: string) => new Date(d); const log = (o: any) => db('auditLog').push({ id: `h${db('auditLog').length}`, workspaceId: 'ws1', userId: 'admin', ...o });
  log({ action: 'bundle.import', resource: 'project', resourceId: 'p1', createdAt: at('2026-02-01'), details: { source: { release: 'R7', environment: 'UAT' }, items: ['productSettings:cut', 'rules:x'], applied: 2 } }); log({ action: 'setting.update', resource: 'setting', resourceId: 's1', createdAt: at('2026-03-01'), details: { name: 'cut', changes: [{ product: 'Gold Card', from: 600, to: 650 }] } });
  log({ action: 'bundle.import', resource: 'project', resourceId: 'p2', createdAt: at('2026-04-01'), details: {} }); log({ action: 'setting.update', resource: 'setting', resourceId: 'other', createdAt: at('2026-04-01'), details: {} });
  const h = (await ops.liveParams('p1', P.admin)).history; assert.deepEqual(h.map(x => [x.action, x.by, x.settingId]), [['setting.update', 'admin@x', 's1'], ['bundle.import', 'admin@x', 'p1']]);
  assert.equal(h[0].details.changes![0].to, 650); assert.deepEqual([h[1].details.release, h[1].details.environment, h[1].details.items], ['R7', 'UAT', ['productSettings:cut']]);
});
test('a library scorecard waits for the approvers of models, not of shared rules', async () => {
  card(); person('ma'); person('sa'); setTeams([team('Model approvers', ['ma'], { rights: { models: ['view', 'approve'] } }), team('Rule approvers', ['sa'], { rights: { shared_rules: ['view', 'approve'] } })]);
  db('reviewRequest').push({ id: 'q', projectId: 'p1', targetType: 'rule', targetId: 'card', title: 'card', status: 'PENDING', submittedBy: 'risk@x', signedOffAt: null, snapshot: {}, ...at() });
  for (const [id, n] of [['ma', 1], ['sa', 0]] as const) assert.equal((await gov.counts('p1', { ...P.cp, userId: id, email: `${id}@x` })).forMe, n, id);
  // and by import too
  setTeams([team('Shared', ['cp'], { rights: { shared_rules: ['view', 'edit'], products: ['view', 'edit'] } })]);
  await refused(ops.applyBundle('p1', bundle({ rules: [{ key: 'card', name: 'card', type: 'FORMULA', library: true, definition: calc('score * 2'), outputSchema: { 'x-contract': contract }, tags: [] }] }), P.cp), /cannot edit in models/);
});
test('the challenger\'s settings changed after the split was asked for: the button says so too', async () => {
  const e: any = await experiments.create({ topicId: 't1', name: 'C', ruleIds: ['calc'] } as any, P.cp); await experiments.change(e.id, { ruleId: 'calc', definition: calc('score >= 1') } as any, P.cp);
  const q: any = await experiments.request(e.id, { action: 'split', percent: 50 } as any, P.cp); assert.deepEqual((await gov.gate(q.id, P.pa)).blocks.filter(b => /challenger/.test(b)), []);
  await experiments.change(e.id, { settings: { arm: 'grp' } } as any, P.cp); assert.match((await gov.gate(q.id, P.pa)).blocks.join(), /the challenger changed after the split was asked for/); await refused(gov.decide(q.id, 'APPROVED', undefined, P.pa), /challenger changed/, 409);
});
test('a rollback request keeps what it changes', async () => {
  const held = (expr: string) => ({ manifest: { rules: [], flows: [], models: [], bundle: { parts: { rules: [{ key: 'calc', name: 'calc', type: 'FORMULA', definition: calc(expr) }] } } } }); release('R1', held('score >= 1')); release('R2', held('score >= 2')); env('uat', 'UAT', { releaseId: 'R2' });
  await ops.requestRollback('R1', undefined, P.ops); const s = db('reviewRequest').find(r => r.targetType === 'rollback').snapshot; assert.deepEqual([s.changes.from.id, s.changes.to.id, s.changes.rules.changed.map((x: any) => x.key)], ['R2', 'R1', ['calc']]);
});
test('requests that wait for the sign-off of Validation are counted for Validation', async () => {
  setTeams([team('Policy Approver', ['pa']), team('Validation', ['mv'], { rights: { products: ['view', 'validate'] } })]);
  const q = (id: string, o: any = {}) => db('reviewRequest').push({ id, projectId: 'p1', targetType: 'rule', targetId: id, title: id, status: 'PENDING', submittedBy: 'cp@x', signedOffAt: null, snapshot: {}, ...at(), ...o });
  q('calc'); q('ko', { signedOffAt: new Date() }); rule('own', { topicId: 't1' }); q('own', { submittedBy: 'mv@x' });
  assert.deepEqual((await gov.pending('p1', P.mv)).toDecide.map((r: any) => r.id), ['calc']); assert.equal((await gov.counts('p1', P.none)).forMe, 0); assert.equal((await gov.counts('p1', P.pa)).forMe, 3);
  setTeams([team('Policy Approver', ['pa']), team('Readers', ['mv'], { rights: { products: ['view'] } })]); assert.equal((await gov.counts('p1', P.mv)).forMe, 0);
});

test('a planned go-live is kept when another unit of the environment is watched, and one that cannot happen is told', async () => {
  const past = new Date(Date.now() - 60_000).toISOString(), later = new Date(Date.now() + 1_200_000).toISOString();
  release('R1'); release('R2');
  const plan = (releaseId: string) => ({ history: [], scheduled: { releaseId, at: past, approverId: 'ops', approvedBy: 'ops', smoke: false } });
  env('live', 'Live', { overrides: { units: { 'scorecard:a': { ...plan('R2'), releaseId: 'R1' }, 'scorecard:gone': plan('nowhere'), 'scorecard:z': { releaseId: 'R1', history: [], watch: { releaseId: 'R1', since: past, until: later, alerts: [] } } } } });
  for (const u of ['scorecard:a', 'scorecard:gone']) { const o = get('environment', 'live').overrides; o.units[u].scheduled.unit = u; }
  await units.checkWatches();
  const at = get('environment', 'live').overrides.units;
  assert.equal(at['scorecard:a'].releaseId, 'R2'); assert.equal(at['scorecard:a'].scheduled, undefined); assert.equal(at['scorecard:a'].missed, undefined);
  assert.ok(at['scorecard:z'].watch.last);   // the watch of the other unit was saved after it
  assert.equal(at['scorecard:gone'].releaseId, undefined); assert.equal(at['scorecard:gone'].missed.releaseId, 'nowhere'); assert.match(at['scorecard:gone'].missed.message, /release/i);
  assert.ok(db('auditLog').some(a => a.action === 'unit.activate.failed'));
});

const units1 = () => get('environment', 'live').overrides.units;
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const plan = (unit: string, releaseId: string, o: any = {}) => ({ history: [], scheduled: { unit, releaseId, at: minutes(-1), approverId: 'ops', approvedBy: 'ops' }, ...o });
/** Something that happens just before the first save of the environment `after` saves from now. */
const between = async (does: () => void, run: () => Promise<any>, after = 0) => { const real = any.environment.updateMany; let n = 0; any.environment.updateMany = async (a: any) => { if (n++ === after) does(); return real(a); }; try { return await run(); } finally { any.environment.updateMany = real; } };

test('what somebody else saves in an environment while a release goes live stays', async () => {
  release('R1'); release('R2'); env('live', 'Live', { overrides: { units: { 'scorecard:a': plan('scorecard:a', 'R2', { releaseId: 'R1' }) } } });
  const other = () => { const e = get('environment', 'live'); e.overrides.units['scorecard:b'] = { releaseId: 'R1', history: [] }; e.overrides.values = { rate: { value: 7 } }; e.updatedAt = new Date(+new Date(e.updatedAt) + 5); };
  // 0: the plan is taken, 1: the switch, 2: the watch is started
  for (const at of [0, 1, 2]) { const e = get('environment', 'live'); e.overrides = { units: { 'scorecard:a': plan('scorecard:a', 'R2', { releaseId: 'R1' }) } };
    await between(other, () => units.checkWatches(), at);
    assert.equal(units1()['scorecard:b']?.releaseId, 'R1', `save ${at}`); assert.equal(get('environment', 'live').overrides.values.rate.value, 7);
    assert.equal(units1()['scorecard:a'].releaseId, 'R2'); assert.equal(units1()['scorecard:a'].watch.releaseId, 'R2'); assert.equal(units1()['scorecard:a'].history.length, 1); }
  await between(other, () => units.setEnvValues({ projectId: 'p1', env: 'Live', values: [{ key: 'cap', value: 5 }] }, P.ops)); assert.deepEqual(Object.keys(get('environment', 'live').overrides.values).sort(), ['cap', 'rate']);
});
test('a planned go-live is taken once, and is still there when the database fails half way', async () => {
  release('R1'); release('R2'); env('live', 'Live', { overrides: { units: { 'scorecard:a': plan('scorecard:a', 'R2', { releaseId: 'R1' }) } } });
  const real = any.environment.updateMany; let n = 0; any.environment.updateMany = async (a: any) => { if (n++) throw new Error('no connection'); return real(a); };
  try { await units.checkWatches(); } finally { any.environment.updateMany = real; }
  assert.equal(units1()['scorecard:a'].releaseId, 'R1'); assert.equal(units1()['scorecard:a'].scheduled.releaseId, 'R2');
  await units.checkWatches(); assert.equal(units1()['scorecard:a'].releaseId, 'R1');   // taken a moment ago: another copy may be at it
  units1()['scorecard:a'].scheduled.takenUntil = minutes(-1);
  await Promise.all([units.checkWatches(), units.checkWatches()]); const a = units1()['scorecard:a'];
  assert.equal(a.releaseId, 'R2'); assert.equal(a.scheduled, undefined); assert.equal(a.missed, undefined); assert.equal(a.history.length, 1); assert.equal(db('auditLog').filter(x => x.action === 'unit.activate').length, 1);
});
test('a plan that was replaced while it was taken, or whose release was revoked, does not go live', async () => {
  release('R1'); release('R2'); release('R3'); env('live', 'Live', { overrides: { units: { 'scorecard:a': plan('scorecard:a', 'R2', { releaseId: 'R1' }) } } });
  const next = () => { const e = get('environment', 'live'); e.overrides.units['scorecard:a'].scheduled = { unit: 'scorecard:a', releaseId: 'R3', at: minutes(60), approverId: 'ops' }; e.updatedAt = new Date(+new Date(e.updatedAt) + 5); };
  await between(next, () => units.checkWatches(), 1); const a = units1()['scorecard:a'];
  assert.equal(a.releaseId, 'R1'); assert.equal(a.scheduled.releaseId, 'R3'); assert.equal(a.missed, undefined);
  a.scheduled.at = minutes(-1); get('release', 'R3').status = 'REVOKED'; await units.checkWatches();
  assert.equal(units1()['scorecard:a'].releaseId, 'R1'); assert.match(units1()['scorecard:a'].missed.message, /R3 is revoked/); assert.equal(units1()['scorecard:a'].scheduled, undefined);
});
test('a release that runs for some calls and could not go live for all is told', async () => {
  release('R1'); env('live', 'Live', { overrides: { units: { 'scorecard:a': plan('scorecard:a', 'nowhere', { releaseId: 'R1', canary: { releaseId: 'nowhere', percent: 10 } }) } } });
  await units.checkWatches(); assert.equal(units1()['scorecard:a'].missed.releaseId, 'nowhere'); assert.equal(units1()['scorecard:a'].scheduled, undefined); assert.equal(units1()['scorecard:a'].canary.percent, 10);
});
test('a roll back that fails is told, and the units after it still get their turn', async () => {
  release('R1'); release('R2');
  const watch = { releaseId: 'R2', since: minutes(-5), until: minutes(20), autoRollback: true, by: 'ops', alerts: [] };
  env('live', 'Live', { overrides: { units: { 'scorecard:a': { releaseId: 'R2', history: [{ releaseId: 'gone' }, { releaseId: 'R2' }], watch }, 'scorecard:z': plan('scorecard:z', 'R2') } } });
  for (let i = 0; i < 25; i++) db('execution').push({ id: `x${i}`, environment: 'Live', targetType: 'release', lineage: { releaseId: 'R2' }, status: 'FAILED', duration: 5, output: null, createdAt: new Date() });
  await units.checkWatches(); await units.checkWatches(); const a = units1()['scorecard:a'];
  assert.equal(a.releaseId, 'R2'); assert.equal(a.watch.alerts.filter((x: any) => x.kind === 'rollback' && /could not be rolled back/.test(x.message)).length, 1); assert.equal(units1()['scorecard:z'].releaseId, 'R2');
  assert.equal(db('auditLog').filter(x => x.action === 'unit.auto-rollback.failed').length, 1);
  // with a release to go back to, it goes back: the last one that was not revoked
  release('R0', { status: 'REVOKED' }); a.history = [{ releaseId: 'R1' }, { releaseId: 'R0' }, { releaseId: 'R2' }]; await units.checkWatches(); assert.equal(units1()['scorecard:a'].releaseId, 'R1'); assert.equal(units1()['scorecard:a'].watch, null);
});

test('the watch after a go-live counts the calls of published APIs this release answered here; an answer that says no outcome moves no approval rate', async () => {
  release('R1'); release('R2'); const unit = 'product:Gold Card';
  env('live', 'Live', { overrides: { units: { [unit]: { releaseId: 'R2', history: [{ releaseId: 'R1' }, { releaseId: 'R2' }], watch: { releaseId: 'R2', since: minutes(-5), until: minutes(20), autoRollback: false, by: 'ops', alerts: [] } } } } });
  const calls = (id: string, n: number, o: any = {}) => { for (let i = 0; i < n; i++) db('execution').push({ id: `${id}${i}`, environment: 'UAT', targetType: 'operation', lineage: { releaseId: 'R2', releaseEnv: 'Live' }, status: 'SUCCESS', duration: 5, output: { status: 200, body: { outcome: 'Approve' } }, createdAt: new Date(), ...o }); };
  // the release before: 25 runs from the Studio an hour ago, all approved
  calls('before', 25, { environment: 'Live', targetType: 'release', lineage: { releaseId: 'R1' }, output: { outcome: 'Approve' }, createdAt: new Date(minutes(-60)) });
  calls('ok', 12); calls('no', 3, { output: { status: 200, body: { outcome: 'Decline' } } }); calls('mute', 5, { output: { status: 200, body: { limit: 5 } } }); calls('bad', 5, { status: 'FAILED', output: null });
  calls('elsewhere', 3, { lineage: { releaseId: 'R2', releaseEnv: 'Other' } }); calls('pinned', 3, { lineage: { releaseId: 'R2' } }); calls('try', 3, { targetType: 'test' }); calls('ch', 4, { status: 'FAILED', output: null, lineage: { releaseId: 'R2', releaseEnv: 'Live', arm: 'challenger' } });
  await units.checkWatches(); const w = units1()[unit].watch;
  assert.deepEqual([w.last.calls, w.last.told, w.last.errorRate, w.last.approvalRate], [25, 15, 0.2, 0.8]);
  assert.deepEqual(w.alerts.map((a: any) => a.message), ['Error rate 20.0% is over 5.0%']);   // 15 answers are too few to compare
});
test('the lines of an edit are put into the table as it is now, and the answer says when that is not the one they were made from', async () => {
  const line = (id: string, out: number) => ({ id, inputs: [`= ${id}`], outputs: [out] }); const def = { hitPolicy: 'FIRST', inputs: [{ name: 'x' }], outputs: [{ name: 'r' }] };
  rule('tbl', { type: 'DECISION_TABLE', status: 'DRAFT', topicId: null, definition: { ...def, rules: [line('a', 1), line('b', 4)] } }); const at = new Date(get('rule', 'tbl').updatedAt);
  const save = (from: any) => rules.updateRule('tbl', { definition_lines: { from: { inputs: ['x'], outputs: ['r'], lines: 2, ...from }, rest: def, remove: [], put: [{ line: line('a', 2) }] } } as any, P.admin) as Promise<any>;
  const now = await save({ at: at.toISOString() }); assert.equal(now.changedSince, undefined); assert.deepEqual(now.definition.rules.map((r: any) => r.outputs[0]), [2, 4]);
  const late = await save({ at: new Date(+at - 1000).toISOString() }); assert.equal(late.changedSince, true); assert.equal((await save({})).changedSince, undefined);
});
test('two edits of a table at the same moment are both kept; one of the same line is refused', async () => {
  const line = (id: string, out: number) => ({ id, inputs: [`= ${id}`], outputs: [out] }); const def = { hitPolicy: 'FIRST', inputs: [{ name: 'x' }], outputs: [{ name: 'r' }] }; const from = { inputs: ['x'], outputs: ['r'], lines: 2 };
  rule('tbl', { type: 'DECISION_TABLE', status: 'DRAFT', topicId: null, definition: { ...def, rules: [line('a', 1), line('b', 4)] } });
  const save = (id: string, was: number, out: number) => rules.updateRule('tbl', { definition_lines: { from: { ...from, at: get('rule', 'tbl').updatedAt }, put: [{ line: line(id, out), was: line(id, was) }] } } as any, P.admin) as Promise<any>;
  const real = any.rule.update; let first = true;
  any.rule.update = async (a: any) => { if (first) { first = false; const r = get('rule', 'tbl'); r.definition = { ...r.definition, hitPolicy: 'STANDARD', rules: [line('a', 1), line('b', 5), line('c', 6)] }; r.updatedAt = new Date(+new Date(r.updatedAt) + 5); } return real(a); };
  let out: any; try { out = await save('a', 1, 2); } finally { any.rule.update = real; }
  assert.deepEqual(get('rule', 'tbl').definition.rules.map((r: any) => r.outputs[0]), [2, 5, 6]); assert.equal(get('rule', 'tbl').definition.hitPolicy, 'STANDARD'); assert.equal(out.changedSince, true);
  await assert.rejects(save('b', 4, 7), (e: any) => e.code === 'LINES_CHANGED' && e.statusCode === 409); assert.equal(get('rule', 'tbl').definition.rules[1].outputs[0], 5);
});
