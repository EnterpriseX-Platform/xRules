// npx tsx --test src/__tests__/freeze.test.ts
// A project that is frozen while it moves from another system: every write that changes what it decides is refused with the days and the
// reason, everything else goes on. Who may set and end a freeze, who is named in it, and what the audit trail keeps.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { localStamp } from '../utils/stamp.js';
import * as freezes from '../services/freeze.js';
import * as gov from '../services/governance.service.js';
import * as rules from '../services/rules.service.js';
import * as flows from '../services/flows.service.js';
import * as folders from '../services/folders.service.js';
import * as models from '../services/models.service.js';
import * as datasets from '../services/datasets.service.js';
import * as sims from '../services/simulations.service.js';
import * as trash from '../services/trash.service.js';
import * as topics from '../platform/topics.js';
import * as templates from '../platform/topic-templates.js';
import * as library from '../platform/library.js';
import * as vocab from '../platform/vocabulary.js';
import * as sets from '../platform/value-sets.js';
import * as reasons from '../platform/reasons.js';
import * as settings from '../platform/product-settings.js';
import * as limits from '../platform/limits.js';
import * as scorecards from '../platform/scorecards.js';
import * as optimise from '../platform/optimise.js';
import * as cowork from '../platform/cowork.js';
import * as ops from '../platform/ops.js';
import * as ml from '../platform/ml.js';
import * as testing from '../platform/testing.js';
import * as monitor from '../platform/decision-monitor.js';
import * as simulation from '../platform/simulation.js';
import * as experiments from '../platform/experiments.js';
import * as shadow from '../platform/shadow.js';
import { importFile } from '../platform/migrate/index.js';
import { runTopic } from '../platform/topic-run.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (q: any) => { const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: q.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return Array.from(m, ([id, version]) => ({ [k]: id, _max: { version } })); } });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const calc = (n: number) => ({ lines: [{ name: 'approved', expr: `score >= ${n}` }] });
const SENTENCE = 'IF channel IS "Web" THEN FAIL "Not on the web" LEVEL ERROR CODE C1';
const day = (n: number) => localStamp(new Date(Date.now() + n * 86_400_000)).slice(0, 10);
const frozen = (o: any = {}) => { db('projectFreeze').length = 0; db('projectFreeze').push({ id: 'fz', projectId: 'p1', fromDay: day(-1), toDay: day(5), reason: 'Compared with the old system', exceptions: [], setBy: 'boss', setAt: new Date(), ...o }); };
const logged = (action: string) => db('auditLog').filter(a => a.action === action);
const refused = (p: Promise<any>, code: number, why: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e?.statusCode ?? e?.status, code, e.stack); assert.match(e.message, why); return true; });
const held = (p: Promise<any>, what = '') => assert.rejects(p, (e: any) => { assert.equal(e?.code, 'PROJECT_FROZEN', `${what}: ${e.stack}`); assert.equal(e.statusCode, 409); assert.match(e.message, /^Rules of this project are frozen from .+: Compared with the old system/); return true; }, `${what} should wait`);
const review = (on: boolean) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: on }; };
let P: Record<string, any>;

function world() {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.DISPLAY_TZ; review(false);
  P = { ann: person('ann'), bob: person('bob', 'MEMBER', { canApprove: true }), eve: person('eve', 'VIEWER'), pa: person('pa', 'MEMBER', { project: 'ADMIN' }), boss: person('boss', 'OWNER') };
  const at = { createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) };
  const rule = (id: string, o: any = {}) => db('rule').push({ id, projectId: 'p1', slug: id, name: id, type: 'FORMULA', status: 'DRAFT', version: 1, tags: [], definition: calc(650), createdById: 'boss', locked: false, library: false, topicId: null, libraryRef: null, ...at, ...o });
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 's1', name: 'Check', items: ['calc'] }], settings: null, deletedAt: null, ...at });
  rule('calc', { topicId: 't1' }); rule('free'); rule('item', { library: true, status: 'PUBLISHED' }); rule('step', { topicId: 't1', status: 'PUBLISHED', libraryRef: { itemId: 'item', mode: 'use', pin: 1, version: 1 } });
  db('ruleVersion').push({ id: 'iv1', ruleId: 'item', version: 1, status: 'PUBLISHED', definition: calc(650), ...at }, { id: 'cv1', ruleId: 'calc', version: 1, status: 'PUBLISHED', definition: calc(600), ...at });
  const flow = (id: string, kind: string, o: any = {}) => db('flow').push({ id, projectId: 'p1', slug: id, name: id, kind, topicId: null, status: 'DRAFT', version: 1, graph: { nodes: [], edges: [] }, tags: [], ...at, ...o });
  flow('f1', 'DECISION', { topicId: 't1' }); flow('f2', 'DATA'); flow('f3', 'DECISION', { status: 'ARCHIVED' });
  db('vocabularyTerm').push({ id: 'w1', projectId: 'p1', term: 'channel', path: 'channel', type: 'text', values: ['Web'], valueSetId: null, deletedAt: null, aggregate: null });
  db('valueSet').push({ id: 'vs1', projectId: 'p1', name: 'Channels', columns: [], groups: {}, rows: [{ code: 'WEB', label: 'Web' }], version: 1, deletedAt: null });
  db('reasonCode').push({ id: 'rc1', projectId: 'p1', code: 'R01', text: 'Low score', outcome: 'Decline', result: null, priority: 1, deletedAt: null });
  db('productSetting').push({ id: 'ps1', projectId: 'p1', name: 'max DSR', values: { 'Gold Card': 0.5 }, tunable: false, position: 0, deletedAt: null, updatedAt: at.updatedAt });
  db('decisionLimit').push({ id: 'l1', projectId: 'p1', topicId: 't1', draft: { name: 'Highest DSR', when: 'DSR > 0.6', effect: 'watch' }, live: null, version: 0, createdById: 'boss', deletedAt: null, ...at });
  db('model').push({ id: 'm1', projectId: 'p1', slug: 'm1', name: 'Default risk', type: 'ML', status: 'DRAFT', version: '0', config: {}, metadata: {}, createdById: 'boss', ...at });
  db('testCase').push({ id: 'c1', projectId: 'p1', name: 'c1', targetType: 'rule', targetId: 'calc', ruleId: 'calc', input: {}, expectations: [], deletedAt: null });
  db('dataset').push({ id: 'd1', projectId: 'p1', slug: 'd1', name: 'Applicants', format: 'json', inline: [], rowCount: 0, ...at });
  db('decisionMonitorProfile').push({ topicId: 't1', projectId: 'p1', scoreField: null, limitField: null, approveOutcomes: ['Approve'], keyFields: [], cuts: {}, expected: null });
  db('experiment').push({ id: 'e1', projectId: 'p1', topicId: 't1', name: 'E', status: 'RUNNING', percent: 10, changes: { calc: { name: 'calc', champion: calc(650), challenger: calc(600) } }, createdAt: new Date() });
  db('folder').push({ id: 'fo1', projectId: 'p1', name: 'Folder', parentId: null, position: 0, _count: { rules: 0, flows: 0, children: 0 }, ...at });
  db('deletedItem').push({ id: 'del1', workspaceId: 'ws1', projectId: 'p1', kind: 'rule', itemId: 'old', name: 'old', restoredAt: null, deletedAt: new Date(), snapshot: { rule: null, projectId: 'p1', topicId: null, tags: [] } });
}
beforeEach(world);

// ---------------------------------------------------------------- which days
test('both days count, on the calendar of the organization', async () => {
  frozen({ fromDay: '2027-03-01', toDay: '2027-03-15' }); const on = async (at: string) => !!(await freezes.frozenOn('p1', [], new Date(at)));
  // Bangkok is seven hours ahead
  assert.deepEqual([await on('2027-02-28T16:59:59Z'), await on('2027-02-28T17:00:00Z'), await on('2027-03-15T16:59:59Z'), await on('2027-03-15T17:00:00Z')], [false, true, true, false]);
  process.env.DISPLAY_TZ = 'America/New_York'; try { assert.deepEqual([await on('2027-03-01T04:59:59Z'), await on('2027-03-01T05:00:00Z')], [false, true]); } finally { delete process.env.DISPLAY_TZ; }
  assert.equal(await freezes.frozenOn('p2', [], new Date('2027-03-05T00:00:00Z')), null, 'another project is not frozen');
});
test('the days read like a sentence', () => {
  assert.equal(freezes.daysText('2027-03-01', '2027-03-15'), 'from 1 Mar to 15 Mar 2027'); assert.equal(freezes.daysText('2026-12-20', '2027-01-04'), 'from 20 Dec 2026 to 4 Jan 2027'); assert.equal(freezes.daysText('2027-03-01', '2027-03-01'), 'on 1 Mar 2027');
});
test('several projects at once: only those that are frozen today', async () => {
  frozen(); db('projectFreeze').push({ id: 'f2', projectId: 'p2', fromDay: day(2), toDay: day(3), reason: 'x', exceptions: [] });
  assert.deepEqual([...await freezes.frozenAmong(['p1', 'p2', 'p1'])], ['p1']); assert.equal((await freezes.frozenAmong([])).size, 0);
});

// ---------------------------------------------------------------- what waits
const HELD: [string, (u: any) => Promise<any>, (() => void)?][] = [
  ['a new rule', u => rules.createRule({ project_id: 'p1', name: 'N', type: 'FORMULA', topic_id: 't1' }, u)],
  ['an edit of a rule', u => rules.updateRule('calc', { definition: calc(1) } as any, u)],
  ['the name of a rule', u => rules.updateRule('calc', { name: 'Other', tags: [] } as any, u)],
  ['the short name of a rule', u => rules.setAlias('calc', 'cut-off', u)],
  ['a rule deleted', u => rules.deleteRule('calc', u)],
  ['an earlier version of a rule', u => rules.restoreRuleVersion('calc', 1, u)],
  ['a draft thrown away', u => rules.discardDraft('calc', u)],
  ['a rule put live without approval', u => rules.publishRule('calc', u)],
  ['a new decision flow', u => flows.createFlow({ projectId: 'p1', name: 'N', topicId: 't1', kind: 'DECISION' } as any, u)],
  ['an edit of a decision flow', u => flows.updateFlow('f1', { graph: { nodes: [{ id: 'n' }], edges: [] } }, u)],
  ['a decision flow put live', u => flows.publishFlow('f1', undefined, u)],
  ['a decision flow archived', u => flows.archiveFlow('f1', u)],
  ['an archived decision flow back', u => flows.restoreFlow('f3', {}, u)],
  ['a decision flow deleted', u => flows.deleteFlow('f1', u)],
  ['a new product', u => topics.create({ projectId: 'p1', name: 'New', product: 'Gold Card' }, u)],
  ['the steps of a product', u => topics.setStages('t1', { stages: [{ name: 'One', items: ['calc'] }] }, u)],
  ['the settings of a product', u => topics.update('t1', { settings: { noReason: 'Refer' } }, u)],
  ['the name of a product', u => topics.update('t1', { name: 'Gold 2' }, u)],
  ['a product deleted', u => topics.remove('t1', u)],
  ['a rule moved to a product', u => topics.assign({ kind: 'rule', id: 'free', topicId: 't1' }, u)],
  ['a product from a template', u => templates.start({ projectId: 'p1', template: 'loan', name: 'T' }, u)],
  ['a product from another', u => library.newProduct({ topicId: 't1', product: 'Silver Card', name: 'S' }, u)],
  ['a rule moved to the library', u => library.moveToLibrary({ ruleIds: ['calc'] }, u)],
  ['the name of a shared rule', u => library.rename('item', { name: 'Item 2' }, u)],
  ['a shared rule used in a product', u => library.reference({ topicId: 't1', itemId: 'item' }, u)],
  ['how a step follows a shared rule', u => library.setRef('step', { mode: 'own' }, u)],
  ['a line of a shared rule', u => library.toggleLine('step', { key: 'n:approved', off: true }, u)],
  ['a newer version of a shared rule', u => library.takeNew('step', { force: true }, u)],
  ['an edit of a word', u => vocab.upsertTerm({ id: 'w1', projectId: 'p1', term: 'channel', path: 'channel', type: 'number' }, u)],
  ['another word for data that has one', u => vocab.upsertTerm({ projectId: 'p1', term: 'way in', path: 'channel', type: 'number' }, u)],
  ['a word removed', u => vocab.deleteTerm('w1', u)],
  ['words imported over one that is there', u => vocab.bulkTerms({ projectId: 'p1', terms: [{ term: 'branch', path: 'branch' }, { term: 'channel', path: 'way' }] }, u)],
  ['another word imported for data that has one', u => vocab.bulkTerms({ projectId: 'p1', terms: [{ term: 'way in', path: 'channel', type: 'number' }] }, u)],
  ['a value more of a word', u => vocab.addValue({ projectId: 'p1', path: 'channel', value: 'Branch' }, u)],
  ['a sentence saved as a rule (assistant, MCP)', u => vocab.saveRule({ projectId: 'p1', name: 'Only web', sentence: SENTENCE }, u)],
  ['a new list', u => sets.saveSet({ projectId: 'p1', name: 'Branches', rows: [{ code: 'A', label: 'A' }] }, u)],
  ['an edit of a list', u => sets.saveSet({ projectId: 'p1', id: 'vs1', name: 'Channels', rows: [{ code: 'WEB', label: 'Internet' }] }, u)],
  ['a list removed', u => sets.removeSet('vs1', u)],
  ['a list back', u => sets.restoreSet('vs1', u), () => { get('valueSet', 'vs1').deletedAt = new Date(); }],
  ['a reason', u => reasons.save({ projectId: 'p1', id: 'rc1', code: 'R01', text: 'Score too low' }, u)],
  ['reasons imported', u => reasons.bulk({ projectId: 'p1', rows: [{ code: 'R03', text: 'Other' }] }, u)],
  ['a reason removed', u => reasons.remove('rc1', u)],
  ['the settings table', u => settings.save({ projectId: 'p1', rows: [{ id: 'ps1', name: 'max DSR', values: { 'Gold Card': 0.6 } }] }, u)],
  ['a setting removed', u => settings.remove(['ps1'], u)],
  ['a setting back', u => settings.restore(['ps1'], u), () => { get('productSetting', 'ps1').deletedAt = new Date(); }],
  ['a number made a setting', u => settings.makeSetting({ ruleId: 'calc', line: 0, from: 9, to: 12, name: 'cut-off' } as any, u)],
  ['which settings are live settings', u => ops.markTunable({ projectId: 'p1', ids: ['ps1'], tunable: true }, u)],
  ['a new limit', u => limits.create({ projectId: 'p1', topicId: 't1', name: 'Other', when: 'DSR > 0.6', effect: 'watch' } as any, u)],
  ['an edit of a limit', u => limits.update('l1', { when: 'DSR > 0.9' } as any, u)],
  ['a limit removed', u => limits.remove('l1', u)],
  ['a limit put live without approval', u => limits.submit('l1', undefined, u)],
  ['a scorecard', u => scorecards.create({ ruleId: 'calc', code: 'SC', outputs: { score: 'approved' } } as any, u)],
  ['the settings of a model', u => models.updateModel('m1', { config: { inputMap: { a: 'b' } } }, u)],
  ['a model deleted', u => models.deleteModel('m1', u)],
  ['a bundle, also from git', u => ops.applyBundle('p1', { format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'elsewhere', project: 'x', environment: 'UAT' }, parts: { reasonCodes: [{ key: 'R09', text: 'New', outcome: 'Decline', priority: 1 }] } } as any, u)],
  ['a file of another system into this project', u => importFile({ projectId: 'p1', name: 'x', text: 'x', fileName: 'x.xml' } as any, u, u.tenant)],
  ['a draft of the assistant', u => cowork.apply({ projectId: 'p1', rules: [{ name: 'Only web', sentence: SENTENCE }] } as any, u)],
  ['a candidate of an optimisation', u => optimise.createDraft('op1', 0, u), () => { db('simulation').push({ id: 'op1', projectId: 'p1', kind: 'OPTIMISE', name: 'O', status: 'SUCCESS', createdAt: new Date(), result: { points: [{ v: [700] }] }, config: { topicId: 't1', params: [{ id: 'x', label: 'x', kind: 'cell', ruleId: 'calc', path: 'lines.0.expr', from: 9, to: 12, original: '650', current: 650 }] } }); }],
  ['a deleted rule back', u => trash.restore('ws1', 'item:del1', u)],
];
const bundle = (parts: any): any => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'elsewhere', project: 'x', environment: 'UAT' }, parts });
const TRIGGER = { nodes: [{ id: 't', type: 'trigger' }], edges: [] };
const WHAT = ['topic', 'rule', 'ruleVersion', 'flow', 'flowVersion', 'vocabularyTerm', 'valueSet', 'reasonCode', 'productSetting', 'decisionLimit', 'model', 'project', 'deletedItem', 'reviewRequest', 'auditLog'];
const written = () => JSON.stringify(WHAT.map(t => db(t)));
for (const [what, run, before] of HELD) test(`waits: ${what}`, async () => {
  before?.(); frozen(); const was = written(); await held(run(P.boss), what); assert.equal(written(), was, 'nothing is written');
  // neither before the first day, nor after the last one, nor for somebody who is named
  for (const o of [{ fromDay: day(1) }, { fromDay: day(-9), toDay: day(-1) }, { exceptions: [{ userId: 'boss', why: 'does the move' }] }]) { world(); before?.(); frozen(o); await run(P.boss).catch((e: any) => assert.notEqual(e?.code, 'PROJECT_FROZEN', `${what}: ${e.stack}`)); }
});
test('who may not do it is told that, not that it is frozen', async () => {
  frozen(); await refused(rules.updateRule('calc', { definition: calc(1) } as any, P.eve), 403, /./); await refused(topics.create({ projectId: 'p1', name: 'N' }, P.eve), 403, /./); await refused(reasons.remove('rc1', P.eve), 403, /./);
});
test('a person who is named changes a rule, everybody else reads who that is', async () => {
  frozen({ exceptions: [{ userId: 'bob', why: 'does the move' }] }); await rules.updateRule('calc', { definition: calc(700) } as any, P.bob); assert.match(JSON.stringify(get('rule', 'calc').definition), /700/);
  await assert.rejects(rules.updateRule('calc', { definition: calc(1) } as any, P.ann), /old system\. bob may change them$/);
});
test('another project goes on', async () => { frozen(); await reasons.save({ projectId: 'p2', code: 'R1', text: 'x' }, P.ann); assert.equal(db('reasonCode').filter(r => r.projectId === 'p2').length, 1); });

// ---------------------------------------------------------------- what goes on
const OPEN: [string, (u: any) => Promise<any>][] = [
  ['new words imported', u => vocab.bulkTerms({ projectId: 'p1', terms: [{ term: 'branch', path: 'branch' }] }, u)],
  ['tags, notes and folders', async u => { await rules.updateRule('calc', { tags: ['a'], description: 'x' } as any, u); await flows.updateFlow('f1', { tags: ['a'] }, u); await topics.update('t1', { goal: 'Fewer losses' }, u); await folders.moveItem('rule', 'calc', 'fo1', u); }],
  ['a lock', u => rules.setLock('calc', true, u)],
  ['flows that decide nothing', u => flows.updateFlow('f2', { graph: { nodes: [{ id: 't', type: 'trigger' }], edges: [] } }, u)],
  ['a bundle of flows that decide nothing', async u => {
    await ops.applyBundle('p1', bundle({ flows: [{ key: 'f2', name: 'f2', kind: 'DATA', graph: TRIGGER }] }), u); assert.deepEqual(get('flow', 'f2').graph, TRIGGER);
    // neither a decision flow in the file, nor one that is here
    for (const f of [{ key: 'f2', name: 'f2', kind: 'DECISION', graph: {} }, { key: 'f1', name: 'f1', kind: 'DATA', graph: TRIGGER }]) await held(ops.applyBundle('p1', bundle({ flows: [f] }), u), `${f.key} as ${f.kind}`);
  }],
  ['a model back to a version that was live before', async u => {
    const version = (id: string, v: number, status: string) => db('modelVersion').push({ id, modelId: 'm1', version: v, status, config: { algorithm: 'logistic' }, report: {}, error: null, createdById: 'boss', trainedAt: new Date(), publishedAt: null, createdAt: new Date(), updatedAt: new Date() });
    version('mv1', 1, 'RETIRED'); version('mv2', 2, 'PUBLISHED'); version('mv3', 3, 'READY');
    await held(ml.publish('mv3', u), 'a new version'); await ml.publish('mv1', u); assert.deepEqual(['mv1', 'mv2', 'mv3'].map(id => get('modelVersion', id).status), ['PUBLISHED', 'RETIRED', 'READY']);
  }],
  ['a word nobody reads yet', u => vocab.upsertTerm({ projectId: 'p1', term: 'branch', path: 'branch' }, u)],
  ['what a product is watched for', async u => { await monitor.setProfile('t1', { expectedBad: 0.02 }, u); assert.ok(db('decisionMonitorProfile')[0].expectedBad); }],
  ['alerts', async u => { await monitor.addAlert({ metric: 'decision_psi', topicId: 't1', threshold: 0.2 }, u); assert.equal(db('alertRule').length, 1); }],
  ['test cases', async u => { await testing.createCase({ name: 'x', targetType: 'rule', targetId: 'calc', input: {}, expectations: [{ kind: 'equals', path: 'approved', value: true }], projectId: 'p1' } as any, u); await testing.updateCase('c1', { name: 'y' }, u); }],
  ['data sets', async u => { await datasets.create({ projectId: 'p1', name: 'New', inline: [] }, u); await datasets.update('d1', { name: 'X' }, u); await datasets.remove('d1', u); }],
  ['two versions side by side', async u => { assert.equal((await sims.runDiff('p1', 'D', { ruleId: 'calc', versionA: 1, versionB: 'draft', input: { score: 620 } }, u)).status, 'success'); }],
  // past the freeze it stops at the data set, which has no rows
  ['a simulation', u => refused(simulation.create({ topicId: 't1', versions: ['draft'], source: { kind: 'dataset', dataset: 'd1' } }, u), 400, /rows/)],
  ['running beside the old system', async u => { await shadow.start('t1', {}, u); assert.equal(db('shadowRun').length, 1); await shadow.end('t1', u); }],
  ['asking for a new share, and stopping a challenger', async u => { await experiments.request('e1', { action: 'split', percent: 50 } as any, u); await experiments.request('e1', { action: 'pause' }, u); assert.equal(db('reviewRequest').at(-1).snapshot.action, 'pause'); }],
];
for (const [what, run] of OPEN) test(`goes on: ${what}`, async () => { frozen(); await run(['alerts', 'flows that decide nothing', 'a bundle of flows that decide nothing'].includes(what) ? P.boss : P.ann); });   // integration is no work of an editor
test('goes on: decisions on calls', async () => {
  frozen(); db('experiment').length = 0; get('flow', 'f1').topicId = null;   // its flow is empty: a step that fails gives no decision
  const { output }: any = await runTopic('t1', { score: 700 }, { serve: true, scorecards: false } as any); assert.equal(output.approved, true);
});

// ---------------------------------------------------------------- approvals
const sent = async (targetId: string, by: any): Promise<string> => (await gov.submit({ targetType: 'rule', targetId }, by)).id;
const waits = async (id: string, who = P.boss) => (await gov.gate(id, who)).blocks.some((b: string) => /^Rules of this project are frozen/.test(b));
test('what puts a change live cannot be approved, whatever it is a change of', async () => {
  frozen(); const soon = new Date(Date.now() + 2 * 86_400_000).toISOString(), after = new Date(Date.now() + 9 * 86_400_000).toISOString(); const ask = freezes.frozenApproval; let n = 0;
  const of = (targetType: string, snapshot: any = {}, targetId = 'x', o: any = {}) => ask({ projectId: 'p1', targetType, targetId, submittedById: 'ann', snapshot, ...o }, P.boss).then(x => { n++; return !!x; });
  for (const t of ['rule', 'topic', 'limit', 'model_version', 'model_change', 'adaptive_snapshot', 'scorecard_version', 'split_change']) assert.equal(await of(t), true, t);
  assert.deepEqual([await of('decision_flow', {}, 'f1'), await of('decision_flow', {}, 'f2')], [true, false], 'only a flow that decides');
  assert.deepEqual([await of('experiment', { action: 'promote' }), await of('experiment', { action: 'split', percent: 20 }), await of('experiment', { action: 'split', percent: 0 }), await of('experiment', { action: 'pause' }), await of('experiment', { action: 'rollback' })], [true, true, false, false, false]);
  for (const t of ['param_change', 'unit_activate']) { const k = t === 'param_change' ? 'effectiveAt' : 'at'; assert.deepEqual([await of(t), await of(t, { [k]: soon }), await of(t, { [k]: after }), await of(t, { [k]: '2020-01-01T00:00:00Z' })], [true, true, false, true], t); }
  for (const t of ['rollback', 'unit_rollback', 'unit_release', 'api_spec', 'release_promote']) assert.equal(await of(t), false, t);
  db('modelVersion').push({ id: 'mv1', modelId: 'm1', version: 1, status: 'RETIRED' }, { id: 'mv3', modelId: 'm1', version: 3, status: 'READY' }); assert.deepEqual([await of('model_version', {}, 'mv1'), await of('model_version', {}, 'mv3')], [false, true], 'a version that was live before goes back');
  assert.ok(n > 20); assert.equal(await of('rule', {}, 'x', { projectId: 'p2' }), false);
});
test('the approver reads why; the one who was named may approve, and what he asked for may be approved', async () => {
  frozen({ exceptions: [{ userId: 'bob', why: 'does the move' }] }); review(true); const one = await sent('calc', P.ann), two = await sent('free', P.bob);
  assert.equal(await waits(one), true); await refused(gov.decide(one, 'APPROVED', undefined, P.boss), 409, /Cannot approve: .*Rules of this project are frozen/); assert.equal(get('reviewRequest', one).status, 'PENDING');
  assert.equal(await waits(one, P.bob), false); assert.equal(await waits(two), false);
});
test('asking, writing on a request, sending it back and taking it back go on', async () => {
  frozen(); review(true); const one = await sent('calc', P.ann), two = await sent('free', P.ann); assert.equal(get('reviewRequest', one).status, 'PENDING');
  await gov.comment(one, 'After the freeze', P.ann); await gov.signOff(two, undefined, P.boss); assert.equal(get('reviewRequest', two).signedOffBy, 'boss@x');
  await gov.decide(one, 'REJECTED', 'later', P.boss); await gov.withdraw(two, undefined, P.ann); assert.deepEqual([one, two].map(id => get('reviewRequest', id).status), ['REJECTED', 'WITHDRAWN']);
});

// ---------------------------------------------------------------- a fix session
const session = (userId: string) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, breakglass: { members: [userId], sessions: [{ id: 's', userId, email: `${userId}@x`, reason: 'x', minutes: 60, status: 'ACTIVE', requestedAt: new Date().toISOString(), startedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() }] } }; };
test('a fix session passes, for the person who has it', async () => {
  frozen(); session('boss'); await rules.updateRule('calc', { definition: calc(1) } as any, P.boss); assert.match(JSON.stringify(get('rule', 'calc').definition), />= 1"/); await held(rules.updateRule('calc', { definition: calc(2) } as any, P.ann));
});

// ---------------------------------------------------------------- the library
test('a shared rule of another project that is approved does not change a frozen project', async () => {
  const next = () => { get('rule', 'item').definition = calc(700); get('rule', 'item').version = 2; db('ruleVersion').push({ id: 'iv2', ruleId: 'item', version: 2, status: 'PUBLISHED', definition: calc(700), createdAt: new Date() }); };
  get('rule', 'item').projectId = 'p2'; get('rule', 'step').libraryRef.pin = 'latest'; next(); frozen(); await library.refreshUsers('item'); assert.deepEqual(get('rule', 'step').definition, calc(650));
  db('projectFreeze').length = 0; await library.refreshUsers('item'); assert.match(JSON.stringify(get('rule', 'step').definition), /700/);
});
test('in the project of the shared rule itself its steps follow: who approved it was asked', async () => {
  get('rule', 'step').libraryRef.pin = 'latest'; get('rule', 'item').definition = calc(700); get('rule', 'item').version = 2; db('ruleVersion').push({ id: 'iv2', ruleId: 'item', version: 2, status: 'PUBLISHED', definition: calc(700), createdAt: new Date() });
  frozen(); await library.refreshUsers('item'); assert.match(JSON.stringify(get('rule', 'step').definition), /700/);
});

// ---------------------------------------------------------------- who sets one, and what is kept
const ONE = () => ({ from: day(0), to: day(10), reason: ' Compared with the old system ', exceptions: [{ userId: 'bob', why: ' does the move ' }] });
test('an administrator of the project sets a freeze, everybody who sees the project reads it, and it holds at once', async () => {
  const f: any = await freezes.setFreeze('p1', ONE(), P.pa);
  assert.deepEqual([f.from, f.to, f.reason, f.exceptions, f.setBy, f.active], [day(0), day(10), 'Compared with the old system', [{ userId: 'bob', why: 'does the move', name: 'bob' }], 'pa', true]);
  assert.deepEqual((await freezes.getFreeze('p1', P.eve))!.reason, f.reason); await held(rules.updateRule('calc', { definition: calc(1) } as any, P.ann));
  const [a] = logged('project.freeze'); assert.equal(a.details.before, null); assert.deepEqual(a.details.after, { from: day(0), to: day(10), reason: f.reason, exceptions: [{ userId: 'bob', why: 'does the move' }] }); assert.equal(a.userId, 'pa');
});
test('it is changed in place, ended before its last day, and the audit trail keeps both', async () => {
  await freezes.setFreeze('p1', ONE(), P.pa); await freezes.setFreeze('p1', { ...ONE(), to: day(20), exceptions: [] }, P.boss); assert.equal(db('projectFreeze').length, 1);
  const last = logged('project.freeze').at(-1); assert.deepEqual([last.details.before.to, last.details.after.to, last.details.after.exceptions], [day(10), day(20), []]);
  assert.equal(await freezes.endFreeze('p1', P.pa), null); assert.equal(logged('project.unfreeze')[0].details.before.to, day(20)); assert.equal(await freezes.getFreeze('p1', P.ann), null);
  await rules.updateRule('calc', { definition: calc(1) } as any, P.ann); await refused(freezes.endFreeze('p1', P.pa), 404, /Freeze/);
});
test('one that is still to come is shown and holds nothing yet; one that is over is gone', async () => {
  frozen({ fromDay: day(2) }); assert.equal((await freezes.getFreeze('p1', P.ann))!.active, false); await rules.updateRule('calc', { definition: calc(1) } as any, P.ann);
  frozen({ fromDay: day(-9), toDay: day(-1) }); assert.equal(await freezes.getFreeze('p1', P.ann), null); await freezes.setFreeze('p1', ONE(), P.pa); assert.equal(db('projectFreeze').length, 1);
});
test('an editor or a viewer sets and ends none; a project of another organization is not found', async () => {
  for (const who of [P.ann, P.eve]) await refused(freezes.setFreeze('p1', ONE(), who), 403, /./);
  assert.equal(db('projectFreeze').length, 0); frozen(); for (const who of [P.ann, P.eve]) await refused(freezes.endFreeze('p1', who), 403, /./); assert.equal(db('projectFreeze').length, 1);
  for (const run of [() => freezes.getFreeze('x1', P.boss), () => freezes.setFreeze('x1', ONE(), P.boss), () => freezes.endFreeze('x1', P.boss)]) await refused(run(), 404, /./);
});
test('what is asked for is checked', async () => {
  const set = (o: any) => freezes.setFreeze('p1', { ...ONE(), ...o }, P.pa);
  await refused(set({ from: '2027-02-30' }), 400, /First day: give a day/); await refused(set({ to: '' }), 400, /Last day: give a day/); await refused(set({ from: day(3), to: day(2) }), 400, /before the first day/);
  await refused(set({ from: day(-5), to: day(-1) }), 400, /has passed/); await refused(set({ to: day(400) }), 400, /at most 366 days/); await refused(set({ reason: '  ' }), 400, /Give the reason/);
  await refused(set({ exceptions: 'bob' }), 400, /list of people/); await refused(set({ exceptions: [{ userId: 'bob', why: '' }] }), 400, /Say why bob@x/); await refused(set({ exceptions: [{ userId: 'nobody', why: 'x' }] }), 404, /Person/);
  await refused(set({ exceptions: [{ userId: 'eve', why: 'x' }] }), 400, /eve@x cannot change rules/); await refused(set({ exceptions: [{ userId: 'bob', why: 'x' }, { userId: 'bob', why: 'y' }] }), 400, /named twice/);
  assert.equal(db('projectFreeze').length, 0); assert.equal(logged('project.freeze').length, 0); await set({ to: day(0) }); assert.equal(db('projectFreeze').length, 1, 'one day is enough');
});
test('teams change nothing about it: who may edit there is asked first, then the freeze', async () => {
  setTeams([{ name: 'Credit Policy', members: ['ann'] }, { name: 'Policy Approver', members: ['bob'] }]); frozen();
  await held(rules.updateRule('calc', { definition: calc(1) } as any, P.ann)); await refused(rules.updateRule('calc', { definition: calc(1) } as any, P.bob), 403, /./);
});
