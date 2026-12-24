// npx tsx "src/app/(app)/projects/[projectId]/audit-trail/detail.test.ts"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detail, facts, thing } from './detail';

test('a safety switch says what it went from and to, an item says its name', () => {
  assert.equal(detail({ action: 'tenant.safety.requireApproval', details: { setting: 'requireApproval', before: true, after: false } }), 'on to off');
  assert.equal(thing({ action: 'product.approve', details: { name: 'Personal loan' } }), 'Personal loan'); assert.equal(detail({ action: 'product.approve', details: { name: 'Personal loan' } }), '');
  assert.equal(detail({ action: 'rule.update', details: { version: 3 } }), 'version 3'); assert.equal(detail({ action: 'gate.run' }), ''); assert.equal(thing({ action: 'gate.run' }), '');
  assert.equal(thing({ action: 'gate.drill', details: { product: 'Gold Card' } }), 'Gold Card');
  const role = { action: 'project.member.update', details: { name: 'ann@x', from: 'VIEWER', to: 'EDITOR' } }; assert.deepEqual([thing(role), detail(role)], ['ann@x', 'viewer to editor']);
});
test('an entry that keeps only an id says the name that id has now', () => {
  const a = { action: 'review.approved', resourceId: 't1', details: { reviewId: 'r1' } };
  assert.equal(thing(a, id => (id === 't1' ? 'Personal loan' : undefined)), 'Personal loan'); assert.equal(thing(a), '');
  assert.equal(thing({ action: 'unit.activate', details: { unit: 'scorecard:income_check' } }), 'scorecard income check');
});
test('changes are said with what they were and became', () => {
  assert.equal(detail({ action: 'setting.update', details: { name: 'Max income', changes: [{ product: 'Gold', from: 10, to: 20 }, { product: 'Silver', from: null, to: 5 }, { product: 'Blue', from: 1, to: 2 }] } }), 'Gold: 10 to 20, Silver: none to 5 and 1 more');
  assert.equal(detail({ action: 'tenant.time_zone', details: { before: '', after: 'Europe/London' } }), 'none to Europe/London');
  assert.equal(detail({ action: 'product.update', details: { name: 'Gold', changes: [{ field: 'decisionDate', from: null, to: 'today' }, { field: 'outputs', from: [{ a: 1 }], to: [] }] } }), 'decision date: none to today, outputs changed');
  assert.equal(detail({ action: 'connection.update', details: { name: 'Core', changed: ['baseUrl', 'name'] } }), 'base url, name');
  assert.equal(detail({ action: 'environment.pin', details: { environment: 'PROD', release: 'R2', from: 'R1' } }), 'PROD, was R1');
  assert.equal(detail({ action: 'access.update', details: { added: ['Risk'], removed: [], rights: [{ team: 'Cards', area: 'rules', from: [], to: ['view'] }], members: [] } }), 'new team Risk · rights of Cards');
  assert.equal(detail({ action: 'tenant.ai_models.update', details: { changes: [{ connection: 'Main', action: 'edited', fields: ['maxTokens'] }, { use: 'draft_rule', from: null, to: 'Main' }] } }), 'Main edited (max tokens), draft rule: none to Main');
});
test('the opened entry keeps every field, ids last', () => {
  assert.deepEqual(facts({ resourceId: 'x9', details: { projectId: 'p', name: 'Gold', releaseId: 'r1', keptDays: 3, ok: true } }).map(f => [f.label, f.value]), [['Kept days', '3'], ['Ok', 'on'], ['Release id', 'r1'], ['Id', 'x9']]);
});
test('removed decisions are counted: old ones, by hand, and with a rule that was deleted', () => {
  assert.equal(detail({ action: 'tenant.decisions_keep', details: { before: null, after: 90 } }), 'keep all to 90 days');
  assert.equal(detail({ action: 'decisions.cleaned', details: { removed: 12500, before: '2026-11-20T00:00:00.000Z', automatic: true } }), '12,500 decision records · from before 2026-11-20 · automatic');
  assert.equal(detail({ action: 'decisions.cleaned', details: { removed: 3, before: '2026-11-20T00:00:00.000Z', automatic: true, heldBy: [{ id: 'b1' }] } }), '3 decision records · from before 2026-11-20 · automatic · some kept for a simulation');
  assert.equal(detail({ action: 'decisions.delete', details: { removed: 1, ids: ['a'] } }), '1 decision record');
  assert.equal(detail({ action: 'rule.delete', details: { name: 'Age', decisionsRemoved: 40 } }), '40 decision records deleted with it'); assert.equal(detail({ action: 'flow.delete', details: { name: 'Main', decisionsRemoved: 0 } }), '');
});
