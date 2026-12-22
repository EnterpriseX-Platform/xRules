// npx tsx --test src/__tests__/flow-fan.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runFlow } from '../services/flow-runtime.service.js';

const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
// three "products": each rule answers after its own delay
const answers: Record<string, any> = { a: { outcome: 'Approve', line: 30000 }, b: { outcome: 'Reject', line: 0 }, c: { outcome: 'Approve', line: 50000 } };
const solve = async (slug: string) => { await delay(slug === 'a' ? 30 : slug === 'b' ? 5 : 15); if (slug === 'x') throw new Error('boom'); return answers[slug]; };
const n = (id: string, type: string, data: any = {}) => ({ id, type, data: { label: id, ...data } });
const e = (s: string, t: string, h?: string) => ({ id: `${s}-${t}-${h || ''}`, source: s, target: t, ...(h ? { sourceHandle: h } : {}) });

const fan = (join: any, slugs = ['a', 'b', 'c'], extra: any[] = [], extraEdges: any[] = []) => ({
  nodes: [n('in', 'input'), n('par', 'parallel'), ...slugs.map(s => n(s, 'ruleCall', { ruleSlug: s, outputAs: 'offer' })), n('join', 'join', join),
    n('agg', 'aggregate', { measures: [{ name: 'approved', op: 'count', where: "outcome === 'Approve'" }, { name: 'best', op: 'best', field: 'line' }] }), n('out', 'output'), ...extra],
  edges: [e('in', 'par'), ...slugs.map(s => e('par', s)), ...slugs.map(s => e(s, 'join')), e('join', 'agg'), e('agg', 'out'), ...extraEdges],
});

test('parallel runs the lines at the same time and the join keeps them in line order', async () => {
  await runFlow(fan({}), {}, solve);   // warm up (first run loads modules)
  let now = 0, most = 0; const trace: any[] = [];   // counted, not timed: a busy machine is slow but still runs them together
  const counted = async (slug: string) => { most = Math.max(most, ++now); try { return await solve(slug); } finally { now--; } };
  const out = await runFlow(fan({ strategy: 'priority' }), {}, counted, { trace });
  assert.equal(most, 3, 'ran together, not one after another');
  assert.deepEqual(out.parallel.list.map((x: any) => x.branch), ['a', 'b', 'c']);
  assert.equal(out.summary.approved, 2);
  assert.equal(out.summary.best.branch, 'c');
  assert.ok(trace.some(t => t.kind === 'join'));
});

test('join waits for the first answer only', async () => {
  const out = await runFlow(fan({ wait: 'any', strategy: 'first' }), {}, solve);
  assert.equal(out.parallel.list.length, 1);
  assert.equal(out.parallel.picked.branch, 'b');
});

test('a failing line is reported and the others go on', async () => {
  const out = await runFlow(fan({}, ['a', 'x']), {}, solve);
  assert.equal(out.parallel.list.length, 1);
  assert.match(out.parallel.errors[0].message, /boom/);
});

test('a failing line goes to the error handler when the parallel has an If it fails line', async () => {
  const g = fan({}, ['a', 'x'], [n('eh', 'errorHandler', { fields: [{ name: 'outcome', value: 'Refer' }] }), n('out2', 'output')], [e('par', 'eh', 'error'), e('eh', 'out2')]);
  const out = await runFlow(g, {}, solve);
  assert.equal(out.fallback.outcome, 'Refer');
  assert.match(out.fallback.error.message, /boom/);
});

test('for each keeps the list order with several at once', async () => {
  const g = { nodes: [n('in', 'input'), n('fe', 'foreach', { list: 'input.body.items', rule: 'echo', limit: 3 }), n('out', 'output')], edges: [e('in', 'fe'), e('fe', 'out')] };
  const echo = async (_s: string, p: any) => { await delay(20 - p.index * 5); return { v: p.item * 2 }; };
  const out = await runFlow(g, { body: { items: [1, 2, 3, 4] } }, echo);
  assert.deepEqual(out.results.map((r: any) => r.v), [2, 4, 6, 8]);
});

test('aggregate groups by a field', async () => {
  const g = { nodes: [n('in', 'input'), n('agg', 'aggregate', { from: 'input.body.rows', groupBy: 'p', measures: [{ name: 'total', op: 'sum', field: 'v' }] }), n('out', 'output')], edges: [e('in', 'agg'), e('agg', 'out')] };
  const out = await runFlow(g, { body: { rows: [{ p: 'x', v: 1 }, { p: 'y', v: 2 }, { p: 'x', v: 3 }] } }, solve);
  assert.deepEqual(out.summary, { x: { total: 4 }, y: { total: 2 } });
});
