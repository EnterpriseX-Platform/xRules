'use client';
// One account belongs to one organization: its name for the top bar, kept in the store for the rest of the studio.
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { tenantApi } from '@/lib/api';
import { useAuth } from '@/lib/store';

export function useOrganization(): string {
  const ws = useAuth(s => s.workspace);
  const setWorkspace = useAuth(s => s.setWorkspace);
  const { data: tenants = [] } = useQuery({ queryKey: ['tenants'], queryFn: tenantApi.list, staleTime: 60_000 });
  useEffect(() => {
    if (!tenants.length) return;
    const t = tenants[0] as any;
    if (ws?.slug !== t.slug || ws?.name !== t.name) setWorkspace({ id: t.id, slug: t.slug, name: t.name });
  }, [tenants, ws?.slug, ws?.name, setWorkspace]);
  return (tenants[0] as any)?.name || ws?.name || '';
}
