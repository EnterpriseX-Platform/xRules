// npx tsx --test src/__tests__/read-with-approval.test.ts
// What an approved rule reads is approved with it: a live product that calls a shared rule (from a script, a rule flow or a flow, also one of
// another project) gives the answer its approvers saw, whatever is edited afterwards, until something is approved.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as live from '../platform/product-live.js';
import * as lists from '../platform/value-sets.js';
import * as reasons from '../platform/reasons.js';
import * as words from '../platform/vocabulary.js';
import * as table from '../platform/product-settings.js';
import * as ops from '../platform/ops.js';
import * as exp from '../platform/experiments.js';
import * as topics from '../platform/topics.js';
import { notApprovedYet } from '../platform/units.js';
import { runTopic } from '../platform/topic-run.js';
import { inMode, keepWhatRuns } from '../platform/served.js';
import { recordDecision } from '../platform/decision-record.js';
import { executeRule } from '../services/execute.service.js';
import { journey } from '../platform/journey.js';
import { invalidateGateway, routes } from '../platform/gateway-flow.js';

for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
{ const make = prisma.reviewRequest.create as any; Object.assign(prisma.reviewRequest, { create: (a: any) => make({ ...a, data: { status: 'PENDING', ...a.data } }) }); }
{ const make = prisma.ruleVersion.create as any; Object.assign(prisma.ruleVersion, { create: (a: any) => make({ ...a, data: { createdAt: new Date(), ...a.data } }) }); }
// as the database does: an edited row says when
for (const t of ['reasonCode', 'vocabularyTerm', 'valueSet', 'productSetting']) { const real = (prisma as any)[t].update; Object.assign((prisma as any)[t], { update: (a: any) => real({ ...a, data: { ...a.data, updatedAt: new Date() } }) }); }

const wait = () => new Promise(r => setTimeout(r, 3));                         // an approval and an edit are never in the same millisecond
const row = (t: string, id: string) => db(t).find(r => r.id === id);
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const T = () => row('topic', 't1');
const typeOf = (d: any) => (d.graph ? 'RULE_FLOW' : d.lines ? 'FORMULA' : d.source ? 'SCRIPT' : 'DECISION_TABLE');
/** One line that raises a reason when the cells hold. */
const raises = (code: string, ...cells: [string, string][]) => ({ hitPolicy: 'EVALUATE_ALL', inputs: cells.map(([name], i) => ({ id: `i${i}`, name, type: 'string' })), outputs: [{ id: 'o', name: 'hit' }], rules: [{ id: 'r', inputs: cells.map(c => c[1]), outputs: ['yes'], reasons: [code] }] });
const calc = (name: string, expr: string) => ({ lines: [{ name, expr }] });
function rule(id: string, topicId: string | null, definition: any, o: any = {}) { db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: id, type: typeOf(definition), status: 'DRAFT', version: 0, tags: [], definition, createdById: 'boss', locked: false, library: false, topicId, libraryRef: null, reviewState: null, folderId: null, ...at(), ...o }); }
/** The next version of a rule, approved now. */
async function publish(id: string, definition?: any) { await wait(); const r = row('rule', id); if (definition) Object.assign(r, { definition, type: typeOf(definition) }); Object.assign(r, { status: 'PUBLISHED', version: r.version + 1 });
  db('ruleVersion').push({ id: `v-${id}-${r.version}`, ruleId: id, version: r.version, status: 'PUBLISHED', definition: structuredClone(r.definition), inputSchema: null, outputSchema: null, ruleVariables: null, changeStats: null, reads: null, readsAt: null, createdById: 'boss', ...at() }); await wait(); }
const reason = (code: string, outcome: string, projectId = 'p1') => reasons.save({ projectId, code, text: `Reason ${code}`, outcome, priority: 1 } as any, boss);
const word = (term: string, o: any = {}) => words.upsertTerm({ projectId: 'p1', term, path: term, type: 'text', ...o }, boss);
const list = (name: string, north: string[], o: any = {}) => lists.saveSet({ projectId: 'p1', name, rows: ['B1', 'B2'].map(code => ({ code, label: code })), groups: { North: north }, columns: [], ...o }, boss);
const settings = async (rows: Record<string, any>, projectId = 'p1') => { await table.save({ projectId, rows: Object.entries(rows).map(([name, values]) => ({ id: db('productSetting').find(r => r.name === name && r.projectId === projectId && !r.deletedAt)?.id, name, values })), removed: db('productSetting').filter(r => r.projectId === projectId && !(r.name in rows)).map(r => r.id) }, boss); await wait(); };
const call = async (input: any = { branch: 'B1' }, o: any = {}) => (await runTopic('t1', input, { serve: true, scorecards: false, ...o })).output;
const outcome = async (input?: any) => { const o = await call(input); return [o.outcome, o.reason]; };
const closed = () => { for (const q of db('reviewRequest')) if (q.targetType === 'topic' && q.status === 'PENDING') q.status = 'APPROVED'; };   // as Approvals closes the request: an open one keeps the product as it was sent
const approve = async () => { await wait(); await live.approveProduct('t1', ((await gov.submit({ targetType: 'topic', targetId: 't1' }, boss)) as any).id, person2); closed(); await wait(); };
const CALL = { source: 'return await DR.solve("shared", input);' };
const stops = (words: RegExp) => (e: any) => { assert.equal(e.code, 'STEP_FAILED', e.message); assert.match(e.message, words); return true; };
const SERVER = { userId: '__system__', email: 'system@xrules', tenantId: '*', roles: ['OWNER'] } as any;
let boss: any, person2: any;

beforeEach(async () => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV; exp.forget(); invalidateGateway(); boss = person('boss', 'ADMIN'); person2 = person('second', 'ADMIN', { canApprove: true });
  setTeams([]); const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: true };
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...at() });
  await reason('M1', 'Decline'); await word('branch'); rule('step', 't1', CALL); await publish('step'); rule('shared', null, raises('M1', ['branch', '= B1'])); await publish('shared');
});

// ---------------------------------------------------------------- V1: a rule approved later runs with the lists and counted words it needs
const newList = async () => { const s: any = await list('Branches', ['B1']); const w = db('vocabularyTerm').find(t => t.term === 'branch'); await words.upsertTerm({ ...w, valueSetId: s.id }, boss); return s; };
const GRAPH = { nodes: [{ id: 'i', type: 'input' }, { id: 'c', type: 'ruleCall', data: { ruleSlug: 'shared', outputAs: 'out' } }, { id: 'o', type: 'output', data: { pick: 'out' } }], edges: [{ source: 'i', target: 'c' }, { source: 'c', target: 'o' }] };
const callers: Record<string, () => Promise<any>> = {
  script: async () => {},
  'rule flow': () => publish('step', { graph: GRAPH }),
  flow: async () => { row('rule', 'step').status = 'ARCHIVED'; T().approved = null; const graph = GRAPH;
    db('flow').push({ id: 'f1', projectId: 'p1', slug: 'f1', alias: 'f1', name: 'f1', kind: 'DECISION', status: 'PUBLISHED', topicId: 't1', version: 1, graph, inputSchema: null, outputSchema: null, tags: [], locked: false, reviewState: null, ...at() }); db('flowVersion').push({ id: 'fv1', flowId: 'f1', version: 1, status: 'PUBLISHED', graph, ...at() }); },
};
for (const [from, set] of Object.entries(callers)) test(`a shared rule approved with a new list, called from a ${from}: the group is known`, async () => {
  await set(); assert.deepEqual(await outcome(), ['Decline', 'M1']);
  await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); assert.deepEqual(await outcome(), ['Decline', 'M1']); assert.deepEqual(await outcome({ branch: 'B2' }), ['Approve', null]);
});
test('a shared rule approved with a new counted word counts', async () => {
  await call(); await word('open loans', { path: 'open_loans', aggregate: { fn: 'count', list: 'loans[]', where: [{ field: 'loans[].open', cell: '= yes' }] } });
  await publish('shared', raises('M1', ['@open_loans', '> 0'])); assert.deepEqual(await outcome({ loans: [{ open: 'yes' }] }), ['Decline', 'M1']); assert.deepEqual(await outcome({ loans: [{ open: 'no' }] }), ['Approve', null]);
});
test('a group added to a list the product already holds is known to the rule that was approved with it', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); await call();
  await list('Branches', ['B1'], { id: s.id, groups: { North: ['B1'], South: ['B2'] } }); await publish('shared', raises('M1', ['branch', 'GROUP: South']));
  assert.deepEqual([await outcome(), await outcome({ branch: 'B2' })], [['Approve', null], ['Decline', 'M1']]);
});
test('a step of the product itself, approved with a new list, brings it along', async () => {
  rule('own', 't1', raises('M1', ['branch', '= B1'])); await publish('own'); row('rule', 'step').status = 'ARCHIVED'; await call();
  await newList(); await publish('own', raises('M1', ['branch', 'GROUP: North'])); assert.deepEqual([await outcome(), await outcome({ branch: 'B2' })], [['Decline', 'M1'], ['Approve', null]]);
});

// ---------------------------------------------------------------- V1: what is not held stops the run
test('a condition on a group or a counted word nobody holds stops a served run; the Studio shows no match', async () => {
  for (const [cells, words] of [[['branch', 'GROUP: West'], /The group "West"/], [['@lost', '> 0'], /The data field "lost"/], [['amount', '> @lost * 2'], /The data field "lost"/]] as [[string, string], RegExp][]) {
    await publish('shared', raises('M1', cells)); await assert.rejects(call({ branch: 'B1', amount: 5 }), stops(words)); assert.equal((await runTopic('t1', { branch: 'B1', amount: 5 })).output.outcome, 'Approve');
  }
});
test('a line that is decided before it gets to the missing group still answers', async () => {
  await publish('shared', raises('M1', ['age', '< 18'], ['branch', 'GROUP: West'])); assert.deepEqual(await outcome({ branch: 'B1', age: 30 }), ['Approve', null]); await assert.rejects(call({ branch: 'B1', age: 3 }), stops(/West/));
});

// ---------------------------------------------------------------- V2: an edit after the approval changes nothing for callers
test('a reason edited after the shared rule was approved keeps its outcome', async () => {
  await call(); const m2: any = await reason('M2', 'Decline'); await publish('shared', raises('M2', ['branch', '= B1']));
  const change = () => reasons.save({ projectId: 'p1', id: m2.id, code: 'M2', text: 'x', outcome: 'Approve', priority: 1 } as any, boss);
  await change(); assert.deepEqual(await outcome(), ['Decline', 'M2']); assert.equal((await call()).reasonText, 'Reason M2');
  await approve(); assert.deepEqual(await outcome(), ['Approve', 'M2']);       // the product was approved with the edit
});
test('a setting edited or removed after the shared rule was approved keeps its value', async () => {
  await call(); await settings({ 'cut off': { 'Gold Card': 650 } }); await publish('shared', raises('M1', ['score', '< cut off of this product'])); const ask = () => outcome({ score: 600, product: 'Gold Card' });
  assert.deepEqual(await ask(), ['Decline', 'M1']); await settings({ 'cut off': { 'Gold Card': 500 } }); assert.deepEqual(await ask(), ['Decline', 'M1']);
  await settings({}); assert.deepEqual(await ask(), ['Decline', 'M1']);
});
test('a word added while another rule is written does not change how the shared rule reads its input', async () => {
  await publish('shared', calc('n', 'IF(TEXT(code) = "007", 1, 0)')); await publish('step', { source: 'const a = await DR.solve("shared", input); return { n: a.n }' }); const n = async () => (await call({ code: '007' })).n;
  assert.equal(await n(), 1); await words.ensureTerms({ projectId: 'p1', fields: [{ path: 'code', type: 'number' }] }, boss); await wait(); assert.equal(await n(), 1);
});
test('a rule of another project keeps the list, the settings and the reasons it was approved with there', async () => {
  const s: any = await list('Branches', ['B1'], { projectId: 'p2' }); await words.upsertTerm({ projectId: 'p2', term: 'branch', path: 'branch', type: 'text', valueSetId: s.id } as any, boss); await reason('X1', 'Refer', 'p2'); await settings({ floor: { 'Gold Card': 10 } }, 'p2');
  rule('far', null, raises('X1', ['branch', 'GROUP: North'], ['age', '> floor of this product']), { projectId: 'p2' }); await publish('far');
  await publish('step', { source: 'const a = await DR.solve("far", { ...input, product: "Gold Card" }); return { raised: a.reasons.length, was: a.outcome }' }); const ask = async () => { const o = await call({ branch: 'B1', age: 20 }); return [o.raised, o.was]; };
  await wait(); await list('Branches', [], { projectId: 'p2', id: s.id }); assert.deepEqual(await ask(), [1, 'Refer']);
  await settings({ floor: { 'Gold Card': 99 } }, 'p2'); await reasons.save({ projectId: 'p2', id: db('reasonCode').find(r => r.code === 'X1').id, code: 'X1', text: 'x', outcome: 'Approve', priority: 1 } as any, boss); assert.deepEqual(await ask(), [1, 'Refer']);
  // approved again there without a change in the rule: what it reads now is approved
  await live.readAgain(['far', 'step', 'gone']); assert.deepEqual(await ask(), [0, 'Approve']);
});
test('an edit of a list the product holds goes live with the approval of the product, not with the one of a rule it calls', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); await call(); const b2 = () => outcome({ branch: 'B2' });
  await list('Branches', ['B1', 'B2'], { id: s.id }); await wait(); assert.deepEqual(await b2(), ['Approve', null]);
  await publish('shared', raises('M1', ['branch', 'GROUP: North'], ['age', '-'])); assert.deepEqual(await b2(), ['Approve', null]); await approve(); assert.deepEqual(await b2(), ['Decline', 'M1']);
  await list('Branches', ['B1'], { id: s.id }); await wait(); assert.deepEqual(await b2(), ['Decline', 'M1']); await approve(); assert.deepEqual(await b2(), ['Approve', null]);
});

// ---------------------------------------------------------------- V7
test('a setting the copy holds for another product only: the called rule brings the value of this one', async () => {
  await settings({ 'cut off': { 'Silver Card': 700 } }); await approve(); await settings({ 'cut off': { 'Silver Card': 1, 'Gold Card': 650 } });
  assert.deepEqual(live.keptOf(T())!.values.map(v => v.values), [{ 'Silver Card': 700 }]);
  await publish('shared', raises('M1', ['score', '< cut off of this product'])); const ask = (score: number, product = 'Gold Card') => outcome({ score, product });
  assert.deepEqual([await ask(600), await ask(650)], [['Decline', 'M1'], ['Approve', null]]); assert.deepEqual(await ask(600, 'Silver Card'), ['Decline', 'M1']);   // 700, as approved
});

// ---------------------------------------------------------------- the upgrade, and approval switched off and on
test('a version approved before this was kept: kept at the first call, or right before the first edit', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); const v = () => row('ruleVersion', 'v-shared-2'); assert.equal(v().readsAt, null);
  await call(); assert.notEqual(v().readsAt, null); assert.deepEqual(v().reads.lists.sets[s.id].groups, { North: ['B1'] }); Object.assign(v(), { reads: null, readsAt: null });
  await list('Branches', [], { id: s.id }); assert.deepEqual(v().reads.lists.sets[s.id].groups, { North: ['B1'] }); assert.deepEqual(await outcome(), ['Decline', 'M1']);
});
test('edits from before the upgrade still wait for the product, also where the shared rule was approved after it', async () => {
  const s = await newList(); await approve(); await publish('shared', raises('M1', ['branch', 'GROUP: North'], ['age', '-']));
  Object.assign(row('valueSet', s.id), { groups: { North: [] }, updatedAt: new Date() }); assert.equal(row('ruleVersion', 'v-shared-2').readsAt, null); assert.deepEqual(await outcome(), ['Decline', 'M1']);
});
test('edits made while approval was off are live, and stay so when it is switched on again', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); await call(); const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: false };
  await list('Branches', [], { id: s.id }); assert.deepEqual(await outcome(), ['Approve', null]); w.settings = { ...w.settings, requireApproval: true }; assert.deepEqual(await outcome(), ['Approve', null]);
});
test('what a version reads cannot be written: the call is answered, an edit is refused', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); const real = prisma.ruleVersion.updateMany; Object.assign(prisma.ruleVersion, { updateMany: async () => { throw new Error('read only'); } });
  try { assert.deepEqual(await outcome(), ['Decline', 'M1']); await assert.rejects(list('Branches', [], { id: s.id })); assert.deepEqual(row('valueSet', s.id).groups, { North: ['B1'] }); } finally { Object.assign(prisma.ruleVersion, { updateMany: real }); }
});

// ---------------------------------------------------------------- approved through the inbox: exactly what was asked for goes live
/** Ask for the approval of a rule. The test cases of a rule are another subject. */
const askRule = async (id: string, definition?: any) => { process.env.XRULES_TEST_GATE = 'off'; await wait(); if (definition) Object.assign(row('rule', id), { definition, type: typeOf(definition), status: 'DRAFT' }); return gov.submit({ targetType: 'rule', targetId: id }, boss) as Promise<any>; };
const yes = async (r: any) => { await wait(); const out = await gov.decide(r.id, 'APPROVED', undefined, person2); await wait(); return out; };
const approveRule = async (id: string, definition?: any) => { const r = await askRule(id, definition); await yes(r); return r; };
const waiting = async () => (await live.productChanged('t1')).changes;

test('approving a shared rule leaves a waiting edit of a list or a reason of the product waiting', async () => {
  const s = await newList(); await approveRule('shared', raises('M1', ['branch', 'GROUP: North'])); await approve(); const b2 = () => outcome({ branch: 'B2' }); assert.deepEqual(await b2(), ['Approve', null]);
  await list('Branches', ['B1', 'B2'], { id: s.id }); await reasons.save({ projectId: 'p1', id: db('reasonCode').find(r => r.code === 'M1').id, code: 'M1', text: 'x', outcome: 'Refer', priority: 1 } as any, boss);
  await approveRule('shared', raises('M1', ['branch', 'GROUP: North'], ['age', '-'])); assert.deepEqual([await b2(), await outcome()], [['Approve', null], ['Decline', 'M1']]); assert.equal((await waiting()).length, 2);
  await approve(); assert.deepEqual([await b2(), await outcome()], [['Refer', 'M1'], ['Refer', 'M1']]);
});
test('the upgrade after a list was edited and the shared rule approved for something else: the edit still waits', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); await approve(); await list('Branches', ['B1', 'B2'], { id: s.id }); await publish('shared', raises('M1', ['branch', 'GROUP: North'], ['age', '-']));
  for (const v of db('ruleVersion')) Object.assign(v, { reads: null, readsAt: null }); assert.deepEqual(await outcome({ branch: 'B2' }), ['Approve', null]);
});

// a rule of another project, with a list, a setting and a reason of its own there
const far = async () => { const s: any = await list('Branches', ['B1'], { projectId: 'p2' }); await words.upsertTerm({ projectId: 'p2', term: 'branch', path: 'branch', type: 'text', valueSetId: s.id } as any, boss); await reason('X1', 'Refer', 'p2'); await settings({ floor: { 'Gold Card': 10 } }, 'p2');
  rule('far', null, raises('X1', ['branch', 'GROUP: North'], ['age', '> floor of this product']), { projectId: 'p2' }); await publish('far'); await publish('step', { source: 'const a = await DR.solve("far", { ...input, product: "Gold Card" }); return { raised: a.reasons.length, was: a.outcome }' }); return s; };
const raised = async (branch = 'B1', age = 20) => (await call({ branch, age })).raised;
test('a rule approved again without a change in it brings what it reads now, and the request says what that is', async () => {
  const s = await far(); assert.deepEqual([await raised(), await raised('B2')], [1, 0]); await list('Branches', ['B2'], { projectId: 'p2', id: s.id }); await settings({ floor: { 'Gold Card': 5 } }, 'p2'); assert.equal(await raised('B2'), 0);
  const r = await askRule('far'); assert.deepEqual(r.evidence.readsChanged, ['List Branches: groups changed', 'Setting floor for Gold Card: 10 → 5']); await yes(r); assert.deepEqual([await raised(), await raised('B2'), await raised('B2', 7)], [0, 1, 1]);
  assert.equal((await askRule('far')).evidence?.readsChanged, undefined);     // nothing changed since that approval
});
test('a list edited after the approval was asked for: the request is not carried out, and says why', async () => {
  const s = await far(); await raised(); const r = await askRule('far'); await list('Branches', [], { projectId: 'p2', id: s.id });
  await assert.rejects(yes(r), (e: any) => { assert.equal(e.statusCode, 409); assert.match(e.message, /lists, reasons or settings.*far.*withdraw/i); return true; }); assert.equal(await raised(), 1); assert.equal(row('reviewRequest', r.id).status, 'PENDING');
});
test('a request of a rule names a reason that is new to it, and nothing the rule no longer reads', async () => {
  await approveRule('shared'); await reason('M2', 'Refer'); const r = await askRule('shared', raises('M2', ['branch', '= B1'])); assert.deepEqual(r.evidence.readsChanged, ['Reason M2 added: outcome Refer']);
});
test('a version that goes live without an approval of the rule itself (a split, a library item) keeps the content approved before', async () => {
  const s = await far(); await raised(); await list('Branches', [], { projectId: 'p2', id: s.id }); await reason('X2', 'Decline', 'p2'); await publish('far', raises('X1', ['branch', 'GROUP: North'], ['age', '> floor of this product - 1'])); assert.equal(await raised(), 1);
  // and nothing old comes back after a time without approval
  const w = row('workspace', 'ws1'), on = (requireApproval: boolean) => { w.settings = { ...w.settings, requireApproval }; }; on(false); await list('Branches', ['B2'], { projectId: 'p2', id: s.id }); await publish('far', raises('X1', ['branch', 'GROUP: North'])); on(true); assert.deepEqual([await raised(), await raised('B2')], [0, 1]);
});

// ---------------------------------------------------------------- live settings
const mark = async (tunable: boolean, projectId = 'p2') => { await ops.markTunable({ projectId, ids: db('productSetting').filter(r => r.projectId === projectId).map(r => r.id), tunable }, boss); await wait(); };
const applied = (value: number, projectId = 'p2') => { db('productSetting').find(r => r.projectId === projectId).values = { 'Gold Card': value }; };   // what an approved change in Live settings writes
test('a setting marked live after the rule was approved: an approved live value reaches callers', async () => {
  await far(); assert.equal(await raised(), 1); await mark(true); applied(99); assert.equal(await raised(), 0); applied(1); assert.equal(await raised(), 1);
});
test('the same in one project, for a setting only the called rule reads', async () => {
  await call(); await settings({ floor: { 'Gold Card': 10 } }); await publish('shared', raises('M1', ['age', '> floor of this product'])); const ask = () => outcome({ age: 20, product: 'Gold Card' }); assert.deepEqual(await ask(), ['Decline', 'M1']);
  await mark(true, 'p1'); applied(99, 'p1'); assert.deepEqual(await ask(), ['Approve', null]);
});
test('a setting that is no live setting any more keeps the value of that moment', async () => {
  await far(); await mark(true); applied(15); assert.equal(await raised(), 1); await mark(false); await settings({ floor: { 'Gold Card': 99 } }, 'p2'); assert.equal(await raised(), 1); assert.equal(await raised('B1', 12), 0);
});
test('a value nobody approved does not go live by marking the setting', async () => { await far(); await raised(); await settings({ floor: { 'Gold Card': 99 } }, 'p2'); await mark(true); assert.equal(await raised(), 1); });

// ---------------------------------------------------------------- reasons nobody approved yet
test('a reason added for a code that is raised already waits for the approval of the product', async () => {
  await publish('step', { source: 'return { reasons: ["Z9"] }' }); assert.deepEqual(await outcome(), ['Decline', 'Z9']); await reason('Z9', 'Approve'); assert.deepEqual(await outcome(), ['Decline', 'Z9']);
  rule('other', null, { source: 'return {}' }); await publish('other'); assert.deepEqual(await outcome(), ['Decline', 'Z9']);                     // an approval of something else is none of it
  assert.deepEqual(await waiting(), ['Reason Z9 added: outcome Approve']); await approve(); assert.deepEqual(await outcome(), ['Approve', 'Z9']);
});
test('approving a rule that is not called does not change what a reason of another rule means', async () => {
  await call(); await reason('N1', 'Decline'); await publish('shared', raises('N1', ['branch', '= B1'])); assert.deepEqual(await outcome(), ['Decline', 'N1']);
  await reasons.save({ projectId: 'p1', id: db('reasonCode').find(r => r.code === 'N1').id, code: 'N1', text: 'x', outcome: 'Approve', priority: 1 } as any, boss); rule('other', null, raises('N1', ['age', '> 1'])); await publish('other'); assert.deepEqual(await outcome(), ['Decline', 'N1']);
});
test('a called script brings the reasons approved with it', async () => {
  await call(); await reason('N2', 'Refer'); await publish('shared', { source: 'return { reasons: ["N2"] }' }); assert.deepEqual(await outcome(), ['Refer', 'N2']);
});

// ---------------------------------------------------------------- a group or a counted word that is missing is said before callers meet it
test('without approval a missing group is no match, as before; a test run names it', async () => {
  const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: false }; await publish('shared', raises('M1', ['branch', 'GROUP: West'])); assert.deepEqual(await outcome(), ['Approve', null]);
  const said = (await runTopic('t1', { branch: 'B1' })).trace.flatMap((x: any) => x.warnings || []); assert.equal(said.length, 1); assert.match(said[0].message, /The group "West"/);
});
test('a rule called by itself: stopped where approval is required, no match where it is not', async () => {
  await publish('shared', raises('M1', ['branch', 'GROUP: West'])); const ask = () => inMode('served', () => executeRule('shared', { branch: 'B1' }, {}, SERVER)); await assert.rejects(ask(), (e: any) => e.code === 'NOT_HELD');
  const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: false }; assert.deepEqual(((await ask()) as any).output.reasons, []);
  const out: any = ((await executeRule('shared', { branch: 'B1' }, {}, SERVER)) as any).output; assert.match(out._warnings[0].message, /West/); assert.equal(JSON.stringify(out).includes('West'), false);
});
test('what a product names and nobody holds: its own rules, the rules it calls, and the words they count with', async () => {
  assert.deepEqual(await live.namesNotHeld('p1', 't1'), []); await newList();
  rule('own', 't1', raises('M1', ['branch', 'IN B7, GROUP: North, GROUP: East'], ['amount', '> @lost * 2'])); await publish('shared', raises('M1', ['branch', 'GROUP: West']));
  assert.deepEqual((await live.namesNotHeld('p1', 't1')).sort(), ['"own" counts with the data field "lost", which does not exist', '"own" uses the group "East", which is in none of the lists', '"shared" uses the group "West", which is in none of the lists']);
});

// ---------------------------------------------------------------- a circle
test('a circle inside a flow step or a script keeps its code, and the refused call is recorded', async () => {
  const each = (ref: string) => ({ source: `return await DR.solve("${ref}", input)` }); await publish('shared', each('back')); rule('back', null, each('shared')); await publish('back'); const loops = (e: any) => { assert.equal(e.code, 'CALL_LOOP', e.message); return true; };
  await assert.rejects(call(), loops); await callers.flow(); await call().then(() => assert.fail('no answer expected'), async e => { loops(e); await recordDecision({ failed: e, topicId: 't1', projectId: 'p1', input: {}, ms: 1 }); }); assert.equal(db('execution').filter(x => x.status === 'FAILED' && x.targetType === 'topic').length, 1);
});

// ---------------------------------------------------------------- a challenger that uses what the product does not hold
test('a challenger that uses a new group: approved with the split, and the approver sees it', async () => {
  rule('own', 't1', raises('M1', ['branch', '= B1'])); await publish('own'); row('rule', 'step').status = 'ARCHIVED'; await call(); await newList(); await reason('C1', 'Refer');
  const e = { id: 'e1', projectId: 'p1', topicId: 't1', name: 'New table', status: 'DRAFT', percent: 0, salt: 's', stickyBy: null, settings: null, before: null, lastBacktest: null, deletedAt: null, changes: { own: { name: 'own', type: 'DECISION_TABLE', champion: row('rule', 'own').definition, challenger: raises('C1', ['branch', 'GROUP: North']) } }, ...at() }; db('experiment').push(e);
  const r: any = await exp.request('e1', { action: 'split', percent: 100 }, boss); assert.deepEqual(r.evidence.readsChanged.sort(), ['Reason C1 added: outcome Refer', 'Data field branch: list nothing → Branches'].sort());
  await list('Branches', [], { id: db('valueSet')[0].id }); await yes(r); exp.forget();
  const d = async (branch: string) => (await exp.decide('t1', { branch }, { cacheMs: 0 })).output.outcome; assert.deepEqual([await d('B1'), await d('B2')], ['Refer', 'Approve']);
  assert.deepEqual(await outcome(), ['Decline', 'M1']);                         // the champion goes on as it was approved
});
test('a challenger that uses what the product holds asks for nothing more', async () => {
  rule('own', 't1', raises('M1', ['branch', '= B1'])); await publish('own'); await call(); db('experiment').push({ id: 'e1', projectId: 'p1', topicId: 't1', name: 'N', status: 'DRAFT', percent: 0, salt: 's', stickyBy: null, settings: null, deletedAt: null, changes: { own: { name: 'own', type: 'DECISION_TABLE', champion: {}, challenger: raises('M1', ['branch', '= B2']) } }, ...at() });
  const r: any = await exp.request('e1', { action: 'split', percent: 50 }, boss); assert.equal(r.evidence?.readsChanged, undefined); assert.equal('reads' in r.snapshot, false);
});

// ---------------------------------------------------------------- the sentence after a save, and the gateway
test('after a save: only products with changes that are not approved yet are named', async () => {
  await call(); const note = () => live.keptNote('p1'); assert.equal(await note(), null); const s = await newList(); await approve(); assert.equal(await note(), null);
  await list('Branches', [], { id: s.id }); assert.equal(await note(), 'Saved. Callers of Gold Card keep the approved content until its changes are approved');
  db('topic').push({ ...structuredClone(T()), id: 't2', name: 'Silver', product: 'Silver Card' }); Object.assign(row('topic', 't2').approved, { name: 'Silver', product: 'Silver Card' }); assert.equal(await note(), 'Saved. Callers of Gold Card, Silver Card keep the approved content until their changes are approved');
  const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: false }; assert.equal(await note(), null);
});
test('a new name is an address of the gateway from the moment it is approved', async () => {
  T().settings = { gateway: { enabled: true } }; const list = async () => [...(await routes('p1')).keys()]; assert.deepEqual(await list(), ['gold-card']); await call();
  T().product = 'Gold Plus'; await approve(); assert.deepEqual(await list(), ['gold-plus']);
});

// ---------------------------------------------------------------- the steps are those of the product's own project
test('a rule of another project that names this product is no step of it: not in the copy, not in the trace, and its deletion stops nothing', async () => {
  const no = calc('no', '1'); rule('ours', 't1', calc('ok', '1')); await publish('ours'); rule('px', 't1', no, { projectId: 'x1' }); rule('py', 't1', no, { projectId: 'x1' }); await publish('px');
  const r = await runTopic('t1', { branch: 'B1' }, { serve: true, scorecards: false }); assert.deepEqual(r.trace.map((x: any) => x.name).sort(), ['ours', 'step']); assert.deepEqual(live.keptOf(T())!.items.map(x => x.id).sort(), ['ours', 'step']);
  // a copy from before this rule: the foreign step is left out of it at the next call
  T().approved.items.push({ id: 'px', kind: 'rule', name: 'px' }); assert.equal((await call()).ok, 1); db('rule').splice(db('rule').findIndex(x => x.id === 'px'), 1); assert.equal((await call()).ok, 1);
});
test('approval switched on: rules of another project get no version', async () => {
  rule('px', 't1', calc('no', '1'), { projectId: 'x1' }); db('systemSetting').push({ key: 'served-open:t1', value: {} }); assert.deepEqual((await keepWhatRuns('ws1', 'boss')).rules, []); assert.equal(db('ruleVersion').some(v => v.ruleId === 'px'), false);
});

// ---------------------------------------------------------------- reading never waits for writing
test('a product is shown when its copy cannot be written, whatever goes wrong with the writing', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); T().approved = null; const real = [prisma.topic.updateMany, prisma.ruleVersion.updateMany] as any[];
  const set = (a: any, b: any) => { Object.assign(prisma.topic, { updateMany: a }); Object.assign(prisma.ruleVersion, { updateMany: b }); }; const fails = async () => { throw new Error('read only'); }, taken = async () => ({ count: 0 });
  const shown = async () => { assert.deepEqual((await topics.get('t1', boss)).approval.changes, []); assert.equal((await journey('t1', boss)).topicId, 't1'); assert.deepEqual((await live.snapshotOfProduct('t1', true)).changes, []); assert.deepEqual(await notApprovedYet('t1', 'Gold Card'), []); await live.namesNotHeld('p1', 't1'); };
  try { for (const w of [fails, taken]) { set(w, w); await shown(); await assert.rejects(list('Branches', [], { id: s.id }), (e: any) => { assert.ok(!(e.statusCode >= 500)); return true; }); } }
  finally { set(real[0], real[1]); }
  await call(); T().approved.values = [{ name: 'floor', values: {}, tunable: false }]; await settings({ floor: {} }); db('productSetting')[0].tunable = true; try { set(fails, fails); await shown(); } finally { set(real[0], real[1]); }
});

// ---------------------------------------------------------------- cost
async function reads(fn: () => Promise<any>): Promise<string[]> {
  const seen: string[] = []; const undo: (() => void)[] = [];
  for (const t of ['reasonCode', 'vocabularyTerm', 'valueSet', 'productSetting', 'ruleVersion', 'rule', 'topic', 'flow', 'project']) for (const m of ['findMany', 'findFirst', 'findUnique', 'findUniqueOrThrow', 'groupBy']) {
    const real = (prisma as any)[t][m]; (prisma as any)[t][m] = (a: any) => { seen.push(`${t}.${m}`); return real(a); }; undo.push(() => { (prisma as any)[t][m] = real; }); }
  try { await fn(); } finally { undo.forEach(u => u()); } return seen;
}
test('a served call reads no word, list, reason or setting once the rules are known', async () => {
  await newList(); await settings({ floor: { 'Gold Card': 1 } }); await publish('shared', raises('M1', ['branch', 'GROUP: North'], ['age', '> floor of this product'])); const input = { branch: 'B1', age: 5, product: 'Gold Card' };
  for (let i = 0; i < 2; i++) assert.equal((await call(input, { cacheMs: 60_000 })).outcome, 'Decline');
  const seen = await reads(() => call(input, { cacheMs: 60_000 })); if (process.env.SHOW) console.log('cached', seen.length, seen.join(' ')); if (process.env.SHOW) { const all = await reads(() => call(input)); console.log('not cached', all.length, all.join(' ')); }
  assert.deepEqual(seen.filter(x => /^(reasonCode|vocabularyTerm|valueSet|productSetting)/.test(x)), []); assert.equal(seen.filter(x => x.startsWith('ruleVersion')).length, 1);
});
