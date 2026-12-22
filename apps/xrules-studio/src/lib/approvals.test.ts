// npx tsx --test src/lib/approvals.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageOf, approvedWords, approveLabel, nextAfter, notYet, rowsOf, sidesOf, tabAddress, tabOf, waitsFor, whenWords } from './approvals';
import { mayDo, type Act, type Area, type Perms, type Where } from './perms';

const can = (rights: Record<string, string[]>) => { const p: Perms = { admin: false, integrate: false, write: true, approve: false, tune: false, teams: [{ id: 't', name: 'T', products: [], projects: [], rights }] }; return (a: Area, x: Act = 'edit', at: Where = {}) => mayDo(p, a, x, at); };
const req = (id: string, o: any = {}) => ({ id, status: 'PENDING', targetType: 'rule', targetId: id, createdAt: '2026-01-02T00:00:00Z', submittedBy: 'writer@x', snapshot: { type: 'FORMULA' }, ...o });
const T0 = Date.parse('2026-01-10T00:00:00Z'); const time = (iso: string) => iso.slice(0, 10);

test('old addresses open the tab they meant', () => {
  assert.equal(tabOf(null), 'me'); assert.equal(tabOf('History'), 'decided'); assert.equal(tabOf('history'), 'decided'); assert.equal(tabOf('In review'), 'waiting'); assert.equal(tabOf('waiting'), 'waiting'); assert.equal(tabOf('nonsense'), 'me');
  for (const t of ['me', 'waiting', 'decided'] as const) assert.equal(tabOf(new URLSearchParams(tabAddress('', t)).get('tab')), t);
});
test('another tab keeps the search and drops what names its columns', () => {
  assert.equal(tabAddress('approvals.q=limit&approvals.sort=Age&approvals.dir=desc&review=r1&scope=x', 'decided'), 'approvals.q=limit&scope=x&tab=History');
});
test('for me: what the server says I may approve, and what my team signs off; never my own', () => {
  const none = can({ products: ['edit', 'submit'] }); const validator = can({ models: ['validate'] });
  assert.equal(waitsFor(req('a'), 'me@x', new Set(['a']), none), true); assert.equal(waitsFor(req('b'), 'me@x', new Set(['a']), none), false);
  assert.equal(waitsFor(req('c', { snapshot: { type: 'SCORECARD' } }), 'me@x', new Set(), validator), true); assert.equal(waitsFor(req('c', { snapshot: { type: 'SCORECARD' }, signedOffAt: 'x' }), 'me@x', new Set(), validator), false);
  assert.equal(waitsFor(req('a', { submittedBy: 'me@x' }), 'me@x', new Set(['a']), none), false); assert.equal(waitsFor(req('a', { status: 'APPROVED' }), 'me@x', new Set(['a']), none), false);
  // the list says it itself once the API sends it
  assert.equal(waitsFor(req('a', { forMe: false }), 'me@x', new Set(['a']), none), false);
  // without the feed, the rights decide, in the area of the product the request came from
  const approver = can({ products: ['approve'] }); assert.equal(waitsFor(req('p', { evidence: { product: { id: 't1' } } }), 'me@x', null, approver), true); assert.equal(waitsFor(req('p'), 'me@x', null, approver), false);
});
test('waiting: one row per item, its newest request, oldest first; decided: newest decision first', () => {
  const rows = [req('n', { targetId: 'x', createdAt: '2026-01-05T00:00:00Z' }), req('o', { targetId: 'x' }), req('m', { createdAt: '2026-01-03T00:00:00Z' }), req('d1', { status: 'APPROVED', decidedAt: '2026-01-04T00:00:00Z' }), req('d2', { status: 'REJECTED', decidedAt: '2026-01-06T00:00:00Z' }), req('d3', { status: 'WITHDRAWN', decidedAt: null, createdAt: '2025-01-01T00:00:00Z' })];
  assert.deepEqual(rowsOf(rows, 'waiting', () => false).map(r => r.id), ['m', 'n']); assert.deepEqual(rowsOf(rows, 'me', r => r.id === 'n').map(r => r.id), ['n']); assert.deepEqual(rowsOf(rows, 'decided', () => true).map(r => r.id), ['d2', 'd1', 'd3']);
});
test('after a decision the next one opens, then the first left, then none', () => {
  const l = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]; assert.equal(nextAfter(l, 'a')!.id, 'b'); assert.equal(nextAfter(l, 'c')!.id, 'a'); assert.equal(nextAfter([{ id: 'a' }], 'a'), null); assert.equal(nextAfter(l, 'gone')!.id, 'a');
});
test('the button says what approving does', () => {
  const b = (targetType: string, snapshot: any = {}) => approveLabel({ targetType, snapshot }, time, T0);
  assert.equal(b('rule'), 'Approve'); assert.equal(b('unit_release'), 'Approve'); assert.equal(b('unit_activate', { envName: 'QA' }), 'Approve and put live in QA'); assert.equal(b('unit_activate', { envName: 'QA', at: '2026-01-12T00:00:00Z' }), 'Approve, live from 2026-01-12');
  assert.equal(b('param_change', { effectiveAt: '2026-01-09T00:00:00Z' }), 'Approve and put live'); assert.equal(b('param_change', { effectiveAt: '2026-01-11T00:00:00Z' }), 'Approve, live from 2026-01-11');
  assert.equal(b('rollback', { environment: 'QA' }), 'Approve and roll back QA'); assert.equal(b('unit_activate', { envName: 'QA', canaryPercent: 10 }), 'Approve for 10% of calls'); assert.equal(b('experiment', { action: 'pause' }), 'Approve and stop the split');
  assert.equal(approvedWords({ targetType: 'topic', title: 'Gold' }, time, T0), approvedWords({ targetType: 'rule', title: 'Gold' }, time, T0));
  assert.doesNotMatch(approvedWords({ targetType: 'unit_release', title: 'R1' }, time, T0), /is live/); assert.match(approvedWords({ targetType: 'param_change', title: 'P', snapshot: { effectiveAt: '2026-01-11T00:00:00Z' } }, time, T0), /live from 2026-01-11/);
  assert.equal(whenWords({ targetType: 'unit_activate', snapshot: { envName: 'QA', at: '2026-01-12T00:00:00Z' } }, time, T0), 'in QA, from 2026-01-12'); assert.equal(whenWords({ targetType: 'rule', snapshot: {} }, time, T0), null);
});
test('a release is compared with the release before it, and the columns say so', () => {
  assert.deepEqual(sidesOf({ targetType: 'rule' }), ['Live now', 'After approval']); assert.deepEqual(sidesOf({ targetType: 'unit_release' }), ['Previous release', 'This release']);
  assert.deepEqual(sidesOf({ targetType: 'unit_activate', evidence: {} }), ['Previous release', 'This release']); assert.deepEqual(sidesOf({ targetType: 'unit_activate', evidence: { base: 'live' } }), ['Live now', 'After approval']);
  assert.deepEqual(sidesOf({ targetType: 'experiment', snapshot: { action: 'split' } }), ['Champion', 'Challenger']);
});
test('age in hours, then days', () => { assert.equal(ageOf('2026-01-09T20:00:00Z', T0), '4 h'); assert.equal(ageOf('2026-01-02T00:00:00Z', T0), '8 d'); });
test('a roll back names both releases over its columns, when the request holds them', () => {
  const r = (from: any, to: any) => ({ targetType: 'unit_rollback', snapshot: { changes: { from, to, rules: {}, flows: {}, settings: {} } } });
  assert.deepEqual(sidesOf(r({ id: 'b', name: 'R2' }, { id: 'a', name: 'R1' })), ['Live now · R2', 'After approval · R1']);
  assert.deepEqual(sidesOf(r({ id: null, name: 'What is approved now' }, { id: 'a', name: 'R1' })), ['Live now', 'After approval · R1']); assert.deepEqual(sidesOf({ targetType: 'rollback', snapshot: {} }), ['Live now', 'After approval']);
});
test('a new release says what callers do not get yet; its rows are never read as sentences', () => {
  assert.deepEqual(notYet({ targetType: 'unit_release', evidence: { diff: [], changes: ['Loan: the reason text of R01 is not approved'] } }), ['Loan: the reason text of R01 is not approved']);
  assert.deepEqual(notYet({ targetType: 'unit_release', snapshot: { changes: ['A'] } }), ['A']); assert.deepEqual(notYet({ targetType: 'unit_release', evidence: { changes: [{ name: 'x' }] } }), []); assert.deepEqual(notYet({ targetType: 'topic', snapshot: { changes: ['A'] } }), []);
});
