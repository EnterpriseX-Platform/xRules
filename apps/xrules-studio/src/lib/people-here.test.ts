// npx tsx --test src/lib/people-here.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { peopleHere, withDataRights, type AccessAnswer } from './people-here';

const m = (userId: string, role = 'MEMBER', o: object = {}) => ({ userId, name: userId, email: `${userId}@x.test`, role, ...o });
const t = (id: string, members: string[], rights: Record<string, string[]>, o: object = {}) => ({ id, name: id, members, rights, products: [], projects: [], ...o });
const run = (members: any[], roles: Record<string, string | null>, a: AccessAnswer) =>
  Object.fromEntries(peopleHere('p1', members, Object.entries(roles).map(([userId, effectiveRole]) => ({ userId, effectiveRole })), a).map(r => [r.userId, r]));

test('areas come from the teams that work in this project', () => {
  const a: AccessAnswer = { enabled: true, teams: [
    t('Policy', ['ann', 'bob'], { products: ['view', 'edit', 'submit'], data: ['edit'], live_params: ['propose'] }),
    t('Approver', ['cat'], { products: ['approve'], release: ['approve'] }),
    t('Ops', ['dan'], { release: ['release'] }),
    t('Elsewhere', ['eve'], { products: ['edit'] }, { projects: ['p2'] }),
  ] };
  const r = run([m('ann'), m('bob'), m('cat'), m('dan'), m('eve')], { ann: 'EDITOR', bob: 'VIEWER', cat: 'VIEWER', dan: 'EDITOR', eve: 'EDITOR' }, a);
  assert.deepEqual(r.ann.change, ['Products', 'Data', 'Live settings']); assert.deepEqual(r.ann.approve, []);
  assert.deepEqual([r.bob.teams, r.bob.change], [['Policy'], []]);   // the project role limits the team: a viewer changes nothing
  assert.deepEqual(r.cat.approve, ['Products', 'Releases']); assert.deepEqual(r.cat.change, []);
  assert.deepEqual(r.dan.release, ['Releases']);
  assert.deepEqual([r.eve.teams, r.eve.change], [[], []]);
});
test('a team limited to products names them, unless another team covers all', () => {
  const limited = t('Cards', ['ann', 'bob'], { products: ['edit'] }, { products: ['Gold', 'Silver'] });
  const r = run([m('ann'), m('bob')], { ann: 'EDITOR', bob: 'EDITOR' }, { enabled: true, teams: [limited, t('All', ['bob'], { products: ['edit'] })] });
  assert.deepEqual(r.ann.change, ['Products (Gold, Silver)', 'Data']); assert.deepEqual(r.bob.change, ['Products', 'Data']);
});
test('people in no team follow their role, and teams switched off do not count', () => {
  const a: AccessAnswer = { enabled: false, teams: [t('Ops', ['ann'], { release: ['release'] })] };
  const r = run([m('ann'), m('own', 'OWNER'), m('app', 'VIEWER', { canApprove: true }), m('out')], { ann: 'EDITOR', own: 'ADMIN', app: 'VIEWER', out: null }, a);
  assert.deepEqual(r.ann.change, ['Products', 'Shared rules', 'Models and scorecards', 'Data']); assert.deepEqual([r.ann.teams, r.ann.release], [[], []]);
  assert.deepEqual(r.own.release, ['Releases']); assert.equal(r.own.change.includes('Integration'), true);
  assert.deepEqual(r.app.change, []); assert.equal(r.app.approve.includes('Products'), true);
  assert.deepEqual([r.out.role, r.out.change, r.out.approve], [null, [], []]);
});
test('an area made for one rule of this project is listed by its name', () => {
  const area = { key: 'secret', label: 'Private banking', base: 'products', members: { rules: ['r1'] } };
  const a: AccessAnswer = { enabled: true, teams: [t('A', ['ann'], { products: ['edit'] }), t('B', ['bob'], { secret: ['edit'] })], model: { areas: [area] }, resources: { rules: [{ id: 'r1', projectId: 'p1' }] } };
  const r = run([m('ann'), m('bob')], { ann: 'EDITOR', bob: 'EDITOR' }, a);
  assert.deepEqual(r.ann.change, ['Products', 'Data']); assert.deepEqual(r.bob.change, ['Private banking']);
  assert.deepEqual(run([m('bob')], { bob: 'EDITOR' }, { ...a, resources: { rules: [{ id: 'r1', projectId: 'p2' }] } }).bob.change, []);
});
test('a team saved before the data area keeps changing data when it changes products', () => {
  assert.deepEqual(withDataRights({ products: ['view', 'edit'] }).data, ['view', 'edit']); assert.deepEqual(withDataRights({ products: ['view'] }).data, ['view']);
  assert.deepEqual(withDataRights({ products: ['edit'], data: [] }).data, []);
  const r = run([m('ann')], { ann: 'EDITOR' }, { enabled: true, teams: [t('A', ['ann'], { products: ['edit'] })] }); assert.deepEqual(r.ann.change, ['Products', 'Data']);
});
