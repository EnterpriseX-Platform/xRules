'use client';
// Project settings: everyone in one table, with the role here and (for administrators) the teams and, in two short lines,
// what role and teams together let the person change, approve and release. Name and visibility are under Edit project, deleting under "…".
import { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { toastRemoved } from '@/lib/listRemove';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Table, Td, Notice, Input, Btn, Modal, Tag } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { projectsApi, projectAccessApi, tenantApi, api } from '@/lib/api';
import { usePerms } from '@/lib/perms';
import { peopleHere } from '@/lib/people-here';
import { useAuth } from '@/lib/store';
import { FreezeForm, FreezeLine, useFreeze } from '@/components/ProjectFreeze';

const INHERIT = 'INHERIT';
const ROLE_OPTS = [
  { value: 'ADMIN', label: 'Admin', hint: 'settings, people' },
  { value: 'EDITOR', label: 'Editor', hint: 'create and edit' },
  { value: 'VIEWER', label: 'Viewer', hint: 'read only' },
];
const VISIBILITY = [
  { v: 'WORKSPACE', t: 'Everyone in the organization', d: 'Members edit, viewers read. A role in this project can raise or lower that.' },
  { v: 'PRIVATE', t: 'Only people added here', d: 'Hidden from everyone except owners, admins and the people given a role in this project.' },
];
const cap = (s?: string | null) => s ? s[0] + s.slice(1).toLowerCase() : '—';

export default function ProjectAccessPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient(); const router = useRouter();
  const user = useAuth(s => s.user); const perms = usePerms();
  const { data: p } = useQuery({ queryKey: ['project', projectId], queryFn: () => projectsApi.get(projectId) });
  const { data: people = [], isFetched } = useQuery({ queryKey: ['project-members', projectId], queryFn: () => projectAccessApi.members(projectId) });
  const { data: access } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access'), enabled: perms.admin });
  const { data: members } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members, enabled: perms.admin });
  const [err, setErr] = useState<string | null>(null); const [editing, setEditing] = useState(false);
  const [freezing, setFreezing] = useState(false); const freeze = useFreeze(projectId);
  const inv = () => { setErr(null); qc.invalidateQueries({ queryKey: ['project-members', projectId] }); qc.invalidateQueries({ queryKey: ['project', projectId] }); qc.invalidateQueries({ queryKey: ['projects'] }); };
  const role = useMutation({ mutationFn: (v: { userId: string; role: string | null }) => projectAccessApi.setRole(projectId, v.userId, v.role), onSuccess: inv, onError: (e: any) => setErr(e.message) });
  const admin = p?.myRole === 'ADMIN';
  // project role and teams put together: only administrators may read the teams
  const may = perms.admin && p && access && members ? new Map(peopleHere(p.id, members as any[], people as any[], access).map(x => [x.userId, x])) : null;
  const byGroup = may && access.enabled ? (access.teams as any[]).filter(t => t.ssoGroups?.length).map(t => t.name) : [];
  // the first two by name and how many more; all of them on hover
  const few = (l: string[]) => (l.length > 3 ? `${l.slice(0, 2).join(', ')} and ${l.length - 2} more` : l.join(', '));
  const mayDo = (x?: { role: string | null; change: string[]; approve: string[]; release: string[] }) => {
    if (!x) return '—';
    const second = [x.approve.length > 0 && `Approves ${few(x.approve)}`, x.release.length > 0 && 'Releases'].filter(Boolean).join(' · ');
    if (!x.change.length && !second) return <span className="text-[#525252]">{x.role ? 'Views only' : 'No access'}</span>;
    return <span title={[x.change.length > 0 && `Changes ${x.change.join(', ')}`, x.approve.length > 0 && `Approves ${x.approve.join(', ')}`, x.release.length > 0 && 'Releases'].filter(Boolean).join('\n')}>
      {x.change.length > 0 && <span className="block">Changes {few(x.change)}</span>}{second && <span className="block">{second}</span>}</span>;
  };
  const remove = async () => {
    try { await projectsApi.remove(projectId); } catch (e: any) { setErr(e.message); return; }
    qc.invalidateQueries({ queryKey: ['projects'] });
    toastRemoved(`Deleted project ${p?.name || ''}`, async () => { await api.post(`/projects/${projectId}/restore`, {}); qc.invalidateQueries({ queryKey: ['projects'] }); window.location.assign(`${window.location.pathname}`); });
    router.push('/projects');
  };
  return (
    <PageContent>
      <PageHead title="Project settings" status={p && <Tag>{p.visibility === 'PRIVATE' ? 'Only people added here' : 'Everyone in the organization'}</Tag>}
        primary={admin && <Btn onClick={() => setEditing(true)}>Edit project</Btn>} more={admin ? [{ label: freeze ? 'Change the freeze' : 'Freeze rules', onClick: () => setFreezing(true) }, { label: 'Delete project', danger: true, onClick: remove }] : undefined} />
      {err && <div className="mb-4"><Notice kind="error">{err}</Notice></div>}
      {!admin && p && <div className="mb-4"><Notice>Only project admins can change access. Your role here is {cap(p.myRole)}.</Notice></div>}
      <FreezeLine projectId={projectId} mayEnd={admin} />
      <Table head={[{ label: 'Person', width: '26%' }, { label: 'Role in this project', width: '230px' }, ...(may ? [{ label: 'Teams', width: '16%' }, { label: 'May do', width: '30%' }] : [])]} empty={isFetched ? undefined : null}>
        {(people as any[]).map(m => { const x = may?.get(m.userId); const name = m.name || m.email; const same = `Same as in the organization (${cap(m.tenantRole)})`; return (
          <tr key={m.userId}>
            <Td className="!whitespace-normal break-words py-2">{perms.admin ? <Link href={`/settings/members?person=${m.userId}`} className="text-[#0f62fe]">{name}</Link> : name}{m.userId === user?.id && <span className="text-[#525252]"> (you)</span>}{m.name && <span className="block [overflow-wrap:anywhere] text-[13px] text-[#525252]">{m.email}</span>}</Td>
            <Td className="!whitespace-normal py-2">
              {m.source === 'tenant-admin' ? <span className="text-[#525252]">Admin (organization {cap(m.tenantRole).toLowerCase()})</span>
                : admin ? <><label htmlFor={`role-${m.userId}`} className="sr-only">Role of {name}</label><Dropdown id={`role-${m.userId}`} value={m.projectRole ?? INHERIT} disabled={role.isPending} options={[{ value: INHERIT, label: same }, ...ROLE_OPTS]} onChange={v => role.mutate({ userId: m.userId, role: v === INHERIT ? null : v })} /></>
                : (m.projectRole ? cap(m.projectRole) : same)}
              {m.source !== 'tenant-admin' && !m.projectRole && <span className="block mt-0.5 text-[13px] text-[#525252]">{m.effectiveRole ? `Works here as ${cap(m.effectiveRole).toLowerCase()}` : 'No access here'}</span>}
            </Td>
            {may && <><Td className="!whitespace-normal py-2">{x?.teams.length ? <span title={x.teams.join(', ')}>{few(x.teams)}</span> : '—'}</Td><Td className="!whitespace-normal py-2">{mayDo(x)}</Td></>}
          </tr>); })}
      </Table>
      {byGroup.length > 0 && <div className="mt-2 text-[14px] text-[#525252]">{byGroup.join(', ')} also take members from directory groups; those people are listed with their role only, because their groups are read when they sign in.</div>}
      {freezing && <FreezeForm projectId={projectId} freeze={freeze} people={people as any[]} onClose={() => setFreezing(false)} />}
      {editing && p && <EditProject p={p} onClose={() => setEditing(false)} onDone={() => { setEditing(false); inv(); }} />}
    </PageContent>
  );
}

/** Name and who can see the project; only what was changed is saved. */
function EditProject({ p, onClose, onDone }: { p: any; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState<string>(p.name || ''); const [vis, setVis] = useState<string>(p.visibility); const [err, setErr] = useState<string | null>(null);
  const body = { ...(name.trim() !== p.name && { name: name.trim() }), ...(vis !== p.visibility && { visibility: vis }) };
  const save = useMutation({ mutationFn: () => projectsApi.update(p.id, body), onSuccess: onDone, onError: (e: any) => setErr(e.message) });
  return (
    <Modal title="Edit project" onClose={onClose} onSubmit={() => { setErr(null); save.mutate(); }} submitDisabled={!name.trim() || !Object.keys(body).length || save.isPending} error={err}>
      <Input id="pj-name" label="Name" value={name} onChange={setName} />
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Who can see it</legend>
        <div className="space-y-2">{VISIBILITY.map(o => (
          <label key={o.v} className={`block p-4 border cursor-pointer ${vis === o.v ? 'border-[#0f62fe] bg-[#edf5ff]' : 'border-[#e0e0e0] hover:bg-[#f4f4f4]'}`}>
            <span className="flex items-center gap-2 text-[14px] font-semibold"><input type="radio" name="pj-vis" checked={vis === o.v} onChange={() => setVis(o.v)} />{o.t}</span>
            <span className="block text-[13px] text-[#525252] mt-1">{o.d}</span>
          </label>))}</div></fieldset>
    </Modal>
  );
}
