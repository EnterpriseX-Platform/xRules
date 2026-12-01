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
