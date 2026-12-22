'use client';
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { toastRemoved } from '@/lib/listRemove';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Panel, Table, Td, Notice, Tag, Input, Btn } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { projectsApi, projectAccessApi, tenantApi, api } from '@/lib/api';
import { usePerms } from '@/lib/perms';
import { peopleHere } from '@/lib/people-here';
import { useAuth } from '@/lib/store';

const INHERIT = 'INHERIT';
const ROLE_OPTS = [
  { value: INHERIT, label: 'From tenant role' },
  { value: 'ADMIN', label: 'Admin', hint: 'settings, members' },
  { value: 'EDITOR', label: 'Editor', hint: 'create and edit' },
  { value: 'VIEWER', label: 'Viewer', hint: 'read only' },
];
const cap = (s?: string | null) => s ? s[0] + s.slice(1).toLowerCase() : '—';

export default function ProjectAccessPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const router = useRouter();
  const user = useAuth(s => s.user); const perms = usePerms();
  const { data: p } = useQuery({ queryKey: ['project', projectId], queryFn: () => projectsApi.get(projectId) });
  const { data: members = [] } = useQuery({ queryKey: ['project-members', projectId], queryFn: () => projectAccessApi.members(projectId) });
  const [err, setErr] = useState<string | null>(null);
  const inv = () => { setErr(null); qc.invalidateQueries({ queryKey: ['project-members', projectId] }); qc.invalidateQueries({ queryKey: ['project', projectId] }); qc.invalidateQueries({ queryKey: ['projects'] }); };
  const vis = useMutation({ mutationFn: (v: string) => projectsApi.update(projectId, { visibility: v }), onSuccess: inv, onError: (e: any) => setErr(e.message) });
  const role = useMutation({ mutationFn: (v: { userId: string; role: string | null }) => projectAccessApi.setRole(projectId, v.userId, v.role), onSuccess: inv, onError: (e: any) => setErr(e.message) });
  const admin = p?.myRole === 'ADMIN';
  const [name, setName] = useState<string | null>(null);
  const rename = useMutation({ mutationFn: () => projectsApi.update(projectId, { name: (name || '').trim() }), onSuccess: () => { setName(null); inv(); }, onError: (e: any) => setErr(e.message) });

  return (
    <PageContent>
      <PageHead title="Project settings" more={admin ? [{ label: 'Delete project', danger: true, onClick: async () => {
        await projectsApi.remove(projectId); qc.invalidateQueries({ queryKey: ['projects'] });
        toastRemoved(`Deleted project ${p?.name || ''}`, async () => { await api.post(`/projects/${projectId}/restore`, {}); qc.invalidateQueries({ queryKey: ['projects'] }); window.location.assign(`${window.location.pathname}`); });
        router.push('/projects');
      } }] : undefined} />
      {err && <div className="mb-4"><Notice kind="error">{err}</Notice></div>}
      <div className="space-y-4">
        <Panel title="Project">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full max-w-[420px]"><Input id="pj-name" label="Name" value={name ?? p?.name ?? ''} onChange={(v: string) => setName(v)} /></div>
            {admin && <Btn onClick={() => rename.mutate()} disabled={name === null || !name.trim() || name === p?.name || rename.isPending}>Save</Btn>}
          </div>
        </Panel>
        <Panel title="Visibility">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {[
              { v: 'WORKSPACE', t: 'Everyone in the tenant', d: 'Members edit, viewers read. Project roles below can raise or lower that.' },
              { v: 'PRIVATE', t: 'Only people added here', d: 'Hidden from the tenant except owners, admins and the people given a project role.' },
            ].map(o => {
              const on = p?.visibility === o.v;
              return (
                <button key={o.v} type="button" disabled={!admin || vis.isPending} onClick={() => !on && vis.mutate(o.v)}
                  className={`text-left p-4 border ${on ? 'border-[#0f62fe] bg-[#edf5ff]' : 'border-[#e0e0e0] hover:bg-[#f4f4f4]'} disabled:cursor-default`}>
                  <div className="text-[14px] font-semibold">{o.t}</div>
                  <div className="text-[13px] text-[#525252] mt-1">{o.d}</div>
                </button>
              );
            })}
          </div>
          {!admin && p && <div className="mt-3"><Notice>Only project admins can change access. Your role here is {cap(p.myRole)}.</Notice></div>}
        </Panel>

        <Table head={['Name', 'Email', 'Tenant role', 'Project role', 'Effective']}>
          {members.map((m: any) => {
            const fixed = m.source === 'tenant-admin';
            return (
              <tr key={m.userId}>
                <Td>{m.name || '—'}{m.userId === user?.id && <span className="ml-2 text-[12px] text-[#525252]">(you)</span>}</Td>
                <Td mono>{m.email}</Td>
                <Td>{cap(m.tenantRole)}</Td>
                <Td className="w-60">
                  {fixed ? <span className="text-[#525252]">Admin (tenant {cap(m.tenantRole).toLowerCase()})</span>
                    : admin ? <Dropdown value={m.projectRole ?? INHERIT} options={ROLE_OPTS.map(o => o.value === INHERIT ? { ...o, label: `Same as tenant (${cap(m.tenantRole)})` } : o)}
                        onChange={v => role.mutate({ userId: m.userId, role: v === INHERIT ? null : v })} />
                    : (m.projectRole ? cap(m.projectRole) : `Same as tenant (${cap(m.tenantRole)})`)}
                </Td>
                <Td>{m.effectiveRole ? <span>{cap(m.effectiveRole)}</span> : <span className="text-[#6f6f6f]">No access</span>}</Td>
              </tr>
            );
          })}
        </Table>
        {perms.admin && p && <PeopleHere projectId={p.id} roles={members as any[]} />}
      </div>
    </PageContent>
  );
}

/** Project role and teams put together, per person: what they may change, approve and release in this project. */
function PeopleHere({ projectId, roles }: { projectId: string; roles: any[] }) {
  const { data: access } = useQuery({ queryKey: ['access'], queryFn: () => api.get<any>('/tenant/access') });
  const { data: members } = useQuery({ queryKey: ['tenant-members'], queryFn: tenantApi.members });
  if (!access || !members) return null;
  const rows = peopleHere(projectId, members as any[], roles, access);
  const byGroup = access.enabled ? (access.teams as any[]).filter(t => t.ssoGroups?.length).map(t => t.name) : [];
  const words = (l: string[]) => l.join(', ') || <span className="text-[#6f6f6f]">Nothing</span>;
  return (
    <div>
      <h2 className="text-[16px] text-[#161616] mt-6 mb-2">What people can do here</h2>
      {byGroup.length > 0 && <div className="mb-2"><Notice>{byGroup.join(', ')} also take members from directory groups. Those people are listed with their role only, because their groups are read when they sign in.</Notice></div>}
      <Table head={['Person', 'Role here', 'Teams', 'Can change', 'Can approve', 'Can release']}>
        {rows.map(r => (
          <tr key={r.userId}>
            <Td><span title={r.email}>{r.name}</span></Td>
            <Td>{r.role ? cap(r.role) : <span className="text-[#6f6f6f]">No access</span>}</Td>
            {[r.teams.join(', ') || <span className="text-[#6f6f6f]">None</span>, words(r.change), words(r.approve), r.release.length ? 'Yes' : <span className="text-[#6f6f6f]">No</span>].map((c, i) => <Td key={i} className="!whitespace-normal py-2 align-top">{c}</Td>)}
          </tr>
        ))}
      </Table>
    </div>
  );
}
