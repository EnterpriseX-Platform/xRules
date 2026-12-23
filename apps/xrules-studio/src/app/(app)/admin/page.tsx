'use client';
import { PlatformUsers } from '@/components/admin/PlatformUsers';
import Link from 'next/link';
import { Dropdown } from '@/components/pipeline/Dropdown';
// System admin — every organization, every user, platform settings. System admins only (API enforces it).
import { Suspense, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Btn, Input, PageHead, Panel, Notice, Table, Tag, Td, Modal } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Switch } from '@/components/SafetyConfirm';
import { api } from '@/lib/api';
import { Overview, Tenants, TenantDetail, Health, Operators, Audit } from '@/components/admin/Platform';

const TABS = ['Organizations', 'Users', 'Settings'] as const;
type Tab = typeof TABS[number];

export default function AdminPageWrapper() { return <Suspense><AdminPage /></Suspense>; }

function AdminPage() {
  const router = useRouter(); const path = usePathname() || '';
  const seg = path.split('/')[2] || '';
  const orgId = seg === 'orgs' ? path.split('/')[3] || '' : '';
  const code = seg === 'tenants' ? path.split('/')[3] || '' : '';
  const tab: Tab = seg === 'users' ? 'Users' : seg === 'settings' ? 'Settings' : 'Organizations';
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.get<any>('/auth/me') });
  if (me && !(me as any).isSystemAdmin) return <PageContent><Empty boxed action={<Btn kind="tertiary" onClick={() => router.push('/')}>Back to your apps</Btn>}>The platform console is for system administrators</Empty></PageContent>;
  // platform pages: /admin, /admin/tenants[/{code}], /admin/health, /admin/operators, /admin/audit
  if (!seg) return <Overview />;
  if (seg === 'tenants') return code ? <TenantDetail code={code} /> : <Tenants />;
  if (seg === 'health') return <Health />;
  if (seg === 'operators') return <Operators meId={(me as any)?.id} />;
  if (seg === 'audit') return <Audit />;
  return (
    <PageContent>
      {orgId ? <OrgDetail id={orgId} /> : tab === 'Organizations' ? <Orgs /> : tab === 'Users' ? <PlatformUsers meId={(me as any)?.id} /> : <Settings />}
    </PageContent>
  );
}

function Issued({ v, onHide }: { v: { email: string; password: string } | null; onHide: () => void }) {
  if (!v) return null;
  return (
    <div className="border-l-4 border-[#0f62fe] bg-[#edf5ff] px-4 py-3 text-[14px] mb-4">
      <span className="font-mono">{v.email}</span> · temporary password <span className="font-mono font-semibold select-all">{v.password}</span>
      <button className="ml-3 text-[#0f62fe] hover:underline" onClick={() => navigator.clipboard?.writeText(v.password)}>Copy</button>
      <button className="ml-3 text-[#525252] hover:underline" onClick={onHide}>Hide</button>
    </div>
  );
}

function Orgs() {
  const qc = useQueryClient();
  const { data: orgs = [] } = useQuery({ queryKey: ['admin-orgs'], queryFn: () => api.get<any[]>('/admin/orgs') });
  const [f, setF] = useState({ name: '', ownerEmail: '' });
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null);
  const inv = () => { qc.invalidateQueries({ queryKey: ['admin-orgs'] }); qc.invalidateQueries({ queryKey: ['admin-users'] }); qc.invalidateQueries({ queryKey: ['tenants'] }); };
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/admin/orgs', f),
    onSuccess: (r: any) => { setIssued(r.tempPassword ? { email: r.ownerEmail, password: r.tempPassword } : null); setF({ name: '', ownerEmail: '' }); setOpen(false); inv(); } });
  const upd = useMutation({ mutationFn: ({ id, body }: any) => api.patch(`/admin/orgs/${id}`, body), onSuccess: inv });
  return (
    <>
      <PageHead title="Tenants" sub={`${orgs.length} organizations`} primary={<Btn onClick={() => setOpen(true)}>New organization</Btn>} />
      {open && (
        <Modal title="New organization" onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating…' : 'Create'}
          submitDisabled={!f.name.trim() || !f.ownerEmail.trim() || create.isPending} error={(create.error as any)?.message}>
          <Input label="Name" id="o-name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} />
          <Input label="Owner email" id="o-owner" value={f.ownerEmail} onChange={(v: string) => setF({ ...f, ownerEmail: v })} />
        </Modal>
      )}
      <Issued v={issued} onHide={() => setIssued(null)} />
      <Table head={['Organization', 'Owner', { label: 'Members', right: true }, { label: 'Projects', right: true }, 'Status', '']}>
        {orgs.map((o: any) => (
          <tr key={o.id}>
            <Td className="max-w-[260px]"><Link href={`/admin/orgs/${o.id}`} title={o.name} className="block truncate text-[#0f62fe] hover:underline">{o.name}</Link></Td>
            <Td className="max-w-[260px]"><div className="truncate" title={o.owner || undefined}>{o.owner || '—'}</div></Td>
            <Td className="text-right">{o.members}</Td><Td className="text-right">{o.projects}</Td>
            <Td>{o.suspended ? <Tag tone="red">Suspended</Tag> : 'Active'}</Td>
            <Td><Btn kind="ghost" className="ml-auto" onClick={() => upd.mutate({ id: o.id, body: { suspended: !o.suspended } })}>{o.suspended ? 'Reactivate' : 'Suspend'}</Btn></Td>
          </tr>
        ))}
      </Table>
    </>
  );
}

function OrgDetail({ id }: { id: string }) {
  const { data: o } = useQuery({ queryKey: ['admin-org', id], queryFn: () => api.get<any>(`/admin/orgs/${id}`) });
  if (!o) return null;
  const role = (r: string) => r[0] + r.slice(1).toLowerCase();
  return (
    <>
      <PageHead title={o.name} status={o.suspended && <Tag tone="red">Suspended</Tag>} sub={<Link href="/admin/orgs" className="text-[#0f62fe] hover:underline">Organizations</Link>} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title={`Members (${o.members.length})`}>
          <Table head={['Name', 'Email', 'Role']}>
            {o.members.map((m: any) => (
              <tr key={m.userId}><Td className="max-w-[200px]"><div className="truncate" title={m.name || m.email}>{m.name || m.email}</div></Td><Td className="max-w-[240px]"><div className="truncate" title={m.email}>{m.email}</div></Td>
                <Td>{role(m.role)}{m.disabled && <span className="ml-2"><Tag tone="red">Disabled</Tag></span>}</Td></tr>))}
          </Table>
        </Panel>
        <Panel title={`Projects (${o.projects.length})`}>
          <Table head={['Project', { label: 'Rules', right: true }]} empty={o.projects.length ? null : <Empty>No projects</Empty>}>
            {o.projects.map((p: any) => <tr key={p.id}><Td className="max-w-[320px]"><div className="truncate" title={p.name}>{p.name}</div></Td><Td className="text-right">{p.rules}</Td></tr>)}
          </Table>
        </Panel>
      </div>
    </>
  );
}

function Users({ meId }: { meId?: string }) {
  const qc = useQueryClient();
  const { data: users = [] } = useQuery({ queryKey: ['admin-users'], queryFn: () => api.get<any[]>('/admin/users') });
  const [q, setQ] = useState('');
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const inv = () => qc.invalidateQueries({ queryKey: ['admin-users'] });
  const upd = useMutation({ meta: { silent: true }, mutationFn: ({ id, body }: any) => api.patch(`/admin/users/${id}`, body), onSuccess: () => { setErr(null); inv(); }, onError: (e: any) => setErr(e.message) });
  const { data: orgs = [] } = useQuery({ queryKey: ['admin-orgs'], queryFn: () => api.get<any[]>('/admin/orgs') });
  const move = useMutation({ meta: { silent: true }, mutationFn: ({ id, ...body }: any) => api.post(`/admin/users/${id}/move`, body),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['admin-users'] }); qc.invalidateQueries({ queryKey: ['admin-orgs'] }); },
    onError: (e: any) => setErr(e?.message || 'Move failed') });
  const reset = useMutation({ mutationFn: (u: any) => api.post<any>(`/admin/users/${u.id}/reset-password`, {}).then((r: any) => ({ ...r, email: u.email })),
    onSuccess: (r: any) => setIssued({ email: r.email, password: r.tempPassword }) });
  const list = users.filter((u: any) => !q || u.email.toLowerCase().includes(q.toLowerCase()) || (u.name || '').toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="flex items-center gap-3 mb-3">
        <div className="w-full max-w-[320px]"><Input id="u-q" value={q} onChange={setQ} placeholder="Search" /></div>
        <span className="text-[13px] text-[#525252] tabular-nums whitespace-nowrap">{list.length} users</span>
      </div>
      {err && <div className="mb-3"><Notice kind="error">{err}</Notice></div>}
      <Issued v={issued} onHide={() => setIssued(null)} />
      <div className="bg-white border border-[#e0e0e0]">
        {list.map((u: any) => {
          const self = u.id === meId;
          return (
            <div key={u.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 border-b border-[#e0e0e0] last:border-b-0">
              <div className="flex-1 min-w-[200px]">
                <div className="text-[14px] text-[#161616]">{u.name || u.email}{self && <span className="ml-2 text-[12px] text-[#525252]">(you)</span>}{u.disabled && <span className="ml-2"><Tag tone="red">Disabled</Tag></span>}</div>
                <div className="text-[12px] text-[#525252] truncate font-mono">{u.email}</div>
              </div>
              <div className="w-[220px] flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <Dropdown value={u.orgs[0]?.id || ''} placeholder="No organization"
                    options={orgs.map((o: any) => ({ value: o.id, label: o.name }))}
                    onChange={v => v !== u.orgs[0]?.id && move.mutate({ id: u.id, workspaceId: v, role: u.orgs[0]?.role || 'MEMBER' })} />
                </div>
                {u.orgs[0] && <span className="text-[12px] text-[#525252] w-14">{String(u.orgs[0].role)[0] + String(u.orgs[0].role).slice(1).toLowerCase()}</span>}
                {u.orgs.length > 1 && <Tag tone="red">{u.orgs.length} orgs</Tag>}
              </div>
              <label className="flex items-center gap-2 text-[13px] text-[#525252]">
                System admin
                <button role="switch" aria-checked={u.isSystemAdmin} aria-label={`System admin ${u.email}`} disabled={self}
                  onClick={() => upd.mutate({ id: u.id, body: { isSystemAdmin: !u.isSystemAdmin } })}
                  className={`h-6 w-11 relative ${u.isSystemAdmin ? 'bg-[#161616]' : 'bg-[#a8a8a8]'} ${self ? 'cursor-not-allowed' : ''}`}>
                  <span className={`absolute top-1 h-4 w-4 bg-white ${u.isSystemAdmin ? 'left-6' : 'left-1'}`} />
                </button>
              </label>
              <div className="flex">
                <Btn kind="ghost" onClick={() => reset.mutate(u)}>Reset password</Btn>
                {!self && <Btn kind="ghost" onClick={() => upd.mutate({ id: u.id, body: { disabled: !u.disabled } })}>{u.disabled ? 'Enable' : 'Disable'}</Btn>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Settings() {
  const qc = useQueryClient();
  const { data: s } = useQuery({ queryKey: ['admin-settings'], queryFn: () => api.get<any>('/admin/settings') });
  const save = useMutation({ mutationFn: (patch: any) => api.put('/admin/settings', patch), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-settings'] }) });
  const [llm, setLlm] = useState<string | null>(null);
  if (!s) return <PageHead title="Settings" />;
  const same = llm === null || llm === (s.defaultLlm ?? '');
  return (
    <>
      <PageHead title="Settings" primary={<Btn disabled={same || save.isPending} onClick={() => save.mutate({ defaultLlm: llm })}>Save</Btn>} />
      <Panel>
        <div className="flex items-center justify-between gap-4 text-[14px]">
          <span>Self sign-up</span>
          <span className="flex items-center gap-3"><span className="text-[#525252]">{s.allowSignup !== false ? 'On' : 'Off'}</span><Switch label="Self sign-up" on={s.allowSignup !== false} onClick={() => save.mutate({ allowSignup: s.allowSignup === false })} /></span>
        </div>
        <form className="mt-4 max-w-[420px]" onSubmit={e => { e.preventDefault(); if (llm !== null) save.mutate({ defaultLlm: llm }); }}>
          <Input label="Default LLM for AI Agent rules" id="s-llm" value={llm ?? s.defaultLlm ?? ''} onChange={setLlm} placeholder="claude-sonnet-5-5" mono />
        </form>
      </Panel>
    </>
  );
}
