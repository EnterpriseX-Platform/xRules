// npx tsx --test src/__tests__/changes-wait.test.ts
// What callers get changes with an approval only: another library version in a step, the words and segments of a scorecard,
// the offers of an offer set and the input names of an imported model.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as cards from '../platform/scorecards.js';
import * as adaptive from '../platform/adaptive.js';
import * as library from '../platform/library.js';
import * as ml from '../platform/ml.js';
import { runTopic } from '../platform/topic-run.js';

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

for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
const ask = (input: any = { a: 1 }) => runTopic('t1', input, { serve: true }).then((r: any) => r.output, e => assert.fail(e));
const passing = (type: string, id: string) => db('testCase').push({ id: `c-${id}`, projectId: 'p1', name: 'c', targetType: type, targetId: id, ...(type === 'rule' && { ruleId: id }), lastStatus: 'PASS', input: {}, expectations: [], deletedAt: null, ...at() });
const free = () => settings({ requireApproval: false, access: { ...get('workspace', 'ws1').settings.access, enabled: false } });
const step = () => { for (const [id, version, expr, o] of [['item', 2, '2', { library: true, topicId: null, libraryRef: null }], ['step', 1, '1', { library: false, topicId: 't1', libraryRef: { itemId: 'item', pin: 1, version: 1, mode: 'use', diff: {} } }]] as any) db('rule').push({ id, projectId: 'p1', slug: id, name: id, alias: null, type: 'FORMULA', status: 'PUBLISHED', version, tags: [], definition: calc(expr), inputSchema: null, outputSchema: null, ruleVariables: null, createdById: 'x', locked: false, reviewState: null, ...at(), ...o });
  for (const [ruleId, version, x] of [['item', 1, '1'], ['item', 2, '2'], ['step', 1, '1']] as any) db('ruleVersion').push({ id: `${ruleId}${version}`, ruleId, version, status: 'PUBLISHED', definition: calc(x), ...(ruleId === 'step' && { changeStats: { libraryRef: { itemId: 'item', pin: 1, version: 1, mode: 'use', diff: {} } } }), createdById: 'x', ...at() }); };

// ---------------------------------------------------------------- the library
for (const [how, take] of [['the version is chosen', () => library.setRef('step', { pin: 2 }, P.cp)], ['the newest version is taken', () => library.takeNew('step', { force: true }, P.cp)]] as const)
  test(`${how} in a live step: it waits for approval, then callers get it`, async () => {
    step(); passing('rule', 'step'); await take(); assert.equal((await ask()).points, 1); assert.deepEqual([get('rule', 'step').status, get('rule', 'step').definition, get('rule', 'step').libraryRef.pin], ['DRAFT', calc('2'), 2]);
    const q = await gov.submit({ targetType: 'rule', targetId: 'step' }, P.cp); await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.equal((await ask()).points, 2);
  });
test('taking a version says that it waits; without approval in the organization it is live at once', async () => {
  step(); assert.equal((await library.takeNew('step', { force: true }, P.cp) as any).waits, true);
  db('rule').length = db('ruleVersion').length = 0; step(); free(); assert.equal((await library.takeNew('step', { force: true }, P.cp) as any).waits, false); assert.equal((await ask()).points, 2);
});
test('following the newest version, with the same lines as now, is no change to approve', async () => {
  step(); db('ruleVersion').splice(db('ruleVersion').findIndex(v => v.id === 'item2'), 1); assert.equal((await library.setRef('step', { pin: 'latest' }, P.cp) as any).waits, undefined); assert.equal(get('rule', 'step').status, 'PUBLISHED');
});
test('a product takes another version of a scorecard: it waits too', async () => {
  step(); get('rule', 'item').outputSchema = { 'x-contract': contract }; const r: any = await cards.adopt('item', { topicId: 't1', version: 2, force: true }, P.cp); assert.deepEqual([r.adopted, r.waits], [true, true]); assert.equal((await ask()).points, 1);
});

// ---------------------------------------------------------------- the contract of a scorecard
test('the words and segments of a scorecard change with a version, not at once', async () => {
  card(); get('rule', 'card').outputSchema = { 'x-contract': { ...contract, segments: [] } }; const code = contract.code; const scored = (v?: string) => cards.score(code, v, { score: 700 }, { workspaceId: 'ws1' });
  const before = await scored(); assert.equal(before.score, 700);
  const seen: any = await cards.update('card', { definition: { lines: [{ name: 'points', expr: 'score' }, { name: 'other', expr: '1' }] }, outputs: { score: 'other' }, segments: [{ when: 'score > 1', label: 'High', version: 1 }] }, P.all);
  assert.equal(seen.draftChanged, true); assert.deepEqual(await scored(), before); assert.equal((await cards.score('card', 'draft', { score: 700 }, { user: P.risk })).score, 1);
  await cards.newVersion('card', {}, P.risk); const [q] = open('scorecard_version'); assert.deepEqual(await scored(), before);
  assert.deepEqual([q.snapshot.contract.outputs, q.snapshot.contract.segments.length, q.snapshot.liveContract], [{ score: 'other' }, 1, { outputs: contract.outputs, segments: [] }]);
  await gov.signOff(q.id, undefined, P.mv); await gov.decide(q.id, 'APPROVED', undefined, P.pa); const now = await scored(); assert.deepEqual([now.segment, now.version, now.score], ['High', 1, 700]);   // the segment runs version 1, with the words of version 1
  assert.equal((await scored('1')).segment, null); assert.equal((await cards.get('card', P.risk)).draftChanged, false);
});

// ---------------------------------------------------------------- offers and input names
const offers = () => { db('model').push({ id: 'set', projectId: 'p1', name: 'Card offers', type: 'ML', slug: 'set', status: 'ACTIVE', config: { kind: 'nbo', offers: [{ code: 'A', value: 5 }], topN: 1, keyPath: 'customerId', contact: {} }, metadata: {}, createdById: 'x', ...at() }); };
const used = () => { db('rule').push({ id: 'nb', projectId: 'p1', slug: 'nb', name: 'Offer', type: 'NEXT_BEST_OFFER', status: 'PUBLISHED', version: 1, tags: [], definition: { setId: 'set' }, topicId: null, libraryRef: null, library: false, createdById: 'x', ...at() }); db('ruleVersion').push({ id: 'nb1', ruleId: 'nb', version: 1, status: 'PUBLISHED', definition: { setId: 'set' }, ...at() }); };
const best = async () => (await adaptive.decide('set', { customerId: 'c' }, { record: false })).offers.map((o: any) => o.offer);
const B = { offers: [{ code: 'B', value: 9 }] as any };
test('the offers of a set that callers get change when somebody else approves', async () => {
  offers(); used(); const s: any = await adaptive.updateSet('set', B, P.risk); assert.deepEqual(await best(), ['A']); assert.deepEqual([s.offers[0].code, s.waiting.change.offers[0].code], ['A', 'B']);
  const [q] = open('model_change'); assert.deepEqual([q.id, q.submittedBy], [s.waiting.reviewId, 'risk@x']); await refused(gov.decide(q.id, 'APPROVED', undefined, P.risk), /not an approver/);
  await gov.signOff(q.id, undefined, P.mv); await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.deepEqual(await best(), ['B']); assert.equal((await adaptive.getSet('set', P.risk) as any).waiting, null);
});
test('sent back, the offers stay; a second change takes the place of the first; a set that changed since is not overwritten', async () => {
  offers(); used(); await adaptive.updateSet('set', B, P.risk); const [first] = open('model_change'); await adaptive.updateSet('set', { topN: 2 }, P.risk); assert.deepEqual([get('reviewRequest', first.id).status, open('model_change').length], ['WITHDRAWN', 1]);
  const [q] = open('model_change'); await gov.decide(q.id, 'REJECTED', 'no', P.pa); assert.equal(get('model', 'set').config.topN, 1);
  await adaptive.updateSet('set', B, P.risk); const [r] = open('model_change'); await gov.signOff(r.id, undefined, P.mv); get('model', 'set').config = { ...get('model', 'set').config, offers: [{ code: 'C', value: 1 }] };
  await refused(gov.decide(r.id, 'APPROVED', undefined, P.pa), /changed after this approval was asked for/, 409); assert.deepEqual(await best(), ['C']);
});
test('a set nobody uses yet, a new name, and an organization without approval change at once', async () => {
  offers(); await adaptive.updateSet('set', B, P.risk); assert.deepEqual(await best(), ['B']);
  used(); await adaptive.updateSet('set', { name: 'Offers of the month' }, P.risk); assert.equal(get('model', 'set').name, 'Offers of the month'); assert.equal(open('model_change').length, 0);
  free(); await adaptive.updateSet('set', { offers: [{ code: 'D', value: 1 }] as any }, P.risk); assert.deepEqual(await best(), ['D']);
});
test('the names a live model reads its input by wait too', async () => {
  trained(); Object.assign(get('modelVersion', 'v1'), { status: 'PUBLISHED' }); const r: any = await ml.setInputMap('m1', { age: 'Applicant.Age' }, P.risk); assert.deepEqual([r.inputMap, r.waiting], [{}, { age: 'Applicant.Age' }]); assert.equal(get('model', 'm1').config.inputMap, undefined);
  const [q] = open('model_change'); await gov.signOff(q.id, undefined, P.mv); await gov.decide(q.id, 'APPROVED', undefined, P.pa); assert.deepEqual(get('model', 'm1').config, { gate: { metric: 'auc', min: 0.6 }, inputMap: { age: 'Applicant.Age' } });
});

test('choosing another version says whether it waits, so the Studio can say it too', async () => { step(); assert.equal((await library.setRef('step', { pin: 2 }, P.cp) as any).waits, true); });
