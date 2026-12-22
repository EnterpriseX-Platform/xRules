// Callers still on the old public addresses (/xrules-api/..., /api/{tenant}/{name}/v{n}/...). New: /{tenant}/v{n}/decisions[/{name}].
// Every answer on an old address carries Deprecation, Sunset and Link (the new address); the Monitor page lists who is still calling.
import type { Request, Response, NextFunction } from 'express';
import { LEGACY_SUNSET, publicOrigin, isReservedTenant } from '../utils/public-url.js';

type Caller = { tenant: string | null; oldPath: string; newPath: string; key: string | null; ip: string; agent: string; count: number; firstAt: string; lastAt: string };
// Counted in memory per copy of the API and added to one stored rollup (system setting "legacy-callers") every 30 s,
// so the list survives restarts and covers every copy.
const pending = new Map<string, Caller>();
const SETTING = 'legacy-callers';
const MAX = 2000;
const keyOf = (c: { tenant: string | null; oldPath: string; key: string | null; ip: string }) => `${c.tenant}|${c.oldPath}|${c.key ?? c.ip}`;

export function record(c: Omit<Caller, 'count' | 'firstAt' | 'lastAt'>) {
  const k = keyOf(c); const now = new Date().toISOString();
  const hit = pending.get(k);
  if (hit) { hit.count++; hit.lastAt = now; hit.agent = c.agent; return; }
  pending.set(k, { ...c, count: 1, firstAt: now, lastAt: now });
}

async function flush() {
  if (!pending.size) return;
  const batch = [...pending.values()]; pending.clear();
  const { prisma } = await import('../config/database.js');
  try {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`select pg_advisory_xact_lock(424242)`);          // one writer at a time across copies
      const row = await tx.systemSetting.findUnique({ where: { key: SETTING } });
      const all: Record<string, Caller> = ((row?.value as any) || {}) as any;
      for (const c of batch) {
        const k = keyOf(c); const o = all[k];
        all[k] = o ? { ...o, count: o.count + c.count, lastAt: c.lastAt > o.lastAt ? c.lastAt : o.lastAt, agent: c.agent, newPath: c.newPath || o.newPath } : c;
      }
      const keep = Object.entries(all).sort((a, b) => b[1].lastAt.localeCompare(a[1].lastAt)).slice(0, MAX);
      const value = Object.fromEntries(keep) as any;
      await tx.systemSetting.upsert({ where: { key: SETTING }, create: { key: SETTING, value }, update: { value } });
    });
  } catch { for (const c of batch) { const k = keyOf(c); const o = pending.get(k); pending.set(k, o ? { ...o, count: o.count + c.count } : c); } }
}
setInterval(() => { flush().catch(() => {}); }, 30_000).unref();

/** Old callers of one tenant, most recent first (stored rollup plus what this copy has not written yet). */
export async function list(tenant: string) {
  await flush().catch(() => {});
  const { prisma } = await import('../config/database.js');
  const row = await prisma.systemSetting.findUnique({ where: { key: SETTING } }).catch(() => null);
  const all = Object.values(((row?.value as any) || {}) as Record<string, Caller>);
  return all.filter(c => c.tenant === tenant).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** The new address for an old one: /api/{tenant}/{name}/v{n}/… → /{tenant}/v{n}/decisions/{name}. Null when it has no tenant yet. */
export function newPathFor(path: string, tenantHint?: string | null): string | null {
  const parts = path.split('/');                                      // ['', 'api', a, b, c, ...]
  if (parts[1] !== 'api') return null;
  if (parts[2] === 'v1') return parts[3] === 'rules' && parts[4] && tenantHint ? `/${tenantHint}/v1/decisions/${parts[4]}` : null;   // /api/v1/rules/{rule}/execute
  if (/^v\d+$/.test(parts[3] || '')) return tenantHint ? `/${tenantHint}/${parts[3]}/decisions/${parts[2]}` : null;   // /api/{name}/v{n}
  // the old gateway was published as /api/{tenant}/decide/v{n}/{product}; it is now POST /{tenant}/v{n}/decisions (product in the body)
  if (/^v\d+$/.test(parts[4] || '') && !isReservedTenant(parts[2])) return `/${parts[2]}/${parts[4]}/decisions${parts[3] === 'decide' ? '' : `/${parts[3]}`}`;
  return null;
}

/** Marks answers on old public addresses. The /xrules-api ingress sets X-Forwarded-Prefix: /xrules-api. */
export function legacyHeaders(req: Request, res: Response, next: NextFunction) {
  const prefix = String(req.headers['x-forwarded-prefix'] || '');
  const viaOldPrefix = prefix === '/xrules-api';
  const p = req.path;
  if (!p.startsWith('/api/')) return next();
  // new public paths arrive from the ingress as /api/{tenant}/v{n}/...; anything else under /api is an old address
  const parts = p.split('/');
  if (!viaOldPrefix && /^v\d+$/.test(parts[3] || '') && !/^v\d+$/.test(parts[2] || '') && ['decisions', 'scores', 'predictions', 'openapi.json'].includes(parts[4] || '')) return next();
  if (!viaOldPrefix && parts[2] === 'v1') return next();
  res.setHeader('Deprecation', 'true');
  res.setHeader('Sunset', new Date(`${LEGACY_SUNSET}T00:00:00Z`).toUTCString());
  res.on('finish', () => {
    const tenant = (req as any).apiTenant || (req as any).apiKey?.workspaceSlug || null;
    const np = newPathFor(p, tenant);
    record({ tenant, oldPath: `${viaOldPrefix ? '/xrules-api' : ''}${p}`, newPath: np || '', key: (req as any).apiKeyPrefix || null, ip: req.ip || '', agent: String(req.headers['user-agent'] || '').slice(0, 120) });
  });
  // the tenant of an un-tenanted path is known only after the key is read; say where the new address lives
  const np = newPathFor(p, null);
  res.setHeader('Link', `<${publicOrigin(`${req.protocol}://${req.get('host')}`)}${np || '/{tenant}/v1/decisions'}>; rel="successor-version"`);
  next();
}
