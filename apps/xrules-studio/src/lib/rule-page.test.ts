// npx tsx --test src/lib/rule-page.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareWith, ruleHref, ruleState, ruleView } from './rule-page';

test('every address a rule ever had still opens its content', () => {
  assert.deepEqual(ruleView(''), { tab: 'definition', details: null }); assert.deepEqual(ruleView('definition'), { tab: 'definition', details: null });
  for (const s of ['test', 'tests', 'simulate']) assert.equal(ruleView(s).tab, 'test');
  assert.equal(ruleView('versions').tab, 'versions');
  for (const s of ['schemas', 'api', 'settings'] as const) assert.deepEqual(ruleView(s), { tab: 'definition', details: s });
  assert.deepEqual(ruleView('tests', 'api'), { tab: 'test', details: 'api' }); assert.equal(ruleView('', '1').details, 'about'); assert.equal(ruleView('nonsense').tab, 'definition');
});
test('changing tab keeps the open case and drops what belongs to the other tab', () => {
  const now = new URLSearchParams('case=c1&line=4&from=1&to=2&details=api');
  assert.equal(ruleHref('/p/x/rules/r', 'test', now), '/p/x/rules/r/tests?case=c1');
  assert.equal(ruleHref('/p/x/rules/r', 'versions', now), '/p/x/rules/r/versions?case=c1&from=1&to=2');
  assert.equal(ruleHref('/p/x/rules/r', 'definition', now, { case: null, line: 7 }), '/p/x/rules/r?line=7');
  assert.equal(ruleHref('/p/x/rules/r', 'definition', null), '/p/x/rules/r');
});
test('one state, what stops the rule first', () => {
  assert.equal(ruleState({ status: 'draft', reviewState: 'PENDING', locked: true, type: 'DECISION_TABLE' }).words, 'Waiting for approval');
  assert.equal(ruleState({ status: 'draft', reviewState: 'PENDING', type: 'SCORECARD' }).words, 'Waiting for validation');
  assert.equal(ruleState({ status: 'draft', reviewState: 'PENDING', type: 'SCORECARD' }, true).words, 'Waiting for approval');
  assert.deepEqual(ruleState({ status: 'PUBLISHED', reviewState: 'APPROVED' }), { tone: 'pass', words: '', live: true });
  assert.deepEqual(ruleState({ status: 'draft', reviewState: 'APPROVED' }), { tone: 'draft', words: '', live: true });   // edited after its approval
  assert.equal(ruleState({ status: 'draft', reviewState: 'REJECTED' }).words, 'Sent back'); assert.equal(ruleState({ status: 'draft' }).tone, 'draft'); assert.equal(ruleState({ status: 'archived', locked: true }).words, 'Archived');
});
test('a draft is compared with live, a version with the last different one before it', () => {
  const vs = [{ version: 1, status: 'published', definition: { a: 1 } }, { version: 2, status: 'published', definition: { a: 2 } }, { version: 3, status: 'draft', definition: { a: 2 } }];
  assert.equal(compareWith(4, vs, 4), 2); assert.equal(compareWith(3, vs), 1); assert.equal(compareWith(2, vs), 1); assert.equal(compareWith(1, vs), null); assert.equal(compareWith(1, [], 1), null);
});
