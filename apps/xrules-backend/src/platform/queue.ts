// Durable work queue on Postgres: FOR UPDATE SKIP LOCKED, retries with backoff, dedupe keys.
// Plus an outbox for webhooks / notifications. Workers run in-process unless XRULES_WORKERS=off.
import os from 'node:os';
import { prisma } from '../config/database.js';
import { safeFetch } from '../utils/safe-fetch.js';

type Handler = (payload: any, job: { id: string; attempts: number; last: boolean }) => Promise<void>;
const handlers = new Map<string, Handler>();
type Lost = (payload: any, message: string, job: { id: string }) => Promise<void>;
const lost = new Map<string, Lost>();
export const STOPPED = 'The server stopped while this was running';
const WORKER_ID = `${os.hostname()}:${process.pid}`;

// lockedAt is written and compared with the clock of the database. runAt is written by Prisma, in UTC: the database session may have another time zone.
/** A long job says it is still alive, so reap() does not hand it to another worker after 10 minutes. */
export async function heartbeat(jobId: string) { await prisma.$executeRawUnsafe(`UPDATE queue_jobs SET "lockedAt" = now() WHERE id = $1`, jobId); }
/** Every minute while a job runs; the answer ends it. */
export function keepAlive(jobId: string) { const t = setInterval(() => { heartbeat(jobId).catch(() => {}); }, 60_000); t.unref?.(); return () => clearInterval(t); }

export function registerHandler(queue: string, h: Handler) { handlers.set(queue, h); }
/** What ends the record a person looks at when a job of this queue is not tried again. */
export function onLost(queue: string, l: Lost) { lost.set(queue, l); }

export async function enqueue(queue: string, payload: any, o: { dedupeKey?: string; runAt?: Date; maxAttempts?: number } = {}) {
  if (o.dedupeKey) {
    const ex = await prisma.queueJob.findUnique({ where: { dedupeKey: o.dedupeKey } });
    if (ex) return ex;
  }
  return prisma.queueJob.create({ data: { queue, payload, dedupeKey: o.dedupeKey, runAt: o.runAt ?? new Date(), maxAttempts: o.maxAttempts ?? 5 } });
}

async function claim(queues: string[], limit: number) {
  if (!queues.length) return [];
  return prisma.$queryRawUnsafe<any[]>(`
    UPDATE queue_jobs SET status = 'RUNNING', "lockedAt" = now(), "lockedBy" = $1, attempts = attempts + 1
    WHERE id IN (
      SELECT id FROM queue_jobs
      WHERE status = 'READY' AND "runAt" <= (now() AT TIME ZONE 'UTC') AND queue = ANY($2::text[])
      ORDER BY "runAt" LIMIT $3 FOR UPDATE SKIP LOCKED)
    RETURNING id, queue, payload, attempts, "maxAttempts"`, WORKER_ID, queues, limit);
}

async function finish(id: string) { await prisma.queueJob.update({ where: { id }, data: { status: 'DONE', doneAt: new Date(), lockedAt: null } }); }
/** Before a run goes on with new jobs: an old one, whose server stopped, must not end the run later. */
export const closeJobs = (queue: string, runId: string) => prisma.queueJob.updateMany({ where: { queue, status: { in: ['READY', 'RUNNING'] }, payload: { path: ['runId'], equals: runId } }, data: { status: 'DONE', doneAt: new Date(), lockedAt: null } });
/** Not tried again. The record people look at is ended first: if that fails, the job stays as it is and is looked at again.
 * said: the words for people; the job itself keeps the whole error. */
export async function giveUp(job: { id: string; queue: string; payload: any }, message: string, said = message) {
  await lost.get(job.queue)?.(job.payload, said, { id: job.id });
  await prisma.queueJob.update({ where: { id: job.id }, data: { status: 'FAILED', lastError: message.slice(0, 2000), lockedAt: null, runAt: new Date() } });
}
async function fail(job: any, err: any) {
  const message = String(err?.message || err);
  if (job.attempts >= job.maxAttempts) return giveUp(job, message, (await import('./served.js')).callerText(err));
  await prisma.queueJob.update({ where: { id: job.id }, data: { status: 'READY', lastError: message.slice(0, 2000), lockedAt: null,
    runAt: new Date(Date.now() + Math.min(60_000 * 2 ** job.attempts, 30 * 60_000)) } });
}

let running = 0;
let stopping = false;
/** A copy being shut down takes no new job (it could be cut off half-way, or run it with the version being replaced). */
export function stopWorkers() { stopping = true; }
const MAX_PARALLEL = Number(process.env.XRULES_WORKER_PARALLEL || 4);

async function tick() {
  if (stopping || running >= MAX_PARALLEL) return;
  const jobs = await claim([...handlers.keys()], MAX_PARALLEL - running);
  for (const j of jobs) {
    running++; const rest = keepAlive(j.id);
    (async () => {
      try { await handlers.get(j.queue)!(j.payload, { id: j.id, attempts: j.attempts, last: j.attempts >= j.maxAttempts }); await finish(j.id); }
      catch (e) { await fail(j, e).catch(x => console.error('[queue]', j.queue, j.id, x?.message || x)); }
      finally { rest(); running--; }
    })();
  }
}

/** Jobs whose worker stopped once more after all their attempts (at least 3: a new version of the server is no fault of the job). */
export async function giveUpDead() {
  const dead = await prisma.$queryRawUnsafe<any[]>(`UPDATE queue_jobs SET "lockedAt" = now() WHERE id IN (SELECT id FROM queue_jobs WHERE status='RUNNING' AND attempts >= GREATEST("maxAttempts", 3)
    AND "lockedAt" < now() - interval '10 minutes' LIMIT 100 FOR UPDATE SKIP LOCKED) RETURNING id, queue, payload`);
  for (const j of dead) await giveUp(j, STOPPED).catch(e => console.error('[queue]', j.queue, j.id, e?.message || e));
}
// jobs stuck RUNNING (worker died) go back to READY after 10 minutes
export async function reap() {
  await prisma.$executeRawUnsafe(`UPDATE queue_jobs SET status='READY', "lockedAt"=NULL WHERE status='RUNNING' AND attempts < GREATEST("maxAttempts", 3) AND "lockedAt" < now() - interval '10 minutes'`);
  await prisma.$executeRawUnsafe(`DELETE FROM queue_jobs WHERE status='DONE' AND "doneAt" < now() - interval '7 days'`);
  // A failed job has no doneAt; runAt was set when it failed for the last time. It stays 90 days, and the newest failure of each queue
  // stays for good: a clean-up never makes the count that monitoring reads say that a queue has no failure.
  await prisma.$executeRawUnsafe(`DELETE FROM queue_jobs WHERE id IN (SELECT q.id FROM queue_jobs q WHERE q.status='FAILED' AND q."runAt" < now() - interval '90 days'
    AND EXISTS (SELECT 1 FROM queue_jobs n WHERE n.queue = q.queue AND n.status='FAILED' AND n."runAt" > q."runAt") LIMIT 1000)`);
}

// ---------------------------------------------------------------- outbox
export async function outbox(kind: string, target: string, payload: any) {
  return prisma.outbox.create({ data: { kind, target, payload } });
}
async function deliverOutbox() {
  const items = await prisma.outbox.findMany({ where: { sentAt: null, nextAt: { lte: new Date() }, attempts: { lt: 10 } }, take: 20 });
  for (const it of items) {
    try {
      if (it.kind === 'webhook') {
        const r = await safeFetch(it.target, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it.payload), signal: AbortSignal.timeout(10_000) },
          it.target === process.env.NIGHTLY_ALERT_URL ? { allow: [new URL(it.target).hostname] } : {});   // the operator's own address
        await r.body?.cancel();
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
      }
      await prisma.outbox.update({ where: { id: it.id }, data: { sentAt: new Date(), attempts: it.attempts + 1 } });
    } catch (e: any) {
      await prisma.outbox.update({ where: { id: it.id }, data: { attempts: it.attempts + 1, lastError: e.message, nextAt: new Date(Date.now() + 30_000 * 2 ** it.attempts) } });
    }
  }
}

export function startWorkers() {
  if (process.env.XRULES_WORKERS === 'off') return;
  setInterval(() => tick().catch(() => {}), 1000);
  setInterval(() => deliverOutbox().catch(() => {}), 5000);
  setInterval(() => { giveUpDead().catch(() => {}).then(reap).catch(() => {}); }, 60_000);
}
