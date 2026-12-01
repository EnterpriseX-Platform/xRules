// next/navigation with tenant-aware useRouter / usePathname (aliased in next.config.js).
// Pages keep comparing against /p/..., so usePathname hides the tenant; push/replace/prefetch add it.
import { useMemo } from 'react';
import { useRouter as useRealRouter, usePathname as useRealPathname } from 'next/dist/client/components/navigation';
import { stripTenant, withTenant } from '../tenant-path';

export * from 'next/dist/client/components/navigation';

export function useRouter() {
  const r = useRealRouter();
  return useMemo(() => ({
    ...r,
    push: (href: string, o?: any) => r.push(withTenant(href), o),
    replace: (href: string, o?: any) => r.replace(withTenant(href), o),
    prefetch: (href: string, o?: any) => r.prefetch(withTenant(href), o),
  }), [r]);
}

export function usePathname(): string {
  const p = useRealPathname();
  return p ? stripTenant(p) : p;
}
