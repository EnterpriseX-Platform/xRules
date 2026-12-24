// npx tsx --test src/__tests__/apikey-life.test.ts
// How long an API key lasts: a limit only where the organization set one, a new key in the place of an old one, and the warning before one ends.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import * as keys from '../services/apikeys.service.js';
import { askedMaxDays, endingKeys, endOf, newEnd, rotateApiKey, tookPlaceOf } from '../services/apikey-life.js';

const DAY = 86_400_000; const inDays = (n: number) => new Date(Date.now() + n * DAY); let admin: any, member: any;
const about = (d: any, days: number) => assert.ok(d && Math.abs(+new Date(d) - Date.now() - days * DAY) < 60_000, `${d} is about ${days} days from now`);
const key = (id: string, o: any = {}) => { const k = { id, workspaceId: 'ws1', name: `Key ${id}`, prefix: `xr_live_${id}...`, keyHash: `hash-${id}`, scopes: ['execute', 'read'], specIds: ['a1'], operationIds: ['o1'], projectIds: ['p1'], rateLimitPerMin: 50, systemName: 'CRM', active: true, expiresAt: null, replacedById: null, lastUsedAt: null, createdById: 'admin', createdAt: inDays(-30), ...o }; db('apiKey').push(k); return k; };
const limit = (n: number | null) => { db('workspace').find(w => w.id === 'ws1').settings = { apiKeyMaxDays: n }; };
const make = (o: any = {}) => keys.createApiKey({ name: 'New', workspaceSlug: 'demo', ...o }, admin);
beforeEach(() => { reset(); admin = person('admin', 'ADMIN'); member = person('mem', 'MEMBER'); });

test('without a limit nothing changes: no days, or 0, is a key that does not end', async () => {
  for (const d of [undefined, null, 0, '']) assert.equal((await make({ expiresInDays: d })).expiresAt, null);
  about((await make({ expiresInDays: 30 })).expiresAt, 30); assert.match((await make()).key, /^xr_live_/);
  for (const d of [-1, 'soon', 1e9]) await assert.rejects(make({ expiresInDays: d }), /number of days/);
});
test('with a limit a new key ends within it', async () => {
  limit(90); await assert.rejects(make(), /at most 90 days/); await assert.rejects(make({ expiresInDays: 91 }), /at most 90 days/); about((await make({ expiresInDays: 90 })).expiresAt, 90);
});
test('a limit set later changes no key there is, and lets it be edited; only a later end is refused', async () => {
  key('k'); limit(90); const put = (d: any) => keys.updateApiKey('k', d, admin, 'ws1');
  assert.equal((await put({ name: 'Other' })).expiresAt, null); assert.equal((await put({ expiresAt: null })).expiresAt, null); about((await put({ expiresAt: inDays(80).toISOString() })).expiresAt, 80);
  await assert.rejects(put({ expiresAt: inDays(91).toISOString() }), /at most 90 days/); await assert.rejects(put({ expiresAt: null }), /at most 90 days/); await assert.rejects(put({ expiresAt: 'never' }), /must be a date/);
  about((await put({ expiresAt: inDays(-1).toISOString() })).expiresAt, -1);                                             // ending one now is always allowed
});
test('the days of the setting and of a key', () => {
  assert.deepEqual([askedMaxDays(undefined), askedMaxDays(null), askedMaxDays(''), askedMaxDays('90')], [undefined, null, null, 90]); for (const v of [0, -1, 1.5, 3651, 'x']) assert.throws(() => askedMaxDays(v), /1 to 3650 days/);
  assert.equal(+endOf('2', null, 0)!, 2 * DAY); const was = new Date(5 * DAY); assert.equal(+newEnd(was.toISOString(), was, 1, 0)!, 5 * DAY, 'an end that stays');
});
test('made and changed keys are in the audit trail, without the key', async () => {
  const made = await make({ systemName: 'CRM' }); await keys.updateApiKey(made.id, { active: false, name: 'New' }, admin, 'ws1'); await keys.updateApiKey(made.id, { active: false }, admin, 'ws1');
  const log = db('auditLog'); assert.deepEqual(log.map(a => [a.action, a.details.fields]), [['api_key.create', undefined], ['api_key.update', ['active']]]);
  const hash = db('apiKey')[0].keyHash; assert.ok(!JSON.stringify(log).includes(made.key) && !JSON.stringify(log).includes(hash)); assert.ok(!('keyHash' in made));
});
test('replacing a key: the same limits, both work for a while, the new one is shown once', async () => {
  const old = key('k'); const n = await rotateApiKey('k', {}, admin, 'ws1'); const row = db('apiKey').find(k => k.id === n.id);
  assert.deepEqual([row.name, row.scopes, row.specIds, row.operationIds, row.projectIds, row.rateLimitPerMin, row.systemName, row.active, row.workspaceId].map(x => JSON.stringify(x)), [old.name, old.scopes, old.specIds, old.operationIds, old.projectIds, 50, 'CRM', undefined, 'ws1'].map(x => JSON.stringify(x)));
  assert.match(n.key, /^xr_live_/); assert.notEqual(row.keyHash, old.keyHash); assert.equal(n.expiresAt, null); assert.equal(old.replacedById, n.id); about(old.expiresAt, 7); about(n.replaces.endsAt, 7); assert.equal(n.replaces.id, 'k');
  const [a] = db('auditLog'); assert.deepEqual([a.action, a.resourceId, a.details.newKey, a.details.overlapDays], ['api_key.rotate', 'k', n.id, 7]); assert.ok(!JSON.stringify(a).includes(n.key) && !JSON.stringify(a).includes(row.keyHash));
  assert.equal((await keys.listApiKeys('demo', admin) as any[]).find(k => k.id === 'k').replacedById, n.id);
});
test('replacing: the days asked for, never longer than the old key had left', async () => {
  const a = key('a'); await rotateApiKey('a', { overlapDays: 0 }, admin, 'ws1'); about(a.expiresAt, 0);
  const b = key('b', { expiresAt: inDays(3) }); await rotateApiKey('b', { overlapDays: 30, expiresInDays: 10 }, admin, 'ws1'); about(b.expiresAt, 3);
  key('c'); for (const v of [-1, 31, 1.5, 'x']) await assert.rejects(rotateApiKey('c', { overlapDays: v }, admin, 'ws1'), /0 to 30 days/);
});
test('replacing: how long the new key lasts', async () => {
  key('a', { createdAt: inDays(-330), expiresAt: inDays(35) }); about((await rotateApiKey('a', {}, admin, 'ws1')).expiresAt, 365);            // as long as the old one did
  key('b', { createdAt: inDays(-330), expiresAt: inDays(35) }); assert.equal((await rotateApiKey('b', { expiresInDays: null }, admin, 'ws1')).expiresAt, null);
  limit(90); key('c', { createdAt: inDays(-330), expiresAt: inDays(35) }); about((await rotateApiKey('c', {}, admin, 'ws1')).expiresAt, 90);
  key('d'); await assert.rejects(rotateApiKey('d', {}, admin, 'ws1'), /at most 90 days/); assert.equal(db('apiKey').find(k => k.id === 'd').replacedById, null);
});
test('a key is replaced once, also when two people press it at the same time; again when the new one is gone', async () => {
  key('k'); const two = await Promise.allSettled([rotateApiKey('k', {}, admin, 'ws1'), rotateApiKey('k', {}, admin, 'ws1')]);
  assert.deepEqual(two.map(x => x.status).sort(), ['fulfilled', 'rejected']); assert.equal(db('apiKey').length, 2); await assert.rejects(rotateApiKey('k', {}, admin, 'ws1'), /replaced already/);
  const listed = async () => (await keys.listApiKeys('demo', admin) as any[]).find(k => k.id === 'k').replacedById; assert.ok(await listed());
  await keys.deleteApiKey(db('apiKey')[1].id, admin, 'ws1'); assert.equal(await listed(), null, 'the list offers Replace again'); assert.equal((await endingKeys('ws1', 14)).length, 1, 'and it warns before it ends');
  await rotateApiKey('k', {}, admin, 'ws1'); assert.equal(db('apiKey').length, 2);
});
test('who may replace: as for changing a key', async () => {
  key('k'); key('off', { active: false }); key('theirs', { workspaceId: 'ws2' });
  await assert.rejects(rotateApiKey('k', {}, member, 'ws1'), /OWNER\/ADMIN/); await assert.rejects(rotateApiKey('off', {}, admin, 'ws1'), /is off/);
  await assert.rejects(rotateApiKey('theirs', {}, admin, 'ws1'), /not found/i); await assert.rejects(rotateApiKey('k', {}, admin, undefined), /not found/i); assert.equal(db('apiKey').length, 3);
});
test('the key that took the place reads what the old ones decided, no other key does', async () => {
  key('a', { replacedById: 'b' }); key('b', { replacedById: 'c' }); key('c'); key('x'); key('round', { replacedById: 'round' }); const k = (keyId: string, workspaceId = 'ws1') => ({ keyId, workspaceId });
  assert.deepEqual([await tookPlaceOf('a', k('c')), await tookPlaceOf('b', k('c')), await tookPlaceOf('c', k('a')), await tookPlaceOf('a', k('x')), await tookPlaceOf(null, k('c')), await tookPlaceOf('gone', k('c')), await tookPlaceOf('round', k('c')), await tookPlaceOf('a', k('c', 'ws2'))], [true, true, false, false, false, false, false, false]);
});
test('the alert before a key ends: not for one that ended, nor for a replaced one that nobody uses any more', async () => {
  key('soon', { expiresAt: inDays(5) }); key('later', { expiresAt: inDays(50) }); key('ended', { expiresAt: inDays(-1) }); key('off', { expiresAt: inDays(5), active: false });
  key('n'); key('done', { expiresAt: inDays(5), replacedById: 'n', lastUsedAt: inDays(-2) }); key('used', { expiresAt: inDays(5), replacedById: 'n', lastUsedAt: new Date() }); const at = inDays(5).toISOString().slice(0, 10);
  assert.deepEqual(await endingKeys('ws1', 14), [`Key soon expires ${at}`, `Key used expires ${at} (replaced, still in use)`]);
});
