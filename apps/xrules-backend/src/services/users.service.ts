import bcrypt from 'bcryptjs';
import { safeTenantSlug } from '../utils/public-url.js';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { ValidationError, UnauthorizedError, NotFoundError, ForbiddenError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import type { AuthUser } from '../middleware/auth.js';

export async function signup(data: { email: string; password: string; name: string }, opts: { bypassSwitch?: boolean } = {}) {
  if (!opts.bypassSwitch) {
    const row = await prisma.systemSetting.findUnique({ where: { key: 'allowSignup' } });
    if (row && row.value === false) throw new ForbiddenError('Sign-up is turned off. Ask an administrator for an account.');
  }
  if (!data.email || !data.password || !data.name) {
    throw new ValidationError('Email, password, and name are required');
  }

  if (data.password.length < 6) {
    throw new ValidationError('Password must be at least 6 characters');
  }

  const existing = await prisma.user.findUnique({ where: { email: data.email } });
  if (existing) {
    throw new ValidationError('Email already registered');
  }

  const hashedPassword = await bcrypt.hash(data.password, 10);

  // Create user + default workspace in transaction
  const result = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        email: data.email,
        name: data.name,
        password: hashedPassword,
      },
    });

    // Create the user's tenant — named as typed on the sign-up form
    const tenantName = String((data as any).workspaceName || (data as any).tenantName || '').trim() || `${data.name}'s tenant`;
    const baseSlug = safeTenantSlug(generateSlug(tenantName) || generateSlug(data.name));
    let slug = baseSlug;
    let counter = 1;
    while (await tx.workspace.findUnique({ where: { slug } })) {
      slug = `${baseSlug}-${counter}`;
      counter++;
    }

    const workspace = await tx.workspace.create({
      data: {
        name: tenantName,
        slug,
        members: { create: { userId: user.id, role: 'OWNER' } },
      },
    });

    return { user, workspace };
  });

  // Generate tokens
  const tokenPayload = {
    userId: result.user.id,
    email: result.user.email,
    username: result.user.name || result.user.email,
    tenantId: result.workspace.slug,
    roles: ['OWNER'],
    iss: 'xrules-studio',
    aud: 'xrules-api',
  };

  const accessToken = jwt.sign(tokenPayload, env.jwtSecret, { expiresIn: '15m' });
  const refreshToken = jwt.sign({ userId: result.user.id }, env.jwtRefreshSecret, { expiresIn: '7d' });

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    user: {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name,
      role: 'OWNER',
      tenantId: result.workspace.slug,
    },
  };
}

export async function updateProfile(userId: string, data: { name?: string; email?: string }) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw new NotFoundError('User');

  const updateData: any = {};
  if (data.name) updateData.name = data.name;
  if (data.email && data.email !== user.email) {
    const existing = await prisma.user.findUnique({ where: { email: data.email } });
    if (existing) throw new ValidationError('Email already in use');
    updateData.email = data.email;
  }

  const updated = await prisma.user.update({
    where: { id: userId },
    data: updateData,
  });

  return { id: updated.id, email: updated.email, name: updated.name };
}

export async function changePassword(userId: string, data: { currentPassword: string; newPassword: string }) {
  if (!data.currentPassword || !data.newPassword) {
    throw new ValidationError('Current and new passwords are required');
  }
  if (data.newPassword.length < 6) {
    throw new ValidationError('New password must be at least 6 characters');
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.password) throw new NotFoundError('User');

  const valid = await bcrypt.compare(data.currentPassword, user.password);
  if (!valid) throw new UnauthorizedError('Current password is incorrect');

  const hashed = await bcrypt.hash(data.newPassword, 10);
  await prisma.user.update({ where: { id: userId }, data: { password: hashed } });
}

export async function listMembers(workspaceId: string, user: AuthUser) {
  const workspace = await prisma.workspace.findFirst({
    where: { OR: [{ id: workspaceId }, { slug: workspaceId }] },
  });
  if (!workspace) throw new NotFoundError('Tenant');

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: workspace.id, userId: user.userId },
  });
  if (!membership) throw new NotFoundError('Tenant');

  const members = await prisma.workspaceMember.findMany({
    where: { workspaceId: workspace.id },
    include: { user: { select: { id: true, name: true, email: true, image: true } } },
    orderBy: { createdAt: 'asc' },
  });

  return members.map(m => ({
    id: m.id,
    userId: m.userId,
    name: m.user.name,
    email: m.user.email,
    image: m.user.image,
    role: m.role,
    joinedAt: m.createdAt.toISOString(),
  }));
}

const ROLES = ['VIEWER', 'MEMBER', 'INTEGRATOR', 'ADMIN', 'OWNER'];

/** The membership a person may change or remove: one of this tenant, and never of someone above their own role. */
async function memberToChange(workspaceId: string, memberId: string, user: AuthUser, what: string) {
  const workspace = await prisma.workspace.findFirst({
    where: { OR: [{ id: workspaceId }, { slug: workspaceId }] },
  });
  if (!workspace) throw new NotFoundError('Tenant');

  const mine = await prisma.workspaceMember.findFirst({
    where: { workspaceId: workspace.id, userId: user.userId },
  });
  if (!mine) throw new NotFoundError('Tenant');
  if (!['OWNER', 'ADMIN'].includes(mine.role)) throw new ForbiddenError(`Only OWNER/ADMIN can ${what}`);

  const member = await prisma.workspaceMember.findFirst({ where: { id: memberId, workspaceId: workspace.id } });
  if (!member) throw new NotFoundError('Member');
  if (member.role === 'OWNER' && mine.role !== 'OWNER') throw new ForbiddenError('Only an owner can change owners');
  return { mine, member };
}

async function assertNotLastOwner(member: { workspaceId: string; role: string }) {
  if (member.role === 'OWNER' && (await prisma.workspaceMember.count({ where: { workspaceId: member.workspaceId, role: 'OWNER' } })) <= 1) throw new ValidationError('A tenant needs at least one owner');
}

export async function updateMemberRole(workspaceId: string, memberId: string, role: string, user: AuthUser) {
  const { mine, member } = await memberToChange(workspaceId, memberId, user, 'change roles');
  const next = String(role ?? '').toUpperCase();
  if (!ROLES.includes(next)) throw new ValidationError(`Role must be one of ${ROLES.join(', ')}`);
  if (ROLES.indexOf(next) > ROLES.indexOf(mine.role)) throw new ForbiddenError('You cannot give a role above your own');
  if (next !== 'OWNER') await assertNotLastOwner(member);

  const updated = await prisma.workspaceMember.update({
    where: { id: member.id },
    data: { role: next as any },
    include: { user: { select: { id: true, name: true, email: true } } },
  });

  return { id: updated.id, userId: updated.userId, name: updated.user.name, email: updated.user.email, role: updated.role };
}

export async function removeMember(workspaceId: string, memberId: string, user: AuthUser) {
  const { member } = await memberToChange(workspaceId, memberId, user, 'remove members');
  await assertNotLastOwner(member);
  await prisma.workspaceMember.delete({ where: { id: member.id } });
}
