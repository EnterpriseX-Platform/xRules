// npx tsx --test src/__tests__/webhook-deliveries.test.ts
// What is sent to a webhook: written down, tried again from the table, sent again by a person, tested, and cleaned up.
import { after as end, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { db, person, reset } from './fakes.js';
import { CLAIM_MS, KEEP_FAILED, MOST, WAITS_S, after, clean, deliver, lastOf, log, settleDeliveries, startDeliveries, sweep, writeArrived } from '../platform/webhook-deliveries.js';
import * as hooks from '../services/webhooks.service.js';
import { decrypt } from '../services/connections.service.js';
import { prisma } from '../config/database.js';

let hits: { headers: http.IncomingHttpHeaders; body: string }[] = []; let status = 200; let hold: Promise<void> | null = null;
const web = http.createServer((req, res) => { let body = ''; req.on('data', d => { body += d; }); req.on('end', async () => { hits.push({ headers: req.headers, body }); await hold; res.statusCode = status; res.end('no'); }); });
let url = ''; end(() => { web.closeAllConnections(); web.close(); });
before(async () => { await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${(web.address() as any).port}/in?key=topsecret`; });
const quiet = async <T>(f: () => Promise<T>): Promise<T> => { const { warn, error } = console; console.warn = console.error = () => {}; try { return await f(); } finally { console.warn = warn; console.error = error; } };

let admin: any, member: any, hook: any;
const rows = () => db('webhookDelivery');
beforeEach(() => {
  reset(); hits = []; status = 200; admin = person('admin', 'ADMIN'); member = person('mem', 'MEMBER');
  hook = { id: 'h1', workspaceId: 'ws1', name: 'CRM', url, events: ['execute.success'], ruleIds: [], active: true, secret: 's3cret', createdAt: new Date(), updatedAt: new Date() }; db('webhook').push(hook);
});
const hmac = (text: string) => `sha256=${crypto.createHmac('sha256', 's3cret').update(text).digest('hex')}`;
const due = async (ms = 0) => sweep(new Date(Date.now() + ms));

test('a message that arrived is written down without what was in it', async () => {
  await deliver(hook, 'execute.success', { person: 'Ann' }); assert.equal(rows().length, 0, 'written together with others, a second later'); await writeArrived();
  const [r] = rows(); assert.deepEqual([rows().length, r.status, r.attempts, r.statusCode, r.error, r.body, r.nextAt, r.test, r.event], [1, 'SENT', 1, 200, null, null, null, false, 'execute.success']);
  const h = hits[0].headers; const sent = JSON.parse(hits[0].body); assert.deepEqual([sent.event, sent.data, /^evt_/.test(sent.id)], ['execute.success', { person: 'Ann' }, true]);
  // as it always was
  assert.deepEqual([h['x-xrules-event'], h['x-xrules-signature'], h['user-agent']], ['execute.success', hmac(hits[0].body), 'XRules-Webhook/1.0']); assert.match(String(h['x-xrules-delivery']), /^h1:\d{13}$/);
  // and new beside it
  assert.equal(h['x-xrules-delivery-id'], r.id); assert.equal(h['x-xrules-signature-v2'], hmac(`${h['x-xrules-timestamp']}.${hits[0].body}`)); assert.ok(Math.abs(Number(h['x-xrules-timestamp']) - Date.now() / 1000) < 10);
});
test('one that did not arrive waits in the table, encrypted, and the same message is sent again', async () => {
  status = 503; await deliver(hook, 'execute.success', { person: 'Ann' });
  const [r] = rows(); assert.deepEqual([r.status, r.attempts, r.statusCode, r.error], ['WAITING', 1, 503, 'HTTP 503']); assert.ok(!r.body.includes('Ann')); assert.equal(decrypt(r.body), hits[0].body);
  const wait = +r.nextAt - +r.lastAt; assert.ok(wait >= 10_000 && wait < 21_000);
  await due(); assert.equal(hits.length, 1, 'not before its time');
  status = 200; await due(60_000);
  assert.equal(hits.length, 2); assert.equal(hits[1].body, hits[0].body); assert.equal(hits[1].headers['x-xrules-delivery-id'], hits[0].headers['x-xrules-delivery-id']);
  assert.deepEqual([r.status, r.attempts, r.statusCode, r.error, r.body, r.nextAt], ['SENT', 2, 200, null, null, null]);
});
test('it stops after 8 tries, or at once when the receiver does not want the message', async () => {
  const t = (o: any) => ({ ok: false, statusCode: 500, error: 'HTTP 500', ms: 0, at: new Date(), again: true, ...o });
  WAITS_S.forEach((s, i) => { const x = after(t({}), i + 1); assert.equal(x.status, 'WAITING'); assert.ok(+x.nextAt! - +x.lastAt >= s * 1000 && +x.nextAt! - +x.lastAt <= s * 1100); });
  assert.deepEqual([WAITS_S.length, after(t({}), 8).status, after(t({}), 8).nextAt, after(t({ again: false }), 1).status, after(t({}), 1, true).status], [7, 'FAILED', null, 'FAILED', 'FAILED']);
  for (const [code, want] of [[400, 'FAILED'], [410, 'FAILED'], [408, 'WAITING'], [429, 'WAITING'], [500, 'WAITING']] as const) { status = code; db('webhookDelivery').length = 0; await quiet(() => deliver(hook, 'e', {})); assert.deepEqual([rows()[0].status, rows()[0].error], [want, `HTTP ${code}`]); }
});
test('an address that may not be called fails at once, and no reason holds the address', async () => {
  await quiet(() => deliver({ ...hook, url: 'http://169.254.169.254/x?key=topsecret' }, 'e', {})); assert.deepEqual([rows()[0].status, rows()[0].error, rows()[0].statusCode], ['FAILED', 'The address is refused', null]);
  const closed = http.createServer(); await new Promise<void>(ok => closed.listen(0, '127.0.0.1', ok)); const port = (closed.address() as any).port; await new Promise(ok => closed.close(ok));
  await quiet(() => deliver({ ...hook, url: `http://127.0.0.1:${port}/x?key=topsecret` }, 'e', {})); assert.deepEqual([rows()[1].status, rows()[1].error], ['WAITING', 'The connection was refused']);
  assert.ok(!JSON.stringify(rows()).includes('topsecret'));
});
test('two copies send a waiting message once; a claim that ran out is taken over', async () => {
  status = 503; await deliver(hook, 'e', {}); status = 200; const [r] = rows(); const real = prisma.webhookDelivery.updateMany;
  // the other copy claims it between the look and the claim of this one
  (prisma.webhookDelivery as any).updateMany = async (a: any) => { (prisma.webhookDelivery as any).updateMany = real; r.nextAt = new Date(Date.now() + CLAIM_MS); return real.call(prisma.webhookDelivery, a); };
  await due(60_000); assert.equal(hits.length, 1); assert.equal(r.status, 'WAITING');
  await due(CLAIM_MS + 60_000); assert.equal(hits.length, 2); assert.equal(r.status, 'SENT');
});
test('a webhook that is off is not told any more', async () => {
  status = 503; await deliver(hook, 'e', {}); hook.active = false; await due(60_000);
  assert.deepEqual([hits.length, rows()[0].status, rows()[0].error, rows()[0].nextAt], [1, 'FAILED', 'The webhook was turned off', null]);
});
test('a database that is away: the message is sent all the same', async () => {
  const real = prisma.webhookDelivery.create; (prisma.webhookDelivery as any).create = async () => { throw new Error('away'); };
  try { status = 503; await quiet(() => deliver(hook, 'e', {})); } finally { (prisma.webhookDelivery as any).create = real; }
  assert.deepEqual([hits.length, rows().length], [1, 0]);
});
test('one deleted webhook does not lose the records of the others', async () => {
  const real = prisma.webhookDelivery.createMany; (prisma.webhookDelivery as any).createMany = async () => { throw Object.assign(new Error('no such webhook'), { code: 'P2003' }); };
  try { await deliver(hook, 'e', {}); await writeArrived(); } finally { (prisma.webhookDelivery as any).createMany = real; }
  assert.equal(rows().length, 1);
});
test('a test: sent once, whether the webhook is on or off, and kept apart', async () => {
  hook.active = false; const d = await hooks.test('h1', admin); assert.deepEqual([d.event, d.test, d.status, d.statusCode], ['test', true, 'SENT', 200]); assert.equal(JSON.parse(hits[0].body).event, 'test');
  status = 500; const f = await hooks.test('h1', admin); assert.deepEqual([f.status, f.error, f.nextAt], ['FAILED', 'HTTP 500', null]); assert.deepEqual(rows().map(r => r.body), [null, null]);
  assert.equal(await lastOf('h1'), null, 'a test says nothing about the events'); assert.deepEqual(db('auditLog').map(a => a.action), ['webhook.test', 'webhook.test']); assert.ok(!JSON.stringify(db('auditLog')).includes('topsecret'));
  await assert.rejects(hooks.resend('h1', f.id, admin), /new test/);
});
test('sending again: the same message once more, by hand', async () => {
  status = 400; await quiet(() => deliver(hook, 'e', { a: 1 })); const id = rows()[0].id; const again = () => hooks.resend('h1', id, admin);
  hook.active = false; await assert.rejects(again(), /Turn the webhook on/); hook.active = true;
  status = 503; const f = await again(); assert.deepEqual([f.status, f.attempts, f.nextAt], ['FAILED', 2, null], 'no more tries by itself');
  status = 200; const both = await Promise.allSettled([again(), again()]); assert.deepEqual(both.map(x => x.status).sort(), ['fulfilled', 'rejected']); assert.equal(hits.length, 3); assert.equal(hits[2].body, hits[0].body);
  await assert.rejects(again(), /not kept any more/); await assert.rejects(hooks.resend('h1', 'nope', admin), /not found/i);
  db('webhook').push({ ...hook, id: 'h2' }); await assert.rejects(hooks.resend('h2', id, admin), /not found/i, 'a delivery of another webhook');
});
test('one that waits keeps its later tries when it is sent again too early', async () => {
  status = 503; await deliver(hook, 'e', {}); const [r] = rows(); await assert.rejects(hooks.resend('h1', r.id, admin), /being sent/, 'the next try is seconds away');
  r.nextAt = new Date(Date.now() + 3_600_000); r.attempts = 5; const d = await hooks.resend('h1', r.id, admin); assert.deepEqual([d.status, d.attempts], ['WAITING', 6]);
});
test('the list and the log: for the people who manage the webhook, and never the message', async () => {
  status = 503; await deliver(hook, 'e', { person: 'Ann' });
  const d = await hooks.deliveryLog('h1', admin); assert.equal(d.length, 1); assert.ok(!('body' in d[0])); assert.equal(d[0].error, 'HTTP 503');
  assert.deepEqual(await log('h1', new Date(0).toISOString()), []); await assert.rejects(log('h1', 'yesterday'), /before must be a time/);
  for (const f of [hooks.deliveryLog('h1', member), hooks.test('h1', member), hooks.resend('h1', d[0].id, member)]) await assert.rejects(f, /permission|denied|right/i);
  for (const f of [hooks.deliveryLog('none', admin), hooks.test('none', admin)]) await assert.rejects(f, /not found/i);
  const [w]: any = await hooks.list('ws1', member); assert.deepEqual([w.lastDelivery.status, w.lastDelivery.statusCode], ['WAITING', 503]);
});
test('old rows go: 7 days for what arrived, 30 for the rest', async () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000);
  rows().push({ id: 'a', status: 'SENT', createdAt: ago(8) }, { id: 'b', status: 'SENT', createdAt: ago(6) }, { id: 'c', status: 'FAILED', createdAt: ago(29) }, { id: 'd', status: 'FAILED', createdAt: ago(31) });
  await clean(); assert.deepEqual(rows().map(r => r.id), ['b', 'c']);
});
test('a receiver that is away for long does not fill the table: the message is still sent once', async () => {
  const far = { ...hook, id: 'far' }; db('webhook').push(far); const old = new Date(Date.now() - 60_000);
  for (let i = 0; i < MOST - 1; i++) rows().push({ id: `w${i}`, webhookId: 'far', status: 'WAITING', test: false, createdAt: old, nextAt: new Date(Date.now() + 3_600_000) });
  status = 503; await deliver(far, 'e', {}); assert.equal(rows().length, MOST); await quiet(() => deliver(far, 'e', {})); assert.deepEqual([rows().length, hits.length], [MOST, 2]);
  await deliver(hook, 'e', {}); assert.equal(rows().length, MOST + 1, 'another webhook has its own room'); status = 200; await deliver(far, 'e', {}); await writeArrived(); assert.equal(rows().length, MOST + 2, 'what arrives is written down');
});
test('of those that failed the newest stay', async () => {
  const now = Date.now(); for (let i = 0; i < KEEP_FAILED + 3; i++) rows().push({ id: `f${i}`, webhookId: 'h1', status: 'FAILED', test: false, createdAt: new Date(now - i * 1000) });
  rows().push({ id: 'w', webhookId: 'h1', status: 'WAITING', test: false, createdAt: new Date(now - 9e6) });
  await clean(); assert.equal(rows().length, KEEP_FAILED + 1); assert.deepEqual([rows().some(r => r.id === `f${KEEP_FAILED - 1}`), rows().some(r => r.id === `f${KEEP_FAILED}`), rows().some(r => r.id === 'w')], [true, false, true]);
});
test('a copy that stops writes down what it sent', async () => {
  startDeliveries(); void deliver(hook, 'e', {}); await settleDeliveries(); assert.deepEqual(rows().map(r => r.status), ['SENT']);
});
test('a copy that stops waits for a later try too, so that no other copy sends it once more', async () => {
  startDeliveries(); status = 503; await deliver(hook, 'e', {}); status = 200; let answer = () => {}; hold = new Promise<void>(ok => { answer = ok; });
  try {
    const swept = due(60_000); for (let i = 0; hits.length < 2 && i < 400; i++) await new Promise(r => setTimeout(r, 5));
    assert.equal(hits.length, 2);
    const stopped = settleDeliveries(); setTimeout(answer, 20); await stopped; assert.deepEqual([rows()[0].status, rows()[0].attempts], ['SENT', 2]); await swept;
  } finally { answer(); hold = null; }
});
