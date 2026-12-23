'use client';
// Admin > Teams: pick a team, then what it may do per area, first; its members, products and projects are tabs, its name
// and directory (AD, SSO) groups are under "…". Changes stay on this page until Save; Undo changes goes back to what is saved,
// and leaving the page with changes asks first.
// The API (access.service can()) enforces the same grid. ?team=, ?tab= and ?view=compare hold what is open.
import { Suspense, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { SafetyConfirm } from '@/components/SafetyConfirm';
import { PageContent } from '@/components/layout/AppShell';
import { Btn, Input, Modal, Notice, Table, TableBox, Tag, Td } from '@/components/pipeline/ui';
import { Empty, OverflowMenu, TabRow } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { LeaveGuard } from '@/components/layout/LeaveGuard';
import { api, tenantApi } from '@/lib/api';
import { useAddress } from '@/lib/address';
import { Tick } from '@/components/settings/Tick';
import { withDataRights } from '@/lib/people-here';

// system labels; Areas and actions may rename them and add custom areas / actions (setLabels below)
const AREA_LABEL: Record<string, string> = { models: 'Models & scorecards', shared_rules: 'Shared rules', products: 'Products', data: 'Data', integration: 'Integration', release: 'Release', live_params: 'Live settings', audit: 'Audit trail' };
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

const TABS = ['rights', 'members', 'products', 'projects'] as const;
/** Teams not saved yet have no id: their key on this page stands in for it. */
const idOf = (t: Team) => t.id || t._key;

function TeamsPage() {
  const qc = useQueryClient(); const at = useAddress();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = !!t && (t.role === 'OWNER' || t.role === 'ADMIN'); const ro = !admin;
  const { data, error } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access') });
  const { data: members = [] } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  const [cfg, setCfg] = useState<{ enabled: boolean; teams: Team[] } | null>(null);
  const [saved, setSaved] = useState<string>('');
  const [askModel, setAskModel] = useState(false); const [editing, setEditing] = useState<string | null>(null);
  const [gone, setGone] = useState<{ team: string; userId: string } | null>(null);
  const load = (d: any) => { const c = { enabled: !!d.enabled, teams: ((d.teams || []) as any[]).map(withKey) }; setCfg(c); setSaved(JSON.stringify(strip(c))); return c; };
  const dirty = !!cfg && JSON.stringify(strip(cfg)) !== saved;
  // teams change on People as well: take what the server has now, unless something here is not saved yet
  useEffect(() => { if (data && !dirty) load(data); }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({ meta: { silent: true }, mutationFn: (b: any) => api.post<any>('/tenant/access', b),
    onSuccess: (out: any) => { const was = cfg ? cfg.teams.filter(x => !x._removed).findIndex(x => x === team) : -1; const c = load(out); setGone(null);
      qc.invalidateQueries({ queryKey: ['access'] }); qc.invalidateQueries({ queryKey: ['tenant'] });
      if (team && !team.id && c.teams[was]) at.set({ team: idOf(c.teams[was]) }); } });
  const person = useMemo(() => Object.fromEntries((members as any[]).map(m => [m.userId, m])), [members]);
  const live = (cfg?.teams || []).filter(x => !x._removed);
  const team = live.find(x => idOf(x) === at.get('team')) || live[0];
  if (!data || !cfg) return <PageContent><OrgTabs>{error && <Notice kind="error">{(error as Error).message}</Notice>}</OrgTabs></PageContent>;

  const areas: string[] = data.areas, actions: string[] = data.actions;
  setLabels(data.modelView);
  const tab = TABS.find(x => x === at.get('tab')) || 'rights'; const compare = at.get('view') === 'compare';
  const patch = (key: string, p: Partial<Team>) => setCfg({ ...cfg, teams: cfg.teams.map(x => x._key === key ? { ...x, ...p } : x) });
  const addTeam = () => { const n = withKey({ id: '', name: `New team ${live.length + 1}`, ssoGroups: [], members: [], products: [], projects: [], rights: Object.fromEntries(areas.map(a => [a, []])) }); setCfg({ ...cfg, teams: [...cfg.teams, n] }); at.set({ team: n._key, view: null, tab: null }); setEditing(n._key); };
  const projects: { id: string; name: string }[] = data.resources?.projects || [];
  const projectName = (id: string) => projects.find(p => p.id === id)?.name || 'a deleted project';
  const textBtn = 'h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]';
  const both = team ? selfApproval(team, areas) : []; const edited = cfg.teams.find(x => x._key === editing);

  return (
    <PageContent>
      <LeaveGuard when={dirty} />
      <OrgTabs tabs={[{ key: 'team', label: 'Teams' }, { key: 'compare', label: 'Compare teams' }]} tab={compare ? 'compare' : 'team'} onTab={k => at.set({ view: k === 'compare' ? k : null })}
        actions={admin && dirty && <><Tag tone="orange">Unsaved changes</Tag><Btn kind="ghost" disabled={save.isPending} onClick={() => { save.reset(); setGone(null); load(data); }}>Undo changes</Btn></>}
        primary={admin && <Btn onClick={() => save.mutate(strip(cfg))} disabled={!dirty || save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>}
        more={admin ? [{ label: cfg.enabled ? 'Use organization roles instead' : 'Use teams for permissions', onClick: () => { save.reset(); setAskModel(true); } }] : []}>
      {save.isError && !askModel && <div className="mb-3"><Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice></div>}
      {!cfg.enabled && <div className="mb-3"><Notice kind="warning">Permissions come from each person's organization role now. What is set here has no effect until teams are used for permissions.</Notice></div>}

      {compare ? <Compare teams={live} areas={areas} actions={actions} projectName={projectName} onOpen={x => at.set({ team: idOf(x), view: null })} /> : (
      <div className="grid gap-4 xl:grid-cols-[200px_minmax(0,1fr)] items-start">
        <nav aria-label="Teams" className="bg-white min-w-0">
          <ul className="max-h-[208px] overflow-y-auto xl:max-h-none">
            {cfg.teams.map(x => (
              <li key={x._key} className="border-b border-[#f4f4f4]">
                {x._removed ? (
                  <div className="h-10 pl-4 flex items-center justify-between text-[14px]">
                    <span className="text-[#6f6f6f] line-through truncate">{x.name}</span>
                    <button type="button" aria-label={`Undo removing ${x.name}`} className={textBtn} onClick={() => { patch(x._key, { _removed: false }); at.set({ team: idOf(x) }); }}>Undo</button>
                  </div>
                ) : (
                  <button type="button" onClick={() => at.set({ team: idOf(x) })} aria-current={x === team ? 'true' : undefined} title={x.name}
                    className={`w-full h-10 px-4 text-left text-[14px] truncate border-l-[3px] ${x === team ? 'border-[#0f62fe] bg-[#e8e8e8] text-[#161616]' : 'border-transparent text-[#525252] hover:bg-[#e8e8e8]'}`}>{x.name || 'Untitled team'}</button>
                )}
              </li>
            ))}
          </ul>
          {admin && <Btn kind="ghost" onClick={addTeam}>Add team</Btn>}
        </nav>

        {!team ? <Empty boxed action={admin && <Btn kind="tertiary" onClick={() => setCfg({ ...cfg, teams: ((data.defaults || []) as any[]).map(withKey) })}>Start from the standard teams</Btn>}>No teams yet</Empty> : (
        <section className="min-w-0 bg-white">
          <div className="pl-4 pr-2 h-12 flex items-center gap-3"><h2 className="text-[16px] truncate">{team.name || 'Untitled team'}</h2><span className="flex-1 min-w-0 truncate text-[14px] text-[#525252]" title={team.description}>{team.description}</span>
            <OverflowMenu label={`More for ${team.name}`} items={[{ label: admin ? 'Name and directory groups' : 'Directory groups', onClick: () => setEditing(team._key) },
              { label: 'Remove team', danger: true, hidden: !admin, onClick: () => { const next = live.find(x => x !== team); patch(team._key, { _removed: true }); at.set({ team: next ? idOf(next) : null }); } }]} /></div>
          <TabRow tab={tab} onTab={k => at.set({ tab: k === 'rights' ? null : k })} tabs={[{ key: 'rights', label: 'Rights' }, { key: 'members', label: 'Members', count: team.members.length }, { key: 'products', label: team.products.length ? `Products (${team.products.length})` : 'Products (all)' }, { key: 'projects', label: team.projects.length ? `Projects (${team.projects.length})` : 'Projects (all)' }]} />

          {tab === 'rights' && <>
            {both.length > 0 && <Notice kind="warning">{team.name} can both submit and approve {joinWords(both.map(a => AREA_LABEL[a] || a))}. One person in this team could approve their own change.</Notice>}
            <TableBox label={`Rights of ${team.name}`}>
              {/* narrow enough for the card beside the list of teams; more actions of the organization's own scroll in the box */}
              <table className="w-full table-fixed text-[14px]" style={{ minWidth: 128 + actions.length * 64 }}>
                <thead><tr className="h-10 text-left"><th className="px-3 font-semibold w-[128px] 2xl:w-[176px]">Area</th>{actions.map(a => <th key={a} title={ACTION_LABEL[a]} className="!px-0.5 font-semibold text-center"><span lang="en" className="block text-[12px] leading-4 break-words hyphens-auto">{SHORT[a] || a}</span></th>)}</tr></thead>
                <tbody>
                  {areas.map(ar => (
                    <tr key={ar} className={`h-10 border-b border-[#e0e0e0] ${both.includes(ar) ? 'bg-[#fcf4d6]' : ''}`}>
                      <th scope="row" className="px-3 py-1 text-left leading-5 font-normal">{AREA_LABEL[ar] || ar}</th>
                      {actions.map(a => <td key={a} className="text-center"><Tick disabled={ro} label={`${AREA_LABEL[ar] || ar}: ${ACTION_LABEL[a] || a}`} checked={(team.rights[ar] || []).includes(a)} onChange={() => patch(team._key, { rights: { ...team.rights, [ar]: toggle(team.rights[ar] || [], a) } })} /></td>)}
                    </tr>))}
                </tbody>
              </table>
            </TableBox>
            <div className="p-4">
              <h3 className="text-[14px] font-semibold mb-1">What can this team do?</h3>
              <ul className="text-[14px] text-[#525252] space-y-0.5" data-testid="team-summary">{summary(team, areas, actions, projectName).map(x => <li key={x}>{x}</li>)}</ul>
            </div>
          </>}
          {tab === 'members' && <>
            {admin && <div className="p-4 max-w-[392px]"><Dropdown id="tm-add-member" placeholder="Add person" value=""
              options={(members as any[]).filter(m => !team.members.includes(m.userId)).map(m => ({ value: m.userId, label: m.email, hint: m.role }))}
              onChange={v => { patch(team._key, { members: [...team.members, v] }); if (gone?.userId === v) setGone(null); }} /></div>}
            <Table head={['Person', 'Email', '']} empty={team.members.length || gone?.team === team._key ? null : <Empty>{team.ssoGroups.length ? 'Members come from the directory groups only' : 'Nobody is in this team yet'}</Empty>}>
              {team.members.map(u => <tr key={u}><Td className="!whitespace-normal">{person[u] ? <Link href={`/settings/members?person=${u}`} className="text-[#0f62fe]">{person[u].name || person[u].email}</Link> : u}</Td><Td className="max-w-[280px]"><div className="truncate" title={person[u]?.email}>{person[u]?.email || '—'}</div></Td>
                <Td className="text-right">{admin && <button type="button" aria-label={`Remove ${person[u]?.email || u}`} className={textBtn} onClick={() => { patch(team._key, { members: team.members.filter(x => x !== u) }); setGone({ team: team._key, userId: u }); }}>Remove</button>}</Td></tr>)}
              {gone?.team === team._key && !team.members.includes(gone.userId) && <tr><Td className="text-[#6f6f6f] line-through">{person[gone.userId]?.name || gone.userId}</Td><Td className="text-[#6f6f6f]">{person[gone.userId]?.email}</Td>
                <Td className="text-right"><span className="px-3 text-[#6f6f6f]">Removed</span><button type="button" className={textBtn} onClick={() => { patch(team._key, { members: [...team.members, gone.userId] }); setGone(null); }}>Undo</button></Td></tr>}
            </Table>
            {team.ssoGroups.length > 0 && <div className="p-4 text-[14px] text-[#525252]">Also everyone in the directory groups <span className="font-mono text-[13px]">{team.ssoGroups.join(', ')}</span></div>}
          </>}
          {tab === 'products' && <>
            <Table head={[{ label: 'Product group', width: '45%' }, 'Products in it']} empty={(data.products || []).length ? null : <Empty>There are no products yet</Empty>}>
              {((data.products || []) as any[]).map(p => <tr key={p.name}><Td className="!whitespace-normal"><Ticked name={p.name}><Tick disabled={ro} checked={team.products.includes(p.name)} onChange={() => patch(team._key, { products: toggle(team.products, p.name) })} label={`${team.name} product ${p.name}`} /></Ticked></Td><Td className="!whitespace-normal text-[#525252]">{p.topics.join(', ')}</Td></tr>)}
              {team.products.filter(x => !(data.products || []).some((p: any) => p.name === x)).map(x => <tr key={x}><Td className="!whitespace-normal"><Ticked name={x}><Tick checked disabled={ro} onChange={() => patch(team._key, { products: toggle(team.products, x) })} label={`${team.name} unknown product ${x}`} /></Ticked></Td><Td><Tag tone="red">Not a product</Tag></Td></tr>)}
            </Table>
          </>}
          {tab === 'projects' && (
            <Table head={['Project']}>
              <tr><Td><Ticked name="All projects"><Tick disabled={ro || !team.projects.length} checked={!team.projects.length} onChange={() => patch(team._key, { projects: [] })} label={`${team.name} all projects`} /></Ticked></Td></tr>
              {[...projects, ...team.projects.filter(id => !projects.some(p => p.id === id)).map(id => ({ id, name: 'Deleted project' }))].map(p => (
                <tr key={p.id}><Td className="!whitespace-normal"><Ticked name={p.name}><Tick disabled={ro} checked={team.projects.includes(p.id)} onChange={() => patch(team._key, { projects: toggle(team.projects, p.id) })} label={`${team.name} project ${p.name}`} /></Ticked></Td></tr>))}
            </Table>)}
        </section>
        )}
      </div>
      )}
      {edited && <Details key={edited._key} team={edited} ro={ro} onClose={() => setEditing(null)} onDone={p => { patch(edited._key, p); setEditing(null); }} />}
      {askModel && <SafetyConfirm title={cfg.enabled ? 'Use organization roles for permissions?' : 'Use teams for permissions?'} onClose={() => setAskModel(false)} busy={save.isPending} error={save.isError ? (save.error as any)?.message : null}
        what={cfg.enabled ? 'Everyone\'s rights will come from their organization role (Owner, Admin, Member, Viewer). Team rights stop applying.' : 'Everyone\'s rights will come from the teams they are in. People in no team keep their organization role.'}
        onConfirm={() => save.mutate({ ...strip({ ...cfg, enabled: !cfg.enabled }), confirm: true }, { onSuccess: () => setAskModel(false) })} />}
      </OrgTabs>
    </PageContent>
  );
}

/** A name to tick, in the first cell of its row. */
const Ticked = ({ name, children }: { name: string; children: React.ReactNode }) => <span className="flex items-center gap-2 -ml-2">{children}<span className="min-w-0 break-words">{name}</span></span>;

/** Name, description and directory groups. Applied to the team on the page; the page's Save keeps them. */
function Details({ team, ro, onClose, onDone }: { team: Team; ro: boolean; onClose: () => void; onDone: (p: Partial<Team>) => void }) {
  const [name, setName] = useState(team.name); const [description, setDescription] = useState(team.description || ''); const [groups, setGroups] = useState(team.ssoGroups); const [group, setGroup] = useState('');
  const withTyped = () => { const g = group.trim(); return g && !groups.some(x => x.toLowerCase() === g.toLowerCase()) ? [...groups, g] : groups; };
  const addGroup = () => { setGroups(withTyped()); setGroup(''); };
  return (
    <Modal title={ro ? team.name : 'Name and directory groups'} onClose={onClose} onSubmit={ro ? undefined : () => onDone({ name: name.trim(), description, ssoGroups: withTyped() })} submitLabel="Apply" submitDisabled={!name.trim()}>
      <Input label="Name" id="tm-name" value={name} onChange={setName} disabled={ro} />
      <Input label="Description" id="tm-desc" value={description} onChange={setDescription} disabled={ro} />
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Directory, AD or SSO groups</legend>
        <ul className="border border-[#e0e0e0]">{groups.map(g => (
          <li key={g} className="h-10 pl-3 flex items-center justify-between border-b border-[#e0e0e0] last:border-b-0 font-mono text-[13px]"><span className="truncate">{g}</span>
            {!ro && <button type="button" aria-label={`Remove group ${g}`} className="h-10 w-10 flex items-center justify-center hover:bg-[#e8e8e8]" onClick={() => setGroups(groups.filter(x => x !== g))}><X aria-hidden className="h-4 w-4" /></button>}</li>))}
          {!groups.length && <li className="h-10 px-3 flex items-center text-[14px] text-[#525252]">None</li>}</ul>
        {!ro && <div className="flex items-end gap-2 mt-2" onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addGroup(); } }}>
          <Input label="Group name" id="tm-group" mono value={group} onChange={setGroup} className="flex-1" />
          <Btn type="button" kind="tertiary" disabled={!group.trim()} onClick={addGroup}>Add group</Btn></div>}
      </fieldset>
    </Modal>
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
function Compare({ teams, areas, actions, projectName, onOpen }: { teams: Team[]; areas: string[]; actions: string[]; projectName: (id: string) => string; onOpen: (t: Team) => void }) {
  return (
    <TableBox label="Compare teams" className="bg-white">
      <table className="w-full text-[13px]" style={{ minWidth: 140 + teams.length * 96 }}>
        <thead>
          <tr className="h-10 text-left">
            <th className="px-4 font-semibold w-[140px]">Area</th>
            {teams.map(t => <th key={t._key} className="px-2 font-semibold"><button type="button" className="text-[#0f62fe] hover:underline text-left" onClick={() => onOpen(t)}>{t.name}</button></th>)}
          </tr>
        </thead>
        <tbody>
          {areas.map(ar => (
            <tr key={ar} className="border-b border-[#f4f4f4] align-top">
              <td className="px-4 py-2">{AREA_LABEL[ar] || ar}</td>
              {teams.map(t => {
                const acts = actions.filter(a => (t.rights[ar] || []).includes(a));
                const both = acts.includes('submit') && acts.includes('approve');
                return <td key={t._key} className={`px-2 py-2 ${both ? 'bg-[#fcf4d6]' : ''} ${acts.length ? 'text-[#161616]' : 'text-[#6f6f6f]'}`}>{acts.length ? acts.map(a => SHORT[a]).join(', ') : '—'}</td>;
              })}
            </tr>
          ))}
          {([['Products', t => t.products], ['Projects', t => t.projects.map(projectName)]] as [string, (t: Team) => string[]][]).map(([head, of]) => (
          <tr key={head} className="align-top border-b border-[#f4f4f4]">
            <td className="px-4 py-2 text-[#525252]">{head}</td>
            {teams.map(t => <td key={t._key} className="px-2 py-2 text-[#525252]">{of(t).join(', ') || 'All'}</td>)}
          </tr>))}
          <tr className="align-top">
            <td className="px-4 py-2 text-[#525252]">Members</td>
            {teams.map(t => <td key={t._key} className="px-2 py-2 text-[#525252]">{t.members.length}{t.ssoGroups.length ? ` + ${t.ssoGroups.join(', ')}` : ''}</td>)}
          </tr>
        </tbody>
      </table>
    </TableBox>
  );
}
