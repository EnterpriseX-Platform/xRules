// System level: organizations, all users, platform settings. Callers are system admins only.
import { safeTenantSlug } from '../utils/public-url.js';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { requestCtx } from './testmode.service.js';

export const tempPassword = () => 'Xr-' + crypto.randomBytes(6).toString('hex');

export async function assertSystemAdmin(userId: string) {
  if (requestCtx.getStore()?.actor) throw new ForbiddenError('Return to your own account first');
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { isSystemAdmin: true, disabled: true } });
  if (!u?.isSystemAdmin || u.disabled) throw new ForbiddenError('System admins only');
}

const DEFAULTS: Record<string, any> = { allowSignup: true, defaultLlm: '' };
export async function getSettings() {
  const rows = await prisma.systemSetting.findMany();
  const out: any = { ...DEFAULTS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}
export async function setSettings(patch: Record<string, any>) {
  for (const [key, value] of Object.entries(patch)) {
    if (!(key in DEFAULTS)) continue;
    await prisma.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
  }
  return getSettings();
}

export async function assertNoOtherOrg(userId: string, email: string, workspaceId?: string) {
  const other = await prisma.workspaceMember.findFirst({ where: { userId, ...(workspaceId ? { NOT: { workspaceId } } : {}) }, include: { workspace: { select: { name: true } } } });
  if (other) throw new ValidationError(`${email} already belongs to another organization (${other.workspace.name})`);
}

export async function moveUser(id: string, data: { workspaceId: string; role?: string }) {
  const ws = await prisma.workspace.findUnique({ where: { id: String(data.workspaceId || '') } });
  if (!ws) throw new NotFoundError('Organization');
  const role = String(data.role || 'MEMBER').toUpperCase();
  if (!['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'].includes(role)) throw new ValidationError('Invalid role');
  await prisma.$transaction([
    prisma.workspaceMember.deleteMany({ where: { userId: id } }),
    prisma.workspaceMember.create({ data: { userId: id, workspaceId: ws.id, role: role as any } }),
  ]);
  return { id, workspaceId: ws.id, role };
}

export async function listOrgs() {
  const ws = await prisma.workspace.findMany({
    orderBy: { createdAt: 'asc' } as any,
    include: { _count: { select: { members: true, projects: true } }, members: { where: { role: 'OWNER' }, include: { user: { select: { email: true } } }, take: 1 } },
  });
  return ws.map(w => ({ id: w.id, name: w.name, slug: w.slug, suspended: w.suspended, members: w._count.members, projects: w._count.projects, owner: w.members[0]?.user.email || null }));
}

export async function createOrg(data: { name: string; ownerEmail: string }) {
  const name = String(data.name || '').trim(); const email = String(data.ownerEmail || '').trim().toLowerCase();
  if (!name || !email) throw new ValidationError('Name and owner email are required');
  let slug = safeTenantSlug(generateSlug(name)); const base = slug; let i = 1;
  while (await prisma.workspace.findUnique({ where: { slug } })) slug = `${base}-${i++}`;
  let user = await prisma.user.findUnique({ where: { email } });
  let password: string | undefined;
  if (!user) { password = tempPassword(); user = await prisma.user.create({ data: { email, name: email.split('@')[0], password: await bcrypt.hash(password, 10) } }); }
  else await assertNoOtherOrg(user.id, email);
  const ws = await prisma.workspace.create({ data: { name, slug, members: { create: { userId: user.id, role: 'OWNER' } } } });
  return { id: ws.id, slug: ws.slug, ownerEmail: email, tempPassword: password };
}

export async function getOrg(id: string) {
  const w = await prisma.workspace.findUnique({ where: { id }, include: {
    members: { include: { user: { select: { id: true, email: true, name: true, disabled: true } } }, orderBy: { createdAt: 'asc' } },
    projects: { select: { id: true, name: true, createdAt: true, _count: { select: { rules: true } } }, orderBy: { createdAt: 'asc' } },
  } });
  if (!w) throw new NotFoundError('Organization');
  return { id: w.id, name: w.name, suspended: w.suspended, createdAt: w.createdAt,
    members: w.members.map(m => ({ userId: m.userId, email: m.user.email, name: m.user.name, role: m.role, disabled: m.user.disabled })),
    projects: w.projects.filter(p => !p.name.startsWith('_')).map(p => ({ id: p.id, name: p.name, rules: p._count.rules })) };
}

export async function updateOrg(id: string, data: { suspended?: boolean; name?: string }) {
  const ws = await prisma.workspace.findUnique({ where: { id } });
  if (!ws) throw new NotFoundError('Organization');
  return prisma.workspace.update({ where: { id }, data: { ...(data.suspended !== undefined ? { suspended: !!data.suspended } : {}), ...(data.name ? { name: String(data.name) } : {}) } });
}

export async function listUsers() {
  const us = await prisma.user.findMany({
    orderBy: { email: 'asc' },
    select: { id: true, email: true, name: true, isSystemAdmin: true, disabled: true, workspaces: { select: { role: true, workspace: { select: { id: true, name: true } } } } },
  });
  return us.map(u => ({ id: u.id, email: u.email, name: u.name, isSystemAdmin: u.isSystemAdmin, disabled: u.disabled, orgs: u.workspaces.map(w => ({ id: w.workspace.id, name: w.workspace.name, role: w.role })) }));
}

export async function updateUser(id: string, data: { disabled?: boolean; isSystemAdmin?: boolean }, me: string) {
  if (id === me && (data.disabled === true || data.isSystemAdmin === false)) throw new ValidationError('You cannot disable yourself or remove your own system admin rights');
  const patch: any = {};
  if (data.disabled !== undefined) patch.disabled = !!data.disabled;
  if (data.isSystemAdmin !== undefined) patch.isSystemAdmin = !!data.isSystemAdmin;
  await prisma.user.update({ where: { id }, data: patch });
  return { id, ...patch };
}

export async function resetPassword(id: string) {
  const password = tempPassword();
  await prisma.user.update({ where: { id }, data: { password: await bcrypt.hash(password, 10) } });
  return { id, tempPassword: password };
}

/** Platform Users table: one row per person and tenant, with their teams, role, status, last activity and 2FA. */
export async function usersTable() {
  const [us, ws, totp] = await Promise.all([
    prisma.user.findMany({ orderBy: { email: 'asc' }, select: { id: true, email: true, name: true, isSystemAdmin: true, disabled: true, password: true, createdAt: true, workspaces: { select: { role: true, workspace: { select: { id: true, name: true, slug: true, settings: true } } } } } }),
    Promise.resolve(null),
    prisma.systemSetting.findMany({ where: { key: { startsWith: 'operator-totp:' } }, select: { key: true } }),
  ]);
  void ws;
  const enrolled = new Set(totp.map(t => t.key.slice('operator-totp:'.length)));
  const last = await prisma.auditLog.groupBy({ by: ['userId'], _max: { createdAt: true } }).catch(() => [] as any[]);
  const lastBy = new Map((last as any[]).map(l => [l.userId, l._max.createdAt]));
  const rows: any[] = [];
  for (const u of us) {
    const status = u.disabled ? 'Disabled' : !u.password ? 'Invited' : 'Active';
    const base = { userId: u.id, name: u.name || u.email.split('@')[0], email: u.email, status, lastActive: lastBy.get(u.id) || null, twoFactor: u.isSystemAdmin ? (enrolled.has(u.id) ? 'Enrolled' : 'Not enrolled') : '—', operator: u.isSystemAdmin };
    if (!u.workspaces.length) { rows.push({ id: `${u.id}:`, ...base, tenant: u.isSystemAdmin ? 'Platform' : '—', tenantCode: null, role: u.isSystemAdmin ? 'Operator' : '—', teams: [] }); continue; }
    for (const w of u.workspaces) {
      const teams = (((w.workspace.settings as any)?.access?.teams || []) as any[]).filter(t => (t.members || []).includes(u.id)).map(t => t.name);
      rows.push({ id: `${u.id}:${w.workspace.id}`, ...base, tenant: w.workspace.name, tenantCode: w.workspace.slug, tenantId: w.workspace.id, role: w.role[0] + w.role.slice(1).toLowerCase(), teams });
    }
  }
  return rows;
}

/** Password reset by link: the password is cleared and a one-time link (24 h) is made; the operator copies it, it is never shown on screen. */
export async function resetLink(id: string, tenantCode?: string | null) {
  const { createHash, randomBytes } = await import('crypto');
  const u = await prisma.user.findUnique({ where: { id } }); if (!u) throw new ValidationError('No such user');
  await prisma.user.update({ where: { id }, data: { password: null as any } });
  const token = randomBytes(32).toString('base64url');
  await prisma.systemSetting.create({ data: { key: `operator-setup:${createHash('sha256').update(token).digest('hex')}`, value: { userId: id, expiresAt: new Date(Date.now() + 24 * 3_600_000).toISOString() } as any } });
  const { publicOrigin } = await import('../utils/public-url.js');
  return { link: `${publicOrigin()}/${tenantCode || 'admin'}/idp/setup/${token}` };
}

/** Remove a person from one tenant (stamped in the platform audit; Undo puts them back with the same role). */
export async function removeFromTenant(userId: string, workspaceId: string) {
  const m = await prisma.workspaceMember.findFirst({ where: { userId, workspaceId } }); if (!m) throw new ValidationError('Not a member of that tenant');
  await prisma.workspaceMember.delete({ where: { id: m.id } });
  return { userId, workspaceId, role: m.role };
}
export async function restoreToTenant(userId: string, workspaceId: string, role: string) {
  await prisma.workspaceMember.create({ data: { userId, workspaceId, role: role as any } }).catch(() => {});
  return { userId, workspaceId, role };
}

/** Invite a person into a tenant (and a team): the account waits for its password; the operator copies the one-time link. */
export async function inviteUser(body: { email: string; name?: string; workspaceId: string; teamId?: string }) {
  const email = String(body.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new ValidationError('Give an e-mail address');
  const w = await prisma.workspace.findFirst({ where: { OR: [{ id: String(body.workspaceId) }, { slug: String(body.workspaceId) }] } }); if (!w) throw new ValidationError('Pick a tenant');
  let u = await prisma.user.findUnique({ where: { email } });
  if (!u) u = await prisma.user.create({ data: { email, name: String(body.name || '').trim() || email.split('@')[0], password: null as any } });
  if (!(await prisma.workspaceMember.findFirst({ where: { userId: u.id, workspaceId: w.id } }))) await prisma.workspaceMember.create({ data: { userId: u.id, workspaceId: w.id, role: 'MEMBER' as any } });
  if (body.teamId) {
    const st: any = (w.settings as any) || {}; const acc = st.access || {};
    acc.teams = (acc.teams || []).map((t: any) => t.id === body.teamId ? { ...t, members: Array.from(new Set([...(t.members || []), u!.id])) } : t);
    await prisma.workspace.update({ where: { id: w.id }, data: { settings: { ...st, access: acc } } });
  }
  const r = u.password ? { link: null } : await resetLink(u.id, w.slug);
  return { userId: u.id, email, ...r };
}
