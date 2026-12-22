// npx tsx --test src/lib/gate-view.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changedLimits, limitText, oneItem, teamsIn, toFix, verdictOf, wrongIn, type GateCheck, type GateLimit } from './gate-view';

const c = (key: string, team: string, ok: boolean, blocking = true): GateCheck => ({ key, team, ok, blocking, artifact: 'a', artifactType: 'topic', suite: key, lines: [{ ok, name: `${key} line` }] });
const order = ['Risk', 'Validation', 'Ops'];

test('failing checks by team: mine first, blocking first, passed ones left out', () => {
  const g = toFix([c('note', 'Ops', false, false), c('load', 'Ops', false), c('fit', 'Risk', false), c('fine', 'Risk', true), c('old', 'Gone team', false)], ['Ops'], order);
  assert.deepEqual(g.map(x => [x.team, x.mine, x.checks.map(y => y.key)]), [['Ops', true, ['load', 'note']], ['Risk', false, ['fit']], ['Gone team', false, ['old']]]);
});
test('one line says what is wrong', () => {
  assert.equal(wrongIn({ ...c('x', 'Ops', false), lines: [{ ok: true, name: 'A' }, { ok: false, name: 'B' }, { ok: false, name: 'C' }] }), 'B, and 1 more'); assert.equal(wrongIn(c('y', 'Ops', true)), '');
});
test('a team the organization no longer lists can still be chosen', () => assert.deepEqual(teamsIn([c('a', 'Gone team', true), c('b', 'Ops', true), c('d', 'Risk', false)], order), ['Risk', 'Ops', 'Gone team']));
test('checks of one item need no column that names it on every row', () => {
  assert.equal(oneItem([c('a', 'Ops', true), c('b', 'Risk', false)]), true); assert.equal(oneItem([c('a', 'Ops', true), { ...c('b', 'Risk', false), artifact: 'z' }]), false); assert.equal(oneItem([]), true);
});
test('the verdict', () => {
  assert.equal(verdictOf(undefined), null); assert.equal(verdictOf({ running: true, ready: true })!.text, 'Checking'); assert.equal(verdictOf({})!.text, 'Not checked yet');
  assert.equal(verdictOf({ lastRun: {}, ready: false, blockingFailed: 2 })!.text, '2 to fix'); assert.equal(verdictOf({ lastRun: {}, ready: true, stale: true })!.tone, 'attn'); assert.equal(verdictOf({ lastRun: {}, ready: true, stale: false })!.text, 'Ready');
});
test('thresholds: shares in percent, only what changed is sent, an emptied box is the standard again', () => {
  const l = (o: Partial<GateLimit>): GateLimit => ({ key: 'k', suite: 'S', name: 'N', kind: 'number', unit: 'ms', standard: 500, max: null, value: null, team: 'Ops', mine: true, ...o });
  const all = [l({ key: 'ms' }), l({ key: 'share', unit: '%', standard: 0.8, max: 1, value: 0.07 }), l({ key: 'words', kind: 'list', unit: 'fields', standard: null }), l({ key: 'field', kind: 'text', unit: 'field', standard: 'A' })];
  assert.equal(limitText(all[1], 0.07), '7'); assert.equal(limitText(all[2], ['a', 'b']), 'a, b'); assert.equal(limitText(all[2], null), '');
  assert.deepEqual(changedLimits(all, { ms: '500', share: '7', words: '', field: 'A' }), { values: {}, wrong: [] });
  assert.deepEqual(changedLimits(all, { ms: '900', share: '55', words: 'income, , age', field: 'B' }), { values: { ms: 900, share: 0.55, words: ['income', 'age'], field: 'B' }, wrong: [] });
  assert.deepEqual(changedLimits(all, { ms: '', share: ' ' }), { values: { share: null }, wrong: [] }); assert.deepEqual(changedLimits(all, { ms: 'fast', share: '101' }), { values: {}, wrong: ['ms', 'share'] });
});
