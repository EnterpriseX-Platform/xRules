import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Act, Area, Where } from '@/lib/perms';
import { itemIn, mayAttach } from './may-attach';

const topic = { id: 't1', product: 'Card', decisions: [{ id: 'r1', kind: 'rule', type: 'DECISION_TABLE' }, { id: 'r2', kind: 'rule', type: 'SCORECARD' }, { id: 'f1', kind: 'flow', type: 'FLOW' }] };
/** Edits the Card product and nothing else. */
const card = (area: Area, action: Act = 'edit', at: Where = {}) => area === 'products' && action === 'edit' && at.product === 'Card';
const ask = (targetType: string, targetId: string, more: any = {}) => { const r = { targetType, targetId, ...more }; return mayAttach(card, r, itemIn(topic, r), { product: 'Card', topicId: 't1' }); };

test('a rule or a decision flow of the product is judged as the product, not as a shared rule', () => {
  assert.equal(ask('rule', 'r1'), true); assert.equal(ask('decision_flow', 'f1'), true); assert.equal(ask('topic', 't1'), true);
});
test('a scorecard belongs to the models, a rule in no product to the shared rules', () => {
  assert.equal(ask('rule', 'r2'), false); assert.equal(ask('rule', 'other'), false);
});
test('a request of another product is judged by the name of that product', () => {
  const r = { targetType: 'rule', targetId: 'x', evidence: { product: { id: 't2' } } };
  assert.equal(mayAttach(card, r, itemIn(topic, r, [{ id: 't2', product: 'Loan' }])), false);
  assert.equal(mayAttach(card, r, itemIn(topic, r, [{ id: 't2', product: 'Card' }])), true);
});
test('for a release or a live setting the product that was run decides', () => {
  assert.equal(ask('release', 'x'), true); assert.equal(ask('param_change', 'p', { snapshot: { changes: [{ product: 'Loan' }] } }), true);
  assert.equal(mayAttach(() => false, { targetType: 'release', targetId: 'x' }), false);
});
