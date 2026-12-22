// npx tsx --test src/__tests__/live-use.test.ts
// Ordinary edits never break a live product. What a product needs while it answers callers (its steps, the rules and flows they call,
// the names they are called by, its live settings, its address behind the gateway) is not taken away without saying which product needs it.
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
import * as table from '../platform/product-settings.js';
import * as gateway from '../platform/gateway-flow.js';
import * as library from '../platform/library.js';
import * as ops from '../platform/ops.js';
import * as templates from '../platform/topic-templates.js';
import { invalidateArtifacts, callsFrom } from '../platform/runner.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { inMode, planOrNull } from '../platform/served.js';
import { servingPin } from '../platform/units.js';
import { runTopic } from '../platform/topic-run.js';

const any: any = prisma;
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
const defaults: Record<string, any> = { reviewRequest: { status: 'PENDING', signedOffAt: null, decidedAt: null }, rule: { status: 'DRAFT', version: 1, tags: [], topicId: null, folderId: null, alias: null, locked: false, library: false, libraryRef: null }, flow: { status: 'DRAFT', version: 0, tags: [], locked: false }, topic: { shape: 'questions', stages: null, settings: null, approved: null, approvedVersion: 0, deletedAt: null }, vocabularyTerm: { deletedAt: null, aggregate: null, valueSetId: null }, reasonCode: { deletedAt: null }, deletedItem: { restoredAt: null, deletedAt: new Date() }, auditLog: {} };
for (const [t, d] of Object.entries(defaults)) { const make = any[t].create; Object.assign(any[t], { create: (a: any) => make({ ...a, data: { ...d, ...(t === 'auditLog' && { createdAt: new Date() }), ...a.data } }) }); }

let seq = 0;
const row = (t: string, id: string) => db(t).find(r => r.id === id); const now = () => ({ createdAt: new Date(1_700_000_000_000 + ++seq * 1000), updatedAt: new Date(Date.now() + ++seq) });
const T = () => row('topic', 't1');
const calc = (name: string, expr: string) => ({ lines: [{ name, expr }] });
const script = (body: string) => ({ source: body });
const call = (ref: string) => script(`const r = await DR.solve('${ref}', input); return { said: r.said };`);
const typeOf = (d: any) => (d.lines ? 'FORMULA' : d.source ? 'SCRIPT' : d.graph ? 'RULE_FLOW' : 'DECISION_TABLE');
function rule(id: string, topicId: string | null, definition: any, o: any = {}) { db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: id, type: typeOf(definition), status: 'DRAFT', version: 1, tags: [], definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdById: 'cp', locked: false, library: false, topicId, libraryRef: null, reviewState: null, folderId: null, ...now(), ...o }); }
function publish(id: string, definition?: any, version = 1) { const r = row('rule', id); if (definition) Object.assign(r, { definition, type: typeOf(definition) }); Object.assign(r, { status: 'PUBLISHED', version });
  db('ruleVersion').push({ id: `v-${id}-${version}`, ruleId: id, version, status: 'PUBLISHED', definition: structuredClone(r.definition), inputSchema: null, outputSchema: null, ruleVariables: r.ruleVariables, createdById: 'cp', ...now() }); }
const made = (id: string, topicId: string | null, definition: any, o: any = {}) => { rule(id, topicId, definition, o); publish(id); };
const graphOf = (...steps: any[]) => { const nodes = [{ id: 'i', type: 'input' }, ...steps.map((s, n) => ({ id: `s${n}`, ...s })), { id: 'o', type: 'output' }]; return { nodes, edges: nodes.slice(1).map((n, k) => ({ id: `e${k}`, source: nodes[k].id, target: n.id })) }; };
function flow(id: string, topicId: string | null, graph: any = graphOf(), o: any = {}) {
  db('flow').push({ id, projectId: 'p1', slug: id, alias: null, name: id, kind: 'DECISION', status: 'PUBLISHED', topicId, version: 1, graph, inputSchema: null, outputSchema: null, tags: [], locked: false, reviewState: null, folderId: null, ...now(), ...o }); db('flowVersion').push({ id: `fv-${id}-1`, flowId: id, version: 1, status: 'PUBLISHED', graph: structuredClone(graph), ...now() }); }
const setting = (id: string, name: string, values: any, tunable = true) => db('productSetting').push({ id, projectId: 'p1', name, values, tunable, position: 0, deletedAt: null, ...now() });
const approval = (on: boolean) => { const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: on }; };
const ask = async (input: any = { score: 100 }, topicId = 't1') => { invalidateArtifacts(); return (await runTopic(topicId, input, { serve: true, scorecards: false })).output; };
const closed = () => { for (const q of db('reviewRequest')) if (q.targetType === 'topic' && q.status === 'PENDING') q.status = 'APPROVED'; };   // as Approvals closes the request: an open one keeps the product as it was sent
const approve = async (id = 't1') => { await live.approveProduct(id, ((await gov.submit({ targetType: 'topic', targetId: id }, cp)) as any).id, appr); closed(); gateway.invalidateGateway(); };
const step = (...items: string[]) => { const s = T().stages.find((x: any) => x.id === 'b'); s.items.push(...items); };
const refused = (words: RegExp, status = 409) => (e: any) => { assert.equal(e.statusCode, status, e.stack); assert.match(e.message, words); return true; };
const bundle = (parts: any): any => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'elsewhere', project: 'x', environment: 'UAT' }, parts });
let cp: any, appr: any, boss: any;

beforeEach(() => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV; gateway.invalidateGateway(); invalidateArtifacts();
  [cp, appr] = ['cp', 'appr'].map(x => person(x)); boss = person('boss', 'ADMIN');
  setTeams([['Credit Policy', 'cp'], ['Policy Approver', 'appr']].map(([name, m]) => ({ name, members: [m] }))); approval(true);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 'a', name: 'Policy', items: ['ko'] }, { id: 'b', name: 'Score', items: ['calc'] }], settings: null, deletedAt: null, approved: { before: '2026-01-01T00:00:00.000Z' }, approvedVersion: 0, ...now() });
  made('ko', 't1', calc('ko', 'score < 500')); made('calc', 't1', calc('approved', 'score >= 650'));
});

// ---------------------------------------------------------------- the product itself
test('a product that answers callers is not removed; once it is approved without steps it is', async () => {
  await assert.rejects(topics.remove('t1', cp), refused(/Gold Card answers callers.*take every rule and flow out of it.*approved/)); assert.equal(T().deletedAt, null); assert.equal(db('deletedItem').length, 0); assert.equal((await ask()).ko, true);
  await topics.setStages('t1', { stages: [{ id: 'a', name: 'Policy', items: [] }] }, cp); await assert.rejects(topics.remove('t1', cp), refused(/Gold Card/));
  await approve(); await topics.remove('t1', cp); assert.ok(T().deletedAt);
});
test('a product nobody approved, and any product without approval, is removed as before', async () => {
  db('ruleVersion').length = 0; await topics.remove('t1', cp); assert.ok(T().deletedAt);
  reset(); approval(false); boss = person('boss', 'ADMIN'); db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...now() }); made('ko', 't1', calc('ko', '1'));
  await topics.remove('t1', boss); assert.ok(T().deletedAt);
});
test('a product a live release answers for is not removed', async () => {
  await ask(); await topics.setStages('t1', { stages: [{ id: 'a', name: 'Policy', items: [] }] }, cp); await approve();
  db('release').push({ id: 'rel', projectId: 'p1', name: 'R1', status: 'PUBLISHED', manifest: { content: { topics: [{ id: 't1' }], rules: [{ id: 'ko', key: 'ko', name: 'ko', type: 'FORMULA', topic: 't1', definition: calc('ko', '1') }], flows: [] } }, ...now() }); const e: any = { id: 'e1', projectId: 'p1', slug: 'uat', name: 'UAT', releaseId: null, overrides: { units: { 'product:Gold Card': { releaseId: 'rel' } } }, ...now() }; db('environment').push(e);
  await assert.rejects(topics.remove('t1', cp), refused(/Release R1 is live and answers for Gold Card/)); e.overrides = {}; await topics.remove('t1', cp);
});
test('what a removed product needs to come back is not deleted while it can be brought back', async () => {
  await ask(); T().deletedAt = new Date(); for (const id of ['ko', 'calc']) row('rule', id).topicId = null;
  db('deletedItem').push({ id: 'd1', workspaceId: 'ws1', kind: 'topic', itemId: 't1', name: 'Gold', projectId: 'p1', snapshot: { ruleIds: ['ko', 'calc'], flowIds: [] }, restoredAt: null, deletedAt: new Date() });
  await assert.rejects(rules.deleteRule('ko', boss), refused(/Gold Card is in Deleted items and needs "ko"/));
  row('deletedItem', 'd1').deletedAt = new Date('2020-01-01'); await rules.deleteRule('ko', boss);
});

// ---------------------------------------------------------------- what its steps call
const shared = (o: any = {}) => made('shared', null, calc('said', '1'), o);
const all = async (id: string, words: RegExp) => { await assert.rejects(rules.deleteRule(id, boss), refused(words)); await assert.rejects(rules.updateRule(id, { status: 'ARCHIVED' }, boss), refused(words)); assert.equal(row('rule', id).status, 'PUBLISHED'); };
test('a rule a script step calls is not deleted, archived or renamed', async () => {
  shared({ alias: 'risk' }); made('scr', 't1', call('risk')); step('scr'); assert.equal((await ask()).said, 1);
  await all('shared', /"shared" cannot be .*Gold Card answers callers with it.*"scr" calls it/);
  for (const change of [() => rules.setAlias('shared', 'other', boss), () => rules.updateRule('shared', { alias: 'other' } as any, boss)]) await assert.rejects(change(), refused(/"risk".*Gold Card.*"scr".*by this name/));
  assert.equal(row('rule', 'shared').alias, 'risk'); await rules.setAlias('shared', 'risk', boss); assert.equal((await ask()).said, 1);
  // approved without the call: it is free
  publish('scr', script('return { said: 2 };'), 2); await rules.setAlias('shared', 'other', boss); await rules.updateRule('shared', { status: 'ARCHIVED' }, boss); await rules.deleteRule('shared', boss); assert.equal((await ask()).said, 2);
});
test('a name nobody calls it by changes freely', async () => {
  shared({ alias: 'risk' }); made('scr', 't1', call('shared')); step('scr'); await rules.setAlias('shared', 'other', boss); assert.equal((await ask()).said, 1);
});
test('only what is approved counts: a call in a draft does not hold a rule', async () => {
  shared(); made('scr', 't1', script('return { said: 2 }; // DR.solve("shared")')); step('scr'); row('rule', 'scr').definition = call('shared'); await rules.deleteRule('shared', boss);
});
test('a name the script works out from its own texts counts, and so does one kept in its variables', async () => {
  shared(); made('two', null, calc('said', '2')); made('scr', 't1', script('const by = { a: "shared" }; const f = DR.solve; return { said: (await f(input.score > 1 ? by.a : vars.next, input)).said };'), { ruleVariables: { next: 'two' } }); step('scr');
  await all('shared', /"scr" calls it/); await all('two', /"scr" calls it/);
});
test('a flow step: the rules and sub-flows it calls, however deep', async () => {
  made('deep', null, calc('said', '1')); made('mid', null, { graph: graphOf({ type: 'ruleCall', data: { ruleSlug: 'deep' } }) }); made('each', null, calc('x', '1')); made('extra', null, calc('x', '1')); flow('list', null);
  flow('sub', null, graphOf({ type: 'ruleCall', data: { ruleSlug: 'mid' } })); flow('main', 't1', graphOf({ type: 'callDecisionFlow', data: { flow: 'sub' } }, { type: 'forEach', data: { flow: 'list' } }, { type: 'forEach', data: { rule: 'each' } }, { type: 'decisionEngine', data: { mode: 'rules', rules: ['extra'] } }));
  for (const [id, by] of [['mid', 'sub'], ['deep', 'mid'], ['each', 'main'], ['extra', 'main']]) await all(id, new RegExp(`Gold Card.*"${by}" calls it`));
  for (const id of ['sub', 'list']) { const why = refused(new RegExp(`"${id}" cannot be.*Gold Card.*"main" calls it`)); await assert.rejects(flows.deleteFlow(id, boss), why); await assert.rejects(flows.archiveFlow(id, boss), why); await assert.rejects(flows.updateFlow(id, { status: 'ARCHIVED' }, boss), why); assert.equal(row('flow', id).status, 'PUBLISHED'); }
});
test('from another project of the organization, and the person reads which one', async () => {
  made('far', null, calc('said', '3'), { projectId: 'p2' }); made('scr', 't1', call('p2/far')); step('scr'); assert.equal((await ask()).said, 3);
  await all('far', /Gold Card \(project Cards\) answers callers with it/);
  // another organization has nothing to do with it
  made('own', null, calc('said', '3'), { projectId: 'x1', slug: 'far' }); db('workspaceMember').push({ id: 'm-x', workspaceId: 'ws2', userId: 'boss', role: 'ADMIN', createdAt: new Date() }); const w = row('workspace', 'ws2'); w.settings = { requireApproval: true };
  await rules.deleteRule('own', { ...boss, tenant: { id: 'ws2', slug: 'other', role: 'ADMIN' } });
});
test('a rule that only a live release still calls is not deleted', async () => {
  shared(); made('scr', 't1', call('shared')); step('scr'); await ask(); publish('scr', script('return { said: 2 };'), 2);
  db('release').push({ id: 'rel', projectId: 'p1', name: 'R1', status: 'PUBLISHED', manifest: { content: { topics: [{ id: 't1' }], rules: [{ id: 'scr', key: 'scr', name: 'scr', type: 'SCRIPT', definition: call('shared') }], flows: [] } }, ...now() });
  const e: any = { id: 'e1', projectId: 'p1', slug: 'uat', name: 'UAT', releaseId: null, overrides: { units: { 'product:Gold Card': { canary: { releaseId: 'rel', percent: 5 } } } }, ...now() }; db('environment').push(e);
  await all('shared', /"scr" calls it/);
  // what it holds itself is not deleted either
  T().stages[1].items = ['calc']; await approve(); await assert.rejects(rules.deleteRule('scr', boss), refused(/Release R1 is live and holds "scr"/)); e.overrides = {}; await rules.deleteRule('shared', boss);
});
test('the rules a product runs before and after its decision behind the gateway', async () => {
  shared(); T().settings = { gateway: { enabled: true, before: ['shared'] } }; await all('shared', /Gold Card.*the decision gateway calls it/);
});
test('without approval called rules and flows are deleted, archived and renamed as before', async () => {
  approval(false); shared({ alias: 'risk' }); flow('sub', null); made('scr', 't1', call('risk')); flow('main', 't1', graphOf({ type: 'callDecisionFlow', data: { flow: 'sub' } })); step('scr');
  await rules.setAlias('shared', 'other', boss); await rules.updateRule('shared', { status: 'ARCHIVED' }, boss); await rules.deleteRule('shared', boss); await flows.deleteFlow('sub', boss);
});
test('another rule does not take over the name a live product calls', async () => {
  made('far', null, calc('said', '3'), { projectId: 'p2' }); made('scr', 't1', call('far')); step('scr'); shared(); assert.equal((await ask()).said, 3);
  await assert.rejects(rules.setAlias('shared', 'far', boss), refused(/"far" is the name of another rule.*Gold Card/));
  const fresh: any = await rules.createRule({ project_id: 'p1', name: 'Far', type: 'FORMULA' }, boss); assert.deepEqual([fresh.slug, fresh.alias], ['far-1', 'far-1']); assert.equal((await ask()).said, 3);
  await assert.rejects(ops.applyBundle('p1', bundle({ rules: [{ key: 'far', name: 'far', type: 'FORMULA', definition: calc('said', '9') }] }), boss), refused(/Nothing was imported.*"far".*Gold Card/)); assert.equal((await ask()).said, 3);
});

test('a rule that comes back from the trash does not take over such a name either', async () => {
  made('mine', null, calc('said', '9'), { slug: 'far', alias: 'far' }); approval(false); const { deletedItem } = await rules.deleteRule('mine', boss); approval(true);
  made('far', null, calc('said', '3'), { projectId: 'p2' }); made('scr', 't1', call('far')); step('scr'); assert.equal((await ask()).said, 3);
  await trash.restore('ws1', deletedItem, boss); assert.match(row('rule', 'mine').slug, /^far-restored-/); assert.equal(row('rule', 'mine').alias, null); assert.equal((await ask()).said, 3);
});

// ---------------------------------------------------------------- live settings
const save = (name: string, values: any = { 'Gold Card': 650 }) => table.save({ projectId: 'p1', rows: [{ id: 's1', name, values }] }, cp);
test('a live setting that a live product reads keeps its name', async () => {
  setting('s1', 'min score', { 'Gold Card': 650 }); Object.assign(row('rule', 'calc'), { definition: calc('approved', 'score >= min score of this product') }); row('ruleVersion', 'v-calc-1').definition = calc('approved', 'score >= min score of this product');
  await assert.rejects(save('minimum score'), refused(/"min score" is a live setting that Gold Card reads \(in "calc"\)/)); assert.equal(row('productSetting', 's1').name, 'min score'); assert.equal((await ask({ score: 700 })).approved, true);
  await save('Min Score'); assert.equal((await ask({ score: 700 })).approved, true);
  // no longer read by what is approved: free
  publish('calc', calc('approved', 'score >= 650'), 2); await save('minimum score'); assert.equal(row('productSetting', 's1').name, 'minimum score'); assert.equal((await ask({ score: 700 })).approved, true);
});
test('a live setting read by a rule the product calls counts; one nobody reads, and a name inside another name, do not', async () => {
  setting('s1', 'cut off', { 'Gold Card': 650 }); setting('s2', 'score', { 'Gold Card': 5 }); setting('s3', 'min score', { 'Gold Card': 5 });
  made('shared', null, calc('said', 'cut off of this product + min score of this product')); made('scr', 't1', call('shared')); step('scr'); assert.equal((await ask({ score: 1, product: 'Gold Card' })).said, 655);
  await assert.rejects(save('limit'), refused(/Gold Card reads \(in "shared"\)/)); await table.save({ projectId: 'p1', rows: [{ id: 's2', name: 'points', values: { 'Gold Card': 5 } }] }, cp);
  approval(false); await save('limit');
});

// ---------------------------------------------------------------- the address behind the gateway
const behind = (o: any = {}) => { T().settings = { gateway: { enabled: true, requestSchema: { type: 'object' }, ...o } }; };
const product = async (key: string) => { gateway.invalidateGateway(); return (await gateway.route('p1', { body: { product: key } })).route?.topicId ?? null; };
const keys = async () => { gateway.invalidateGateway(); return [...(await gateway.routes('p1')).keys()]; };
const through = async (key: string, graph: any) => { gateway.invalidateGateway(); invalidateArtifacts(); const run = { projectId: 'p1' }; const { solve, callFlow } = callsFrom(run, []); return inMode('served', () => runFlow(graph, { params: {}, headers: {}, body: { product: key, score: 100 } }, solve, { ...run, trace: [], callFlow })) as any; };
test('a renamed product keeps its address until the new name is approved, and the old one goes on afterwards', async () => {
  behind(); const g = gateway.gatewayGraph('Gateway', 'decisions'); g.nodes[1].data.branches = [gateway.productBranch('gold-card', 'Gold Card')] as any; g.edges.push({ id: 'r1', source: 'route', target: 'check', sourceHandle: 'p-gold-card', targetHandle: 'l' });
  assert.equal((await through('gold-card', g)).status, 200); await topics.update('t1', { product: 'Gold Plus' }, cp);
  assert.deepEqual([await keys(), await product('gold-card'), await product('gold-plus')], [['gold-card'], 't1', null]); assert.equal((await through('gold-card', g)).status, 200);
  await approve(); assert.deepEqual([await keys(), await product('gold-card'), await product('gold-plus')], [['gold-plus'], 't1', 't1']);
  const old = await through('gold-card', g); assert.deepEqual([old.status, old.body.product, old.body.outputs.ko], [200, 'gold-plus', true]);
  // the new address finds the branch the gateway already has for this product
  assert.equal((await gateway.branchFor('p1', g.nodes[1].data.branches as any, { body: { product: 'gold-plus' } }))?.id, 'p-gold-card'); assert.equal(await gateway.branchFor('p1', g.nodes[1].data.branches as any, { body: { product: 'none' } }), undefined);
  // renamed again: both old addresses answer
  await topics.update('t1', { product: 'Gold Max' }, cp); await approve(); assert.deepEqual([await keys(), await product('gold-card'), await product('gold-plus')], [['gold-max'], 't1', 't1']);
});
test('the address of a product without a product name follows its name in the same way', async () => {
  T().product = null; behind(); await topics.update('t1', { name: 'Silver' }, cp); assert.equal(await product('gold'), 't1'); await approve(); assert.equal(await product('gold'), 't1'); assert.equal(await product('silver'), 't1');
});
test('an old address is not given to another product', async () => {
  behind(); await topics.update('t1', { product: 'Gold Plus' }, cp); await approve();
  db('topic').push({ id: 't2', projectId: 'p1', name: 'New', product: 'Gold Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...now() }, { id: 't3', projectId: 'p1', name: 'Other', product: 'Silver Card', shape: 'questions', stages: null, settings: { gateway: { enabled: true } }, deletedAt: null, approved: null, approvedVersion: 0, ...now() });
  await assert.rejects(gateway.addToGateway('t2', { publish: false }, boss), refused(/"gold-card".*Gold Plus/)); assert.equal(row('topic', 't2').settings, null);
  await assert.rejects(topics.update('t3', { product: 'Gold Card' }, boss), refused(/"gold-card".*Gold Plus/)); assert.equal(await product('gold-card'), 't1');
  // a product made from it has its own address only
  row('topic', 't2').product = null; T().stages = null; T().shape = 'questions'; const n = await library.newProduct({ topicId: 't1', product: 'Gold Mini', modes: { ko: 'own', calc: 'own' } }, boss); assert.deepEqual([row('topic', n.id).settings.gateway.enabled, row('topic', n.id).settings.gateway.aliases], [true, undefined]);
});
test('an import neither moves the address nor takes the product off the gateway', async () => {
  behind(); await ask(); const file = { key: 'Gold', name: 'Gold', product: 'Gold Plus', shape: 'steps', stages: structuredClone(T().stages), settings: { noReason: { outcome: 'Refer' } } };
  await ops.applyBundle('p1', bundle({ topics: [file] }), boss); assert.equal(T().product, 'Gold Plus'); assert.deepEqual(await keys(), ['gold-card']); await approve(); assert.deepEqual([await product('gold-card'), await product('gold-plus')], ['t1', 't1']);
});
test('without approval a rename moves the address at once', async () => {
  approval(false); behind(); await topics.update('t1', { product: 'Gold Plus' }, cp); assert.deepEqual([await product('gold-card'), await product('gold-plus')], [null, 't1']);
});

// ---------------------------------------------------------------- import, templates
const imports = (o: any = {}) => bundle({ rules: [{ key: 'ko', name: 'ko', type: 'SCRIPT', topic: 'Gold', definition: script('return { ko: false };'), ...o }] });
test('an import does not change the type of a rule that has an approved version', async () => {
  await assert.rejects(ops.applyBundle('p1', imports(), boss), refused(/Nothing was imported.*"ko" is a formula here.*script/)); assert.deepEqual([row('rule', 'ko').type, row('rule', 'ko').status, (await ask()).ko], ['FORMULA', 'PUBLISHED', true]);
  assert.match((await ops.previewImport('p1', imports(), boss)).rows.find(r => r.key === 'ko')!.note!, /formula.*script/);
  await ops.applyBundle('p1', imports(), boss, { skip: ['rules:ko'] }); assert.equal((await ask()).ko, true); await ops.applyBundle('p1', imports({ type: 'FORMULA', definition: calc('ko', '1') }), boss); assert.equal((await ask()).ko, true);
});
test('a rule nobody approved, and any rule without approval, takes the type of the file', async () => {
  rule('new', 't1', calc('new', '1')); await ops.applyBundle('p1', imports({ key: 'new', name: 'new' }), boss); assert.equal(row('rule', 'new').type, 'SCRIPT');
  approval(false); await ops.applyBundle('p1', imports(), boss); assert.equal(row('rule', 'ko').type, 'SCRIPT');
});
const reads = (id: string, d: any) => { row('rule', id).definition = d; row('ruleVersion', `v-${id}-1`).definition = structuredClone(d); };
test('a product made from a template keeps what live products answer with first', async () => {
  reads('ko', calc('ko', 'age + 0')); db('vocabularyTerm').push({ id: 'w', projectId: 'p1', term: 'age', path: 'age', type: 'text', aggregate: null, values: [], unit: null, valueSetId: null, deletedAt: null, ...now() });
  await templates.start({ projectId: 'p1', template: 'eligibility', name: 'New one' }, boss); assert.equal(row('vocabularyTerm', 'w').type, 'number'); assert.deepEqual(live.keptOf(T())!.lists.words.filter(w => w.path === 'age').map(w => [w.term, w.type]), [['age', 'text']]);
});
test('a product made from another one does so too', async () => {
  reads('ko', calc('ko', 'score < cut off of this product')); setting('s1', 'cut off', { 'Gold Card': 500 }, false); T().stages = null; T().shape = 'questions';
  await library.newProduct({ topicId: 't1', product: 'Gold Mini', modes: { ko: 'own', calc: 'own' } }, boss); assert.deepEqual(live.keptOf(T())!.values[0].values, { 'Gold Card': 500 }); assert.deepEqual(row('productSetting', 's1').values, { 'Gold Card': 500, 'Gold Mini': 500 });
});

// ---------------------------------------------------------------- found in the same round, fixed elsewhere
test('whoever puts an archived rule back by discarding its draft does not approve the product', async () => {
  const both = person('both'); setTeams([{ name: 'Credit Policy', members: ['cp', 'both'] }, { name: 'Policy Approver', members: ['appr', 'both'] }]); T().shape = 'questions'; T().stages = null; await ask();
  await rules.updateRule('ko', { status: 'ARCHIVED' }, cp); await approve(); assert.equal('ko' in (await ask()), false); await new Promise(f => setTimeout(f, 5)); await rules.discardDraft('ko', both);
  const r: any = await gov.submit({ targetType: 'topic', targetId: 't1' }, cp); assert.match((await gov.gate(r.id, both)).blocks.join(), /someone else approves/); assert.deepEqual((await gov.gate(r.id, appr)).blocks, []);
});
test('a flow the live release holds goes on after it is archived and the product is approved without it', async () => {
  flow('f1', 't1'); T().shape = 'questions'; T().stages = null; await ask(); const defs = ['ko', 'calc'].map(id => ({ id, key: id, name: id, type: 'FORMULA', topic: 't1', definition: structuredClone(row('rule', id).definition) }));
  db('release').push({ id: 'rel-f', projectId: 'p1', name: 'R1', status: 'PUBLISHED', manifest: { content: { key: 'Gold Card', topics: [{ id: 't1', shape: 'questions', stages: null, settings: null }], rules: defs, flows: [{ id: 'f1', key: 'f1', name: 'f1', graph: structuredClone(row('flow', 'f1').graph) }], settings: [] } }, ...now() });
  db('environment').push({ id: 'env-f', projectId: 'p1', slug: 'stage-f', name: 'STAGE-F', releaseId: null, overrides: { units: { 'product:Gold Card': { releaseId: 'rel-f' } } }, ...now() });
  await flows.archiveFlow('f1', boss); await approve(); const plan = await servingPin.run({ environment: 'STAGE-F' }, () => planOrNull(T()));
  assert.equal(plan?.release?.name, 'R1'); assert.deepEqual([Object.keys(plan!.flows), Object.keys(plan!.rules).sort()], [['f1'], ['calc', 'ko']]);
});
