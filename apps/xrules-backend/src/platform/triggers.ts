// Triggers: flows (kind TRIGGER) that start on a schedule, a webhook, or by hand; and Data Set
// syncs (kind DATA). The scheduler only enqueues — workers run — so a crash never loses a run
// and the dedupe key stops the same minute running twice.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { cronMatches } from '../data/cron.js';
import { runDataFlow } from '../data/dataflow.service.js';
import { enqueue, onLost, registerHandler, outbox, STOPPED } from './queue.js';
import { runArtifact } from './runner.js';

export function triggerConfig(flow: any): { type: string; cron?: string; events?: string[]; enabled?: boolean; secret?: string } {
  const start = (flow.graph?.nodes || []).find((n: any) => String(n.type).toLowerCase() === 'trigger');
  return { ...(flow.schedule || {}), ...(start?.data || {}) };
}

export async function runTrigger(flowId: string, reason: string, payload: any = {}, queued?: string) {
  const flow = await prisma.flow.findUnique({ where: { id: flowId } });
  if (!flow) throw new Error('Flow not found');
  if (flow.kind === 'DATA') return runDataFlow(flowId, { trigger: reason, queued });
  const r = await runArtifact(flow.projectId, flow.id, { trigger: { reason, at: new Date().toISOString() }, body: payload }, { record: { targetType: 'trigger' } });
  await prisma.flow.update({ where: { id: flowId }, data: { lastRunAt: new Date() } });
  if (r.error) {
    const cfg = triggerConfig(flow) as any;
    if (cfg.notifyUrl) await outbox('webhook', cfg.notifyUrl, { event: 'trigger.failed', flow: flow.slug, error: r.error, executionId: r.executionId });
    throw new Error(r.error);
  }
  return r;
}

/** A sync that a stopped server left open. */
const endSync = (queued: string) => prisma.job.updateMany({ where: { correlationId: queued, state: 'RUNNING' }, data: { state: 'ERROR', statusCode: 'JOB_ERROR', error: STOPPED, finishedAt: new Date() } });
registerHandler('trigger.run', async (p, job) => { if (job.attempts > 1) await endSync(job.id); await runTrigger(p.flowId, p.reason, p.payload, job.id); });
onLost('trigger.run', async (p, message, job) => {
  await endSync(job.id); if (message !== STOPPED) return;   // a run that ended with an error was told by runTrigger
  const flow = await prisma.flow.findUnique({ where: { id: p.flowId } }); const url = flow && (triggerConfig(flow) as any).notifyUrl;
  if (url) await outbox('webhook', url, { event: 'trigger.failed', flow: flow.slug, error: message });
});

let leader = false;
/** One scheduler per cluster: Postgres advisory lock; other replicas stay idle and take over if it dies. */
export function startTriggerScheduler() {
  if (process.env.XRULES_SCHEDULER === 'off') return;
  const tick = async () => {
    if (!leader) {
      const r = await prisma.$queryRawUnsafe<any[]>(`SELECT pg_try_advisory_lock(7710013) AS ok`);
      leader = !!r[0]?.ok; if (!leader) return;
    }
    const now = new Date(); const minute = now.toISOString().slice(0, 16);
    const { scheduleNightly } = await import('./testing.js'); await scheduleNightly(now);
    const { scheduleAlerts } = await import('./monitor.js'); await scheduleAlerts(now);
    const flows = await prisma.flow.findMany({ where: { kind: { in: ['TRIGGER', 'DATA'] }, status: 'PUBLISHED' } });
    for (const f of flows) {
      const c = triggerConfig(f);
      if (!c.cron || c.enabled === false || !cronMatches(c.cron, now)) continue;
      await enqueue('trigger.run', { flowId: f.id, reason: 'schedule' }, { dedupeKey: `trigger:${f.id}:${minute}` });
    }
  };
  setTimeout(() => { tick().catch(() => {}); setInterval(() => tick().catch(() => {}), 60_000); }, 60_000 - (Date.now() % 60_000) + 1000);
}

const digest = (v: unknown) => crypto.createHash('sha256').update(String(v)).digest();

/** Webhook trigger: POST /hooks/{organization}/{flowSlug} with X-Hook-Token equal to the trigger's secret.
 *  Without the organization (the address of earlier versions) it answers only while one published trigger of the
 *  whole installation has that slug. */
export async function webhook(slug: string, token: string | undefined, body: any, organization?: string) {
  const flows = await prisma.flow.findMany({ where: { slug, kind: 'TRIGGER', status: 'PUBLISHED', ...(organization === undefined ? {} : { project: { workspace: { slug: organization } } }) } });
  if (!flows.length || (organization === undefined && flows.length > 1)) return { status: 404 };
  const sent = typeof token === 'string' && token ? digest(token) : null;
  const hits = flows.filter(f => { const c = triggerConfig(f); return c.type === 'webhook' && c.secret && sent && crypto.timingSafeEqual(digest(c.secret), sent); });
  if (!hits.length) return { status: 401 };
  if (hits.length > 1) return { status: 409 };                 // two projects of the organization: same slug, same secret
  const job = await enqueue('trigger.run', { flowId: hits[0].id, reason: 'webhook', payload: body });
  return { status: 202, jobId: job.id };
}
