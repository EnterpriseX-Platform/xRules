// npx tsx --test src/__tests__/ways-around.test.ts
// The ways around a check: a simulation is not a way to run what a person may not run, to read what they may not open, or to send
// anything; a name that is in use is not taken again; what a live product needs is not removed by another page.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { callsFrom, invalidateArtifacts } from '../platform/runner.js';
import * as experiments from '../platform/experiments.js';
import { inMode } from '../platform/served.js';
import * as optimise from '../platform/optimise.js';
import { aggregateSlice } from '../platform/sim-agg.js';
import { rehearse, rehearsed } from '../platform/reach-out.js';
import { compileTopic } from '../platform/topic-run.js';
import * as topics from '../platform/topics.js';
import * as simulation from '../platform/simulation.js';
import * as sims from '../services/simulations.service.js';
import { runFlow } from '../services/flow-runtime.service.js';
import * as cards from '../platform/scorecards.js';
import * as gate from '../platform/gate.js';
import * as integration from '../platform/integration.js';
import * as library from '../platform/library.js';
import * as monitor from '../platform/decision-monitor.js';
import * as ops from '../platform/ops.js';
import * as testing from '../platform/testing.js';
import { dispatch } from '../services/webhooks.service.js';

const any: any = prisma;
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });

const get = (t: string, id: string) => db(t).find(r => r.id === id);
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const graphOf = (...steps: any[]) => { const nodes = [{ id: 'i', type: 'input' }, ...steps.map((s, n) => ({ id: `s${n}`, ...s })), { id: 'o', type: 'output' }]; return { nodes, edges: nodes.slice(1).map((n, k) => ({ id: `e${k}`, source: nodes[k].id, target: n.id })) }; };
function rule(id: string, definition: any, o: any = {}) {
  db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: id, type: definition.lines ? 'FORMULA' : 'SCRIPT', status: 'PUBLISHED', version: 1, tags: [], topicId: null, definition, inputSchema: null, outputSchema: null, ruleVariables: null, ...at(), ...o });
  db('ruleVersion').push({ id: `v-${id}`, ruleId: id, version: 1, status: 'PUBLISHED', definition, ruleVariables: null, ...at() });
}
function flow(id: string, graph: any, o: any = {}) {
  db('flow').push({ id, projectId: 'p1', slug: id, alias: null, name: id, kind: 'DECISION', status: 'PUBLISHED', version: 1, graph, topicId: 't1', tags: [], challenger: null, ...at(), ...o });
  db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph, ...at() });
}
function dataset(id: string, projectId: string, rows: any[]) {
  db('dataset').push({ id, projectId, slug: id, name: id, activeSnapshotId: `sn-${id}`, rowCount: rows.length, piiFields: [], ...at() }); db('datasetSnapshot').push({ id: `sn-${id}`, datasetId: id, rowCount: rows.length, ...at() });
  rows.forEach((data, idx) => db('datasetRow').push({ id: `${id}-${idx}`, snapshotId: `sn-${id}`, idx, data }));
}
const refused = (p: Promise<any>, code: number, why?: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); if (why) assert.match(e.message, why); return true; });
const SEND = { type: 'http', data: { label: 'Tell the core system', method: 'POST', url: 'http://127.0.0.1:1/x' } };
let editor: any, viewer: any;

beforeEach(() => {
  reset(); invalidateArtifacts(); editor = person('ed'); viewer = person('vi', 'VIEWER');
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...at() });
  Object.assign(get('project', 'p2'), { visibility: 'PRIVATE' });
});

// ---------------------------------------------------------------- a simulation: the right, the person, the data
test('a simulation of a product that writes or sends asks for the role a test run asks for', async () => {
  flow('f1', graphOf(SEND)); dataset('mine', 'p1', [{ a: 1 }]);
  await refused(topics.simulate('t1', { decisionId: 'f1', input: {} }, viewer), 403, /editor role/);
  await refused(simulation.create({ topicId: 't1', versions: ['draft', 'live'], dataset: 'mine', engine: false }, viewer), 403, /editor role/);
  get('flow', 'f1').graph = get('flowVersion', 'v-f1').graph = graphOf({ type: 'calculation', data: { items: [{ name: 'x', expression: '1' }] } });
  assert.equal((await topics.simulate('t1', { decisionId: 'f1', input: {} }, viewer)).draft.error, undefined);
});
test('no step that writes or sends is performed, and the result names them', async () => {
  let calls = 0; const server = createServer((_q, r) => { calls++; r.end('{}'); }); await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${(server.address() as any).port}/`;
  try {
    flow('sub', graphOf({ type: 'notify', data: { label: 'Write to the team', url, wait: true } }), { topicId: null });
    flow('f1', graphOf({ ...SEND, data: { ...SEND.data, url } }, { type: 'dbwrite', data: { label: 'Save', connection: 'core', table: 't' } }, { type: 'callDecisionFlow', data: { flow: 'sub' } }, { type: 'decisionLog', data: { label: 'Log', webhook: url } }));
    const r = await topics.simulate('t1', { decisionId: 'f1', input: {} }, editor);
    assert.deepEqual([r.draft.error, r.live.error], [undefined, undefined]); assert.equal(calls, 0);
    assert.deepEqual(r.notPerformed, ['"Tell the core system" sends to another system', '"Save" writes to a database', '"Write to the team" sends a message', '"Log" sends the decision to another system']);
  } finally { server.close(); }
});
test('the trace of a simulation shows the step as left out, and a value kept by it is not read by a run', async () => {
  const trace: any[] = []; const left = new Set<string>(); const g = graphOf(SEND, { type: 'cache', data: { mode: 'set', key: 'k', from: 'input.v' } });
  const out = await rehearse(left, () => runFlow(g as any, { v: 7 }, async () => null, { projectId: 'p1', trace })); assert.equal(out.http, null); assert.equal(left.size, 1);
  assert.deepEqual([trace[1].status, trace[1].note], ['skipped', 'not performed in a simulation']);
  assert.equal((await runFlow(graphOf({ type: 'cache', data: { key: 'k' } }) as any, {}, async () => null, { projectId: 'p1' })).cached, null);
});
test('a rule or flow of a project the person cannot open does not run in their simulation', async () => {
  rule('far', { source: 'return { secret: 1 }' }, { projectId: 'p2' }); const CALL = { type: 'ruleCall', data: { ruleSlug: 'p2/far', outputAs: 'x' } };
  flow('f1', graphOf(CALL)); rule('r1', { source: 'return await DR.solve("p2/far", input);' }, { topicId: 't1' }); dataset('mine', 'p1', [{ a: 1 }]);
  const f = await topics.simulate('t1', { decisionId: 'f1', input: {} }, viewer); assert.match(f.draft.error, /far/); assert.match(f.live.error, /far/);
  const r = await topics.simulate('t1', { decisionId: 'r1', dataset: 'mine' }, viewer); assert.equal(r.errors, 1); assert.doesNotMatch(JSON.stringify(r), /secret/);
  db('projectMember').push({ id: 'pm', projectId: 'p2', userId: 'vi', role: 'VIEWER' }); assert.equal((await topics.simulate('t1', { decisionId: 'r1', dataset: 'mine' }, viewer)).errors, 0);
});
test('a data set of a closed project is not found', async () => {
  rule('r1', { source: 'return { a: input.a }' }, { topicId: 't1' }); flow('f1', graphOf()); dataset('theirs', 'p2', [{ a: 'secret' }]);
  for (const decisionId of ['r1', 'f1']) await refused(topics.simulate('t1', { decisionId, dataset: 'p2/theirs' }, viewer), 404, /theirs/);
});
test('a large simulation decides as the person who started it and leaves the sending steps out', async () => {
  flow('f1', graphOf(SEND, { type: 'ruleCall', data: { ruleSlug: 'p2/far', outputAs: 'x' } })); rule('far', { source: 'return { secret: 1 }' }, { projectId: 'p2' }); dataset('mine', 'p1', [{ a: 1 }]);
  await simulation.create({ topicId: 't1', versions: ['draft', 'live'], dataset: 'mine', engine: false }, editor); assert.equal(db('bulkRun')[0].source.sim.by, 'ed');
  const left = new Set<string>(); const c = rehearsed(await compileTopic('t1'), { userId: 'ed' }, left); const spec: any = { approve: ['Approve'], segments: [], mask: [], samplesPerSlice: 5 };
  const seen: string[] = []; const spy = { decide: async (i: any, o: any) => { const r = await c.decide(i, o); seen.push(JSON.stringify(r)); return r as any; } };
  await aggregateSlice(spec, spy, spy, [{ a: 1 }], 0); assert.deepEqual([...left], ['"Tell the core system" sends to another system']); assert.doesNotMatch(seen.join(), /secret/); assert.match(seen[0], /far/);
});
test('two versions of a rule on a case of the product: the sending steps of the product are left out and named', async () => {
  flow('f1', graphOf(SEND)); rule('r1', { source: 'return { a: 1 }' }, { topicId: 't1' });
  const r: any = await sims.runDiff('p1', 'D', { ruleId: 'r1', versionA: 1, versionB: 'draft', cases: [{ name: 'c', input: { a: 1 }, scope: 'topic' }] }, editor);
  assert.deepEqual(r.result.notPerformed, ['"Tell the core system" sends to another system']);
});
test('what changed since the baseline: nothing is sent, and it runs for the person', async () => {
  flow('f1', graphOf(SEND)); rule('r1', { source: 'return { a: 1 }' }, { topicId: 't1' }); db('topicBaseline').push({ id: 'b', topicId: 't1', takenAt: new Date(), takenBy: 'x', rules: { r1: { definition: { source: 'return { a: 2 }' } } } });
  db('testCase').push({ id: 'c1', name: 'C', targetType: 'topic', targetId: 't1', projectId: 'p1', input: { a: 1 }, deletedAt: null, ...at() });
  await refused(topics.impact('t1', {}, viewer), 403, /editor role/); assert.deepEqual((await topics.impact('t1', {}, editor)).notPerformed, ['"Tell the core system" sends to another system']);
});

// ---------------------------------------------------------------- what a run keeps on record
test('a simulation records no offer, no decision of a running experiment, no scorecard result and starts no challenger', async () => {
  const settled = () => new Promise(ok => setTimeout(ok, 60)); const left = new Set<string>();
  db('model').push({ id: 'set', projectId: 'p1', name: 'Offers', config: { kind: 'nbo', offers: [{ code: 'A', value: 1 }], topN: 1, keyPath: 'customerId' }, ...at() });
  rule('nbo', { setId: 'set' }, { type: 'NEXT_BEST_OFFER' }); rule('card', { source: 'return { score: 1 }' }, { outputSchema: { 'x-contract': { code: 'C', outputs: { score: 'score' } } } }); rule('uses', { source: 'return { score: 1 }' }, { topicId: 't1', libraryRef: { itemId: 'card', version: 1 } });
  flow('sub', graphOf(), { topicId: null, challenger: { version: 1, sampleRate: 1 } });
  db('experiment').push({ id: 'e', topicId: 't1', projectId: 'p1', name: 'E', status: 'RUNNING', percent: 50, salt: 's', stickyBy: 'a', settings: {}, changes: {}, deletedAt: null, ...at() }); experiments.forget();
  const run = { projectId: 'p1' }; const { solve, callFlow } = callsFrom(run, []);
  const calls = async () => { await experiments.decide('t1', { a: 1 }, { run }); await runFlow(graphOf({ type: 'ruleCall', data: { ruleSlug: 'nbo' } }, { type: 'callDecisionFlow', data: { flow: 'sub' } }) as any, { customerId: 'c' }, solve, { ...run, trace: [], callFlow }); await settled(); };
  const kept = () => [db('adaptiveDecision').length, db('experimentDecision').length, db('execution').filter(e => e.targetType === 'scorecard').length, db('execution').filter(e => e.targetType === 'challenger').length];
  const all = () => inMode('served', calls);
  await rehearse(left, all); assert.deepEqual(kept(), [0, 0, 0, 0]); assert.deepEqual([...left], ['"nbo" records the offers it made']);
  await all(); assert.deepEqual(kept(), [1, 1, 1, 1]);
});
test('a search for better numbers decides every row and sends nothing; the result names the steps left out', async () => {
  let calls = 0; const server = createServer((_q, r) => { calls++; r.end('{}'); }); await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${(server.address() as any).port}/`;
  try {
    rule('cut', { lines: [{ name: 'ok', expr: 'score >= 5' }] }, { topicId: 't1' }); flow('f1', graphOf({ ...SEND, data: { ...SEND.data, url } })); dataset('mine', 'p1', [{ score: 4, bad: 0 }, { score: 6, bad: 1 }]);
    const p = { id: 'x', label: 'x', kind: 'cell' as const, ruleId: 'cut', path: 'lines.0.expr', from: 9, to: 10, original: '5', current: 5, min: 4, max: 5, step: 1 };
    const s: any = await optimise.start('p1', 'S', { topicId: 't1', dataset: 'mine', badField: 'bad', params: [p], targets: { objective: 'approval' } } as any, editor); const sim = () => get('simulation', s.id);
    for (let i = 0; i < 200 && sim().status === 'RUNNING'; i++) await new Promise(ok => setTimeout(ok, 25));
    assert.equal(sim().status, 'SUCCESS', JSON.stringify(sim().result)); assert.equal(calls, 0); assert.deepEqual(sim().result.notPerformed, ['"Tell the core system" sends to another system']);
    assert.deepEqual((await optimise.compare(s.id, 0, editor)).notPerformed, ['"Tell the core system" sends to another system']); assert.equal(calls, 0);
  } finally { server.close(); }
});

// ---------------------------------------------------------------- other runs a reader can start
/** A product that sends once per run, with one case; n() = how often it sent while f ran. */
async function sending(f: (n: (g: () => Promise<any>) => Promise<number>) => Promise<void>) {
  let calls = 0; const server = createServer((_q, r) => { calls++; r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ choices: [{ message: { content: 'x' } }] })); }); await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok)); const url = `http://127.0.0.1:${(server.address() as any).port}`;
  flow('f1', graphOf({ ...SEND, data: { ...SEND.data, url: `${url}/hook` } })); db('testCase').push({ id: 'c1', name: 'one', targetType: 'topic', targetId: 't1', projectId: 'p1', input: { score: 3 }, expectations: [], deletedAt: null, ...at() });
  const env = { ...process.env }; Object.assign(process.env, { LLM_BASE_URL: url, LLM_MODEL: 'm', LLM_API_KEY: 'k', LLM_PROVIDER: 'openai', XRULES_OUTBOUND_ALLOW: '127.0.0.1' });
  try { await f(async g => { const c = calls; await g(); return calls - c; }); } finally { process.env = env; server.close(); }
}
const LEFT = ['"Tell the core system" sends to another system'];
test('a backtest of a challenger sends nothing and names what it left out', () => sending(async n => {
  db('experiment').push({ id: 'e', topicId: 't1', projectId: 'p1', name: 'E', status: 'DRAFT', percent: 10, salt: 's', settings: {}, changes: {}, deletedAt: null, ...at() });
  let r: any; assert.equal(await n(async () => { r = await experiments.backtest('e', {}, viewer); }), 0); assert.deepEqual(r.notPerformed, LEFT); assert.deepEqual(get('experiment', 'e').lastBacktest.notPerformed, LEFT);
}));
test('an explained case sends nothing to other systems, and the answer names what was left out', () => sending(async n => {
  const { task } = await import('../services/assistant.service.js'); let r: any; const c = await n(async () => { r = await task({ projectId: 'p1', topicId: 't1', task: 'explain_case', text: 'one' }, viewer).catch(e => e); });
  assert.deepEqual(r.notPerformed, LEFT, String(r.stack || '')); assert.equal(c, 1);       // the one call is the assistant's own
}));
test('the go-live checks of a product that sends ask for the editor role; a sign-off by a reader runs them without sending', () => sending(async n => {
  await refused(gate.run({ projectId: 'p1', product: 'Gold Card', all: true, wait: true }, viewer), 403, /editor role/);
  assert.ok(await n(() => gate.run({ projectId: 'p1', product: 'Gold Card', all: true, wait: true }, editor)) > 0);
  db('auditLog').length = 0; assert.equal(await n(() => gate.runQuietly({ projectId: 'p1', product: 'Gold Card', all: true, wait: true }, viewer)), 0); assert.ok(db('auditLog').some(a => a.action === 'gate.run'));
}));
test('one decision of a product that sends asks for the editor role, whether the draft or what is live sends', () => sending(async n => {
  await refused(integration.decide('t1', { input: {} }, viewer), 403, /editor role/);
  get('flow', 'f1').graph = graphOf(); await refused(integration.decide('t1', { input: {} }, viewer), 403, /editor role/);
  get('flowVersion', 'v-f1').graph = graphOf(); assert.equal(await n(() => integration.decide('t1', { input: {} }, viewer)), 0);
}));
test('what a watched product reads and answers is looked up without sending', () => sending(async n => {
  assert.equal(await n(() => monitor.profileOf('t1')), 0); assert.ok(db('decisionMonitorProfile').length);
}));
const shared = (projectId: string, topicId: string) => { rule('card', { lines: [{ name: 'points', expr: 'score' }] }, { library: true, type: 'FORMULA', outputSchema: { 'x-contract': { code: 'card', inputs: [], outputs: { score: 'points' } } } }); rule('use', { lines: [{ name: 'points', expr: 'score' }] }, { projectId, topicId, libraryRef: { itemId: 'card', pin: 'latest', version: 1, mode: 'use' } }); };
test('the impact of a scorecard on a product of a closed project does not show or run it; on an open one it sends nothing', () => sending(async n => {
  db('topic').push({ ...get('topic', 't1'), id: 't9', projectId: 'p2', name: 'Closed' }); shared('p2', 't9'); flow('f9', get('flow', 'f1').graph, { projectId: 'p2', topicId: 't9' });
  db('testCase').push({ ...get('testCase', 'c1'), id: 'c9', projectId: 'p2', targetId: 't9', name: 'Somebody' });
  assert.equal(await n(() => refused(cards.impact('card', { topicId: 't9' }, viewer), 404)), 0);
  Object.assign(get('rule', 'use'), { projectId: 'p1', topicId: 't1' }); let r: any; assert.equal(await n(async () => { r = await cards.impact('card', { topicId: 't1' }, viewer); }), 0); assert.deepEqual([r.total, r.notPerformed], [1, LEFT]);
}));
test('what a library change does to each product: nothing is sent for a reader', () => sending(async n => {
  shared('p1', 't1'); let r: any; assert.equal(await n(async () => { r = await library.ripple('card', viewer); }), 0); assert.deepEqual([r.products.length, r.notPerformed], [1, LEFT]);
}));
test('a saved case reaches only what the person who runs it may open; the server\'s own runs reach all of it', async () => {
  rule('far', { source: 'return { secret: "kept back" }' }, { projectId: 'p2' }); rule('near', { source: 'return await DR.solve("p2/far", input);' }); flow('f1', graphOf({ type: 'ruleCall', data: { ruleSlug: 'p2/far', outputAs: 'x' } }));
  const one = (id: string, targetType: string, targetId: string, o: any = {}) => db('testCase').push({ id, name: id, targetType, targetId, projectId: 'p1', input: {}, expectations: [], suiteIds: ['s'], deletedAt: null, ...at(), ...o });
  one('a', 'rule', 'near', { ruleId: 'near' }); one('b', 'decision_flow', 'f1'); one('c', 'topic', 't1'); db('testSuite').push({ id: 's', projectId: 'p1', name: 'S', slug: 's', deletedAt: null, ...at() });
  const quiet = (x: any) => assert.doesNotMatch(JSON.stringify(x), /kept back/);
  for (const id of ['a', 'b', 'c']) { const r = await testing.runCase(id, editor); quiet(r); assert.equal(r.pass, false, id); }
  for (const [type, id] of [['rule', 'near'], ['decision_flow', 'f1'], ['topic', 't1']]) quiet(await testing.runForTarget(type, id, 'ed'));
  quiet(await testing.runSuite('s', editor)); await ops.runSuites('p1', editor); quiet(db('testCase').map(c => c.lastResult));
  assert.match(JSON.stringify(await testing.runForTarget('rule', 'near')), /kept back/); assert.match(JSON.stringify(await testing.runSuite('s', null)), /kept back/);
});

// ---------------------------------------------------------------- webhooks
test('a webhook limited to rules gets the events of those rules only, never one that names no rule; a simulation tells nobody', async () => {
  const hook = (id: string, ruleIds: string[]) => db('webhook').push({ id, workspaceId: 'ws1', name: id, url: `http://127.0.0.1:1/${id}`, events: ['flow.success', 'execute.success'], ruleIds, active: true, secret: 's', ...at() });
  hook('all', []); hook('one', ['r1']); const told: string[] = []; const warn = console.warn; console.warn = (m: any) => { told.push(String(m)); };
  const names = async () => { await new Promise(ok => setTimeout(ok, 60)); const out = ['all', 'one'].filter(x => told.some(m => m.includes(x))); told.length = 0; return out; };
  try {
    dispatch('flow.success', {}, { workspaceId: 'ws1' }); assert.deepEqual(await names(), ['all']);
    dispatch('execute.success', {}, { workspaceId: 'ws1', ruleId: 'r2' }); assert.deepEqual(await names(), ['all']);
    dispatch('execute.success', {}, { workspaceId: 'ws1', ruleId: 'r1' }); assert.deepEqual(await names(), ['all', 'one']);
    rehearse(new Set(), () => dispatch('execute.success', {}, { workspaceId: 'ws1', ruleId: 'r1' })); assert.deepEqual(await names(), []);
  } finally { console.warn = warn; }
});

// ---------------------------------------------------------------- the circle in a Parallel
test('flows that call each other in a circle: the code reaches the caller from inside a Parallel step too', async () => {
  const circle = Object.assign(new Error('"a" ends up calling itself: a, b, a'), { code: 'CALL_LOOP' });
  const g = { nodes: [{ id: 'i', type: 'input' }, { id: 'p', type: 'parallel' }, { id: 'x', type: 'ruleCall', data: { ruleSlug: 'x' } }, { id: 'y', type: 'ruleCall', data: { ruleSlug: 'y' } }, { id: 'j', type: 'join' }, { id: 'o', type: 'output' }], edges: [['i', 'p'], ['p', 'x'], ['p', 'y'], ['x', 'j'], ['y', 'j'], ['j', 'o']].map(([source, target]) => ({ source, target })) };
  await assert.rejects(runFlow(g as any, {}, async s => { if (s === 'y') throw circle; return 1; }, { projectId: 'p1' }), (e: any) => e.code === 'CALL_LOOP');
});
