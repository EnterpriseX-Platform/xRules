// npx tsx --test src/lib/rule-status.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { casesByRule, failingNowhere, fails, listState, stepOver, headState, versionState } from './rule-status';

const ran = (lastStatus: string, ...t: any[]) => ({ lastStatus, lastResult: { output: { _trace: t } } });
test('a rule counts the cases it had a part in, and its own', () => {
  const cs = [ran('FAIL', { id: 'a', lines: [1] }, { id: 'b', lines: [] }), ran('PASS', { id: 'a', lines: [2] }), ran('PASS', { id: 'b', lines: [1] }), { lastStatus: 'PENDING' }, { ...ran('FAIL', { id: 'b', lines: [1] }), _removed: true }];
  const m = casesByRule([{ id: 'a' }, { id: 'b', tests: { total: 3, fail: 1 } }, { id: 'c' }], cs);
  assert.deepEqual(m.get('a'), { fail: 1, total: 2 }); assert.deepEqual(m.get('b'), { fail: 1, total: 4 }); assert.deepEqual(m.get('c'), { fail: 0, total: 0 });
  assert.equal(fails(m.get('a')), true); assert.equal(fails(m.get('c')), false); assert.equal(fails(undefined), false);
});
test('a line that stops the run marks its rule, though the rule did nothing', () => {
  const m = casesByRule([{ id: 'a' }], [ran('ERROR', { id: 'a', name: 'A', lineErrors: { x: { line: 4, error: 'no value' } } })]);
  assert.equal(m.get('a')?.broken, 4); assert.equal(fails(m.get('a')), true);
});
test('a failing case no rule had a part in is counted apart', () => {
  assert.equal(failingNowhere([{ id: 'a' }], [ran('FAIL', { id: 'a', lines: [] }), ran('FAIL', { id: 'a', lines: [1] }), ran('PASS', { id: 'a', lines: [] })]), 1);
});
test('one state per rule, with the version callers get when it is another one', () => {
  const st = (d: any, now?: any) => listState({ version: 2, ...d }, now).words;
  assert.deepEqual(listState({ status: 'published', version: 3 }, { approved: 3, live: 3 }), { tone: 'pass', words: 'Live v3' });
  assert.deepEqual(listState({ status: 'published', version: 2 }, { approved: 2, live: 1 }), { tone: 'attn', words: 'Approved v2, live v1' });
  assert.equal(st({ status: 'published' }, { approved: 2, live: null }), 'Approved v2, not live'); assert.equal(st({ status: 'published' }, { approved: 2, live: 0 }), 'Approved v2, older one live');
  assert.equal(st({ status: 'published' }), 'Approved v2');                      // what callers get is not known yet
  assert.equal(st({ status: 'draft', reviewState: 'PENDING' }), 'In approval'); assert.equal(st({ status: 'draft', reviewState: 'PENDING' }, { approved: 1, live: 1 }), 'In approval, live v1');
  assert.equal(st({ status: 'DRAFT' }), 'Draft'); assert.equal(st({ status: 'DRAFT' }, { approved: 1, live: 1 }), 'Draft, live v1'); assert.equal(st({ status: 'archived' }, { approved: 1, live: 1 }), 'Archived');
});
test('moving passes the next rule the list shows', () => {
  const on = (id: string) => id !== 'x'; const xs = ['a', 'x', 'b', 'c'];
  assert.equal(stepOver(xs, on, 'b', -1), -2); assert.equal(stepOver(xs, on, 'a', 1), 2); assert.equal(stepOver(xs, on, 'b', 1), 1); assert.equal(stepOver(xs, on, 'a', -1), 0); assert.equal(stepOver(xs, on, 'c', 1), 0); assert.equal(stepOver(xs, on, 'q', 1), 0);
});

test('the head of a rule says Live only for the version callers get', () => {
  const vs = [{ version: 1, status: 'PUBLISHED' }, { version: 2, status: 'PUBLISHED' }]; const pub = { status: 'PUBLISHED', version: 2 };
  assert.deepEqual(headState(pub, vs, { approved: 2, live: 1 }), { tone: 'attn', words: 'Approved v2, live v1' });
  assert.deepEqual(headState(pub, vs, { approved: 2, live: 2 }), { tone: 'pass', words: 'Live v2' });
  // a shared rule, or a product whose way is not known: only what is approved is said
  assert.deepEqual(headState(pub, vs), { tone: 'draft', words: 'Approved v2' });
  const draft = { status: 'draft', version: 3 };
  assert.equal(headState(draft, vs, { approved: 2, live: 1 }).words, 'Draft, live v1'); assert.equal(headState(draft, vs, { approved: 2, live: null }).words, 'Draft, v2 approved, not live');
  assert.equal(headState(draft, vs).words, 'Draft, v2 approved'); assert.equal(headState(draft, []).words, 'Draft, not approved yet');
  assert.equal(headState(pub, vs, { approved: 2, live: 1 }, true).words, 'Read-only in production, live v1'); assert.equal(headState(pub, vs, undefined, true).words, 'Read-only in production, v2 approved'); assert.equal(headState(pub, vs, { approved: 2, live: null }, true).words, 'Read-only in production, not live');
});
test('in the list of versions one is Live only when callers get it; an approved one may never have been', () => {
  assert.deepEqual([1, 2].map(version => versionState({ version, status: 'PUBLISHED' }, 1)), [{ tone: 'pass', words: 'Live' }, { tone: 'draft', words: 'Approved' }]);
  assert.equal(versionState({ version: 2, status: 'published' }, undefined).words, 'Approved'); assert.equal(versionState({ version: 2, status: 'ARCHIVED' }, 1).words, 'Archived');
});
