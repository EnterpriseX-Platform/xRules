// npx tsx --test src/__tests__/shadow-match.test.ts
// A product beside the system it replaces: how often each result and each rule agrees, the steps behind a difference, the requests the old
// system answers in another way since the baseline, and which answers count for what is approved now.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as sh from '../platform/shadow.js';
import * as gate from '../platform/gate.js';
import { answerKeyNow } from '../platform/answer-key.js';
import { forgetZones } from '../platform/decision-day.js';
import { giver, LIMITS, UNKNOWN } from '../platform/migrate/reconcile.js';
import { fieldRates, ruleRates } from '../platform/shadow-rates.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
// the newest published version of each rule or flow, which the fakes do not count
for (const [model, id] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[model], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await (prisma as any)[model].findMany({ where: a.where })) m.set(r[id], Math.max(m.get(r[id]) ?? 0, r.version)); return [...m].map(([k, version]) => ({ [id]: k, _max: { version } })); } });
beforeEach(reset);
const rule = (id: string, lines: any[], o: any = {}) => {
  const definition = { lines }; db('rule').push({ id, slug: id, alias: null, projectId: 'p1', topicId: 't1', name: `Rule ${id}`, type: 'FORMULA', status: 'PUBLISHED', version: 1, definition, enabled: true, deletedAt: null, tags: [], ...o });
  db('ruleVersion').push({ id: `${id}-1`, ruleId: id, version: 1, status: 'PUBLISHED', definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() });
};
const product = () => { db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [{ name: 'Decide', items: ['r1', 'r2'] }], settings: {}, deletedAt: null, product: null, approvedVersion: 0, tags: [] }); rule('r1', [{ name: 'Approved', expr: 'Score >= 600' }]); rule('r2', [{ name: 'Limit', expr: 'Score * 10' }]); };
const ann = () => person('ann', 'MEMBER') as any; const answers = () => db('shadowAnswer');

test('which rule gave a result', () => {
  const trace = [{ id: 'a', output: { limit: 5, x: 1 }, added: ['R1'] }, { id: 'b', output: { limit: 7 }, added: ['R2'] }, { id: 'c', skipped: 'not valid on this day', output: { limit: 9 } }];
  assert.equal(giver(trace, 'limit', { limit: 7 }), 'b'); assert.equal(giver(trace, 'LIMIT', { limit: 7 }), 'b'); assert.equal(giver(trace, 'x', {}), 'a'); assert.equal(giver(trace, 'other', {}), ''); assert.equal(giver([], 'x', {}), '');
  for (const f of ['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult', 'Codes', 'Final']) assert.equal(giver(trace, f, { reason: 'R1' }, { reasons: 'codes', decision: 'final' }), 'a', f);
  // a step that decides itself, and one that sets the word of the result
  assert.equal(giver([...trace, { id: 'd', decision: 'Refer' }], 'outcome', { reason: 'R1' }), 'd'); assert.equal(giver([...trace, { id: 'd', decision: 'Refer' }], 'reasons', { reason: 'R1' }), 'a');
  assert.equal(giver([...trace, { id: 'e', output: { Code: 'X' } }], 'Code', { reason: 'R1' }, { result: 'Code' }), 'e'); assert.equal(giver(trace, 'Code', { reason: 'R1' }, { result: 'Code' }), 'a');
  assert.equal(giver(trace, 'outcome', { reason: null }), '', 'no reason, so no rule');
});
test('a limit that changed the answer is named, and steps that were not kept are unknown', () => {
  const limits = { id: 'limits', limits: [{ id: 'l1' }], decision: 'Decline', added: ['L1'] } as any, trace = [{ id: 'a', output: { limit: 5 }, added: ['R1'] }, limits];
  for (const f of ['outcome', 'reason', 'decisionResult', 'reasonText']) assert.equal(giver(trace, f, { reason: 'L1' }), LIMITS, f); assert.equal(giver(trace, 'limit', { reason: 'L1' }), 'a'); assert.equal(giver(trace, 'reasons', { reason: 'L1' }), LIMITS);
  assert.equal(giver([trace[0], { id: 'limits', limits: [{ id: 'l1' }] } as any], 'outcome', { reason: 'R1' }), 'a', 'a limit that is only recorded gives nothing');
  assert.equal(giver(undefined, 'limit', {}), UNKNOWN); assert.equal(giver(null, 'outcome', {}), UNKNOWN);
});
test('the counts get names, and the most differences come first', () => {
  assert.deepEqual(fieldRates([{ field: 'b', total: 10, same: 10 }, { field: 'a', total: 10, same: 10 }, { field: 'c', total: 5, same: 1 }, { field: 'd', total: 20, same: 20 }]).map(x => x.field), ['c', 'd', 'a', 'b']);
  const rows = ruleRates([{ rule: 'r1', total: 10, same: 9 }, { rule: '', total: 4, same: 0 }, { rule: 'gone1', total: 2, same: 1 }, { rule: 'gone2', total: 3, same: 2 }, { rule: UNKNOWN, total: 1, same: 1 }, { rule: LIMITS, total: 1, same: 0 }], new Map([['r1', { name: 'Decide', kind: 'rule' }]]));
  assert.deepEqual(rows.map(r => [r.ruleId, r.name, r.total, r.same]), [[null, 'No rule gives it', 4, 0], [null, 'Removed rule', 5, 3], ['r1', 'Decide', 10, 9], [null, 'Limits', 1, 0], [null, 'Unknown', 1, 1]]);
});
test('what the old system answers in another way: a value, one that is gone, one that is new', () => {
  assert.deepEqual(sh.movedFields({ a: 1, b: 'x', c: { d: 2 }, e: 5 }, { a: '1', b: 'y', c: {}, f: 3, e: 6 }, ['e']), [{ field: 'b', was: 'x', now: 'y' }, { field: 'c.d', was: 2, now: null }, { field: 'f', was: null, now: 3 }]);
  assert.deepEqual(sh.movedFields({ codes: ['A', 'B'], n: null }, { codes: ['B', 'A'] }), []);
});

test('a compared request keeps which answers were compared, who gave ours, and what answered', async () => {
  product(); const a = ann(); await sh.start('t1', { pairs: [{ theirs: 'line', ours: 'Limit' }], ignore: ['time'] }, a); await sh.record('t1', { key: 'A', input: { Score: 700 }, answer: { Approved: true, line: 6000, time: 'x', city: 'y' } });
  const [x] = answers(); assert.deepEqual(x.fields, ['Approved', 'line', 'city']); assert.deepEqual(x.rules, { Approved: 'r1', line: 'r2', city: '' }); assert.deepEqual(x.diffs.map((d: any) => d.field), ['line', 'city']);
  assert.match(x.answeredBy, /^[0-9a-f]{16}$/); assert.equal(x.answeredBy, await answerKeyNow('t1')); await sh.again('t1', { all: true }, a); assert.equal(answers()[0].answeredBy, x.answeredBy, 'the same content, the same mark');
});
test('a request without an answer compares no result', async () => {
  product(); rule('r3', [], { type: 'SCRIPT', definition: { source: 'throw new Error("no")' } }); db('ruleVersion').at(-1).definition = { source: 'throw new Error("no")' }; db('topic')[0].stages[0].items.push('r3');
  await sh.start('t1', {}, ann()); const r = await sh.record('t1', { input: { Score: 700 }, answer: { Approved: true } }); assert.equal(r.failed, 1); assert.deepEqual([answers()[0].fields, answers()[0].rules, answers()[0].same], [[], {}, false]);
});

test('the overview says how many requests its tables are made from, and its days are those of the organization', async () => {
  forgetZones(); db('workspace').find(w => w.id === 'ws1').settings = { timeZone: 'Pacific/Auckland' }; product(); const a = ann(); await sh.start('t1', {}, a);
  await sh.record('t1', { items: [{ key: 'A', input: { Score: 700 }, answer: { Approved: true } }, { key: 'B', input: { Score: 1 }, answer: { Approved: true } }, { key: 'C', input: { Score: 2 }, answer: { Approved: true } }] });
  answers()[0].answeredBy = null; Object.assign(answers()[1], { fields: [], rules: {}, answeredBy: null });   // the mark could not be made; kept before the results were
  const read: any[][] = [], was = Object.getOwnPropertyDescriptor(prisma, '$queryRaw')!; Object.defineProperty(prisma, '$queryRaw', { value: async (_: any, ...values: any[]) => { read.push(values); return []; }, configurable: true });
  try { assert.equal((await sh.overview('t1', {}, a)).counted, 2); } finally { Object.defineProperty(prisma, '$queryRaw', was); forgetZones(); }
  assert.equal(read[0][0], 'Pacific/Auckland');
});

test('the mark changes with what can change an answer, and with nothing else', async () => {
  product(); const mark = () => answerKeyNow('t1'); let was = await mark(); assert.ok(was); assert.equal(await mark(), was);
  const moved = async (what: string) => { const now = await mark(); assert.notEqual(now, was, what); was = now; assert.equal(await mark(), was, `${what}: once`); };
  db('testCase').push({ id: 'c', projectId: 'p1', targetType: 'topic', targetId: 't1' }); assert.equal(await mark(), was, 'a test case is none of it');
  db('workspace').find(w => w.id === 'ws1').settings = { requireApproval: false }; await moved('approval is off: every edit is live');
  db('productSetting').push({ id: 's1', projectId: 'p1', name: 'floor', values: { Gold: 1 }, tunable: true, deletedAt: null }); await moved('a setting'); db('productSetting')[0].values = { Gold: 2 }; await moved('its value');
  db('reasonCode').push({ id: 'rc1', projectId: 'p1', code: 'R1', text: 'Too low', outcome: 'Decline', result: null, priority: 1, deletedAt: null }); await moved('a reason');
  const limit = (effect: string) => ({ name: 'Highest line', when: 'line > 500000', effect, reason: { code: 'R1', text: 'Too low', outcome: 'Decline', result: null, priority: 1 }, reads: { words: ['line'], types: { line: 'number' }, blanks: [] }, startsAt: null, retired: false });
  db('decisionLimit').push({ id: 'l1', projectId: 'p1', topicId: null, live: limit('record'), draft: null, deletedAt: null }); assert.equal(await mark(), was, 'a limit that is only recorded changes no answer');
  db('decisionLimit')[0].live = limit('enforce'); await moved('an enforced limit');
});
test('the mark follows what a step calls: a rule, a data set and a model', async () => {
  product(); const graph = { nodes: [{ id: 'i', type: 'input' }, { id: 'c', type: 'ruleCall', data: { ruleSlug: 'p2/far' } }, { id: 'l', type: 'lookup', data: { dataset: 'rates' } }, { id: 'm', type: 'model', data: { model: 'pd' } }], edges: [] };
  db('flow').push({ id: 'f1', slug: 'f1', projectId: 'p1', topicId: 't1', name: 'Score', kind: 'DECISION', status: 'PUBLISHED', version: 1, graph, tags: [], deletedAt: null }); db('flowVersion').push({ id: 'f1-1', flowId: 'f1', version: 1, status: 'PUBLISHED', graph });
  rule('far', [{ name: 'x', expr: '1' }], { projectId: 'p2', topicId: null }); db('dataset').push({ id: 'd1', slug: 'rates', name: 'rates', projectId: 'p1', activeSnapshotId: 'a', updatedAt: new Date(0) });
  db('model').push({ id: 'm1', slug: 'pd', projectId: 'p1', config: {} }); db('modelVersion').push({ id: 'mv1', modelId: 'm1', version: 1, status: 'PUBLISHED' });
  let was = await answerKeyNow('t1'); const moved = async (what: string) => { const now = await answerKeyNow('t1'); assert.notEqual(now, was, what); was = now; };
  assert.equal(await answerKeyNow('t1'), was); db('ruleVersion').push({ ...db('ruleVersion').at(-1), id: 'far-2', version: 2, definition: { lines: [{ name: 'x', expr: '2' }] } }); await moved('the rule it calls');
  db('dataset')[0].activeSnapshotId = 'b'; await moved('the rows it looks up'); db('modelVersion')[0].id = 'mv2'; await moved('the model that answers');
});

test('a script that works out which rule it calls: any rule of the project can change its answer', async () => {
  product(); const script = (source: string) => { rule('s', [], { type: 'SCRIPT', definition: { source } }); db('ruleVersion').at(-1).definition = { source }; }; rule('other', [{ name: 'x', expr: '1' }], { topicId: null });
  const again = (n: number) => db('ruleVersion').push({ ...db('ruleVersion').find(v => v.ruleId === 'other'), id: `other-${n}`, version: n, definition: { lines: [{ name: 'x', expr: String(n) }] } }); db('topic')[0].stages[0].items.push('s');
  script('return await DR.solve("r1", input);'); let was = await answerKeyNow('t1'); again(2); assert.equal(await answerKeyNow('t1'), was, 'the name is known, and it is another rule');
  reset(); product(); rule('other', [{ name: 'x', expr: '1' }], { topicId: null }); db('topic')[0].stages[0].items.push('s'); script('return await DR.solve(input.which, input);');
  was = await answerKeyNow('t1'); assert.ok(was); assert.equal(await answerKeyNow('t1'), was); again(2); assert.notEqual(await answerKeyNow('t1'), was);
});

test('from the baseline on, a request that is sent again shows where the old system changed', async () => {
  product(); const a = ann(); await sh.start('t1', { ignore: ['time'] }, a); const send = (key: string, answer: any, input: any = { Score: 700 }) => sh.record('t1', { key, input, answer }); const row = (k: string) => answers().find(x => x.key === k);
  for (const k of ['A', 'B', 'C']) await send(k, { Approved: true, time: 1 }); const set = await sh.baseline('t1', a); assert.equal(set.requests, 3); assert.equal(+db('shadowRun')[0].baselineAt, +set.baselineAt); assert.equal(db('shadowRun')[0].baselineBy, a.email);
  assert.deepEqual(db('auditLog').filter(x => x.action === 'shadow.baseline').map(x => x.details.requests), [3]);
  await send('A', { Approved: false, time: 2 }); await send('B', { Approved: true, time: 2 }); await send('C', { Approved: false }, { Score: 1 }); await send('D', { Approved: true });
  assert.deepEqual(['A', 'B', 'C', 'D'].map(k => !!row(k).moved), [true, false, false, false], 'another request under the same key, and a new one, are no change'); assert.deepEqual(row('A').baseline, { Approved: true, time: 1 }); assert.equal(row('C').baseline, null);
  await send('A', { Approved: false, extra: 1 }); assert.deepEqual([row('A').moved, row('A').baseline], [true, { Approved: true, time: 1 }], 'held against the baseline, not against the last one');
  const list = await sh.rows('t1', { show: 'moved' }, a); assert.equal(list.total, 1); assert.deepEqual((list.rows[0] as any).changes, [{ field: 'Approved', was: true, now: false }, { field: 'extra', was: null, now: 1 }]); assert.ok(!('theirs' in list.rows[0]) && !('baseline' in list.rows[0]));
  assert.equal((await sh.overview('t1', {}, a)).moved, 1);
  await sh.change('t1', { ignore: ['time', 'Approved', 'extra'] }, a); await sh.again('t1', { all: true }, a); assert.equal(row('A').moved, false, 'an answer that is not compared any more');
  await send('A', { Approved: true, time: 1 }); assert.equal(row('A').moved, false); await sh.baseline('t1', a); assert.deepEqual([row('A').baseline, row('A').moved], [null, false]);
});
/** What another copy of the server does right after the kept requests were read once. */
const meanwhile = (change: () => void) => { const m = (prisma as any).shadowAnswer, read = m.findMany; m.findMany = async (q: any) => { m.findMany = read; const out = await read(q); change(); return out; }; };
test('a request that is sent again while the kept ones are run again keeps its own answer', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); await sh.record('t1', { key: 'A', input: { Score: 700 }, answer: { Approved: false } }); assert.equal(answers()[0].same, false);
  meanwhile(() => Object.assign(answers()[0], { input: { Score: 1 }, theirs: { Approved: false }, ours: { Approved: false }, diffs: [], same: true, createdAt: new Date() }));
  assert.deepEqual(await sh.again('t1', { all: true }, a), { done: 1, same: 0, next: null }); assert.deepEqual([answers()[0].same, answers()[0].ours, answers()[0].diffs], [true, { Approved: false }, []]);
});
test('a baseline that is set while requests are answered is the one that counts', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); const send = (answer: any) => sh.record('t1', { key: 'A', input: { Score: 700 }, answer }); await send({ Approved: true }); await sh.baseline('t1', a); await send({ Approved: false }); assert.equal(answers()[0].moved, true);
  const set = () => { db('shadowRun')[0].baselineAt = new Date(Date.now() + 1000); Object.assign(answers()[0], { baseline: null, moved: false }); };
  meanwhile(set); await sh.again('t1', { all: true }, a); assert.deepEqual([answers()[0].moved, answers()[0].baseline], [false, null], 'run again');
  Object.assign(answers()[0], { baseline: { Approved: true }, moved: true }); meanwhile(() => { set(); db('shadowRun')[0].baselineAt = new Date(Date.now() + 2000); });
  await send({ Approved: false }); assert.deepEqual([answers()[0].moved, answers()[0].baseline], [false, { Approved: false }], 'sent again: held against what it had answered by then');
});
test('the steps of a request show its data: who may not see that gets none, and who only looks sets no baseline', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); await sh.record('t1', { key: 'A', at: '2025-03-01', input: { Score: 550 }, answer: { Approved: true } }); const [x] = answers();
  const t = await sh.trace('t1', x.id, a); assert.deepEqual([t.error, t.sameAsKept], [null, true]); assert.deepEqual(t.steps.map((s: any) => [s.nodeId, s.status]), [['r1', 'ok'], ['r2', 'ok']]); assert.equal(t.answer.Approved, false); assert.equal(db('execution').length, 0);
  x.ours = { ...x.ours, Limit: 1 }; assert.equal((await sh.trace('t1', x.id, a)).sameAsKept, false); assert.equal(answers()[0].ours.Limit, 1, 'nothing is kept');
  await assert.rejects(sh.trace('t1', 'other', a), (e: any) => e.statusCode === 404); await assert.rejects(sh.trace('t1', x.id, { userId: 'stranger', email: 's@x' } as any), (e: any) => [403, 404].includes(e.statusCode));
  await assert.rejects(sh.baseline('t1', person('vic', 'VIEWER') as any), (e: any) => [403, 404].includes(e.statusCode));
});

test('how often the answers match counts only what is approved now', async () => {
  product(); const a = ann(); assert.equal(await sh.matchNow('t1'), null); await sh.start('t1', {}, a); assert.deepEqual(await sh.matchNow('t1'), { total: 0, right: 0, older: 0, since: null });
  await sh.record('t1', { items: [{ key: 'A', input: { Score: 700 }, answer: { Approved: true } }, { key: 'B', input: { Score: 1 }, answer: { Approved: true } }, { key: 'C', input: { Score: 2 }, answer: { Approved: true } }] });
  await sh.settle('t1', { ids: [answers()[1].id], verdict: 'agreed' }, a); await sh.settle('t1', { ids: [answers()[2].id], verdict: 'theirs' }, a); answers()[0].comparedAt = new Date('2026-01-02T03:04:05Z');
  const m = await sh.matchNow('t1'); assert.deepEqual([m!.total, m!.right, m!.older, m!.since!.toISOString()], [3, 2, 0, '2026-01-02T03:04:05.000Z']);
  answers()[1].answeredBy = 'an earlier one'; answers()[2].answeredBy = null; const n = await sh.matchNow('t1'); assert.deepEqual([n!.total, n!.right, n!.older], [1, 1, 2]);
});
test('ready to go live: the match with the old system is there for a product beside one, stops nothing by itself, and is asked again every time', async () => {
  product(); const boss = person('boss', 'OWNER'); setTeams([{ name: 'Credit Policy', members: ['boss'] }]); const G = { projectId: 'p1', product: 't1' }; const NAME = 'Match with the old system';
  const settled = async () => { for (;;) { const g = await gate.gate('p1', 't1', boss); if (!g.running) return g; await new Promise(r => setTimeout(r, 5)); } }; const line = (g: any) => g.results.find((r: any) => r.suite === NAME);
  const before = await gate.gate('p1', 't1', boss); assert.ok(!before.limits.some(l => l.suite === NAME)); await gate.run({ ...G, wait: true }, boss); assert.equal(line(await settled()), undefined);
  await sh.start('t1', {}, boss); await sh.record('t1', { key: 'A', input: { Score: 700 }, answer: { Approved: true } }); await gate.run({ ...G, wait: true }, boss);
  let g = await settled(); assert.deepEqual(g.limits.filter(l => l.suite === NAME).map(l => [l.key, l.standard]), [['shadowMatchMin', 0.95], ['shadowRequestsMin', 100]]); assert.equal(line(g).blocking, false); assert.equal(line(g).ok, false); assert.match(line(g).lines[0].name, /^1 request answered by what is approved now \(at least 100\)/); assert.match(line(g).lines[0].detail, /^compared since \d{4}-/); assert.match(line(g).lines[1].name, /^100\.0% .*target 95\.0%/);
  // another request came in: nothing of the product changed, the check says so all the same
  await sh.record('t1', { key: 'B', input: { Score: 1 }, answer: { Approved: true } }); await gate.run({ ...G, wait: true }, boss); g = await settled(); assert.ok(!line(g).reused); assert.match(line(g).lines[1].name, /^50\.0%/);
  await gate.record({ ...G, kind: 'config', values: { shadowRequestsMin: 1, shadowMatchMin: 0.5, blocking: { [NAME]: true } } }, boss); g = await settled(); assert.deepEqual([line(g).ok, line(g).blocking], [true, true]);
  // turned on, it is asked again when the release is made, whatever the last run said
  const failing = async () => Number(/(\d+) blocking/.exec(await gate.assertReady('p1', 't1').then(() => '0 blocking', (e: any) => e.message))?.[1]); const n = await failing();
  answers()[0].answeredBy = 'an earlier one'; assert.equal(await failing(), n + 1);
});
test('a check that stops a release is worked out for a product that was put beside the old system after the last run', async () => {
  product(); const boss = person('boss', 'OWNER'); setTeams([{ name: 'Credit Policy', members: ['boss'] }]); const G = { projectId: 'p1', product: 't1' }; const settled = async () => { while ((await gate.gate('p1', 't1', boss)).running) await new Promise(r => setTimeout(r, 5)); };
  await gate.run({ ...G, wait: true }, boss); await settled(); await gate.record({ ...G, kind: 'config', values: { shadowRequestsMin: 1, blocking: { 'Match with the old system': true } } }, boss); await settled();
  const failing = async () => Number(/(\d+) blocking/.exec(await gate.assertReady('p1', 't1').then(() => '0 blocking', (e: any) => e.message))?.[1]); const n = await failing(); assert.ok(Number.isInteger(n));
  await sh.start('t1', {}, boss); assert.equal(await failing(), n + 1, 'no request yet'); await sh.record('t1', { key: 'A', input: { Score: 700 }, answer: { Approved: true } }); assert.equal(await failing(), n);
});
