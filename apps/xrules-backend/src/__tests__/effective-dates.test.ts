// npx tsx --test src/__tests__/effective-dates.test.ts
// Lines of a table that hold for some days only, read against the decision date of the run. The engine: src/sim/table.rs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { assertDates, hasDates, inForce, isOver, linesInForce, spanOf } from '../services/effective.js';
import { engineAnswers, evaluateTable, expandForEngine, onDay, rowMatches, LONG_TABLE } from '../services/table-eval.js';
import { applyElseRow, executeDmnLocally, tryLocalExecutor } from '../services/execute.service.js';
import { buildPlan } from '../platform/sim-plan.js';
import { exportDmn } from '../platform/migrate/dmn.js';
import { ranOn } from '../platform/ran-on.js';
import { dayIn, forgetZones } from '../platform/decision-day.js';
import * as rules from '../services/rules.service.js';
import { duplicates } from '../services/tools.service.js';

const on = <T>(day: string, fn: () => T): T => onDay({ asOf: new Date(`${day}T00:00:00Z`) }, fn);
const line = (inputs: any[], outputs: any[], validFrom?: any, validTo?: any, more: any = {}) => ({ inputs, outputs, ...(validFrom !== undefined && { validFrom }), ...(validTo !== undefined && { validTo }), ...more });
const table = (lines: any[], hitPolicy = 'FIRST_MATCH') => ({ hitPolicy, inputs: [{ name: 'score', type: 'number' }], outputs: [{ name: 'fee', type: 'number' }], rules: lines });
const rule = (def: any) => ({ id: 'r1', type: 'DECISION_TABLE', definition: def });
const fees = () => [line(['>= 600'], [10], undefined, '2026-03-31'), line(['>= 600'], [12], '2026-04-01'), line(['else'], [30], undefined, '2026-03-31'), line(['else'], [35], '2026-04-01')];

beforeEach(() => { reset(); forgetZones(); });

test('both days are included, and an open end holds for ever', () => {
  const x = { validFrom: '2026-03-01', validTo: '2026-03-31' }; const day = (d: string) => Date.parse(d);
  assert.deepEqual(['2026-02-28', '2026-03-01', '2026-03-31', '2026-04-01'].map(d => inForce(x, day(d))), [false, true, true, false]);
  assert.equal(inForce({ validFrom: '2026-03-01' }, day('2099-01-01')), true); assert.equal(inForce({ validTo: '2026-03-31' }, day('1999-01-01')), true);
  for (const none of [{}, { validFrom: null, validTo: '' }, { validFrom: ' ' }, null, undefined]) assert.equal(inForce(none, 0), true);
  // a moment in the last day is still that day
  assert.equal(inForce(x, day('2026-03-31T23:59:00Z')), true);
  assert.equal(isOver(x, day('2026-03-31')), false); assert.equal(isOver(x, day('2026-04-01')), true); assert.equal(isOver({ validFrom: '2026-03-01' }, day('2099-01-01')), false);
  assert.deepEqual(spanOf({ validFrom: '1970-01-02', validTo: null }), [1, null]);
  assert.throws(() => inForce({ validTo: '2026-02-31' }, 0), /"2026-02-31" is not a date/);
});

test('a table is read with the lines of the decision date', () => {
  const def = table(fees()); const fee = (day: string, score: number) => on(day, () => executeDmnLocally(rule(def), { score })).fee;
  assert.deepEqual([fee('2026-03-31', 700), fee('2026-04-01', 700), fee('2026-03-31', 500), fee('2026-04-01', 500)], [10, 12, 30, 35]);
  // the change of a line is no second match, a real second one still is
  const unique = rule(table(fees(), 'UNIQUE')); assert.equal(on('2026-04-01', () => executeDmnLocally(unique, { score: 700 })).fee, 12);
  const both = rule(table([line(['>= 600'], [10], undefined, '2026-04-01'), line(['>= 600'], [12], '2026-04-01')], 'UNIQUE'));
  assert.throws(() => on('2026-04-01', () => executeDmnLocally(both, { score: 700 })), /expected 1 match, got 2/);
  // no line on the day at all
  assert.equal(on('2025-01-01', () => executeDmnLocally(rule(table([line(['>= 600'], [12], '2026-04-01')])), { score: 700 })), null);
});

test('every hit policy leaves the other lines out', () => {
  const run = (policy: string, day: string) => on(day, () => evaluateTable(table([line(['>= 600'], [10], undefined, '2026-03-31'), line(['>= 600'], [12], '2026-04-01'), line(['> 0'], [1])], policy), { score: 700 }));
  assert.deepEqual(run('STANDARD', '2026-03-31'), [{ fee: 10 }, { fee: 1 }]); assert.deepEqual(run('ARRAY', '2026-04-01'), { fee: [12, 1] });
  assert.deepEqual(run('EVALUATE_ALL', '2026-04-01'), [{ _match: true, fee: 12 }, { _match: true, fee: 1 }]);
});

test('a line keeps the number it has in the whole table', () => {
  const def = { inputs: [{ name: 'any:items[].code' }], outputs: [], rules: [line(['= A'], [], undefined, '2025-12-31'), line(['= A'], [], '2026-01-01')] };
  assert.match(JSON.stringify(on('2026-04-01', () => evaluateTable(def, { items: [{ code: 'A' }] }))), /line 2/);
  assert.deepEqual(on('2026-04-01', () => fees().map(r => rowMatches(table(fees()), r, { score: 700 }))), [false, true, false, true]);
});

test('a long table finds its lines in those of the day', () => {
  const many = Array.from({ length: LONG_TABLE + 50 }, (_, i) => line([`= ${i}`], [i], undefined, '2026-03-31')).concat(Array.from({ length: LONG_TABLE + 50 }, (_, i) => line([`= ${i}`], [i + 1000], '2026-04-01')));
  const def = table(many);
  for (let k = 0; k < 3; k++) { assert.equal(on('2026-03-31', () => executeDmnLocally(rule(def), { score: 7 })).fee, 7); assert.equal(on('2026-04-01', () => executeDmnLocally(rule(def), { score: 7 })).fee, 1007); }
});

test('a line outside its days asks for no field', () => {
  const two = { ...table([line(['>= 600', '= x'], [1], undefined, '2025-12-31'), line(['>= 600', '-'], [2])]), inputs: [{ name: 'score' }, { name: 'gone' }] };
  assert.equal(on('2026-04-01', () => executeDmnLocally(rule(two), { score: 700 })).fee, 2);
  assert.throws(() => on('2025-04-01', () => executeDmnLocally(rule(two), { score: 700 })), /missing field "gone"/);
});

test('a table with dates never goes to the table engine, which knows none', async () => {
  const def = table(fees()); assert.equal(engineAnswers(def, { score: 700 }), false); assert.equal(engineAnswers(table(fees().map(({ inputs, outputs }: any) => ({ inputs, outputs }))), { score: 700 }), true);
  assert.equal((await on('2026-04-01', () => tryLocalExecutor(rule(def), { score: 700 }, {})) as any).fee, 12);
  // and what is sent all the same holds the lines of the day only
  assert.deepEqual(on('2026-04-01', () => expandForEngine(def)).map((r: any) => r.outputs), [[12]]);
  assert.deepEqual(on('2026-04-01', () => applyElseRow(rule(def), null)), { fee: 35 });
});

test('a table without dates is not touched', () => {
  const lines = [line(['> 1'], [1]), line(['else'], [2])]; assert.equal(linesInForce(lines), lines); assert.equal(hasDates(lines), false);
  assert.equal(hasDates([line(['> 1'], [1], null, '')]), false); assert.equal(hasDates(undefined), false);
});

test('dates are kept one way, and refused with the line they stand in', () => {
  const kept = (from: any, to?: any) => { const d = table([line(['-'], [1], from, to)]); assertDates('DECISION_TABLE', d); const { validFrom, validTo } = d.rules[0] as any; return [validFrom, validTo]; };
  assert.deepEqual(kept('1/3/2026', '20260331'), ['2026-03-01', '2026-03-31']); assert.deepEqual(kept(20260301), ['2026-03-01', undefined]); assert.deepEqual(kept('2026-03-01', '2026-03-01'), ['2026-03-01', '2026-03-01']);
  const blank = table([line(['-'], [1], '', null)]); assertDates('DECISION_TABLE', blank); assert.deepEqual(Object.keys(blank.rules[0]), ['inputs', 'outputs']);
  const bad = (l: any, re: RegExp, what?: string) => assert.throws(() => assertDates('DECISION_TABLE', table([line(['-'], [1]), l]), what), re);
  bad(line(['-'], [1], '31/02/2026'), /Line 2: "31\/02\/2026" is not a date$/); bad(line(['-'], [1], '2026-04-01', '2026-03-31'), /Line 2: the end date is before the start date/);
  bad(line(['-'], [1], 'soon'), /Rule "Fees", line 2: "soon" is not a date/, 'Rule "Fees"'); bad(line(['-'], [1], {}), /is not a date/); bad(line(['-'], [1], true), /is not a date/);
  for (const x of [null, undefined, 'text', { rules: 'none' }, { rules: [null] }]) assertDates('DECISION_TABLE', x);
  // the lines of another kind of rule have no dates
  assertDates('SCRIPT', { rules: [{ validFrom: 'soon' }] });
});

test('a rule is not stored with a date that is none', async () => {
  const boss = person('boss', 'OWNER') as any; const at = { createdAt: new Date(), updatedAt: new Date() };
  db('rule').push({ id: 'r1', slug: 'fees', projectId: 'p1', topicId: null, folderId: null, name: 'Fees', type: 'DECISION_TABLE', status: 'DRAFT', version: 1, tags: [], definition: table(fees()), locked: false, ...at });
  await assert.rejects(rules.updateRule('r1', { definition: table([line(['-'], [1], '2026-13-01')]) } as any, boss), /Line 1: "2026-13-01" is not a date/);
  await assert.rejects(rules.insertRule({ project_id: 'p1', name: 'New', type: 'DECISION_TABLE', definition: table([line(['-'], [1], 'soon')]) } as any, boss), /Line 1: "soon" is not a date/);
});

test('the same conditions in another period are no duplicate', async () => {
  const boss = person('boss', 'OWNER') as any;
  db('rule').push({ id: 'r1', slug: 'fees', projectId: 'p1', topicId: null, name: 'Fees', type: 'DECISION_TABLE', status: 'DRAFT', version: 1, tags: [], definition: table([...fees(), line(['>= 600'], [13], '2026-04-01')]), createdAt: new Date(), updatedAt: new Date() });
  assert.deepEqual((await duplicates('r1', undefined, boss)).duplicateGroups, [{ signature: ['>= 600'], rowIndices: [1, 4] }]);
});

test('a plan names a dated table so that an engine without dates refuses it', async () => {
  const plan = async (def: any) => { db('rule').length = 0; db('rule').push({ id: 'r1', slug: 'fees', projectId: 'p1', topicId: 't1', name: 'Fees', type: 'DECISION_TABLE', status: 'DRAFT', version: 1, tags: [], definition: def, ruleVariables: null, inputSchema: null, outputSchema: null, createdAt: new Date(), updatedAt: new Date() });
    return (await buildPlan({ id: 't1', projectId: 'p1', stages: [], settings: {} }, {}, [{ score: 1 }])).plan.steps[0]; };
  assert.equal((await plan(table(fees()))).kind, 'table_dated'); assert.equal((await plan(table(fees()))).def.rules[1].validFrom, '2026-04-01');
  assert.equal((await plan(table([line(['> 1'], [1])]))).kind, 'table');
});

test('a DMN export refuses what DMN cannot hold', () => {
  const of = (...r: any[]) => () => exportDmn({ id: 't1', name: 'Loan' }, r.map((definition, i) => ({ id: `r${i}`, name: `Fees ${i}`, type: 'DECISION_TABLE', definition })));
  assert.throws(of(table(fees())), /"Fees 0" has dates, which DMN cannot hold: take the dates out/);
  assert.throws(of(table(fees()), table([line(['-'], [1])]), { ...table([line(['-'], [1])]), validTo: '2026-03-31' }), /"Fees 0", "Fees 2" have dates/);
  assert.match(of(table([line(['-'], [1], null)]))().xml, /<decisionTable/);
});

test('a result from before a line started or ended is not one of now', async () => {
  // two places that never have the same day: the line starts today in the one that is ahead
  const [ahead, behind] = ['Pacific/Kiritimati', 'Etc/GMT+12']; const starts = dayIn(ahead).toISOString().slice(0, 10);
  const marks = async (zone: string, def: any, input: any = { score: 1 }): Promise<[boolean, string]> => { db('workspace').find(w => w.id === 'ws1').settings = { timeZone: zone }; forgetZones();
    db('rule').length = 0; db('rule').push({ id: 'r1', slug: 'fees', projectId: 'p1', topicId: null, name: 'Fees', type: 'DECISION_TABLE', status: 'DRAFT', version: 1, tags: [], definition: def, ruleVariables: null, inputSchema: null, outputSchema: null, createdAt: new Date(0), updatedAt: new Date(0) });
    const r = (await ranOn('rule', 'r1'))!; return [r.asks, JSON.stringify(await r.marks(input))]; };
  const dated = table([line(['> 1'], [1], starts), line(['-'], [2])]); const before = await marks(behind, dated);
  assert.equal(before[0], true); assert.notEqual(before[1], (await marks(ahead, dated))[1]); assert.deepEqual(before, await marks(behind, dated));
  // a case with a day of its own is decided the same on any day, and so is one of a table without dates
  const own = { score: 1, _decisionDate: '2026-03-01' }; assert.deepEqual(await marks(behind, dated, own), await marks(ahead, dated, own));
  const plain = table([line(['> 1'], [1])]); assert.deepEqual(await marks(behind, plain), await marks(ahead, plain)); assert.equal((await marks(ahead, plain))[0], false);
});
