// npx tsx --test src/__tests__/decision-day.test.ts
// The day a decision is made for: the day of a simulation, the case's own date, the field or the fixed day of the product, else today in
// the time zone of the organization. A caller gets the approved settings, also of a rule that is called alone. The engine: src/sim/topic.rs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { chosenDay, cleanZone, dayIn, decisionDay, forgetZones, NoDecisionDateError, onFlowDay, onRuleDay, startOf, zoneOf } from '../platform/decision-day.js';
import { onDay, runDay, withDecisionDate } from '../services/table-eval.js';
import { compileTopic, runTopic, topicSettings } from '../platform/topic-run.js';
import { executeRule } from '../services/execute.service.js';
import { buildPlan } from '../platform/sim-plan.js';
import { inMode } from '../platform/served.js';
import { invalidateArtifacts, runArtifact } from '../platform/runner.js';
import gateway, { invalidateRoutes } from '../routes/gateway.routes.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import { productIn } from '../platform/decision-record.js';
import * as topics from '../platform/topics.js';

for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
const iso = (d: { asOf: Date | null } | null | undefined) => d?.asOf?.toISOString().slice(0, 10) ?? null;
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const days = { lines: [{ name: 'days', expr: 'DAYS("2025-01-01")' }] };
let n = 0; let id = '';
/** A product with one calculation: the days since 1 January 2025. Every test has a product of its own. */
function product(settings: any, more: any = {}) {
  id = `t${++n}`;
  db('topic').push({ id, projectId: 'p1', name: id, product: null, shape: 'steps', stages: [{ id: 's', name: 'S', items: [`r-${id}`] }], settings, approved: null, approvedVersion: 0, deletedAt: null, ...at(), ...more });
  db('rule').push({ id: `r-${id}`, slug: `r-${id}`, projectId: 'p1', topicId: id, name: 'Days', type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: days, ruleVariables: null, inputSchema: null, outputSchema: null, ...at() });
  db('ruleVersion').push({ id: `v-${id}`, ruleId: `r-${id}`, version: 1, status: 'PUBLISHED', definition: days, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() });
}
const word = (path: string, type = 'date', o: any = {}) => db('vocabularyTerm').push({ id: `w-${path}`, projectId: 'p1', term: path, path, type, aggregate: null, valueSetId: null, deletedAt: null, ...at(), ...o });
const topic = () => db('topic').find(t => t.id === id);
const ran = async (input: any, o: any = {}) => (await runTopic(id, input, { scorecards: false, ...o })).output.days;
const alone = async (input: any) => ((await executeRule(`r-${id}`, input, {}, { userId: '__system__', tenantId: '*', roles: ['OWNER'] } as any)) as any).output.days;
const FIELD = { decisionDateField: 'application.date' };
const on = (date: any) => ({ application: { date } });

beforeEach(() => { reset(); forgetZones(); process.env.XRULES_REQUIRE_REVIEW = ''; });

test('the order in which the day is found', () => {
  const day = (input: any, set: any, o?: any) => iso(decisionDay(input, set, o));
  assert.equal(day({}, {}), null); assert.equal(day({}, {}, { asOf: new Date('2025-05-05T00:00:00Z') }), '2025-05-05');
  assert.equal(day({}, { decisionDate: '2025-01-03' }, { asOf: new Date('2025-05-05T00:00:00Z') }), '2025-01-03');
  assert.equal(day({ decision_date: '2025-01-06' }, { ...FIELD, decisionDate: '2025-01-03' }), '2025-01-06');
  assert.equal(day(on('2025-01-11'), { ...FIELD, decisionDate: '2025-01-03' }), '2025-01-11');
  for (const v of [20250111, '20250111', '11/1/2025', '2025-01-11T23:30:00Z', new Date('2025-01-11T00:00:00Z')]) assert.equal(day(on(v), FIELD), '2025-01-11', String(v));
  assert.equal(day({ ...on('2025-01-11'), _decisionDate: '2025-01-06' }, FIELD, { day: '2025-01-02' }), '2025-01-02');
  // a field with its whole path as its name
  assert.equal(day({ 'application.date': '2025-01-11' }, FIELD), '2025-01-11');
  // as before there was a field: a date nobody can read is no reason to take the fixed day
  assert.equal(day({ decisionDate: 'soon' }, { decisionDate: '2025-01-03' }), null);
});

test('a product that reads its day from a field never goes on with today', () => {
  for (const v of [undefined, null, '', '  ']) {
    assert.throws(() => decisionDay(on(v), FIELD), (e: any) => e instanceof NoDecisionDateError && e.code === 'NO_DECISION_DATE' && e.statusCode === 422 && /"application\.date" is missing/.test(e.message));
    assert.equal(iso(decisionDay(on(v), { ...FIELD, decisionDate: '2025-01-03' })), '2025-01-03');
  }
  for (const v of ['2025-02-31', 'soon', 99999999, [], {}, true]) assert.throws(() => decisionDay(on(v), { ...FIELD, decisionDate: '2025-01-03' }), /is not a date/, String(v));
});

test('what a run hands on to the products and rules it calls', () => {
  const day = (input: any, set: any) => iso(decisionDay(input, set)); const d = (s: string) => new Date(`${s}T00:00:00Z`);
  onDay({ asOf: d('2025-02-02'), by: 'forced' }, () => { assert.equal(day({ _decisionDate: '2025-01-06' }, { decisionDate: '2025-01-03' }), '2025-02-02'); assert.equal(day({}, FIELD), '2025-02-02'); });
  onDay({ asOf: d('2025-02-02'), by: 'case' }, () => { assert.equal(day({}, { decisionDate: '2025-01-03' }), '2025-02-02'); assert.equal(day({ _decisionDate: '2025-01-06' }, {}), '2025-01-06'); });
  for (const by of ['product', 'today'] as const) onDay({ asOf: d('2025-02-02'), by }, () => { assert.equal(day({}, { decisionDate: '2025-01-03' }), '2025-01-03'); assert.equal(day({}, {}), '2025-02-02'); });
  withDecisionDate(null, () => assert.equal(day({}, {}), null));
  onFlowDay({ decisionDate: '2025-01-06' }, () => assert.deepEqual([iso(runDay()), runDay()?.by], ['2025-01-06', 'case']));
  onFlowDay({ amount: 5 }, () => assert.equal(runDay(), undefined));
  // the flow of an API gets the parts of the call
  const call = (o: any) => ({ params: {}, query: {}, body: undefined, headers: {}, ...o });
  for (const o of [{ body: { decisionDate: '2025-01-06' } }, { query: { decision_date: '2025-01-06' } }, { body: { decision_date: '2025-01-06' }, query: { decision_date: '2025-01-07' } }]) onFlowDay(call(o), () => assert.deepEqual([iso(runDay()), runDay()?.by], ['2025-01-06', 'case']));
  for (const x of [call({}), call({ body: 'text' }), call({ body: { amount: 5 } }), { body: { decisionDate: '2025-01-06' } }, null]) onFlowDay(x, () => assert.equal(runDay(), undefined));
});

test('today is the day of the calendar in the time zone of the organization', async () => {
  const late = new Date('2025-03-01T18:30:00Z'); const day = (zone: any, x = late) => dayIn(zone, x).toISOString();
  assert.equal(day('Asia/Bangkok'), '2025-03-02T00:00:00.000Z'); assert.equal(day('Europe/London'), '2025-03-01T00:00:00.000Z'); assert.equal(day('America/New_York', new Date('2025-03-01T03:00:00Z')), '2025-02-28T00:00:00.000Z');
  assert.equal(day(undefined), new Date(Date.UTC(late.getFullYear(), late.getMonth(), late.getDate())).toISOString());
  // a day begins there, also on the day the clocks change
  assert.equal(startOf('2025-03-02', 'Asia/Bangkok').toISOString(), '2025-03-01T17:00:00.000Z'); assert.equal(startOf('2025-03-30', 'Europe/London').toISOString(), '2025-03-30T00:00:00.000Z'); assert.equal(startOf('2025-03-31', 'Europe/London').toISOString(), '2025-03-30T23:00:00.000Z');
  assert.equal(dayIn('America/New_York', startOf('2025-03-09', 'America/New_York')).toISOString().slice(0, 10), '2025-03-09'); assert.ok(isNaN(+startOf('2025-99-99', 'Europe/London')));
  assert.equal(cleanZone(' Asia/Bangkok '), 'Asia/Bangkok'); assert.equal(cleanZone(''), ''); assert.equal(cleanZone(null), ''); assert.throws(() => cleanZone('Bangkok time'), /"Bangkok time" is not a time zone/);
  assert.equal(await zoneOf('p1'), undefined); db('workspace').find(w => w.id === 'ws1').settings = { timeZone: 'Asia/Bangkok' }; assert.equal(await zoneOf('p1'), undefined, 'read once a minute'); forgetZones(); assert.equal(await zoneOf('p1'), 'Asia/Bangkok'); assert.equal(await zoneOf('gone'), undefined);
});

test('a product, a rule alone and a batch use the same day', async () => {
  product({ ...FIELD, decisionDate: '2025-01-03' });
  for (const [input, want] of [[on('2025-01-11'), 10], [{ a: 1 }, 2], [{ decisionDate: '2025-01-06' }, 5]] as const) {
    assert.equal(await ran(input), want); assert.equal(await alone(input), want); assert.equal((await (await compileTopic(id)).decide(input)).output.days, want);
  }
  assert.equal((await (await compileTopic(id, { day: '2025-01-02' })).decide({ decisionDate: '2025-01-06' })).output.days, 1);
  topic().settings = FIELD; await assert.rejects(ran({ a: 1 }), { code: 'NO_DECISION_DATE' }); await assert.rejects(alone({ a: 1 }), { code: 'NO_DECISION_DATE' });
});

test('the cases of a list that ask together read the settings once, and one with its own day reads none', async () => {
  product({ decisionDate: '2025-01-03' }); const { findFirst } = prisma.topic; let reads = 0; Object.assign(prisma.topic, { findFirst: (a: any) => { if (a?.select?.settings) reads++; return (findFirst as any).call(prisma.topic, a); } });
  const rule = { projectId: 'p1', topicId: id }; const day = (input: any) => onRuleDay(rule, input, async () => iso(runDay()));
  try {
    assert.deepEqual(await Promise.all([1, 2, 3, 4].map(a => day({ a }))), Array(4).fill('2025-01-03')); assert.equal(reads, 1);
    assert.equal(await day({ decisionDate: '2025-01-06' }), '2025-01-06'); assert.equal(reads, 1);
    topic().settings = { decisionDate: '2025-01-21' }; assert.equal(await day({}), '2025-01-21', 'the next call reads again');
  } finally { Object.assign(prisma.topic, { findFirst }); }
});

test('when the database does not answer, the time zone read last goes on, and a rule does not go on with today', async () => {
  db('workspace').find(w => w.id === 'ws1').settings = { timeZone: 'Asia/Bangkok' }; assert.equal(await zoneOf('p1'), 'Asia/Bangkok'); product(FIELD);
  const down = async () => { throw new Error('down'); }; const now = Date.now, { findUnique } = prisma.project, { findFirst } = prisma.topic;
  try {
    Object.assign(prisma.project, { findUnique: down }); Date.now = () => now() + 61_000; assert.equal(await zoneOf('p1'), 'Asia/Bangkok'); assert.equal(await zoneOf('p2'), undefined);
    Object.assign(prisma.project, { findUnique }); Date.now = now; Object.assign(prisma.topic, { findFirst: down }); await assert.rejects(alone({ a: 1 }), /down/);
  } finally { Date.now = now; Object.assign(prisma.project, { findUnique }); Object.assign(prisma.topic, { findFirst }); }
});

test('a flow whose product has no day to decide for says so, and which product it was', async () => {
  product(FIELD); const graph = { nodes: [{ id: 'in', type: 'input' }, { id: 'd', type: 'topicCall', data: { topicId: id, cacheMs: 0 } }, { id: 'out', type: 'output' }], edges: [{ source: 'in', target: 'd' }, { source: 'd', target: 'out' }] };
  db('flow').push({ id: `f-${id}`, projectId: 'p1', topicId: null, name: 'Api', slug: `f-${id}`, alias: null, kind: 'DECISION', status: 'DRAFT', version: 1, graph, ...at() });
  const r = await runArtifact('p1', `f-${id}`, { a: 1 }, { draft: true }); assert.equal(r.failure?.code, 'NO_DECISION_DATE'); assert.match(r.callerText || '', /"application\.date" is missing/); assert.equal(productIn(r.trace).topicId, id);
  const good = await runArtifact('p1', `f-${id}`, on('2025-01-11'), { draft: true }); assert.equal(good.error, undefined); assert.equal(productIn(good.trace).topicId, id);
});

test('a published API answers a refusal of these with its own status, also from a flow that the flow calls', async () => {
  product(FIELD); invalidateArtifacts(); invalidateRoutes(); forgetApiKeys(); const out = { id: 'out', type: 'output' }, KEY = 'xr_live_day';
  const publish = (fid: string, step: any) => {
    const graph = { nodes: [{ id: 'in', type: 'input' }, step, out], edges: [{ source: 'in', target: step.id }, { source: step.id, target: 'out' }] };
    db('flow').push({ id: fid, projectId: 'p1', topicId: null, name: fid, slug: fid, alias: null, kind: 'API', status: 'PUBLISHED', version: 1, graph, tags: [], locked: false, challenger: null, ...at() }); db('flowVersion').push({ id: `v-${fid}`, flowId: fid, version: 1, status: 'PUBLISHED', graph, ...at() });
    db('apiOperation').push({ id: `o-${fid}`, specId: 'days', flowId: fid, method: 'POST', path: `/${fid}` });
  };
  const old = { ...days, validTo: '2020-12-31' }; db('rule').push({ id: 'old', slug: 'old', alias: null, projectId: 'p1', topicId: null, name: 'Old', type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: old, ruleVariables: null, inputSchema: null, outputSchema: null, ...at() });
  db('ruleVersion').push({ id: 'v-old', ruleId: 'old', version: 1, status: 'PUBLISHED', definition: old, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() });
  db('apiSpec').push({ id: 'days', projectId: 'p1', workspaceId: 'ws1', basePath: 'days', version: 1, status: 'PUBLISHED' });
  db('apiKey').push({ id: 'k', keyHash: createHash('sha256').update(KEY).digest('hex'), prefix: 'k', workspaceId: 'ws1', scopes: ['execute'], specIds: ['days'], operationIds: [], projectIds: [], rateLimitPerMin: 1000, active: true });
  publish('noday', { id: 'd', type: 'topicCall', data: { topicId: id, cacheMs: 0 } }); publish('ended', { id: 'r', type: 'ruleCall', data: { ruleSlug: 'old' } }); publish('gone', { id: 'r', type: 'ruleCall', data: { ruleSlug: 'nobody' } }); publish('around', { id: 's', type: 'callDecisionFlow', data: { flow: 'ended' } });
  const post = (path: string) => new Promise<any[]>((resolve, reject) => {
    const req: any = { method: 'POST', url: `/demo/days/v1/${path}`, get path() { return this.url; }, headers: { 'x-api-key': KEY }, body: { a: 1 }, query: {}, ip: '::1', protocol: 'http', get: () => 'x' };
    const res: any = { statusCode: 200, setHeader() {}, getHeader() {}, status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve([this.statusCode, b?.error?.code]); return this; } };
    (gateway as any).handle(req, res, (e?: any) => (e ? reject(e) : resolve([404])));
  });
  assert.deepEqual(await post('noday'), [422, 'NO_DECISION_DATE']); assert.deepEqual(await post('ended'), [409, 'NOT_IN_FORCE']); assert.deepEqual(await post('around'), [409, 'NOT_IN_FORCE']);
  assert.deepEqual(await post('gone'), [500, 'UNKNOWN_REFERENCE'], 'one that was there before keeps its status');
});

test('a caller gets the approved day, the Studio the one being worked on', async () => {
  product({ decisionDate: '2025-01-03' }); assert.equal(await ran({}, { serve: true }), 2); assert.ok(topic().approved?.items, 'the approved copy is made');
  topic().settings = { decisionDate: '2025-01-21' };
  assert.equal(await ran({}, { serve: true }), 2); assert.equal(await ran({}), 20);
  assert.equal(await inMode('served', () => alone({ a: 1 })), 2); assert.equal(await alone({ a: 1 }), 20);
  // without approval what is being worked on is what callers get
  db('workspace').find(w => w.id === 'ws1').settings = { requireApproval: false }; assert.equal(await inMode('served', () => alone({ a: 1 })), 20);
});

test('the field is a date or a text of the project, and is approved with the product', async () => {
  product({}); const ann = person('ann', 'ADMIN'); word('application.date'); word('note', 'text'); word('income', 'number'); word('loans[].date'); const save = (v: any) => topics.update(id, { settings: { decisionDateField: v } }, ann);
  for (const v of ['income', 'loans[].date', 'gone']) await assert.rejects(save(v), /is not a date or text field of this project/);
  assert.equal(((await save('application.date')) as any).settings.decisionDateField, 'application.date'); assert.deepEqual(db('auditLog').at(-1)?.details?.changes, [{ field: 'decisionDateField', from: null, to: 'application.date' }]);
  // the other settings stay, and '' takes it out again
  await topics.update(id, { settings: { decisionDate: '20250103' } }, ann); assert.deepEqual([topic().settings.decisionDateField, topic().settings.decisionDate], ['application.date', '2025-01-03']);
  await save(''); assert.equal('decisionDateField' in topic().settings, false);
});

test('without the new setting a product has the settings it had', () => {
  assert.equal('decisionDateField' in topicSettings({ settings: { decisionDate: '2025-01-03' } }), false); assert.equal('decisionDateField' in topicSettings({ settings: { decisionDateField: '' } }), false);
  assert.equal(topicSettings({ settings: FIELD }).decisionDateField, 'application.date');
});

test('a plan for the engine says the day so that an engine from before this refuses it', async () => {
  product({}); const plan = async (settings: any, day?: string | null) => (await buildPlan({ ...topic(), settings }, {}, [{ a: 1 }], undefined, day)).plan;
  const plain = await plan({ decisionDate: '2025-01-03' }); assert.equal(plain.steps[0].kind, 'calc'); assert.equal('day' in plain, false); assert.equal('decisionDateField' in plain.topic, false);
  const read = await plan(FIELD); assert.deepEqual([read.steps[0].kind, read.steps[0].valid, read.steps[0].step.kind, read.topic.decisionDateField], ['dated', [null, null], 'calc', 'application.date']);
  const asked = await plan({}, '2025-01-02'); assert.deepEqual([asked.steps[0].kind, asked.day], ['dated', '2025-01-02']);
  db('rule').length = 0; assert.deepEqual((await plan({}, '2025-01-02')).steps, [{ kind: 'dated', name: 'Decision date', valid: [null, null], step: { kind: 'calc', name: 'Decision date', lines: [] } }]);
});

test('the day somebody types for a run', () => {
  assert.equal(chosenDay('1/3/2025'), '2025-03-01'); assert.equal(chosenDay('20250301'), '2025-03-01'); for (const v of [undefined, null, '', ' ']) assert.equal(chosenDay(v), null);
  for (const v of ['2025-02-31', 'soon', {}]) assert.throws(() => chosenDay(v), /Decision date is not a date/);
});
