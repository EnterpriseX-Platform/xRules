// npx tsx --test src/lib/page-view.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { closedPage, pageAreas, projectHome } from './page-view';
import type { Perms } from './perms';

const none: Perms = { admin: false, integrate: false, write: true, approve: false, tune: false, role: 'MEMBER' };
const team = (rights: Record<string, string[]>): Perms => ({ ...none, rights, teams: [{ id: 't', name: 'T', products: [], projects: [], rights }] });

test('a page nobody in the team may view says so, by whichever address it is opened', () => {
  const data = team({ data: ['edit'] });
  for (const path of ['/p/cards/topics', '/p/cards/topics/t1', '/p/cards/topics/t1?step=cases', '/p/cards/compare', '/p/cards/simulations', 'topics']) assert.match(closedPage(path, data) || '', /^Your team cannot view (products|simulations)$/, path);
  assert.equal(closedPage('/connections', data), 'Your team cannot view connections'); assert.equal(closedPage('/monitor/explore', data), 'Your team cannot view the decisions of products');
  for (const path of ['/p/cards/data-sets/d1', '/data-sets', '/p/cards/vocabulary', '/approvals', '/my-work', '/', '/p/cards/bulk', '/p/cards/go-live']) assert.equal(closedPage(path, data), null, path);
});
test('one of the areas of a page is enough, and a run says itself whose it is', () => {
  assert.equal(closedPage('/p/cards/rules/r1', team({ models: ['edit'] })), null); assert.equal(closedPage('/p/cards/data-sets', team({ models: ['view'] })), null);
  assert.equal(closedPage('/p/cards/simulations/run1', team({ data: ['edit'] })), null); assert.equal(closedPage('/p/cards/live-parameters', team({ live_params: ['propose'] })), null);
  assert.deepEqual(pageAreas('flows?kind=DECISION'), ['integration', 'products', 'data']); assert.equal(pageAreas('vocabulary'), undefined);
});
test('people in no team open every page', () => { for (const path of ['/p/cards/topics', '/connections', '/p/cards/releases', '/p/cards/audit-trail']) assert.equal(closedPage(path, none), null); });
test('a project opens on a page the person may view', () => {
  const home = (r: Record<string, string[]>) => projectHome('cards', team(r));
  assert.deepEqual([home({ products: ['view'] }), home({ models: ['edit'] }), home({ data: ['edit'] }), home({ release: ['release'] }), home({ live_params: ['approve'] }), home({ audit: ['view'] }), home({})],
    ['topics', 'rules', 'data-sets', 'releases', 'live-parameters', 'audit-trail', 'vocabulary'].map(p => `/p/cards/${p}`));
  assert.equal(projectHome('cards', none), '/p/cards/topics');
});
