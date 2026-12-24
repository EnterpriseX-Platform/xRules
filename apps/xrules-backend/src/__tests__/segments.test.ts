// npx tsx --test src/__tests__/segments.test.ts
// Segments of a project: who keeps the list, what a run and the hours of the monitoring get of them, and the smallest count of one that reads personal data.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as segments from '../platform/segments.js';
import * as simulation from '../platform/simulation.js';
import * as monitor from '../platform/decision-monitor.js';
import { segKey } from '../platform/segment-match.js';
import { emptyRollup } from '../platform/drift.js';

// no database is reached: the statements of the hourly count are answered from the rows of the test
const HOUR = 3_600_000, hourAgo = (h: number) => new Date(Math.floor((Date.now() - h * HOUR) / HOUR) * HOUR); let live: any[] = [];
const query = async (sql: any, ...args: any[]): Promise<any[]> => {
  if (/FOR UPDATE/.test(String(sql))) return db('decisionRollup').filter(r => r.topicId === args[0] && +r.hour === +args[1]);
  return /FROM executions/.test(String(sql)) ? live.splice(0) : [];
};
const write = async (sql: any, ...args: any[]) => {
  if (/^INSERT INTO decision_rollups/.test(String(sql)) && !db('decisionRollup').some(r => r.topicId === args[1] && +r.hour === +args[3])) db('decisionRollup').push({ id: args[0], topicId: args[1], projectId: args[2], hour: args[3], ...emptyRollup() });
  return 1;
};
for (const [k, value] of [['$queryRaw', query], ['$queryRawUnsafe', query], ['$executeRaw', write], ['$executeRawUnsafe', write]] as const) Object.defineProperty(prisma, k, { value, configurable: true });

const LARGE = [{ field: 'amount', op: 'gte', value: 1000 }], NAMED = [{ field: 'applicant.full_name', op: 'eq', value: 'Ann Lee' }];
const refused = (p: Promise<any>, code: number, why?: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); if (why) assert.match(e.message, why); return true; });
let T = ''; let turn = 0; let ann: any;      // a product of its own for each test: its settings are kept in memory for a while
beforeEach(() => {
  reset(); live = []; T = `t${++turn}`; ann = person('ann');
  db('topic').push({ id: T, projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, createdAt: new Date() });
  db('decisionMonitorProfile').push({ id: `m-${T}`, topicId: T, projectId: 'p1', scoreField: null, limitField: 'line', approveOutcomes: ['Approve'], reviewOutcomes: [], reviewCapacity: null, keyFields: [], expected: null, expectedBad: null, cuts: {} });
});
const add = (name = 'Large loans', rules: any = LARGE, user = ann) => segments.create({ projectId: 'p1', name, rules }, user);
/** seer may see what decisions were made on, plain may not; both keep data and view products. */
function people() {
  const seer = person('seer'), plain = person('plain'), rights = { products: ['view'], data: ['view', 'edit'] };
  setTeams([{ name: 'Credit', members: ['seer'], rights: { products: ['view', 'pii'], data: ['view', 'edit', 'pii'] } as any }, { name: 'Data', members: ['plain'], rights: rights as any }], { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] });
  return { seer, plain };
}

// ---------------------------------------------------------------- the list
test('a segment is added, changed and removed, and the history says which fields it reads and no value', async () => {
  const s = await add('  Large loans '); assert.deepEqual([s.name, s.rules, db('segment')[0].createdBy], ['Large loans', LARGE, 'ann@x']);
  await add('B', [{ field: 'x', op: 'filled' }]); assert.deepEqual((await segments.list('p1', ann)).map(x => x.name), ['B', 'Large loans']);
  const to = await segments.update(s.id, { rules: [{ field: 'amount', op: 'gte', value: '2000' }] }, ann); assert.deepEqual([to.name, to.rules[0].value], ['Large loans', 2000]);
  assert.equal((await segments.update(s.id, { name: 'large LOANS' }, ann)).name, 'large LOANS', 'its own name is not taken'); assert.deepEqual(await segments.remove(s.id, ann), { id: s.id });
  assert.ok(db('segment')[0].deletedAt, 'runs name it, so it is stamped'); assert.deepEqual((await segments.list('p1', ann)).map(x => x.name), ['B']); await refused(segments.update(s.id, { name: 'C' }, ann), 404); await refused(segments.remove(s.id, ann), 404);
  await add('Large loans'); const log = db('auditLog').filter(a => a.action.startsWith('segment.'));
  assert.deepEqual(log.map(a => a.action), ['segment.create', 'segment.create', 'segment.update', 'segment.update', 'segment.delete', 'segment.create']); assert.deepEqual(log[0].details.fields, ['amount']); assert.doesNotMatch(JSON.stringify(log), /1000|2000/);
});
test('two people change a segment at the same moment: neither writes over the other, and a deleted one is not changed', async () => {
  const s = await add(), rules = [{ field: 'amount', op: 'gt', value: 7 }]; await Promise.all([segments.update(s.id, { name: 'Big' }, ann), segments.update(s.id, { rules }, ann)]);
  assert.deepEqual([db('segment')[0].name, db('segment')[0].rules], ['Big', rules]);
  const [gone, late] = await Promise.allSettled([segments.remove(s.id, ann), segments.update(s.id, { name: 'Late' }, ann)]); assert.equal(gone.status, 'fulfilled'); assert.equal((late as any).reason?.statusCode, 404); assert.equal(db('segment')[0].name, 'Big');
});
test('a name is given once in a project, and there are at most 20', async () => {
  await add('Young'); await refused(add('YOUNG'), 409, /already a segment "Young"/); await refused(add('all others'), 400, /what is not in a segment/); for (const x of ['', ' ', 'x'.repeat(81)]) await refused(add(x), 400, /up to 80/); await refused(add('constructor'), 400, /another name/);
  await refused(add('Empty', []), 400, /Add a condition/); assert.equal((await segments.create({ projectId: 'p2', name: 'Young', rules: LARGE }, ann)).name, 'Young'); for (let i = 1; i < 20; i++) await add(`S${i}`); await refused(add('One more'), 400, /at most 20/);
});
test('who keeps the data keeps the list; one of another organization is not there', async () => {
  const s = await add(), vic = person('vic', 'VIEWER'); assert.equal((await segments.list('p1', vic)).length, 1);
  for (const act of [() => add('X', LARGE, vic), () => segments.update(s.id, { name: 'X' }, vic), () => segments.remove(s.id, vic)]) await refused(act(), 403);
  db('segment').push({ id: 'far', projectId: 'x1', name: 'Far', rules: LARGE, deletedAt: null }); await refused(segments.update('far', { name: 'X' }, ann), 404, /Segment/); await refused(segments.named('p1', ['far']), 404); await refused(segments.list('x1', ann), 404);
});

// ---------------------------------------------------------------- a simulation
const dataset = () => { db('dataset').push({ id: 'd1', projectId: 'p1', slug: 'mine', name: 'Mine', activeSnapshotId: 'sn', rowCount: 1, piiFields: ['nick'], createdAt: new Date() }); db('datasetSnapshot').push({ id: 'sn', datasetId: 'd1', rowCount: 1, createdAt: new Date() }); db('datasetRow').push({ id: 'r0', snapshotId: 'sn', idx: 0, data: { amount: 5 } }); };
test('a run keeps the conditions of its segments as they were when it was started', async () => {
  dataset(); db('topicBaseline').push({ id: 'tb', topicId: T, rules: {}, takenAt: new Date() }); const s = await add(); const start = (named: any) => simulation.create({ topicId: T, versions: ['draft', 'baseline'], dataset: 'mine', engine: false, named } as any, ann);
  const r = await start([s.id]); await segments.update(s.id, { rules: [{ field: 'amount', op: 'gt', value: 5 }] }, ann); assert.deepEqual(r.named, [{ id: s.id, name: 'Large loans' }]); assert.deepEqual(db('bulkRun')[0].source.sim.named, [{ id: s.id, name: 'Large loans', rules: LARGE }]);
  assert.deepEqual((await start(undefined)).named, []); assert.ok(!('named' in db('bulkRun')[1].source.sim));
  const had = db('bulkRun').length; await refused(start(['nothing']), 404, /Segment/); await refused(start(['a', 'b', 'c', 'd', 'e']), 400, /at most 4/); assert.equal(db('bulkRun').length, had);
  await segments.remove(s.id, ann); assert.deepEqual(await segments.still('p1', [s.id]), [], 'a run by the calendar goes on without it');
});
test('the figures of a segment on personal data are shown from 20 rows in it and 20 outside it, or to who may see inputs', async () => {
  const { seer, plain } = people(); const named = [{ id: 's1', name: 'Ann', rules: NAMED }, { id: 's2', name: 'Large', rules: LARGE }, { id: 's3', name: 'Nick', rules: [{ field: 'nick', op: 'filled' }] }];
  const rows = (a: number, b: number) => [{ value: 'Ann', n: a }, { value: 'All others', n: b }]; const seen = async (u: any, list: any[], field = 'segment:s1') => { db('bulkRun')[0].summary = { segments: [{ field, rows: list }] }; return (await simulation.get('b1', u)).summary.segments[0]; };
  db('bulkRun').push({ id: 'b1', projectId: 'p1', targetType: 'simulation', targetId: T, name: 'Run', status: 'COMPLETED', processed: 40, total: 40, createdBy: 'ann@x', createdAt: new Date(), source: { sim: { versions: [], named, mask: ['nick'] } }, summary: { segments: [] } });
  assert.deepEqual(await seen(plain, rows(1, 39)), { field: 'segment:s1', rows: [], few: true }); assert.equal((await seen(plain, rows(39, 1))).few, true); assert.equal((await seen(plain, [{ value: 'All others', n: 40 }])).few, true, 'none is a figure too');
  assert.deepEqual((await seen(plain, rows(20, 20))).rows, rows(20, 20)); assert.deepEqual((await seen(seer, rows(1, 39))).rows, rows(1, 39)); assert.deepEqual((await seen(plain, rows(1, 39), 'segment:s2')).rows, rows(1, 39)); assert.equal((await seen(plain, rows(1, 39), 'segment:s3')).few, true, 'the data set says it is personal');
});

// ---------------------------------------------------------------- live decisions
let nth = 0; const came = (hours: number, input: any, output: any = { outcome: 'Approve', line: 100 }, status = 'SUCCESS') => ({ id: `e${++nth}`, at: new Date(+hourAgo(hours) + 60_000), status, input, output, topic: T });
const count = async (...rows: any[]) => { live = rows; await monitor.rollupTick(); };
const shown = async (user = ann, hours = 24) => (await monitor.live(T, { from: hourAgo(hours), to: new Date(), baseline: 'previous' } as any, user)).segments;
test('live decisions are counted by the segments as they come in', async () => {
  const s = await add(); await count(came(1, { amount: 5000 }), came(1, { params: {}, body: { amount: 1000 } }, { outcome: 'Decline' }), came(1, { amount: 1 }), came(1, { amount: 2000 }, null, 'FAILED')); await count(came(1, { amount: 1000 }, { outcome: 'Approve', line: 300 }));
  assert.deepEqual(db('decisionRollup')[0].segments, { [segKey(s)]: { of: 5, n: 4, errors: 1, approved: 2, limitSum: 400, limitN: 2 } });
  assert.deepEqual(await shown(), [{ id: s.id, name: 'Large loans', n: 4, share: 0.8, approvalRate: 2 / 3, avgLimit: 200, errors: 1, base: null, since: null, few: false }]);
});
test('a segment that is new or was changed says since when it is counted, and is never 0 for the time before', async () => {
  await count(came(30, { amount: 5000 }), came(5, { amount: 5000 })); const s = await add(); const none = { id: s.id, name: 'Large loans', n: null, share: null, approvalRate: null, avgLimit: null, errors: null, base: null, since: null, few: false };
  assert.deepEqual(await shown(), [none]); await count(came(5, { amount: 1 }), came(2, { amount: 5000 }), came(2, { amount: 1 }));
  const [now] = await shown(); assert.deepEqual([now.n, now.share, now.since, now.base], [1, 1 / 3, hourAgo(5).toISOString(), null], 'the first hour was half over: the decisions before it are not in the share');
  await segments.update(s.id, { rules: [{ field: 'amount', op: 'lt', value: 10 }] }, ann); assert.deepEqual(await shown(), [none]); await segments.remove(s.id, ann); assert.deepEqual(await shown(), []);
});
test('beside the time before', async () => {
  await add(); await count(came(30, { amount: 5000 }), came(30, { amount: 1 }, { outcome: 'Decline' }), came(3, { amount: 5000 }, { outcome: 'Decline' }));
  const [r] = await shown(); assert.deepEqual([r.n, r.share, r.approvalRate, r.avgLimit, r.since], [1, 1, 0, null, null]); assert.deepEqual(r.base, { n: 1, share: 0.5, approvalRate: 1, avgLimit: 100, errors: 0 });
});
test('a segment on personal data counts for who may see inputs, and for everybody from 20 decisions on', async () => {
  const s = await add('Ann', NAMED); const { seer, plain } = people(); const of = (n: number, full_name: string) => Array.from({ length: n }, () => came(2, { applicant: { full_name } }));
  await count(...of(1, 'Ann Lee'), ...of(30, 'Bo')); assert.deepEqual((await shown(plain))[0], { id: s.id, name: 'Ann', n: null, share: null, approvalRate: null, avgLimit: null, errors: null, base: null, since: null, few: true }); assert.equal((await shown(seer))[0].n, 1);
  await count(...of(19, 'Ann Lee')); assert.deepEqual([(await shown(plain))[0].n, (await shown(plain))[0].few], [20, false]);
});
