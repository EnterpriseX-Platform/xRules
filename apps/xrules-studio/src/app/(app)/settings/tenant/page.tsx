'use client';
// Three addresses, one file: Organization (/settings), People (/settings/members), and what each role may do (/settings/roles).
import Link from 'next/link';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useSearchParams, usePathname } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Table, Td, Btn, Input, Notice, Modal, Tag, fmtTime } from '@/components/pipeline/ui';
import { OverflowMenu, WorkArea } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Tick } from '@/components/settings/Tick';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { tenantApi, api } from '@/lib/api';
import { useAddress } from '@/lib/address';
import { appLocale } from '@/lib/locale';
import { useAuth } from '@/lib/store';
import { toastChanged } from '@/lib/listRemove';
import { saveTeamsOf, teamsOf, type TeamRow } from '@/lib/team-members';

const ROLE_OPTS = [
  { value: 'OWNER', label: 'Owner', hint: 'full control' },
  { value: 'ADMIN', label: 'Admin', hint: 'people, all projects' },
  { value: 'INTEGRATOR', label: 'Integrator', hint: 'rules + Integration' },
  { value: 'MEMBER', label: 'Member', hint: 'rules and flows' },
  { value: 'VIEWER', label: 'Viewer', hint: 'read only' },
];
const roleLabel = (r: string) => ROLE_OPTS.find(o => o.value === r)?.label ?? r;
const fieldLabel = 'block text-[12px] text-[#525252] mb-1.5';

export default function TenantSettingsPageWrapper() {
  return <Suspense><TenantSettingsPage /></Suspense>;
}

function TenantSettingsPage() {
  const sp = useSearchParams();
  const path = usePathname() || '';
  const q = sp.get('tab');
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = !!t && (t.role === 'OWNER' || t.role === 'ADMIN');
  return (
    <PageContent>
      {path.endsWith('/roles') || q === 'Roles' ? <Roles /> : !t ? <OrgTabs /> : path.endsWith('/members') || q === 'Members' ? <People me={t} admin={admin} /> : <General t={t} admin={admin} />}
    </PageContent>
  );
}

/** Name, description, the locale and currency the organization writes in, and the time zone its days are in: one form, one Save. */
function General({ t, admin }: { t: any; admin: boolean }) {
  const qc = useQueryClient();
  const setWorkspace = useAuth(s => s.setWorkspace);
  const was = { name: t.name as string, description: (t.description ?? '') as string, locale: (t.locale || 'en-GB') as string, currency: (t.currency || '') as string, timeZone: (t.timeZone || '') as string };
  const [f, setF] = useState(was); const set = (k: keyof typeof was) => (v: string) => setF(x => ({ ...x, [k]: v }));
  useEffect(() => setF(was), [was.name, was.description, was.locale, was.currency, was.timeZone]); // eslint-disable-line react-hooks/exhaustive-deps
  // only what was changed is sent
  const changed = Object.fromEntries((Object.keys(was) as (keyof typeof was)[]).filter(k => f[k] !== was[k]).map(k => [k, f[k]]));
  const dirty = Object.keys(changed).length > 0;
  const save = useMutation({ meta: { silent: true },
    mutationFn: () => tenantApi.update(changed),
    onSuccess: (u: any) => { setWorkspace({ id: u.id, slug: u.slug, name: u.name }); qc.invalidateQueries({ queryKey: ['tenant'] }); qc.invalidateQueries({ queryKey: ['tenants'] }); },
  });
  let sample = 'Not a locale'; try { sample = `${new Date().toLocaleString(f.locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} · ${(12345.6).toLocaleString(f.locale)}`; } catch {}
  return (
    <OrgTabs primary={admin && <Btn type="submit" form="org-form" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>}>
      <div className="max-w-[760px] space-y-4">
        {!admin && <Notice>Only owners and admins can change these details.</Notice>}
        {save.error && <Notice kind="error">{(save.error as any).message}</Notice>}
        {save.isSuccess && !dirty && <Notice kind="success">Saved</Notice>}
        <Panel title={<h2>Details</h2>}>
          <form id="org-form" className="space-y-4" onSubmit={e => { e.preventDefault(); if (admin && dirty && !save.isPending) save.mutate(); }}>
            <Input label="Name" id="t-name" value={f.name} onChange={set('name')} disabled={!admin} />
            <Input label="Description" id="t-desc" value={f.description} onChange={set('description')} disabled={!admin} />
            <div>
              <Input label="Locale (how dates and numbers are written)" id="t-locale" value={f.locale} onChange={set('locale')} disabled={!admin} className="max-w-[320px]" />
              <div className="mt-1.5 text-[13px] text-[#525252]">Shows as: {sample}</div>
            </div>
            <Input label="Currency (amounts in templates)" id="t-currency" value={f.currency} onChange={set('currency')} disabled={!admin} className="max-w-[320px]" />
            <Input label="Time zone" id="t-zone" placeholder="Europe/London" value={f.timeZone} onChange={set('timeZone')} disabled={!admin} className="max-w-[320px]" />
          </form>
        </Panel>
        <dl className="px-4 grid grid-cols-[120px_minmax(0,1fr)] gap-y-1.5 text-[13px] text-[#525252]">
          <dt>Short name</dt><dd className="font-mono text-[12px]">{t.slug}</dd>
          <dt>API address</dt><dd className="font-mono text-[12px] break-all">/{t.slug}/v&#123;n&#125;/decisions/&#123;name&#125;</dd>
          <dt>Your role</dt><dd>{roleLabel(t.role)}</dd>
          <dt>Created</dt><dd>{new Date(t.createdAt).toLocaleDateString(appLocale())}</dd>
        </dl>
      </div>
    </OrgTabs>
  );
}

const teamTicks = (teams: TeamRow[], on: string[], set: (ids: string[]) => void, disabled = false) => (
  <ul>{teams.map(t => <li key={t.id} className="flex items-center gap-1 text-[14px]"><Tick label={t.name} disabled={disabled} checked={on.includes(t.id)} onChange={() => set(on.includes(t.id) ? on.filter(x => x !== t.id) : [...on, t.id])} /><span className="truncate" aria-hidden>{t.name}</span></li>)}</ul>);

/** While the teams give the rights, the only thing left of the role is who runs the organization. */
function RunsIt({ role, owner, disabled, onChange }: { role: string; owner: boolean; disabled: boolean; onChange: (role: string) => void }) {
  const one = (r: string, label: string) => <div className="flex items-center gap-1 text-[14px]"><Tick label={label} disabled={disabled} checked={role === r} onChange={() => onChange(role === r ? 'MEMBER' : r)} /><span aria-hidden>{label}</span></div>;
  return <div><h3 className={fieldLabel}>Runs the organization</h3>{one('ADMIN', 'Admin: people and all projects')}{(owner || role === 'OWNER') && one('OWNER', 'Owner: everything')}</div>;
}

/** Everyone in the organization; the chosen person's role and teams in the panel. ?person= is the open one. */
function People({ me, admin }: { me: any; admin: boolean }) {
  const qc = useQueryClient(); const at = useAddress();
  const user = useAuth(s => s.user);
  const { data: members = [], isFetched, error: unread } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  const { data: access } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access'), retry: false });
  const { data: removed = [] } = useQuery({ queryKey: ['tenant-removed'], queryFn: () => api.get<any[]>('/tenant/members/removed'), enabled: admin });
  // rights come from the teams when this is on, else from the role with Approver and Can tune; owners and admins keep everything
  const teamsOn = !!access?.enabled; const teams: TeamRow[] = access?.teams || [];
  const inv = () => Promise.all(['tenant-members', 'tenant', 'tenant-removed', 'access'].map(k => qc.invalidateQueries({ queryKey: [k] })));
  const [adding, setAdding] = useState(false); const [removing, setRemoving] = useState<any>(null); const [showRemoved, setShowRemoved] = useState(false);
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null); const [err, setErr] = useState<string | null>(null);
  const onErr = (e: any) => setErr(e.message);
  const delM = useMutation({ mutationFn: (userId: string) => tenantApi.removeMember(userId), onSuccess: () => { setErr(null); setRemoving(null); at.set({ person: null }); inv(); }, onError: onErr });
  const restoreM = useMutation({ mutationFn: (id: string) => api.post(`/tenant/members/removed/${id}/restore`, {}), onSuccess: () => { setErr(null); inv(); }, onError: onErr });
  const opts = me.role === 'OWNER' ? ROLE_OPTS : ROLE_OPTS.filter(o => o.value !== 'OWNER');
  const mayEdit = (m: any) => admin && (me.role === 'OWNER' || m.role !== 'OWNER'); const always = (m: any) => m.role === 'OWNER' || m.role === 'ADMIN';
  const open = (members as any[]).find(m => m.userId === at.get('person'));
  const teamNames = (m: any) => teamsOf(teams, m.userId).map(t => t.name).join(', ');
  const rightsOf = (m: any) => [teamsOn && always(m) && `${roleLabel(m.role)}: everything`, teamNames(m)].filter(Boolean).join(' · ');
  const also = (m: any) => [!always(m) && m.canApprove && 'Approve', !always(m) && m.canTune && 'Tune live settings'].filter(Boolean).join(', ');
  return (
    <OrgTabs primary={admin && <Btn onClick={() => setAdding(true)}>Add person</Btn>} more={teamsOn ? undefined : [{ label: 'What each role may do', href: '/settings/roles' }]}>
      {issued && <div className="mb-4"><Notice>
        New account <span className="font-mono">{issued.email}</span> · temporary password <span className="font-mono font-semibold select-all">{issued.password}</span>
        <button type="button" className="ml-3 text-[#0f62fe] hover:underline" onClick={() => navigator.clipboard?.writeText(issued.password)}>Copy</button>
        <button type="button" className="ml-3 text-[#0f62fe] hover:underline" onClick={() => setIssued(null)}>Hide</button>
      </Notice></div>}
      {unread && <div className="mb-4"><Notice kind="error">{(unread as any).message}</Notice></div>}
      {err && !removing && <div className="mb-4"><Notice kind="error">{err}</Notice></div>}
      <WorkArea width={360} asideTitle={open ? open.name || open.email : undefined} asideKey={open?.userId} onClose={() => at.set({ person: null })}
        aside={open && <Person key={open.userId} m={open} self={open.userId === user?.id} mayEdit={mayEdit(open)} always={always(open)} opts={opts} teams={teams} teamsOn={teamsOn} admin={admin} onSaved={() => { setErr(null); return inv(); }} />}>
        <Table head={['Person', 'Email', ...(teamsOn ? [] : ['Role']), 'Teams', ...(teamsOn ? [] : ['Also may']), '']} empty={isFetched && !unread ? undefined : null}>
          {(members as any[]).map(m => { const self = m.userId === user?.id; const name = m.name || m.email; return (
            <tr key={m.userId} aria-current={open?.userId === m.userId ? 'true' : undefined}>
              <Td className="max-w-[240px]"><div className="whitespace-normal break-words"><button type="button" className="text-[#0f62fe] hover:underline" onClick={() => at.set({ person: m.userId })}>{name}</button>{self && <span className="text-[#525252]"> (you)</span>}</div></Td>
              <Td className="max-w-[260px]"><div className="truncate" title={m.email}>{m.email}</div></Td>
              {!teamsOn && <Td>{roleLabel(m.role)}</Td>}
              <Td className="max-w-[320px]">{teamsOn && !always(m) && !teamNames(m) ? <Tag tone="orange">{`No team, rights as ${roleLabel(m.role)}`}</Tag> : <div className="whitespace-normal break-words">{rightsOf(m) || '—'}</div>}</Td>
              {!teamsOn && <Td>{also(m) || '—'}</Td>}
              <Td className="!px-2 w-12"><OverflowMenu small label={`More for ${name}`} items={[{ label: 'Open', onClick: () => at.set({ person: m.userId }) }, { label: self ? 'Leave' : 'Remove', danger: true, hidden: !(mayEdit(m) || self), onClick: () => { setErr(null); setRemoving({ ...m, self }); } }]} /></Td>
            </tr>); })}
        </Table>
        {admin && (removed as any[]).length > 0 && <>
          <h2 className="mt-6"><button type="button" aria-expanded={showRemoved} onClick={() => setShowRemoved(v => !v)} className="h-10 flex items-center gap-2 text-[16px]"><ChevronDown aria-hidden className={`h-4 w-4 ${showRemoved ? '' : '-rotate-90'}`} />Removed people ({(removed as any[]).length})</button></h2>
          {showRemoved && <Table head={['Person', 'Email', 'Role', 'Removed', '']}>
            {(removed as any[]).map(r => <tr key={r.id}><Td>{r.name || r.email}</Td><Td className="max-w-[260px]"><div className="truncate" title={r.email}>{r.email}</div></Td><Td>{roleLabel(r.role)}</Td><Td className="!whitespace-normal">{fmtTime(r.removedAt)}{r.removedBy ? ` by ${r.removedBy}` : ''}</Td>
              <Td className="text-right"><button type="button" aria-label={`Restore ${r.name || r.email}`} disabled={restoreM.isPending} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => restoreM.mutate(r.id)}>Restore</button></Td></tr>)}
          </Table>}
        </>}
      </WorkArea>
      {adding && <AddPerson opts={opts} teams={teams} teamsOn={teamsOn} onClose={() => setAdding(false)}
        onDone={(m, teamError) => { setAdding(false); setIssued(m?.tempPassword ? { email: m.email, password: m.tempPassword } : null); setErr(teamError); inv(); }} />}
      {removing && (
        <Modal title={removing.self ? 'Leave this organization?' : `Remove ${removing.name || removing.email}?`} onClose={() => { setRemoving(null); setErr(null); }} danger
          onSubmit={() => delM.mutate(removing.userId)} submitLabel={removing.self ? 'Leave organization' : 'Remove person'} submitDisabled={delM.isPending} error={err}>
          <p>{removing.self ? 'You lose access at once, with your role in the projects. An administrator can bring you back.' : `${removing.email} loses access at once, with the role in the projects. You can bring this person back under Removed people.`}</p>
        </Modal>
      )}
    </OrgTabs>
  );
}

/** Role, teams, and (while rights come from roles) the two extra rights of one person. Everything is saved at once. */
function Person({ m, self, mayEdit, always, opts, teams, teamsOn, admin, onSaved }: { m: any; self: boolean; mayEdit: boolean; always: boolean; opts: typeof ROLE_OPTS; teams: TeamRow[]; teamsOn: boolean; admin: boolean; onSaved: () => Promise<unknown> }) {
  const [err, setErr] = useState<string | null>(null);
  const put = useMutation({ mutationFn: (body: { role?: string; canApprove?: boolean; canTune?: boolean }) => api.put(`/tenant/members/${m.userId}`, body), onSuccess: () => { setErr(null); onSaved(); }, onError: (e: any) => setErr(e.message) });
  // each tick is saved by itself, one after the other: the teams are stored all together. `wish` shows a tick that is on its way.
  const [wish, setWish] = useState<Record<string, boolean>>({}); const line = useRef<Promise<unknown>>(Promise.resolve());
  const on = teams.filter(t => wish[t.id] ?? !!t.members?.includes(m.userId)).map(t => t.id); const name = m.name || m.email;
  const putIn = async (teamId: string, want: boolean) => {
    const now = teamsOf((await api.get<{ teams?: TeamRow[] }>('/tenant/access')).teams || [], m.userId).map(t => t.id).filter(x => x !== teamId);
    await saveTeamsOf(m.userId, want ? [...now, teamId] : now); await onSaved();
  };
  const inLine = (step: () => Promise<unknown>) => { const p = line.current.then(step); line.current = p.catch(() => {}); return p; };
  const setTeam = (t: TeamRow, want: boolean) => {
    setWish(w => ({ ...w, [t.id]: want }));
    inLine(() => putIn(t.id, want))
      .then(() => toastChanged(want ? `Added ${name} to ${t.name}` : `Removed ${name} from ${t.name}`, undefined, () => inLine(() => putIn(t.id, !want))),
        (e: any) => toastChanged(`Not saved, ${name} and ${t.name}: ${e?.message || 'the server did not answer'}`))
      .finally(() => setWish(w => { if (w[t.id] !== want) return w; const { [t.id]: _done, ...rest } = w; return rest; }));
  };
  const extra = (k: 'canApprove' | 'canTune', label: string) => <div className="flex items-center gap-1 text-[14px]"><Tick label={label} disabled={!mayEdit || always || put.isPending} checked={!!m[k]} onChange={() => put.mutate({ [k]: !m[k] })} /><span aria-hidden>{label}</span></div>;
  return (
    <div className="space-y-5">
      <div className="text-[14px] text-[#525252] break-all">{m.email}</div>
      {!teamsOn && <div>
        <div className="flex items-baseline justify-between"><label htmlFor="p-role" className={fieldLabel}>Role</label><Link href="/settings/roles" className="text-[12px] text-[#0f62fe]">What each role may do</Link></div>
        {mayEdit && !self ? <Dropdown id="p-role" value={m.role} options={opts} disabled={put.isPending} onChange={role => role !== m.role && put.mutate({ role })} /> : <div className="text-[14px]">{roleLabel(m.role)}</div>}
      </div>}
      {!teamsOn && <div><h3 className={fieldLabel}>Also may</h3>{extra('canApprove', 'Approve')}{extra('canTune', 'Tune live settings')}</div>}
      <div>
        <div className="flex items-baseline justify-between"><h3 className={fieldLabel}>Teams{teamsOn ? '' : ' (rights come from the role)'}</h3><Link href="/settings/teams" className="text-[12px] text-[#0f62fe]">Open teams</Link></div>
        {teams.length ? teamTicks(teams, on, ids => { const t = teams.find(x => ids.includes(x.id) !== on.includes(x.id)); if (t) setTeam(t, ids.includes(t.id)); }, !admin) : <div className="text-[14px] text-[#525252]">No teams yet</div>}
      </div>
      {teamsOn && <RunsIt role={m.role} owner={opts.some(o => o.value === 'OWNER')} disabled={!mayEdit || self || put.isPending} onChange={role => put.mutate({ role })} />}
      {err && <Notice kind="error">{err}</Notice>}
    </div>
  );
}

/** Email, teams and role in one form. The person is added first; when only the teams fail, that is said and nothing is undone. */
function AddPerson({ opts, teams, teamsOn, onClose, onDone }: { opts: typeof ROLE_OPTS; teams: TeamRow[]; teamsOn: boolean; onClose: () => void; onDone: (m: any, teamError: string | null) => void }) {
  const [email, setEmail] = useState(''); const [role, setRole] = useState('MEMBER'); const [on, setOn] = useState<string[]>([]); const [err, setErr] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: async () => {
      const m = await tenantApi.addMember({ email, role });
      try { if (on.length) await saveTeamsOf(m.userId, on); return { m, teamError: null }; }
      catch (e: any) { return { m, teamError: `${m.email || email} was added, but not to the teams: ${e.message}` }; }
    }, onSuccess: r => onDone(r.m, r.teamError), onError: (e: any) => setErr(e.message) });
  return (
    <Modal title="Add person" onClose={onClose} onSubmit={() => { setErr(null); add.mutate(); }} submitLabel="Add person" submitDisabled={!email.trim() || add.isPending} error={err}>
      <Input label="Email" id="m-email" value={email} onChange={setEmail} placeholder="name@company.com" />
      {teams.length > 0 && <fieldset><legend className={fieldLabel}>Teams{teamsOn ? '' : ' (rights come from the role)'}</legend>{teamTicks(teams, on, setOn)}</fieldset>}
      {teamsOn ? <RunsIt role={role} owner={opts.some(o => o.value === 'OWNER')} disabled={false} onChange={setRole} /> : <div>
        <div className="flex items-baseline justify-between"><label htmlFor="m-role" className={fieldLabel}>Role</label><Link href="/settings/roles" className="text-[12px] text-[#0f62fe]">What each role may do</Link></div>
        <Dropdown id="m-role" value={role} options={opts} onChange={setRole} />
      </div>}
    </Modal>
  );
}

const CAN: [string, (boolean | 'flag')[]][] = [
  // Owner, Admin, Integrator, Member, Viewer
  ['View rules, flows and results',            [true, true, true, true, true]],
  ['Create and edit rules and flows',          [true, true, true, true, false]],
  ['Publish and release',                      [true, true, true, true, false]],
  ['Approve changes',                          [true, true, 'flag', 'flag', false]],
  ['REST APIs, triggers, data sets, connections', [true, true, true, false, false]],
  ['Projects and project access',              [true, true, false, false, false]],
  ['People, API keys, webhooks',              [true, true, false, false, false]],
  ['Organization details, add owners',         [true, false, false, false, false]],
];
function Roles() {
  return (
    <OrgTabs actions={<Link href="/settings/members" className="h-9 px-3.5 rounded flex items-center text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">People</Link>}>
      <Table search={false} head={['Permission', ...ROLE_OPTS.map(r => r.label)]}>
        {CAN.map(([what, v]) => <tr key={what}><Td className="!whitespace-normal">{what}</Td>{v.map((ok, i) => <Td key={i}>{ok === 'flag' ? 'If Approver' : ok ? 'Yes' : <span className="text-[#6f6f6f]">No</span>}</Td>)}</tr>)}
      </Table>
    </OrgTabs>
  );
}
