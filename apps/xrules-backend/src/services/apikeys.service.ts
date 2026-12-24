import crypto from 'crypto';
import type { Request, Response } from 'express';
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ForbiddenError, UnauthorizedError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { overLimit, RATE_LIMITED } from '../middleware/rateLimit.js';
import { endOf, iso, keyAudit, maxDays, newEnd, newKeysOf } from './apikey-life.js';

const KEY_PREFIX = 'xr_live_';

function generateKey(): string {
  return KEY_PREFIX + crypto.randomBytes(24).toString('base64url');
}

function hashKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

/** A new key: itself, what is stored of it, and the start by which people tell it from others. */
export function newKey() { const key = generateKey(); return { key, keyHash: hashKey(key), prefix: key.substring(0, KEY_PREFIX.length + 8) + '...' }; }
/** A key just made. The raw key is in this answer only: never stored, never shown again. */
export const shownOnce = (k: any, key: string) => ({
  id: k.id, name: k.name, key, prefix: k.prefix, scopes: k.scopes, specIds: k.specIds, operationIds: k.operationIds || [],
  rateLimitPerMin: k.rateLimitPerMin, systemName: k.systemName, expiresAt: iso(k.expiresAt), createdAt: k.createdAt.toISOString(),
});

export async function listApiKeys(workspaceSlug: string, user: AuthUser, projectIdOrSlug?: string, q: Record<string, any> = {}) {
  const workspace = await prisma.workspace.findUnique({ where: { slug: workspaceSlug } });
  if (!workspace) throw new NotFoundError('Workspace');

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: workspace.id, userId: user.userId },
  });
  if (!membership) throw new ForbiddenError('Access denied');

  // seen from a project: only the keys that may call that project's APIs (keys limited to other projects or to
  // APIs that run other projects' flows are left out); "_all" or none = the tenant-level list
  let where: any = { workspaceId: workspace.id };
  let projectIdsOf: Map<string, Set<string>> | null = null;
  if (projectIdOrSlug && projectIdOrSlug !== '_all') {
    const { projectScope } = await import('../platform/scope.js');
    const [pid] = await projectScope(projectIdOrSlug, user);
    const p = await prisma.project.findUnique({ where: { id: pid }, select: { workspaceId: true } });
    if (p?.workspaceId !== workspace.id) throw new NotFoundError('Project');
    const ops = await prisma.apiOperation.findMany({ where: { spec: { project: { workspaceId: workspace.id } } }, select: { specId: true, flow: { select: { projectId: true } } } });
    projectIdsOf = new Map();
    for (const o of ops) { const s = projectIdsOf.get(o.specId) ?? new Set<string>(); if (o.flow?.projectId) s.add(o.flow.projectId); projectIdsOf.set(o.specId, s); }
    const specs = [...projectIdsOf].filter(([, s]) => s.has(pid)).map(([id]) => id);
    where = { workspaceId: workspace.id, OR: [{ projectIds: { has: pid } }, { specIds: { hasSome: specs } }, { AND: [{ projectIds: { isEmpty: true } }, { specIds: { isEmpty: true } }] }] };
  }
  const LQ = await import('../platform/listquery.js');
  const res = LQ.wantsEnvelope(q) ? await LQ.runList<any>(prisma.apiKey, LQ.parseList(LQ.SPECS.apiKeys, q, where), { include: { createdBy: { select: { id: true, name: true, email: true } } } }) : null;
  const keys = res ? res.items : await prisma.apiKey.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    include: { createdBy: { select: { id: true, name: true, email: true } } },
  });

  const there = await newKeysOf(workspace.id, keys);
  const items = keys.map((k: any) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    scopes: k.scopes,
    specIds: k.specIds, operationIds: (k as any).operationIds || [],
    rateLimitPerMin: k.rateLimitPerMin,
    active: k.active,
    systemName: k.systemName,
    expiresAt: k.expiresAt?.toISOString() || null,
    lastUsedAt: k.lastUsedAt?.toISOString() || null,
    replacedById: there.has(k.replacedById) ? k.replacedById : null,
    createdBy: k.createdBy,
    projectIds: k.projectIds,
    createdAt: k.createdAt.toISOString(),
  }));
  return res ? { ...res, items } : items;
}

export async function createApiKey(
  data: { name: string; scopes?: string[]; expiresInDays?: number | null; workspaceSlug?: string; specIds?: string[]; operationIds?: string[]; rateLimitPerMin?: number; systemName?: string },
  user: AuthUser,
) {
  if (!data.name) throw new ValidationError('Name is required');

  const workspaceSlug = data.workspaceSlug || user.tenantId;
  const workspace = await prisma.workspace.findUnique({ where: { slug: workspaceSlug || '' } });
  if (!workspace) throw new NotFoundError('Workspace');

  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId: workspace.id, userId: user.userId },
  });
  if (!membership || !['OWNER', 'ADMIN'].includes(membership.role)) {
    throw new ForbiddenError('Only OWNER/ADMIN can create API keys');
  }
  await (await import('./access.service.js')).assertCapable(user, 'manage_api_keys', { workspaceId: workspace.id });

  const expiresAt = endOf(data.expiresInDays, await maxDays(workspace.id));
  const { key: rawKey, keyHash, prefix } = newKey();

  // the key and its audit entry go together, as in deleting one: the raw key is not lost to an entry that could not be written
  const apiKey = await prisma.$transaction(async tx => {
    const k = await tx.apiKey.create({
      data: {
        name: data.name,
        keyHash,
        prefix,
        scopes: data.scopes || ['execute'],
        expiresAt,
        specIds: data.specIds || [], operationIds: data.operationIds || [],
        rateLimitPerMin: data.rateLimitPerMin || 600,
        systemName: data.systemName,
        workspaceId: workspace.id,
        createdById: user.userId,
      },
    });
    await tx.auditLog.create(keyAudit('create', k, user, { systemName: k.systemName, scopes: k.scopes, expiresAt: iso(k.expiresAt) }));
    return k;
  });

  return shownOnce(apiKey, rawKey);
}

/** A key of the tenant the request is in, for a user who may manage keys. A key of another tenant is not found. */
export async function managedKey(id: string, user: AuthUser, tenantId: string | undefined, verb: string) {
  const apiKey = tenantId ? await prisma.apiKey.findFirst({ where: { id, workspaceId: tenantId } }) : null;
  if (!apiKey) throw new NotFoundError('API Key');
  const membership = await prisma.workspaceMember.findFirst({ where: { workspaceId: apiKey.workspaceId, userId: user.userId } });
  if (!membership) throw new NotFoundError('API Key');
  if (!['OWNER', 'ADMIN'].includes(membership.role)) throw new ForbiddenError(`Only OWNER/ADMIN can ${verb} API keys`);
  await (await import('./access.service.js')).assertCapable(user, 'manage_api_keys', { workspaceId: apiKey.workspaceId });
  return apiKey;
}

/** Change which APIs a key may call, its limit, expiry, or switch it on/off. */
export async function updateApiKey(id: string, data: { specIds?: string[]; operationIds?: string[]; rateLimitPerMin?: number; active?: boolean; systemName?: string; expiresAt?: string | null; name?: string }, user: AuthUser, tenantId?: string) {
  const was = await managedKey(id, user, tenantId, 'change');
  const u: any = {};
  for (const k of ['specIds', 'operationIds', 'rateLimitPerMin', 'active', 'systemName', 'name'] as const) if ((data as any)[k] !== undefined) u[k] = (data as any)[k];
  if (data.expiresAt !== undefined) u.expiresAt = newEnd(data.expiresAt, was.expiresAt, await maxDays(was.workspaceId));
  const fields = Object.keys(u).filter(f => JSON.stringify((was as any)[f] ?? null) !== JSON.stringify(u[f] ?? null));
  const k = await prisma.$transaction(async tx => {
    const now = await tx.apiKey.update({ where: { id }, data: u });
    if (fields.length) await tx.auditLog.create(keyAudit('update', now, user, { fields, active: now.active, expiresAt: iso(now.expiresAt) }));
    return now;
  });
  forgetApiKeys();
  return { id: k.id, name: k.name, prefix: k.prefix, specIds: k.specIds, operationIds: (k as any).operationIds || [], rateLimitPerMin: k.rateLimitPerMin, active: k.active, systemName: k.systemName, expiresAt: k.expiresAt?.toISOString() || null, lastUsedAt: k.lastUsedAt?.toISOString() || null };
}

/** Delete a key for good. The key and its audit entry go together: no entry, no deletion. */
export async function deleteApiKey(id: string, user: AuthUser, tenantId?: string) {
  const k = await managedKey(id, user, tenantId, 'delete');
  await prisma.$transaction([
    prisma.apiKey.delete({ where: { id: k.id } }),
    prisma.auditLog.create({ data: { workspaceId: k.workspaceId, userId: user.userId, action: 'api_key.delete', resource: 'member', resourceId: k.id,
      details: { name: k.name, prefix: k.prefix, systemName: k.systemName, scopes: k.scopes, active: k.active, lastUsedAt: k.lastUsedAt?.toISOString() || null, createdAt: k.createdAt.toISOString() } } }),
  ]);
  forgetApiKeys();
}

/**
 * Validate an API key from request header. Returns workspace info if valid.
 */
// Every call used to read the key and then UPDATE its lastUsedAt. Concurrent calls on one key all wait on that
// same row lock, which capped a key at ~40 calls/s. The key is now kept in memory for a short while and
// lastUsedAt is written at most once a minute, off the request path.
const KEY_TTL_MS = 15_000, LAST_USED_EVERY_MS = 60_000;
const keyCache = new Map<string, { at: number; key: any }>();
const lastUsedWritten = new Map<string, number>();
export function forgetApiKeys() { keyCache.clear(); }

export async function validateApiKey(rawKey: string) {
  if (!rawKey.startsWith(KEY_PREFIX)) return null;

  const keyHash = hashKey(rawKey);
  const now = Date.now();
  let hit = keyCache.get(keyHash);
  if (!hit || now - hit.at > KEY_TTL_MS) {
    const found = await prisma.apiKey.findUnique({ where: { keyHash }, include: { workspace: true } });
    hit = { at: now, key: found };
    keyCache.set(keyHash, hit);
  }
  const apiKey = hit.key;

  if (!apiKey) return null;
  if (apiKey.active === false) return null;

  // Check expiration
  if (apiKey.expiresAt && apiKey.expiresAt < new Date()) return null;

  if (now - (lastUsedWritten.get(apiKey.id) || 0) > LAST_USED_EVERY_MS) {
    lastUsedWritten.set(apiKey.id, now);
    prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsedAt: new Date(now) } }).catch(() => lastUsedWritten.delete(apiKey.id));
  }

  return {
    keyId: apiKey.id,
    workspaceId: apiKey.workspace.id,
    workspaceSlug: apiKey.workspace.slug,
    scopes: apiKey.scopes,
    specIds: apiKey.specIds, operationIds: (apiKey as any).operationIds || [], projectIds: apiKey.projectIds,
    rateLimitPerMin: apiKey.rateLimitPerMin,
    prefix: apiKey.prefix,
  };
}

// ---------------------------------------------------------------- what a key may do: the one check of every public route
/** The limits an admin set on a key (validateApiKey gives them). Empty lists = no limit. */
export interface KeyLimits { keyId: string; workspaceId: string; scopes: string[]; specIds?: string[]; operationIds?: string[]; projectIds?: string[]; rateLimitPerMin?: number | null }

/**
 * May this key make this call: its scope, not limited to chosen REST APIs (`apis`: a route those keys may use too), and inside
 * its calls a minute? null = yes. Asked before anything is looked up, so a refusal does not tell which names exist.
 */
export function keyRefusal(req: Request, res: Response, k: KeyLimits, o: { scope?: 'execute' | 'read'; apis?: boolean } = {}): { status: number; code: string; message: string } | null {
  const scope = o.scope ?? 'execute';
  if (!k.scopes?.includes(scope)) return { status: 403, code: 'FORBIDDEN', message: `API key does not have ${scope} scope` };
  if (!o.apis && (k.specIds?.length || k.operationIds?.length)) return { status: 403, code: 'KEY_LIMITED_TO_APIS', message: 'This API key may only call its REST APIs' };
  return overLimit(req, res, k) ? { status: 429, ...RATE_LIMITED } : null;
}

/** What a key may name, as a filter on rows with a project: inside its organization and, for a key that has them, its projects. Anything else is not found. */
export const keyReach = (k: Pick<KeyLimits, 'workspaceId' | 'projectIds'>) => ({ project: { workspaceId: k.workspaceId }, ...(k.projectIds?.length && { projectId: { in: k.projectIds } }) });
/** The same for something known by its project's id (a product, a decision). */
export async function keyReaches(k: Pick<KeyLimits, 'workspaceId' | 'projectIds'>, projectId: string | null | undefined): Promise<boolean> {
  if (!projectId || (k.projectIds?.length && !k.projectIds.includes(projectId))) return false;
  return (await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }))?.workspaceId === k.workspaceId;
}

/** The key of this request, once it may make the call; throws the refusal. */
export async function keyToRun(req: Request, res: Response, o?: Parameters<typeof keyRefusal>[3]): Promise<KeyLimits> {
  const raw = req.headers['x-api-key'];
  if (!raw) throw new UnauthorizedError('X-API-Key header is required');
  const k = await validateApiKey(String(raw));
  if (!k) throw new AppError('INVALID_API_KEY', 'Invalid or expired API key', 401);
  const no = keyRefusal(req, res, k, o);
  if (no) throw new AppError(no.code, no.message, no.status);
  return k;
}
