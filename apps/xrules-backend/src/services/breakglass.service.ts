// System Administrator (break-glass): named accounts that may start a time-boxed fix session. While a session is
// active the account may do anything in every area and project (access.service can() grants all); outside a session it
// is a normal admin. Settings and sessions live in workspace.settings.breakglass (configured by the tenant owner).
//
// settings.breakglass = { members: userId[], requireSecond: bool, allowSelfApprove: bool, maxMinutes: number,
//                         sessions: [{ id, userId, email, reason, ticket, minutes, status, requestedAt, startedAt,
//                                      expiresAt, confirmedBy, endedAt, endedBy, summary }] }
import { randomUUID } from 'crypto';
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { localStamp } from '../utils/stamp';

export interface FixSession {
  id: string; userId: string; email: string; reason: string; ticket?: string | null; minutes: number;
  status: 'PENDING' | 'ACTIVE' | 'ENDED' | 'EXPIRED'; requestedAt: string; startedAt?: string | null; expiresAt?: string | null;
  confirmedBy?: string | null; endedAt?: string | null; endedBy?: string | null; summary?: any;
}
export interface BreakGlass { members: string[]; requireSecond: boolean; allowSelfApprove: boolean; maxMinutes: number; sessions: FixSession[] }

async function read(workspaceId: string): Promise<{ bg: BreakGlass; settings: any }> {
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const settings = (w?.settings as any) || {};
  const b = settings.breakglass || {};
  return { settings, bg: { members: b.members || [], requireSecond: !!b.requireSecond, allowSelfApprove: !!b.allowSelfApprove, maxMinutes: Number(b.maxMinutes) || 240, sessions: b.sessions || [] } };
}
async function write(workspaceId: string, settings: any, bg: BreakGlass) {
  bg.sessions = bg.sessions.slice(-100);
  await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: { ...settings, breakglass: bg } as any } });
}
async function log(workspaceId: string, userId: string, action: string, s: FixSession | null, details: any = {}) {
  await prisma.auditLog.create({ data: { workspaceId, userId, action, resource: 'fix_session', resourceId: s?.id || workspaceId,
    details: { ...(s ? { fixSession: s.id, reason: s.reason, ticket: s.ticket || null } : {}), highlight: action.startsWith('fixsession.'), ...details } } }).catch(() => {});
}

/** The caller's active fix session, ending any that ran out (with summary). */
export async function activeSession(workspaceId: string, userId: string): Promise<FixSession | null> {
  await sweep(workspaceId);
  const { bg } = await read(workspaceId);
  return bg.sessions.find(s => s.userId === userId && s.status === 'ACTIVE') || null;
}

export async function isBreakGlass(workspaceId: string, userId: string) { return (await read(workspaceId)).bg.members.includes(userId); }
export async function allowSelfApprove(workspaceId: string) { return (await read(workspaceId)).bg.allowSelfApprove; }

export async function view(workspaceId: string, user: AuthUser) {
  await sweep(workspaceId);
  const { bg } = await read(workspaceId);
  const users = await prisma.user.findMany({ where: { id: { in: bg.members } }, select: { id: true, email: true } });
  return { ...bg, members: users.map(u => ({ userId: u.id, email: u.email })), me: bg.members.includes(user.userId), active: bg.sessions.find(s => s.userId === user.userId && s.status === 'ACTIVE') || null,
    sessions: [...bg.sessions].reverse().slice(0, 30) };
}

async function needOwner(workspaceId: string, user: AuthUser) {
  const m = await prisma.workspaceMember.findFirst({ where: { workspaceId, userId: user.userId } });
  if (m?.role !== 'OWNER') throw new ForbiddenError('Only a tenant owner can change break-glass settings');
}

export async function configure(workspaceId: string, body: any, user: AuthUser) {
  await needOwner(workspaceId, user);
  const { settings, bg } = await read(workspaceId);
  if (body.requireSecond !== undefined) bg.requireSecond = !!body.requireSecond;
  if (body.allowSelfApprove !== undefined) bg.allowSelfApprove = !!body.allowSelfApprove;
  if (body.maxMinutes !== undefined) { const n = Number(body.maxMinutes); if (!(n >= 5 && n <= 1440)) throw new ValidationError('Longest session: 5 to 1440 minutes'); bg.maxMinutes = n; }
  if (Array.isArray(body.members)) {
    const ids = [...new Set(body.members.map(String))] as string[];
    if (!ids.length) throw new ValidationError('At least one System Administrator (break-glass) account must remain');
    const ok = await prisma.workspaceMember.count({ where: { workspaceId, userId: { in: ids }, role: { in: ['OWNER', 'ADMIN'] } } });
    if (ok !== ids.length) throw new ValidationError('System Administrators must be owners or admins of this organization');
    bg.members = ids;
  }
  await write(workspaceId, settings, bg);
  await log(workspaceId, user.userId, 'breakglass.configure', null, { requireSecond: bg.requireSecond, allowSelfApprove: bg.allowSelfApprove, maxMinutes: bg.maxMinutes, members: bg.members.length });
  return view(workspaceId, user);
}

/** Removing or demoting the last break-glass account is refused. */
export async function assertNotLast(workspaceId: string, userId: string) {
  const { bg } = await read(workspaceId);
  if (bg.members.length === 1 && bg.members[0] === userId) throw new ValidationError('This is the last System Administrator (break-glass) account: add another one first');
}
export async function dropMember(workspaceId: string, userId: string) {
  const { settings, bg } = await read(workspaceId);
  if (!bg.members.includes(userId)) return;
  bg.members = bg.members.filter(x => x !== userId); await write(workspaceId, settings, bg);
}

export async function start(workspaceId: string, body: any, user: AuthUser) {
  const reason = String(body?.reason || '').trim();
  if (reason.length < 5) throw new ValidationError('Give the reason for the fix session');
  const { settings, bg } = await read(workspaceId);
  if (!bg.members.includes(user.userId)) throw new ForbiddenError('You are not a System Administrator (break-glass)');
  // a custom action may narrow who enters; it never widens (eligibility above is fixed)
  await (await import('./access.service.js')).assertCapable(user, 'enter_break_glass', { area: 'audit', workspaceId });
  if (bg.sessions.some(s => s.userId === user.userId && (s.status === 'ACTIVE' || s.status === 'PENDING'))) throw new ValidationError('You already have a fix session');
  const minutes = Math.round(Number(body?.minutes) || 60);
  if (minutes < 1 || minutes > bg.maxMinutes) throw new ValidationError(`Duration: 1 to ${bg.maxMinutes} minutes`);
  const now = new Date();
  const s: FixSession = { id: randomUUID(), userId: user.userId, email: user.email, reason, ticket: body?.ticket ? String(body.ticket).trim() : null, minutes, status: bg.requireSecond ? 'PENDING' : 'ACTIVE', requestedAt: now.toISOString() };
  if (s.status === 'ACTIVE') { s.startedAt = now.toISOString(); s.expiresAt = new Date(now.getTime() + minutes * 60_000).toISOString(); }
  bg.sessions.push(s); await write(workspaceId, settings, bg);
  await log(workspaceId, user.userId, s.status === 'ACTIVE' ? 'fixsession.start' : 'fixsession.request', s, { minutes });
  return s;
}

export async function confirm(workspaceId: string, id: string, user: AuthUser) {
  const { settings, bg } = await read(workspaceId);
  const s = bg.sessions.find(x => x.id === id); if (!s) throw new NotFoundError('Fix session');
  if (!bg.members.includes(user.userId)) throw new ForbiddenError('Only another System Administrator can confirm');
  if (s.userId === user.userId) throw new ForbiddenError('Another System Administrator must confirm your fix session');
  if (s.status !== 'PENDING') throw new ValidationError(`Fix session is ${s.status.toLowerCase()}`);
  const now = new Date();
  Object.assign(s, { status: 'ACTIVE', confirmedBy: user.email, startedAt: now.toISOString(), expiresAt: new Date(now.getTime() + s.minutes * 60_000).toISOString() });
  await write(workspaceId, settings, bg);
  await log(workspaceId, user.userId, 'fixsession.confirm', s);
  return s;
}

export async function end(workspaceId: string, id: string, user: AuthUser) {
  const { bg } = await read(workspaceId);
  const s = bg.sessions.find(x => x.id === id); if (!s) throw new NotFoundError('Fix session');
  if (s.userId !== user.userId && !bg.members.includes(user.userId)) throw new ForbiddenError('Not your fix session');
  return close(workspaceId, id, 'ENDED', user.email);
}

/** Close a session: summary of everything done in it goes to the audit trail (highlighted) and names the product owners affected. */
async function close(workspaceId: string, id: string, status: 'ENDED' | 'EXPIRED', by: string | null) {
  const { settings, bg } = await read(workspaceId);
  const s = bg.sessions.find(x => x.id === id); if (!s || (s.status !== 'ACTIVE' && s.status !== 'PENDING')) return s;
  const now = new Date();
  const rows = await prisma.auditLog.findMany({ where: { workspaceId, details: { path: ['fixSession'], equals: s.id }, NOT: { resource: 'fix_session' } }, orderBy: { createdAt: 'asc' } });
  const projects = [...new Set(rows.map(r => (r.details as any)?.projectId).filter(Boolean))] as string[];
  // product owners: project admins, else the tenant owners
  const tenantOwners = (await prisma.workspaceMember.findMany({ where: { workspaceId, role: 'OWNER' }, select: { user: { select: { email: true } } } })).map(m => m.user.email);
  const owners: any[] = [];
  for (const p of await prisma.project.findMany({ where: { id: { in: projects } }, select: { id: true, name: true } })) {
    const pa = (await prisma.projectMember.findMany({ where: { projectId: p.id, role: 'ADMIN' }, select: { user: { select: { email: true } } } })).map(m => m.user.email);
    owners.push({ id: p.id, name: p.name, owners: pa.length ? pa : tenantOwners });
  }
  const summary = {
    actions: rows.length,
    changes: rows.map(r => ({ at: r.createdAt, action: r.action, resource: r.resource, resourceId: r.resourceId, diff: (r.details as any)?.diff ?? null, release: (r.details as any)?.release ?? null })),
    projects: owners,
    notify: [...new Set(owners.flatMap(p => p.owners))],
  };
  Object.assign(s, { status: s.status === 'PENDING' ? 'ENDED' : status, endedAt: now.toISOString(), endedBy: by, summary });
  await write(workspaceId, settings, bg);
  await log(workspaceId, s.userId, status === 'EXPIRED' ? 'fixsession.expired' : 'fixsession.end', s, { summary, endedBy: by });
  for (const pid of projects) await prisma.auditLog.create({ data: { workspaceId, userId: s.userId, action: 'fixsession.summary', resource: 'fix_session', resourceId: s.id,
    details: { projectId: pid, fixSession: s.id, reason: s.reason, ticket: s.ticket || null, highlight: true, summary: { ...summary, changes: summary.changes.filter((_, i) => (rows[i].details as any)?.projectId === pid) } } } }).catch(() => {});
  return s;
}

const swept = new Map<string, number>();
export async function sweep(workspaceId: string) {
  const last = swept.get(workspaceId) || 0; if (Date.now() - last < 5_000) return; swept.set(workspaceId, Date.now());
  const { bg } = await read(workspaceId);
  for (const s of bg.sessions) if (s.status === 'ACTIVE' && s.expiresAt && new Date(s.expiresAt) <= new Date()) await close(workspaceId, s.id, 'EXPIRED', null);
}
let timer: NodeJS.Timeout | null = null;
export function startSweeper() {
  if (timer) return;
  timer = setInterval(async () => {
    const ws = await prisma.workspace.findMany({ select: { id: true, settings: true } }).catch(() => []);
    for (const w of ws) if ((w.settings as any)?.breakglass?.sessions?.some((s: any) => s.status === 'ACTIVE')) { swept.delete(w.id); await sweep(w.id).catch(() => {}); }
  }, 30_000); timer.unref?.();
}
startSweeper();

// ---------------------------------------------------------------------------------------- PROD lane emergency fix
/** Change a rule directly in the PROD lane during a fix session: release "before" (what PROD runs now), apply and
 *  publish the fix, release "after", pin PROD to it. Revert = pin PROD back to "before" and restore its bundle. */
export async function emergencyFix(body: { projectId: string; ruleId: string; definition?: any; description?: string; note?: string }, user: AuthUser) {
  const rule = await prisma.rule.findUnique({ where: { id: String(body.ruleId) } });
  if (!rule || rule.projectId !== body.projectId) throw new NotFoundError('Rule');
  const proj = await prisma.project.findUnique({ where: { id: rule.projectId }, select: { workspaceId: true } });
  const s = await activeSession(proj!.workspaceId, user.userId);
  if (!s) throw new ForbiddenError('Changes in PROD need a fix session (System Administrator, break-glass)');
  if (String(rule.status) === 'ARCHIVED') throw new ValidationError(`"${rule.name}" is archived: restore it first`);
  const rel = await import('./releases.service.js');
  const prod = await prisma.environment.findFirst({ where: { projectId: rule.projectId, slug: { equals: 'prod', mode: 'insensitive' } } });
  const stamp = localStamp(new Date(), true); // release names are unique: keep seconds
  const before = await rel.create({ projectId: rule.projectId, name: `Emergency before ${stamp}`, description: `Fix session ${s.id}: ${s.reason}` } as any, user, { skipAccess: true });
  const oldDef = rule.definition;
  const rules = await import('./rules.service.js');
  await rules.updateRule(rule.id, { ...(body.definition !== undefined ? { definition: body.definition } : {}), ...(body.description !== undefined ? { description: body.description } : {}) }, user);
  // a PROD emergency fix goes live at once; the emergency releases before/after are its safeguard
  await rules.publishRule(rule.id, { ...user, emergencyFix: s.id } as AuthUser);
  const after = await rel.create({ projectId: rule.projectId, name: `Emergency fix ${stamp}`, description: `Fix session ${s.id}: ${s.reason}${body.note ? ` · ${body.note}` : ''}` } as any, user, { skipAccess: true });
  const env = prod || await prisma.environment.create({ data: { projectId: rule.projectId, name: 'PROD', slug: 'prod' } });
  await prisma.environment.update({ where: { id: env.id }, data: { releaseId: (after as any).id } });
  const { audit } = await import('./governance.service.js');
  await audit(rule.projectId, user, 'emergency.fix', 'rule', rule.id, { environment: 'PROD', release: (after as any).name, releaseId: (after as any).id, revertTo: (before as any).id,
    previousRelease: prod?.releaseId || null, diff: { before: oldDef, after: body.definition ?? oldDef, description: body.description ?? null } });
  void (await import('../platform/rule-events.js')).tellRule('rule.published', rule.id);
  return { before: { id: (before as any).id, name: (before as any).name }, after: { id: (after as any).id, name: (after as any).name }, environment: 'PROD', fixSession: s.id };
}

export async function emergencyRevert(body: { releaseId: string }, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id: String(body.releaseId) } }); if (!r) throw new NotFoundError('Release');
  const proj = await prisma.project.findUnique({ where: { id: r.projectId }, select: { workspaceId: true } });
  const s = await activeSession(proj!.workspaceId, user.userId);
  if (!s) throw new ForbiddenError('Reverting PROD needs a fix session');
  const ops = await import('../platform/ops.js');
  const res = await ops.applyBundle(r.projectId, (r.manifest as any).bundle, user, { publish: true, approved: true, message: `Emergency revert to ${r.name}` });
  const env = await prisma.environment.findFirst({ where: { projectId: r.projectId, slug: { equals: 'prod', mode: 'insensitive' } } });
  if (env) await prisma.environment.update({ where: { id: env.id }, data: { releaseId: r.id } });
  const { audit } = await import('./governance.service.js');
  await audit(r.projectId, user, 'emergency.revert', 'release', r.id, { environment: 'PROD', release: r.name });
  return { environment: 'PROD', release: r.name, applied: res.applied.length };
}
