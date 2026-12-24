// npx tsx --test src/__tests__/dashboard-calls.test.ts
// Live decisions on a dashboard: what the priced outside calls cost and saved, and the outcome and reason of an API answer.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as dashboards from '../platform/dashboards.js';

let asked: string[] = []; let answer: any[] = [];
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async (q: any) => { if (!/FROM executions e/.test(String(q))) return []; asked.push(String(q)); return answer; }, configurable: true });   // no database is reached
beforeEach(() => { reset(); asked = []; answer = []; });
const source = { kind: 'decisions' as const };

test('calls made, avoided, their cost and the money saved can be added up', async () => {
  const boss = person('boss', 'OWNER'); answer = [{ m0: 6, m1: 2, m2: 720, m3: 240 }];
  const measures = [['Made', 'calls_made'], ['Avoided', 'calls_avoided'], ['Cost', 'call_cost'], ['Saved', 'money_saved']].map(([label, field]) => ({ label, agg: 'sum', field }));
  const r = await dashboards.query({ projectId: 'p1', source, widget: { type: 'figures', title: 'Outside calls', measures } }, boss);
  assert.deepEqual(r.rows, [['Made', 6], ['Avoided', 2], ['Cost', 720], ['Saved', 240]]);
  for (const f of ['calls_made', 'calls_avoided', 'call_cost', 'money_saved']) assert.ok(asked[0].includes(`sum(x.${f})`), f);
  for (const [k, as] of [['made', 'calls_made'], ['avoided', 'calls_avoided'], ['cost', 'call_cost'], ['saved', 'money_saved']]) assert.ok(asked[0].includes(`(e.lineage->'calls'->>'${k}')::float8 END AS ${as}`), k);
});

test('the money can be kept apart by currency', async () => {
  const boss = person('boss', 'OWNER'); answer = [{ g: 'THB', m0: 240, __n: 8 }, { g: null, m0: null, __n: 3 }];
  const r = await dashboards.query({ projectId: 'p1', source, widget: { type: 'chart', title: 'Saved', groupBy: 'call_currency', measures: [{ label: 'Saved', agg: 'sum', field: 'money_saved' }] } }, boss);
  assert.deepEqual(r.rows, [['THB', 240], ['—', null]]); assert.match(asked[0], /e\.lineage->'calls'->>'currency' AS call_currency/);
});

test('the new fields are offered', async () => {
  const fields: any[] = (await dashboards.fields('p1', source, person('boss', 'OWNER'))).fields; const of = (v: string) => fields.find(f => f.value === v);
  assert.deepEqual(['calls_made', 'calls_avoided', 'call_cost', 'money_saved', 'call_currency'].map(v => [of(v)?.label, of(v)?.type]), [['Calls made', 'num'], ['Calls avoided', 'num'], ['Call cost', 'num'], ['Money saved', 'num'], ['Call currency', 'text']]);
});

test('outcome and reason come from the answer, then from the body of an API answer', async () => {
  await dashboards.query({ projectId: 'p1', source, widget: { type: 'table', title: '' } }, person('boss', 'OWNER')); const q = asked[0];
  const own = q.indexOf(`e.output->>'outcome'`), body = q.indexOf(`e.output->'body'->>'outcome'`), none = q.indexOf(`THEN 'Error'`); assert.ok(own > 0 && own < body && body < none);
  assert.ok(q.includes(`COALESCE(e.output->>'reason', CASE WHEN jsonb_typeof(e.output->'body'->'reason') = 'string' THEN e.output->'body'->>'reason' END, '(none)') AS reason`));
});
