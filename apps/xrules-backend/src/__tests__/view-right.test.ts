// npx tsx --test src/__tests__/view-right.test.ts
// The right "View" of a team on rules, flows, products, data sets and connections. Lists leave out what a person may not view,
// one item is refused, a person in no team works as before. The last tests call every GET address of the Studio.
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { errorHandler } from '../middleware/errorHandler.js';
import routes from '../routes/index.js';
import * as rules from '../services/rules.service.js';
import * as flows from '../services/flows.service.js';
import * as datasets from '../services/datasets.service.js';
import * as connections from '../services/connections.service.js';
import * as jobs from '../services/jobs.service.js';
import * as topics from '../platform/topics.js';
import * as library from '../platform/library.js';
import * as settings from '../platform/product-settings.js';
import * as gate from '../platform/gate.js';
import * as simulation from '../platform/simulation.js';
import * as monitor from '../platform/monitor.js';
import * as dashboards from '../platform/dashboards.js';
import * as explore from '../platform/explore.js';
import * as sims from '../services/simulations.service.js';
import { suggest } from '../platform/vocabulary.js';
import { exportBundle } from '../platform/ops.js';
import { home } from '../platform/home.js';
import { journey, journeys } from '../platform/journey.js';
import { links, termUsage } from '../platform/links.js';
import { usedBy } from '../platform/scope.js';
import { projectDrd } from '../services/tools.service.js';

// what each item holds starts with a word of its own, so that an answer shows whose content is in it
const MARK = { product: 'PRODUCTMARK', shared: 'SHAREDMARK', integration: 'HUBMARK', data: 'DATAMARK' };
const ALL = ['products', 'shared_rules', 'integration', 'data', 'models', 'release', 'live_params'];
const view = (areas: string[]) => Object.fromEntries(areas.map(a => [a, ['view']]));
const but = (...areas: string[]) => view(ALL.filter(a => !areas.includes(a)));
const TEAMS: Record<string, any> = {
  nothing: {}, noproducts: but('products', 'release', 'live_params'), noshared: but('shared_rules'), nohub: but('integration'), nodata: but('data', 'models'),
  policy: { products: ['edit'] }, integrator: { integration: ['edit'] }, keeper: { data: ['edit'] }, scorer: { models: ['edit'] }, releaser: { release: ['release'] }, gold: { products: ['view'] }, reader: { data: ['view'] },
};
let P: Record<string, any>; let sql: { text: string; params: any[] }[] = [];
const at = new Date(1_700_000_000_000); const day = { createdAt: at, updatedAt: at };

beforeEach(() => {
  reset(); sql = [];
  P = Object.fromEntries(Object.keys(TEAMS).map(k => [k, person(k)])); P.none = person('none'); P.owner = person('owner', 'OWNER');
  setTeams(Object.entries(TEAMS).map(([k, rights]) => ({ id: k, name: k, members: [k], rights: { data: [], ...rights }, products: k === 'gold' ? [`${MARK.product} Gold`] : [] })) as any);
  Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (text: string, ...params: any[]) => { sql.push({ text, params }); return []; }, configurable: true });
  Object.defineProperty(prisma, '$executeRawUnsafe', { value: async () => 0, configurable: true });
  const line = (word: string) => ({ lines: [{ name: 'approved', expr: `score >= 1 and ${word} = 1` }] });
  const topic = (id: string, product: string, items: string[]) => db('topic').push({ id, projectId: 'p1', name: `${MARK.product} ${product}`, product: `${MARK.product} ${product}`, goal: MARK.product, shape: 'steps', stages: [{ id: `s-${id}`, name: `${MARK.product} step`, items }], settings: null, deletedAt: null, ...day });
  topic('t1', 'Gold', ['calc', 'step']); topic('t2', 'Silver', ['calc2']);
  const rule = (id: string, word: string, o: any = {}) => db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: `${word} ${id}`, description: word, type: 'FORMULA', status: 'PUBLISHED', reviewState: null, version: 1, tags: [], definition: line(word), inputSchema: { type: 'object' }, outputSchema: null, createdById: 'owner', locked: false, library: false, libraryRef: null, topicId: null, folderId: null, ...day, ...o });
  rule('calc', MARK.product, { topicId: 't1' }); rule('calc2', MARK.product, { topicId: 't2' }); rule('step', MARK.product, { topicId: 't1', libraryRef: { itemId: 'item', mode: 'use', pin: 'latest', version: 1 } });
  rule('free', MARK.shared); rule('item', MARK.shared, { library: true }); rule('card', 'MODELMARK', { type: 'SCORECARD', definition: { attributes: [] } });
  for (const r of db('rule')) db('ruleVersion').push({ id: `v-${r.id}`, ruleId: r.id, version: 1, status: 'PUBLISHED', definition: r.definition, message: null, changeStats: null, createdAt: at });
  const flow = (id: string, word: string, kind: string, o: any = {}) => db('flow').push({ id, projectId: 'p1', slug: id, name: `${word} ${id}`, description: word, kind, topicId: null, folderId: null, status: 'PUBLISHED', reviewState: null, version: 1, tags: [], graph: { nodes: [{ id: 'n1', type: 'start', data: { label: word } }], edges: [] }, inputSchema: null, outputSchema: null, schedule: null, challenger: null, lastRunAt: null, ...day, ...o });
  flow('fp', MARK.product, 'DECISION', { topicId: 't1' }); flow('fi', MARK.integration, 'DECISION', { graph: { nodes: [{ id: 'n1', type: 'rule', data: { rule: 'free' } }, { id: 'n2', type: 'lookup', data: { dataset: 'applicants' } }], edges: [] } });
  flow('fd', 'FILLMARK', 'DATA'); flow('ft', MARK.integration, 'TRIGGER', { graph: { nodes: [{ id: 'n1', type: 'trigger', data: { type: 'kafka', topic: MARK.integration, connection: 'core' } }] } });
  for (const f of db('flow')) db('flowVersion').push({ id: `v-${f.id}`, flowId: f.id, version: 1, status: 'PUBLISHED', graph: f.graph, inputSchema: null, outputSchema: null, message: null, createdAt: at });
  db('dataset').push({ id: 'd1', projectId: 'p1', slug: 'applicants', name: `${MARK.data} list`, format: 'json', schema: null, uri: null, inline: [{ who: MARK.data }], rowCount: 1, keyFields: ['who'], piiFields: [], activeSnapshotId: 'sn1', ...day });
  db('datasetSnapshot').push({ id: 'sn1', datasetId: 'd1', status: 'ACTIVE', rowCount: 1, report: { note: MARK.data }, createdAt: at, activatedAt: at }); db('datasetRow').push({ id: 'dr1', snapshotId: 'sn1', idx: 0, key: 'a', data: { who: MARK.data } });
  db('connection').push({ id: 'c1', projectId: 'p1', slug: 'core', name: `${MARK.integration} core`, type: 'POSTGRES', meta: { note: MARK.integration, lastTest: { ok: false } }, configEnc: '', ...day });
  db('fileTemplate').push({ id: 'tpl1', projectId: 'p1', code: 'A', name: 'Layout', spec: {}, version: 1, ...day });
  db('productSetting').push({ id: 'ps1', projectId: 'p1', name: 'max DSR', values: { [`${MARK.product} Gold`]: 0.5, [`${MARK.product} Silver`]: 0.4 }, tunable: false, position: 0, deletedAt: null, ...day });
  db('vocabularyTerm').push({ id: 'w1', projectId: 'p1', term: 'approved', path: 'approved', type: 'boolean', values: null, valueSetId: 'vs1', deletedAt: null, aggregate: null, ...day });
  db('valueSet').push({ id: 'vs1', projectId: 'p1', name: 'Yes or no', columns: [], groups: {}, rows: [], version: 1, deletedAt: null, ...day });
  const run = (id: string, o: any) => db('execution').push({ id, status: 'SUCCESS', ruleId: null, flowId: null, projectId: 'p1', targetType: null, apiKeyId: null, lineage: null, duration: 5, environment: 'default', findings: [], error: null, ...o, createdAt: at });
  run('e-topic', { targetType: 'topic', lineage: { topicId: 't1' }, input: { a: MARK.product }, output: { a: MARK.product } }); run('e-rule', { ruleId: 'free', input: { a: MARK.shared }, output: { a: MARK.shared } }); run('e-flow', { flowId: 'fi', input: {}, output: { a: MARK.integration } });
  db('job').push({ id: 'j1', projectId: 'p1', flowId: 'fi', state: 'COMPLETED', input: { a: MARK.integration }, output: { a: MARK.integration }, error: null, startedAt: at, finishedAt: at, ...day });
  const bulk = (id: string, targetType: string, targetId: string, word: string) => db('bulkRun').push({ id, projectId: 'p1', targetType, targetId, name: `${word} run`, status: 'SUCCESS', processed: 0, total: 0, createdBy: 'owner@x', source: { sim: { versions: [{ label: word }] } }, summary: { note: word }, outcomes: {}, ...day });
  bulk('b-sim', 'simulation', 't1', MARK.product); bulk('b-rule', 'rule', 'free', MARK.shared);
  db('experiment').push({ id: 'x1', projectId: 'p1', topicId: 't1', name: `${MARK.product} test`, status: 'STOPPED', percent: 10, changes: { calc: { name: MARK.product, champion: line('a'), challenger: line('b') } }, ...day });
  db('simulation').push({ id: 'o1', projectId: 'p1', kind: 'OPTIMISE', name: `${MARK.product} search`, status: 'SUCCESS', config: { topicId: 't1', params: [] }, result: { points: [] }, ...day }, { id: 's1', projectId: 'p1', kind: 'DIFF', name: `${MARK.shared} diff`, status: 'SUCCESS', config: { ruleId: 'free' }, result: { a: MARK.shared }, ...day });
  db('dashboard').push({ id: 'db1', projectId: 'p1', name: `${MARK.product} board`, shared: true, template: false, owner: 'owner@x', topicId: 't1', source: { kind: 'decisions' }, spec: { widgets: [] }, tags: [], pins: { home: true, nav: true }, ...day });
  db('decisionMonitorProfile').push({ topicId: 't1', projectId: 'p1', scoreField: null, limitField: null, approveOutcomes: ['Approve'], keyFields: [MARK.product], cuts: {}, expected: null });
  db('monitorNotification').push({ id: 'mn1', workspaceId: 'ws1', title: `Alert: ${MARK.product}`, body: '', href: '/p/p1/monitor/decisions?topic=t1&from=a', readBy: [], createdAt: at });
  db('alertRule').push({ id: 'al1', projectId: 'hub', name: `${MARK.product}: approval rate`, metric: 'decision_approval', target: 't1', enabled: true, threshold: 1, windowMin: 60, channels: [], ...day }, { id: 'al2', projectId: 'hub', name: `${MARK.integration} unreachable`, metric: 'connection_down', target: null, enabled: true, threshold: 1, windowMin: 5, channels: [], ...day });
  db('testCase').push({ id: 'tc1', projectId: 'p1', name: 'case', targetType: 'topic', targetId: 't1', ruleId: null, input: {}, expectations: [], lastStatus: null, deletedAt: null, ...day });
  db('folder').push({ id: 'fo1', projectId: 'p1', name: 'Folder', parentId: null, position: 0, ...day, rules: db('rule').filter(r => ['calc', 'free'].includes(r.id)), flows: db('flow').filter(f => ['fp', 'fi'].includes(f.id)), children: [], _count: { rules: 2, flows: 2, children: 0 } });
  db('environment').push({ id: 'env1', projectId: 'p1', name: 'PROD', slug: 'prod', releaseId: null, settings: {}, ...day });
  db('scenario').push({ id: 'sc1', projectId: 'p1', slug: 'sc1', name: 'S', input: {}, tags: [], ...day }); db('testSuite').push({ id: 'ts1', projectId: 'p1', slug: 'ts1', name: 'T', rules: [], ...day });
  db('model').push({ id: 'm1', projectId: 'p1', slug: 'm1', name: 'Model', kind: 'ML', type: 'ML', status: 'READY', tags: [], metadata: {}, ...day }); db('modelVersion').push({ id: 'mv1', modelId: 'm1', version: 1, status: 'READY', config: {}, report: {}, ...day });
  db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', slug: 'a1', name: 'API', basePath: '/a', version: 1, status: 'DRAFT', tags: [], ...day });
  // what the pages about the project and the organization print
  for (const p of db('project')) Object.assign(p, day, { _count: { rules: 0, flows: 0, members: 0 } });
  for (const w of db('workspace')) Object.assign(w, day, { name: w.slug, plan: 'FREE', _count: { projects: 3, members: 1, apiKeys: 0 }, members: db('workspaceMember').filter(m => m.workspaceId === w.id).map(m => ({ ...m, user: db('user').find(u => u.id === m.userId) })) });
  for (const r of [...db('rule'), ...db('ruleVersion'), ...db('flow'), ...db('flowVersion')]) r.createdById = 'owner';
  db('rule').find(r => r.id === 'free').alias = 'free';
});
const forbidden = (word: string) => (e: any) => e.statusCode === 403 && new RegExp(`cannot view .*${word}`).test(e.message) || assert.fail(`${e.statusCode} ${e.message}`);
const ids = (rows: any) => (rows.items || rows).map((r: any) => r.id).sort();

// ------------------------------------------------------------------------------------------- lists and one item
test('a list leaves out what the teams of a person may not view, and never refuses', async () => {
  const seen = async (p: any) => ({ rules: ids(await rules.listRules('p1', p)), flows: ids(await flows.listFlows('p1', p)), topics: ids(await topics.list('p1', p)), sets: ids(await datasets.list('p1', p)), conns: ids(await connections.list('p1', p)) });
  const everything = { rules: ['calc', 'calc2', 'card', 'free', 'item', 'step'], flows: ['fd', 'fi', 'fp', 'ft'], topics: ['t1', 't2'], sets: ['d1'], conns: ['c1'] };
  assert.deepEqual(await seen(P.nothing), { rules: [], flows: [], topics: [], sets: [], conns: [] });
  assert.deepEqual(await seen(P.none), everything, 'a person in no team'); assert.deepEqual(await seen(P.owner), everything);
  assert.deepEqual(await seen(P.policy), { rules: ['calc', 'calc2', 'step'], flows: ['fp'], topics: ['t1', 't2'], sets: [], conns: [] }, 'edit counts as view');
  assert.deepEqual(await seen(P.integrator), { rules: [], flows: ['fd', 'fi', 'ft'], topics: [], sets: [], conns: ['c1'] });
  assert.deepEqual(await seen(P.keeper), { rules: [], flows: ['fd'], topics: [], sets: ['d1'], conns: [] }, 'who keeps the data sees the flows that fill it');
  assert.deepEqual(await seen(P.scorer), { rules: ['card'], flows: [], topics: [], sets: ['d1'], conns: [] }, 'who trains models sees the data sets');
  assert.deepEqual(await seen(P.gold), { rules: ['calc', 'step'], flows: ['fp'], topics: ['t1'], sets: [], conns: [] }, 'a team for one product');
});
test('without teams, and for a run without a person, nothing is limited', async () => {
  db('workspace').find(w => w.id === 'ws1').settings = {};
  assert.equal((await rules.listRules('p1', P.nothing)).length, 6); assert.equal((await topics.get('t1', P.nothing)).id, 't1'); assert.equal((await connections.get('c1', P.nothing)).id, 'c1');
  const { onlySeen, assertViewItem } = await import('../services/view.js'); setTeams([{ id: 'a', name: 'a', members: ['nothing'], rights: {} } as any]);
  assert.equal((await onlySeen('rule', db('rule'))).length, 6); await assertViewItem('topic', 't1', undefined);
});
test('one item is refused with 403', async () => {
  const cases: [string, any, () => Promise<any>][] = [['rule', 'calc', () => rules.getRule('calc', P.integrator)], ['rule', 'v', () => rules.getRuleVersions('free', P.policy)], ['flow', 'fi', () => flows.getFlow('fi', P.policy)], ['flow', 'fp', () => flows.getFlow('fp', P.integrator)],
    ['product', 't1', () => topics.get('t1', P.integrator)], ['product', 't2', () => topics.get('t2', P.gold)], ['data set', 'd1', () => datasets.get('d1', P.policy)], ['connection', 'c1', () => connections.get('c1', P.policy)], ['rule', 'l', () => links('rule', 'free', P.policy)], ['flow', 'j1', () => jobs.get('j1', P.policy)],
    ['product', 'sim', () => simulation.options('t1', P.integrator)], ['product', 'run', () => simulation.get('b-sim', P.integrator)], ['rule', 'info', () => library.info('item', P.policy)]];
  for (const [word, what, ask] of cases) await assert.rejects(ask, forbidden(word), String(what));
  assert.equal((await rules.getRule('calc', P.gold)).id, 'calc'); assert.equal((await flows.getFlow('fd', P.keeper)).id, 'fd'); assert.equal((await datasets.get('d1', P.scorer)).id, 'd1');
});
test('the product travels by name with its rules and flows', async () => {
  const r: any = await rules.getRule('calc', P.gold), f: any = await flows.getFlow('fp', P.gold), free: any = await rules.getRule('free', P.noproducts);
  assert.deepEqual([r.topicName, r.topicProduct, f.topicProduct, free.topicProduct ?? null], [`${MARK.product} Gold`, `${MARK.product} Gold`, `${MARK.product} Gold`, null]);
});
test('a scorecard inside a product stays closed for who may not view models', async () => {
  db('rule').find(r => r.id === 'card').topicId = 't1';
  const t: any = await topics.get('t1', P.gold); const card = t.decisions.find((d: any) => d.id === 'card'), calc = t.decisions.find((d: any) => d.id === 'calc');
  assert.deepEqual([card.name, card.canView, card.definition, calc.canView], ['MODELMARK card', false, null, true]);
});
test('names only: who builds may choose from every area, without what is inside', async () => {
  const conn: any = await connections.list('p1', P.policy, { names: '1' });
  assert.deepEqual(conn, [{ id: 'c1', name: `${MARK.integration} core`, slug: 'core', type: 'postgres', status: null, projectId: 'p1', canView: false }]);
  const list = await rules.listRules('p1', P.integrator, undefined, true) as any[]; const free = list.find(r => r.id === 'free');
  assert.equal(list.length, 6); assert.deepEqual(Object.keys(free).sort(), ['canView', 'id', 'inputSchema', 'name', 'projectId', 'reviewState', 'slug', 'status', 'topicId', 'type', 'version']); assert.equal(free.canView, false);
  assert.deepEqual((await topics.list('p1', P.releaser, true)).map(t => [t.id, t.product, t.canView, t.stages]), [['t1', `${MARK.product} Gold`, false, undefined], ['t2', `${MARK.product} Silver`, false, undefined]], 'who releases sees what goes live by name');
  assert.deepEqual(await connections.list('p1', P.releaser, { names: '1' }), []); assert.deepEqual(await datasets.list('p1', P.reader, true).then(ids), ['d1']); assert.deepEqual(await rules.listRules('p1', P.reader, undefined, true), [], 'who only reads one area gets no other names');
});

// ------------------------------------------------------------------------------------------- pages that sum up
test('used by: what the person may not view is counted, not named', async () => {
  const seen: any = await usedBy('rule', 'free', P.noshared).catch(e => e); assert.equal(seen.statusCode, 403);
  const other: any = await usedBy('rule', 'free', P.nohub); assert.deepEqual([other.flows, other.hidden], [[], 1]);
  const all: any = await usedBy('rule', 'free', P.none); assert.deepEqual([all.flows.length, all.hidden ?? 0], [1, 0]);
});
test('words, dependencies, library and settings show the visible part', async () => {
  assert.ok(!JSON.stringify(await termUsage('p1', P.noproducts)).includes(MARK.product)); assert.ok(!JSON.stringify(await projectDrd('p1', P.noproducts)).includes(MARK.product));
  const shared: any = (await library.list('p1', P.noproducts)).find(x => x.id === 'item'); assert.deepEqual([shared.canView, shared.users, shared.usersHidden], [true, [], 1]);
  const named: any = (await library.list('p1', P.policy)).find(x => x.id === 'item'); assert.deepEqual([named.canView, named.lines, named.name], [false, undefined, `${MARK.shared} item`]); assert.deepEqual(await library.list('p1', P.gold), []);
  assert.equal((await library.ripple('item', P.noproducts)).products[0].product, 'A product you cannot view');
  const sheet: any = await settings.list('p1', P.gold); assert.deepEqual([sheet.products, sheet.rows[0].values, sheet.rows[0].hidden], [[`${MARK.product} Gold`], { [`${MARK.product} Gold`]: 0.5 }, 1]);
});
test('saving the settings sheet keeps the columns the person does not see', async () => {
  db('workspace').find(w => w.id === 'ws1').settings.access.teams.find((t: any) => t.id === 'gold').rights = { products: ['view', 'edit'] };
  const gold = `${MARK.product} Gold`; await settings.save({ projectId: 'p1', rows: [{ id: 'ps1', name: 'max DSR', values: { [gold]: 0.6 } }] }, P.gold);
  assert.deepEqual(db('productSetting').find(s => s.id === 'ps1').values, { [gold]: 0.6, [`${MARK.product} Silver`]: 0.4 });
});
test('a new product is made from one the person may view', async () => {
  await assert.rejects(library.newProduct({ topicId: 't2', product: `${MARK.product} Gold` }, { ...P.gold }), (e: any) => e.statusCode === 403);
  db('workspace').find(w => w.id === 'ws1').settings.access.teams.find((t: any) => t.id === 'gold').rights = { products: ['view', 'edit'] };
  await assert.rejects(library.newProduct({ topicId: 't2', product: `${MARK.product} Gold` }, P.gold), forbidden('product')); assert.equal(db('topic').length, 2);
});
test('who releases follows every product to go-live by name, and opens none', async () => {
  assert.equal((await gate.gate('p1', `${MARK.product} Gold`, P.releaser)).product, `${MARK.product} Gold`); assert.equal((await journeys('p1', P.releaser)).length, 2); assert.equal((await journey('t1', P.releaser)).topicId, 't1');
  await assert.rejects(topics.get('t1', P.releaser), forbidden('product'));
  await assert.rejects(gate.gate('p1', `${MARK.product} Gold`, P.nothing), forbidden('go-live')); await assert.rejects(journey('t1', P.integrator), forbidden('product')); assert.equal((await journeys('p1', P.gold)).length, 1);
});
test('your own simulation run stays yours', async () => {
  db('bulkRun').find(b => b.id === 'b-sim').createdBy = 'integrator@x';
  assert.equal((await simulation.get('b-sim', P.integrator)).id, 'b-sim'); assert.equal((await simulation.list('p1', P.integrator)).length, 1); assert.deepEqual(await simulation.list('p1', P.keeper), []);
});
test('figures: the queries leave out what is hidden, and nothing for a person in no team', async () => {
  const hiddenOf = async (p: any, ask: () => Promise<any>) => { sql = []; await ask(); return sql.map(q => q.params.find((x, i) => i >= 2 && Array.isArray(x))); };
  const rowsOf = (p: any) => () => dashboards.query({ projectId: 'p1', source: { kind: 'decisions' }, widget: { type: 'table', title: '' } }, p);
  assert.deepEqual((await hiddenOf(P.none, rowsOf(P.none)))[0], []); const h = (await hiddenOf(P.gold, rowsOf(P.gold)))[0]; assert.ok(h.includes('t2') && h.includes('fi') && h.includes('calc2') && !h.includes('t1') && !h.includes('calc'));
  for (const q of await hiddenOf(P.gold, () => monitor.decisions('p1', P.gold))) assert.ok(q.includes('t2') && !q.includes('t1'));
  sql = []; await monitor.traffic('p1', P.reader); assert.deepEqual(sql[0].params[0], []); sql = []; await monitor.traffic('p1', P.integrator); assert.deepEqual(sql[0].params[0], ['p1']);
  const health = async (p: any) => { const x = await monitor.dataHealth('p1', p); return [x.datasets.length, x.connections.length]; };
  assert.deepEqual([await health(P.keeper), await health(P.integrator), await health(P.policy), await health(P.none)], [[1, 0], [0, 1], [0, 0], [1, 1]]);
});
test('explore, words from calls and simulations of a project leave out what the person may not view', async () => {
  sql = []; await explore.query({ projectId: 'p1' }, P.policy).catch(() => {}); const q = sql[0]; assert.match(q.text, /NOT \(COALESCE\(x\.item, ''\) = ANY\(\$4\)\)/); assert.ok(q.params[3].includes('free') && !q.params[3].includes('t1'));
  sql = []; await explore.query({ projectId: 'p1' }, P.none).catch(() => {}); assert.equal(sql[0].params.length, 3, 'nothing is left out for a person in no team');
  assert.equal((await explore.event('decision', 'e-topic', P.policy)).id, 'e-topic'); await assert.rejects(explore.event('decision', 'e-rule', P.policy), forbidden('rule'));
  assert.deepEqual([await suggest('p1', P.nothing), (await suggest('p1', P.none)).length], [[], 1]);
  assert.deepEqual([(await sims.list('p1', P.policy)).map(s => s.id), (await sims.list('p1', P.nothing)).length, (await sims.list('p1', P.none)).length], [['o1'], 0, 2]);
});
test('home and the export hold what the person may view', async () => {
  assert.deepEqual((await home(P.gold)).topics.map(t => t.id), ['t1']); assert.deepEqual((await home(P.keeper)).topics, []);
  db('workspace').find(w => w.id === 'ws1').settings.access.teams.find((t: any) => t.id === 'gold').rights = { products: ['view', 'edit', 'submit', 'approve'] };
  const b: any = await exportBundle({ projectId: 'p1' }, P.gold); assert.deepEqual([b.parts.topics.length, b.parts.connections, b.parts.rules.map((r: any) => r.key).sort()], [1, [], ['calc', 'step']]); assert.ok(b.leftOut > 0);
  assert.equal((await exportBundle({ projectId: 'p1' }, P.none) as any).leftOut, undefined);
});

// ------------------------------------------------------------------------------------------- every GET address
/** The GET addresses of the Studio, read from the routers: a new one is called by the tests below without being named here. */
function addresses(router: any, at = ''): string[] {
  return router.stack.flatMap((l: any) => {
    if (l.route) return l.route.methods.get ? (Array.isArray(l.route.path) ? l.route.path : [l.route.path]).map((p: string) => at + (p === '/' ? '' : p)) : [];
    const base = String(l.regexp?.source || '').replace('^', '').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/');
    return l.handle?.stack ? addresses(l.handle, at + base) : [];
  });
}
// not of the Studio: sign-in, the platform administrators, and the public API, which an API key opens (people's rights do not count there)
const OUTSIDE = /^\/(auth|admin|api|ready|metrics)(\/|$)/;
/** What an address is asked for. First match; every address with a parameter needs one here. */
const VALUES: [RegExp, Record<string, string[]>][] = [
  [/^\/rules\/by-alias/, { alias: ['free'] }], [/^\/rules/, { id: ['calc', 'free', 'item'], ruleId: ['calc', 'free'] }], [/^\/flows/, { id: ['fp', 'fi', 'fd'] }], [/^\/platform\/flows/, { id: ['fp', 'fi'] }], [/^\/data\/flows/, { id: ['fd', 'fi'] }],
  [/^\/data\/datasets|^\/datasets/, { id: ['d1'], sid: ['sn1'] }], [/^\/connections/, { id: ['c1'] }], [/^\/data\/executions|^\/platform\/executions|^\/executions/, { id: ['e-topic', 'e-rule', 'e-flow'] }],
  [/^\/platform\/(topics|journey)/, { id: ['t1'], topicId: ['t1'] }], [/^\/(shadow|migrate)\/topics/, { id: ['t1'], topicId: ['t1'], rowId: ['x'] }], [/^\/migrate\/projects/, { projectId: ['p1'] }], [/^\/platform\/waiting/, { type: ['rule', 'topic'], id: ['calc', 't1'] }],
  [/^\/platform\/links/, { kind: ['rule', 'flow'], id: ['calc', 'free', 'fi', 'fp'] }], [/^\/platform\/library/, { id: ['item'], ruleId: ['step', 'item'] }], [/^\/platform\/sim-runs/, { id: ['b-sim'] }], [/^\/platform\/bulk/, { id: ['b-rule', 'b-sim'], other: ['b-rule'] }],
  [/^\/platform\/dashboards/, { id: ['db1'] }], [/^\/platform\/tests\/target/, { type: ['topic'], id: ['t1'] }], [/^\/platform\/value-sets/, { id: ['vs1'] }], [/^\/platform\/events/, { id: ['ft'] }], [/^\/platform\/explore\/event/, { kind: ['decision'], id: ['e-topic', 'e-rule', 'e-flow'] }],
  [/^\/platform\/evidence\/models/, { kind: ['model'], id: ['m1'] }], [/^\/platform\/specs/, { id: ['a1'], ext: ['json'] }], [/^\/platform\/scorecards/, { id: ['card'] }], [/^\/platform\/(reviews|units\/releases)/, { id: ['none'] }], [/^\/experiments/, { id: ['x1'] }], [/^\/adaptive/, { id: ['m1'] }],
  [/^\/optimisations/, { id: ['o1'], i: ['0'] }], [/^\/simulations/, { id: ['s1'] }], [/^\/jobs/, { id: ['j1'] }], [/^\/tools/, { ruleId: ['calc', 'free', 'step'], id: ['calc', 'free'], projectId: ['p1'] }], [/^\/folders/, { id: ['fo1'] }], [/^\/models/, { id: ['m1'], vid: ['mv1'] }],
  [/^\/releases/, { id: ['none'] }], [/^\/projects/, { id: ['p1'] }], [/^\/(tenant|workspaces)/, { id: ['ws1'], slug: ['demo'], workspaceId: ['ws1'], userId: ['owner'], sid: ['none'], projectId: ['p1'] }], [/^\/(test-suites)/, { id: ['ts1'], suiteId: ['ts1'], runId: ['none'] }], [/^\/webhooks/, { id: ['none'] }],
];
// the query an address reads its item from
const QUERY: Record<string, string> = { '/experiments': 'topic_id=t1', '/optimisations/numbers': 'topic_id=t1', '/platform/sim-runs/options': 'topic_id=t1', '/platform/sim-runs/fields': 'project_id=p1&dataset=applicants', '/platform/monitor/live': 'topic=t1', '/rules/compare': 'a=free&b=item', '/rules/:id/compare': 'a=1&b=2', '/platform/ops/export': 'project_id=p1&product=' };
/** Addresses that show something of an item to people who may not view it: the address, for whom or which word, and the reason. */
const OPEN: [RegExp, RegExp, string][] = [
  // for everyone
  [/^\/platform\/gateway\/products/, /./, 'the names behind the addresses of the gateway: whoever sends a request there needs them'],
  [/^\/platform\/(tests|test-runs|suites)|^\/test-suites/, /./, 'tests: cases are kept and run by everyone who works in the project'],
  [/^\/platform\/reviews/, /./, 'approvals: who decides, and who asked, sees what is asked'],
  [/^\/(tenant\/access|workspaces\/ws1)\?/, /PRODUCTMARK/, 'the teams of the organization, with the names of the products each is for'],
  // for people who may view what the item belongs to: names, never the content
  [/^\/flows\/\w+\/uses|^\/platform\/links\/flow/, /noshared/, 'the names of the rules the flow itself calls'],
  [/^\/platform\/library(\?|\/ref)/, /noshared/, 'the names of the shared rules, to pick one, and what a step of a product itself takes from one'],
  [/^\/platform\/sim-runs\/options/, /nohub|nodata/, 'the names of the data sets and connections, to pick where the cases come from'],
  [/^\/platform\/alerts\?/, /noproducts/, 'who looks after the integrations keeps the alerts, by their name'],
  [/^\/platform\/units(\?|\/graph)/, /noshared|nohub/, 'who releases sees by name every part that goes live'],
];
const fill = (address: string): string[] => {
  const path = address.replace(/\/:\w+\?/g, '');                                     // without what may be left out
  const names = [...path.matchAll(/:(\w+)(\([^)]*\))?/g)]; const values = names.length ? VALUES.find(([re]) => re.test(path))?.[1] : {};
  let out = [path]; for (const m of names) { const v = values?.[m[1]]; assert.ok(v, `${path}: say in VALUES what :${m[1]} is asked for, so that this address is checked`); out = out.flatMap(p => v!.map(x => p.replace(m[0], x))); }
  return out.map(p => `${p}?${QUERY[path] || 'project_id=p1'}${QUERY[path]?.includes('product=') ? '' : `&product=${encodeURIComponent(`${MARK.product} Gold`)}`}&list=rules&env=PROD`);
};
async function calls(who: any, ask: (url: string) => Promise<{ status: number; body: string }>) { const out: { url: string; status: number; body: string }[] = []; for (const path of new Set(addresses(routes))) if (!OUTSIDE.test(path)) for (const url of fill(path)) out.push({ url, ...(await ask(url)) }); return out; }
async function studio<T>(run: (as: (p: any) => (url: string) => Promise<{ status: number; body: string }>) => Promise<T>) {
  mock.method(console, 'error', () => {});                                       // refusals are what is tested here
  const app = express(); app.use(express.json()); app.use(routes); app.use(errorHandler); const web = http.createServer(app); await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok));
  try {
    return await run(p => async url => { const r = await fetch(`http://127.0.0.1:${(web.address() as any).port}${url}`, { headers: { authorization: `Bearer ${jwt.sign({ userId: p.userId, email: p.email, tenantId: 'demo' }, env.jwtSecret)}`, 'x-tenant': 'demo' } }); return { status: r.status, body: await r.text() }; });
  } finally { web.closeAllConnections(); web.close(); mock.restoreAll(); }
}
test('every GET address: a member of a team without View gets nothing of the item', () => studio(async as => {
  const open = (url: string, who: string, word: string) => OPEN.some(([re, whom]) => re.test(url) && whom.test(`${who} ${word}`)); const leaks: string[] = [];
  const without: [string, string[]][] = [['nothing', Object.values(MARK)], ['noproducts', [MARK.product]], ['noshared', [MARK.shared]], ['nohub', [MARK.integration]], ['nodata', [MARK.data]]];
  for (const [who, words] of without) for (const r of await calls(who, as(P[who]))) for (const w of words) if (r.body.includes(w) && !open(r.url, who, w)) leaks.push(`${who} ${r.url} (${r.status}) shows ${w}: …${r.body.slice(Math.max(0, r.body.indexOf(w) - 80), r.body.indexOf(w) + 40)}…`);
  assert.deepEqual(leaks, []);
}));
test('every GET address: the test above has something to find', () => studio(async as => {
  // a person in no team still gets the items, from enough addresses to trust the search
  const all = await calls('none', as(P.none)); for (const w of Object.values(MARK)) { const n = all.filter(r => r.status === 200 && r.body.includes(w)).length; assert.ok(n >= 5, `${w}: ${n} addresses`); }
  assert.deepEqual(all.filter(r => r.status >= 500).map(r => `${r.url} ${r.body.slice(0, 160)}`), []);
}));
