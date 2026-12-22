// npx tsx --test src/__tests__/rights-webhooks.test.ts
// Webhooks: a team with the integration right manages those on its project's rules; one for the whole organization is the administrator's.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import * as hooks from '../services/webhooks.service.js';

let arch: any, credit: any, admin: any, none: any;
const refused = (p: Promise<any>) => assert.rejects(p, (e: any) => (e.statusCode ?? e.status) === 403);
const body = (ruleIds?: string[]) => ({ workspaceId: 'ws1', name: 'CRM', url: 'https://hooks.example/x', events: ['execute.success'], ruleIds });
beforeEach(() => {
  reset(); arch = person('arch'); credit = person('credit'); none = person('none'); admin = person('admin', 'ADMIN');
  setTeams([{ name: 'Architecture', members: ['arch'] }, { name: 'Credit Policy', members: ['credit'] }]);
  const at = { createdAt: new Date(), updatedAt: new Date() };
  db('rule').push({ id: 'r1', projectId: 'p1', slug: 'r1', name: 'Limit', type: 'FORMULA', project: { workspaceId: 'ws1' }, ...at });
  db('webhook').push({ id: 'all', workspaceId: 'ws1', name: 'All', url: 'https://hooks.example/all', events: ['execute.success'], ruleIds: [], active: true, secret: 's', ...at });
});
test('the integration team manages a webhook on its rules', async () => {
  const w = await hooks.create(body(['r1']), arch); db('webhook').find(x => x.id === w.id)!.updatedAt ||= new Date();
  assert.equal((await hooks.update(w.id, { active: false }, arch)).active, false);
  await hooks.remove(w.id, arch); assert.ok(!db('webhook').some(x => x.id === w.id));
});
test('another team and people in no team are refused', async () => {
  await refused(hooks.create(body(['r1']), credit)); await refused(hooks.create(body(['r1']), none)); assert.equal(db('webhook').length, 1);
});
test('a webhook for the whole organization stays with the administrator', async () => {
  await refused(hooks.create(body(), arch)); await refused(hooks.remove('all', arch));
  const w = await hooks.create(body(['r1']), arch); await refused(hooks.update(w.id, { ruleIds: [] }, arch));
  await hooks.remove('all', admin); assert.ok(!db('webhook').some(x => x.id === 'all'));
});
test('a rule of another organization cannot be listened to', async () => {
  await assert.rejects(hooks.create(body(['nope']), arch), /Rule/);
});
