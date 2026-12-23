'use client';
// Organization settings > Break-glass: System Administrator fix sessions (start, confirm, history) and who may use them.
import { Suspense, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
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
      {err && <div className="mb-4"><Notice kind="error">{err.message}</Notice></div>}
      {!bg.active && (
        <div className="grid md:grid-cols-[minmax(0,1fr)_200px_140px_auto] gap-4 items-end mb-4">
          <Input label="Reason" id="fs-reason" value={reason} onChange={setReason} />
          <Input label="Incident / ticket" id="fs-ticket" value={ticket} onChange={setTicket} />
          <Input label={`Minutes (up to ${bg.maxMinutes})`} id="fs-min" value={minutes} onChange={setMinutes} />
          <span title={bg.me ? undefined : 'Only the System Administrators chosen below can start one'}><Btn kind="tertiary" disabled={!bg.me || reason.trim().length < 5 || start.isPending} onClick={() => start.mutate()}>Start fix session</Btn></span>
        </div>
      )}
      <Table search={false} head={['Who', 'Reason', 'Status', 'Until', ...(bg.me ? [''] : [])]} empty={bg.sessions.length ? null : <Empty>No fix sessions</Empty>}>
        {bg.sessions.slice(0, 8).map((x: any) => { const why = `${x.reason}${x.ticket ? ` · ${x.ticket}` : ''}`; return (
          <tr key={x.id}><Td className="max-w-[240px]"><div className="truncate" title={x.email}>{x.email}</div></Td><Td className="max-w-[320px]"><div className="truncate" title={why}>{why}</div></Td><Td>{x.status[0] + x.status.slice(1).toLowerCase()}</Td><Td>{x.expiresAt ? fmtTime(x.expiresAt) : '—'}</Td>
            {bg.me && <Td>{x.status === 'PENDING' && <Btn kind="ghost" className="ml-auto" onClick={() => conf.mutate(x.id)}>Confirm</Btn>}</Td>}</tr>); })}
      </Table>
      {owner && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap gap-x-6 gap-y-3 text-[14px]">
            <label className="flex items-center gap-2"><input type="checkbox" checked={bg.requireSecond} onChange={e => cfg.mutate({ requireSecond: e.target.checked })} />A second System Administrator confirms each session</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={bg.allowSelfApprove} onChange={e => cfg.mutate({ allowSelfApprove: e.target.checked })} />Self-approval allowed during a fix session</label>
          </div>
          <div className="flex flex-wrap gap-2">{admins.map((m: any) => (
            <label key={m.userId} className="flex items-center gap-1.5 text-[13px] rounded border border-[#e0e0e0] px-3 h-9"><input type="checkbox" checked={ids.includes(m.userId)} aria-label={`Break-glass ${m.email}`}
              onChange={() => cfg.mutate({ members: ids.includes(m.userId) ? ids.filter((i: string) => i !== m.userId) : [...ids, m.userId] })} />{m.email}</label>
          ))}</div>
        </div>
      )}
    </Panel>
  );
}
