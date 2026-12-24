// A freeze of one project: from one day to another its rules, products, reasons, lists, settings and limits stay as they are, for
// instance while its answers are compared with those of the system it moves from. It is asked for by the writes that change what decides
// (assertNotFrozen, after their own check of rights), never by the general check of rights: monitoring, alerts, cases, data sets,
// simulations and side by side go on. Rolling back and a fix session always work. Who is named in the freeze may change things all the same.
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { localStamp } from '../utils/stamp.js';
import { projectRoleFor, type TenantRole } from '../middleware/tenant.js';
import { assertProjectAccess } from './_access.js';
import type { AuthUser } from '../middleware/auth.js';

export interface Named { userId: string; why: string }
/** Days as they read on the calendar of the organization, "2027-03-01", both included. */
export interface Freeze { projectId: string; from: string; to: string; reason: string; exceptions: Named[]; setBy: string | null; setAt: Date }

/** What may be sent with an edit of a rule or a flow and changes no decision. */
const LOOKS = ['tags', 'description', 'folderId'];
export const onlyLooks = (data: object) => Object.keys(data).every(k => LOOKS.includes(k));

const LONGEST = 366, MOST_NAMED = 20;
const dayOn = (d: Date) => localStamp(d).slice(0, 10);
const said = (r: any): Freeze => ({ projectId: r.projectId, from: r.fromDay, to: r.toDay, reason: r.reason, exceptions: Array.isArray(r.exceptions) ? r.exceptions : [], setBy: r.setBy ?? null, setAt: r.setAt });
/** What the audit trail keeps of one. */
const kept = (f: Freeze) => ({ from: f.from, to: f.to, reason: f.reason, exceptions: f.exceptions });

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (day: string, year = true) => { const [y, m, d] = day.split('-').map(Number); return `${d} ${MONTHS[m - 1]}${year ? ` ${y}` : ''}`; };
/** "on 1 Mar 2027", "from 1 Mar to 15 Mar 2027" */
export const daysText = (from: string, to: string) => (from === to ? `on ${dayText(to)}` : `from ${dayText(from, from.slice(0, 4) !== to.slice(0, 4))} to ${dayText(to)}`);

// ---------------------------------------------------------------------------------------------- is it frozen
/** The freeze that holds on that day for these people; null when there is none, or when one of them is named in it. */
export async function frozenOn(projectId: string, who: (string | null | undefined)[] = [], on: Date = new Date()): Promise<Freeze | null> {
  const r = await prisma.projectFreeze.findUnique({ where: { projectId } }); if (!r) return null;
  const f = said(r), day = dayOn(on);
  return day < f.from || day > f.to || f.exceptions.some(x => who.includes(x.userId)) ? null : f;
}
/** The same for somebody who does it now: a fix session passes, that is what it is for. */
export async function frozenFor(projectId: string, user: AuthUser, o: Asked = {}): Promise<Freeze | null> {
  const f = await frozenOn(projectId, [user.userId, ...(o.also || [])], o.on); if (!f) return null;
  const ws = (await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }))?.workspaceId;
  return ws && await (await import('./breakglass.service.js')).activeSession(ws, user.userId) ? null : f;
}
/** also: whoever asked for what is approved now; on: the moment it is going to happen, when that is not now. */
type Asked = { also?: (string | null | undefined)[]; on?: Date };

/** Which of these projects are frozen today, for everybody who is not named. */
export async function frozenAmong(projectIds: string[]): Promise<Set<string>> {
  const today = dayOn(new Date()); if (!projectIds.length) return new Set();
  return new Set((await prisma.projectFreeze.findMany({ where: { projectId: { in: Array.from(new Set(projectIds)) } } })).filter(r => r.fromDay <= today && today <= r.toDay).map(r => r.projectId));
}

const namesOf = async (ids: string[]) => new Map((ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : []).map(u => [u.id, u.name || u.email]));
export async function frozenText(f: Freeze): Promise<string> {
  const names = await namesOf(f.exceptions.map(x => x.userId)); const who = f.exceptions.map(x => names.get(x.userId)).filter(Boolean);
  return `Rules of this project are frozen ${daysText(f.from, f.to)}: ${f.reason.replace(/\.$/, '')}${who.length ? `. ${who.length > 1 ? `${who.slice(0, -1).join(', ')} and ${who.at(-1)}` : who[0]} may change them` : ''}`;
}

/** Why a roll back of the whole project waits, if it does: going back always works, but a release made after the one that runs, that never ran, is no way back. */
export async function frozenRollback(rel: { id: string; name: string; projectId: string; createdAt: Date }, user: AuthUser, o: Asked = {}): Promise<string | null> {
  const f = await frozenFor(rel.projectId, user, o); if (!f || !(await (await import('../platform/promotion.js')).rollsForward(rel))) return null;
  return `${await frozenText(f)}. ${rel.name} is newer than the release that runs and never ran itself, so this does not go back`;
}

/** Asked by every write that changes what a project decides, after the right to do it. */
export async function assertNotFrozen(projectId: string, user: AuthUser, o: Asked = {}): Promise<void> {
  const f = await frozenFor(projectId, user, o); if (f) throw new AppError('PROJECT_FROZEN', await frozenText(f), 409);
}

// ---------------------------------------------------------------------------------------------- approvals
/** Requests whose approval changes at once what decides. Any other one is decided as always: rolling back, stopping a split, a release of
 *  a unit (nothing goes live by it), the API. A move of a release is asked in promotion.ts, which knows whether it goes back. */
const CHANGES = new Set(['rule', 'topic', 'limit', 'model_change', 'adaptive_snapshot', 'scorecard_version', 'split_change']);
/** When what is asked for would happen; null: it does not change what decides. */
async function happensAt(r: { targetType: string; targetId: string; snapshot?: any }): Promise<Date | null> {
  const s: any = r.snapshot || {}, now = new Date(); const later = (at: any) => (at && new Date(at) > now ? new Date(at) : now);
  if (CHANGES.has(r.targetType)) return now;
  // a version of a model that was live before goes back
  if (r.targetType === 'model_version') return (await prisma.modelVersion.findUnique({ where: { id: r.targetId }, select: { status: true } }))?.status === 'RETIRED' ? null : now;
  if (r.targetType === 'decision_flow') return (await prisma.flow.findUnique({ where: { id: r.targetId }, select: { kind: true } }))?.kind === 'DECISION' ? now : null;
  if (r.targetType === 'experiment') return s.action === 'promote' || (s.action === 'split' && Number(s.percent) > 0) ? now : null;
  if (r.targetType === 'param_change') return later(s.effectiveAt);
  if (r.targetType === 'unit_activate') return later(s.at);
  return null;
}
/** Why a request cannot be approved during a freeze, if it cannot. It can when the approver, or who asked for it, is named. */
export async function frozenApproval(r: { projectId: string; targetType: string; targetId: string; submittedById?: string | null; snapshot?: any }, user: AuthUser): Promise<string | null> {
  if (r.targetType === 'rollback') { const rel = await prisma.release.findUnique({ where: { id: r.targetId }, select: { id: true, name: true, projectId: true, createdAt: true } }); return rel && frozenRollback(rel, user, { also: [r.submittedById] }); }
  const on = await happensAt(r); if (!on) return null;
  const f = await frozenFor(r.projectId, user, { also: [r.submittedById], on }); return f && frozenText(f);
}

/** An approved change of a live setting whose day has come: the freeze it waits for, if there is one. */
export async function frozenChange(r: { projectId: string; submittedById?: string | null; reviewedBy?: string | null }, approver?: AuthUser): Promise<Freeze | null> {
  if (approver) return frozenFor(r.projectId, approver, { also: [r.submittedById] });
  const f = await frozenOn(r.projectId, [r.submittedById]); if (!f?.exceptions.length || !r.reviewedBy) return f;
  const by = await prisma.user.findFirst({ where: { OR: [{ email: r.reviewedBy }, { id: r.reviewedBy }] }, select: { id: true } }); return by && f.exceptions.some(x => x.userId === by.id) ? null : f;
}

// ---------------------------------------------------------------------------------------------- setting and ending one
/** The freeze of a project, also one that is still to come; null when there is none, or when it is over. */
export async function getFreeze(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user); return shown(p.id);
}
async function shown(projectId: string) {
  const r = await prisma.projectFreeze.findUnique({ where: { projectId } }); const today = dayOn(new Date()); if (!r || r.toDay < today) return null;
  const f = said(r); const names = await namesOf([...f.exceptions.map(x => x.userId), ...(f.setBy ? [f.setBy] : [])]);
  return { from: f.from, to: f.to, reason: f.reason, exceptions: f.exceptions.map(x => ({ ...x, name: names.get(x.userId) ?? null })), setBy: (f.setBy && names.get(f.setBy)) || null, setAt: f.setAt, active: f.from <= today };
}

const realDay = (v: unknown, what: string): string => {
  const s = String(v ?? '').trim(); const t = /^\d{4}-\d{2}-\d{2}$/.test(s) ? Date.parse(`${s}T00:00:00Z`) : NaN;
  if (isNaN(t) || new Date(t).toISOString().slice(0, 10) !== s) throw new ValidationError(`${what}: give a day like 2027-03-01`);
  return s;
};
/** Everybody named may change rules here, or naming them would promise something their role refuses. */
async function namedHere(p: { id: string; workspaceId: string; visibility: string; kind?: string }, list: unknown): Promise<Named[]> {
  if (list !== undefined && list !== null && !Array.isArray(list)) throw new ValidationError('exceptions is a list of people');
  const out = ((list || []) as any[]).map(x => ({ userId: String(x?.userId || '').trim(), why: String(x?.why || '').trim().slice(0, 300) }));
  if (out.length > MOST_NAMED) throw new ValidationError(`Name at most ${MOST_NAMED} people`);
  if (new Set(out.map(x => x.userId)).size !== out.length) throw new ValidationError('Somebody is named twice');
  for (const x of out) {
    const m = x.userId ? await prisma.workspaceMember.findFirst({ where: { workspaceId: p.workspaceId, userId: x.userId }, include: { user: { select: { email: true } } } }) : null; if (!m) throw new NotFoundError('Person');
    if (!x.why) throw new ValidationError(`Say why ${m.user?.email || x.userId} may change rules during the freeze`);
    const role = await projectRoleFor(x.userId, p, m.role as TenantRole);
    if (role !== 'ADMIN' && role !== 'EDITOR') throw new ValidationError(`${m.user?.email || x.userId} cannot change rules in this project: give them the editor role first`);
  }
  return out;
}

const audit = async (projectId: string, user: AuthUser, action: string, meta: any) => (await import('./governance.service.js')).audit(projectId, user, action, 'project', projectId, meta);

/** Set a freeze, or change the one there is. Administrators of the project. */
export async function setFreeze(projectIdOrSlug: string, data: { from?: unknown; to?: unknown; reason?: unknown; exceptions?: unknown }, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user, 'admin');
  const from = realDay(data?.from, 'First day'), to = realDay(data?.to, 'Last day'), reason = String(data?.reason ?? '').trim().slice(0, 500);
  if (to < from) throw new ValidationError('The last day is before the first day');
  if (to < dayOn(new Date())) throw new ValidationError('The last day has passed');
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 >= LONGEST) throw new ValidationError(`A freeze lasts at most ${LONGEST} days`);
  if (!reason) throw new ValidationError('Give the reason for the freeze');
  const exceptions = await namedHere(p, data?.exceptions);
  const was = await prisma.projectFreeze.findUnique({ where: { projectId: p.id } });
  const row = { fromDay: from, toDay: to, reason, exceptions: exceptions as any, setBy: user.userId, setAt: new Date() };
  const now = said(await prisma.projectFreeze.upsert({ where: { projectId: p.id }, update: row, create: { projectId: p.id, ...row } }));
  await audit(p.id, user, 'project.freeze', { name: p.name, before: was ? kept(said(was)) : null, after: kept(now) });
  return shown(p.id);
}
/** End it, before its last day or before it began: rules can be changed again from now on. */
export async function endFreeze(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user, 'admin');
  const was = await prisma.projectFreeze.findUnique({ where: { projectId: p.id } });
  const { count } = await prisma.projectFreeze.deleteMany({ where: { projectId: p.id } }); if (!was || !count) throw new NotFoundError('Freeze');
  await audit(p.id, user, 'project.unfreeze', { name: p.name, before: kept(said(was)) });
  return null;
}
