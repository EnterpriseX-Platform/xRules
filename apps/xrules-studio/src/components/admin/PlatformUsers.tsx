'use client';
// Platform › Users: every person, one row per tenant they are in, on the shared data table.
// Row …: view, reset password (a one-time link copied, never shown), disable/enable, remove from tenant (with Undo),
// open in tenant (Enter tenant). Primary: Invite user (tenant + team). Clicking a row opens the person on the right.
import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { GroupedList } from '@/components/ui/GroupedList';
import { Btn, Modal, Input, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Status } from '@/components/ui/frame';
import { toastChanged } from '@/lib/listRemove';

export function PlatformUsers({ meId }: { meId?: string }) {
  const qc = useQueryClient(); const router = useRouter();
  const { data: rows, isLoading, error } = useQuery({ queryKey: ['admin-users-table'], queryFn: () => api.get<any[]>('/admin/users-table') });
  const { data: tenants = [] } = useQuery({ queryKey: ['admin-tenants'], queryFn: () => api.get<any[]>('/admin/tenants') });
  const inv = () => qc.invalidateQueries({ queryKey: ['admin-users-table'] });
  const [sel, setSel] = useState<any>(null);
  const [inviting, setInviting] = useState(false); const [f, setF] = useState({ email: '', name: '', workspaceId: '', teamId: '' });
  const { data: teamsOf } = useQuery({ queryKey: ['admin-tenant-teams', f.workspaceId], enabled: !!f.workspaceId, queryFn: async () => { const t = (tenants as any[]).find(x => x.id === f.workspaceId || x.code === f.workspaceId); return t ? (await api.get<any>(`/admin/tenants/${t.code}`)).teams || [] : []; } });
  const copy = (link: string | null, what: string) => { if (link) navigator.clipboard?.writeText(link); toastChanged(link ? `${what} · the one-time link is copied (valid 24 hours)` : what); };
  const reset = useMutation({ meta: { silent: true }, mutationFn: (r: any) => api.post<any>(`/admin/users/${r.userId}/reset-link`, { tenantCode: r.tenantCode }), onSuccess: (x: any, r: any) => { copy(x.link, `Password reset for ${r.email}`); inv(); } });
  const able = useMutation({ meta: { silent: true }, mutationFn: (r: any) => api.put(`/admin/users/${r.userId}`, { disabled: r.status !== 'Disabled' }), onSuccess: (_x: any, r: any) => { toastChanged(`${r.status === 'Disabled' ? 'Enabled' : 'Disabled'} ${r.email}`); inv(); } });
  const remove = useMutation({ meta: { silent: true }, mutationFn: (r: any) => api.post<any>(`/admin/users/${r.userId}/remove-from-tenant`, { workspaceId: r.tenantId }),
    onSuccess: (x: any, r: any) => { toastChanged(`Removed ${r.email} from ${r.tenant}`, undefined, async () => { await api.post(`/admin/users/${r.userId}/restore-to-tenant`, { workspaceId: x.workspaceId, role: x.role }); inv(); }); inv(); } });
  const invite = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/admin/users/invite', { ...f, workspaceId: f.workspaceId }), onSuccess: (x: any) => { setInviting(false); copy(x.link, `Invited ${x.email}`); setF({ email: '', name: '', workspaceId: '', teamId: '' }); inv(); } });
  const tone = (s: string) => s === 'Active' ? 'pass' : s === 'Invited' ? 'attn' : 'draft';
  return (
    <div>
      {error && <div className="mb-4 text-[14px] text-[#da1e28]">Users could not be loaded: {String((error as any).message)}</div>}
      <GroupedList listKey={'users' as any} groupDefault="col:Tenant" isLoading={isLoading}
        primary={<Btn onClick={() => setInviting(true)}>Invite user</Btn>}
        rows={((rows || []) as any[]).map(r => ({ ...r, name: r.name, owner: r.tenant, status: r.status, updatedAt: r.lastActive, tags: r.teams }))}
        emptyText={error ? 'Users could not be loaded' : 'No users on this platform yet. Invite the first one into a tenant.'}
        onRowClick={(r: any) => setSel(r)}
        columns={[
          { header: 'Person', minWidth: 220, value: (r: any) => r.email, cell: (r: any) => <><div className="truncate">{r.name}{r.userId === meId ? <span className="text-[12px] text-[#525252]"> (you)</span> : null}</div><div className="text-[12px] text-[#525252] font-mono truncate">{r.email}</div></> },
          { header: 'Tenant', priority: 1, value: (r: any) => r.tenant, cell: (r: any) => r.tenant },
          { header: 'Teams', priority: 4, value: (r: any) => r.teams, cell: (r: any) => <span title={r.teams.join(', ')}>{r.teams.join(', ') || '—'}</span> },
          { header: 'Role', priority: 2, width: '110px', value: (r: any) => r.role, cell: (r: any) => r.role },
          { header: 'Status', priority: 3, width: '120px', value: (r: any) => r.status, cell: (r: any) => <Status tone={tone(r.status)}>{r.status}</Status> },
          { header: 'Last active', priority: 5, width: '170px', type: 'date', value: (r: any) => r.lastActive, cell: (r: any) => r.lastActive ? fmtTime(r.lastActive) : 'Never' },
          { header: '2FA', priority: 6, width: '120px', value: (r: any) => r.twoFactor, cell: (r: any) => r.twoFactor },
        ]}
        rowActions={(r: any) => [
          { label: 'View', onClick: () => setSel(r) },
          { label: 'Reset password (copy link)', hidden: r.status === 'Disabled', onClick: () => reset.mutate(r) },
          { label: r.status === 'Disabled' ? 'Enable' : 'Disable', hidden: r.userId === meId, onClick: () => able.mutate(r) },
          { label: 'Remove from tenant', danger: true, hidden: !r.tenantId || r.userId === meId, onClick: () => remove.mutate(r) },
          { label: 'Open in tenant (Enter tenant)', hidden: !r.tenantCode, onClick: () => router.push(`/admin/tenants/${r.tenantCode}`) },
        ]} />
      {sel && <aside className="fixed right-0 top-12 bottom-0 z-40 w-[400px] bg-white border-l border-[#e0e0e0] shadow-[0_2px_6px_rgba(0,0,0,0.3)] p-5 overflow-auto text-[14px]">
        <div className="flex items-start gap-2"><h3 className="m-0 flex-1 text-[18px]">{sel.name}</h3><button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setSel(null)}>Close</button></div>
        <div className="font-mono text-[13px] text-[#525252] mb-4">{sel.email}</div>
        <dl className="grid grid-cols-[120px_1fr] gap-y-2 m-0">
          <dt className="text-[#525252]">Tenant</dt><dd className="m-0">{sel.tenant}</dd>
          <dt className="text-[#525252]">Role</dt><dd className="m-0">{sel.role}</dd>
          <dt className="text-[#525252]">Teams</dt><dd className="m-0">{sel.teams.join(', ') || 'None (rights come from the role)'}</dd>
          <dt className="text-[#525252]">Status</dt><dd className="m-0"><Status tone={tone(sel.status)}>{sel.status}</Status></dd>
          <dt className="text-[#525252]">Last active</dt><dd className="m-0">{sel.lastActive ? fmtTime(sel.lastActive) : 'Never'}</dd>
          <dt className="text-[#525252]">2FA</dt><dd className="m-0">{sel.twoFactor}</dd>
        </dl>
        {sel.tenantCode && <div className="mt-4"><Link href={`/admin/tenants/${sel.tenantCode}`}>Open the tenant (Enter tenant to see their activity)</Link></div>}
      </aside>}
      {inviting && <Modal title="Invite user" onClose={() => setInviting(false)} onSubmit={() => invite.mutate()} submitLabel={invite.isPending ? 'Inviting' : 'Invite'} submitDisabled={!f.email.trim() || !f.workspaceId || invite.isPending} error={invite.error ? String((invite.error as any).message) : null}>
        <div className="grid gap-4">
          <Input id="iu-email" label="E-mail" value={f.email} onChange={(v: string) => setF({ ...f, email: v })} />
          <Input id="iu-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Tenant</div><Dropdown value={f.workspaceId} onChange={v => setF({ ...f, workspaceId: v, teamId: '' })} options={(tenants as any[]).map(t => ({ value: t.code, label: t.name }))} /></div>
          {f.workspaceId && <div><div className="text-[12px] text-[#525252] mb-1.5">Team</div><Dropdown value={f.teamId} onChange={v => setF({ ...f, teamId: v })} options={[{ value: '', label: 'No team (tenant role decides)' }, ...((teamsOf || []) as any[]).map((t: any) => ({ value: t.id, label: t.name }))]} /></div>}
        </div>
      </Modal>}
    </div>
  );
}
