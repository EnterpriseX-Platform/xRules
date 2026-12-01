'use client';
// Organization settings > Break-glass: System Administrator fix sessions (start, confirm, history) and who may use them.
import { Suspense, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice, fmtTime } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';

export default function BreakGlassPageWrapper() { return <Suspense><BreakGlassPage /></Suspense>; }

function BreakGlassPage() {
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const { data: members = [] } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  return (
    <PageContent>
      <OrgTabs title={t?.name}>
        <BreakGlass owner={t?.role === 'OWNER'} members={members} />
      </OrgTabs>
    </PageContent>
  );
}

function BreakGlass({ owner, members }: { owner: boolean; members: any[] }) {
  const qc = useQueryClient();
  const { data: bg } = useQuery({ queryKey: ['breakglass'], queryFn: () => api.get<any>('/tenant/breakglass') });
  const [reason, setReason] = useState(''); const [ticket, setTicket] = useState(''); const [minutes, setMinutes] = useState('60');
  const done = () => { qc.invalidateQueries({ queryKey: ['breakglass'] }); qc.invalidateQueries({ queryKey: ['tenant'] }); };
  const start = useMutation({ mutationFn: () => api.post<any>('/tenant/fix-sessions', { reason, ticket, minutes: Number(minutes) }), onSuccess: done });
  const conf = useMutation({ mutationFn: (id: string) => api.post<any>(`/tenant/fix-sessions/${id}/confirm`, {}), onSuccess: done });
  const cfg = useMutation({ mutationFn: (b: any) => api.post<any>('/tenant/breakglass', b), onSuccess: done });
  if (!bg) return null;
  const ids = bg.members.map((m: any) => m.userId);
  const admins = members.filter((m: any) => m.role === 'OWNER' || m.role === 'ADMIN');
  const err = (start.error || conf.error || cfg.error) as any;
  return (
    <Panel title="System Administrator (break-glass)" className="mb-4">
      {err && <Notice kind="error">{err.message}</Notice>}
      {!bg.active && (
        <div className="grid md:grid-cols-[1fr_200px_120px_auto] gap-3 items-end mb-4">
          <Input label="Reason" id="fs-reason" value={reason} onChange={setReason} />
          <Input label="Incident / ticket" id="fs-ticket" value={ticket} onChange={setTicket} />
          <Input label={`Minutes (up to ${bg.maxMinutes})`} id="fs-min" value={minutes} onChange={setMinutes} />
          <span title={bg.me ? undefined : 'Only the System Administrators chosen below can start one'}><Btn kind="secondary" disabled={!bg.me || reason.trim().length < 5 || start.isPending} onClick={() => start.mutate()}>Start fix session</Btn></span>
        </div>
      )}
      <table className="w-full text-[13px] mb-4">
        <thead><tr className="h-9 border-b border-[#e0e0e0] text-left text-[12px] text-[#525252]"><th className="px-2 font-normal">Who</th><th className="px-2 font-normal">Reason</th><th className="px-2 font-normal">Status</th><th className="px-2 font-normal">Until</th>{bg.me && <th className="px-2 font-normal text-right">Action</th>}</tr></thead>
        <tbody>{bg.sessions.slice(0, 8).map((x: any) => (
          <tr key={x.id} className="h-9 border-b border-[#f4f4f4]"><td className="px-2">{x.email}</td><td className="px-2">{x.reason}{x.ticket ? ` · ${x.ticket}` : ''}</td><td className="px-2">{x.status[0] + x.status.slice(1).toLowerCase()}</td><td className="px-2 whitespace-nowrap">{x.expiresAt ? fmtTime(x.expiresAt) : '—'}</td>
            {bg.me && <td className="px-2 text-right">{x.status === 'PENDING' && <Btn kind="ghost" onClick={() => conf.mutate(x.id)}>Confirm</Btn>}</td>}</tr>
        ))}{!bg.sessions.length && <tr><td colSpan={5} className="px-2 py-3 text-[#525252]">No fix sessions</td></tr>}</tbody>
      </table>
      {owner && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-4 text-[14px]">
            <label className="flex items-center gap-2"><input type="checkbox" checked={bg.requireSecond} onChange={e => cfg.mutate({ requireSecond: e.target.checked })} />A second System Administrator confirms each session</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={bg.allowSelfApprove} onChange={e => cfg.mutate({ allowSelfApprove: e.target.checked })} />Self-approval allowed during a fix session</label>
          </div>
          <div className="flex flex-wrap gap-2">{admins.map((m: any) => (
            <label key={m.userId} className="flex items-center gap-1.5 text-[13px] border border-[#e0e0e0] px-2 h-8"><input type="checkbox" checked={ids.includes(m.userId)} aria-label={`Break-glass ${m.email}`}
              onChange={() => cfg.mutate({ members: ids.includes(m.userId) ? ids.filter((i: string) => i !== m.userId) : [...ids, m.userId] })} />{m.email}</label>
          ))}</div>
        </div>
      )}
    </Panel>
  );
}
