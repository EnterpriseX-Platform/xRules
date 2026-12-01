'use client';
// Organization settings > Teams: user groups (assigned here or from directory/SSO groups), the products each team
// works on, and what each team may do per area. Saved in the organization; the API enforces the same matrix.
import { Suspense, useEffect, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';

const AREA_LABEL: Record<string, string> = { models: 'Models & scorecards', shared_rules: 'Shared rules', products: 'Products', integration: 'Integration', release: 'Release', live_params: 'Live parameters', audit: 'Audit trail' };
const ACTION_LABEL: Record<string, string> = { view: 'View', use: 'Use', edit: 'Edit draft', submit: 'Submit', approve: 'Approve', release: 'Release / roll back', propose: 'Propose live change' };
const list = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean);

export default function TeamsPageWrapper() { return <Suspense><TeamsPage /></Suspense>; }

function TeamsPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = t && (t.role === 'OWNER' || t.role === 'ADMIN');
  const { data } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access') });
  const { data: members = [] } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  const [cfg, setCfg] = useState<any>(null);
  useEffect(() => { if (data && !cfg) setCfg({ enabled: data.enabled, teams: data.teams }); }, [data, cfg]);
  const save = useMutation({ mutationFn: (b: any) => api.post<any>('/tenant/access', b), onSuccess: () => { qc.invalidateQueries({ queryKey: ['access'] }); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  if (!data || !cfg) return <PageContent><OrgTabs title={t?.name} /></PageContent>;
  const setTeam = (i: number, patch: any) => setCfg({ ...cfg, teams: cfg.teams.map((x: any, j: number) => j === i ? { ...x, ...patch } : x) });
  const toggle = (arr: string[], v: string) => arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v];
  return (
    <PageContent>
      <OrgTabs title={t?.name}>
      <div className="flex items-center gap-3 mb-4">
        <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" disabled={!admin} checked={cfg.enabled} onChange={e => setCfg({ ...cfg, enabled: e.target.checked })} />Use teams for permissions</label>
        <div className="flex-1" />
        {admin && !cfg.teams.length && <Btn kind="tertiary" onClick={() => setCfg({ ...cfg, teams: data.defaults })}>Start from the standard teams</Btn>}
        {admin && <Btn kind="tertiary" onClick={() => setCfg({ ...cfg, teams: [...cfg.teams, { id: '', name: 'New team', ssoGroups: [], members: [], products: [], rights: {} }] })}>Add team</Btn>}
        {admin && <Btn onClick={() => save.mutate(cfg)} disabled={save.isPending}>Save</Btn>}
      </div>
      {save.isError && <Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice>}
      {save.isSuccess && <Notice kind="success">Saved</Notice>}
      <BreakGlass owner={t?.role === 'OWNER'} members={members} />
      <div className="space-y-4">
        {cfg.teams.map((tm: any, i: number) => (
          <Panel key={i} title={tm.name} actions={admin ? <Btn kind="ghost" onClick={() => setCfg({ ...cfg, teams: cfg.teams.filter((_: any, j: number) => j !== i) })}>Remove</Btn> : undefined}>
            <div className="grid md:grid-cols-2 gap-3 mb-3">
              <Input label="Name" id={`tn-${i}`} value={tm.name} onChange={(v: string) => setTeam(i, { name: v })} />
              <Input label="Directory / SSO groups (comma separated)" id={`tg-${i}`} value={tm.ssoGroups.join(', ')} onChange={(v: string) => setTeam(i, { ssoGroups: list(v) })} />
            </div>
            <div className="text-[12px] text-[#525252] mb-1.5">Products {tm.products.length ? '' : '(all)'}</div>
            <div className="flex flex-wrap gap-2 mb-3">
              {(data.products || []).map((p: any) => (
                <label key={p.name} className="flex items-start gap-1.5 text-[13px] border border-[#e0e0e0] px-2 py-1.5 min-w-[180px]">
                  <input type="checkbox" className="mt-0.5" disabled={!admin} checked={tm.products.includes(p.name)} onChange={() => setTeam(i, { products: toggle(tm.products, p.name) })} aria-label={`${tm.name} product ${p.name}`} />
                  <span><span className="text-[#161616]">{p.name}</span><span className="block text-[12px] text-[#6f6f6f]">{p.topics.join(' · ')}</span></span>
                </label>
              ))}
              {tm.products.filter((x: string) => !(data.products || []).some((p: any) => p.name === x)).map((x: string) => (
                <label key={x} className="flex items-center gap-1.5 text-[13px] border border-[#da1e28] text-[#da1e28] px-2 h-8">
                  <input type="checkbox" checked disabled={!admin} onChange={() => setTeam(i, { products: toggle(tm.products, x) })} aria-label={`${tm.name} unknown product ${x}`} />{x} (not a product)
                </label>
              ))}
            </div>
            <div className="text-[12px] text-[#525252] mb-1.5">Members</div>
            <div className="flex flex-wrap gap-2 mb-3">
              {members.map((m: any) => (
                <label key={m.userId} className="flex items-center gap-1.5 text-[13px] border border-[#e0e0e0] px-2 h-8">
                  <input type="checkbox" disabled={!admin} checked={tm.members.includes(m.userId)} onChange={() => setTeam(i, { members: toggle(tm.members, m.userId) })} aria-label={`${tm.name} ${m.email}`} />{m.email}
                </label>
              ))}
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-[13px]">
                <thead><tr className="h-9 border-b border-[#e0e0e0] text-left text-[12px] text-[#525252]"><th className="px-2 font-normal">Area</th>{data.actions.map((a: string) => <th key={a} className="px-2 font-normal text-center">{ACTION_LABEL[a]}</th>)}</tr></thead>
                <tbody>
                  {data.areas.map((ar: string) => (
                    <tr key={ar} className="h-9 border-b border-[#f4f4f4]">
                      <td className="px-2">{AREA_LABEL[ar] || ar}</td>
                      {data.actions.map((a: string) => (
                        <td key={a} className="text-center"><input type="checkbox" disabled={!admin} aria-label={`${tm.name} ${ar} ${a}`} checked={(tm.rights[ar] || []).includes(a)} onChange={() => setTeam(i, { rights: { ...tm.rights, [ar]: toggle(tm.rights[ar] || [], a) } })} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        ))}
      </div>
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
      {bg.me && !bg.active && (
        <div className="grid md:grid-cols-[1fr_200px_120px_auto] gap-3 items-end mb-4">
          <Input label="Reason" id="fs-reason" value={reason} onChange={setReason} />
          <Input label="Incident / ticket" id="fs-ticket" value={ticket} onChange={setTicket} />
          <Input label={`Minutes (up to ${bg.maxMinutes})`} id="fs-min" value={minutes} onChange={setMinutes} />
          <Btn kind="secondary" disabled={reason.trim().length < 5 || start.isPending} onClick={() => start.mutate()}>Start fix session</Btn>
        </div>
      )}
      <table className="w-full text-[13px] mb-4">
        <thead><tr className="h-9 border-b border-[#e0e0e0] text-left text-[12px] text-[#525252]"><th className="px-2 font-normal">Who</th><th className="px-2 font-normal">Reason</th><th className="px-2 font-normal">Status</th><th className="px-2 font-normal">Until</th><th /></tr></thead>
        <tbody>{bg.sessions.slice(0, 8).map((x: any) => (
          <tr key={x.id} className="h-9 border-b border-[#f4f4f4]"><td className="px-2">{x.email}</td><td className="px-2">{x.reason}{x.ticket ? ` · ${x.ticket}` : ''}</td><td className="px-2">{x.status.toLowerCase()}</td><td className="px-2">{x.expiresAt ? new Date(x.expiresAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '-'}</td>
            <td className="px-2 text-right">{x.status === 'PENDING' && bg.me && <Btn kind="ghost" onClick={() => conf.mutate(x.id)}>Confirm</Btn>}</td></tr>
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
