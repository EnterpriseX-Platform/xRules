import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { UnauthorizedError, NotFoundError, ForbiddenError } from '../utils/errors.js';

export interface JWTPayload {
  userId: string;
  email: string;
  username: string;
  tenantId: string;
  roles: string[];
  groups?: string[];   // directory / IdP groups from single sign-on (Teams › AD groups)
  sso?: boolean;
  iss: string;
  aud: string;
}

const REFUSED = 'Username or password is incorrect';
/** A full e-mail names one account; a username is the part before the @, and names an account only when exactly one has it. */
export async function accountOf(typed: string) {
  const v = String(typed || '').trim().toLowerCase();
  if (!v) return null;
  if (v.includes('@')) return prisma.user.findFirst({ where: { email: { equals: v, mode: 'insensitive' } } });
  const near = await prisma.user.findMany({ where: { email: { startsWith: `${v}@`, mode: 'insensitive' }, disabled: false }, take: 50 });
  const same = near.filter(u => u.email.toLowerCase().split('@')[0] === v);
  return same.length === 1 ? same[0] : null;
}

export async function login(username: string, password: string) {
  const user = await accountOf(username);
  if (!user?.password || !(await bcrypt.compare(String(password), user.password))) throw new UnauthorizedError(REFUSED);
  if (user.disabled) throw new ForbiddenError('This account is disabled');
  return issueTokens(user.id);
}

/** Tokens for a user who has proved who they are (password, or single sign-on with the IdP's groups). */
export async function issueTokens(userId: string, extra: { groups?: string[]; sso?: boolean } = {}) {
  const user = await prisma.user.findUnique({ where: { id: userId }, include: { workspaces: { include: { workspace: true } } } });
  if (!user) throw new UnauthorizedError('Invalid email or password');
  if (user.disabled) throw new ForbiddenError('This account is disabled');
  const active = user.workspaces.filter(w => !w.workspace.suspended);
  const defaultWorkspace = active[0]?.workspace;
  if (!defaultWorkspace) {
    throw new ForbiddenError(user.workspaces.length ? 'Your organization is suspended' : 'User has no organization assigned');
  }

  const role = active[0]?.role || 'MEMBER';
  const groups = extra.groups?.length ? extra.groups : undefined;

  const tokenPayload: JWTPayload = {
    userId: user.id,
    email: user.email,
    username: user.name || user.email,
    tenantId: defaultWorkspace.slug,
    roles: [role],
    ...(groups && { groups }),
    ...(extra.sso && { sso: true }),
    iss: 'xrules-studio',
    aud: 'xrules-api',
  };

  // Access token TTL — long enough for an interactive session without
  // pestering the user; refresh handles longer use.
  const accessToken = jwt.sign(tokenPayload, env.jwtSecret, { expiresIn: (env.jwtTtl || '1h') as any });
  // platform operators get a short session (8 hours) instead of the usual refresh window
  const refreshToken = jwt.sign({ userId: user.id, ...(groups && { groups }), ...(extra.sso && { sso: true }) }, env.jwtRefreshSecret, { expiresIn: (user.isSystemAdmin ? '8h' : (env.jwtRefreshTtl || '30d')) as any });

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role,
      tenantId: defaultWorkspace.slug,
      isSystemAdmin: user.isSystemAdmin,
    },
    workspace: {
      id: defaultWorkspace.id,
      slug: defaultWorkspace.slug,
      name: defaultWorkspace.name,
    },
  };
}

export async function getMe(userId: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      workspaces: {
        include: { workspace: true },
      },
    },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  const defaultWorkspace = user.workspaces[0];

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
    role: defaultWorkspace?.role || 'MEMBER',
    tenantId: defaultWorkspace?.workspace?.slug,
    isSystemAdmin: user.isSystemAdmin,
  };
}

export async function refreshAccessToken(refreshToken: string) {
  let payload: { userId: string; groups?: string[]; sso?: boolean };
  try {
    payload = jwt.verify(refreshToken, env.jwtRefreshSecret) as { userId: string; groups?: string[]; sso?: boolean };
  } catch {
    throw new UnauthorizedError('Invalid refresh token');
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    include: {
      workspaces: {
        include: { workspace: true },
      },
    },
  });

  if (!user) {
    throw new NotFoundError('User');
  }

  const defaultWorkspace = user.workspaces[0]?.workspace;
  const role = user.workspaces[0]?.role || 'MEMBER';

  const tokenPayload: JWTPayload = {
    userId: user.id,
    email: user.email,
    username: user.name || user.email,
    tenantId: defaultWorkspace?.slug || '',
    roles: [role],
    ...(payload.groups?.length && { groups: payload.groups }),
    ...(payload.sso && { sso: true }),
    iss: 'xrules-studio',
    aud: 'xrules-api',
  };

  const accessToken = jwt.sign(tokenPayload, env.jwtSecret, { expiresIn: (env.jwtTtl || '1h') as any });

  return { access_token: accessToken };
}
