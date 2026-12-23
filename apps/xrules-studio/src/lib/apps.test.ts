// npx tsx --test src/lib/apps.test.ts
// Every menu item opens a page that exists, stays in the app it was opened from, and shows by right.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_APPS, appForPath, appOfPath, navOf, visibleApps } from './apps';
import { needsOf, openWork } from './work';
import { settingsPage } from './settings-pages';
import type { Perms } from './perms';

const APP = join(__dirname, '../app/(app)');
// pages of the organization that live under the shared project folders (next.config.js rewrites)
const SHARED: Record<string, string> = { settings: 'settings/tenant', 'settings/roles': 'settings/tenant', 'settings/members': 'settings/tenant', 'settings/api-keys': 'projects/[projectId]/integrations/api-keys', 'settings/webhooks': 'projects/[projectId]/integrations/webhooks', 'settings/audit': 'projects/[projectId]/audit', connections: 'projects/[projectId]/integrations/connections' };
const none: Perms = { admin: false, integrate: false, write: false, approve: false, tune: false };
const team = (rights: Record<string, string[]>): Perms => ({ ...none, write: true, role: 'MEMBER', rights, teams: [{ id: 't', name: 'T', products: [], projects: [], rights }] });
const labels = (p: Perms, app: string) => navOf(DEFAULT_APPS.find(a => a.id === app)!, p).map(n => n.label);

test('each menu item has a page file', () => {
  for (const a of DEFAULT_APPS) for (const n of a.nav) {
    const path = n.path.split('?')[0]; const at = [SHARED[path], n.project ? `projects/[projectId]/${path}` : path, `projects/[projectId]/${path}`].filter(Boolean) as string[];
    assert.ok(at.some(x => existsSync(join(APP, x, 'page.tsx'))), `${a.name} > ${n.label}: no page for ${path}`);
    for (const x of n.also || []) assert.ok([SHARED[x], n.project ? `projects/[projectId]/${x}` : x].some(y => y && existsSync(join(APP, y, 'page.tsx'))), `${n.label}: no page for ${x}`);
  }
});
test('a project page opened from an app keeps the menu of that app', () => {
  // the sign-off list, and the test results of people without Decision, are shown in a second app; the page itself belongs to one
  const shared = ['Sign-off', 'Test results', 'Flows'];
  for (const a of DEFAULT_APPS) for (const n of a.nav) if (!shared.includes(n.label)) assert.equal(appOfPath((n.project ? '/p/x/' : '/') + n.path.split('?')[0]), a.id, `${a.name} > ${n.label}`);
  for (const p of ['/', '/my-work', '/help']) assert.equal(appOfPath(p), null);
  assert.equal(appOfPath('/p/x/tools'), 'studio'); assert.equal(appOfPath('/p/x/jobs'), 'integration'); assert.equal(appOfPath('/p/x/units'), 'release'); assert.equal(appOfPath('/monitor/explore'), 'audit');
});
test('project settings are for administrators, sign-off for those who sign off', () => {
  assert.ok(!labels(team({ products: ['view', 'edit'] }), 'studio').includes('Project settings')); assert.ok(labels({ ...none, admin: true }, 'studio').includes('Project settings'));
  assert.ok(!labels(team({ models: ['view'] }), 'models').includes('Sign-off')); assert.ok(labels(team({ models: ['validate'] }), 'models').includes('Sign-off'));
});
test('someone in no team who only reads still has the reading apps', () => {
  assert.deepEqual(visibleApps({ ...none, role: 'VIEWER' }).map(a => a.id), ['studio', 'models', 'monitor']);
  assert.deepEqual(visibleApps(none).map(a => a.id), []);                                          // not signed in to an organization yet
});
test('Monitor is open to a member and an approver in no team', () => {
  for (const p of [{ write: true }, { approve: true }]) assert.ok(visibleApps({ ...none, ...p, role: 'MEMBER' }).some(a => a.id === 'monitor'));
});
test('the list of data flows has a place in the menu of Integration', () => {
  assert.ok(labels(team({ integration: ['view'] }), 'integration').includes('Data flows'));
});
test('the work shown is the work in the feed', () => {
  const h = { toRelease: [{ projectId: 'p1', project: 'Cards', count: 2, products: [{ id: 't', name: 'Gold card' }], items: ['A', 'B'] }], toPromote: [{ projectId: 'p1', project: 'Cards', releaseId: 'r', release: 'R1', from: 'DEV', to: 'PROD' }], dataRequests: [{ id: 'd' }] };
  assert.equal(openWork('release', h), '2 changes to release · 1 release to promote'); assert.equal(openWork('integration', h), '1 data request'); assert.equal(openWork('studio', h), 'No open items');
  assert.deepEqual(needsOf(h).map(n => n.title), ['2 approved changes not in a release', 'R1 can go to PROD']);
});

test('each thing has one place in the menus', () => {
  const at = (path: string) => DEFAULT_APPS.filter(a => navOf(a, { ...none, admin: true }).some(n => n.path === path)).map(a => a.id);
  assert.deepEqual([at('settings/api-keys'), at('settings/webhooks'), at('settings/audit'), at('test-results')], [['integration'], ['integration'], ['monitor'], ['studio']]);
  assert.deepEqual(labels({ ...none, admin: true }, 'admin'), ['Projects', 'People', 'Teams', 'Sign-in', 'Safety', 'AI models', 'Organization', 'Areas and actions', 'Apps', 'Deleted items']);
  assert.deepEqual(labels({ ...none, admin: true }, 'approvals'), ['Approvals']);
  for (const a of DEFAULT_APPS) { const names = a.nav.map(n => n.label); assert.equal(new Set(names).size, names.length, a.name); }
});
test('test results stay in Approvals for a reviewer who has no Decision app', () => {
  assert.deepEqual(labels(team({ models: ['view', 'validate'] }), 'approvals'), ['Approvals', 'Test results']); assert.deepEqual(labels(team({ products: ['approve'] }), 'approvals'), ['Approvals']);
});
test('a page of an app the person does not have keeps the menu that lists it', () => {
  const here = (p: Perms, path: string) => appForPath(path, visibleApps(p), p)?.id;
  const reviewer = team({ release: ['release', 'approve'] });
  assert.ok(!visibleApps(reviewer).some(a => a.id === 'studio'));
  assert.equal(here(reviewer, '/test-results'), 'approvals'); assert.equal(here(reviewer, '/approvals'), 'approvals'); assert.equal(here(reviewer, '/p/x/releases'), 'release');
  assert.equal(here(reviewer, '/p/x/topics'), undefined);                                          // nobody of theirs lists products
  assert.equal(here(reviewer, '/my-work'), undefined); assert.equal(here(reviewer, '/'), undefined);
  assert.equal(here({ ...none, admin: true }, '/test-results'), 'studio');
});
test('the speed test is opened from Tools and stays in its menu', () => {
  for (const a of DEFAULT_APPS) assert.ok(!a.nav.some(n => n.path === 'bench'), a.name);
  assert.equal(appOfPath('/p/x/bench'), 'studio');
});
test('the log of executions is for administrators, as it was', () => {
  assert.ok(!labels(team({ products: ['view'] }), 'monitor').includes('Executions across projects')); assert.ok(labels({ ...none, admin: true }, 'monitor').includes('Executions across projects'));
});
test('a settings page is headed by the name its menu item has', () => {
  // Apps and Deleted items draw their own head
  for (const n of DEFAULT_APPS.find(a => a.id === 'admin')!.nav) if (/^settings/.test(n.path) && !/apps|deleted/.test(n.path)) assert.equal(settingsPage(`/${n.path}`).title, n.label);
  assert.equal(settingsPage('/settings/audit').title, 'Executions across projects');
  assert.equal(settingsPage('/settings', 'Members').title, 'People'); assert.equal(settingsPage('/settings', 'Roles').title, 'What each role may do');
  assert.deepEqual([settingsPage('/settings/testing').title, settingsPage('/settings/testing').tab, settingsPage('/settings/break-glass').tab], ['Safety', 'testing', 'break-glass']);
});
test('a menu shows only what somebody in the team may view', () => {
  const data = team({ data: ['edit'] });
  assert.deepEqual(visibleApps(data).map(a => a.id), ['studio', 'integration']);
  assert.deepEqual(labels(data, 'studio'), ['Data', 'Test results', 'Data sets']); assert.deepEqual(labels(data, 'integration'), ['Data sets', 'Data flows', 'Triggers', 'Jobs']);
  // the first item of an app is the page it opens on
  assert.deepEqual(visibleApps(team({ models: ['edit'] })).map(a => [a.id, navOf(a, team({ models: ['edit'] }))[0].label]).slice(0, 1), [['models', 'Models']]);
  assert.deepEqual(labels(team({ live_params: ['propose'] }), 'release'), ['Live settings']); assert.deepEqual(labels(team({ release: ['view'] }), 'release'), ['Releases', 'Ready to go live?', 'Release units', 'Export / Import']);
});
test('people in no team keep every item, an administrator in a team sees what the team may view', () => {
  for (const a of DEFAULT_APPS) assert.equal(navOf(a, { ...none, admin: true, role: 'ADMIN' }).length, a.nav.filter(n => !n.unless).length, a.name);
  assert.ok(!labels({ ...team({ data: ['edit'] }), admin: true }, 'studio').includes('Products'));
});
