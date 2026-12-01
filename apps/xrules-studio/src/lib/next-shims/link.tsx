'use client';
// next/link with the tenant added to in-app hrefs (aliased in next.config.js).
// The server render has no window, so the tenant is added right after hydration (React keeps server attributes
// on hydration; the effect re-renders the link with the prefixed href).
import * as React from 'react';
import RealLink from 'next/dist/client/link';
import { currentTenant, withTenant } from '../tenant-path';

const Link = React.forwardRef<HTMLAnchorElement, any>(function TenantLink({ href, ...rest }, ref) {
  const [tenant, setTenant] = React.useState<string | null>(null);
  React.useEffect(() => { setTenant(currentTenant()); }, []);
  const h = !tenant ? href : typeof href === 'string' ? withTenant(href, tenant)
    : href && typeof href === 'object' && typeof href.pathname === 'string' ? { ...href, pathname: withTenant(href.pathname, tenant) } : href;
  return <RealLink ref={ref} href={h} {...rest} />;
});
export default Link;
