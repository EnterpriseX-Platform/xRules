// npx tsx --test src/__tests__/rights.test.ts
// One check for every change: the project role, then the team's right in the area, in the projects the team works in.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { assertEdit, assertEditItem } from '../services/_access.js';
import { areaOf, can, mine, rightsIn, saveConfig } from '../services/access.service.js';
import { counts } from '../services/governance.service.js';
import { hasTeam, TEAMS } from '../platform/teams.js';

beforeEach(reset);
const refused = (p: Promise<any>, why: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode ?? e.status, 403); assert.match(e.message, why); return true; });

test('a team changes its own areas only', async () => {
  const cp = person('cp'), risk = person('risk'), arch = person('arch', 'INTEGRATOR');
  setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'Risk Modeling', members: ['risk'] }, { name: 'Architecture', members: ['arch'] }]);
  await assertEdit('p1', cp, 'products'); await assertEdit('p1', risk, 'models'); await assertEdit('p1', arch, 'integration');
  await assertEdit('p1', cp, 'data'); await assertEdit('p1', arch, 'data');
  await refused(assertEdit('p1', risk, 'products'), /Risk Modeling cannot edit in products/);
  await refused(assertEdit('p1', cp, 'integration'), /Credit Policy cannot edit in integration/);
  await refused(assertEdit('p1', risk, 'data'), /cannot edit in data/);
});

test('people in no team keep what their project role allows', async () => {
  setTeams([{ name: 'Credit Policy', members: ['someone'] }]);
  await assertEdit('p1', person('m'), 'integration');
  await assertEdit('p1', person('v2', 'VIEWER', { project: 'EDITOR' }), 'products');
  await refused(assertEdit('p1', person('v', 'VIEWER'), 'products'), /role in this project \(viewer\)/);
});

test('a team never widens the project role', async () => {
  const v = person('v', 'VIEWER'); setTeams([{ name: 'Credit Policy', members: ['v'] }]);
  await refused(assertEdit('p1', v, 'products'), /role in this project \(viewer\)/);
});

test('a team limited to a project works there only, and never falls back to the role', async () => {
  const a = person('a', 'ADMIN'); setTeams([{ name: 'Credit Policy', members: ['a'], projects: ['p1'] }]);
  await assertEdit('p1', a, 'products');
  await refused(assertEdit('p2', a, 'products'), /Credit Policy does not work in this project/);
  assert.equal((await can(a, 'products', 'view', { projectId: 'p2' })).allowed, true);
  assert.equal(await hasTeam(a, 'p1', TEAMS.CP), true); assert.equal(await hasTeam(a, 'p2', TEAMS.CP), false);
  const m = await mine('ws1', a); assert.deepEqual(m.teams[0].projects, ['p1']); assert.ok(m.teams[0].rights.products.includes('edit'));
});

test('two teams in two projects: each right stays in its own project', async () => {
  const a = person('a'); setTeams([{ name: 'Credit Policy', members: ['a'], projects: ['p1'] }, { name: 'Policy Approver', members: ['a'], projects: ['p2'] }]);
  const may = async (x: any, projectId: string) => (await can(a, 'products', x, { projectId })).allowed;
  assert.deepEqual([await may('edit', 'p1'), await may('approve', 'p1'), await may('edit', 'p2'), await may('approve', 'p2')], [true, false, false, true]);
});

test('a team saved before the data area keeps changing data when it changes products', () => {
  assert.deepEqual(rightsIn({ rights: { products: ['view', 'edit'] } }, 'data'), ['view', 'edit']);
  assert.deepEqual(rightsIn({ rights: { products: ['view'] } }, 'data'), ['view']);
  assert.deepEqual(rightsIn({ rights: { products: ['view', 'edit'], data: [] } }, 'data'), []);
});

test('saving teams keeps their projects and refuses a project of another organization', async () => {
  const o = person('o', 'OWNER');
  const c = await saveConfig('ws1', { enabled: true, teams: [{ name: 'A', projects: ['p1'], rights: { products: ['edit'] } }] }, o);
  assert.deepEqual(c.teams[0].projects, ['p1']); assert.deepEqual(c.teams[0].rights.data, ['view', 'edit']);
  await assert.rejects(saveConfig('ws1', { enabled: true, teams: [{ name: 'A', projects: ['x1'], rights: {} }] }, o), /choose a project of this organization/);
});

test('custom areas decide on edit for one rule, one product and one flow', async () => {
  const cp = person('cp'), vip = person('vip');
  db('topic').push({ id: 't1', projectId: 'p1', product: 'Gold Card', deletedAt: null });
  db('rule').push({ id: 'r1', projectId: 'p1', topicId: 't1', type: 'FORMULA', tags: [] }, { id: 'r2', projectId: 'p1', topicId: 't1', type: 'FORMULA', tags: [] });
  setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'VIP', members: ['vip'], rights: { secret: ['view', 'edit'] } as any }],
    { labels: {}, actions: [], removed: [], areas: [{ key: 'secret', label: 'Secret', base: 'products', members: { projects: [], products: [], topics: [], rules: ['r1'], flows: [], tags: [] } }] });
  await assertEditItem('rule', 'r2', cp); await assertEditItem('rule', 'r1', vip);
  await refused(assertEditItem('rule', 'r1', cp), /cannot edit in secret/); await refused(assertEditItem('rule', 'r2', vip), /cannot edit in products/);
});

test('a decision flow inside a product belongs to the product; other flows to integration', async () => {
  db('topic').push({ id: 't1', projectId: 'p1', product: 'Gold Card', deletedAt: null });
  db('flow').push({ id: 'f1', projectId: 'p1', topicId: 't1', kind: 'DECISION', tags: [] }, { id: 'f2', projectId: 'p1', topicId: null, kind: 'API', tags: [] }, { id: 'f3', projectId: 'p1', topicId: 't1', kind: 'API', tags: [] });
  assert.deepEqual([(await areaOf('decision_flow', 'f1')).area, (await areaOf('decision_flow', 'f1')).product, (await areaOf('decision_flow', 'f2')).area, (await areaOf('decision_flow', 'f3')).area], ['products', 'Gold Card', 'integration', 'integration']);
});

test('a release unit is approved in the area of the unit', async () => {
  db('release').push({ id: 'rel1', projectId: 'p1', manifest: { unit: 'integration:x' } }, { id: 'rel2', projectId: 'p1', manifest: { unit: 'product:Gold Card' } });
  assert.equal((await areaOf('unit_release', 'rel1')).area, 'integration');
  const p = await areaOf('unit_activate', 'rel2', { unit: 'product:Gold Card', area: 'products' }); assert.deepEqual([p.area, p.product], ['products', 'Gold Card']);
});

test('an organization with its own team names acts by rights, not by the standard names', async () => {
  const q = person('q'), z = person('z'); setTeams([{ name: 'Quants', members: ['q'], rights: { models: ['view', 'edit'] } }, { name: 'Desk', members: ['z'], rights: { products: ['edit'] } }]);
  assert.equal(await hasTeam(q, 'p1', TEAMS.RISK), true); assert.equal(await hasTeam(z, 'p1', TEAMS.RISK), false);
});

test('approvals waiting for me: only what I may approve, never my own request', async () => {
  const pa = person('pa'), cp = person('cp');
  setTeams([{ name: 'Policy Approver', members: ['pa'] }, { name: 'Credit Policy', members: ['cp'] }]);
  db('topic').push({ id: 't1', projectId: 'p1', product: 'Gold Card', deletedAt: null });
  db('rule').push({ id: 'r1', projectId: 'p1', topicId: 't1', type: 'FORMULA', tags: [] }, { id: 'r2', projectId: 'p1', topicId: 't1', type: 'FORMULA', tags: [] });
  db('flow').push({ id: 'f1', projectId: 'p1', topicId: null, kind: 'API', tags: [] });
  for (const [targetType, targetId, submittedBy] of [['rule', 'r1', 'cp@x'], ['rule', 'r2', 'pa@x'], ['decision_flow', 'f1', 'cp@x']]) db('reviewRequest').push({ id: `v-${targetId}`, projectId: 'p1', targetType, targetId, submittedBy, status: 'PENDING', createdAt: new Date() });
  assert.deepEqual(await counts('p1', pa), { waiting: 3, forMe: 1, mine: 1 });
  assert.deepEqual(await counts('p1', cp), { waiting: 3, forMe: 0, mine: 2 });
});
