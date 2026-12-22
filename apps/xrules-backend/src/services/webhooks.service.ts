// Webhook CRUD + dispatcher with HMAC-SHA256 signing and exponential retry.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertWorkspaceAccess } from './_access.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertOutbound, isRefused, safeFetch } from '../utils/safe-fetch.js';
import { rehearsing } from '../platform/reach-out.js';

const RETRY_DELAYS_MS = [1_000, 5_000, 30_000, 5 * 60_000, 30 * 60_000]; // 5 attempts: 1s, 5s, 30s, 5m, 30m
const DELIVERY_TIMEOUT = Number(process.env.WEBHOOK_DELIVERY_TIMEOUT_MS || 10_000);

const fmt = (w: any, includeSecret = false) => ({
  id: w.id, name: w.name, url: w.url, events: w.events,
  active: w.active, ruleIds: w.ruleIds || [],
  workspaceId: w.workspaceId,
  createdAt: w.createdAt.toISOString(), updatedAt: w.updatedAt.toISOString(),
  // Secret returned only on creation (then never again).
  secret: includeSecret ? w.secret : undefined,
});

export async function list(workspaceId: string, user: AuthUser, projectIdOrSlug?: string, q: Record<string, any> = {}) {
  await assertWorkspaceAccess(workspaceId, user);
  let where: any = { workspaceId };
  // seen from a project: webhooks on that project's rules, plus tenant-wide ones (no rule list)
  if (projectIdOrSlug && projectIdOrSlug !== '_all') {
    const [pid] = await (await import('../platform/scope.js')).projectScope(projectIdOrSlug, user);
    const all = await prisma.webhook.findMany({ where: { workspaceId }, select: { ruleIds: true } });
    const mine = (await prisma.rule.findMany({ where: { projectId: pid, id: { in: all.flatMap(w => w.ruleIds) } }, select: { id: true } })).map(r => r.id);
    where = { workspaceId, OR: [{ ruleIds: { isEmpty: true } }, { ruleIds: { hasSome: mine } }] };
  }
  const LQ = await import('../platform/listquery.js');
  if (LQ.wantsEnvelope(q)) { const r = await LQ.runList<any>(prisma.webhook, LQ.parseList(LQ.SPECS.webhooks, q, where)); return { ...r, items: r.items.map(w => fmt(w)) }; }
  const rows = await prisma.webhook.findMany({ where, orderBy: { createdAt: 'desc' } });
  return rows.map(w => fmt(w));
}

/**
 * Who may change a webhook: an administrator of the organization, or a team with the integration right in the project of every
 * rule it listens to. A webhook without rules hears the whole organization, so that stays with the administrator.
 */
async function assertManage(workspaceId: string, ruleIds: string[] | undefined, user: AuthUser) {
  const refused = await assertWorkspaceAccess(workspaceId, user, 'admin').then(() => null, e => e);
  if (!refused) return;
  if (!ruleIds?.length) throw refused;
  const rules = await prisma.rule.findMany({ where: { id: { in: ruleIds }, project: { workspaceId } }, select: { id: true, projectId: true } });
  if (rules.length !== new Set(ruleIds).size) throw new NotFoundError('Rule');
  const { assertRight } = await import('../platform/teams.js');
  for (const pid of new Set(rules.map(r => r.projectId))) await assertRight(pid, user, 'integration', 'edit');
}

/**
 * One entry in every project whose rules the webhook listens to (or did, `was`), so their audit trails show it; one of the whole
 * organization, like its other settings, where it hears every rule. The address can carry a secret: only its host is kept.
 */
async function log(w: any, user: AuthUser, action: string, meta: any = {}, was?: string[]) {
  const gov = await import('./governance.service.js'); const lists: string[][] = [w.ruleIds || [], ...(was ? [was] : [])];
  let host = ''; try { host = new URL(w.url).host; } catch { /* an address of before the check */ }
  const about = { name: w.name, host, events: w.events, active: w.active, ...meta };
  const rules = lists.every(l => l.length) ? await prisma.rule.findMany({ where: { id: { in: lists.flat() } }, select: { projectId: true, name: true } }) : [];
  for (const pid of new Set(rules.map(r => r.projectId))) await gov.audit(pid, user, action, 'webhook', w.id, { ...about, rules: rules.filter(r => r.projectId === pid).map(r => r.name) });
  if (rules.length) return;
  const teams = await (await import('./access.service.js')).teamNames(w.workspaceId, user);
  await gov.auditWorkspace(w.workspaceId, user.userId, action, w.id, { ...about, ...(teams.length && { teams }) });
}

export async function create(
  data: { workspaceId: string; name: string; url: string; events: string[]; ruleIds?: string[] },
  user: AuthUser,
) {
  if (!data.workspaceId || !data.name || !data.url || !data.events?.length) {
    throw new ValidationError('workspaceId, name, url, events required');
  }
  await assertManage(data.workspaceId, data.ruleIds, user);
  await assertOutbound(data.url, { unknownOk: true });
  const secret = 'whsec_' + crypto.randomBytes(24).toString('base64url');
  const w = await prisma.webhook.create({
    data: {
      name: data.name, url: data.url, events: data.events, secret,
      ruleIds: data.ruleIds || [], active: true,
      workspaceId: data.workspaceId,
    },
  });
  await log(w, user, 'webhook.create');
  return fmt(w, true); // include secret one time
}

export async function update(id: string, data: any, user: AuthUser) {
  const w = await prisma.webhook.findUnique({ where: { id } });
  if (!w) throw new NotFoundError('Webhook');
  await assertManage(w.workspaceId, w.ruleIds, user);
  if (data.ruleIds !== undefined) await assertManage(w.workspaceId, data.ruleIds, user);   // the rules it will listen to as well
  if (data.url !== undefined && data.url !== w.url) await assertOutbound(data.url, { unknownOk: true });
  const u: any = {};
  for (const k of ['name', 'url', 'events', 'active', 'ruleIds']) if (data[k] !== undefined) u[k] = data[k];
  const fields = Object.keys(u).filter(k => JSON.stringify((w as any)[k] ?? null) !== JSON.stringify(u[k] ?? null)); const was = w.ruleIds;
  const now = await prisma.webhook.update({ where: { id }, data: u });
  if (fields.length) await log(now, user, 'webhook.update', { fields }, was);
  return fmt(now);
}

export async function remove(id: string, user: AuthUser) {
  const w = await prisma.webhook.findUnique({ where: { id } });
  if (!w) throw new NotFoundError('Webhook');
  await assertManage(w.workspaceId, w.ruleIds, user);
  await prisma.webhook.delete({ where: { id } });
  await log(w, user, 'webhook.delete');
}

// Dispatcher: send an event to all matching webhooks. Fire-and-forget.
// Caller should NOT await this — it spawns background tasks.
export function dispatch(event: string, payload: any, opts: { workspaceId: string; ruleId?: string }) {
  if (rehearsing()) return;                                                    // a simulation decided nothing that anybody should hear of
  setImmediate(async () => {
    try {
      const hooks = await prisma.webhook.findMany({
        where: { workspaceId: opts.workspaceId, active: true, events: { has: event } },
      });
      for (const hook of hooks) {
        // limited to rules: an event that names no rule is not for this one
        if (hook.ruleIds.length && !(opts.ruleId && hook.ruleIds.includes(opts.ruleId))) continue;
        deliverWithRetry(hook, event, payload).catch(e => console.error('[webhook]', e));
      }
    } catch (e) {
      console.error('[webhook dispatcher]', e);
    }
  });
}

async function deliverWithRetry(hook: any, event: string, payload: any) {
  const body = JSON.stringify({
    id: 'evt_' + crypto.randomBytes(8).toString('hex'),
    event,
    timestamp: new Date().toISOString(),
    data: payload,
  });
  const signature = signHmac(hook.secret, body);

  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt++) {
    try {
      const ctrl = new AbortController();
      const tmr = setTimeout(() => ctrl.abort(), DELIVERY_TIMEOUT);
      const res = await safeFetch(hook.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-XRules-Event': event,
          'X-XRules-Signature': `sha256=${signature}`,
          'X-XRules-Delivery': hook.id + ':' + Date.now(),
          'User-Agent': 'XRules-Webhook/1.0',
        },
        body,
        signal: ctrl.signal,
      });
      clearTimeout(tmr);
      await res.body?.cancel();
      if (res.ok) return;
      // Treat 4xx other than 408/429 as terminal — don't retry validation errors.
      if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        console.warn(`[webhook] ${hook.url} returned ${res.status}; not retrying`);
        return;
      }
      throw new Error(`HTTP ${res.status}`);
    } catch (e: any) {
      if (isRefused(e)) { console.warn(`[webhook] ${hook.id}: ${e.message}; not retrying`); return; }
      if (attempt === RETRY_DELAYS_MS.length - 1) {
        console.error(`[webhook] ${hook.url} failed after ${RETRY_DELAYS_MS.length} attempts: ${e.message}`);
        return;
      }
      await new Promise(r => setTimeout(r, RETRY_DELAYS_MS[attempt]));
    }
  }
}

function signHmac(secret: string, body: string): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}
