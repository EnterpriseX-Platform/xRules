// npx tsx --test src/__tests__/sim-plan-tables.test.ts
// A simulation in the engine works a plain table out as the API does (src/sim/table.rs, `strict`), not with the DMN executor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { buildPlan, recordedPlan } from '../platform/sim-plan.js';

const rules = [{ id: 'r1', name: 'Band', type: 'DECISION_TABLE', projectId: 'p', status: 'DRAFT', inputSchema: { properties: { score: { type: 'number' } } },
  definition: { outputs: [{ name: 'band' }], rules: [{ inputs: ['BTW 20 AND 30'], outputs: ['High'] }, { inputs: ['= 5'], outputs: ['region'] }, { inputs: ['else'], outputs: [''] }] } }];
const stub = (model: string, method: string, value: any) => Object.defineProperty((prisma as any)[model], method, { value: async () => value, configurable: true });

test('a plain table travels with its columns, its hit policy and the refusals of the API', async () => {
  for (const m of ['flow', 'reasonCode', 'valueSet', 'productSetting', 'decisionLimit']) if ((prisma as any)[m]) stub(m, 'findMany', []);
  stub('rule', 'findMany', rules); stub('vocabularyTerm', 'findMany', [{ term: 'High', path: 'risk.high', type: 'text' }]);
  const { plan, why } = await buildPlan({ id: 't', projectId: 'p', stages: [], settings: {} }, {}, [{ score: 25, region: 'North' }]);
  assert.equal(why, undefined);
  const [s] = plan.steps;
  assert.equal(s.kind, 'table');
  assert.deepEqual({ strict: s.def.strict, hitPolicy: s.def.hitPolicy, columns: s.def.inputs.map((c: any) => c.name) }, { strict: true, hitPolicy: 'FIRST', columns: ['score'] });
  // a result naming a word of the row is that word; the project's word names are not read, as in the API
  assert.deepEqual(s.results, { region: { code: '__get("region")', namesWord: false } });
});

test('the limits are the last step, of a kind of its own, for a version and for the answers live traffic got', async () => {
  for (const m of ['flow', 'reasonCode', 'valueSet', 'productSetting', 'decisionLimit']) if ((prisma as any)[m]) stub(m, 'findMany', []);
  stub('rule', 'findMany', rules); stub('vocabularyTerm', 'findMany', []); const t = { id: 't', projectId: 'p', stages: [], settings: {} };
  const reads = { words: ['score', 'band'], types: { score: 'number' }, blanks: [] }; const limit: any = { id: 'a', name: 'Low score', when: 'score < 10 and band == "High"', effect: 'record', reason: null, startsAt: null, owner: 'u', reads };
  const { plan } = await buildPlan(t, {}, [{ score: 25, 'score < 10': false }], undefined, '2026-01-31', [limit]); assert.deepEqual(plan.steps.map((s: any) => s.kind), ['dated', 'limits']);
  assert.deepEqual(plan.steps[1].limits.map((l: any) => [l.id, l.enforce, l.needs, l.types]), [['a', false, ['band'], { score: 'number' }]]);
  assert.equal(plan.steps[1].limits[0].code, '__get("score") < 10 && __get("band") == "High"');   // a column named like the condition stands for nothing
  const then = await recordedPlan(t, [limit]); assert.equal(then.plan.recorded, true); assert.deepEqual(then.plan.steps, [plan.steps[1]]); assert.ok(then.plan.today > 0);
  // without limits the plan is the one an older engine takes too
  assert.deepEqual(await recordedPlan(t, []), { plan: { recorded: true, steps: [] } }); assert.deepEqual((await buildPlan(t, {}, [], undefined, null, [])).plan.steps.map((s: any) => s.kind), ['table']);
  const total = { ...limit, name: 'Debt', reads: { ...reads, totals: { '@debt': {} } } }; for (const r of [await buildPlan(t, {}, [], undefined, null, [total]), await recordedPlan(t, [total])]) assert.match(r.why!, /the limit "Debt" uses a total over a list/);
});
