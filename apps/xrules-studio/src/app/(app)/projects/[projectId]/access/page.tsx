'use client';
// Project settings: everyone in one table, with the role here and (for administrators) what the role and the teams together
// let the person do. Name and visibility are under Edit project, deleting under "…".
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
  const inv = () => { setErr(null); qc.invalidateQueries({ queryKey: ['project-members', projectId] }); qc.invalidateQueries({ queryKey: ['project', projectId] }); qc.invalidateQueries({ queryKey: ['projects'] }); };
  const role = useMutation({ mutationFn: (v: { userId: string; role: string | null }) => projectAccessApi.setRole(projectId, v.userId, v.role), onSuccess: inv, onError: (e: any) => setErr(e.message) });
  const admin = p?.myRole === 'ADMIN';
  // project role and teams put together: only administrators may read the teams
  const may = perms.admin && p && access && members ? new Map(peopleHere(p.id, members as any[], people as any[], access).map(x => [x.userId, x])) : null;
  const byGroup = may && access.enabled ? (access.teams as any[]).filter(t => t.ssoGroups?.length).map(t => t.name) : [];
  // teams, then what they let the person do: two lines at most, all of it on hover
  const words = (l: string[] | undefined, none: string) => <span className="line-clamp-2" title={l?.join(', ') || undefined}>{l?.join(', ') || <span className="text-[#6f6f6f]">{none}</span>}</span>;
  const remove = async () => {
    try { await projectsApi.remove(projectId); } catch (e: any) { setErr(e.message); return; }
    qc.invalidateQueries({ queryKey: ['projects'] });
    toastRemoved(`Deleted project ${p?.name || ''}`, async () => { await api.post(`/projects/${projectId}/restore`, {}); qc.invalidateQueries({ queryKey: ['projects'] }); window.location.assign(`${window.location.pathname}`); });
    router.push('/projects');
  };
  return (
    <PageContent>
      <PageHead title="Project settings" status={p && <Tag>{p.visibility === 'PRIVATE' ? 'Only people added here' : 'Everyone in the organization'}</Tag>}
        primary={admin && <Btn onClick={() => setEditing(true)}>Edit project</Btn>} more={admin ? [{ label: 'Delete project', danger: true, onClick: remove }] : undefined} />
      {err && <div className="mb-4"><Notice kind="error">{err}</Notice></div>}
      {!admin && p && <div className="mb-4"><Notice>Only project admins can change access. Your role here is {cap(p.myRole)}.</Notice></div>}
      <Table head={[{ label: 'Person', width: '24%' }, { label: 'Role in this project', width: '208px' }, 'Works as', ...(may ? ['Teams', 'Can change', 'Can approve', 'Can release'] : [])]} empty={isFetched ? undefined : null}>
        {(people as any[]).map(m => { const x = may?.get(m.userId); const name = m.name || m.email; const same = `Same as in the organization (${cap(m.tenantRole)})`; return (
          <tr key={m.userId}>
            <Td className="min-w-[200px] max-w-0 truncate py-2">{perms.admin ? <Link href={`/settings/members?person=${m.userId}`} title={name} className="text-[#0f62fe]">{name}</Link> : <span title={name}>{name}</span>}{m.userId === user?.id && <span className="text-[#525252]"> (you)</span>}{m.name && <span className="block truncate text-[12px] text-[#525252]" title={m.email}>{m.email}</span>}</Td>
            <Td className="!whitespace-normal">
              {m.source === 'tenant-admin' ? <span className="text-[#525252]">Admin (organization {cap(m.tenantRole).toLowerCase()})</span>
                : admin ? <><label htmlFor={`role-${m.userId}`} className="sr-only">Role of {name}</label><Dropdown id={`role-${m.userId}`} value={m.projectRole ?? INHERIT} disabled={role.isPending} options={[{ value: INHERIT, label: same }, ...ROLE_OPTS]} onChange={v => role.mutate({ userId: m.userId, role: v === INHERIT ? null : v })} /></>
                : (m.projectRole ? cap(m.projectRole) : same)}
            </Td>
            <Td>{m.effectiveRole ? cap(m.effectiveRole) : <span className="text-[#6f6f6f]">No access</span>}</Td>
            {may && [words(x?.teams, 'None'), words(x?.change, 'Nothing'), words(x?.approve, 'Nothing'), x?.release.length ? 'Yes' : <span className="text-[#6f6f6f]">No</span>].map((c, i) => <Td key={i} className="!whitespace-normal py-2">{c}</Td>)}
          </tr>); })}
      </Table>
      {byGroup.length > 0 && <div className="mt-2 text-[14px] text-[#525252]">{byGroup.join(', ')} also take members from directory groups; those people are listed with their role only, because their groups are read when they sign in.</div>}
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
