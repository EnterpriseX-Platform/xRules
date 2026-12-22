// npx tsx --test src/lib/gate-view.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oneItem, teamsIn, toFix, verdictOf, wrongIn, type GateCheck } from './gate-view';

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
