// npx tsx --test src/lib/perms.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayDo, type Perms } from './perms';

const none: Perms = { admin: false, integrate: false, write: true, approve: false, tune: false };
const team = (rights: Record<string, string[]>, o: object = {}): Perms => ({ ...none, teams: [{ id: 't', name: 'T', products: [], projects: [], rights, ...o }] });

test('a team right counts in its area, product and project only', () => {
  const p = team({ products: ['view', 'edit'] }, { products: ['Gold'], projects: ['p1'] });
  assert.equal(mayDo(p, 'products', 'edit', { projectId: 'p1', product: 'Gold' }), true);
  assert.equal(mayDo(p, 'products', 'edit', { projectId: 'p1', product: 'Silver' }), false);
  assert.equal(mayDo(p, 'products', 'edit', { projectId: 'p2', product: 'Gold' }), false);
  assert.equal(mayDo(p, 'products', 'view', { projectId: 'p2', product: 'Gold' }), true);
  assert.equal(mayDo(p, 'integration'), false);
});
test('without a team the role decides, and a fix session refuses nothing', () => {
  assert.equal(mayDo(none, 'products'), true); assert.equal(mayDo(none, 'data'), true); assert.equal(mayDo(none, 'integration'), false); assert.equal(mayDo(none, 'release', 'release'), false);
  assert.equal(mayDo({ ...none, write: false, admin: true }, 'release', 'release'), true);
  assert.equal(mayDo({ ...team({}), everything: true }, 'release', 'release'), true);
});
test('an item in a custom area needs the right on that area', () => {
  const p = { ...team({ products: ['edit'] }), customAreas: [{ key: 'secret', base: 'products', members: { rules: ['r1'] } }] };
  assert.equal(mayDo(p, 'products', 'edit', { ruleId: 'r2' }), true); assert.equal(mayDo(p, 'products', 'edit', { ruleId: 'r1' }), false);
});
