// Act as (switch user for testing): non-PROD, tenant setting allowActAs, tenant owners/admins and System Administrators only.
// The new token is the acted user's (separation of duties applies by that identity) with claim actor = the original admin.
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import { resolveTenant } from '../middleware/tenant.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import * as tm from './testmode.service.js';

const TTL = process.env.ACT_AS_TTL || '8h';
type Actor = tm.Actor;

function sign(u: { id: string; email: string; name: string | null }, slug: string, role: string, actor?: Actor, groups?: string[]) {
  return jwt.sign({ userId: u.id, email: u.email, username: u.name || u.email, tenantId: slug, roles: [role], ...(groups?.length ? { groups } : {}), ...(actor ? { actor } : {}), iss: 'xrules-studio', aud: 'xrules-api' },
    env.jwtSecret, { expiresIn: (actor ? TTL : env.jwtTtl) as any });
}

/** The admin behind this token (themselves, or the actor when already acting). */
function original(user: AuthUser): AuthUser {
  const a = (user as any).actor as Actor | undefined;
  return a ? { userId: a.userId, email: a.email } : user;
}

async function context(user: AuthUser, wanted?: string) {
  if (tm.isProd()) throw new ForbiddenError('Act as is not available in production');
  const admin = original(user);
  const t = await resolveTenant({ ...admin, tenantId: (user as any).tenantId }, wanted || (user as any).tenantId);
  if (!t) throw new ForbiddenError('No tenant membership');
  if (!(await tm.flags(t.id)).allowActAs) throw new ForbiddenError('Act as is turned off for this tenant');
  if (!(await tm.isAdminIn(t.id, admin.userId))) throw new ForbiddenError('Only an admin or System Administrator can act as another user');
  return { t, admin };
}

export async function users(user: AuthUser, wanted?: string) {
  const { t } = await context(user, wanted);
  const acc = await import('./access.service.js');
  const ms = await prisma.workspaceMember.findMany({ where: { workspaceId: t.id, user: { disabled: false, isSystemAdmin: false } }, include: { user: true }, orderBy: { createdAt: 'asc' } });
  return Promise.all(ms.map(async m => ({ userId: m.userId, email: m.user.email, name: m.user.name, role: m.role,
    teams: await acc.teamNames(t.id, { userId: m.userId, email: m.user.email } as AuthUser) })));
}

export async function start(user: AuthUser, userId: string, wanted?: string) {
  if (!userId) throw new ValidationError('userId is required');
  const { t, admin } = await context(user, wanted);
  const adminRow = await prisma.user.findUnique({ where: { id: admin.userId }, select: { email: true } });
  // the admin's own IdP groups ride along on the actor so Return gives them back (the acted user gets none)
  const ownGroups = ((user as any).actor?.groups || (user as any).groups) as string[] | undefined;
  const actor: Actor = { userId: admin.userId, email: adminRow?.email || admin.email, ...(ownGroups?.length ? { groups: ownGroups } : {}) } as Actor;
  if (userId === actor.userId) return back(user, wanted);
  const m = await prisma.workspaceMember.findFirst({ where: { workspaceId: t.id, userId }, include: { user: true } });
  if (!m || m.user.disabled) throw new NotFoundError('User in this tenant');
  if (m.user.isSystemAdmin) throw new ForbiddenError('A system administrator cannot be acted as');
  const teams = await (await import('./access.service.js')).teamNames(t.id, { userId, email: m.user.email } as AuthUser);
  await prisma.auditLog.create({ data: { workspaceId: t.id, userId: actor.userId, action: 'auth.act_as.start', resource: 'member', resourceId: userId, details: { target: m.user.email, teams, ttl: TTL } } });
  return { access_token: sign(m.user, t.slug, m.role, actor), expires_in: TTL, actor,
    user: { id: m.userId, email: m.user.email, name: m.user.name, role: m.role, teams, tenantId: t.slug, isSystemAdmin: m.user.isSystemAdmin },
    workspace: { id: t.id, slug: t.slug, name: t.name } };
}

export async function back(user: AuthUser, wanted?: string) {
  const a = (user as any).actor as Actor | undefined;
  const admin = original(user);
  const u = await prisma.user.findUnique({ where: { id: admin.userId } });
  if (!u || u.disabled) throw new ForbiddenError('Account disabled');
  const t = await resolveTenant(admin, wanted || (user as any).tenantId);
  if (!t) throw new ForbiddenError('No tenant membership');
  if (a) await prisma.auditLog.create({ data: { workspaceId: t.id, userId: user.userId, action: 'auth.act_as.end', resource: 'member', resourceId: user.userId, details: { target: user.email } } });
  const groups = (a ? (a as any).groups : (user as any).groups) as string[] | undefined;
  return { access_token: sign(u, t.slug, t.role, undefined, groups), actor: null,
    user: { id: u.id, email: u.email, name: u.name, role: t.role, tenantId: t.slug, isSystemAdmin: u.isSystemAdmin },
    workspace: { id: t.id, slug: t.slug, name: t.name } };
}
