import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { tenantOfPath, stripTenant } from '@/lib/tenant-path';

// Studio URLs start with the tenant: /{tenant}/p/..., /{tenant}/settings/...  The tenant is taken off here and the
// page is served from its usual route (pages and next.config rewrites stay as they were). The page itself checks
// the tenant against the session (lib/api.ts sends it as X-Tenant; the backend answers 404 for another tenant).
//   /{tenant}            → home
//   /{tenant}/idp        → sign in through the IdP (username first, then password)
//   /{tenant}/login      → the same page; ?local=1 is the break-glass password form
export function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const tenant = tenantOfPath(pathname);
  if (!tenant) return NextResponse.next();
  let rest = stripTenant(pathname);
  const url = request.nextUrl.clone();
  if (rest === '/idp' || rest.startsWith('/idp/')) { rest = '/login'; }
  // app entry points: /{tenant}/studio, /models, /integration, /release, /audit, /admin open that app
  // (/{tenant}/approvals and /{tenant}/monitor are already pages; bare /admin without a tenant stays the platform console)
  const app = rest.match(/^\/(studio|decision|models|integration|release|audit|admin)\/?$/)?.[1]?.replace('decision', 'studio');
  if (app) rest = `/apps/${app}`;
  url.pathname = rest;
  url.search = search;
  const headers = new Headers(request.headers);
  headers.set('x-xr-tenant', tenant);
  const res = NextResponse.rewrite(url, { request: { headers } });
  res.cookies.set('xr_tenant', tenant, { path: '/', sameSite: 'lax' });
  return res;
}

export const config = {
  matcher: ['/((?!_next/|_studio|api/|favicon.ico|.*\\.(?:png|svg|ico|jpg|jpeg|css|js|map|txt|woff2?)$).*)'],
};
