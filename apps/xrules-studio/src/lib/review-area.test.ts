// npx tsx --test src/lib/review-area.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayDo, type Act, type Area, type Perms, type Where } from './perms';
import { inProduct, mayOn, requestAreas, ruleRights } from './review-area';

const can = (rights: Perms['rights'], products: string[] = []) => {
  const p: Perms = { admin: false, integrate: false, write: true, approve: false, tune: false, teams: [{ id: 't', name: 'T', products, projects: [], rights: rights! }] };
  return (area: Area, act: Act = 'edit', at: Where = {}) => mayDo(p, area, act, at);
};
const req = (targetType: string, snapshot: any = {}) => ({ targetType, targetId: 'x', projectId: 'p1', snapshot });

test('a request is decided in the area of the thing it changes', () => {
  const area = (r: any, item?: any) => requestAreas(r, item)[0].area;
  assert.equal(area(req('rule', { type: 'SCORECARD' })), 'models'); assert.equal(area(req('rule'), { type: 'FORMULA', topicId: 't1' }), 'products'); assert.equal(area(req('rule'), { type: 'FORMULA' }), 'shared_rules');
  assert.equal(area(req('decision_flow'), { kind: 'decision', topicId: 't1' }), 'products'); assert.equal(area(req('decision_flow'), { kind: 'integration' }), 'integration');
  assert.equal(area(req('unit_activate', { unit: 'model:churn' })), 'models'); assert.equal(area(req('unit_release', { unit: 'product:Gold', area: 'products' })), 'products');
  assert.equal(area(req('rollback')), 'release'); assert.equal(area(req('api_spec')), 'integration'); assert.equal(area(req('model')), 'models'); assert.equal(area(req('model_change')), 'models');
});
test('sign off shows to the people who validate that area, not to people who validate another', () => {
  const validator = can({ models: ['validate'] });
  assert.equal(mayOn(validator, req('model'), 'validate'), true); assert.equal(mayOn(validator, req('rule', { type: 'scorecard' }), 'validate'), true);
  assert.equal(mayOn(validator, req('rule'), 'validate', { type: 'FORMULA', topicId: 't1', topic: { product: 'Gold' } }), false);
});
test('a live setting of two products needs the right on both', () => {
  const gold = can({ live_params: ['approve'] }, ['Gold']); const change = (...p: string[]) => req('param_change', { changes: p.map(product => ({ product })) });
  assert.equal(mayOn(gold, change('Gold'), 'approve'), true); assert.equal(mayOn(gold, change('Gold', 'Silver'), 'approve'), false);
});
test('a limit needs the right on every product it reaches', () => {
  const gold = can({ products: ['approve'] }, ['Gold']); const limit = (...p: string[]) => req('limit', { products: p.map(product => ({ id: product, product })) });
  assert.equal(mayOn(gold, limit('Gold'), 'approve'), true); assert.equal(mayOn(gold, limit('Gold', 'Silver'), 'approve'), false);
  assert.equal(mayOn(can({ products: ['edit'] }), limit(), 'approve'), false); assert.equal(mayOn(can({ products: ['approve'] }), limit(), 'approve'), true);
});
test('a scorecard is changed by who edits scorecards, also when its product is not theirs to open', () => {
  const rule = { id: 'r1', type: 'scorecard', topicId: 't1', topicProduct: 'Gold' };
  assert.deepEqual(ruleRights(rule, can({ models: ['edit', 'submit'] })), { mayOpen: false, mayEdit: true, maySubmit: true, mayCases: false });
  const line = { ...rule, type: 'formula' };
  assert.deepEqual(ruleRights(line, can({ products: ['edit'] }, ['Gold'])), { mayOpen: true, mayEdit: true, maySubmit: false, mayCases: true }); assert.equal(ruleRights(line, can({ products: ['edit'] }, ['Silver'])).mayEdit, false);
  assert.equal(ruleRights(undefined, can({ models: ['edit'] })).mayEdit, false); assert.deepEqual(inProduct(rule), { id: 't1', product: 'Gold' }); assert.equal(inProduct({ topicId: null }), undefined);
});
