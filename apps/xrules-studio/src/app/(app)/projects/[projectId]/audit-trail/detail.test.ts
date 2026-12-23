// npx tsx "src/app/(app)/projects/[projectId]/audit-trail/detail.test.ts"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detail } from './detail';

test('a safety switch says what it went from and to, an item says its name', () => {
  assert.equal(detail({ action: 'tenant.safety.requireApproval', details: { setting: 'requireApproval', before: true, after: false } }), 'on to off');
  assert.equal(detail({ action: 'product.approve', details: { name: 'Personal loan' } }), 'Personal loan');
  assert.equal(detail({ action: 'rule.update', details: { version: 3 } }), 'version 3'); assert.equal(detail({ action: 'gate.run' }), '');
  assert.equal(detail({ action: 'gate.drill', details: { product: 'Gold Card' } }), 'Gold Card'); assert.equal(detail({ action: 'project.member.update', details: { name: 'ann@x', from: 'VIEWER', to: 'EDITOR' } }), 'ann@x · viewer to editor');
});
test('removed decisions are counted: old ones, by hand, and with a rule that was deleted', () => {
  assert.equal(detail({ action: 'tenant.decisions_keep', details: { before: null, after: 90 } }), 'keep all to 90 days');
  assert.equal(detail({ action: 'decisions.cleaned', details: { removed: 12500, before: '2026-11-20T00:00:00.000Z', automatic: true } }), '12,500 decision records · from before 2026-11-20 · automatic');
  assert.equal(detail({ action: 'decisions.cleaned', details: { removed: 3, before: '2026-11-20T00:00:00.000Z', automatic: true, heldBy: [{ id: 'b1' }] } }), '3 decision records · from before 2026-11-20 · automatic · some kept for a simulation');
  assert.equal(detail({ action: 'decisions.delete', details: { removed: 1, ids: ['a'] } }), '1 decision record');
  assert.equal(detail({ action: 'rule.delete', details: { name: 'Age', decisionsRemoved: 40 } }), 'Age · 40 decision records deleted with it'); assert.equal(detail({ action: 'flow.delete', details: { name: 'Main', decisionsRemoved: 0 } }), 'Main');
});
