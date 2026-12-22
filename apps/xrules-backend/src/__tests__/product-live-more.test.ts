// npx tsx --test src/__tests__/product-live-more.test.ts
// An approved, live product keeps answering, and keeps answering the same, whatever people do to drafts, settings, words, deleted
// and archived items. What would stop it is refused to the person who does it. Reading a product costs little and never fails for want of a copy.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as rules from '../services/rules.service.js';
import * as flows from '../services/flows.service.js';
import * as trash from '../services/trash.service.js';
import * as live from '../platform/product-live.js';
import * as topics from '../platform/topics.js';
import * as words from '../platform/vocabulary.js';
import * as table from '../platform/product-settings.js';
import { journey } from '../platform/journey.js';
import { home } from '../platform/home.js';
import { buildPlan } from '../platform/sim-plan.js';
import { runTopic } from '../platform/topic-run.js';
import { planOrNull } from '../platform/served.js';
import { forgetEnvironments } from '../platform/units.js';

for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
{ const make = prisma.reviewRequest.create as any; Object.assign(prisma.reviewRequest, { create: (a: any) => make({ ...a, data: { status: 'PENDING', ...a.data } }) }); }

let seq = 0;                                                                   // every test has its own ids: the words of a project are remembered for some seconds
const row = (t: string, id: string) => db(t).find(r => r.id === id); const now = () => ({ createdAt: new Date(), updatedAt: new Date(Date.now() + ++seq) });
const T = () => row('topic', 't1');
const calc = (name: string, expr: string) => ({ lines: [{ name, expr }] });
const raises = (code: string, column: string, cell: string) => ({ hitPolicy: 'EVALUATE_ALL', inputs: [{ id: 'i', name: column, type: 'string' }], outputs: [{ id: 'o', name: 'reasons' }], rules: [{ id: 'r', inputs: [cell], outputs: [code], reasons: [code] }] });
const typeOf = (d: any) => (d.lines ? 'FORMULA' : d.source ? 'SCRIPT' : 'DECISION_TABLE');
function rule(id: string, topicId: string | null, definition: any, o: any = {}) { db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: id, type: typeOf(definition), status: 'DRAFT', version: 1, tags: [], definition, createdById: 'cp', locked: false, library: false, topicId, libraryRef: null, reviewState: null, folderId: null, ...now(), ...o }); }
function publish(id: string, definition?: any, version = 1) { const r = row('rule', id); if (definition) Object.assign(r, { definition, type: typeOf(definition) }); Object.assign(r, { status: 'PUBLISHED', version });
  db('ruleVersion').push({ id: `v-${id}-${version}`, ruleId: id, version, status: 'PUBLISHED', definition: structuredClone(r.definition), inputSchema: null, outputSchema: null, ruleVariables: null, createdById: 'cp', ...now() }); }
/** the content of the first version, before anybody called */
const first = (id: string, definition: any) => { Object.assign(row('rule', id), { definition, type: typeOf(definition) }); row('ruleVersion', `v-${id}-1`).definition = structuredClone(definition); };
function flow(id: string, o: any = {}) { const graph = { nodes: [{ id: 'i', type: 'input' }, { id: 'o', type: 'output' }], edges: [{ source: 'i', target: 'o' }] };
  db('flow').push({ id, projectId: 'p1', slug: id, alias: id, name: id, kind: 'DECISION', status: 'PUBLISHED', topicId: 't1', version: 1, graph, inputSchema: null, outputSchema: null, tags: [], locked: false, reviewState: null, ...now(), ...o }); db('flowVersion').push({ id: `fv-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph, ...now() }); }
const reason = (code: string, outcome: string) => db('reasonCode').push({ id: `rc-${code}`, projectId: 'p1', code, text: `Reason ${code}`, outcome, result: null, priority: 1, deletedAt: null, ...now() });
const setting = (id: string, name: string, values: any) => db('productSetting').push({ id, projectId: 'p1', name, values, tunable: false, position: 0, deletedAt: null, ...now() });
const list = (id: string, north: string[]) => db('valueSet').push({ id, projectId: 'p1', name: id, rows: ['B1', 'B2'].map(code => ({ code, label: code })), groups: { North: north }, columns: [], version: 1, deletedAt: null, ...now() });
const word = (o: any = {}) => db('vocabularyTerm').push({ id: 'w', projectId: 'p1', term: 'Branch', path: 'branch', type: 'text', aggregate: null, values: [], unit: null, valueSetId: 'vs', deletedAt: null, ...now(), ...o });
const approval = (on: boolean) => { const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: on }; };
const ask = async (input: any = { score: 100 }, topicId = 't1') => (await runTopic(topicId, input, { serve: true, scorecards: false })).output;
const closed = () => { for (const q of db('reviewRequest')) if (q.targetType === 'topic' && q.status === 'PENDING') q.status = 'APPROVED'; };   // as Approvals closes the request: an open one keeps the product as it was sent
const approve = async () => { await live.approveProduct('t1', ((await gov.submit({ targetType: 'topic', targetId: 't1' }, cp)) as any).id, appr); closed(); };
const changes = async () => (await live.productChanged('t1')).changes;
const stages = (a: string[], b: string[]) => ({ stages: [{ id: 'a', name: 'Policy', items: a }, { id: 'b', name: 'Score', items: b }] });
const refused = (status: number, words: RegExp) => (e: any) => { assert.equal(e.statusCode, status, e.message); assert.match(e.message, words); return true; };
const flowsOf = async () => Object.keys((await planOrNull(T()))!.flows);
let cp: any, appr: any, arch: any, risk: any, boss: any;

beforeEach(() => {
  reset(); forgetEnvironments(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV;
  [cp, appr, arch, risk] = ['cp', 'appr', 'arch', 'risk'].map(x => person(x)); boss = person('boss', 'ADMIN');
  setTeams([['Credit Policy', 'cp'], ['Policy Approver', 'appr'], ['Architecture', 'arch'], ['Risk Modeling', 'risk']].map(([name, m]) => ({ name, members: [m] })));
  approval(true);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', ...stages(['ko'], ['calc']), settings: null, deletedAt: null, approved: { before: '2026-01-01T00:00:00.000Z' }, approvedVersion: 0, ...now() });
  rule('ko', 't1', calc('ko', 'score < 500')); rule('calc', 't1', calc('approved', 'score >= 650')); publish('ko'); publish('calc');
});
const loose = () => Object.assign(T(), { shape: 'questions', stages: null });

// ---------------------------------------------------------------- R15
test('a draft step that is deleted does not stop the product, whenever the copy was made', async () => {
  rule('new', 't1', calc('new', 'score * 2')); T().stages[0].items.push('new'); db('systemSetting').push({ key: 'served-complete:t1', value: {} });
  assert.equal((await ask()).ko, true); await rules.deleteRule('new', boss);
  assert.equal((await ask()).ko, true); assert.deepEqual(await changes(), []);
});
test('a draft step approved with the product: no change while it waits, starts with its own approval, gone without harm', async () => {
  await ask(); for (const id of ['new', 'other']) rule(id, 't1', calc(id, 'score * 2')); await topics.setStages('t1', stages(['ko', 'new', 'other'], ['calc']), cp);
  assert.deepEqual(await changes(), ['Step Policy: new added', 'Step Policy: other added']); await approve(); assert.deepEqual(await changes(), []);
  await rules.deleteRule('other', boss); assert.equal((await ask()).ko, true); assert.deepEqual(await changes(), []);
  publish('new'); assert.equal((await ask()).new, 200); assert.deepEqual(await changes(), []);
  await assert.rejects(rules.deleteRule('new', boss), refused(409, /Gold Card answers callers with "new"/));
});
test('a draft step that left the product does not start there when its new owner publishes it', async () => {
  await ask(); rule('new', 't1', calc('new', '1')); await topics.setStages('t1', stages(['ko', 'new'], ['calc']), cp); await approve();
  await topics.assign({ topicId: null, kind: 'rule', id: 'new' }, boss); publish('new'); assert.equal('new' in (await ask()), false);
  // and coming back it waits like any other rule that is moved in
  await topics.assign({ topicId: 't1', kind: 'rule', id: 'new' }, boss); assert.equal('new' in (await ask()), false); assert.deepEqual(await changes(), ['Step Policy: new added']);
});

// ---------------------------------------------------------------- R16
test('a rule approved with a setting brings the value of its product along, also when the copy holds the setting for another product', async () => {
  rule('scr', 't1', { source: 'return { z: 1 };' }); publish('scr'); T().stages[1].items.push('scr'); setting('s1', 'cut off', { 'Silver Card': 700 }); setting('s2', 'other', { 'Gold Card': 1 });
  assert.equal((await ask()).z, 1);
  await table.save({ projectId: 'p1', rows: [{ id: 's1', name: 'cut off', values: { 'Silver Card': 1, 'Gold Card': 650 } }, { id: 's2', name: 'other', values: { 'Gold Card': 2 } }] }, cp);
  publish('calc', calc('approved', 'score >= cut off of this product + other of this product - 1'), 2);
  assert.deepEqual([(await ask()).approved, (await ask({ score: 650 })).approved], [false, true]);
  // what was approved before is not overwritten, and still waits
  assert.deepEqual(live.keptOf(T())!.values.map(v => [v.name, v.values['Gold Card']]), [['cut off', 650], ['other', 1]]); assert.ok((await changes()).includes('Setting other for Gold Card: 1 → 2'));
});
test('the column of another live product is not brought along: it waits for that product', async () => {
  db('topic').push({ ...structuredClone(T()), id: 't2', name: 'Silver', product: 'Silver Card', stages: [], shape: 'questions', ...now() }); rule('s', 't2', calc('ok', 'score >= cut off of this product')); publish('s');
  setting('s1', 'cut off', { 'Silver Card': 700 }); first('ko', calc('ko', 'score < cut off of this product')); await ask({ score: 1 }, 't2'); await ask({ score: 1, product: 'Silver Card' });
  await table.save({ projectId: 'p1', rows: [{ id: 's1', name: 'cut off', values: { 'Silver Card': 1, 'Gold Card': 650 } }] }, cp); publish('ko', calc('ko', 'score < cut off of this product - 0'), 2);
  assert.equal((await ask()).ko, true); assert.equal((await ask({ score: 100, product: 'Silver Card' })).ko, true); assert.equal((await ask({ score: 100 }, 't2')).ok, false);
});
test('a setting whose name is part of another name is not taken for used', async () => {
  first('calc', calc('approved', 'score >= min score of this product')); setting('s1', 'min score', { 'Gold Card': 650 }); setting('s2', 'score', { 'Silver Card': 1 });
  await ask(); assert.deepEqual(live.keptOf(T())!.values.map(v => v.name), ['min score']);
  await table.save({ projectId: 'p1', rows: [{ id: 's1', name: 'min score', values: { 'Gold Card': 650 } }, { id: 's2', name: 'score', values: { 'Gold Card': 5, 'Silver Card': 1 } }] }, cp); assert.deepEqual(await changes(), []);
});

// ---------------------------------------------------------------- R17
test('what answers callers is not deleted under them: a rule and a flow, also before the first call after the upgrade', async () => {
  flow('f1'); await assert.rejects(rules.deleteRule('ko', boss), refused(409, /"ko".*take it out of the product/)); await assert.rejects(flows.deleteFlow('f1', boss), refused(409, /"f1".*take it out of the product/));
  assert.equal((await ask()).ko, true); assert.deepEqual(await flowsOf(), ['f1']); assert.equal(db('deletedItem').length, 0);
  await topics.setStages('t1', stages([], ['calc']), cp); await assert.rejects(rules.deleteRule('ko', boss), refused(409, /"ko"/));
  await approve(); await rules.deleteRule('ko', boss); assert.equal('ko' in (await ask()), false);
});
test('a rule only the live release of the product holds is not deleted either', async () => {
  await ask(); await topics.setStages('t1', stages([], ['calc']), cp); await approve();
  db('release').push({ id: 'rel', projectId: 'p1', name: 'R1', status: 'PUBLISHED', manifest: { format: 'xrules-unit-release', unit: 'product:Gold Card', content: { topics: [{ id: 't1' }], rules: [{ id: 'ko', key: 'ko', topic: 't1' }], flows: [] } }, ...now() });
  const e = { id: 'e1', projectId: 'p1', slug: 'uat', name: 'UAT', releaseId: null, overrides: { units: { 'product:Gold Card': { releaseId: 'rel' } } } as any, ...now() }; db('environment').push(e);
  await assert.rejects(rules.deleteRule('ko', boss), refused(409, /Release R1 is live and holds "ko"/)); e.overrides = {}; await rules.deleteRule('ko', boss);
});
test('without approval rules and flows are deleted as before', async () => { approval(false); await ask(); await rules.deleteRule('ko', boss); assert.equal('ko' in (await ask()), false); });

// ---------------------------------------------------------------- R20
test('archived the day after the upgrade, before any call: the step goes on until the product is approved without it', async () => {
  loose(); flow('f1'); flow('f2'); await rules.updateRule('ko', { status: 'ARCHIVED' }, cp); await flows.archiveFlow('f1', cp); await flows.updateFlow('f2', { status: 'ARCHIVED' }, cp);
  assert.equal((await ask()).ko, true); assert.deepEqual((await flowsOf()).sort(), ['f1', 'f2']); assert.deepEqual(await changes(), ['ko removed', 'f1 removed', 'f2 removed']);
});
test('a rule that comes back from the archive waits for the product, whichever way it comes back', async () => {
  const ways: Record<string, () => Promise<any>> = { edit: () => rules.updateRule('ko', { status: 'DRAFT' }, cp), discard: () => rules.discardDraft('ko', cp), restore: () => rules.restoreRuleVersion('ko', 1, boss) };
  for (const [way, back] of Object.entries(ways)) for (const steps of [false, true]) {
    Object.assign(T(), { shape: steps ? 'steps' : 'questions', ...stages(['ko'], ['calc']), approved: null }); row('rule', 'ko').status = 'PUBLISHED'; await ask();
    await rules.updateRule('ko', { status: 'ARCHIVED' }, cp); assert.equal((await ask()).ko, true); await approve(); assert.equal('ko' in (await ask()), false);
    await back(); assert.equal('ko' in (await ask()), false, `${way} ${steps}`); assert.equal((await changes()).length, 1, way);
    await approve(); assert.equal((await ask()).ko, true, way);
  }
});
test('a rule archived before the copies existed does not start when it comes back', async () => {
  loose(); row('rule', 'ko').status = 'ARCHIVED'; await rules.updateRule('ko', { status: 'DRAFT' }, cp); assert.equal('ko' in (await ask()), false); assert.deepEqual(await changes(), ['ko added']);
});
test('taken out of the archive again before anybody approved: nothing changed', async () => {
  loose(); await ask(); await rules.updateRule('ko', { status: 'ARCHIVED' }, cp); await rules.updateRule('ko', { status: 'DRAFT' }, cp); assert.equal((await ask()).ko, true); assert.deepEqual(await changes(), []);
});
test('a flow that comes back from the archive waits for the product', async () => {
  for (const [out, back] of [[() => flows.archiveFlow('f1', cp), () => flows.restoreFlow('f1', { status: 'PUBLISHED', topicId: 't1' }, cp)], [() => flows.updateFlow('f1', { status: 'ARCHIVED' }, cp), () => flows.updateFlow('f1', { status: 'DRAFT' }, cp)]]) {
    db('flow').length = 0; db('flowVersion').length = 0; T().approved = null; flow('f1'); assert.deepEqual(await flowsOf(), ['f1']);
    await out(); assert.deepEqual(await flowsOf(), ['f1']); await approve(); assert.deepEqual(await flowsOf(), []);
    await back(); assert.deepEqual(await flowsOf(), []); assert.deepEqual(await changes(), ['f1 added']); await approve(); assert.deepEqual(await flowsOf(), ['f1']);
  }
});
test('a deleted rule or flow with an approved version waits when it is restored into a live product', async () => {
  loose(); flow('f1'); await ask(); await rules.updateRule('ko', { status: 'ARCHIVED' }, cp); await flows.updateFlow('f1', { status: 'ARCHIVED' }, cp); await approve();
  const kept = { rule: { ...structuredClone(row('rule', 'ko')), status: 'PUBLISHED', versions: structuredClone(db('ruleVersion').filter(v => v.ruleId === 'ko')), testCases: [], dependsOn: [], dependedBy: [] }, flow: { ...structuredClone(row('flow', 'f1')), status: 'PUBLISHED', versions: structuredClone(db('flowVersion')) } };
  for (const [kind, s] of Object.entries(kept)) { db(kind).splice(db(kind).findIndex(r => r.id === s.id), 1); await prisma.$transaction([(prisma as any)[`${kind}Version`].deleteMany({ where: { [`${kind}Id`]: s.id } })]);
    const d = await trash.record('ws1', kind, { id: s.id, name: s.id, projectId: 'p1' }, s, cp); Object.assign(row('deletedItem', d.id), { restoredAt: null }); await trash.restore('ws1', `item:${d.id}`, boss); }
  assert.equal(row('rule', 'ko').status, 'PUBLISHED'); assert.equal('ko' in (await ask()), false); assert.deepEqual(await flowsOf(), []); assert.deepEqual(await changes(), ['ko added', 'f1 added']);
});

// ---------------------------------------------------------------- R19
const branch = { B1: { branch: 'B1' }, B2: { branch: 'B2' } }; const both = async () => [(await ask(branch.B1)).outcome, (await ask(branch.B2)).outcome];
test('a word edited before the first call after the upgrade waits for the product, however it is edited', async () => {
  const edits: Record<string, () => Promise<any>> = {
    list: () => words.upsertTerm({ id: 'w', projectId: 'p1', term: 'Branch', path: 'branch', valueSetId: 'vs2' }, arch),
    import: () => words.bulkTerms({ projectId: 'p1', terms: [{ term: 'Branch', path: 'branch', valueSetId: 'vs2' }] }, arch),
    removed: () => words.deleteTerm('w', arch),
  };
  first('calc', raises('M1', 'branch', 'GROUP: North')); reason('M1', 'Decline'); word();
  for (const [name, edit] of Object.entries(edits)) { T().approved = null; Object.assign(row('vocabularyTerm', 'w'), { valueSetId: 'vs', deletedAt: null }); db('valueSet').length = 0; list('vs', ['B1']); list('vs2', ['B2']); await edit(); assert.deepEqual(await both(), ['Decline', 'Approve'], name); assert.equal((await changes()).length, 1, name); }
});
test('a value or a word added while a rule is written waits as well', async () => {
  first('calc', raises('M1', 'branch', 'GROUP: North')); reason('M1', 'Decline'); word(); list('vs', ['B1']);
  await words.addValue({ projectId: 'p1', path: 'branch', value: 'B9' }, cp); assert.equal(live.keptOf(T())!.lists.sets.vs.rows.length, 2);
  T().approved = null; await words.ensureTerms({ projectId: 'p1', fields: [{ path: 'score', type: 'text' }] }, cp); assert.deepEqual(live.keptOf(T())!.lists.words.map(w => w.path), ['branch']);
});

// ---------------------------------------------------------------- what a flow or a script of the product calls
test('a rule called from a script step reads the reasons, lists and word types approved with the product', async () => {
  const p = `called-${++seq}`; db('project').push({ ...row('project', 'p1'), id: p, slug: p }); for (const t of ['rule', 'topic']) for (const r of db(t)) r.projectId = p;
  const at = { projectId: p }; rule('shared', null, raises('M1', 'branch', 'GROUP: North'), at); publish('shared'); rule('num', null, calc('n', 'IF(code = "007", 1, 0)'), at); publish('num');
  first('ko', { source: 'const a = await DR.solve("shared", input); const b = await DR.solve("num", input); return { raised: (a.reasons || []).length, n: b.n }' }); word(at); list('vs', ['B1']); word({ id: 'w2', term: 'Code', path: 'code', valueSetId: null }); reason('M1', 'Refer');
  for (const t of ['vocabularyTerm', 'valueSet', 'reasonCode']) for (const r of db(t)) r.projectId = p;
  const get = async () => { const o = await ask({ branch: 'B1', code: '007', score: 1 }); return [o.raised, o.n]; };
  const before = await get(); assert.equal(before[0], 1); await live.keepLive(p); row('valueSet', 'vs').groups = { North: [] }; row('vocabularyTerm', 'w2').type = 'number'; assert.deepEqual(await get(), before);
});
test('a shared rule approved later may raise a new reason: it keeps its own outcome', async () => {
  rule('shared', null, raises('M1', 'branch', 'B1')); publish('shared'); first('ko', { source: 'return await DR.solve("shared", input)' }); reason('M1', 'Refer');
  assert.equal((await ask({ branch: 'B1' })).outcome, 'Refer'); reason('M2', 'Refer'); publish('shared', raises('M2', 'branch', 'B1'), 2);
  assert.deepEqual([(await ask({ branch: 'B1' })).reason, (await ask({ branch: 'B1' })).outcome], ['M2', 'Refer']);
});

// ---------------------------------------------------------------- R12 and the right on scorecards
test('a scorecard kept as a library calculation is restored, and made, with the right in Models', async () => {
  const contract = { 'x-contract': { code: 'PD' } }; const s = { id: 'pd', projectId: 'p1', slug: 'pd', name: 'pd', type: 'FORMULA', status: 'DRAFT', version: 1, tags: [], definition: calc('pd', '1'), createdById: 'risk', library: true, topicId: null, outputSchema: contract, versions: [], testCases: [], dependsOn: [], dependedBy: [] };
  const d = await trash.record('ws1', 'rule', { id: 'pd', name: 'pd', projectId: 'p1' }, s, risk); Object.assign(row('deletedItem', d.id), { restoredAt: null });
  await assert.rejects(trash.restore('ws1', `item:${d.id}`, cp), refused(403, /cannot edit in/)); await trash.restore('ws1', `item:${d.id}`, risk); assert.ok(row('rule', 'pd'));
  rule('plain', null, calc('x', '1'), { library: true }); await rules.updateRule('plain', { description: 'x' }, cp); await assert.rejects(rules.updateRule('plain', { output_schema: contract }, cp), refused(403, /cannot edit in/));
});

// ---------------------------------------------------------------- R22
test('the live side of a simulation runs the approved name, settings and steps', async () => {
  first('calc', calc('approved', 'score >= min score of this product')); setting('s1', 'min score', { 'Gold Card': 650 }); await ask();
  await topics.update('t1', { product: 'Gold Plus', settings: { noReason: { outcome: 'VIP' } } }, cp); await topics.setStages('t1', stages([], ['calc']), cp);
  const side = async (plan?: any) => { const { plan: p, why } = await buildPlan(T(), {}, [{ score: 1 }], plan); assert.equal(why, undefined); return [p.product, p.topic.noReason.outcome, p.steps.map((s: any) => `${s.kind} ${s.name}`)]; };
  assert.deepEqual(await side((await planOrNull(T()))!), ['Gold Card', 'Approve', ['calc ko', 'calc calc']]); assert.deepEqual(await side(), ['Gold Plus', 'VIP', ['calc calc']]);
});

// ---------------------------------------------------------------- the trace
test('the trace of a step carries its warnings, the answer does not', async () => {
  first('calc', { lines: [{ name: 'side', expr: 'ASSIGN("test", id, "A", 50, "B", 50)' }] });
  const r = await runTopic('t1', { score: 1, id: 'x', Split: { test: 'Z' } }, { serve: true, scorecards: false }); const s = r.trace.find((x: any) => x.name === 'calc');
  assert.equal(s.warnings?.length, 1); assert.match(s.warnings[0].message, /Z/); assert.equal('_warnings' in r.output, false); assert.equal('warnings' in r.trace.find((x: any) => x.name === 'ko'), false);
});

// ---------------------------------------------------------------- R27
test('when the copy cannot be written the product is still shown; an edit is refused', async () => {
  const write = prisma.topic.updateMany; Object.assign(prisma.topic, { updateMany: async () => { throw new Error('read only'); } });
  try {
    assert.equal((await ask()).ko, true); await assert.rejects(topics.setStages('t1', stages([], ['calc']), cp), refused(409, /could not be kept/));
    assert.deepEqual((await topics.get('t1', cp)).approval.changes, []); assert.equal((await journey('t1', cp)).topicId, 't1');
    T().stages = stages([], ['calc']).stages; await assert.rejects(gov.submit({ targetType: 'topic', targetId: 't1' }, cp), (e: any) => e.statusCode < 500);
  } finally { Object.assign(prisma.topic, { updateMany: write }); }
});

// ---------------------------------------------------------------- R25
test('looking at a product or at home does not read the copies of the other products again', async () => {
  const big = Array.from({ length: 2000 }, (_, i) => ({ code: `B${i}`, label: `Branch ${i}` }));
  first('calc', calc('approved', 'IF(branch = "B1", 1, 0)')); word(); list('vs', ['B1']); row('valueSet', 'vs').rows = big;
  for (let i = 2; i <= 6; i++) { db('topic').push({ ...structuredClone(T()), id: `t${i}`, name: `T${i}`, product: `P${i}`, shape: 'questions', stages: null, ...now() }); rule(`r${i}`, `t${i}`, calc('x', 'IF(branch = "B1", 1, 0)')); publish(`r${i}`); await ask({ branch: 'B1' }, `t${i}`); }
  await ask(); await topics.get('t1', cp);
  let copies = 0; const real = { findMany: prisma.topic.findMany, findFirst: prisma.topic.findFirst, findUnique: prisma.topic.findUnique } as any;
  for (const k of Object.keys(real)) (prisma.topic as any)[k] = async (a: any) => { const r = await real[k](a); if (!a.select || a.select.approved) copies += [r].flat().filter((x: any) => x?.approved?.items).length; return r; };
  const count = async (f: () => Promise<any>) => { copies = 0; await f(); return copies; };
  try {
    assert.ok(await count(() => topics.get('t1', cp)) <= 1); assert.ok(await count(() => journey('t1', cp)) <= 1); assert.equal(await count(() => home(cp)), 0);
    // an approval elsewhere is seen: that copy is read once
    await changeOther(); assert.equal(await count(() => topics.get('t1', cp)), 2); assert.equal(await count(() => topics.get('t1', cp)), 1);
  } finally { Object.assign(prisma.topic, real); }
});
const changeOther = () => live.holdIn('t3', 'x');
