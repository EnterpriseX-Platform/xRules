// Every Studio URL starts with the tenant code: /{tenant}/p/{projectId}/..., /{tenant}/settings/...
// Pages are written without it (/p/..., /settings); links, router calls and redirects add it, and the middleware
// strips it again before routing. /admin (platform), /_studio (backend), /idp and /api stay outside any tenant.

/** First path segments that are Studio screens, not tenants (old un-prefixed URLs). */
export const STUDIO_ROOTS = ['p', 'projects', 'settings', 'login', 'signup', 'welcome', 'connections', 'apis', 'flows', 'triggers',
  'data-sets', 'test-results', 'approvals', 'monitor', 'executions', 'tests', 'test-runs', 'test-suites', 'simulations', 'releases',
  'studio', 'decision', 'models', 'integration', 'release', 'audit', 'apps', 'my-work', 'help'];
/** Never a tenant and never prefixed. */
export const OUTSIDE = ['admin', 'api', 'idp', '_studio', '_next', 'static', 'health', 'xrules-api', 'xrules-idp', 'favicon.ico'];
export const RESERVED_TENANTS = ['api', 'idp', 'login', 'settings', 'p', 'admin', 'health', 'static', '_next', '_studio', 'help'];

const CODE = /^[a-z0-9][a-z0-9-]*$/;

/** The sub-path the Studio is served under (NEXT_PUBLIC_BASE_PATH, e.g. /xrules), or ''. */
export const BASE = (process.env.NEXT_PUBLIC_BASE_PATH || '').replace(/\/$/, '');
/** A browser path without the sub-path (window.location.pathname includes it; routes do not). */
export function appPath(path: string): string {
  return BASE && (path === BASE || path.startsWith(BASE + '/') || path.startsWith(BASE + '?') || path.startsWith(BASE + '#')) ? (path.slice(BASE.length) || '/') : path;
}

/** The tenant at the start of a path, or null. */
export function tenantOfPath(path: string): string | null {
  path = appPath(path);
  const seg = (path.split('?')[0].split('/')[1] || '').toLowerCase();
  if (!seg || !CODE.test(seg) || STUDIO_ROOTS.includes(seg) || OUTSIDE.includes(seg) || seg.includes('.')) return null;
  return seg;
}

/** /{tenant}/rest → /rest (unchanged when there is no tenant). */
export function stripTenant(path: string): string {
  const t = tenantOfPath(path);
  if (!t) return path;
  const rest = path.slice(t.length + 1);
  return rest === '' || rest.startsWith('?') || rest.startsWith('#') ? '/' + rest : rest;
}

function storedTenant(): string | null {
  try { return JSON.parse(localStorage.getItem('xrules-auth') || '{}')?.state?.workspace?.slug || localStorage.getItem('xrules_last_tenant') || null; } catch { return null; }
}

/** The tenant this page is in: from the URL, else the session's. */
export function currentTenant(): string | null {
  if (typeof window === 'undefined') return null;
  return tenantOfPath(window.location.pathname) || storedTenant();
}

/** Adds the tenant to an in-app path: /p/x → /{tenant}/p/x. Absolute URLs, /admin and already-prefixed paths are left alone.
 *  A path read back from the browser may carry the sub-path; it is taken off, since Link and the router add it. */
export function withTenant(href: string, tenant: string | null = currentTenant()): string {
  if (typeof href === 'string') href = appPath(href);
  if (!tenant || typeof href !== 'string' || !href.startsWith('/') || href.startsWith('//')) return href;
  const seg = (href.split(/[?#]/)[0].split('/')[1] || '');
  if (OUTSIDE.includes(seg) || tenantOfPath(href)) return href;                // outside any tenant, or already has one
  if (seg === 'login' || seg === 'signup' || seg === 'welcome') return href;   // sign-in pages are shared; /{tenant}/login is reached on purpose
  return href === '/' ? `/${tenant}` : href.startsWith('/?') || href.startsWith('/#') ? `/${tenant}${href.slice(1)}` : `/${tenant}${href}`;
}

/** The full browser path of an in-app path, for window.location (Link and the router add the sub-path themselves). */
export function browserPath(path: string, tenant: string | null = currentTenant()): string {
  return BASE + withTenant(path, tenant);
}
