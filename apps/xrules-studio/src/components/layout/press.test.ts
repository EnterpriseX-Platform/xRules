// npx tsx --test src/components/layout/press.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { approveLabel } from '../../lib/approvals';
import { APPROVE, RUN, SUBMIT } from './press';

test('the approve command finds the button of every kind of request', () => {
  const kinds = [['rule'], ['param_change'], ['unit_activate', { envName: 'PROD' }], ['unit_rollback', { envName: 'PROD' }], ['split_change'], ['experiment', { action: 'promote' }]] as [string, any?][];
  for (const [targetType, snapshot] of kinds) { const l = approveLabel({ targetType, snapshot }, x => x); assert.ok(APPROVE.test(l), l); assert.ok(!SUBMIT.test(l), l); }
  assert.ok(APPROVE.test('Sign off')); assert.ok(!APPROVE.test('Approved'));
});
test('sending never approves', () => {
  for (const l of ['Send for approval', 'Send for validation', 'Send version 3 for approval', 'Review and send', 'Ask to change']) { assert.ok(SUBMIT.test(l), l); assert.ok(!APPROVE.test(l), l); }
});
test('the run command finds the button of the test tab and of the release checks', () => {
  for (const l of ['Run all cases', 'Run all checks', 'Run again']) assert.ok(RUN.test(l), l);
});
