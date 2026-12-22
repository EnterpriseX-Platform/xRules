// npx tsx --test src/lib/perms.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayDo, ruleArea, flowArea, flowAreaFor, publishModelAct, type Perms } from './perms';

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
test('the project role is checked first: a viewer changes nothing, whatever the team says', () => {
  const p = team({ products: ['edit', 'submit', 'approve'], release: ['release'] });
  assert.equal(mayDo(p, 'products', 'edit', { role: 'VIEWER' }), false); assert.equal(mayDo(p, 'products', 'submit', { role: 'VIEWER' }), false);
  assert.equal(mayDo(p, 'products', 'edit', { role: 'EDITOR' }), true);
  assert.equal(mayDo(p, 'products', 'approve', { role: 'VIEWER' }), true); assert.equal(mayDo(p, 'release', 'release', { role: 'VIEWER' }), false); assert.equal(mayDo(p, 'release', 'release', { role: 'EDITOR' }), true);
  // no team: the project role alone decides who changes
  assert.equal(mayDo(none, 'data', 'edit', { role: 'VIEWER' }), false); assert.equal(mayDo({ ...none, write: false }, 'data', 'edit', { role: 'EDITOR' }), true);
});
test('without a team, the administrator of a project releases and connects in it, an editor does not', () => {
  assert.equal(mayDo(none, 'release', 'release', { role: 'ADMIN' }), true); assert.equal(mayDo(none, 'integration', 'edit', { role: 'ADMIN' }), true);
  assert.equal(mayDo(none, 'release', 'release', { role: 'EDITOR' }), false); assert.equal(mayDo(none, 'integration', 'edit', { role: 'EDITOR' }), false);
  // approving and the audit are not given by the project role, and in a team only the team decides
  assert.equal(mayDo(none, 'release', 'approve', { role: 'ADMIN' }), false); assert.equal(mayDo(none, 'audit', 'edit', { role: 'ADMIN' }), false);
  assert.equal(mayDo(team({ products: ['edit'] }), 'release', 'release', { role: 'ADMIN' }), false);
});
test('without a team, approving and live settings follow the marks on the membership', () => {
  assert.equal(mayDo(none, 'products', 'approve'), false); assert.equal(mayDo({ ...none, approve: true }, 'release', 'approve'), true); assert.equal(mayDo({ ...none, approve: true }, 'models', 'validate'), true);
  assert.equal(mayDo(none, 'live_params', 'propose'), false); assert.equal(mayDo({ ...none, tune: true }, 'live_params', 'propose'), true);
});
test('a rule and a flow belong to the area the API checks', () => {
  assert.equal(ruleArea({ type: 'scorecard', topicId: 't' }), 'models'); assert.equal(ruleArea({ type: 'decision_table', topicId: 't' }), 'products'); assert.equal(ruleArea({ type: 'formula' }), 'shared_rules');
  assert.equal(flowArea({ kind: 'decision', topicId: 't' }), 'products'); assert.equal(flowArea({ kind: 'decision' }), 'integration'); assert.equal(flowArea({ kind: 'TRIGGER', topicId: 't' }), 'integration');
});
test('flows: a team needs its own right on the flow, people in no team keep what the project role allows', () => {
  const may = (p: Perms, f: object, role?: string) => mayDo(p, flowAreaFor(p, f), 'edit', { role });
  const arch = team({ integration: ['edit'] }), credit = team({ products: ['edit'] });
  assert.equal(may(arch, { kind: 'decision' }), true); assert.equal(may(credit, { kind: 'decision' }), false);
  assert.equal(may(credit, { kind: 'decision', topicId: 't' }), true); assert.equal(may(arch, { kind: 'decision', topicId: 't' }), false);
  assert.equal(may(none, { kind: 'integration' }, 'EDITOR'), true); assert.equal(may(none, { kind: 'integration' }, 'VIEWER'), false);
});
test('publishing a model version: approvers of models in teams, whoever edits models without teams', () => {
  const may = (p: Perms) => mayDo(p, 'models', publishModelAct(p));
  assert.equal(may(team({ models: ['edit', 'submit'] })), false); assert.equal(may(team({ models: ['approve'] })), true); assert.equal(may(none), true); assert.equal(may({ ...none, write: false }), false);
});
