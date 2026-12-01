'use client';
// Shown on every screen while the signed-in System Administrator has a fix session (break-glass) running.
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, tenantApi } from '@/lib/api';

export function FixSessionBar() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, refetchInterval: 30_000 });
  const s = (data as any)?.access?.fixSession;
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!s) return; const t = setInterval(() => setNow(Date.now()), 15_000); return () => clearInterval(t); }, [s]);
  const end = useMutation({ mutationFn: () => api.post<any>(`/tenant/fix-sessions/${s.id}/end`, {}), onSuccess: () => qc.invalidateQueries() });
  if (!s) return null;
  const left = Math.max(0, Math.round((new Date(s.expiresAt).getTime() - now) / 60_000));
  return (
    <div role="status" className="shrink-0 bg-[#da1e28] text-white text-[14px] px-4 h-9 flex items-center gap-3">
      <span className="font-semibold">Fix session</span>
      <span className="truncate">{s.reason}{s.ticket ? ` · ${s.ticket}` : ''} · {left} min left · every action is recorded</span>
      <span className="flex-1" />
      <button type="button" className="underline" onClick={() => end.mutate()} disabled={end.isPending}>End fix session</button>
    </div>
  );
}
