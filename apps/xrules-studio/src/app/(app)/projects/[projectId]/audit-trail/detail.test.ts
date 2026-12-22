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
