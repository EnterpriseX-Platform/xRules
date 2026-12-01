// Callers still on the old public addresses (/xrules-api/..., /api/{tenant}/{name}/v{n}/...). New: /{tenant}/v{n}/decisions[/{name}].
// Every answer on an old address carries Deprecation, Sunset and Link (the new address); the Monitor page lists who is still calling.
import type { Request, Response, NextFunction } from 'express';
import { LEGACY_SUNSET, publicOrigin, isReservedTenant } from '../utils/public-url.js';

type Caller = { tenant: string | null; oldPath: string; newPath: string; key: string | null; ip: string; agent: string; count: number; firstAt: string; lastAt: string };
const callers = new Map<string, Caller>();
const MAX = 2000;

/** The new address for an old one: /api/{tenant}/{name}/v{n}/… → /{tenant}/v{n}/decisions/{name}. Null when it has no tenant yet. */
export function newPathFor(path: string, tenantHint?: string | null): string | null {
  const parts = path.split('/');                                      // ['', 'api', a, b, c, ...]
  if (parts[1] !== 'api' || parts[2] === 'v1') return null;           // /api/v1/... (rule APIs) has no new address yet
  if (/^v\d+$/.test(parts[3] || '')) return tenantHint ? `/${tenantHint}/${parts[3]}/decisions/${parts[2]}` : null;   // /api/{name}/v{n}
  // the old gateway was published as /api/{tenant}/decide/v{n}/{product}; it is now POST /{tenant}/v{n}/decisions (product in the body)
  if (/^v\d+$/.test(parts[4] || '') && !isReservedTenant(parts[2])) return `/${parts[2]}/${parts[4]}/decisions${parts[3] === 'decide' ? '' : `/${parts[3]}`}`;
  return null;
}

export function record(c: Omit<Caller, 'count' | 'firstAt' | 'lastAt'>) {
  const k = `${c.tenant}|${c.oldPath}|${c.key ?? c.ip}`;
  const now = new Date().toISOString();
  const hit = callers.get(k);
  if (hit) { hit.count++; hit.lastAt = now; hit.agent = c.agent; return; }
  if (callers.size >= MAX) callers.delete(callers.keys().next().value as string);
  callers.set(k, { ...c, count: 1, firstAt: now, lastAt: now });
}

/** Old callers of one tenant, most recent first. */
export function list(tenant: string) {
  return [...callers.values()].filter(c => c.tenant === tenant).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/** Marks answers on old public addresses. The /xrules-api ingress sets X-Forwarded-Prefix: /xrules-api. */
export function legacyHeaders(req: Request, res: Response, next: NextFunction) {
  const prefix = String(req.headers['x-forwarded-prefix'] || '');
  const viaOldPrefix = prefix === '/xrules-api';
  const p = req.path;
  if (!p.startsWith('/api/')) return next();
  // new public paths arrive from the ingress as /api/{tenant}/v{n}/...; anything else under /api is an old address
  const parts = p.split('/');
  if (!viaOldPrefix && /^v\d+$/.test(parts[3] || '') && !/^v\d+$/.test(parts[2] || '') && ['decisions', 'scores', 'openapi.json'].includes(parts[4] || '')) return next();
  if (!viaOldPrefix && parts[2] === 'v1') return next();
  res.setHeader('Deprecation', 'true');
  res.setHeader('Sunset', new Date(`${LEGACY_SUNSET}T00:00:00Z`).toUTCString());
  res.on('finish', () => {
    const tenant = (req as any).apiTenant || null;
    const np = newPathFor(p, tenant);
    record({ tenant, oldPath: `${viaOldPrefix ? '/xrules-api' : ''}${p}`, newPath: np || '', key: (req as any).apiKeyPrefix || null, ip: req.ip || '', agent: String(req.headers['user-agent'] || '').slice(0, 120) });
  });
  // the tenant of an un-tenanted path is known only after the key is read; say where the new address lives
  const np = newPathFor(p, null);
  res.setHeader('Link', `<${publicOrigin(`${req.protocol}://${req.get('host')}`)}${np || '/{tenant}/v1/decisions'}>; rel="successor-version"`);
  next();
}
