'use client';
// Whether an AI model is connected (Organization settings › AI models, or the installation's fallback).
// Every Gen AI entry point checks this and shows "No AI model connected" instead of failing.
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api, tenantApi } from '@/lib/api';

export function useAiModel() {
  const { data, isLoading } = useQuery({ queryKey: ['ai-status'], queryFn: () => api.get<any>('/assistant/status'), staleTime: 60_000, retry: false });
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  return { ready: !isLoading, connected: !!data?.configured, admin: !!t?.perms?.admin };
}

/** Short line; admins get a link to Settings › AI models. */
export function NoAiModel({ className = '' }: { className?: string }) {
  const { admin } = useAiModel();
  return admin
    ? <Link href="/settings/ai-models" className={`text-[12px] text-[#0f62fe] hover:underline ${className}`}>No AI model connected · Set one up</Link>
    : <span className={`text-[12px] text-[#525252] ${className}`}>No AI model connected</span>;
}
