'use client';
// Organization settings > Teams: pick a team on the left, then its name / description / directory (AD, SSO) groups,
// members, products and what it may do per area. Changes stay local until Save; Undo changes goes back to the saved
// version. Saved in the organization; the API (access.service can()) enforces the same matrix.
import { SafetyConfirm } from '@/components/SafetyConfirm';
import { Suspense, useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Btn, Input, Notice } from '@/components/pipeline/ui';
import { Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';
import { Tick } from '@/components/settings/Tick';
import { withDataRights } from '@/lib/people-here';

// system labels; Settings › Access model may rename them and add custom areas / actions (setLabels below)
const AREA_LABEL: Record<string, string> = { models: 'Models & scorecards', shared_rules: 'Shared rules', products: 'Products', data: 'Data', integration: 'Integration', release: 'Release', live_params: 'Live parameters', audit: 'Audit trail' };
const ACTION_LABEL: Record<string, string> = { view: 'View', use: 'Use', edit: 'Edit draft', submit: 'Submit', validate: 'Sign off', approve: 'Approve', release: 'Release / roll back', propose: 'Propose live change' };
const VERB: Record<string, string> = { view: 'can see', use: 'can use', edit: 'can edit drafts', submit: 'can submit', validate: 'can sign off', approve: 'can approve', release: 'can release or roll back', propose: 'can propose live changes' };

type Team = { id: string; name: string; description?: string; ssoGroups: string[]; members: string[]; products: string[]; projects: string[]; rights: Record<string, string[]>; _removed?: boolean; _key: string };
let seq = 0;
const withKey = (t: any): Team => ({ description: '', projects: [], ...t, rights: withDataRights(t.rights), _key: `t${++seq}` });
const strip = (cfg: { enabled: boolean; teams: Team[] }) => ({ enabled: cfg.enabled, teams: cfg.teams.filter(t => !t._removed).map(({ _key, _removed, ...t }) => t) });
const toggle = (arr: string[], v: string) => arr.includes(v) ? arr.filter(x => x !== v) : [...arr, v];
const joinWords = (w: string[]) => w.length < 2 ? (w[0] || '') : `${w.slice(0, -1).join(', ')} and ${w[w.length - 1]}`;

/** "Can view Models, Shared rules … · Can edit drafts of, submit and approve Integration." */
function summary(t: Team, areas: string[], actions: string[], projectName: (id: string) => string): string[] {
  const groups = new Map<string, string[]>();
  for (const ar of areas) {
    const acts = actions.filter(a => (t.rights[ar] || []).includes(a));
    if (!acts.length) continue;
    const k = acts.join(',');
    groups.set(k, [...(groups.get(k) || []), AREA_LABEL[ar] || ar]);
  }
  const out = Array.from(groups.entries()).sort((a, b) => b[0].split(',').length - a[0].split(',').length)
    .map(([k, ars]) => `${joinWords(ars)}: ${joinWords(k.split(',').map(a => VERB[a] || a))}.`.replace(/^./, c => c.toUpperCase()));
  const none = areas.filter(ar => !(t.rights[ar] || []).length).map(ar => AREA_LABEL[ar] || ar);
  if (none.length) out.push(`No access to ${joinWords(none)}.`);
  if (t.products.length) out.push(`Products limited to ${joinWords(t.products)}.`);
  if (t.projects.length) out.push(`Works only in ${joinWords(t.projects.map(projectName))}; other projects can be viewed.`);
  return out;
}
const selfApproval = (t: Team, areas: string[]) => areas.filter(ar => (t.rights[ar] || []).includes('submit') && (t.rights[ar] || []).includes('approve'));

export default function TeamsPageWrapper() { return <Suspense><TeamsPage /></Suspense>; }

function TeamsPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = !!t && (t.role === 'OWNER' || t.role === 'ADMIN');
  const { data } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access') });
  const { data: members = [] } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  const [cfg, setCfg] = useState<{ enabled: boolean; teams: Team[] } | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [sel, setSel] = useState<string>('');
  const [view, setView] = useState<'team' | 'compare'>('team');
  const [askModel, setAskModel] = useState(false);
  const [teamTab, setTeamTab] = useState<'members' | 'permissions' | 'products' | 'projects'>('members');
  const [group, setGroup] = useState('');
  const [removedMember, setRemovedMember] = useState<{ team: string; userId: string } | null>(null);
  const load = (d: any) => { const c = { enabled: !!d.enabled, teams: (d.teams || []).map(withKey) }; setCfg(c); setSaved(JSON.stringify(strip(c))); setSel(s => c.teams.some((x: Team) => x._key === s) ? s : c.teams[0]?._key || ''); };
  useEffect(() => { if (data && !cfg) load(data); }, [data, cfg]);
  const save = useMutation({ mutationFn: (b: any) => api.post<any>('/tenant/access', b),
    onSuccess: (out: any) => { qc.invalidateQueries({ queryKey: ['access'] }); qc.invalidateQueries({ queryKey: ['tenant'] });
      const keep = sel; const c = { enabled: !!out.enabled, teams: (out.teams || []).map(withKey) };
      const idx = cfg ? cfg.teams.filter(x => !x._removed).findIndex(x => x._key === keep) : 0;
      setCfg(c); setSaved(JSON.stringify(strip(c))); setSel(c.teams[Math.max(0, idx)]?._key || ''); setRemovedMember(null); } });
  const dirty = !!cfg && JSON.stringify(strip(cfg)) !== saved;
  const email = useMemo(() => Object.fromEntries((members as any[]).map(m => [m.userId, m.email])), [members]);
  if (!data || !cfg) return <PageContent><OrgTabs title="Teams"><div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)]" aria-busy="true"><div className="space-y-px">{[0, 1, 2, 3, 4].map(i => <div key={i} className="h-10 bg-white" />)}</div><div className="h-80 bg-white" /></div></OrgTabs></PageContent>;

  const areas: string[] = data.areas, actions: string[] = data.actions;
  setLabels(data.modelView);
  const team = cfg.teams.find(x => x._key === sel && !x._removed);
  const patch = (key: string, p: Partial<Team>) => setCfg({ ...cfg, teams: cfg.teams.map(x => x._key === key ? { ...x, ...p } : x) });
  const live = cfg.teams.filter(x => !x._removed);
  const addTeam = () => { const n = withKey({ id: '', name: `New team ${live.length + 1}`, ssoGroups: [], members: [], products: [], projects: [], rights: Object.fromEntries(areas.map(a => [a, []])) }); setCfg({ ...cfg, teams: [...cfg.teams, n] }); setSel(n._key); setView('team'); };
  const addGroup = () => { const g = group.trim(); if (!team || !g || team.ssoGroups.some(x => x.toLowerCase() === g.toLowerCase())) { setGroup(''); return; } patch(team._key, { ssoGroups: [...team.ssoGroups, g] }); setGroup(''); };
  const ro = !admin;
  const projects: { id: string; name: string }[] = data.resources?.projects || [];
  const projectName = (id: string) => projects.find(p => p.id === id)?.name || 'a deleted project';

  return (
    <PageContent>
      <OrgTabs title="Teams"
        actions={admin ? <>
          {dirty && <span className="text-[14px] text-[#8a3800]">Unsaved changes</span>}
          <Btn kind="ghost" disabled={!dirty || save.isPending} onClick={() => { save.reset(); setRemovedMember(null); load(JSON.parse(saved)); }}>Undo changes</Btn>
          <Btn onClick={() => save.mutate(strip(cfg))} disabled={!dirty || save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>
        </> : undefined}
        tabs={<div className="tabs-row" role="tablist">{(['team', 'compare'] as const).map(v => (
          <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={`tab ${view === v ? 'tab-active' : ''}`}>{v === 'team' ? 'Edit team' : 'Compare teams'}</button>))}</div>}>
      {save.isError && <div className="mb-3"><Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice></div>}
      {save.isSuccess && !dirty && <div className="mb-3"><Notice kind="success">Saved</Notice></div>}

      {view === 'compare' ? <Compare teams={live} areas={areas} actions={actions} projectName={projectName} onOpen={k => { setSel(k); setView('team'); }} /> : (
      <div className="grid gap-4 lg:grid-cols-[280px_minmax(0,1fr)] items-start">
        <div className="bg-white">
          <div className="h-12 px-4 flex items-center border-b border-[#e0e0e0] text-[16px]">Teams</div>
          <ul>
            {cfg.teams.map(x => (
              <li key={x._key} className="border-b border-[#f4f4f4]">
                {x._removed ? (
                  <div className="h-10 pl-4 flex items-center justify-between text-[14px]">
                    <span className="text-[#6f6f6f] line-through truncate">{x.name}</span>
                    <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { patch(x._key, { _removed: false }); setSel(x._key); }}>Undo</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => setSel(x._key)} aria-current={x._key === sel}
                    className={`w-full h-10 px-4 text-left text-[14px] truncate border-l-[3px] ${x._key === sel ? 'border-[#0f62fe] bg-[#e8e8e8] text-[#161616]' : 'border-transparent text-[#525252] hover:bg-[#e8e8e8]'}`}>{x.name || 'Untitled team'}</button>
                )}
              </li>
            ))}
          </ul>
          {admin && (
            <div className="p-2 flex flex-wrap gap-2">
              <Btn kind="ghost" onClick={addTeam}>Add team</Btn>
              {!live.length && <Btn kind="ghost" onClick={() => { const c = (data.defaults || []).map(withKey); setCfg({ ...cfg, teams: c }); setSel(c[0]?._key || ''); }}>Start from the standard teams</Btn>}
            </div>
          )}
        </div>

        {!team ? <div className="bg-white p-4 text-[14px] text-[#6f6f6f]">No team selected</div> : (
        <div className="space-y-4 min-w-0">
          <Panel title={team.name || 'Untitled team'} actions={admin ? <Btn kind="ghost" onClick={() => { patch(team._key, { _removed: true }); const next = live.find(x => x._key !== team._key); setSel(next?._key || ''); }}>Remove team</Btn> : undefined}>
            <div className="grid md:grid-cols-2 gap-3">
              <Input label="Name" id="tm-name" value={team.name} onChange={(v: string) => patch(team._key, { name: v })} />
              <Input label="Description" id="tm-desc" value={team.description || ''} onChange={(v: string) => patch(team._key, { description: v })} />
            </div>
            <div className="mt-3">
              <div className="text-[12px] text-[#525252] mb-1.5">Directory / AD / SSO groups</div>
              <div className="flex flex-wrap items-center gap-2">
                {team.ssoGroups.map(g => (
                  <span key={g} className="h-8 pl-3 flex items-center gap-1 border border-[#e0e0e0] text-[14px] font-mono">
                    {g}
                    {admin && <button type="button" aria-label={`Remove group ${g}`} className="h-8 w-8 flex items-center justify-center hover:bg-[#e8e8e8]" onClick={() => patch(team._key, { ssoGroups: team.ssoGroups.filter(x => x !== g) })}><X className="h-4 w-4" /></button>}
                  </span>
                ))}
                {!team.ssoGroups.length && <span className="text-[14px] text-[#6f6f6f]">None</span>}
              </div>
              {admin && (
                <div className="flex items-end gap-2 mt-2 max-w-[480px]" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addGroup(); } }}>
                  <Input label="Group name" id="tm-group" mono value={group} onChange={setGroup} className="flex-1" />
                  <Btn kind="tertiary" disabled={!group.trim()} onClick={addGroup}>Add group</Btn>
                </div>
              )}
            </div>
          </Panel>

          <div className="tabs-row" role="tablist">{(['members', 'permissions', 'products', 'projects'] as const).map(v => <button key={v} type="button" role="tab" aria-selected={teamTab === v} onClick={() => setTeamTab(v)} className={`tab ${teamTab === v ? 'tab-active' : ''}`}>{v === 'members' ? `Members (${team.members.length})` : v === 'permissions' ? 'Permissions' : v === 'products' ? 'Products' : 'Projects'}</button>)}</div>
          {teamTab === 'members' && <>
          <Panel title={`Members (${team.members.length})`}>
            {admin && (
              <div className="max-w-[360px] mb-3">
                <Dropdown id="tm-add-member" placeholder="Add person" value=""
                  options={(members as any[]).filter(m => !team.members.includes(m.userId)).map(m => ({ value: m.userId, label: m.email, hint: m.role }))}
                  onChange={v => { patch(team._key, { members: [...team.members, v] }); if (removedMember?.userId === v) setRemovedMember(null); }} />
              </div>
            )}
            <table className="w-full text-[14px]">
              <tbody>
                {team.members.map(u => (
                  <tr key={u} className="h-10 border-b border-[#f4f4f4]">
                    <td className="px-2">{email[u] || u}</td>
                    <td className="text-right w-32">{admin && <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { patch(team._key, { members: team.members.filter(x => x !== u) }); setRemovedMember({ team: team._key, userId: u }); }}>Remove</button>}</td>
                  </tr>
                ))}
                {removedMember?.team === team._key && !team.members.includes(removedMember.userId) && (
                  <tr className="h-10 border-b border-[#f4f4f4]">
                    <td className="px-2 text-[#6f6f6f] line-through">{email[removedMember.userId] || removedMember.userId}</td>
                    <td className="text-right"><span className="px-3 text-[#6f6f6f]">Removed</span><button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { patch(team._key, { members: [...team.members, removedMember.userId] }); setRemovedMember(null); }}>Undo</button></td>
                  </tr>
                )}
                {!team.members.length && removedMember?.team !== team._key && <tr><td className="px-2 h-10 text-[#6f6f6f]">{team.ssoGroups.length ? 'Members come from the directory groups only' : 'No members'}</td></tr>}
              </tbody>
            </table>
          </Panel>

          </>}
          {teamTab === 'permissions' && <>
          <Panel title="Permissions">
            {selfApproval(team, areas).length > 0 && (
              <div className="mb-3"><Notice kind="warning">{team.name} can both submit and approve {joinWords(selfApproval(team, areas).map(a => AREA_LABEL[a] || a))}. One person in this team could approve their own change.</Notice></div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] table-fixed text-[13px]">
                <thead><tr className="h-10 border-b border-[#e0e0e0] text-left text-[12px] text-[#525252]"><th className="px-2 font-normal w-[150px] sticky left-0 bg-white z-10">Area</th>{actions.map(a => <th key={a} title={ACTION_LABEL[a]} className="px-0.5 font-normal text-center">{SHORT[a]}</th>)}</tr></thead>
                <tbody>
                  {areas.map(ar => {
                    const both = (team.rights[ar] || []).includes('submit') && (team.rights[ar] || []).includes('approve');
                    return (
                      <tr key={ar} className={`h-10 border-b border-[#f4f4f4] ${both ? 'bg-[#fcf4d6]' : ''}`}>
                        <td className={`px-2 sticky left-0 z-10 ${both ? 'bg-[#fcf4d6]' : 'bg-white'}`}>{AREA_LABEL[ar] || ar}</td>
                        {actions.map(a => (
                          <td key={a} title={`${AREA_LABEL[ar] || ar}: ${ACTION_LABEL[a]}`} className="text-center"><Tick disabled={ro} label={`${team.name} ${ar} ${a}`} checked={(team.rights[ar] || []).includes(a)} onChange={() => patch(team._key, { rights: { ...team.rights, [ar]: toggle(team.rights[ar] || [], a) } })} /></td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-4 border-t border-[#e0e0e0] pt-3">
              <div className="text-[14px] text-[#161616] mb-1">What can this team do?</div>
              <ul className="text-[14px] text-[#525252] space-y-0.5" data-testid="team-summary">
                {summary(team, areas, actions, projectName).map(s => <li key={s}>{s}</li>)}
              </ul>
            </div>
          </Panel>

          </>}
          {teamTab === 'products' && <>
          <Panel title={team.products.length ? `Products · limited to ${team.products.length}` : 'Products · all'}>
            <table className="w-full text-[14px] table-fixed">
              <thead><tr className="bg-[#e0e0e0] text-left"><th className="w-10 px-3" /><th className="h-10 px-3 font-semibold w-[40%]">Product group</th><th className="h-10 px-3 font-semibold">Products in it</th></tr></thead>
              <tbody>{(data.products || []).map((p: any) => (
                <tr key={p.name} className="border-t border-[#e0e0e0]">
                  <td className="px-3"><Tick disabled={ro} checked={team.products.includes(p.name)} onChange={() => patch(team._key, { products: toggle(team.products, p.name) })} label={`${team.name} product ${p.name}`} /></td>
                  <td className="h-10 px-3 truncate">{p.name}</td>
                  <td className="px-3 text-[13px] text-[#525252] truncate" title={p.topics.join(', ')}>{p.topics.join(', ')}</td>
                </tr>))}</tbody>
            </table>
            <div className="flex flex-wrap gap-2 mt-2">
              {team.products.filter(x => !(data.products || []).some((p: any) => p.name === x)).map(x => (
                <label key={x} className="flex items-center gap-1.5 text-[13px] border border-[#da1e28] text-[#da1e28] px-2 h-8">
                  <Tick checked disabled={ro} onChange={() => patch(team._key, { products: toggle(team.products, x) })} label={`${team.name} unknown product ${x}`} />{x} (not a product)
                </label>
              ))}
            </div>
          </Panel>
          </>}
          {teamTab === 'projects' &&
          <Panel title={team.projects.length ? `Projects · limited to ${team.projects.length}` : 'Projects · all'}>
            <table className="w-full text-[14px] table-fixed">
              <thead><tr className="bg-[#e0e0e0] text-left"><th className="w-10 px-3" /><th className="h-10 px-3 font-semibold">Project</th></tr></thead>
              <tbody>
                <tr className="border-t border-[#e0e0e0]">
                  <td className="px-3"><Tick disabled={ro || !team.projects.length} checked={!team.projects.length} onChange={() => patch(team._key, { projects: [] })} label={`${team.name} all projects`} /></td>
                  <td className="h-10 px-3">All projects</td>
                </tr>
                {[...projects, ...team.projects.filter(id => !projects.some(p => p.id === id)).map(id => ({ id, name: 'Deleted project' }))].map(p => (
                <tr key={p.id} className="border-t border-[#e0e0e0]">
                  <td className="px-3"><Tick disabled={ro} checked={team.projects.includes(p.id)} onChange={() => patch(team._key, { projects: toggle(team.projects, p.id) })} label={`${team.name} project ${p.name}`} /></td>
                  <td className="h-10 px-3 truncate">{p.name}</td>
                </tr>))}
              </tbody>
            </table>
          </Panel>}
        </div>
        )}
      </div>
      )}
      {admin && <details className="mt-8 bg-white border border-[#e0e0e0]">
        <summary className="h-12 px-4 flex items-center cursor-pointer text-[14px] font-semibold">Advanced</summary>
        <div className="px-4 pb-4 flex flex-wrap items-center gap-3 text-[14px]">
          <span className="flex-1 min-w-[260px]">Permissions come from {cfg.enabled ? 'these teams' : 'each person\'s tenant role'}.</span>
          <Btn kind="tertiary" onClick={() => setAskModel(true)}>{cfg.enabled ? 'Use tenant roles instead' : 'Use teams for permissions'}</Btn>
        </div>
      </details>}
      {askModel && <SafetyConfirm title={cfg.enabled ? 'Use tenant roles for permissions?' : 'Use teams for permissions?'} onClose={() => setAskModel(false)}
        what={cfg.enabled ? 'Everyone\'s rights will come from their tenant role (Owner, Admin, Member, Viewer). Team rights stop applying.' : 'Everyone\'s rights will come from the teams they are in. People in no team keep their tenant role.'}
        onConfirm={() => { const c = { ...cfg, enabled: !cfg.enabled }; setCfg(c); setAskModel(false); save.mutate({ ...strip(c), confirm: true }); }} />}
      </OrgTabs>
    </PageContent>
  );
}

const SHORT: Record<string, string> = { view: 'View', use: 'Use', edit: 'Edit', submit: 'Submit', validate: 'Sign off', approve: 'Approve', release: 'Release', propose: 'Propose' };
/** Labels from the access model: renamed system areas/actions and the custom ones. */
function setLabels(v: any) {
  for (const a of v?.areas || []) if (!a.system || a.label) AREA_LABEL[a.key] = a.label;
  for (const a of v?.actions || []) if (!a.system || a.label) {
    ACTION_LABEL[a.key] = a.label;
    if (!a.system) { SHORT[a.key] = a.label; VERB[a.key] = `can ${a.label.toLowerCase()}`; }
    else if (a.label !== ({ view: 'View', use: 'Use', edit: 'Edit', submit: 'Submit', approve: 'Approve', release: 'Release', propose: 'Propose' } as any)[a.key]) SHORT[a.key] = a.label;
  }
}
function Compare({ teams, areas, actions, projectName, onOpen }: { teams: Team[]; areas: string[]; actions: string[]; projectName: (id: string) => string; onOpen: (k: string) => void }) {
  return (
    <div className="bg-white overflow-x-auto">
      <table className="w-full min-w-[900px] text-[13px]">
        <thead>
          <tr className="h-10 border-b border-[#e0e0e0] text-left text-[12px] text-[#525252]">
            <th className="px-3 font-normal w-[170px]">Area</th>
            {teams.map(t => <th key={t._key} className="px-2 font-normal"><button type="button" className="text-[#0f62fe] hover:underline text-left" onClick={() => onOpen(t._key)}>{t.name}</button></th>)}
          </tr>
        </thead>
        <tbody>
          {areas.map(ar => (
            <tr key={ar} className="border-b border-[#f4f4f4] align-top">
              <td className="px-3 py-2">{AREA_LABEL[ar] || ar}</td>
              {teams.map(t => {
                const acts = actions.filter(a => (t.rights[ar] || []).includes(a));
                const both = acts.includes('submit') && acts.includes('approve');
                return <td key={t._key} className={`px-2 py-2 ${both ? 'bg-[#fcf4d6]' : ''} ${acts.length ? 'text-[#161616]' : 'text-[#a8a8a8]'}`}>{acts.length ? acts.map(a => SHORT[a]).join(', ') : '—'}</td>;
              })}
            </tr>
          ))}
          {([['Products', t => t.products], ['Projects', t => t.projects.map(projectName)]] as [string, (t: Team) => string[]][]).map(([head, of]) => (
          <tr key={head} className="align-top border-b border-[#f4f4f4]">
            <td className="px-3 py-2 text-[#525252]">{head}</td>
            {teams.map(t => <td key={t._key} className="px-2 py-2 text-[#525252]">{of(t).join(', ') || 'All'}</td>)}
          </tr>))}
          <tr className="align-top">
            <td className="px-3 py-2 text-[#525252]">Members</td>
            {teams.map(t => <td key={t._key} className="px-2 py-2 text-[#525252]">{t.members.length}{t.ssoGroups.length ? ` + ${t.ssoGroups.join(', ')}` : ''}</td>)}
          </tr>
        </tbody>
      </table>
    </div>
  );
}
