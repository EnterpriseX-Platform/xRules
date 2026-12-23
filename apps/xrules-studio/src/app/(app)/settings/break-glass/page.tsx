'use client';
// Organization settings > Break-glass: fix sessions of System Administrators (start, confirm, history) and who may use them.
import { Suspense, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { SettingRow } from '@/components/settings/SettingRow';
import { Tick } from '@/components/settings/Tick';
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
  const { data: bg, error: unread } = useQuery({ queryKey: ['breakglass'], queryFn: () => api.get<any>('/tenant/breakglass') });
  const [reason, setReason] = useState(''); const [ticket, setTicket] = useState(''); const [minutes, setMinutes] = useState('60');
  const done = () => { qc.invalidateQueries({ queryKey: ['breakglass'] }); qc.invalidateQueries({ queryKey: ['tenant'] }); };
  const start = useMutation({ mutationFn: () => api.post<any>('/tenant/fix-sessions', { reason, ticket, minutes: Number(minutes) }), onSuccess: done });
  const conf = useMutation({ mutationFn: (id: string) => api.post<any>(`/tenant/fix-sessions/${id}/confirm`, {}), onSuccess: done });
  const cfg = useMutation({ mutationFn: (b: any) => api.post<any>('/tenant/breakglass', b), onSuccess: done });
  if (!bg) return unread ? <Notice kind="error">{(unread as any).message}</Notice> : null;
  const ids = bg.members.map((m: any) => m.userId);
  const admins = members.filter((m: any) => m.role === 'OWNER' || m.role === 'ADMIN');
  const err = (start.error || conf.error || cfg.error) as any;
  const mine = bg.active;
  const missing = !bg.me ? 'Only a System Administrator can start one' : reason.trim().length < 5 ? 'Give the reason first' : null;
  const word: Record<string, string> = { PENDING: 'Waiting for a second person', ACTIVE: 'Active', ENDED: 'Ended', EXPIRED: 'Expired' };
  return (
    <div className="space-y-6">
      {err && <Notice kind="error">{err.message}</Notice>}
      <div className="max-w-[760px]">
        {mine ? <Notice kind="info">Your fix session is active{mine.expiresAt ? ` until ${fmtTime(mine.expiresAt)}` : ''}: {mine.reason}</Notice> : (
          <Panel title="Start a fix session">
            <form className="space-y-4" onSubmit={e => { e.preventDefault(); if (!missing && !start.isPending) start.mutate(); }}>
              <Input label="Reason" id="fs-reason" value={reason} onChange={setReason} disabled={!bg.me} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Input label="Incident or ticket (optional)" id="fs-ticket" value={ticket} onChange={setTicket} disabled={!bg.me} />
                <Input label={`Minutes (up to ${bg.maxMinutes})`} id="fs-min" value={minutes} onChange={setMinutes} disabled={!bg.me} />
              </div>
              <div className="flex flex-wrap items-center gap-3"><Btn type="submit" disabled={!!missing || start.isPending}>Start fix session</Btn>{missing && <span className="text-[13px] text-[#525252]">{missing}</span>}</div>
            </form>
          </Panel>
        )}
      </div>
      <section>
        <h2 className="text-[16px] text-[#161616] mb-2">Fix sessions</h2>
        <Table head={['Reason', 'Who', 'Status', 'Until', ...(bg.me ? [''] : [])]} empty={bg.sessions.length ? null : <Empty>No fix sessions</Empty>}>
          {bg.sessions.map((x: any) => (
            <tr key={x.id}><Td className="max-w-[360px]"><div className="whitespace-normal break-words">{x.reason}</div>{x.ticket && <div className="truncate text-[12px] leading-4 text-[#6f6f6f]" title={x.ticket}>{x.ticket}</div>}</Td>
              <Td className="max-w-[240px]"><div className="whitespace-normal break-all">{x.email}</div></Td><Td>{word[x.status] || x.status}</Td><Td>{x.expiresAt ? fmtTime(x.expiresAt) : '—'}</Td>
              {bg.me && <Td>{x.status === 'PENDING' && <Btn kind="ghost" className="ml-auto" disabled={conf.isPending} onClick={() => conf.mutate(x.id)}>Confirm</Btn>}</Td>}</tr>))}
        </Table>
      </section>
      <div className="max-w-[760px]">
        <Panel title="Who may start one, and how">
          <div className="divide-y divide-[#e0e0e0]">
            <SettingRow label="A second System Administrator confirms each session" now={bg.requireSecond ? 'a session starts when another one confirms it' : 'a session starts at once'} on={bg.requireSecond} disabled={!owner || cfg.isPending} onClick={() => cfg.mutate({ requireSecond: !bg.requireSecond })} />
            <SettingRow label="Self-approval during a fix session" now={bg.allowSelfApprove ? 'the person in a session may approve their own change' : 'somebody else has to approve, also during a session'} on={bg.allowSelfApprove} disabled={!owner || cfg.isPending} onClick={() => cfg.mutate({ allowSelfApprove: !bg.allowSelfApprove })} />
          </div>
          <h3 className="mt-4 mb-1 text-[14px] text-[#161616]">System Administrators</h3>
          {owner ? admins.map((m: any) => (
            <div key={m.userId} className="flex items-center gap-1 text-[14px] min-w-0"><Tick checked={ids.includes(m.userId)} disabled={cfg.isPending} label={`Break-glass ${m.email}`}
              onChange={() => cfg.mutate({ members: ids.includes(m.userId) ? ids.filter((i: string) => i !== m.userId) : [...ids, m.userId] })} /><span className="truncate" title={m.email}>{m.email}</span></div>
          )) : <div className="text-[14px] text-[#525252]">{bg.members.map((m: any) => m.email).join(', ') || 'Nobody yet'}</div>}
          {!owner && <div className="mt-3 text-[13px] text-[#525252]">Only an owner can change these.</div>}
        </Panel>
      </div>
    </div>
  );
}
