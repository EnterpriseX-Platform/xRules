// npx tsx --test src/__tests__/rule-dates.test.ts
// A whole rule that holds for some days only: its product goes on without it on the other days, called alone it says so.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { forgetZones } from '../platform/decision-day.js';
import { deriveDiff, materialize } from '../platform/library.js';
import { buildPlan } from '../platform/sim-plan.js';
import { callerText, REFUSALS } from '../platform/served.js';
import { compileTopic, runTopic } from '../platform/topic-run.js';
import { assertDates, assertInForce, NotInForceError, outOfDays } from '../services/effective.js';
import { executeRule } from '../services/execute.service.js';
import { onDay } from '../services/table-eval.js';

for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
const on = <T>(day: string, fn: () => T): T => onDay({ asOf: new Date(`${day}T00:00:00Z`) }, fn);
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const calc = (name: string, expr: string, more: any = {}) => ({ lines: [{ name, expr }], ...more });
/** A fee until the end of March, another one from April, and a total that reads the fee. */
const OLD = calc('fee', '10', { validTo: '2026-03-31' }), NEW = calc('fee', '12', { validFrom: '2026-04-01' }), TOTAL = calc('total', 'fee + 1');
let n = 0; let id = '';
function product(...defs: any[]) {
  id = `t${++n}`; const items = defs.map((_, i) => `r${n}-${i}`);
  db('topic').push({ id, projectId: 'p1', name: id, product: null, shape: 'steps', stages: [{ id: 's', name: 'S', items }], settings: {}, approved: null, approvedVersion: 0, deletedAt: null, ...at() });
  defs.forEach((definition, i) => {
    db('rule').push({ id: items[i], slug: items[i], projectId: 'p1', topicId: id, name: `Rule ${i}`, type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition, ruleVariables: null, inputSchema: null, outputSchema: null, ...at() });
    db('ruleVersion').push({ id: `v-${items[i]}`, ruleId: items[i], version: 1, status: 'PUBLISHED', definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() });
  });
}
const alone = async (i: number, day: string) => ((await executeRule(`r${n}-${i}`, { _decisionDate: day }, {}, { userId: '__system__', tenantId: '*', roles: ['OWNER'] } as any)) as any).output;

beforeEach(() => { reset(); forgetZones(); process.env.XRULES_REQUIRE_REVIEW = ''; });

test('a product runs the rules of the decision date and says why the others did not', async () => {
  product(OLD, NEW, TOTAL);
  const run = async (day: string, o: any = {}) => { const r = await runTopic(id, { _decisionDate: day }, { scorecards: false, ...o }); return [r.output.fee, r.output.total, r.trace.map((t: any) => t.skipped ?? t.error ?? 'ran')]; };
  for (const o of [{}, { serve: true }]) {
    assert.deepEqual(await run('2026-03-31', o), [10, 11, ['ran', 'Starts on 2026-04-01', 'ran']]); assert.deepEqual(await run('2026-04-01', o), [12, 13, ['Ended on 2026-03-31', 'ran', 'ran']]);
  }
  const batch = await compileTopic(id); assert.equal((await batch.decide({ _decisionDate: '2026-03-31' })).output.fee, 10); assert.equal((await batch.decide({ _decisionDate: '2026-04-01' })).output.fee, 12);
});

test('a rule called by itself outside its days gives no answer', async () => {
  product(OLD, NEW); assert.equal((await alone(0, '2026-03-31')).fee, 10); assert.equal((await alone(1, '2026-04-01')).fee, 12);
  await assert.rejects(alone(0, '2026-04-01'), { code: 'NOT_IN_FORCE', statusCode: 409, message: 'Rule 0 ended on 2026-03-31' }); await assert.rejects(alone(1, '2026-03-31'), { code: 'NOT_IN_FORCE', message: 'Rule 1 starts on 2026-04-01' });
  // the refusal goes out through a flow and an API as it is
  assert.ok(REFUSALS.has('NOT_IN_FORCE')); assert.equal(callerText(new NotInForceError('Rule 0 ended on 2026-03-31')), 'Rule 0 ended on 2026-03-31');
});

test('a rule without days, or with blank ones, always runs', () => {
  for (const d of [{}, null, undefined, { validFrom: null, validTo: '' }]) on('2026-04-01', () => { assert.equal(outOfDays(d), null); assertInForce({ definition: d }); });
  assert.throws(() => on('2026-04-01', () => outOfDays({ validTo: 'soon' })), /"soon" is not a date/); assert.throws(() => on('2026-04-01', () => assertInForce({ definition: { validTo: '2026-01-01' } })), /This rule ended on 2026-01-01/);
});

test('the days of a rule are kept one way; a day that is taken out is kept as none', () => {
  const d: any = calc('fee', '1', { validFrom: '1/4/2026', validTo: '' }); assertDates('FORMULA', d); assert.deepEqual([d.validFrom, d.validTo], ['2026-04-01', null]);
  assert.throws(() => assertDates('FORMULA', { validFrom: 'soon' }), /This rule: "soon" is not a date/); assert.throws(() => assertDates('SCRIPT', { validFrom: '2026-04-01', validTo: '2026-03-31' }, 'Rule "Fees"'), /Rule "Fees": the end date is before the start date/);
});

test('a plan holds the days around the step, so that an engine without dates refuses it', async () => {
  const steps = async (day?: string | null) => (await buildPlan(db('topic').find(t => t.id === id), {}, [{ a: 1 }], undefined, day)).plan.steps; const days = (s: string) => Date.parse(s) / 86_400_000;
  product(OLD, NEW, TOTAL); const s = await steps(); assert.deepEqual(s.map((x: any) => [x.kind, x.valid]), [['dated', [null, days('2026-03-31')]], ['dated', [days('2026-04-01'), null]], ['calc', undefined]]); assert.equal(s[0].step.kind, 'calc');
  // a chosen day needs no second wrapping
  assert.equal((await steps('2026-01-01'))[0].step.kind, 'calc');
  product(calc('other', '1'), OLD); assert.deepEqual((await steps('2026-01-01')).map((x: any) => x.kind), ['dated', 'dated']); assert.deepEqual((await steps()).map((x: any) => x.kind), ['calc', 'dated']);
  product(calc('fee', '1', { validFrom: 'soon' })); assert.deepEqual((await steps()).map((x: any) => x.kind), ['fails']);
});

test('a product changes or takes out the days of a library rule', () => {
  const lib = calc('fee', '10', { validTo: '2026-03-31' }); const local = (props: any) => { const x: any = { ...lib, ...props }; return x; };
  assert.equal(deriveDiff('FORMULA', lib, lib).props, undefined);
  const out = deriveDiff('FORMULA', lib, local({ validTo: null })); assert.deepEqual(out.props, { validTo: null }); assert.equal(materialize('FORMULA', { definition: lib, version: 1 }, out, 'Loan').definition.validTo, null);
  assert.deepEqual(deriveDiff('FORMULA', lib, local({ validTo: '2026-06-30' })).props, { validTo: '2026-06-30' });
  // blank here and none in the library is no difference
  assert.equal(deriveDiff('FORMULA', calc('fee', '10'), calc('fee', '10', { validFrom: null, validTo: null })).props, undefined);
});
