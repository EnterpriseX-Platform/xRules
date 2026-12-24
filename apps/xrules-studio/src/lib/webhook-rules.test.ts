// npx tsx --test src/lib/webhook-rules.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryWord, hookRuleIds, mayManageHook } from './webhook-rules';

test('a webhook is changed by an administrator, or by who may change all its rules', () => {
  const mine = new Set(['a', 'b']);
  assert.equal(mayManageHook({ ruleIds: ['a', 'b'] }, false, mine), true);
  assert.equal(mayManageHook({ ruleIds: ['a', 'x'] }, false, mine), false);
  assert.equal(mayManageHook({ ruleIds: [] }, false, mine), false); assert.equal(mayManageHook({}, false, mine), false);   // the whole organization
  assert.equal(mayManageHook({ ruleIds: ['x'] }, true, new Set()), true); assert.equal(mayManageHook({}, true, new Set()), true);
});
test('no rule chosen is never sent as all rules', () => {
  assert.deepEqual(hookRuleIds(true, ['a']), []); assert.deepEqual(hookRuleIds(false, ['a']), ['a']); assert.equal(hookRuleIds(false, []), null);
});
test('how a delivery went, in words', () => {
  assert.deepEqual(['SENT', 'WAITING', 'FAILED'].map(status => deliveryWord({ status }).word), ['Received', 'Will be tried again', 'Not received']);
});
