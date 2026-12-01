'use client';
// Act as (switch user for testing): non-PROD tenants with "Allow act-as for testing" on, admins only.
// The menu item opens a picker of tenant users; the bar stays on every screen while acting, with one click back.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserCheck } from 'lucide-react';
import { api, tenantApi } from '@/lib/api';
import { useAuth } from '@/lib/store';
import { Select } from '@/components/ui/Select';

function useSwitch() {
  const setAuth = useAuth(s => s.setAuth);
  const refresh = useAuth(s => s.refreshToken);
  const qc = useQueryClient();
  return (d: any) => {
    // keep the admin's refresh token: when the act-as token runs out the session falls back to the admin
    setAuth(d.access_token, d.user, d.workspace, refresh ?? undefined);
    qc.clear();
    window.location.reload();
  };
}

export function useActAs() {
  const { data } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  const t: any = data || {};
  return { actor: t.actor as { userId: string; email: string } | null, available: !!t.testing?.allowActAs && !!t.perms?.admin && !t.actor };
}

export function ActAsDialog({ onClose }: { onClose: () => void }) {
  const done = useSwitch();
  const [userId, setUserId] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const { data: users = [] } = useQuery({ queryKey: ['act-as-users'], queryFn: () => api.get<any[]>('/auth/act-as/users') });
  const me = useAuth(s => s.user);
  const list = (users as any[]).filter(u => u.userId !== me?.id);
  const go = async () => {
    setBusy(true); setErr('');
    try { done(await api.post<any>('/auth/act-as', { userId })); } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <div className="fixed inset-0 z-[60] bg-black/40 flex items-start justify-center pt-24" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label="Act as" className="w-[440px] max-w-[calc(100vw-32px)] bg-surface border border-border shadow-xl">
        <div className="px-4 h-12 flex items-center border-b border-border text-[16px] font-semibold">Act as</div>
        <div className="p-4 space-y-3">
          <label className="block text-[12px] text-subtle" htmlFor="act-as-user">User</label>
          <Select id="act-as-user" aria-label="User" value={userId} onChange={e => setUserId(e.target.value)} className="w-full">
            <option value="">Choose a user</option>
            {list.map(u => <option key={u.userId} value={u.userId}>{`${u.email} (${u.teams?.length ? u.teams.join(', ') : u.role[0] + u.role.slice(1).toLowerCase()})`}</option>)}
          </Select>
          {err && <div className="text-[13px] text-[#da1e28]">{err}</div>}
        </div>
        <div className="flex justify-end gap-2 px-4 pb-4">
          <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={!userId || busy} onClick={go}>Act as</button>
        </div>
      </div>
    </div>
  );
}

export function ActAsMenuItem({ onPick }: { onPick: () => void }) {
  const { available } = useActAs();
  if (!available) return null;
  return <button role="menuitem" type="button" onClick={onPick} className="w-full flex items-center gap-2 px-3 h-10 text-[14px] hover:bg-[#393939]"><UserCheck className="h-4 w-4" />Act as…</button>;
}

export function ActAsBar() {
  const { actor } = useActAs();
  const done = useSwitch();
  const user = useAuth(s => s.user) as any;
  const [busy, setBusy] = useState(false);
  const { data: me } = useQuery({ queryKey: ['act-as-me', user?.id], queryFn: () => api.get<any[]>('/tenant/access/mine'), enabled: !!actor });
  if (!actor) return null;
  const teams = ((me as any)?.teams || []).map((t: any) => t.name);
  const back = async () => { setBusy(true); try { done(await api.post<any>('/auth/act-as/return', {})); } catch { setBusy(false); } };
  return (
    <div role="status" data-testid="act-as-bar" className="shrink-0 bg-[#8a3ffc] text-white text-[14px] px-4 h-9 flex items-center gap-2">
      <span className="truncate">Acting as <span className="font-semibold">{user?.email}</span>{teams.length ? ` (${teams.join(', ')})` : user?.role ? ` (${user.role[0] + user.role.slice(1).toLowerCase()})` : ''}</span>
      <span aria-hidden>·</span>
      <button type="button" className="underline whitespace-nowrap" onClick={back} disabled={busy}>Return to {actor.email}</button>
    </div>
  );
}
