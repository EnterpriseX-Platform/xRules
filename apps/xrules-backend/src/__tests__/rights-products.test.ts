// npx tsx --test src/__tests__/rights-products.test.ts
// Who may change products, shared rules, data, settings, tests and champion / challenger. Every change is tried by one person of
// each team: the right teams get through, the others get 403 and nothing is written, a person in no team works as before.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as topics from '../platform/topics.js';
import * as templates from '../platform/topic-templates.js';
import * as library from '../platform/library.js';
import * as vocab from '../platform/vocabulary.js';
import * as sets from '../platform/value-sets.js';
import * as reasons from '../platform/reasons.js';
import * as settings from '../platform/product-settings.js';
import * as testing from '../platform/testing.js';
import * as topicRun from '../platform/topic-run.js';
import * as experiments from '../platform/experiments.js';
import * as simulation from '../platform/simulation.js';
import * as scorecards from '../platform/scorecards.js';
import * as gate from '../platform/gate.js';
import * as cowork from '../platform/cowork.js';
import * as optimise from '../platform/optimise.js';
import * as monitor from '../platform/decision-monitor.js';
import * as listviews from '../platform/listviews.js';
import * as rules from '../services/rules.service.js';
import * as folders from '../services/folders.service.js';
import * as suites from '../services/testsuites.service.js';
import * as scenarios from '../services/scenarios.service.js';
import * as datasets from '../services/datasets.service.js';
import * as sims from '../services/simulations.service.js';
import rulesRoutes from '../routes/rules.routes.js';
import dataRoutes from '../routes/data.routes.js';

// ---------------------------------------------------------------- the people and what they work on
const TEAMS: Record<string, any> = {
  policy: { products: ['view', 'edit', 'submit'], shared_rules: ['view', 'edit', 'submit'], data: ['view', 'edit'] },
  gold: { products: ['view', 'edit', 'submit'], data: ['view'] }, silver: { products: ['view', 'edit', 'submit'], data: ['view'] },   // each limited to one product
  shared: { shared_rules: ['view', 'edit', 'submit'], data: ['view'] }, data: { data: ['view', 'edit'] },
  models: { models: ['view', 'edit', 'submit'], data: ['view'] }, integration: { integration: ['view', 'edit', 'submit'], data: ['view'] },
};
const ONE: Record<string, string[]> = { gold: ['Gold Card'], silver: ['Silver Card'] };
let P: Record<string, any>;
const calc = (n: number) => ({ lines: [{ name: 'approved', expr: `score >= ${n}` }] });
const SENTENCE = 'IF channel IS "Web" THEN FAIL "Not on the web" LEVEL ERROR CODE C1';
const get = (t: string, id: string) => db(t).find(r => r.id === id);

function world() {
  reset(); process.env.XRULES_REQUIRE_REVIEW = '';
  P = Object.fromEntries(Object.keys(TEAMS).map(k => [k, person(k)]));
  P.none = person('none'); P.viewer = person('viewer', 'VIEWER'); P.owner = person('owner', 'OWNER');
  setTeams(Object.entries(TEAMS).map(([k, rights]) => ({ id: k, name: k, members: [k], rights, products: ONE[k] || [] })) as any);
  const rule = (id: string, o: any = {}) => db('rule').push({ id, projectId: 'p1', slug: id, name: id, type: 'FORMULA', status: 'DRAFT', version: 1, tags: [], definition: calc(650), createdById: 'owner', locked: false, library: false, topicId: null, libraryRef: null, createdAt: new Date(), updatedAt: new Date(), ...o });
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 's1', name: 'Check', items: ['calc'] }], settings: null, deletedAt: null, createdAt: new Date() },
    { id: 't2', projectId: 'p1', name: 'Silver', product: 'Silver Card', shape: 'steps', stages: null, settings: null, deletedAt: null, createdAt: new Date() });
  rule('calc', { topicId: 't1' }); rule('calc2', { topicId: 't2' }); rule('free'); rule('card', { type: 'SCORECARD', definition: { attributes: [] } });
  rule('item', { library: true, status: 'PUBLISHED' }); db('ruleVersion').push({ id: 'iv1', ruleId: 'item', version: 1, status: 'PUBLISHED', definition: calc(650), createdAt: new Date() });
  rule('step', { topicId: 't1', status: 'PUBLISHED', libraryRef: { itemId: 'item', mode: 'use', pin: 'latest', version: 1 } });
  db('ruleVersion').push({ id: 'cv1', ruleId: 'calc', version: 1, status: 'PUBLISHED', definition: calc(600), createdAt: new Date() });
  db('flow').push({ id: 'f1', projectId: 'p1', slug: 'f1', name: 'Map', kind: 'DECISION', topicId: 't1', graph: {}, tags: [] }, { id: 'f2', projectId: 'p1', slug: 'f2', name: 'Load', kind: 'DATA', topicId: null, version: 1, graph: { nodes: [{ id: 't', type: 'trigger' }], edges: [] }, tags: [] });
  db('vocabularyTerm').push({ id: 'w1', projectId: 'p1', term: 'channel', path: 'channel', type: 'text', values: ['Web'], valueSetId: null, deletedAt: null, aggregate: null });
  db('valueSet').push({ id: 'vs1', projectId: 'p1', name: 'Channels', columns: [], groups: {}, rows: [{ code: 'WEB', label: 'Web' }], version: 1, deletedAt: null });
  db('reasonCode').push({ id: 'rc1', projectId: 'p1', code: 'R01', text: 'Low score', outcome: 'Decline', result: null, priority: 1, deletedAt: null });
  db('productSetting').push({ id: 'ps1', projectId: 'p1', name: 'max DSR', values: { 'Gold Card': 0.5, 'Silver Card': 0.4 }, tunable: false, position: 0, deletedAt: null },
    { id: 'ps2', projectId: 'p1', name: 'min income', values: { 'Gold Card': 30000 }, tunable: true, position: 1, deletedAt: null });
  db('apiSpec').push({ id: 'a1', projectId: 'p1', name: 'API' }); db('apiOperation').push({ id: 'o1', specId: 'a1', method: 'POST', path: '/x' });
  const c = (id: string, targetType: string, targetId: string, o: any = {}) => db('testCase').push({ id, projectId: 'p1', name: id, targetType, targetId, ruleId: null, input: {}, expectations: [], deletedAt: null, ...o });
  c('c-rule', 'rule', 'calc', { ruleId: 'calc' }); c('c-topic', 'topic', 't1'); c('c-flow', 'decision_flow', 'f1'); c('c-op', 'operation', 'o1'); c('c-free', 'rule', 'free', { ruleId: 'free' });
  db('dataset').push({ id: 'd1', projectId: 'p1', slug: 'd1', name: 'Applicants', format: 'json', createdAt: new Date(), inline: [], rowCount: 0, updatedAt: new Date() });
  db('folder').push({ id: 'fo1', projectId: 'p1', name: 'Folder', parentId: null, position: 0, createdAt: new Date(), updatedAt: new Date(), _count: { rules: 0, flows: 0, children: 0 } });
  db('scenario').push({ id: 'sc1', projectId: 'p1', slug: 'sc1', name: 'S', input: {}, tags: [], createdAt: new Date(), updatedAt: new Date() });
  db('testSuite').push({ id: 'ts1', projectId: 'p1', slug: 'ts1', name: 'T', rules: [], createdAt: new Date(), updatedAt: new Date() });
  db('experiment').push({ id: 'e1', projectId: 'p1', topicId: 't1', name: 'E', status: 'RUNNING', percent: 10, changes: { calc: { name: 'calc', champion: calc(650), challenger: calc(600) } }, createdAt: new Date() });
  db('bulkRun').push({ id: 'b1', projectId: 'p1', targetType: 'simulation', targetId: 't1', name: 'Run', status: 'RUNNING', processed: 0, createdBy: 'owner@x', source: { sim: {} }, createdAt: new Date() });
  db('decisionMonitorProfile').push({ topicId: 't1', projectId: 'p1', scoreField: null, limitField: null, approveOutcomes: ['Approve'], keyFields: [], cuts: {}, expected: null });
  db('reviewRequest').push({ id: 'rv1', projectId: 'p1', targetType: 'rule', targetId: 'calc', status: 'PENDING', snapshot: {}, evidence: null });
}
beforeEach(world);
// two things the small database cannot answer: a filter through a relation, and rows made together with their parent
Object.assign(prisma.apiOperation, { findMany: async () => [] });
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
{ const make = (prisma.testSuite as any).create; Object.assign(prisma.testSuite, { create: (a: any) => make({ ...a, data: { ...a.data, rules: [] } }) }); }
const status = (e: any) => e?.statusCode ?? e?.status;
const written = () => JSON.stringify(['topic', 'rule', 'ruleVersion', 'flow', 'vocabularyTerm', 'valueSet', 'reasonCode', 'productSetting', 'testCase', 'dataset', 'folder', 'scenario', 'testSuite', 'experiment', 'bulkRun', 'reviewRequest', 'decisionMonitorProfile', 'auditLog'].map(t => db(t)));

/** Tried by everyone: `may` = the teams that get through; people in no team always do, a viewer never. */
function change(name: string, may: string[], run: (user: any) => Promise<any>, o: { before?: () => void; audit?: string; past?: number; role?: boolean } = {}) {
  test(name, async () => {
    for (const who of [...Object.keys(TEAMS), 'none', 'viewer']) {
      world(); o.before?.(); const was = written();
      if (may.includes(who) || (who === 'none' && !o.role)) {
        await run(P[who]).catch((e: any) => { if (!o.past || status(e) !== o.past) throw new Error(`${who} should be allowed: ${e.stack}`); });
        if (o.audit) assert.ok(db('auditLog').some(a => a.action === o.audit), `${who}: ${o.audit} is in the audit trail, found ${db('auditLog').map(a => a.action)}`);
      } else {
        await assert.rejects(run(P[who]), (e: any) => { assert.equal(status(e), 403, `${who}: ${e.stack}`); return true; }, `${who} should be refused`);
        assert.equal(written(), was, `${who}: nothing is written when refused`);
      }
    }
  });
}
/** Open to everyone who can open the project, viewers and every team. */
function open(name: string, run: (user: any) => Promise<any>, before?: () => void) {
  test(name, async () => { for (const who of [...Object.keys(TEAMS), 'none', 'viewer']) { world(); before?.(); await run(P[who]).catch((e: any) => { throw new Error(`${who}: ${e.stack}`); }); } });
}

// ---------------------------------------------------------------- 1. products
change('product: create', ['policy', 'gold'], u => topics.create({ projectId: 'p1', name: 'New', product: 'Gold Card' }, u), { audit: 'product.create' });
change('product: rename', ['policy', 'gold'], u => topics.update('t1', { name: 'Gold 2' } as any, u), { audit: 'product.update' });
change('product: another product name needs the right on both names', ['policy'], u => topics.update('t1', { product: 'Silver Card' } as any, u), { audit: 'product.update' });
change('product: steps', ['policy', 'gold'], u => topics.setStages('t1', { stages: [{ name: 'One', items: ['calc'] }] } as any, u), { audit: 'product.steps' });
change('product: remove', ['policy', 'gold'], u => topics.remove('t1', u), { audit: 'product.remove' });
change('product: baseline', ['policy', 'gold'], u => topics.takeBaseline('t1', {} as any, u), { audit: 'product.baseline' });
change('product: from a template', ['policy', 'gold', 'silver'], u => templates.start({ projectId: 'p1', template: 'loan', name: 'T' } as any, u), { audit: 'product.create' });
change('product: a shared rule joins it (both sides)', ['policy'], u => topics.assign({ kind: 'rule', id: 'free', topicId: 't1' } as any, u), { audit: 'product.assign' });
change('product: a rule moves to another product (both sides)', ['policy'], u => topics.assign({ kind: 'rule', id: 'calc', topicId: 't2' } as any, u));
change('product: a rule leaves it', ['policy', 'gold'], u => topics.assign({ kind: 'rule', id: 'calc', topicId: null } as any, u));
change('product: a decision flow leaves it', ['policy', 'gold'], u => topics.assign({ kind: 'flow', id: 'f1', topicId: null } as any, u));
// the product it is made from is opened too: the team of Silver may make a Silver product, but not from one it cannot view
change('product: new one from another, everything shared already', ['policy'], u => library.newProduct({ topicId: 't1', product: 'Silver Card', name: 'S2', modes: { calc: 'own', step: 'use' } }, u), { audit: 'product.create' });
change('product: new one from another also moves a rule to the library', ['policy'], u => library.newProduct({ topicId: 't1', product: 'Silver Card', name: 'S2' }, u));
change('product: submit for go-live', ['policy', 'gold'], u => gate.submit({ projectId: 'p1', product: 'Gold Card' }, u), { past: 409 });   // no checks run yet in this world: past the right, it stops there

// ---------------------------------------------------------------- 2. shared rules and links
change('library: move a rule to it', ['policy'], u => library.moveToLibrary({ ruleIds: ['calc'] }, u), { audit: 'library.move' });
change('library: rename an item', ['policy', 'shared'], u => library.rename('item', { name: 'Item 2' }, u), { audit: 'library.rename' });
change('library: use an item in a product', ['policy', 'gold'], u => library.reference({ topicId: 't1', itemId: 'item' }, u), { audit: 'library.use' });
change('library: change how a product uses it', ['policy', 'gold'], u => library.setRef('step', { mode: 'own' }, u), { audit: 'library.link' });
change('library: turn a line off', ['policy', 'gold'], u => library.toggleLine('step', { key: 'n:approved', off: true }, u), { audit: 'library.line' });
change('library: take the new version', ['policy', 'gold'], u => library.takeNew('step', { force: true }, u), { audit: 'library.take', before: () => { get('rule', 'step').libraryRef.pin = 1; } });
test('a refresh after a library item is published asks nobody', async () => {
  get('rule', 'item').definition = calc(700); db('ruleVersion').push({ id: 'iv2', ruleId: 'item', version: 2, status: 'PUBLISHED', definition: calc(700), createdAt: new Date() }); get('rule', 'item').version = 2;
  await library.refreshUsers('item');
  assert.match(JSON.stringify(get('rule', 'step').definition), /700/);
});

// ---------------------------------------------------------------- 3. data
const word = { projectId: 'p1', term: 'channel', path: 'channel', type: 'number' };
change('words: change one', ['policy', 'data'], u => vocab.upsertTerm({ id: 'w1', ...word }, u), { audit: 'word.update' });
change('words: the same name again is a change of that word', ['policy', 'data'], u => vocab.upsertTerm(word, u), { audit: 'word.update' });
change('words: remove one', ['policy', 'data'], u => vocab.deleteTerm('w1', u), { audit: 'word.remove' });
change('words: import a list', ['policy', 'data'], u => vocab.bulkTerms({ projectId: 'p1', terms: [{ term: 'branch', path: 'branch' }] } as any, u), { audit: 'word.import' });
const WRITES = ['policy', 'gold', 'silver', 'shared', 'models', 'data'];   // whoever may write rules adds the words they miss
change('words: a missing one, made while writing a rule', WRITES, u => vocab.upsertTerm({ projectId: 'p1', term: 'branch', path: 'branch' }, u), { audit: 'word.create' });
change('words: the editor adds the missing ones', WRITES, u => vocab.ensureTerms({ projectId: 'p1', fields: [{ path: 'branch' }] } as any, u), { audit: 'word.create' });
change('words: a missing allowed value', WRITES, u => vocab.addValue({ projectId: 'p1', path: 'channel', value: 'Branch' } as any, u), { audit: 'word.value_add' });
change('words: a sentence as a new shared rule', ['policy', 'shared'], u => vocab.saveRule({ projectId: 'p1', name: 'Only web', sentence: SENTENCE }, u));
change('lists: create', ['policy', 'data'], u => sets.saveSet({ projectId: 'p1', name: 'Branches', rows: [{ code: 'A', label: 'A' }] } as any, u), { audit: 'list.create' });
change('lists: change', ['policy', 'data'], u => sets.saveSet({ projectId: 'p1', id: 'vs1', name: 'Channels', rows: [{ code: 'WEB', label: 'Internet' }] } as any, u), { audit: 'list.update' });
change('lists: remove', ['policy', 'data'], u => sets.removeSet('vs1', u), { audit: 'list.remove' });
change('lists: restore', ['policy', 'data'], u => sets.restoreSet('vs1', u), { audit: 'list.restore', before: () => { get('valueSet', 'vs1').deletedAt = new Date(); } });
change('reasons: create', ['policy', 'data'], u => reasons.save({ projectId: 'p1', code: 'R02', text: 'Too young' } as any, u), { audit: 'reason.create' });
change('reasons: change', ['policy', 'data'], u => reasons.save({ projectId: 'p1', id: 'rc1', code: 'R01', text: 'Score too low' } as any, u), { audit: 'reason.update' });
change('reasons: import', ['policy', 'data'], u => reasons.bulk({ projectId: 'p1', rows: [{ code: 'R03', text: 'Other' }] } as any, u), { audit: 'reason.import' });
change('reasons: remove', ['policy', 'data'], u => reasons.remove('rc1', u), { audit: 'reason.remove' });
change('data sets: create', ['policy', 'data'], u => datasets.create({ projectId: 'p1', name: 'New', inline: [] }, u));
change('data sets: change', ['policy', 'data'], u => datasets.update('d1', { name: 'X' }, u));
change('data sets: remove', ['policy', 'data'], u => datasets.remove('d1', u));

test('the audit trail says what a word, a list and a reason were and became', async () => {
  await vocab.upsertTerm({ id: 'w1', ...word }, P.data); await reasons.save({ projectId: 'p1', id: 'rc1', code: 'R01', text: 'Score too low', outcome: 'Decline' } as any, P.data);
  await sets.saveSet({ projectId: 'p1', id: 'vs1', name: 'Channels', rows: [{ code: 'WEB', label: 'Internet' }, { code: 'APP', label: 'App' }] } as any, P.data);
  const of = (action: string) => db('auditLog').find(a => a.action === action).details;
  assert.deepEqual(of('word.update').changes.find((c: any) => c.field === 'type'), { field: 'type', from: 'text', to: 'number' });
  assert.deepEqual(of('reason.update').changes.find((c: any) => c.field === 'text'), { field: 'text', from: 'Low score', to: 'Score too low' });
  assert.deepEqual(of('list.update').values.added, ['APP']); assert.equal(of('list.update').values.edited[0].to, 'Internet');
});

// ---------------------------------------------------------------- 4. settings
const sheet = (v: any, live: any = { 'Gold Card': 30000 }) => ({ projectId: 'p1', rows: [{ id: 'ps1', name: 'max DSR', values: v }, { id: 'ps2', name: 'min income', values: live }] });
const review = (on: boolean) => { db('workspace')[0].settings.requireApproval = on; };
change('settings: the column of one product', ['policy', 'gold'], u => settings.save(sheet({ 'Gold Card': 0.6, 'Silver Card': 0.4 }), u), { audit: 'setting.update' });
change('settings: two columns ask for both products', ['policy'], u => settings.save(sheet({ 'Gold Card': 0.6, 'Silver Card': 0.6 }), u));
change('settings: renaming touches every product with a value', ['policy'], u => settings.save({ projectId: 'p1', rows: [{ id: 'ps1', name: 'DSR cap', values: { 'Gold Card': 0.5, 'Silver Card': 0.4 } }] }, u), { audit: 'setting.update' });
change('settings: remove a row', ['policy'], u => settings.remove(['ps1'], u), { audit: 'setting.remove' });
change('settings: restore a row', ['policy'], u => settings.restore(['ps1'], u), { audit: 'setting.restore', before: () => { get('productSetting', 'ps1').deletedAt = new Date(); } });
change('settings: "make it a setting" asks for the rule', ['policy', 'gold'], u => settings.makeSetting({ ruleId: 'calc', line: 0, from: 9, to: 12, name: 'cut-off' }, u), { audit: 'setting.create' });
change('settings: "make it a setting" for a pair asks for both rules', ['policy'], u => settings.makeSettingPair({ name: 'cut-off', field: 'expr', a: { ruleId: 'calc', product: 'Gold Card', line: 0, from: 9, to: 12, value: 650 }, b: { ruleId: 'calc2', product: 'Silver Card', line: 0, from: 9, to: 12, value: 650 } }, u));

test('settings: from and to are in the audit trail', async () => {
  await settings.save(sheet({ 'Gold Card': 0.6, 'Silver Card': 0.4 }), P.gold);
  assert.deepEqual(db('auditLog').find(a => a.action === 'setting.update').details.changes, [{ product: 'Gold Card', from: 0.5, to: 0.6 }]);
});
const live = (e: any) => { assert.equal(status(e), 409); assert.match(e.message, /Ask for the change in Live settings/); return true; };
test('settings: a live setting changes through Live settings while approvals are on, for administrators too', async () => {
  review(true); const same1 = { 'Gold Card': 0.5, 'Silver Card': 0.4 };
  for (const u of [P.policy, P.none, P.owner]) {
    await assert.rejects(settings.save(sheet(same1, { 'Gold Card': 20000 }), u), live);
    await assert.rejects(settings.save(sheet(same1, {}), u), live);
    await assert.rejects(settings.remove(['ps2'], u), live);
    await assert.rejects(settings.save({ ...sheet(same1), removed: ['ps2'] }, u), live);
    await assert.rejects(settings.makeSetting({ ruleId: 'calc', line: 0, from: 9, to: 12, name: 'min income', values: { 'Gold Card': 1 } }, u), live);
  }
  assert.deepEqual(get('productSetting', 'ps2').values, { 'Gold Card': 30000 });
  // the other row of the sheet is not saved by half
  await assert.rejects(settings.save(sheet({ 'Gold Card': 0.9, 'Silver Card': 0.4 }, { 'Gold Card': 1 }), P.policy), live); assert.equal(get('productSetting', 'ps1').values['Gold Card'], 0.5);
  // a first value for another product, and another name, stay possible
  await settings.save(sheet(same1, { 'Gold Card': 30000, 'Silver Card': 15000 }), P.policy); assert.equal(get('productSetting', 'ps2').values['Silver Card'], 15000);
  await settings.save({ projectId: 'p1', rows: [{ id: 'ps2', name: 'lowest income', values: { 'Gold Card': 30000, 'Silver Card': 15000 } }] }, P.policy); assert.equal(get('productSetting', 'ps2').name, 'lowest income');
});
test('settings: without approvals a live setting is changed in the table', async () => {
  review(false); await settings.save(sheet({ 'Gold Card': 0.5, 'Silver Card': 0.4 }, { 'Gold Card': 20000 }), P.policy);
  assert.equal(get('productSetting', 'ps2').values['Gold Card'], 20000);
});
test('settings: an approved change is applied by the system on its date', async () => {
  review(true); const ops = await import('../platform/ops.js');
  db('reviewRequest').push({ id: 'rv2', projectId: 'p1', targetType: 'param_change', targetId: 'p1', status: 'APPROVED', submittedBy: 'gold@x', evidence: {}, snapshot: { effectiveAt: new Date(0).toISOString(), changes: [{ settingId: 'ps2', name: 'min income', product: 'Gold Card', from: 30000, to: 25000 }] } });
  await ops.applyDueChanges();
  assert.equal(get('productSetting', 'ps2').values['Gold Card'], 25000);
});

// ---------------------------------------------------------------- 5. test cases
const kase = (targetType: string, targetId: string) => ({ projectId: 'p1', name: 'x', targetType, targetId, input: {}, expectations: [{ kind: 'equals', path: 'approved', value: true }] }) as any;
for (const [what, type, id, may, c] of [['rule', 'rule', 'calc', ['policy', 'gold'], 'c-rule'], ['shared rule', 'rule', 'free', ['policy', 'shared'], 'c-free'], ['flow of a product', 'decision_flow', 'f1', ['policy', 'gold'], 'c-flow'],
  ['product', 'topic', 't1', ['policy', 'gold'], 'c-topic'], ['operation', 'operation', 'o1', ['integration'], 'c-op']] as [string, string, string, string[], string][]) {
  if (type !== 'topic') change(`tests of a ${what}: add`, may, u => testing.createCase(kase(type, id), u), { role: type === 'operation' });
  change(`tests of a ${what}: change`, may, u => testing.updateCase(c, { name: 'y' }, u), { role: type === 'operation' });
  change(`tests of a ${what}: remove`, may, u => topicRun.stampCases([c], u, true), { audit: 'case.remove', role: type === 'operation' });
  change(`tests of a ${what}: restore`, may, u => topicRun.stampCases([c], u, false), { audit: 'case.restore', role: type === 'operation' });
}
change('tests: a selection over two products asks for both', ['policy'], u => topicRun.stampCases(['c-rule', 'c-free'], u, true));
change('tests: import', ['policy', 'gold'], u => topicRun.importCases({ topicId: 't1', rows: [{ name: 'a', input: {}, expected: { approved: true } }], replace: true } as any, u), { audit: 'case.import' });
change('tests: the sheet, new rows', ['policy', 'gold'], u => testing.saveSheet({ projectId: 'p1', targetType: 'rule', targetId: 'calc', rows: [{ name: 'n', input: {}, expectations: [{ kind: 'equals', path: 'approved', value: true }] }] } as any, u));
change('tests: the sheet, changed rows', ['policy', 'gold'], u => testing.saveSheet({ projectId: 'p1', targetType: 'topic', targetId: 't1', rows: [{ id: 'c-topic', name: 'n', input: {}, expectations: [{ kind: 'equals', path: 'approved', value: true }] }] } as any, u));
change('tests: the sheet, removed rows', ['policy', 'gold'], u => testing.saveSheet({ projectId: 'p1', targetType: 'topic', targetId: 't1', rows: [], removed: ['c-topic'] } as any, u), { audit: 'case.remove' });

/** The handlers of one route, run in order the way express does; ends at the first error or after the last one. */
async function route(router: any, method: string, path: string, req: any) {
  const layer = router.stack.find((l: any) => l.route?.path === path && l.route.methods[method]); assert.ok(layer, `${method} ${path} exists`);
  const h = layer.route.stack.map((s: any) => s.handle).slice(1);   // the first one reads the token; here the person is given
  for (const f of h) await new Promise<void>((ok, no) => { const res: any = { status: () => res, json: () => { ok(); return res; }, send: () => { ok(); return res; } }; Promise.resolve(f({ query: {}, body: {}, headers: {}, ...req }, res, (e?: any) => (e ? no(e) : ok()))).catch(no); });
}
change('tests on the older address: add', ['policy', 'gold'], u => route(rulesRoutes, 'post', '/:id/tests', { params: { id: 'calc' }, user: u }));
change('tests on the older address: remove', ['policy', 'gold'], u => route(rulesRoutes, 'delete', '/:id/tests/:testId', { params: { id: 'calc', testId: 'c-rule' }, user: u }), { audit: 'case.remove' });
change('tests on the older address: a case of another rule is judged by that rule', ['policy', 'shared'], u => route(rulesRoutes, 'delete', '/:id/tests/:testId', { params: { id: 'calc', testId: 'c-free' }, user: u }));
const ANY = ['policy', 'gold', 'silver', 'shared', 'models', 'integration'];
change('test suites: create', ANY, u => suites.createSuite({ projectId: 'p1', name: 'S' }, u)); change('test suites: change', ANY, u => suites.updateSuite('ts1', { name: 'S2' }, u)); change('test suites: remove', ANY, u => suites.deleteSuite('ts1', u));
change('scenarios: create', ANY, u => scenarios.create({ projectId: 'p1', name: 'S', input: {} }, u)); change('scenarios: change', ANY, u => scenarios.update('sc1', { name: 'S2' }, u)); change('scenarios: remove', ANY, u => scenarios.remove('sc1', u));
open('tests: running a suite', u => suites.runSuite('ts1', undefined, u));
open('tests: running those of a product', u => testing.runSuite('ts1', u));

// ---------------------------------------------------------------- 6. rules
change('rules: create in a product', ['policy', 'gold'], u => rules.createRule({ project_id: 'p1', name: 'N', type: 'FORMULA', topic_id: 't1' }, u), { audit: 'rule.create' });
change('rules: create a shared one', ['policy', 'shared'], u => rules.createRule({ project_id: 'p1', name: 'N', type: 'FORMULA' }, u), { audit: 'rule.create' });
change('rules: create a scorecard', ['models'], u => rules.createRule({ project_id: 'p1', name: 'N', type: 'SCORECARD' }, u), { audit: 'rule.create' });
change('rules: change', ['policy', 'gold'], u => rules.updateRule('calc', { definition: calc(1) } as any, u), { audit: 'rule.update' });
change('rules: change a scorecard', ['models'], u => rules.updateRule('card', { description: 'x' } as any, u));
change('rules: discard a draft', ['policy', 'gold'], u => rules.discardDraft('calc', u));
change('rules: publish where no approval is needed', ['policy', 'gold'], u => rules.publishRule('calc', u), { before: () => review(false) });
change('rules: short name', ['policy', 'gold'], u => rules.setAlias('calc', 'cut-off', u));
change('rules: lock', ['policy', 'gold'], u => rules.setLock('calc', true, u), { audit: 'rule.lock' });
change('rules: put in a folder', ['policy', 'gold'], u => folders.moveItem('rule', 'calc', 'fo1', u)); change('flows: put in a folder', ['integration'], u => folders.moveItem('flow', 'f2', 'fo1', u));
change('rules: tags', ['policy', 'gold'], u => listviews.setTags('rule', 'calc', ['a'], u)); change('products: tags', ['policy', 'gold'], u => listviews.setTags('product', 't1', ['a'], u));
change('folders: create', ANY, u => folders.create({ projectId: 'p1', name: 'F' }, u)); change('folders: rename', ANY, u => folders.rename('fo1', 'F', u)); change('folders: move', ANY, u => folders.move('fo1', null, 1, u)); change('folders: remove', ANY, u => folders.remove('fo1', u));

test('rules: delete and restore a version need an administrator of the project, and the right of the team', async () => {
  const run = [(u: any) => rules.deleteRule('calc', u), (u: any) => rules.restoreRuleVersion('calc', 1, u)];
  for (const f of run) {
    world(); const a = person('adm', 'ADMIN'), risk = person('radm', 'ADMIN');
    const t = db('workspace')[0].settings.access.teams; t.find((x: any) => x.name === 'models').members.push('radm');
    await assert.rejects(f(P.none), (e: any) => status(e) === 403); await assert.rejects(f(P.policy), (e: any) => status(e) === 403); await assert.rejects(f(risk), (e: any) => status(e) === 403);
    await f(a);
  }
});
test('rules: a lock is released by the person who set it or an administrator', async () => {
  const a = person('adm', 'ADMIN'); await rules.setLock('calc', true, P.gold);
  assert.equal((await rules.getRule('calc', P.none) as any).lockedBy.name, 'gold', 'the screen can say who');
  await assert.rejects(rules.setLock('calc', false, P.policy), /locked by gold: that person or an administrator/); await assert.rejects(rules.setLock('calc', false, P.none), (e: any) => status(e) === 403);
  await assert.rejects(rules.setLock('calc', true, P.policy), /already locked by gold/); assert.equal(get('rule', 'calc').lockedById, 'gold');
  await assert.rejects(rules.updateRule('calc', { definition: calc(1) } as any, P.policy), /locked/i);
  await assert.rejects(library.setRef('step', { mode: 'own' }, P.policy).then(() => library.moveToLibrary({ ruleIds: ['calc'] }, P.policy)), /locked/i);
  await rules.setLock('calc', false, P.gold); assert.equal(get('rule', 'calc').locked, false);
  await rules.setLock('calc', true, P.gold); await rules.setLock('calc', false, a); assert.equal(get('rule', 'calc').locked, false);
  assert.deepEqual(db('auditLog').filter(x => /lock$/.test(x.action)).map(x => x.action), ['rule.lock', 'rule.unlock', 'rule.lock', 'rule.unlock']);
});
test('rules: after an approval the rule goes live on behalf of the submitter, whatever team they are in now', async () => {
  review(true);
  db('reviewRequest').push({ id: 'rv3', projectId: 'p1', targetType: 'rule', targetId: 'calc', status: 'APPROVED', submittedBy: 'data@x', createdAt: new Date(), decidedAt: new Date(), snapshot: { definition: calc(650) } }); get('rule', 'calc').reviewState = 'APPROVED';
  await rules.publishRule('calc', { userId: 'data', email: 'data@x' } as any);
  assert.equal(get('rule', 'calc').status, 'PUBLISHED');
  await assert.rejects(rules.publishRule('free', P.shared), /Request approval first/, 'without an approval nobody publishes');
});
test('tags cannot carry a rule into an area where the person may not edit', async () => {
  const cfg = db('workspace')[0].settings.access;
  cfg.model = { labels: {}, actions: [], removed: [], areas: [{ key: 'secret', label: 'Secret', base: 'products', members: { projects: [], products: [], topics: [], rules: [], flows: [], tags: ['vip'] } }] };
  await assert.rejects(listviews.setTags('rule', 'calc', ['vip'], P.gold), (e: any) => status(e) === 403);
  await assert.rejects(rules.updateRule('calc', { tags: ['vip'] } as any, P.gold), (e: any) => status(e) === 403);
  await listviews.setTags('rule', 'calc', ['other'], P.gold); assert.deepEqual(get('rule', 'calc').tags, ['other']);
});

// ---------------------------------------------------------------- 7. champion / challenger, simulations, optimisation, scorecards
change('champion / challenger: start', ['policy', 'gold'], u => experiments.create({ topicId: 't1', name: 'N', percent: 10, changes: [{ ruleId: 'calc', definition: calc(600) }] } as any, u), { before: () => { db('experiment').splice(0); } });
change('champion / challenger: change', ['policy', 'gold'], u => experiments.change('e1', { name: 'N2' } as any, u));
change('champion / challenger: pause', ['policy', 'gold'], u => experiments.change('e1', { action: 'pause' } as any, u));
change('champion / challenger: ask for a new split', ['policy', 'gold'], u => experiments.request('e1', { action: 'split', percent: 50 } as any, u));
change('champion / challenger: remove', ['policy', 'gold'], u => experiments.remove('e1', u), { before: () => { get('experiment', 'e1').status = 'ENDED'; } });
test('champion / challenger: an approved promotion is written on behalf of the requester', async () => {
  await experiments.onDecision({ id: 'rv', targetType: 'experiment', targetId: 'e1', submittedBy: 'data@x', snapshot: { action: 'promote', changes: get('experiment', 'e1').changes } } as any, true, { userId: 'data', email: 'data@x' } as any);
  assert.match(JSON.stringify(get('rule', 'calc').definition), /600/);
});
change('simulation: schedule', ['policy', 'gold'], u => simulation.schedule('b1', { every: 'off' }, u));
change('simulation: stop the run of someone else', ['policy', 'gold'], u => simulation.setStatus('b1', 'pause', u));
change('simulation: attach to an approval', ['policy', 'gold'], u => simulation.attach('b1', 'rv1', u));
change('simulation: made-up data', ['policy', 'data'], u => simulation.scaleDataset({ projectId: 'p1', name: 'Big', rows: 10, fromTopic: 't1' }, u), { before: () => { get('testCase', 'c-topic').input = { score: 1 }; } });
test('simulation: running one is for everyone who may view the product', async () => {
  for (const [who, code] of [['policy', 400], ['gold', 400], ['none', 400], ['viewer', 400], ['silver', 403], ['shared', 403], ['data', 403]] as const) {   // the data set is empty: past the right, it stops there with 400
    world(); await assert.rejects(simulation.create({ topicId: 't1', versions: ['draft'], source: { kind: 'dataset', dataset: 'd1' } } as any, P[who]), (e: any) => { assert.equal(status(e), code, `${who}: ${e.stack}`); return true; });
  }
});
test('simulation: a typed query needs a role that may edit', async () => { await assert.rejects(simulation.create({ topicId: 't1', versions: ['draft'], source: { kind: 'sql', connection: 'c', sql: 'select 1' } } as any, P.viewer), (e: any) => status(e) === 403); });
open('simulation: stopping your own run', u => { get('bulkRun', 'b1').createdBy = u.email; return simulation.setStatus('b1', 'pause', u); });
test('simulation: two versions of a rule side by side, for everyone who may view it', async () => {
  const diff = (u: any) => sims.runDiff('p1', 'D', { ruleId: 'calc', versionA: 1, versionB: 'draft', input: { score: 620 } }, u);
  for (const who of [...Object.keys(TEAMS), 'none', 'viewer']) { world(); if (['policy', 'gold', 'none', 'viewer'].includes(who)) assert.equal((await diff(P[who])).status, 'success', who); else await assert.rejects(diff(P[who]), (e: any) => { assert.equal(status(e), 403, `${who}: ${e.stack}`); return true; }); }
});
test('simulation: a rule of another project is not found', async () => { db('rule').push({ id: 'far', projectId: 'x1', slug: 'far', type: 'FORMULA', definition: calc(1), tags: [] }); await assert.rejects(sims.runDiff('p1', 'D', { ruleId: 'far', versionA: 'draft', versionB: 'draft', input: {} }, P.none), /not found/); });
test('simulation: only the person who started an upload adds to it', async () => {
  const f = await simulation.fileStart({ projectId: 'p1', name: 'a.csv' }, P.viewer); get('simFile', f.id).status = 'UPLOADING'; const part = { base64: Buffer.from('a').toString('base64') };
  await simulation.filePart(f.id, part, P.viewer); await assert.rejects(simulation.filePart(f.id, part, P.owner), (e: any) => status(e) === 403); await assert.rejects(simulation.fileDone(f.id, P.owner), (e: any) => status(e) === 403);
});
change('optimisation: write the candidate into the rules', ['policy', 'gold'], u => optimise.createDraft('op1', 0, u), { before: () => { db('simulation').push({ id: 'op1', projectId: 'p1', kind: 'OPTIMISE', name: 'O', status: 'SUCCESS', createdAt: new Date(), result: { points: [{ v: [700] }] },
  config: { topicId: 't1', params: [{ id: 'x', label: 'x', kind: 'cell', ruleId: 'calc', path: 'lines.0.expr', from: 9, to: 12, original: '650', current: 650 }] } }); } });
change('monitoring: what a product is watched for', ['policy', 'gold'], u => monitor.setProfile('t1', { expectedBad: 0.02 }, u));
change('monitoring: the expected level', ['policy', 'gold'], u => monitor.takeExpected('t1', 'tests', u));
change('assistant: a draft with rules', ['policy', 'shared'], u => cowork.apply({ projectId: 'p1', newTerms: [{ term: 'branch', path: 'branch' }] as any, rules: [{ name: 'Only web', sentence: SENTENCE }] as any }, u).then(r => assert.deepEqual(r.errors, [])));

test('scorecards: Risk makes one from a product calculation; which version the product runs is the choice of the product', async () => {
  setTeams([{ name: 'Risk Modeling', members: ['models'] }, { name: 'Credit Policy', members: ['policy'] }]);
  const make = (u: any) => scorecards.create({ ruleId: 'calc', code: 'SC', outputs: { score: 'approved' } } as any, u);
  await assert.rejects(make(P.policy), (e: any) => status(e) === 403); await make(P.models);
  const item = db('rule').find(r => r.outputSchema?.['x-contract']); db('ruleVersion').push({ id: 'sv2', ruleId: item.id, version: 2, status: 'PUBLISHED', definition: calc(655), createdAt: new Date() });
  const adopt = (u: any) => scorecards.adopt(item.id, { topicId: 't1', version: 2, force: true }, u);
  await assert.rejects(adopt(P.models), (e: any) => status(e) === 403); await adopt(P.policy);
  assert.equal(get('rule', 'calc').libraryRef.pin, 2);
});

// ---------------------------------------------------------------- data addresses
change('data: file templates', ['policy', 'data'], u => route(dataRoutes, 'post', '/file-templates', { params: {}, body: { projectId: 'p1', code: 'c', spec: { sheets: [] } }, user: u }));
const template = { before: () => { db('fileTemplate').push({ id: 'ft1', projectId: 'p1', code: 'c', name: 'c', spec: {}, version: 1 }); } };
change('data: change a file template', ['policy', 'data'], u => route(dataRoutes, 'put', '/file-templates/:id', { params: { id: 'ft1' }, body: { name: 'd' }, user: u }), template);
change('data: remove a file template', ['policy', 'data'], u => route(dataRoutes, 'delete', '/file-templates/:id', { params: { id: 'ft1' }, user: u }), template);
change('data: an event', ['policy', 'data', 'integration'], u => route(dataRoutes, 'post', '/events', { params: {}, body: { projectId: 'p1', event: 'x' }, user: u }));
change('data: use another snapshot', ['policy', 'data'], u => route(dataRoutes, 'post', '/datasets/:id/snapshots/:sid/activate', { params: { id: 'd1', sid: 'sn1' }, user: u }), { before: () => { db('datasetSnapshot').push({ id: 'sn1', datasetId: 'd1', status: 'VALIDATED', rowCount: 0, createdAt: new Date() }); } });
change('data: run a data flow', ['policy', 'data', 'integration'], u => route(dataRoutes, 'post', '/flows/:id/run', { params: { id: 'f2' }, user: u }));
