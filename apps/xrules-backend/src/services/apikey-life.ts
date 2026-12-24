// How long an API key lasts: the most days an organization allows (only where it set one), and a new key in the place of an old
// one while both work, so a caller can change over without a moment in which its calls are refused.
import { prisma } from '../config/database.js';
import { ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';

const DAY = 86_400_000;
const MOST = 3650;
/** Days the old key goes on working when nothing else is asked for, and the most that may be asked for. */
const OVERLAP = 7, OVERLAP_MOST = 30;
const nothing = (v: unknown) => v === undefined || v === null || v === '' || v === 0;
const maxOf = (settings: any): number | null => { const n = settings?.apiKeyMaxDays; return Number.isInteger(n) && n > 0 ? n : null; };
export const maxDays = async (workspaceId: string) => maxOf((await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } }))?.settings);

/** The setting as sent by the Studio: undefined = not sent, null = no limit. */
export function askedMaxDays(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const n = Number(v); if (!(Number.isInteger(n) && n >= 1 && n <= MOST)) throw new ValidationError(`API keys end after 1 to ${MOST} days, or never`);
  return n;
}
const over = (max: number) => new ValidationError(`API keys of this organization end after at most ${max} days`);

/** When a new key ends. No days = it never does, which is refused where the organization set a limit. */
export function endOf(days: unknown, max: number | null, now = Date.now()): Date | null {
  if (nothing(days)) { if (max) throw over(max); return null; }
  const n = Number(days); if (!(n > 0 && n <= 36_500)) throw new ValidationError('expiresInDays must be a number of days, or empty for a key that does not end');
  if (max && n > max) throw over(max);
  return new Date(now + n * DAY);
}
/** Another end for a key there is. A limit set later changes no key by itself, so an end that stays as it was is let through. */
export function newEnd(asked: unknown, was: Date | null, max: number | null, now = Date.now()): Date | null {
  const at = nothing(asked) ? null : new Date(String(asked));
  if (at && isNaN(+at)) throw new ValidationError('expiresAt must be a date, or null for a key that does not end');
  const same = (at ? +at : null) === (was ? +was : null);
  if (max && !same && (!at || +at > now + max * DAY)) throw over(max);
  return at;
}

/** An entry in the audit trail about a key: what was done, never the key or its hash. */
export const keyAudit = (action: string, k: { id: string; workspaceId: string; name: string; prefix: string }, user: AuthUser, details: Record<string, any> = {}) =>
  ({ data: { workspaceId: k.workspaceId, userId: user.userId, action: `api_key.${action}`, resource: 'member', resourceId: k.id, details: { name: k.name, prefix: k.prefix, ...details } } });
export const iso = (d: Date | null | undefined) => d?.toISOString() || null;

/**
 * A new key with the name and the limits of an old one, which goes on working for `overlapDays` more, or until its own end if that is
 * sooner. The key itself is in the answer once, as with any new key. Two people who press it at once make one new key.
 */
export async function rotateApiKey(id: string, data: { overlapDays?: unknown; expiresInDays?: unknown }, user: AuthUser, tenantId?: string) {
  const keys = await import('./apikeys.service.js'); const old = await keys.managedKey(id, user, tenantId, 'rotate');
  const days = data?.overlapDays === undefined || data.overlapDays === null || data.overlapDays === '' ? OVERLAP : Number(data.overlapDays);
  if (!(Number.isInteger(days) && days >= 0 && days <= OVERLAP_MOST)) throw new ValidationError(`The old key goes on working for 0 to ${OVERLAP_MOST} days`);
  if (!old.active) throw new ValidationError('This key is off: turn it on first, or make a new key');
  const taken = () => new ValidationError('This key was replaced already');
  if (old.replacedById && await prisma.apiKey.findFirst({ where: { id: old.replacedById, workspaceId: old.workspaceId }, select: { id: true } })) throw taken();
  const max = await maxDays(old.workspaceId); const now = Date.now();
  // without a word about it the new key lasts as long as the old one did, so that one with an end does not become one without
  const lasted = old.expiresAt ? Math.max(1, Math.round((+old.expiresAt - +old.createdAt) / DAY)) : null;
  const expiresAt = endOf(data?.expiresInDays === undefined && lasted ? Math.min(lasted, max ?? lasted) : data?.expiresInDays, max, now);
  const last = new Date(now + days * DAY); const endsAt = old.expiresAt && +old.expiresAt < +last ? old.expiresAt : last;
  const made = keys.newKey(); const { cuid } = await import('../utils/cuid.js'); const newId = cuid();
  const k = await prisma.$transaction(async tx => {
    // the old one first: whoever comes second finds it replaced, and makes nothing
    const { count } = await tx.apiKey.updateMany({ where: { id: old.id, active: true, replacedById: old.replacedById }, data: { replacedById: newId, expiresAt: endsAt } });
    if (!count) throw taken();
    const n = await tx.apiKey.create({ data: { id: newId, name: old.name, keyHash: made.keyHash, prefix: made.prefix, scopes: old.scopes, projectIds: old.projectIds, specIds: old.specIds, operationIds: old.operationIds, rateLimitPerMin: old.rateLimitPerMin, systemName: old.systemName, expiresAt, workspaceId: old.workspaceId, createdById: user.userId } });
    await tx.auditLog.create(keyAudit('rotate', old, user, { newKey: n.id, newPrefix: n.prefix, overlapDays: days, endsAt: iso(endsAt), newEndsAt: iso(expiresAt) }));
    return n;
  });
  keys.forgetApiKeys();
  return { ...keys.shownOnce(k, made.key), replaces: { id: old.id, prefix: old.prefix, endsAt: iso(endsAt) } };
}

/** The keys that took the place of these and are still there. One whose new key was deleted counts as not replaced: it can be replaced again. */
export async function newKeysOf(workspaceId: string, ks: { replacedById?: string | null }[]): Promise<Set<string>> {
  const ids = ks.map(k => k.replacedById).filter((x): x is string => !!x); if (!ids.length) return new Set();
  return new Set((await prisma.apiKey.findMany({ where: { workspaceId, id: { in: ids } }, select: { id: true } })).map(k => k.id));
}

/** Did this key take the place of that one, straight or by way of others? Then it reads back the decisions the old one made. */
export async function tookPlaceOf(oldId: string | null, k: { keyId: string; workspaceId: string }): Promise<boolean> {
  for (let id = oldId, i = 0; id && i < 10; i++) {
    const next: string | null | undefined = (await prisma.apiKey.findFirst({ where: { id, workspaceId: k.workspaceId }, select: { replacedById: true } }))?.replacedById;
    if (next === k.keyId) return true; id = next ?? null;
  }
  return false;
}

/**
 * Keys that end within so many days, for the alert. One that ended already is no longer a warning. One that was replaced counts only
 * while somebody still calls with it: then a caller has not changed over yet.
 */
export async function endingKeys(workspaceId: string, days: number, now = Date.now()): Promise<string[]> {
  const ks = await prisma.apiKey.findMany({ where: { workspaceId, active: true, expiresAt: { not: null, gt: new Date(now), lte: new Date(now + days * DAY) } } });
  const there = await newKeysOf(workspaceId, ks); const replaced = (k: { replacedById: string | null }) => !!k.replacedById && there.has(k.replacedById);
  return ks.filter(k => !replaced(k) || (k.lastUsedAt && +k.lastUsedAt > now - DAY))
    .map(k => `${k.name} expires ${k.expiresAt!.toISOString().slice(0, 10)}${replaced(k) ? ' (replaced, still in use)' : ''}`);
}
