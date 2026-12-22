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
import { runTopic } from '../platform/topic-run.js';

for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
{ const make = prisma.reviewRequest.create as any; Object.assign(prisma.reviewRequest, { create: (a: any) => make({ ...a, data: { status: 'PENDING', ...a.data } }) }); }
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
const approve = async () => { await wait(); await live.approveProduct('t1', ((await gov.submit({ targetType: 'topic', targetId: 't1' }, boss)) as any).id, person2); await wait(); };
const CALL = { source: 'return await DR.solve("shared", input);' };
const stops = (words: RegExp) => (e: any) => { assert.equal(e.code, 'STEP_FAILED', e.message); assert.match(e.message, words); return true; };
let boss: any, person2: any;

beforeEach(async () => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV; boss = person('boss', 'ADMIN'); person2 = person('second', 'ADMIN', { canApprove: true });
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
  for (const [cells, words] of [[['branch', 'GROUP: West'], /The group "West"/], [['@lost', '> 0'], /The word "lost"/], [['amount', '> @lost * 2'], /The word "lost"/]] as [[string, string], RegExp][]) {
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
  await live.readAgain('far'); assert.deepEqual(await ask(), [0, 'Approve']);
});
test('the approval that came last counts: of the rule, then of the product', async () => {
  const s = await newList(); await publish('shared', raises('M1', ['branch', 'GROUP: North'])); await call(); const b2 = () => outcome({ branch: 'B2' });
  await list('Branches', ['B1', 'B2'], { id: s.id }); await wait(); assert.deepEqual(await b2(), ['Approve', null]);
  await publish('shared', raises('M1', ['branch', 'GROUP: North'], ['age', '-'])); assert.deepEqual(await b2(), ['Decline', 'M1']);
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
