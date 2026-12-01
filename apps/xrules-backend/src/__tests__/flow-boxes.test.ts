// npx tsx --test src/__tests__/flow-boxes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runFlow } from '../services/flow-runtime.service.js';

const n = (id: string, type: string, data: any = {}) => ({ id, type, data: { label: id, ...data } });
const e = (s: string, t: string, h?: string) => ({ id: `${s}-${t}-${h || ''}`, source: s, target: t, ...(h ? { sourceHandle: h } : {}) });
const none = async () => ({});

test('switch picks the line for the value, otherwise the else line', async () => {
  const g = { nodes: [n('in', 'input'), n('sw', 'switch', { value: 'input.body.channel', cases: [{ id: 'c1', equals: 'Tablet, Kiosk' }, { id: 'c2', equals: 'Web' }] }),
    n('a', 'stop', { body: { went: 'tablet' } }), n('b', 'stop', { body: { went: 'web' } }), n('c', 'stop', { body: { went: 'other' } })],
    edges: [e('in', 'sw'), e('sw', 'a', 'c1'), e('sw', 'b', 'c2'), e('sw', 'c', 'else')] };
  assert.equal((await runFlow(g, { body: { channel: 'kiosk' } }, none)).went, 'tablet');
  assert.equal((await runFlow(g, { body: { channel: 'Web' } }, none)).went, 'web');
  assert.equal((await runFlow(g, { body: { channel: 'Branch' } }, none)).went, 'other');
});

test('a failing step tries again before giving up', async () => {
  let calls = 0;
  const solve = async () => { calls++; if (calls < 3) throw new Error('busy'); return { ok: 1 }; };
  const g = { nodes: [n('in', 'input'), n('r', 'ruleCall', { ruleSlug: 'x', outputAs: 'x', retries: 2, retryWaitMs: 1 }), n('out', 'output')], edges: [e('in', 'r'), e('r', 'out')] };
  const out = await runFlow(g, {}, solve);
  assert.equal(calls, 3); assert.deepEqual(out.x, { ok: 1 });
});

test('stop answers an API with a status', async () => {
  const g = { nodes: [n('in', 'input'), n('s', 'stop', { status: 422, body: { error: 'no' } })], edges: [e('in', 's')] };
  const out: any = await runFlow(g, {}, none);
  assert.equal(out.status, 422); assert.equal(out.__apiResponse, true);
});

test('decision table: first matching row sets values', async () => {
  const g = { nodes: [n('in', 'input'), n('t', 'decisiontable', { rows: [
    { when: 'input.body.score >= 700', set: [{ name: 'band', value: 'A' }] },
    { when: 'input.body.score >= 600', set: [{ name: 'band', value: 'B' }] },
    { when: '', set: [{ name: 'band', value: 'C' }] }] }), n('out', 'output')], edges: [e('in', 't'), e('t', 'out')] };
  assert.equal((await runFlow(g, { body: { score: 650 } }, none)).table.band, 'B');
  assert.equal((await runFlow(g, { body: { score: 100 } }, none)).table.band, 'C');
});

test('filter then sort a list, top 2', async () => {
  const g = { nodes: [n('in', 'input'), n('f', 'filterlist', { from: 'input.body.offers', where: 'approved' }), n('s', 'sortlist', { from: 'kept', by: 'line', order: 'desc', top: 2 }), n('out', 'output')],
    edges: [e('in', 'f'), e('f', 's'), e('s', 'out')] };
  const out = await runFlow(g, { body: { offers: [{ p: 'a', approved: true, line: 10 }, { p: 'b', approved: false, line: 99 }, { p: 'c', approved: true, line: 30 }, { p: 'd', approved: true, line: 20 }] } }, none);
  assert.deepEqual(out.sorted.map((x: any) => x.p), ['c', 'd']);
});

test('cache: set then get within the time', async () => {
  const set = { nodes: [n('in', 'input'), n('c', 'cache', { mode: 'set', key: 'k-{{input.body.id}}', from: 'input.body.v' }), n('out', 'output')], edges: [e('in', 'c'), e('c', 'out')] };
  const get = { nodes: [n('in', 'input'), n('c', 'cache', { mode: 'get', key: 'k-{{input.body.id}}' }), n('hit', 'stop', { from: 'cached' }), n('miss', 'stop', { body: 'miss' })], edges: [e('in', 'c'), e('c', 'hit', 'hit'), e('c', 'miss', 'miss')] };
  await runFlow(set, { body: { id: 7, v: 42 } }, none);
  assert.equal(await runFlow(get, { body: { id: 7 } }, none), 42);
  assert.equal(await runFlow(get, { body: { id: 8 } }, none), 'miss');
});

test('enrich and write back that are not set up are skipped', async () => {
  const trace: any[] = [];
  const g = { nodes: [n('in', 'input'), n('l', 'dblookup', { optional: true }), n('w', 'dbwrite', { optional: true }), n('out', 'output')], edges: [e('in', 'l'), e('l', 'w'), e('w', 'out')] };
  await runFlow(g, {}, none, { trace });
  assert.deepEqual(trace.filter(t => t.kind !== 'input' && t.kind !== 'output').map(t => t.status), ['skipped', 'skipped']);
});
