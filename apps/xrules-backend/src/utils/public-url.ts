// Public API addresses: https://<host>/{tenant}/v{n}/decisions[/{name}], /{tenant}/v{n}/scores/{name}, /{tenant}/v{n}/openapi.json.
// The Studio's own backend is not public: it lives at /_studio (old /xrules-api still answers during the move).

/** Tenant codes that would collide with fixed top-level paths. */
export const RESERVED_TENANTS = ['api', 'idp', 'login', 'settings', 'p', 'admin', 'health', 'static', '_next', '_studio', 'v1', 'docs', 'xrules-api', 'help'];

export const isReservedTenant = (code: string) => RESERVED_TENANTS.includes(String(code).toLowerCase());

/** A generated tenant code never takes a reserved name. */
export const safeTenantSlug = (slug: string) => (isReservedTenant(slug) ? `${slug}-org` : slug);

/** Origin callers use, e.g. https://xrules.oneweb.tech (no path). */
export function publicOrigin(fallback = ''): string {
  if (process.env.XRULES_PUBLIC_URL) return process.env.XRULES_PUBLIC_URL.replace(/\/$/, '');
  if (process.env.XRULES_PUBLIC_API_URL) { try { return new URL(process.env.XRULES_PUBLIC_API_URL).origin; } catch { /* fall through */ } }
  return fallback.replace(/\/$/, '');
}

/** The API published under this name answers POST /{tenant}/v{n}/decisions (the tenant's gateway). */
export const GATEWAY_NAME = 'decisions';

/** A decision id (CUID) — API names may not look like one, so GET …/decisions/{id} never meets a name. */
export const isCuid = (s: string) => /^c[a-z0-9]{24}$/.test(s);

/** Public address of a published API: /{tenant}/v{n}/decisions[/{name}]. */
export const apiPath = (tenant: string, name: string, version: number | string) =>
  `/${tenant}/v${version}/decisions${name === GATEWAY_NAME ? '' : `/${name}`}`;

/** Full public address of a published API. */
export const apiUrl = (tenant: string, name: string, version: number | string, fallback = '') => `${publicOrigin(fallback)}${apiPath(tenant, name, version)}`;

/** Full public address of a scorecard. */
export const scoreUrl = (tenant: string, name: string, version = 1, fallback = '') => `${publicOrigin(fallback)}/${tenant}/v${version}/scores/${name}`;

/** Old addresses answer until this date (90 days from the move). */
export const LEGACY_SUNSET = process.env.XRULES_LEGACY_SUNSET || '2027-03-01';
