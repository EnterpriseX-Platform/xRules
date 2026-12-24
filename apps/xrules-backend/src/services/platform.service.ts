// Platform administration (/admin): platform operators manage tenants, never their content. Pages show management data
// only (profile, quotas, status, owner, counts, health) — no rules, test data or decisions.
// "Enter tenant": an operator asks with a reason and a ticket; the session is time-limited, recorded in the tenant's
// break-glass sessions and audit and in the platform audit, and the tenant owner sees it highlighted. In production a
// second operator approves first; elsewhere it starts at once.
import { randomUUID } from 'crypto';
import axios from 'axios';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { DECISIONS, ofProjects } from '../platform/decision-record.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { PROGRAM_VERSION, versionOf } from '../utils/version.js';

const AUDIT = 'platform-audit';
export type Entry = { id: string; userId: string; email: string; reason: string; ticket: string; minutes: number; status: 'PENDING' | 'ACTIVE' | 'ENDED' | 'EXPIRED';
  requestedAt: string; startedAt?: string | null; until?: string | null; approvedBy?: string | null; endedAt?: string | null; addedMember?: boolean };

const isProd = () => /^prod/i.test(process.env.XRULES_ENV || process.env.NODE_ENV_NAME || '');

export async function audit(actor: string, action: string, target: string, details: any = {}) {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(`select pg_advisory_xact_lock(424243)`);
    const row = await tx.systemSetting.findUnique({ where: { key: AUDIT } });
    const list: any[] = Array.isArray(row?.value) ? (row!.value as any[]) : [];
    list.push({ at: new Date().toISOString(), actor, action, target, details });
    const value = list.slice(-2000) as any;
    await tx.systemSetting.upsert({ where: { key: AUDIT }, create: { key: AUDIT, value }, update: { value } });
  }).catch(() => {});
}
export async function auditList() {
  const row = await prisma.systemSetting.findUnique({ where: { key: AUDIT } });
  return (Array.isArray(row?.value) ? (row!.value as any[]) : []).slice().reverse().slice(0, 500);
}

async function wsBySlug(code: string) {
  const w = await prisma.workspace.findUnique({ where: { slug: code } });
  if (!w) throw new NotFoundError('Tenant');
  return w;
}
const since = (ms: number) => new Date(Date.now() - ms);

export async function overview() {
  const [tenants, suspended, users, operators, calls24, errors24] = await Promise.all([
    prisma.workspace.count(), prisma.workspace.count({ where: { suspended: true } }), prisma.user.count(), prisma.user.count({ where: { isSystemAdmin: true } }),
    prisma.execution.count({ where: { createdAt: { gte: since(86_400_000) }, apiKeyId: { not: null } } }),
    prisma.execution.count({ where: { createdAt: { gte: since(86_400_000) }, apiKeyId: { not: null }, status: { not: 'SUCCESS' } as any } }),
  ]);
  // decisions of every kind (not only API-key calls), open alerts and the newest operator actions, for the overview
  const [decisions24, failed24, openAlerts] = await Promise.all([
    prisma.execution.count({ where: { ...DECISIONS, createdAt: { gte: since(86_400_000) } } }),
    prisma.execution.count({ where: { ...DECISIONS, createdAt: { gte: since(86_400_000) }, status: { not: 'SUCCESS' } as any } }),
    prisma.alertEvent.count({ where: { status: 'FIRING' } as any }).catch(() => 0),
  ]);
  const recent = (await auditList()).slice(0, 8);
  return { tenants, active: tenants - suspended, suspended, users, operators, calls24, errors24, decisions24, failed24, openAlerts, recent, entries: (await activeEntries()).length };
}

export async function tenants() {
  const ws = await prisma.workspace.findMany({ orderBy: { createdAt: 'asc' }, include: { _count: { select: { members: true, projects: true } }, members: { where: { role: 'OWNER' }, include: { user: { select: { email: true } } }, take: 1 } } });
  return ws.map(w => ({ code: w.slug, name: w.name, status: w.suspended ? 'Suspended' : 'Active', owner: w.members[0]?.user.email || null, members: w._count.members, projects: w._count.projects, createdAt: w.createdAt }));
}

export async function tenant(code: string) {
  const w = await wsBySlug(code);
  const s: any = w.settings || {};
  const owner = await prisma.workspaceMember.findFirst({ where: { workspaceId: w.id, role: 'OWNER' }, include: { user: { select: { email: true } } } });
  const [members, projects, keys, calls24] = await Promise.all([
    prisma.workspaceMember.count({ where: { workspaceId: w.id } }), prisma.project.count({ where: { workspaceId: w.id, NOT: { name: { startsWith: '_' } } } }),
    prisma.apiKey.count({ where: { workspaceId: w.id, active: true } }),
    prisma.project.findMany({ where: { workspaceId: w.id }, select: { id: true } }).then(ps => prisma.execution.count({ where: { createdAt: { gte: since(86_400_000) }, apiKeyId: { not: null }, ...ofProjects(ps.map(p => p.id)) } })),
  ]);
  return { teams: (((w.settings as any)?.access?.teams || []) as any[]).map((t: any) => ({ id: t.id, name: t.name })), code: w.slug, name: w.name, description: w.description, status: w.suspended ? 'Suspended' : 'Active', owner: owner?.user.email || null, createdAt: w.createdAt,
    quotas: { maxUsers: s.quotas?.maxUsers ?? null, maxProjects: s.quotas?.maxProjects ?? null, maxCallsPerDay: s.quotas?.maxCallsPerDay ?? null },
    usage: { members, projects, apiKeys: keys, calls24 }, entries: ((s.platformEntries || []) as Entry[]).slice().reverse().slice(0, 20) };
}

export async function updateTenant(code: string, body: any, actor: { userId: string; email: string }) {
  const w = await wsBySlug(code);
  const s: any = { ...((w.settings as any) || {}) };
  const data: any = {};
  if (body.name !== undefined) { const n = String(body.name).trim(); if (!n) throw new ValidationError('Name is required'); data.name = n; }
  if (body.status !== undefined) data.suspended = body.status === 'Suspended';
  if (body.quotas) {
    const q = { ...(s.quotas || {}) };
    for (const k of ['maxUsers', 'maxProjects', 'maxCallsPerDay']) if (k in body.quotas) {
      const v = body.quotas[k]; if (v === null || v === '') q[k] = null; else { const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new ValidationError(`${k} must be a whole number`); q[k] = n; }
    }
    s.quotas = q; data.settings = s;
  }
  if (body.owner) {
    const u = await prisma.user.findFirst({ where: { email: { equals: String(body.owner).trim(), mode: 'insensitive' } } });
    const m = u && await prisma.workspaceMember.findFirst({ where: { workspaceId: w.id, userId: u.id } });
    if (!m) throw new ValidationError('The new owner must already be a member of this tenant');
    await prisma.workspaceMember.update({ where: { id: m.id }, data: { role: 'OWNER' } });
  }
  if (Object.keys(data).length) await prisma.workspace.update({ where: { id: w.id }, data });
  await audit(actor.email, 'tenant.update', code, { fields: Object.keys(body || {}) });
  return tenant(code);
}

export async function health() {
  const t0 = Date.now(); let db = 'ok'; let dbMs = 0;
  try { await prisma.$queryRawUnsafe('SELECT 1'); dbMs = Date.now() - t0; } catch { db = 'down'; }
  let engine = 'ok'; let engineVersion: string | null = null; let engineMs = 0; const t1 = Date.now();
  try { const said = await axios.get(`${env.engineHubUrl}/api/v1/health`, { timeout: 3000 }); engineMs = Date.now() - t1; engineVersion = versionOf(said.data?.version); } catch { engine = 'down'; }
  const [ready, running, failed, calls5, errors60] = await Promise.all([
    prisma.queueJob.count({ where: { status: 'READY' } }), prisma.queueJob.count({ where: { status: 'RUNNING' } }), prisma.queueJob.count({ where: { status: 'FAILED', runAt: { gte: since(86_400_000) } } }),
    prisma.execution.count({ where: { createdAt: { gte: since(300_000) } } }),
    prisma.execution.count({ where: { createdAt: { gte: since(3_600_000) }, status: { not: 'SUCCESS' } as any } }),
  ]);
  return { version: PROGRAM_VERSION, db, dbMs, engine, engineMs, engineVersion, queue: { ready, running, failed24: failed }, tps: Math.round((calls5 / 300) * 100) / 100, errorsLastHour: errors60, at: new Date().toISOString() };
}

export async function operators() {
  const us = await prisma.user.findMany({ where: { isSystemAdmin: true }, select: { id: true, email: true, name: true, disabled: true, workspaces: { select: { workspace: { select: { slug: true } } } } }, orderBy: { email: 'asc' } });
  return us.map(u => ({ id: u.id, email: u.email, name: u.name, disabled: u.disabled, tenantMember: u.workspaces.length > 0 }));
}
export async function setOperator(email: string, on: boolean, actor: { userId: string; email: string }) {
  const u = await prisma.user.findFirst({ where: { email: { equals: String(email).trim(), mode: 'insensitive' } } });
  if (!u) throw new NotFoundError('User');
  if (!on && u.id === actor.userId) throw new ValidationError('You cannot remove yourself');
  if (!on && (await prisma.user.count({ where: { isSystemAdmin: true } })) <= 1) throw new ValidationError('At least one platform operator must remain');
  await prisma.user.update({ where: { id: u.id }, data: { isSystemAdmin: on } });
  await audit(actor.email, on ? 'operator.add' : 'operator.remove', u.email);
  return operators();
}

/** A platform operator with a one-time setup link (24 hours): no password is set or shown; the operator chooses one at
 *  the link (/admin/idp/setup/<token>), then signs in at /admin/idp and enrols an authenticator app. An existing user is
 *  made an operator and given a fresh link (their old password stops working). */
export async function inviteOperator(body: any, actor: { userId: string; email: string }) {
  const email = String(body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new ValidationError('Give an e-mail address');
  const { createHash, randomBytes } = await import('crypto');
  let u = await prisma.user.findUnique({ where: { email } });
  if (u && (await prisma.workspaceMember.count({ where: { userId: u.id } }))) throw new ValidationError('This e-mail belongs to a tenant member; platform operators are separate accounts');
  if (!u) u = await prisma.user.create({ data: { email, name: String(body?.name || '').trim() || email.split('@')[0], password: null as any, isSystemAdmin: true } });
  else u = await prisma.user.update({ where: { id: u.id }, data: { isSystemAdmin: true, password: null as any } });
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 24 * 3_600_000).toISOString();
  await prisma.systemSetting.create({ data: { key: `operator-setup:${createHash('sha256').update(token).digest('hex')}`, value: { userId: u.id, expiresAt } as any } });
  await audit(actor.email, 'operator.invite', email);
  const { publicOrigin } = await import('../utils/public-url.js');
  return { email, setupUrl: `${publicOrigin()}/admin/idp/setup/${token}`, expiresAt, signIn: `${publicOrigin()}/admin/idp` };
}

// ---- Enter tenant
async function entriesOf(workspaceId: string) {
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const s: any = w?.settings || {};
  return { s, list: (s.platformEntries || []) as Entry[] };
}
async function saveEntries(workspaceId: string, s: any, list: Entry[]) {
  await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: { ...s, platformEntries: list.slice(-100) } as any } });
}
async function tenantLog(workspaceId: string, userId: string, action: string, e: Entry) {
  // highlighted in the tenant's audit trail, where the owner sees it
  await prisma.auditLog.create({ data: { workspaceId, userId, action, resource: 'fix_session', resourceId: e.id, details: { platformOperator: e.email, reason: e.reason, ticket: e.ticket, until: e.until, highlight: true } as any } }).catch(() => {});
}
async function start(w: { id: string; slug: string }, e: Entry, approver?: string) {
  e.status = 'ACTIVE'; e.startedAt = new Date().toISOString(); e.until = new Date(Date.now() + e.minutes * 60_000).toISOString(); e.approvedBy = approver || null;
  const had = await prisma.workspaceMember.findFirst({ where: { workspaceId: w.id, userId: e.userId } });
  if (!had) { await prisma.workspaceMember.create({ data: { workspaceId: w.id, userId: e.userId, role: 'ADMIN' } }); e.addedMember = true; }
  await tenantLog(w.id, e.userId, 'platform.enter', e);
}

export async function enter(code: string, body: any, actor: { userId: string; email: string }) {
  const w = await wsBySlug(code);
  const reason = String(body?.reason || '').trim(); const ticket = String(body?.ticket || '').trim();
  if (reason.length < 5) throw new ValidationError('Give a reason');
  if (!ticket) throw new ValidationError('Give the ticket');
  const minutes = Math.min(240, Math.max(5, Number(body?.minutes) || 60));
  const { s, list } = await entriesOf(w.id);
  if (list.some(x => x.userId === actor.userId && (x.status === 'ACTIVE' || x.status === 'PENDING'))) throw new ValidationError('You already have an open request for this tenant');
  const e: Entry = { id: randomUUID(), userId: actor.userId, email: actor.email, reason, ticket, minutes, status: 'PENDING', requestedAt: new Date().toISOString() };
  if (!isProd()) await start(w, e);                          // QA / testing: no second operator needed
  list.push(e); await saveEntries(w.id, s, list);
  await audit(actor.email, e.status === 'ACTIVE' ? 'tenant.enter' : 'tenant.enter.request', code, { reason, ticket, minutes });
  return { ...e, code };
}

export async function approve(code: string, id: string, actor: { userId: string; email: string }) {
  const w = await wsBySlug(code);
  const { s, list } = await entriesOf(w.id);
  const e = list.find(x => x.id === id);
  if (!e || e.status !== 'PENDING') throw new NotFoundError('Request');
  if (e.userId === actor.userId) throw new ForbiddenError('A second operator must approve');
  await start(w, e, actor.email); await saveEntries(w.id, s, list);
  await audit(actor.email, 'tenant.enter.approve', code, { operator: e.email, ticket: e.ticket });
  return e;
}

/** End (or expire) an operator's entry: the temporary membership goes. */
export async function exit(workspaceId: string, userId: string, by: string, expired = false) {
  const { s, list } = await entriesOf(workspaceId);
  const e = list.find(x => x.userId === userId && x.status === 'ACTIVE');
  if (!e) return null;
  e.status = expired ? 'EXPIRED' : 'ENDED'; e.endedAt = new Date().toISOString();
  if (e.addedMember) await prisma.workspaceMember.deleteMany({ where: { workspaceId, userId } });
  await saveEntries(workspaceId, s, list);
  await tenantLog(workspaceId, userId, expired ? 'platform.expired' : 'platform.exit', e);
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
  await audit(by, expired ? 'tenant.enter.expired' : 'tenant.exit', w?.slug || workspaceId, { operator: e.email });
  return e;
}

/** The caller's active entry into this tenant (ending it when its time is up). */
export async function activeEntry(workspaceId: string, userId: string): Promise<Entry | null> {
  const { list } = await entriesOf(workspaceId);
  const e = list.find(x => x.userId === userId && x.status === 'ACTIVE');
  if (!e) return null;
  if (e.until && Date.parse(e.until) < Date.now()) { await exit(workspaceId, userId, e.email, true); return null; }
  return e;
}

async function activeEntries() {
  const ws = await prisma.workspace.findMany({ select: { settings: true } });
  return ws.flatMap(w => (((w.settings as any)?.platformEntries || []) as Entry[]).filter(e => e.status === 'ACTIVE' && (!e.until || Date.parse(e.until) > Date.now())));
}
