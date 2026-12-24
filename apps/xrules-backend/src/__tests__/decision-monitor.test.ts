// npx tsx --test src/__tests__/decision-monitor.test.ts
// Monitoring after go-live: outcomes brought by a person, alerts that say when they have too little to go on, and bands taken
// from a backtest.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as monitor from '../platform/decision-monitor.js';
import { evaluateAll } from '../platform/monitor.js';
import { badField, emptyRollup } from '../platform/drift.js';
import { savedRates } from '../platform/expected-bad.js';
import platformRoutes from '../routes/platform.routes.js';

const HOUR = 3_600_000; const hourAgo = (h: number) => new Date(Math.floor((Date.now() - h * HOUR) / HOUR) * HOUR);
// no database is reached: the few statements of this page are answered from the rows of the test
let asked: { sql: string; args: any[] }[] = [];
const query = async (sql: any, ...args: any[]): Promise<any[]> => {
  if (typeof sql !== 'string') return []; asked.push({ sql, args });
  if (/DISTINCT ON/.test(sql)) { const out = new Map<string, any>(); for (const e of [...db('execution')].sort((a, b) => +a.createdAt - +b.createdAt)) if (e.lineage.topicId === args[0] && args[4].includes(e.input[args[3]])) out.set(e.input[args[3]], e.id); return [...out].map(([v, id]) => ({ v, id })); }
  if (/"requestId" = ANY/.test(sql)) return db('execution').filter(e => args[0].includes(e.id) || args[0].includes(e.requestId)).map(e => ({ id: e.id, req: e.requestId, at: e.createdAt, input: e.input, output: e.output, topic: e.lineage.topicId, ws: 'ws1', project: 'p1', op: null, spec: null, call: null }));
  if (/FROM decision_outcomes/.test(sql)) { const out = new Map<string, any>(); for (const o of db('decisionOutcome').filter(x => x.topicId === args[0])) { const g = out.get(o.scoreBin) || { bin: o.scoreBin, n: 0, bad: 0 }; g.n++; if (o.bad) g.bad++; out.set(o.scoreBin, g); } return [...out.values()]; }
  if (/^SELECT e\.input FROM/.test(sql)) return db('execution').filter(e => e.lineage.topicId === args[0]);
  return [];
};
const write = async (sql: any, ...args: any[]) => { if (/^UPDATE alert_rules/.test(String(sql))) { const r = db('alertRule').find(x => x.id === args[0]); r.config = { ...r.config, last: args[1] }; } return 1; };
for (const [k, value] of [['$queryRaw', query], ['$queryRawUnsafe', query], ['$executeRaw', write], ['$executeRawUnsafe', write]] as const) Object.defineProperty(prisma, k, { value, configurable: true });

let T = ''; let turn = 0; let ann: any;      // a product of its own for each test: settings are kept in memory for a while
const profile = () => db('decisionMonitorProfile').find(p => p.topicId === T);
const roll = (hours: number, n: number, score: Record<string, number>) => db('decisionRollup').push({ id: `r${hours}`, topicId: T, projectId: 'p1', hour: hourAgo(hours), ...emptyRollup(), n, approved: n, score });
const ran = (id: string, input: any, o: any = {}) => db('execution').push({ id, requestId: null, input, output: { outcome: 'Approve', outputs: { s: 550 } }, lineage: { topicId: T }, targetType: 'topic', status: 'SUCCESS', createdAt: new Date(), ...o });
const alert = (metric: string, config: any, o: any = {}) => { const r = { id: 'al', projectId: 'hub', name: 'Watch', metric, threshold: 0.25, windowMin: 1440, target: T, config, channels: [], enabled: true, createdAt: new Date(), ...o }; db('alertRule').push(r); return r; };
beforeEach(() => {
  reset(); asked = []; T = `t${++turn}`; ann = person('ann', 'ADMIN');
  db('topic').push({ id: T, projectId: 'p1', name: 'Gold', product: 'Gold Card', deletedAt: null, createdAt: new Date() });
  db('decisionMonitorProfile').push({ id: `m-${T}`, topicId: T, projectId: 'p1', scoreField: 's', limitField: null, approveOutcomes: ['Approve'], keyFields: ['income'], expected: null, expectedBad: { byBand: { 0: 0.2, 1: 0.1, 2: 0.05 } },
    cuts: { __score: { kind: 'num', edges: [500, 600] }, income: { kind: 'num', edges: [100] } } });
});
const refused = (p: Promise<any>, code: number, why?: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); if (why) assert.match(e.message, why); return true; });
const file = (text: string) => ({ base64: Buffer.from(text).toString('base64'), fileName: 'outcomes.csv' });

// ---------------------------------------------------------------- limits
const limit = (id: string, name: string, o: any = {}) => db('decisionLimit').push({ id, projectId: 'p1', topicId: T, draft: null, live: { name, when: 'income > 1', effect: 'record', reason: null, startsAt: null, owner: 'ann', reads: { words: ['income'], types: {}, blanks: [] } }, version: 1, deletedAt: null, createdAt: new Date(), ...o });
test('the page says how often each limit was broken, also one that is gone, and none against the test cases', async () => {
  limit('a', 'Highest amount'); limit('b', 'Old one', { deletedAt: new Date() }); limit('x', 'Of another product', { topicId: 'other' });
  roll(30, 10, {}); Object.assign(db('decisionRollup')[0].limits, { a: 1, '(any)': 1 }); roll(1, 20, {}); Object.assign(db('decisionRollup')[1].limits, { a: 5, b: 2, '(any)': 6 });
  const of = async (baseline: any) => (await monitor.live(T, { from: hourAgo(24), to: new Date(), baseline }, ann)).limits;
  assert.deepEqual(await of('previous'), { any: 6, rows: [{ id: 'a', name: 'Highest amount', effect: 'record', n: 5, share: 0.25, before: 1 }, { id: 'b', name: 'Old one', effect: 'record', n: 2, share: 0.1, before: 0 }] });
  assert.equal((await of('expected')).rows[0].before, null);
});
test('an alert on a broken limit fires at the first one, without a baseline, and watches the limit it was made for', async () => {
  limit('a', 'Highest amount'); limit('b', 'Lowest age'); roll(0, 3, {}); Object.assign(db('decisionRollup')[0].limits, { b: 1, '(any)': 1 });
  const all = await monitor.addAlert({ metric: 'decision_limit_breaches', topicId: T, threshold: 1 }, ann), one = await monitor.addAlert({ metric: 'decision_limit_breaches', topicId: T, threshold: 1, limitId: 'a' }, ann);
  assert.deepEqual([(all.config as any).limitId, (one.config as any).limitId, (one.config as any).minDecisions], [undefined, 'a', 1]); assert.equal(one.name, 'Gold Card: limit "Highest amount" broken by 1 decision or more');
  assert.deepEqual([(await monitor.measureDecision(all)).value, (await monitor.measureDecision(one)).value], [1, 0]); assert.match((await monitor.measureDecision(one)).message, /0 of 3 decisions broke the limit "Highest amount"/);
  for (const r of db('alertRule')) Object.assign(r, { enabled: true, channels: [] }); await evaluateAll(); assert.deepEqual(db('alertEvent').map(e => [e.ruleId, e.status ?? 'FIRING', e.message]), [[all.id, 'FIRING', 'Gold Card: 1 of 3 decisions broke a limit']]);
  await refused(monitor.addAlert({ metric: 'decision_limit_breaches', topicId: T, threshold: 1, limitId: 'nothing' }, ann), 404, /Limit/);
});

// ---------------------------------------------------------------- manual review
test('manual review: the share now and before, by the usual words or those that were chosen, beside the capacity', async () => {
  roll(30, 10, {}); db('decisionRollup')[0].outcomes = { Approve: 9, Refer: 1 }; roll(1, 20, {}); db('decisionRollup')[1].outcomes = { Approve: 10, Refer: 5, 'Call customer': 5 };
  const of = async () => (await monitor.live(T, { from: hourAgo(24), to: new Date(), baseline: 'previous' }, ann)).review;
  const usual = await of(); assert.deepEqual([usual.outcomes, usual.capacity, usual.n, usual.share, usual.before], [[], null, 5, 0.25, 0.1]); assert.deepEqual(usual.days.map(d => [d.n, d.over]), [[5, null]]);
  await monitor.setProfile(T, { reviewOutcomes: [' refer ', 'Call customer', ''], reviewCapacity: '8' }, ann); assert.deepEqual([profile().reviewOutcomes, profile().reviewCapacity], [['refer', 'Call customer'], 8]);
  const chosen = await of(); assert.deepEqual([chosen.n, chosen.share, chosen.days.map(d => [d.n, d.over])], [10, 0.5, [[10, 2]]]);
  for (const reviewCapacity of [0, -1, 1.5, 'many']) await refused(monitor.setProfile(T, { reviewCapacity }, ann), 400, /whole number above 0/);
  await monitor.setProfile(T, { reviewCapacity: null }, ann); assert.equal(profile().reviewCapacity, null); await monitor.setProfile(T, { approveOutcomes: ['Approve'] }, ann); assert.deepEqual(profile().reviewOutcomes, ['refer', 'Call customer']);
});
test('an alert on manual reviews reads today against the capacity, and says nothing without one', async () => {
  roll(0, 20, {}); db('decisionRollup')[0].outcomes = { Approve: 8, Refer: 12 }; const rule = alert('decision_review_load', { minDecisions: 1 }, { threshold: 100 });
  assert.equal((await monitor.measureDecision(rule)).noData, true);
  await monitor.setProfile(T, { reviewCapacity: 10 }, ann); const m = await monitor.measureDecision(rule); assert.equal(m.value, 120); assert.equal(m.message, 'Gold Card: 12 for manual review today, 10 a day are possible'); assert.equal(m.details.n, 20);
});

// ---------------------------------------------------------------- outcomes
test('a file of outcomes finds the latest decision by a field of the request, and names every line it did not store', async () => {
  ran('first', { application_id: 'UL-1' }, { createdAt: hourAgo(50) }); ran('second', { application_id: 'UL-1' }); ran('two', { application_id: 'UL-2' }); ran('three', { application_id: 'UL-3' });
  const r = await monitor.uploadOutcomes(T, { ...file('Application ID,Outcome,Date\nUL-1,Default,30/11/2026\nUL-2,90 days late,\nUL-3,good,31/11/2026\nUL-9,good,\n'), matchBy: 'application_id' }, ann);
  assert.deepEqual([r.rows, r.stored, r.notFound, r.unreadable], [4, 1, 1, 2]);
  assert.deepEqual(r.problems, [{ row: 3, key: 'UL-2', why: '"90 days late" is not known as good or bad' }, { row: 4, key: 'UL-3', why: '"31/11/2026" is not a date' }, { row: 5, key: 'UL-9', why: 'No decision found' }]);
  assert.deepEqual(db('decisionOutcome').map(o => [o.executionId, o.outcome, o.bad, o.scoreBin, o.outcomeDate.toISOString().slice(0, 10)]), [['second', 'Default', true, '1', '2026-11-30']]);
  assert.deepEqual(db('auditLog').map(a => [a.action, a.resourceId, a.details.stored]), [['outcomes.upload', T, 1]]);
});
test('outcomes by decision number, of this product only', async () => {
  ran('d1', {}); ran('d2', {}, { requestId: 'UL-2' }); ran('far', {}, { lineage: { topicId: 'another' } });
  const r = await monitor.uploadOutcomes(T, { outcomes: [{ decisionId: 'd1', bad: true }, { decisionId: 'UL-2', outcome: '90 DPD', bad: false }, { decisionId: 'far', outcome: 'good' }] }, ann);
  assert.deepEqual([r.stored, r.problems], [2, [{ row: 3, key: 'far', why: 'No decision found' }]]); assert.deepEqual(db('decisionOutcome').map(o => [o.executionId, o.outcome, o.bad]), [['d1', 'bad', true], ['d2', '90 DPD', false]]);
  await refused(monitor.uploadOutcomes(T, {}, ann), 400, /Choose a file/); await refused(monitor.uploadOutcomes(T, { outcomes: [] }, ann), 400); await refused(monitor.uploadOutcomes(T, { base64: 'AAAA', fileName: 'a.txt' }, ann), 400, /neither/); await refused(monitor.uploadOutcomes('nobody', { outcomes: [{}] }, ann), 404);
});
test('long lists go in parts of 1,000, and more than 10,000 are refused', async () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => ({ decisionId: `d${i}`, outcome: 'good' })); ran('d1500', {});
  const r = await monitor.uploadOutcomes(T, { outcomes: list(1600) }, ann); assert.deepEqual([r.stored, r.notFound, r.problems.length], [1, 1599, 200]);
  assert.deepEqual(asked.filter(a => /"requestId" = ANY/.test(a.sql)).map(a => a.args[0].length), [1000, 600]); await refused(monitor.uploadOutcomes(T, { outcomes: list(10_001) }, ann), 400, /at most 10,000/);
});
test('only who may change the product uploads outcomes or asks for its fields', async () => {
  const rights = { products: ['view', 'edit', 'submit'] }; setTeams([{ id: 'gold', name: 'gold', members: ['gil'], rights, products: ['Gold Card'] }, { id: 'silver', name: 'silver', members: ['sue'], rights, products: ['Silver Card'] }] as any);
  ran('d1', { income: 5, application_id: 'UL-1' }); const gil = person('gil'), sue = person('sue'), eye = person('eye', 'VIEWER'); const body = { outcomes: [{ decisionId: 'd1', outcome: 'good' }] };
  for (const u of [sue, eye]) { await refused(monitor.uploadOutcomes(T, body, u), 403); await refused(monitor.inputFields(T, u), 403); } assert.equal(db('decisionOutcome').length, 0);
  assert.equal((await monitor.uploadOutcomes(T, body, gil)).stored, 1); assert.deepEqual(await monitor.inputFields(T, gil), { fields: ['application_id', 'income'] });
});

// ---------------------------------------------------------------- alerts
test('an alert that fires stays when decisions stop, says why once, and is resolved by enough decisions', async () => {
  alert('decision_psi', { baseline: 'previous', minDecisions: 30 }); db('alertEvent').push({ id: 'ev', ruleId: 'al', status: 'FIRING', value: 1, message: 'PSI 1.000', startedAt: new Date() });
  roll(72, 100, { 0: 50, 1: 50 }); roll(2, 12, { 0: 12 });
  await evaluateAll(); await evaluateAll(); const [ev] = db('alertEvent'), [r] = db('alertRule');
  assert.deepEqual([ev.status, ev.message], ['FIRING', 'Not enough data · PSI 1.000']); assert.deepEqual(r.config, { baseline: 'previous', minDecisions: 30, last: '12 decisions in the window (needs 30)' }); assert.equal(db('monitorNotification').length, 0);
  Object.assign(db('decisionRollup')[1], { n: 80, score: { 0: 40, 1: 40 } }); await evaluateAll(); assert.equal(ev.status, 'RESOLVED'); assert.match(r.config.last, /score PSI 0\.000/); assert.equal(db('monitorNotification').length, 1);
});
test('a baseline that is too small clears nothing either', async () => {
  roll(72, 8, { 0: 8 }); roll(2, 300, { 1: 300 }); const m = await monitor.measureDecision(alert('decision_psi', { minDecisions: 30 }));
  assert.deepEqual([m.value, m.noData, m.message], [0, true, 'Baseline has 8 decisions (needs 30)']);
  assert.equal((await monitor.measureDecision(alert('decision_psi', { minDecisions: 5 }))).noData, undefined);
});
test('the bad rate alert counts the outcomes of 90 days, not the decisions of its window', async () => {
  const add = (n: number, bad: boolean) => { for (let i = 0; i < n; i++) db('decisionOutcome').push({ id: `${bad}${i}`, topicId: T, executionId: `${bad}${i}`, bad, scoreBin: '1' }); };
  const rule = alert('decision_bad_rate_gap', { minDecisions: 10 }, { windowMin: 60, threshold: 2 }); add(1, true);
  const few = await monitor.measureDecision(rule); assert.deepEqual([few.value, few.noData, few.message], [0, true, '1 outcomes in 90 days (needs 10)']);
  add(19, false); const m = await monitor.measureDecision(rule); assert.equal(m.noData, undefined); assert.ok(Math.abs(m.value - -5) < 1e-9, String(m.value)); assert.match(m.message, /bad rate 5\.0% on 20 outcomes, expected 10\.0%/); assert.match(m.details.href, /tab=outcomes/);
});
test('the smallest number is given with a new alert and can be changed later', async () => {
  const made = await monitor.addAlert({ metric: 'decision_psi', topicId: T, threshold: 0.25, minDecisions: 200 }, ann); assert.equal((made.config as any).minDecisions, 200);
  assert.equal(((await monitor.addAlert({ metric: 'decision_psi', topicId: T, threshold: 0.25 }, ann)).config as any).minDecisions, 30); await refused(monitor.addAlert({ metric: 'decision_psi', topicId: T, threshold: 0.25, minDecisions: 2.5 }, ann), 400, /whole number/);
  alert('decision_psi', { baseline: 'expected', last: 'x' }); alert('error_rate', null, { id: 'api', target: null });
  const layer = (platformRoutes as any).stack.find((l: any) => l.route?.path === '/alerts/:id' && l.route.methods.put);
  const put = (id: string, body: any) => new Promise<any>((yes, no) => { const res: any = { status: () => res, json: (x: any) => yes(x.data) }; layer.route.stack.at(-1).handle({ params: { id }, body, query: {}, headers: {}, user: ann }, res, no); });
  assert.deepEqual((await put('al', { config: { minDecisions: 500, baseline: 'other' } })).config, { baseline: 'expected', last: 'x', minDecisions: 500 }); await refused(put('al', { config: { minDecisions: 0 } }), 400, /whole number/);
  assert.equal((await put('al', { threshold: 0.3 })).config.minDecisions, 500); assert.equal((await put('api', { config: { minDecisions: 5 } })).config, null);
});

// ---------------------------------------------------------------- reading and bands
test('the page gets the counts behind PSI and CSI', async () => {
  roll(30, 400, { 0: 200, 1: 200 }); roll(2, 12, { 0: 12 }); const to = new Date();
  const d = await monitor.live(T, { from: new Date(+to - 24 * HOUR), to, baseline: 'previous' }, ann);
  assert.deepEqual([d.score.n, d.score.baseN, d.score.verdict], [12, 400, 'Few decisions']); assert.deepEqual([d.fields[0].n, d.fields[0].baseN], [0, 0]);
});
const backtest = (n: number) => { db('bulkRun').push({ id: 'b1', name: 'Development', targetType: 'topic', targetId: T, status: 'COMPLETED', createdAt: new Date() }); for (let i = 0; i < n; i++) db('bulkRunRow').push({ id: `x${i}`, runId: 'b1', idx: i, input: { income: i }, output: { outcome: 'Approve', outputs: { s: 400 + i } }, status: 'PASSED' }); };
test('a backtest of 200 rows or more sets the bands, carries the expected bad rates and has the last 30 days counted again', async () => {
  backtest(300); const r = await monitor.takeExpected(T, 'backtest', ann); const p = profile(); assert.deepEqual([r.n, r.recounting], [300, true]);
  assert.deepEqual(p.cuts.__score.edges, [430, 460, 490, 520, 550, 580, 610, 640, 670]); assert.equal(p.cuts.income.edges.length, 9); assert.deepEqual(Object.values(p.expected.rollup.score), Array(10).fill(30));
  const by = p.expectedBad.byBand; assert.deepEqual([by[0], by[3], by[9]], [0.2, 0.1333, 0.05]); assert.deepEqual((r as any).expectedBad, p.expectedBad);
  assert.deepEqual(db('queueJob').map(j => [j.queue, j.payload]), [['monitor.rebuild', { topicId: T, days: 30, bands: true }]]);
  ran('kept', {}, { output: { outputs: { s: 650 } } }); db('decisionOutcome').push({ id: 'o1', topicId: T, executionId: 'kept', scoreBin: '2' }, { id: 'o2', topicId: T, executionId: 'gone', scoreBin: '1' });
  await monitor.rebuild(T, 30, true); assert.deepEqual(db('decisionOutcome').map(o => o.scoreBin), ['8', null]);
  assert.equal((await monitor.takeExpected(T, 'backtest', ann)).recounting, false, 'the same backtest changes nothing');
});
test('rows of the past that say who turned bad give the expected bad rate of each band', async () => {
  backtest(300); db('bulkRunRow').forEach((r, i) => { r.input.bad_flag = i < 60 && i % 2 ? 1 : 0; });
  await monitor.takeExpected(T, 'backtest', ann); assert.notEqual(profile().expectedBad.from, 'bad_flag', 'typed rates are carried over, not replaced');
  profile().expectedBad = null; await monitor.takeExpected(T, 'backtest', ann); const e = profile().expectedBad; assert.equal(e.from, 'bad_flag'); assert.deepEqual([e.byBand[0], e.byBand[1], e.byBand[2], e.byBand[9]], [0.5, 0.5, 0, 0]);
  db('bulkRunRow').forEach(r => { r.input.bad_flag = 0; }); await monitor.takeExpected(T, 'backtest', ann); assert.equal(profile().expectedBad.byBand[0], 0, 'a later backtest replaces what an earlier one gave');
});
test('saving another setting keeps the rates a backtest worked out and where they came from; a rate that is typed counts as typed', async () => {
  backtest(300); db('bulkRunRow').forEach((r, i) => { r.input.bad_flag = i < 7 ? 1 : 0; }); profile().expectedBad = { overall: 0.02 }; await monitor.takeExpected(T, 'backtest', ann);
  const worked = structuredClone(profile().expectedBad); assert.deepEqual([worked.from, worked.byBand[0], worked.overall], ['bad_flag', 0.2333, 0.02]);
  // what the form sends: every band in percent with one decimal, and no word of where they came from
  const form = (o: any = {}) => ({ byBand: { ...Object.fromEntries(Object.entries<number>(worked.byBand).map(([k, v]) => [k, Number(String(Math.round(v * 1000) / 10)) / 100])), ...o } });
  await monitor.setProfile(T, { keyFields: ['income', 'age'], expectedBad: form() }, ann); assert.deepEqual(profile().expectedBad, worked); assert.deepEqual(profile().keyFields, ['income', 'age']);
  await monitor.setProfile(T, { expectedBad: { ...form(), from: 'made up' } }, ann); assert.equal(profile().expectedBad.from, 'bad_flag');
  await monitor.setProfile(T, { expectedBad: form({ 0: 0.2334 }) }, ann); const typed = profile().expectedBad; assert.deepEqual(['from' in typed, typed.byBand[0], typed.overall], [false, 0.2334, 0.02]);
  db('bulkRunRow').forEach(r => { r.input.bad_flag = 0; }); await monitor.takeExpected(T, 'backtest', ann); assert.equal(profile().expectedBad.byBand[0], 0.2334, 'a backtest does not replace what was typed');
});
test('a band that is emptied counts as typed, and what is no list of bands is kept as it is sent', () => {
  const was = { byBand: { 0: 0.1333, 1: 0.05 }, from: 'bad_flag', overall: 0.08 };
  assert.deepEqual(savedRates(was, { byBand: { 0: 0.133, 1: 0.05 } }), was); assert.deepEqual(savedRates(was, { byBand: { 0: 0.133 } }), { byBand: { 0: 0.133 }, overall: 0.08 });
  assert.deepEqual(savedRates(was, { byBand: { 0: 0.133, 2: 0.05 } }), { byBand: { 0: 0.133, 2: 0.05 }, overall: 0.08 }); assert.deepEqual(savedRates(was, { byBand: { 0: 0.133, 1: 0.05 }, overall: 0.1 }), { ...was, overall: 0.1 });
  assert.equal(savedRates(was, 0.02), 0.02); assert.equal(savedRates(was, null), null); assert.deepEqual(savedRates(null, { byBand: { 0: 0.1 }, from: 'x' }), { byBand: { 0: 0.1 } }); assert.deepEqual(savedRates(0.02, { byBand: {} }), { byBand: {} });
});
test('the field that says who turned bad is found by its name and its values', () => {
  assert.equal(badField([{ score: 1, bad_flag: 0 }, { score: 0, bad_flag: 1 }]), 'bad_flag'); assert.equal(badField([{ 'customer.isBad': 'yes' }, { 'customer.isBad': 'no' }]), 'customer.isBad');
  assert.equal(badField([{ bad_debt: 1200 }, { bad_debt: 0 }]), null); assert.equal(badField([{ score: 0 }]), null);
});
test('a small backtest leaves the bands as they are', async () => {
  backtest(50); const r = await monitor.takeExpected(T, 'backtest', ann); assert.deepEqual([r.n, r.recounting], [50, false]); assert.deepEqual(profile().cuts.__score.edges, [500, 600]); assert.equal(profile().expected.n, 50); assert.equal(db('queueJob').length, 0);
});
