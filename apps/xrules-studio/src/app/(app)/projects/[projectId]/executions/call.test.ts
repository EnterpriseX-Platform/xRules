// npx tsx --test "src/app/(app)/projects/[projectId]/executions/call.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callName, callOutcome } from './call';

test('a call of one operation for many products is named by its product', () => {
  assert.deepEqual(callName({ ruleName: 'POST /{product}', output: { body: { product: 'gold-card' } } }), { name: 'gold-card', via: 'POST /{product}' });
  assert.deepEqual(callName({ ruleName: 'POST /{product}', input: { params: { product: 'gold-card' } }, output: null }), { name: 'gold-card', via: 'POST /{product}' });
  assert.deepEqual(callName({ ruleName: 'Fee table', input: null, output: { fee: 3 } }), { name: 'Fee table', via: '' });
  assert.deepEqual(callName({ ruleName: null }), { name: 'Unnamed', via: '' });
  assert.deepEqual(callName({ ruleName: 'POST /{product}', product: 'Gold card', output: { body: { product: 'gold-card' } } }), { name: 'Gold card', via: 'POST /{product}' });
});
test('the outcome says the findings with it', () => {
  assert.equal(callOutcome({ status: 'success', output: { outcome: 'refer' } }), 'Refer');
  assert.equal(callOutcome({ status: 'success', output: { passed: false, summary: { error: 1, warning: 2, skipped: 3 } } }), 'Fail · 1 error · 2 warnings · 3 skipped');
  assert.equal(callOutcome({ status: 'failed', output: null }), 'No decision');
  assert.equal(callOutcome({ status: 'success', output: { fee: 3 } }), '');
});
