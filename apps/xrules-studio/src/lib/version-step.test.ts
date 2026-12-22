// npx tsx --test src/lib/version-step.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { versionStep } from './version-step';

const review = (more: any = {}) => ({ id: 'r1', signedOffBy: null, signedOffAt: null, ...more });
const first = { status: 'Waiting for Model Validation', review: review() };
const second = { status: 'Waiting for approval', review: review({ signedOffBy: 'val', signedOffAt: '2026-01-01' }) };
test('a version that waits for the sign-off is signed off by Validation, not approved', () => {
  assert.equal(versionStep(first, { mayValidate: true, gate: { canApprove: false, blocks: ['you are not an approver here', 'Validation has not signed off'] } }).act, 'signoff');
  const approver = versionStep(first, { mayValidate: false, gate: { canApprove: false, blocks: ['Validation has not signed off'] } });
  assert.equal(approver.act, null); assert.equal(approver.why, '');
});
test('nobody signs off or approves their own version', () => {
  assert.equal(versionStep(first, { mayValidate: true, gate: { canApprove: false, blocks: ['you requested this change (self-approval is off)', 'Validation has not signed off'] } }).act, null);
  const s = versionStep(second, { mayValidate: true, gate: { canApprove: false, blocks: ['you signed it off, so someone else approves it'] } });
  assert.equal(s.act, null); assert.equal(s.why, 'You signed it off, so someone else approves it');
});
test('after the sign-off only the person the server lets sees Approve', () => {
  assert.equal(versionStep(second, { mayValidate: false, gate: { canApprove: true, blocks: [] } }).act, 'approve');
  assert.equal(versionStep(second, { mayValidate: true, gate: { canApprove: false, blocks: ['you are not an approver here'] } }).act, null);
  assert.equal(versionStep(second, { mayValidate: true }).act, null, 'not before the server has answered');
});
test('without a request Model Validation approves, never who made it', () => {
  const v = { status: 'Waiting for Model Validation', review: null, by: 'u1' };
  assert.equal(versionStep(v, { mayValidate: true, me: 'u2' }).act, 'approve');
  assert.equal(versionStep(v, { mayValidate: true, me: 'u1' }).act, null);
  assert.equal(versionStep(v, { mayValidate: true, me: 'u1', everything: true }).act, 'approve');
  assert.equal(versionStep(v, { mayValidate: false, me: 'u2' }).act, null);
});
test('a decided version has nothing left to do', () => assert.deepEqual(versionStep({ status: 'Approved' }, { mayValidate: true, me: 'u2' }), { act: null, why: '' }));
