'use client';
// next/link with the tenant added to in-app hrefs (aliased in next.config.js).
import * as React from 'react';
import RealLink from 'next/dist/client/link';
import { withTenant } from '../tenant-path';

const Link = React.forwardRef<HTMLAnchorElement, any>(function TenantLink({ href, ...rest }, ref) {
  const h = typeof href === 'string' ? withTenant(href) : href && typeof href === 'object' && typeof href.pathname === 'string' ? { ...href, pathname: withTenant(href.pathname) } : href;
  return <RealLink ref={ref} href={h} {...rest} />;
});
export default Link;
