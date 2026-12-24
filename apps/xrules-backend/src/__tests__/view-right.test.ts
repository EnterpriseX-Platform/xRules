// npx tsx --test src/__tests__/view-right.test.ts
// The right "View" of a team on rules, flows, products, data sets and connections. Lists leave out what a person may not view,
// one item is refused, a person in no team works as before. The last tests call every GET address of the Studio.
import { test, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { errorHandler } from '../middleware/errorHandler.js';
import routes from '../routes/index.js';
import * as rules from '../services/rules.service.js';
import * as flows from '../services/flows.service.js';
import * as datasets from '../services/datasets.service.js';
import * as connections from '../services/connections.service.js';
import { tryOperation } from '../services/apispecs.service.js';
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
import * as experiments from '../platform/experiments.js';
import { suggest } from '../platform/vocabulary.js';
import { applyBundle, exportBundle, fromZip, impact, liveParams, previewImport, toZip } from '../platform/ops.js';
import * as bulk from '../platform/bulk.js';
import * as optimise from '../platform/optimise.js';
import * as units from '../platform/units.js';
import { inbox } from '../platform/decision-monitor.js';
import { exportBundle as exportFolder } from '../services/folders.service.js';
import { runSuite } from '../services/testsuites.service.js';
import { assertViewRun, runEyes, runShown, runsSeen, SEEN_RUN } from '../services/view.js';
import { home, listRequests } from '../platform/home.js';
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
// the queries of one call only: what the services do by themselves every minute is not part of it
const asking = new AsyncLocalStorage<boolean>(); const queriesOf = async (ask: () => Promise<any>) => { sql = []; await asking.run(true, ask); };
const at = new Date(1_700_000_000_000); const day = { createdAt: at, updatedAt: at };

beforeEach(() => {
  reset(); sql = [];
  P = Object.fromEntries(Object.keys(TEAMS).map(k => [k, person(k)])); P.none = person('none'); P.owner = person('owner', 'OWNER');
  setTeams(Object.entries(TEAMS).map(([k, rights]) => ({ id: k, name: k, members: [k], rights: { data: [], ...rights }, products: k === 'gold' ? [`${MARK.product} Gold`] : [] })) as any);
  Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (text: string, ...params: any[]) => { if (asking.getStore()) sql.push({ text, params }); return []; }, configurable: true });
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
  db('decisionLimit').push({ id: 'l1', projectId: 'p1', topicId: 't1', draft: null, live: { name: `${MARK.product} exposure`, when: 'income < 0', effect: 'record', reason: null, startsAt: null, owner: 'owner', reads: { words: ['income'], types: { income: 'number' }, blanks: [] } }, version: 1, deletedAt: null, ...day });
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
  const asked = [{ settingId: 'ps1', name: 'max DSR', product: `${MARK.product} Silver`, from: 0.4, to: 0.42 }];
  db('reviewRequest').push({ id: 'pr1', projectId: 'p1', targetType: 'param_change', targetId: 'p1', title: `max DSR · ${MARK.product} Silver: 0.4 → 0.42`, status: 'APPROVED', submittedBy: 'owner@x', submittedById: 'owner', note: `${MARK.product} note`, decisionNote: null, signOffNote: null, evidence: null, snapshot: { changes: asked, applied: true }, ...day });
  db('auditLog').push({ id: 'au1', workspaceId: 'ws1', userId: 'owner', action: 'live_param.request', resource: 'live_param', resourceId: 'p1', details: { projectId: 'p1', request: 'pr1', changes: asked }, createdAt: at });
  db('dataRequest').push({ id: 'dq1', projectId: 'p1', term: `${MARK.product} term`, path: null, note: MARK.product, sampleValue: null, ruleId: null, topicId: 't2', status: 'OPEN', answer: null, requestedBy: 'owner@x', deletedAt: null, ...day });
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
  const hiddenOf = async (p: any, ask: () => Promise<any>) => { await queriesOf(ask); return sql.map(q => q.params.find((x, i) => i >= 2 && Array.isArray(x))); };
  const rowsOf = (p: any) => () => dashboards.query({ projectId: 'p1', source: { kind: 'decisions' }, widget: { type: 'table', title: '' } }, p);
  assert.deepEqual((await hiddenOf(P.none, rowsOf(P.none)))[0], []); const h = (await hiddenOf(P.gold, rowsOf(P.gold)))[0]; assert.ok(h.includes('t2') && h.includes('fi') && h.includes('calc2') && !h.includes('t1') && !h.includes('calc'));
  for (const q of await hiddenOf(P.gold, () => monitor.decisions('p1', P.gold))) assert.ok(q.includes('t2') && !q.includes('t1'));
  await queriesOf(() => monitor.traffic('p1', P.reader)); assert.deepEqual(sql[0].params[0], []); await queriesOf(() => monitor.traffic('p1', P.integrator)); assert.deepEqual(sql[0].params[0], ['p1']);
  const health = async (p: any) => { const x = await monitor.dataHealth('p1', p); return [x.datasets.length, x.connections.length]; };
  assert.deepEqual([await health(P.keeper), await health(P.integrator), await health(P.policy), await health(P.none)], [[1, 0], [0, 1], [0, 0], [1, 1]]);
});
test('explore, words from calls and simulations of a project leave out what the person may not view', async () => {
  await queriesOf(() => explore.query({ projectId: 'p1' }, P.policy).catch(() => {})); const q = sql[0]; assert.ok(q.text.includes(SEEN_RUN('NULLIF(x.item, x.about)', 'x.about', '$4', '$5'))); assert.ok(q.params[3].includes('free') && !q.params[3].includes('t1')); assert.deepEqual(q.params[4], ['t1', 't2']);
  await queriesOf(() => explore.query({ projectId: 'p1' }, P.none).catch(() => {})); assert.equal(sql[0].params.length, 3, 'nothing is left out for a person in no team');
  assert.equal((await explore.event('decision', 'e-topic', P.policy)).id, 'e-topic'); await assert.rejects(explore.event('decision', 'e-rule', P.policy), forbidden('rule'));
  assert.deepEqual([await suggest('p1', P.nothing), (await suggest('p1', P.none)).length], [[], 1]);
  assert.deepEqual([(await sims.list('p1', P.policy)).map(s => s.id), (await sims.list('p1', P.nothing)).length, (await sims.list('p1', P.none)).length], [['o1'], 0, 2]);
});
test('home holds what the person may view', async () => {
  assert.deepEqual((await home(P.gold)).topics.map(t => t.id), ['t1']); assert.deepEqual((await home(P.keeper)).topics, []);
});

// ------------------------------------------------------------------------------------------- a run belongs to its product too
test('a call answered by a gateway flow is seen by the people of the product it decided for', async () => {
  const run = { id: 'e-gate', flowId: 'fi', ruleId: null, projectId: 'p1', targetType: null, status: 'SUCCESS', apiKeyId: null, duration: 5, environment: 'default', findings: [], error: null, input: {}, output: {}, lineage: { topicId: 't1' }, createdAt: at }; db('execution').push(run);
  const list = async (p: any) => ids(await prisma.execution.findMany({ where: { projectId: 'p1', ...(await runsSeen(['p1'], p)) } }));
  assert.deepEqual(await list(P.gold), ['e-gate', 'e-topic'], 'the product'); assert.deepEqual(await list(P.integrator), ['e-flow', 'e-gate'], 'the flow that answered'); assert.deepEqual(await list(P.keeper), []); assert.equal((await list(P.none)).length, 4);
  await assertViewRun(run, P.gold); await assertViewRun(run, P.integrator); await assert.rejects(assertViewRun(run, P.keeper), forbidden('flow')); assert.equal((await explore.event('decision', 'e-gate', P.gold)).id, 'e-gate');
  await assert.rejects(assertViewRun({ flowId: 'fi', lineage: { topicId: 't2' } }, P.gold), forbidden('flow'), 'of another product');
  await assert.rejects(assertViewRun({ lineage: { topicId: 'gone' } }, P.policy), forbidden('product'));
  const gold = await runEyes(['p1'], P.gold); assert.deepEqual([runShown('fi', 't1', gold), runShown('fi', 't2', gold), runShown('fi', null, gold), runShown(null, null, gold), runShown(null, null, await runEyes(['p1'], P.none))], [true, false, false, false, true]);
});
test('a shared flow that decides for a product of another project is seen by the people of that product', async () => {
  db('flow').find(f => f.id === 'fi').projectId = 'hub'; const eyes = await runEyes(['hub'], P.gold); assert.ok(eyes.hidden.includes('fi')); assert.deepEqual(eyes.products, ['t1']);
});
test('the queries for figures let the same calls in, and never compare with NULL', async () => {
  const cond = SEEN_RUN('a', 'b', '$1', '$2'); assert.match(cond, /cardinality\(\$1::text\[\]\) = 0/); assert.match(cond, /COALESCE\(b, ''\) = ANY\(\$2::text\[\]\)/); assert.match(cond, /a IS NOT NULL AND NOT \(a = ANY\(\$1::text\[\]\)\)/);
  await queriesOf(() => monitor.decisions('p1', P.gold)); assert.equal(sql.length, 3); for (const q of sql) { assert.ok(q.text.includes(SEEN_RUN(`COALESCE(e."ruleId", e."flowId")`, `COALESCE(e.lineage->>'topicId', fl."topicId")`, '$3', '$4'))); assert.deepEqual(q.params[3], ['t1']); }
  await queriesOf(() => dashboards.query({ projectId: 'p1', source: { kind: 'decisions' }, widget: { type: 'table', title: '' } }, P.gold)); assert.ok(sql[0].text.includes(`= ANY($5::text[])`)); assert.deepEqual(sql[0].params[4], ['t1']);
  await queriesOf(() => dashboards.query({ projectId: 'p1', source: { kind: 'rollups' }, widget: { type: 'table', title: '' } }, P.gold)); assert.ok(!/\$5/.test(sql[0].text)); assert.equal(sql[0].params.length, 4, 'a parameter the query does not name is refused by the database');
});

// ------------------------------------------------------------------------------------------- starting a run
test('a bulk run reads recorded calls and data sets the person may view', async () => {
  const go = (p: any, source: any, target = 'calc') => bulk.createBulkRun({ projectId: 'p1', targetType: 'rule', target, source }, p); const before = db('bulkRun').length;
  await assert.rejects(go(P.policy, { kind: 'executions', flowId: 'fi', since: '2020-01-01' }), forbidden('flow')); await assert.rejects(go(P.policy, { kind: 'dataset', dataset: 'applicants' }), forbidden('data set'));
  await assert.rejects(bulk.createBulkRun({ projectId: 'p1', targetType: 'topic', target: 't1', source: { kind: 'dataset', dataset: 'applicants', batch: true } }, P.policy), forbidden('data set'), 'a batch');
  await assert.rejects(bulk.backtest({ projectId: 'p1', flow: 'fi' }, P.policy), forbidden('flow')); await assert.rejects(go(P.policy, { kind: 'rows', rows: [{}], draft: true }, 'free'), forbidden('rule'), 'a working copy');
  assert.equal(db('bulkRun').length, before); await go(P.scorer, { kind: 'dataset', dataset: 'applicants' }); await go(P.none, { kind: 'executions', flowId: 'fi', since: '2020-01-01' }); assert.equal(db('bulkRun').length, before + 2);
});
test('diff, replay and sweep of a rule ask View on it', async () => {
  const cfg: any = { ruleId: 'free', versionA: 1, versionB: 1, input: {}, field: 'a', values: [1] }; const before = db('simulation').length;
  for (const run of [sims.runDiff, sims.runReplay, sims.runSweep] as any[]) await assert.rejects(run('p1', 'x', cfg, P.policy), forbidden('rule')); assert.equal(db('simulation').length, before);
});
test('simulations, the optimiser and test suites ask View on what they read', async () => {
  const params: any = [{ id: 'a', label: 'a', kind: 'cell', ruleId: 'calc', current: 1, min: 1, max: 2, step: 1 }]; const search = (p: any, o: any = {}) => optimise.start('p1', 'x', { topicId: 't1', dataset: 'applicants', badField: 'bad', targets: { objective: 'approval' }, params, ...o } as any, p);
  const cases: [string, string, () => Promise<any>][] = [['data set', 'simulation', () => simulation.create({ topicId: 't1', dataset: 'applicants', versions: ['draft'] }, P.policy)], ['data set', 'check', () => simulation.check({ topicId: 't1', ref: 'draft', dataset: 'applicants' }, P.policy)],
    ['data set', 'fields', () => simulation.fields('p1', 'applicants', P.policy)], ['data set', 'try', () => topics.simulate('t1', { decisionId: 'calc', dataset: 'applicants' }, P.policy)], ['data set', 'search', () => search(P.policy)], ['product', 'search', () => search(P.scorer)],
    ['rule', 'search', () => search(P.policy, { params: [{ ...params[0], ruleId: 'free' }] })], ['data set', 'suite', () => runSuite('ts1', 'd1', P.policy)]];
  for (const [word, what, ask] of cases) await assert.rejects(ask, forbidden(word), what);
  db('simulation').find(s => s.id === 'o1').config = { topicId: 't1', dataset: 'applicants', badField: 'bad', params }; db('simulation').find(s => s.id === 'o1').result = { points: [{ v: [1] }] }; await assert.rejects(optimise.compare('o1', 0, P.policy), forbidden('data set'));
  Object.assign(db('bulkRun').find(b => b.id === 'b-sim'), { status: 'PAUSED', createdBy: 'policy@x', source: { kind: 'dataset', dataset: 'applicants', sim: { versions: [] } } });
  await assert.rejects(simulation.setStatus('b-sim', 'resume', P.policy), forbidden('data set')); await assert.rejects(simulation.schedule('b-sim', { every: 'day' }, P.policy), forbidden('data set'));
  assert.deepEqual((await simulation.options('t1', P.policy)).datasets, []); assert.deepEqual((await simulation.options('t1', P.none)).datasets.map(d => d.slug), ['applicants']);
});

// ------------------------------------------------------------------------------------------- what an answer about a run holds
/** The fake tables give whole rows; here a relation is what the query asks for, as the database answers it. */
const asAsked = () => mock.method(prisma.execution, 'findUnique', (async (a: any) => {
  const e = db('execution').find(x => x.id === a.where.id); const part = (row: any, how: any) => (!row ? null : how?.select ? Object.fromEntries(Object.keys(how.select).map(k => [k, row[k]])) : row);
  return e && { ...e, ...Object.fromEntries(Object.entries<any>(a.include || {}).map(([k, how]) => [k, part(db(k).find(x => x.id === e[`${k}Id`]), how)])) };
}) as any);
test('a call seen through its product brings the name of what answered it, never its content', () => studio(async as => {
  asAsked(); const call = (id: string, o: any) => db('execution').push({ id, flowId: null, ruleId: null, projectId: 'p1', targetType: null, status: 'SUCCESS', apiKeyId: null, duration: 5, environment: 'default', findings: [], error: null, input: {}, output: {}, lineage: { topicId: 't1' }, createdAt: at, ...o });
  call('e-gate', { flowId: 'fi' }); call('e-shared', { ruleId: 'free' });
  for (const p of [P.gold, P.policy, P.none]) for (const [id, name] of [['e-gate', `${MARK.integration} fi`], ['e-shared', `${MARK.shared} free`]]) {
    const { status, body } = await as(p)(`/data/executions/${id}?project_id=p1`); assert.equal(status, 200); const d = JSON.parse(body).data; assert.equal(d.name, name);
    for (const x of [d.flow, d.rule]) if (x) assert.deepEqual(Object.keys(x).sort(), ['id', 'name', 'projectId', 'slug']); assert.ok(!/"(graph|definition|description)"/.test(body));
    const trace = await as(p)(`/platform/executions/${id}/trace?project_id=p1`); assert.equal(trace.status, 200); assert.ok(!/"(graph|definition|flow|rule)"/.test(trace.body));
  }
}));
test('a simulation is read at its own addresses, without the versions it compared', async () => {
  db('bulkRun').find(b => b.id === 'b-sim').source.sim.overridesA = { card: { attributes: ['CARDLINES'] } }; const gone = (e: any) => e.statusCode === 404;
  for (const ask of [bulk.get, (id: string, p: any) => bulk.rows(id, p, {}), (id: string, p: any) => bulk.resultsCsv(id, p).next()]) await assert.rejects(ask('b-sim', P.policy) as any, gone);
  assert.ok(!JSON.stringify(await simulation.get('b-sim', P.policy)).includes('CARDLINES'));
});
test('a scorecard of the product stays closed in a challenger and in the numbers of the optimiser', async () => {
  Object.assign(db('rule').find(r => r.id === 'card'), { topicId: 't1', definition: { lines: [{ name: 'points', expr: 'CARDLINES * 42' }] } }); const x = db('experiment')[0]; const def = { attributes: ['CARDLINES'] };
  x.changes.card = { name: 'Card', type: 'SCORECARD', champion: def, challenger: def }; x.before = { card: { name: 'Card', definition: def } }; db('reviewRequest').push({ id: 'q1', projectId: 'p1', targetType: 'experiment', targetId: 'x1', title: 'Split', status: 'PENDING', submittedBy: 'owner@x', snapshot: { changes: x.changes }, ...day });
  for (const e of [await experiments.get('x1', P.policy), (await experiments.list('t1', P.policy))[0], await experiments.change('x1', { name: 'N' } as any, P.policy).catch(() => experiments.get('x1', P.policy))] as any[]) {
    assert.ok(!JSON.stringify(e).includes('CARDLINES')); assert.deepEqual(e.changes.card, { name: 'Card', type: 'SCORECARD', canView: false }); assert.ok(e.changes.calc.champion);
  }
  db('experiment')[0].status = 'DRAFT'; await assert.rejects(experiments.change('x1', { ruleId: 'card' }, P.policy), forbidden('rule'));
  assert.deepEqual((await experiments.get('x1', P.policy)).reviews.map((r: any) => r.title), ['Split']); assert.deepEqual(((await experiments.get('x1', P.none)) as any).changes.card.champion, def);
  const named = async (p: any) => (await optimise.numbers('t1', p)).rules.map(r => r.ruleId); assert.ok((await named(P.none)).includes('card')); assert.ok(!(await named(P.policy)).includes('card')); assert.ok((await named(P.policy)).includes('calc'));
});

// ------------------------------------------------------------------------------------------- the rows of a run
const ran = (id: string, o: any) => { const run = { id, projectId: 'p1', targetType: 'rule', targetId: 'calc', name: id, status: 'COMPLETED', processed: 1, total: 1, passed: 1, createdBy: 'none@x', source: {}, summary: {}, ...day, ...o }; db('bulkRun').push(run); db('bulkRunRow').push({ id: `${id}-0`, runId: id, idx: 0, status: 'PASSED', input: { who: 'ROWMARK' }, output: { ok: true }, run }); };
test('the rows of a run somebody else started follow View on where they came from, its figures do not', async () => {
  db('apiOperation').push({ id: 'op1', specId: 'a1', flowId: 'fi', method: 'POST', path: '/x', spec: db('apiSpec')[0], ...day });
  ran('r-data', { source: { kind: 'dataset', dataset: 'applicants' } }); ran('r-calls', { source: { kind: 'executions', flowId: 'fi' } }); ran('r-op', { source: { kind: 'executions', operationId: 'op1' } }); ran('r-sql', { source: { kind: 'sql', connection: 'core', sql: 'select 1' } });
  ran('r-gone', { source: { kind: 'dataset', dataset: 'removed' } }); ran('r-typed', { source: { kind: 'file', name: 'a.csv' } });
  const reads: ((id: string, p: any) => Promise<any>)[] = [(id, p) => bulk.rows(id, p, {}), /* the head and one page: the fake tables know no cursor */ async (id, p) => { const csv = bulk.resultsCsv(id, p); return `${(await csv.next()).value}${(await csv.next()).value}`; }, (id, p) => bulk.compare(id, id, p), (id, p) => explore.event('simulation', `${id}-0`, p)];
  const cases: [string, string, any[], any[]][] = [['r-data', 'data set', [P.policy, P.gold, P.nodata], [P.nohub]], ['r-calls', 'flow', [P.policy, P.nohub], [P.nodata]], ['r-op', 'flow', [P.policy, P.nohub], [P.nodata]], ['r-sql', 'connection', [P.policy, P.nohub], [P.nodata]], ['r-gone', 'data set', [P.policy, P.nohub], []], ['r-typed', '', [], [P.policy, P.gold]]];
  for (const [id, word, no, yes] of cases) {
    for (const p of no) { for (const [i, read] of reads.entries()) await assert.rejects(read(id, p), forbidden(word), `${id} ${p.userId} ${i}`); assert.equal(((await bulk.get(id, p)) as any).passed, 1, 'the figures'); assert.ok(ids(await bulk.list('p1', p)).includes(id)); }
    for (const p of [...yes, P.none, P.owner]) { for (const read of reads) await read(id, p); assert.equal(((await bulk.rows(id, p, {}))[0].input as any).who, 'ROWMARK'); }
  }
  db('bulkRun').find(b => b.id === 'r-data').createdBy = 'policy@x'; assert.equal((await bulk.rows('r-data', P.policy, {})).length, 1, 'your own run stays yours');
});
test('the samples of a simulation and of a try on a data set follow the data set', async () => {
  Object.assign(db('bulkRun').find(b => b.id === 'b-sim'), { status: 'COMPLETED', source: { kind: 'dataset', dataset: 'applicants', snapshotId: 'sn1', sim: { versions: [] } } }); db('bulkRunRow').push({ id: 'sw', runId: 'b-sim', idx: 0, status: 'SWAP_AD', input: { who: 'ROWMARK' }, output: { a: {}, b: {} } });
  await assert.rejects(simulation.swaps('b-sim', P.policy, 'ad'), forbidden('data set')); for (const p of [P.nohub, P.none]) assert.equal((await simulation.swaps('b-sim', p, 'ad')).length, 1); assert.equal((await simulation.get('b-sim', P.policy)).id, 'b-sim');
  const t = db('topic').find(x => x.id === 't1'); const last = async (p: any) => (await topics.get('t1', p) as any).lastSimulation;
  t.lastSimulation = { kind: 'rule', dataset: 'applicants', by: 'none@x', rows: 2, changedCount: 1, changed: [{ input: { who: 'ROWMARK' } }] }; assert.deepEqual(await last(P.policy), { kind: 'rule', dataset: 'applicants', by: 'none@x', rows: 2, changedCount: 1, live: undefined, draft: undefined, rowsHidden: true }); assert.equal((await last(P.nohub)).changed.length, 1);
  t.lastSimulation = { kind: 'strategy', dataset: 'applicants', by: 'none@x', live: null, draft: { picked: 1, dropped: 1, chosen: ['ROWMARK'] }, newlyChosen: ['ROWMARK'], noLongerChosen: [], whyNot: [{ name: 'ROWMARK' }] };
  const seen = await last(P.policy); assert.ok(!JSON.stringify(seen).includes('ROWMARK')); assert.equal(seen.draft.picked, 1); t.lastSimulation.by = 'policy@x'; assert.equal((await last(P.policy)).whyNot.length, 1);
});

// ------------------------------------------------------------------------------------------- the inbox
test('the inbox follows the page a note leads to', async () => {
  const board = (id: string, o: any) => { db('dashboard').push({ ...db('dashboard')[0], id, name: id, pins: {}, ...o }); db('monitorNotification').push({ id: `n-${id}`, workspaceId: 'ws1', title: `Dashboard report: ${id}`, body: 'FIGURES', href: `/p/p1/dashboards/${id}`, readBy: [], createdAt: at }); };
  board('of-t2', { topicId: 't2' }); board('mine', { topicId: null, shared: false, owner: 'integrator@x' }); board('all', { topicId: null }); db('monitorNotification').push({ id: 'n-gone', workspaceId: 'ws1', title: 'x', body: 'FIGURES', href: '/p/p1/dashboards/gone', readBy: [], createdAt: at });
  const read = async (p: any) => { const x = await inbox({ ...p, tenant: { id: 'ws1' } }); assert.equal(x.unread, x.items.length); return Object.fromEntries(x.items.map(i => [i.id, i.body === 'FIGURES'])); };
  assert.deepEqual(await read(P.integrator), { 'n-mine': true, 'n-all': false }, 'figures only of your own dashboard'); assert.deepEqual(await read(P.gold), { mn1: false, 'n-all': false });
  assert.deepEqual(await read(P.none), { mn1: false, 'n-of-t2': true, 'n-all': true }); assert.deepEqual(await read(P.policy), { mn1: false, 'n-of-t2': false, 'n-all': false });
});
test('a report holds the figures of the owner, whoever sends it', async () => {
  Object.assign(db('dashboard')[0], { owner: 'gold@x', spec: { widgets: [{ type: 'figures', title: 'F' }] } }); await queriesOf(() => dashboards.sendReport('db1', P.none));
  assert.ok(sql.length); for (const q of sql) assert.ok(q.params[3].includes('t2')); await assert.rejects(dashboards.sendReport('db1', P.integrator), forbidden('product'));
});

// ------------------------------------------------------------------------------------------- export and import
const GOLD = `${MARK.product} Gold`, SILVER = `${MARK.product} Silver`; const values = () => db('productSetting').find(s => s.id === 'ps1').values;
test('a file of the whole project is complete, or not made', async () => {
  for (const p of [P.gold, P.releaser, P.policy]) await assert.rejects(exportBundle({ projectId: 'p1' }, p), (e: any) => e.statusCode === 403 && /not be complete.*rules: \d.*Ask an administrator for the View right.*release/.test(e.message));
  const all: any = await exportBundle({ projectId: 'p1' }, P.none); assert.deepEqual([all.leftOut, all.parts.topics.length, all.parts.productSettings[0].values], [undefined, 2, { [GOLD]: 0.5, [SILVER]: 0.4 }]);
  assert.equal((await exportBundle({ projectId: 'p1', parts: 'words,valueSets' }, P.keeper)).parts.words!.length, 1, 'a part of it, when nothing in that part is hidden');
  await assert.rejects(exportBundle({ projectId: 'p1', parts: 'productSettings' }, P.gold), (e: any) => e.statusCode === 403 && /product values: 1/.test(e.message), 'values count too');
  await assert.rejects(exportFolder('fo1', P.policy), (e: any) => e.statusCode === 403 && /cannot view 2/.test(e.message)); assert.equal((await exportFolder('fo1', P.none)).root.rules.length, 2);
});
test('the file of one product says what it does without, and a hidden product has none', async () => {
  const b = await exportBundle({ projectId: 'p1', product: GOLD }, P.gold); assert.deepEqual([b.leftOut, b.parts.rules!.map(r => r.key).sort(), b.parts.productSettings![0].values], [1, ['calc', 'step'], { [GOLD]: 0.5 }]);
  const again = await fromZip(await toZip(b)); assert.equal(again.leftOut, 1); assert.equal((await previewImport('p1', again, P.owner) as any).leftOut, 1); assert.equal((await previewImport('p1', await exportBundle({ projectId: 'p1' }, P.none), P.owner) as any).leftOut, undefined);
  await assert.rejects(exportBundle({ projectId: 'p1', product: SILVER }, P.gold), (e: any) => e.statusCode === 403);
  db('rule').find(r => r.id === 'card').topicId = 't1'; await assert.rejects(exportBundle({ projectId: 'p1', product: GOLD }, P.gold), (e: any) => e.statusCode === 403 && /rules: 1/.test(e.message), 'a scorecard of the product itself is not left out');
});
test('test cases of a shared rule that is left out are left out with it', async () => {
  const add = (id: string, o: any) => db('testCase').push({ id, projectId: 'p1', name: id, targetType: 'rule', ruleId: null, input: {}, expectations: [], lastStatus: null, deletedAt: null, ...day, ...o }); add('tc2', { targetId: 'item' }); add('tc3', { targetId: 'item' }); add('tc4', { targetId: 'calc' });
  for (const p of [P.gold, P.policy, P.noshared]) { const b = await exportBundle({ projectId: 'p1', product: GOLD }, p); assert.deepEqual([b.leftOut, b.parts.testCases!.map(c => c.name).sort()], [1, ['case', 'tc4']], 'counted by rule'); }
  assert.equal((await exportBundle({ projectId: 'p1', product: GOLD, parts: 'testCases' }, P.gold)).leftOut, 1); const all = await exportBundle({ projectId: 'p1', product: GOLD }, P.none); assert.deepEqual([all.leftOut, all.parts.testCases!.length], [undefined, 4]);
  await assert.rejects(exportBundle({ projectId: 'p1' }, P.policy), (e: any) => e.statusCode === 403 && /test cases: 2/.test(e.message), 'the whole project is still complete or not made');
});
test('the preview says which values stay because the file has none', async () => {
  const note = async (v: any, p: any = P.owner, o: any = {}) => { const all: any = structuredClone(await exportBundle({ projectId: 'p1' }, P.none)); all.parts.productSettings[0].values = v; const r = (await previewImport('p1', { ...all, ...o }, p)).rows.find(x => x.kind === 'productSettings')!; return [r.change, r.note]; };
  assert.deepEqual(await note({ [GOLD]: 0.5 }), ['unchanged', `${SILVER} keeps 0.4 here: the file has no value for it`]); assert.deepEqual(await note({ [GOLD]: 0.7 }, P.owner, { exportedAt: new Date(Date.now() + 1000).toISOString() }), ['changed', `${SILVER} keeps 0.4 here: the file has no value for it`]);
  assert.deepEqual(await note({ [GOLD]: 0.5, [SILVER]: 0.4 }), ['unchanged', undefined]); assert.deepEqual(await note({ [GOLD]: 0.5 }, P.gold), ['unchanged', `${SILVER} keeps its value here: the file has no value for it`], 'the value only to who may view the product');
  const one: any = await exportBundle({ projectId: 'p1', product: GOLD }, P.none); one.parts.productSettings[0].values = {}; delete one.parts.topics; assert.match((await previewImport('p1', one, P.owner)).rows.find(x => x.kind === 'productSettings')!.note!, /Gold keeps 0.5 here/);
});
test('an import keeps the values of products the file does not hold', async () => {
  const file = (v: any): any => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'other', project: 'Other', environment: 'UAT' }, parts: { productSettings: [{ key: 'max DSR', tunable: false, values: v }] } });
  const change = async (v: any) => (await previewImport('p1', file(v), P.owner)).rows[0].change; assert.deepEqual([await change({ [GOLD]: 0.5 }), await change({}), await change({ [GOLD]: 0.7 })], ['unchanged', 'unchanged', 'changed']);
  await applyBundle('p1', file({ [GOLD]: 0.7 }), P.owner); assert.deepEqual(values(), { [GOLD]: 0.7, [SILVER]: 0.4 }); await applyBundle('p1', file({}), P.owner); assert.deepEqual(values(), { [GOLD]: 0.7, [SILVER]: 0.4 });
  await applyBundle('p1', file({ [GOLD]: 0.5 }), P.owner, { approved: true }); assert.deepEqual(values(), { [GOLD]: 0.5 }, 'an approved rollback puts back the whole release');
});
test('the file of a product release asks View on the product', async () => {
  db('release').push({ id: 'u2', projectId: 'p1', name: 'S 1', status: 'PUBLISHED', ...day, manifest: { format: 'xrules-unit-release', unit: `product:${SILVER}`, kind: 'product', key: SILVER, unitVersion: 1, content: { rules: [] }, checksum: 'c' } });
  await assert.rejects(units.exportRelease('u2', P.gold), forbidden('releases')); await assert.rejects(units.exportRelease('u2', P.integrator), forbidden('releases')); const other = await units.exportRelease('u2', P.policy).then(() => null, e => e); assert.notEqual(other?.statusCode, 403);
});
test('used by: the API address of a hidden flow is not named', async () => {
  db('apiOperation').push({ id: 'op1', specId: 'a1', flowId: 'fi', method: 'POST', path: '/hidden', spec: db('apiSpec')[0], ...day });
  assert.deepEqual((await usedBy('rule', 'free', P.nohub) as any).operations, []); assert.equal((await usedBy('rule', 'free', P.none) as any).operations.length, 1); assert.equal((await usedBy('flow', 'fi', P.integrator) as any).operations.length, 1);
});
test('the list of data sets holds the rows of small ones for people no team limits', async () => {
  assert.deepEqual((await datasets.list('p1', P.none))[0].inline, [{ who: MARK.data }]); assert.ok(!('inline' in (await datasets.list('p1', P.keeper))[0]));
});

// ------------------------------------------------------------------------------------------- live settings, operations, queries and requests
/** The same person after their team got one more right. */
const give = (id: string, rights: Record<string, string[]>) => { const t = db('workspace').find(w => w.id === 'ws1').settings.access.teams.find((x: any) => x.id === id); t.rights = { ...t.rights, ...rights }; };
const dsr = (product: string, from: number, to: number) => ({ settingId: 'ps1', name: 'max DSR', product, from, to });
test('live settings: requests and their trail hold the values of the products a person may view', async () => {
  const both = [dsr(GOLD, 0.5, 0.55), dsr(SILVER, 0.4, 0.43)]; const step = (product: string) => ({ topic: product, product, total: 1, passedBefore: 1, passedAfter: 0, changed: [{ name: product, before: true, after: false }] });
  db('reviewRequest').push({ ...db('reviewRequest').find(r => r.id === 'pr1'), id: 'pr2', title: 'both', note: 'BOTHNOTE', decisionNote: 'BOTHNOTE', signOffNote: 'BOTHNOTE', evidence: { changes: both, topics: [step(GOLD), step(SILVER)], notPerformed: ['BOTHNOTE'], regressions: 2 }, snapshot: { changes: both, applied: false } });
  db('auditLog').push({ ...db('auditLog').find(a => a.id === 'au1'), id: 'au2', details: { projectId: 'p1', request: 'pr2', changes: both } }, { ...db('auditLog').find(a => a.id === 'au1'), id: 'au3', action: 'bundle.import', resource: 'bundle', details: { items: [], keptLive: both } });
  for (const p of [P.noproducts, P.nothing, P.integrator]) { const r = await liveParams('p1', p); assert.deepEqual([r.requests, r.audit, r.history.map((h: any) => h.details.keptLive)], [[], [], [[]]], p.userId); }
  const gold = await liveParams('p1', P.gold); assert.ok(!/Silver|BOTHNOTE|0\.4/.test(JSON.stringify(gold)), 'nothing of the other product'); const [r] = gold.requests;
  assert.deepEqual([gold.requests.length, r.id, r.title, r.snapshot.changes, r.evidence.topics.length, r.evidence.regressions], [1, 'pr2', `max DSR · ${GOLD}: 0.5 → 0.55`, [both[0]], 1, 1]);
  assert.deepEqual([gold.audit.map(a => a.details.changes), (gold.history[0].details as any).keptLive], [[[both[0]]], [both[0]]]);
  for (const p of [P.policy, P.none, P.owner]) { const all = await liveParams('p1', p); assert.deepEqual([all.requests.map(x => [x.id, x.note, x.snapshot.changes.length]), all.audit.length, (all.history[0].details as any).keptLive], [[['pr1', `${MARK.product} note`, 1], ['pr2', 'BOTHNOTE', 2]], 2, both], p.userId); }
  Object.assign(db('reviewRequest').find(x => x.id === 'pr2'), { submittedBy: 'gold@x', submittedById: 'gold' }); const own = await liveParams('p1', P.gold); assert.deepEqual([own.requests.map(x => x.note), own.audit.map(a => a.details.changes.length)], [['BOTHNOTE'], [2]], 'whoever asked sees all of it');
});
test('the effect of a live setting is worked out for products the person may view', async () => {
  db('productSetting')[0].tunable = true; db('testCase').push({ ...db('testCase').find(c => c.id === 'tc1'), id: 'tc-s', targetId: 't2' }); const ask = (p: any, ...products: string[]) => impact({ projectId: 'p1', changes: products.map(product => ({ settingId: 'ps1', product, to: 0.6 })) }, p);
  for (const p of [P.noproducts, P.nothing, P.integrator, P.gold]) await assert.rejects(ask(p, SILVER), forbidden('product')); await assert.rejects(ask(P.gold, GOLD, SILVER), forbidden('product'), 'one of them is enough');
  const seen = async (p: any, ...products: string[]) => { const r = await ask(p, ...products); return [r.changes.map(c => c.from), r.topics.map(t => t.topic).sort()]; };
  assert.deepEqual(await seen(P.gold, GOLD), [[0.5], [GOLD]]); for (const p of [P.policy, P.none, P.owner]) assert.deepEqual(await seen(p, GOLD, SILVER), [[0.5, 0.4], [GOLD, SILVER]], p.userId);
});
test('trying an operation gives the steps to who may view its flow, and to the others what a caller gets', async () => {
  const graph = (word: string, step?: any) => { const nodes = [{ id: 'in', type: 'apiInput', data: {} }, { id: 's', type: 'transform', data: { label: `${word} step`, target: 'x', expression: `'${word}'` } }, ...(step ? [{ id: 'more', ...step }] : []), { id: 'out', type: 'apiResponse', data: { fields: [{ name: 'from', from: 'x' }] } }]; return { nodes, edges: nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id })) }; };
  const op = (id: string, draft: any, published?: any, o: any = {}) => { db('flow').push({ ...db('flow').find(f => f.id === 'fi'), id, slug: id, graph: draft, ...o }); if (published) db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph: published, createdAt: at }); db('apiOperation').push({ id: `op-${id}`, specId: 'a1', flowId: id, method: 'POST', path: `/${id}`, ...day }); };
  const go = (id: string, p: any): Promise<any> => tryOperation(`op-${id}`, { body: {} }, p); const lookup = { type: 'dbLookup', data: { label: 'Look up', connection: 'gone', sql: 'select 1' } }, write = { type: 'dbWrite', data: { label: 'Store', connection: 'core', table: 't' } };
  op('tr-both', graph('WORKING'), graph('LIVE'), { challenger: { sampleRate: 1, version: 1 } }); op('tr-new', graph('WORKING')); op('tr-fails', graph('WORKING', lookup), graph('LIVE', lookup)); op('tr-writes', graph('WORKING'), graph('LIVE', write));
  for (const p of [P.nohub, P.policy, P.gold]) { const r = await go('tr-both', p); assert.deepEqual([r.status, r.body, r.published, 'trace' in r], [200, { from: 'LIVE' }, true, false], p.userId); assert.ok(!JSON.stringify(r).includes('WORKING')); }
  await new Promise(ok => setTimeout(ok, 20)); assert.deepEqual(db('execution').filter(e => e.flowId === 'tr-both').map(e => e.targetType), ['test', 'test', 'test'], 'a try is no decision: no challenger runs beside it');
  const fresh = await go('tr-new', P.nohub); assert.deepEqual([fresh.body, fresh.published, 'trace' in fresh], [{ from: 'WORKING' }, false, false], 'nothing is published yet');
  for (const p of [P.integrator, P.none, P.owner]) { const r = await go('tr-both', p); assert.deepEqual([r.body, 'published' in r, r.trace.some((s: any) => s.label === 'WORKING step')], [{ from: 'WORKING' }, false, true], p.userId); }
  const said = async (p: any) => { const r = await go('tr-fails', p); assert.equal(r.status, 500); assert.equal(r.body.error, r.error); return r.error; }; assert.match(await said(P.integrator), /'gone'/); assert.doesNotMatch(await said(P.nohub), /gone/);
  for (const id of ['nohub', 'integrator']) db('projectMember').push({ id: `pm-${id}`, projectId: 'p1', userId: id, role: 'VIEWER' });
  await assert.rejects(go('tr-writes', P.nohub), (e: any) => e.statusCode === 403 && /writes to another system/.test(e.message), 'the published version is what would run'); assert.deepEqual((await go('tr-writes', P.integrator)).body, { from: 'WORKING' });
});
test('a query as the source of rows asks View on its connection, before anything is read', async () => {
  db('connection')[0].configEnc = connections.encrypt(JSON.stringify({ host: 'db.example', database: 'x', user: 'x', password: 'x' })); let asked: string[] = []; let last = '';
  mock.method(pg.Client.prototype, 'connect', ((done?: any) => (done ? done(null) : Promise.resolve())) as any); mock.method(pg.Client.prototype, 'end', (async () => {}) as any);
  mock.method(pg.Client.prototype, 'query', (async (q: string) => { asked.push(q); if (!/^FETCH/.test(q)) last = q; return { rows: /count\(/i.test(last) ? [{ n: 1 }] : [{ who: 'ROWMARK', score: 2 }] }; }) as any);
  mock.method(globalThis, 'fetch', (async () => { throw new Error('no engine here'); }) as any);
  const source = { kind: 'sql', connection: 'core', sql: 'select * from customers' }; const run = (o: any) => Object.assign(db('bulkRun').find(b => b.id === 'b-sim'), { status: 'PAUSED', createdBy: 'policy@x', source: { ...source, sim: { versions: [], stream: true } }, ...o });
  db('topicBaseline').push({ id: 'tb1', topicId: 't1', takenAt: at, rules: {} });
  const ways: [string, (p: any) => Promise<any>, (r: any) => void][] = [
    ['fields', p => simulation.fields('p1', '', p, source), r => assert.deepEqual(r.fields.map((f: any) => f.field), ['who', 'score'])],
    ['create', p => simulation.create({ topicId: 't1', source: source as any, versions: ['draft', 'baseline'], engine: false }, p), r => assert.equal(r.total ?? r.rows, 1)],
    ['check', p => simulation.check({ topicId: 't1', ref: 'draft', source: source as any, rows: 1 }, p).catch(e => (/^Engine|no engine here/.test(e.message) ? { version: 'Draft' } : Promise.reject(e))), r => assert.equal(r.version, 'Draft')],
    ['bulk', p => bulk.createBulkRun({ projectId: 'p1', targetType: 'rule', target: 'calc', source }, p), r => assert.equal(db('bulkRunRow').find(x => x.runId === r.id).input.who, 'ROWMARK')],
    ['batch', p => bulk.createBulkRun({ projectId: 'p1', targetType: 'topic', target: 't1', source: { ...source, batch: true } }, p), r => assert.equal(r.total, 1)],
  ];
  const again: [string, (p: any) => Promise<any>, (r: any) => void][] = [['resume', p => { run({}); return simulation.setStatus('b-sim', 'resume', p); }, r => assert.equal(r.status, 'RUNNING')], ['schedule', p => { run({}); return simulation.schedule('b-sim', { every: 'day' }, p); }, r => assert.equal(r.every, 'day')]];
  try {
    const before = [db('bulkRun').length, db('queueJob').length];
    for (const [what, go] of [...ways, ...again]) for (const p of what === 'schedule' || what === 'resume' ? [P.policy] : [P.policy, P.nohub]) await assert.rejects(go(p), forbidden('connection'), `${what} ${p.userId}`);
    assert.deepEqual([asked, db('bulkRun').length, db('queueJob').length], [[], ...before], 'nothing was asked, nothing was started');
    give('policy', { integration: ['view'] });
    for (const [what, go, right] of [...ways, ...again]) for (const p of [P.policy, P.none]) { asked = []; const r = await go(p); right(r); if (ways.some(([w]) => w === what)) assert.ok(asked.some(q => q.includes('customers')), what); }
  } finally { mock.restoreAll(); }
});
test('the sources a simulation offers are those it may be started on', async () => {
  const offered = async (p: any) => { const o = await simulation.options('t1', p); return [o.datasets.map(d => d.slug), o.connections.map((c: any) => c.slug)]; };
  assert.deepEqual([await offered(P.nohub), await offered(P.nodata), await offered(P.policy), await offered(P.none)], [[['applicants'], []], [[], ['core']], [[], []], [['applicants'], ['core']]]);
  assert.deepEqual((await simulation.options('t1', P.none)).connections, [{ slug: 'core', name: `${MARK.integration} core`, type: 'POSTGRES' }]);
});
test('the answer of a changed product holds no rows of its last try', async () => {
  db('topic').find(t => t.id === 't1').lastSimulation = { kind: 'rule', dataset: 'applicants', by: 'none@x', rows: 2, changedCount: 1, changed: [{ input: { who: 'ROWMARK' } }] };
  for (const p of [P.policy, P.owner]) { const r: any = await topics.update('t1', { goal: `goal of ${p.userId}` }, p); assert.equal(r.goal, `goal of ${p.userId}`); assert.ok(!('lastSimulation' in r) && !JSON.stringify(r).includes('ROWMARK')); }
  assert.equal((await topics.get('t1', P.owner) as any).lastSimulation.changed[0].input.who, 'ROWMARK', 'the page reads them where the right is asked'); assert.equal((await topics.get('t1', P.policy) as any).lastSimulation.rowsHidden, true);
});
test('data requests: your own and those about what you may view; all of them for the people of integration', async () => {
  const add = (id: string, o: any) => db('dataRequest').push({ ...db('dataRequest')[0], id, topicId: null, note: null, term: id, ...o }); add('dq2', { ruleId: 'free' }); add('dq3', { requestedBy: 'gold@x' }); add('dq4', {}); add('dq5', { topicId: 't1' });
  const cases: [any, string[]][] = [[P.nothing, []], [P.reader, []], [P.noproducts, ['dq2']], [P.nohub, ['dq1', 'dq2', 'dq5']], [P.policy, ['dq1', 'dq5']], [P.gold, ['dq3', 'dq5']]];
  for (const [p, want] of cases) assert.deepEqual(ids(await listRequests('p1', p)), want, p.userId);
  for (const p of [P.integrator, P.none, P.owner]) assert.equal((await listRequests('p1', p)).length, 5, p.userId);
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
  [/^\/platform\/dashboards/, { id: ['db1'] }], [/^\/platform\/tests\/target/, { type: ['topic'], id: ['t1'] }], [/^\/platform\/tests\/:id/, { id: ['tc1'] }], [/^\/platform\/value-sets/, { id: ['vs1'] }], [/^\/platform\/events/, { id: ['ft'] }], [/^\/platform\/explore\/event/, { kind: ['decision'], id: ['e-topic', 'e-rule', 'e-flow'] }],
  [/^\/platform\/evidence\/models/, { kind: ['model'], id: ['m1'] }], [/^\/platform\/specs/, { id: ['a1'], ext: ['json'] }], [/^\/platform\/scorecards/, { id: ['card'] }], [/^\/platform\/(reviews|units\/releases)/, { id: ['none'] }], [/^\/experiments/, { id: ['x1'] }], [/^\/adaptive/, { id: ['m1'] }],
  [/^\/optimisations/, { id: ['o1'], i: ['0'] }], [/^\/simulations/, { id: ['s1'] }], [/^\/jobs/, { id: ['j1'] }], [/^\/tools/, { ruleId: ['calc', 'free', 'step'], id: ['calc', 'free'], projectId: ['p1'] }], [/^\/folders/, { id: ['fo1'] }], [/^\/models/, { id: ['m1'], vid: ['mv1'] }],
  [/^\/releases/, { id: ['none'] }], [/^\/projects/, { id: ['p1'] }], [/^\/(tenant|workspaces)/, { id: ['ws1'], slug: ['demo'], workspaceId: ['ws1'], userId: ['owner'], sid: ['none'], projectId: ['p1'] }], [/^\/(test-suites)/, { id: ['ts1'], suiteId: ['ts1'], runId: ['none'] }], [/^\/webhooks/, { id: ['none'] }],
];
// the query an address reads its item from
const QUERY: Record<string, string> = { '/experiments': 'topic_id=t1', '/optimisations/numbers': 'topic_id=t1', '/platform/sim-runs/options': 'topic_id=t1', '/platform/sim-runs/fields': 'project_id=p1&dataset=applicants', '/platform/monitor/live': 'topic=t1', '/platform/monitor/live/fields': 'topic=t1', '/rules/compare': 'a=free&b=item', '/rules/:id/compare': 'a=1&b=2', '/platform/ops/export': 'project_id=p1&product=' };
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
  const app = express(); app.use(express.json()); app.use(routes); app.use(errorHandler); const web = http.createServer(app); web.keepAliveTimeout = 0; await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok));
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
test('test runs: everyone in the project sees how the cases went, and which rule or product they may open', () => studio(async as => {
  for (const [resource, id] of [['topic', 't1'], ['topic', 't2'], ['rule', 'free'], ['rule', 'calc']]) db('auditLog').push({ id: `run-${id}`, workspaceId: 'ws1', userId: 'owner', action: `${resource}.cases.run`, resource, resourceId: id, createdAt: at, details: { projectId: 'p1', [resource]: id, total: 1, passed: 1, failed: 0 } });
  const opens = async (who: string) => { const r = await as(P[who])('/platform/test-runs?kind=topic&project_id=p1'); assert.equal(r.status, 200); const rows = JSON.parse(r.body).data; assert.equal(rows.length, 4); return rows.filter((x: any) => x.canView).map((x: any) => x.targetId).sort(); };
  assert.deepEqual(await opens('none'), ['calc', 'free', 't1', 't2']); assert.deepEqual(await opens('releaser'), []); assert.deepEqual(await opens('noshared'), ['calc', 't1', 't2']); assert.deepEqual(await opens('gold'), ['calc', 't1']);
}));
