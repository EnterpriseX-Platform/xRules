// What was sent to each webhook, and what is still to be sent. The first try goes out at once, in the copy where the event
// happened, and is written down after it: a database that is slow or away keeps nobody from being told. What was not received
// waits in the table, so the later tries survive a restart; the copy that runs the background work sends them, and each is
// claimed first, so two copies never send the same one. The message can hold a decision about a person: it is kept, encrypted,
// only while it was not received, and no page shows it.
import crypto from 'node:crypto';
import { isMainThread } from 'node:worker_threads';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { cuid } from '../utils/cuid.js';
import { isRefused, safeFetch } from '../utils/safe-fetch.js';

const LIMIT_MS = Number(process.env.WEBHOOK_DELIVERY_TIMEOUT_MS) || 10_000;
/** Seconds from a try that failed to the next one: 8 tries over about 21 hours. */
export const WAITS_S = [10, 60, 300, 1800, 7200, 21_600, 43_200];
/** For how long a try belongs to the copy that claimed it; after that another one takes it over. */
export const CLAIM_MS = Math.max(120_000, LIMIT_MS + 60_000);
const DAY = 86_400_000;
/** The shortest time an organization can keep decisions (retention.ts), so no message is kept longer than the decision in it. */
const KEEP_DAYS = 30;
const KEEP_SENT_DAYS = 7;
/** A receiver that is away for hours at one message per decision would fill the disk: at most so many of a webhook wait, and as many that
 *  failed are kept. Of those that failed the newest KEEP_FAILED stay, so there is room for the next ones. */
export const MOST = 10_000;
export const KEEP_FAILED = 5000;

export interface Hook { id: string; url: string; secret: string }
const cipher = () => import('../services/connections.service.js');

// ---------------------------------------------------------------- one try
export interface Try { ok: boolean; statusCode: number | null; error: string | null; ms: number; at: Date; /** another try may help */ again: boolean }

/** Why nothing arrived, in words that hold no address: an address can carry a secret. */
function why(e: any): string {
  const code = String(e?.code || e?.cause?.code || '');
  if (isRefused(e)) return 'The address is refused';
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError' || code === 'ETIMEDOUT') return `No answer in ${Math.round(LIMIT_MS / 1000)} seconds`;
  if (e instanceof ValidationError) return 'The address was not found';
  if (code === 'ECONNREFUSED') return 'The connection was refused';
  if (code === 'ECONNRESET' || code === 'EPIPE') return 'The connection was closed';
  if (/CERT|SIGNATURE|TLS|SSL/.test(code)) return 'The certificate is not trusted';
  return 'It could not be sent';
}

/**
 * Sends one message once. The headers of before keep their names and values; new beside them: the id of the delivery, the same on every
 * try, the time of this try, and a signature over that time and the body, by which a receiver can refuse an old message sent again.
 */
export async function post(hook: Hook, event: string, id: string, body: string): Promise<Try> {
  const at = new Date(); const time = String(Math.floor(+at / 1000));
  const sign = (text: string) => `sha256=${crypto.createHmac('sha256', hook.secret).update(text).digest('hex')}`;
  const done = (o: Omit<Try, 'ms' | 'at'>): Try => ({ ...o, ms: Date.now() - +at, at });
  try {
    const res = await safeFetch(hook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-XRules-Event': event,
        'X-XRules-Signature': sign(body),
        'X-XRules-Delivery': `${hook.id}:${+at}`,
        'X-XRules-Delivery-Id': id,
        'X-XRules-Timestamp': time,
        'X-XRules-Signature-V2': sign(`${time}.${body}`),
        'User-Agent': 'XRules-Webhook/1.0',
      },
      body,
      signal: AbortSignal.timeout(LIMIT_MS),
    });
    await res.body?.cancel().catch(() => {});
    if (res.ok) return done({ ok: true, statusCode: res.status, error: null, again: false });
    // the receiver does not want this one: the same message again gets the same answer
    const final = res.status >= 400 && res.status < 500 && ![408, 425, 429].includes(res.status);
    if (final) console.warn(`[webhook] ${hook.id}: HTTP ${res.status}; not retrying`);
    return done({ ok: false, statusCode: res.status, error: `HTTP ${res.status}`, again: !final });
  } catch (e: any) {
    const refused = isRefused(e);
    if (refused) console.warn(`[webhook] ${hook.id}: ${e.message}; not retrying`);
    return done({ ok: false, statusCode: null, error: why(e), again: !refused });
  }
}

/** What a try leaves in the row. attempts: with this one. last: no other follows by itself. */
export function after(t: Try, attempts: number, last = false) {
  const wait = !t.ok && t.again && !last ? WAITS_S[attempts - 1] : undefined;
  return {
    status: t.ok ? 'SENT' : wait ? 'WAITING' : 'FAILED', attempts, statusCode: t.statusCode, error: t.error, ms: t.ms, lastAt: t.at,
    nextAt: wait ? new Date(+t.at + t.ms + wait * 1000 * (1 + Math.random() / 10)) : null,
    ...(t.ok && { body: null }),
  };
}

// ---------------------------------------------------------------- the first try
const underWay = new Set<Promise<unknown>>();
/** Counted until it is written down, so that a copy being shut down waits for it. */
function sending<T>(p: Promise<T>): Promise<T> { underWay.add(p); const over = () => { underWay.delete(p); }; void p.then(over, over); return p; }
const counted = new Map<string, { at: number; there: Promise<number>; more: number; told: boolean }>();
/** Is there room for one more message of this webhook? Counted twice a minute, so that a try that failed does not cost a count of its own. */
async function room(webhookId: string, status: string): Promise<boolean> {
  const key = `${webhookId} ${status}`; let c = counted.get(key);
  if (!c || Date.now() - c.at > 30_000) {
    counted.set(key, c = { at: Date.now(), there: prisma.webhookDelivery.count({ where: { webhookId, status, test: false }, take: MOST }), more: 0, told: false });
    c.there.catch(() => counted.delete(key));
  }
  if ((await c.there) + c.more < MOST) { c.more++; return true; }
  if (!c.told) { c.told = true; console.warn(`[webhook] ${webhookId}: ${MOST} messages are ${status} already; more that do not arrive are not kept`); }
  return false;
}
/** Sends an event to one webhook now and writes down how it went. Never throws. */
export function deliver(hook: Hook, event: string, payload: any): Promise<void> {
  return sending((async () => {
    const id = cuid();
    const body = JSON.stringify({ id: 'evt_' + crypto.randomBytes(8).toString('hex'), event, timestamp: new Date().toISOString(), data: payload });
    const t = await post(hook, event, id, body);
    const row = { id, webhookId: hook.id, event, test: false, createdAt: t.at, ...after(t, 1) };
    if (t.ok) return received(row);
    if (!(await room(hook.id, row.status))) return;
    await prisma.webhookDelivery.create({ data: { ...row, body: (await cipher()).encrypt(body) } });
  })().catch(e => console.error('[webhook]', hook.id, event, 'not written down:', e?.message || e)));
}

// Messages that arrived are most of them, one per decision where a webhook asks for that. They are written together once a second,
// so that a decision does not cost a write of its own.
let arrived: Prisma.WebhookDeliveryCreateManyInput[] = []; let timer: NodeJS.Timeout | null = null;
async function received(row: Prisma.WebhookDeliveryCreateManyInput) {
  arrived.push(row);
  if (!isMainThread) return writeArrived();                                    // a worker may end before the second is over
  if (!timer) { timer = setTimeout(() => { writeArrived().catch(() => {}); }, 1000); timer.unref?.(); }
}
export async function writeArrived() {
  if (timer) clearTimeout(timer); timer = null;
  const rows = arrived; arrived = [];
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500);
    try { await prisma.webhookDelivery.createMany({ data: part }); }
    catch (e: any) {
      // one of the webhooks was deleted meanwhile: the rows of the others still count
      if (e?.code !== 'P2003') { console.error(`[webhook] ${rows.length - i} deliveries not written down:`, e?.message || e); return; }
      for (const row of part) await prisma.webhookDelivery.create({ data: row }).catch(() => {});
    }
  }
}
/** Before this copy stops: what is being sent ends, and what arrived is written down. */
export async function settleDeliveries() { stopDeliveries(); await Promise.allSettled([...underWay]); await writeArrived(); }

// ---------------------------------------------------------------- the tries after it
type Waiting = { id: string; event: string; body: string | null; status: string; attempts: number; nextAt: Date | null };
/** Takes a row for this copy; false when somebody else has it. Until the claim ends nobody sends it, after that the sweep does. */
async function claim(d: Waiting, until: Date): Promise<boolean> {
  return (await prisma.webhookDelivery.updateMany({ where: { id: d.id, status: d.status, attempts: d.attempts, nextAt: d.nextAt }, data: { status: 'WAITING', nextAt: until } })).count === 1;
}
/** Sends a claimed row and writes down how it went, unless the claim ran out and another copy has it now. */
const again = (hook: Hook, d: Waiting, until: Date, last: boolean) => sending(resend(hook, d, until, last));
async function resend(hook: Hook, d: Waiting, until: Date, last: boolean) {
  let body: string | null = null; try { body = d.body && (await cipher()).decrypt(d.body); } catch { /* another key on this server */ }
  const t: Try = body ? await post(hook, d.event, d.id, body) : { ok: false, statusCode: null, error: 'The stored message cannot be read on this server', ms: 0, at: new Date(), again: false };
  const data = after(t, d.attempts + (body ? 1 : 0), last);
  await prisma.webhookDelivery.updateMany({ where: { id: d.id, nextAt: until }, data });
  return data;
}

const AT_ONCE = 10, WEBHOOKS = 50, SWEEP_MS = 20_000;
let busy = false;
/** Sends what is due. Webhook by webhook, so that one receiver that is away does not keep the messages of the others waiting. */
export async function sweep(now = new Date()): Promise<void> {
  if (busy) return; busy = true;
  try {
    const due = { status: 'WAITING', nextAt: { lte: now } }; const stop = Date.now() + SWEEP_MS;
    const hooks = await prisma.webhook.findMany({ where: { deliveries: { some: due } }, take: WEBHOOKS });
    await Promise.all(hooks.map(async hook => {
      // a receiver that is back gets all of them; one that is not gets a few, and the rest with the next sweep
      for (let well = true; well && !stopping && Date.now() < stop;) {
        const rows = await prisma.webhookDelivery.findMany({ where: { ...due, webhookId: hook.id }, orderBy: { nextAt: 'asc' }, take: AT_ONCE });
        if (!rows.length) return;
        const went = await Promise.all(rows.map(async d => {
          const until = new Date(+now + CLAIM_MS); if (!(await claim(d, until))) return false;
          if (hook.active) return (await again(hook, d, until, false)).status === 'SENT';
          await prisma.webhookDelivery.updateMany({ where: { id: d.id, nextAt: until }, data: { status: 'FAILED', error: 'The webhook was turned off', nextAt: null } }); return true;
        }));
        well = went.every(Boolean);
      }
    }));
  } finally { busy = false; }
}
export async function clean(now = new Date()) {
  const before = (days: number) => ({ lt: new Date(+now - days * DAY) });
  await prisma.webhookDelivery.deleteMany({ where: { createdAt: before(KEEP_DAYS) } });
  await prisma.webhookDelivery.deleteMany({ where: { createdAt: before(KEEP_SENT_DAYS), status: 'SENT' } });
  for (const { id } of await prisma.webhook.findMany({ where: { deliveries: { some: { status: 'FAILED' } } }, select: { id: true } })) {
    const failed = { webhookId: id, status: 'FAILED', test: false };
    const newest = await prisma.webhookDelivery.findMany({ where: failed, orderBy: { createdAt: 'desc' }, take: KEEP_FAILED, select: { createdAt: true } });
    if (newest.length === KEEP_FAILED) await prisma.webhookDelivery.deleteMany({ where: { ...failed, createdAt: { lt: newest[KEEP_FAILED - 1].createdAt } } });
  }
}

let stopping = false; let timers: NodeJS.Timeout[] = [];
export function startDeliveries() {
  if (timers.length) return; stopping = false;
  const every = (ms: number, what: () => Promise<unknown>) => { const t = setInterval(() => { what().catch(e => console.error('[webhook]', e?.message || e)); }, ms); t.unref?.(); return t; };
  timers = [every(5000, () => sweep()), every(3_600_000, () => clean())];
}
/** A copy being shut down starts no other try. */
export function stopDeliveries() { stopping = true; timers.forEach(clearInterval); timers = []; }

// ---------------------------------------------------------------- for the people who manage the webhook (services/webhooks.service.ts asks who may)
const SHOWN = { id: true, event: true, test: true, status: true, attempts: true, statusCode: true, error: true, ms: true, nextAt: true, lastAt: true, createdAt: true } as const;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const view = (d: any) => ({ id: d.id, event: d.event, test: d.test, status: d.status, attempts: d.attempts, statusCode: d.statusCode ?? null, error: d.error ?? null, ms: d.ms ?? null, nextAt: iso(d.nextAt), lastAt: iso(d.lastAt), createdAt: iso(d.createdAt) });
export type Delivery = ReturnType<typeof view>;

/** The newest 50 of a webhook, or the 50 before a time. Never the message. */
export async function log(webhookId: string, before?: unknown): Promise<Delivery[]> {
  const at = before === undefined || before === '' ? null : new Date(String(before));
  if (at && isNaN(+at)) throw new ValidationError('before must be a time, for example 2026-12-24T08:00:00Z');
  return (await prisma.webhookDelivery.findMany({ where: { webhookId, ...(at && { createdAt: { lt: at } }) }, orderBy: { createdAt: 'desc' }, take: 50, select: SHOWN })).map(view);
}
/** How the last one went, for a list of webhooks. A log that cannot be read does not keep the list from being shown. */
export async function lastOf(webhookId: string) {
  const d = await prisma.webhookDelivery.findFirst({ where: { webhookId, test: false }, orderBy: { createdAt: 'desc' }, select: SHOWN }).catch(() => null);
  return d && { status: d.status, statusCode: d.statusCode ?? null, at: iso(d.lastAt ?? d.createdAt) };
}
/** One message that says it is a test, once, whether or not the webhook is on. */
export async function sendTest(hook: Hook): Promise<Delivery> {
  const id = cuid(); const body = JSON.stringify({ id: 'evt_' + crypto.randomBytes(8).toString('hex'), event: 'test', timestamp: new Date().toISOString(), data: { message: 'Test delivery' } });
  const t = await post(hook, 'test', id, body);
  const row = { id, webhookId: hook.id, event: 'test', test: true, createdAt: t.at, ...after(t, 1, true), body: null };
  await prisma.webhookDelivery.create({ data: row }).catch(e => console.error('[webhook]', hook.id, 'test not written down:', e?.message || e));
  return view(row);
}
/** Sends one again now: the same id and the same message, to the address the webhook has today. */
export async function sendAgain(hook: Hook & { active: boolean }, id: string): Promise<Delivery> {
  const d = await prisma.webhookDelivery.findFirst({ where: { id, webhookId: hook.id } });
  if (!d) throw new NotFoundError('Delivery');
  if (d.test) throw new ValidationError('Send a new test instead');
  if (d.status === 'SENT') throw new ValidationError('It was received, so the message is not kept any more');
  if (!hook.active) throw new ValidationError('Turn the webhook on first');
  const taken = () => new AppError('CONFLICT', 'It is being sent right now, or is about to be', 409);
  if (d.status === 'WAITING' && d.nextAt && +d.nextAt < Date.now() + CLAIM_MS) throw taken();
  const until = new Date(Date.now() + CLAIM_MS); if (!(await claim(d, until))) throw taken();
  // one that still waits for its next try goes on waiting when this one fails
  return view({ ...d, ...(await again(hook, d, until, d.status === 'FAILED')) });
}
