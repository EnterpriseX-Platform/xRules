'use client';
import { PlatformUsers } from '@/components/admin/PlatformUsers';
import Link from 'next/link';
// System admin — every organization, every user, platform settings. System admins only (API enforces it).
import { Suspense, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Btn, Input, PageHead, Panel, Notice, Table, Tag, Td, Modal } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { SettingRow } from '@/components/settings/SettingRow';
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
    <div className="border border-[#a6c8ff] rounded bg-[#edf5ff] px-4 py-3 text-[14px] mb-4">
      <span className="font-mono">{v.email}</span> · temporary password <span className="font-mono font-semibold select-all">{v.password}</span>
      <button className="ml-3 text-[#0f62fe] hover:underline" onClick={() => navigator.clipboard?.writeText(v.password)}>Copy</button>
      <button className="ml-3 text-[#525252] hover:underline" onClick={onHide}>Hide</button>
    </div>
  );
}

function Orgs() {
  const qc = useQueryClient();
  const [stop, setStop] = useState<any>(null);
  const { data: orgs = [], isFetched, error } = useQuery({ queryKey: ['admin-orgs'], queryFn: () => api.get<any[]>('/admin/orgs') });
  const [f, setF] = useState({ name: '', ownerEmail: '' });
  const [open, setOpen] = useState(false);
  const [issued, setIssued] = useState<{ email: string; password: string } | null>(null);
  const inv = () => { qc.invalidateQueries({ queryKey: ['admin-orgs'] }); qc.invalidateQueries({ queryKey: ['admin-users'] }); qc.invalidateQueries({ queryKey: ['tenants'] }); };
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/admin/orgs', f),
    onSuccess: (r: any) => { setIssued(r.tempPassword ? { email: r.ownerEmail, password: r.tempPassword } : null); setF({ name: '', ownerEmail: '' }); setOpen(false); inv(); } });
  const upd = useMutation({ mutationFn: ({ id, body }: any) => api.patch(`/admin/orgs/${id}`, body), onSuccess: () => { setStop(null); inv(); } });
  return (
    <>
      <PageHead title="Tenants" primary={<Btn onClick={() => setOpen(true)}>New tenant</Btn>} />
      {open && (
        <Modal title="New tenant" onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating' : 'Create tenant'}
          submitDisabled={!f.name.trim() || !f.ownerEmail.trim() || create.isPending} error={(create.error as any)?.message}>
          <Input label="Name" id="o-name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} />
          <Input label="Owner email" id="o-owner" value={f.ownerEmail} onChange={(v: string) => setF({ ...f, ownerEmail: v })} />
        </Modal>
      )}
      <Issued v={issued} onHide={() => setIssued(null)} />
      {error && <div className="mb-4"><Notice kind="error">{(error as any).message}</Notice></div>}
      <Table head={['Tenant', 'Status', 'Owner', { label: 'Members', right: true }, { label: 'Projects', right: true }, '']} empty={isFetched && !error && !orgs.length ? <Empty>No tenants yet</Empty> : null}>
        {orgs.map((o: any) => (
          <tr key={o.id}>
            <Td className="max-w-[260px]"><Link href={`/admin/orgs/${o.id}`} className="block whitespace-normal break-words text-[#0f62fe] hover:underline">{o.name}</Link></Td>
            <Td>{o.suspended ? <Tag tone="red">Suspended</Tag> : 'Active'}</Td>
            <Td className="max-w-[260px]"><div className="whitespace-normal break-words">{o.owner || '—'}</div></Td>
            <Td className="text-right">{o.members}</Td><Td className="text-right">{o.projects}</Td>
            <Td><Btn kind="ghost" className="ml-auto" disabled={upd.isPending} onClick={() => (o.suspended ? upd.mutate({ id: o.id, body: { suspended: false } }) : setStop(o))}>{o.suspended ? 'Reactivate' : 'Suspend'}</Btn></Td>
          </tr>
        ))}
      </Table>
      {stop && (
        <Modal title={`Suspend ${stop.name}?`} danger submitLabel={upd.isPending ? 'Suspending' : 'Suspend tenant'} submitDisabled={upd.isPending} error={(upd.error as any)?.message} onClose={() => { upd.reset(); setStop(null); }} onSubmit={() => upd.mutate({ id: stop.id, body: { suspended: true } })}>
          <p>Its {stop.members} members can no longer sign in to it until it is reactivated. Nothing is deleted.</p>
        </Modal>
      )}
    </>
  );
}

function OrgDetail({ id }: { id: string }) {
  const { data: o, error } = useQuery({ queryKey: ['admin-org', id], queryFn: () => api.get<any>(`/admin/orgs/${id}`) });
  if (!o) return error ? <Notice kind="error">{(error as any).message}</Notice> : null;
  const role = (r: string) => r[0] + r.slice(1).toLowerCase();
  return (
    <>
      <PageHead title={o.name} status={o.suspended && <Tag tone="red">Suspended</Tag>} sub={<Link href="/admin/orgs" className="text-[#0f62fe] hover:underline">Tenants</Link>} />
      <div className="grid gap-6 xl:grid-cols-2">
        <section>
          <h2 className="text-[16px] text-[#161616] mb-2">Members</h2>
          <Table head={['Person', 'Role']} empty={o.members.length ? null : <Empty>No members</Empty>}>
            {o.members.map((m: any) => (
              <tr key={m.userId}><Td className="max-w-[320px]"><div className="whitespace-normal break-words">{m.name || m.email}</div>{m.name && <div className="truncate text-[12px] leading-4 text-[#6f6f6f]" title={m.email}>{m.email}</div>}</Td>
                <Td>{role(m.role)}{m.disabled && <span className="ml-2"><Tag tone="red">Disabled</Tag></span>}</Td></tr>))}
          </Table>
        </section>
        <section>
          <h2 className="text-[16px] text-[#161616] mb-2">Projects</h2>
          <Table head={['Project', { label: 'Rules', right: true }]} empty={o.projects.length ? null : <Empty>No projects</Empty>}>
            {o.projects.map((p: any) => <tr key={p.id}><Td className="max-w-[320px]"><div className="whitespace-normal break-words">{p.name}</div></Td><Td className="text-right">{p.rules}</Td></tr>)}
          </Table>
        </section>
      </div>
    </>
  );
}

function Settings() {
  const qc = useQueryClient();
  const { data: s, error } = useQuery({ queryKey: ['admin-settings'], queryFn: () => api.get<any>('/admin/settings') });
  const save = useMutation({ mutationFn: (patch: any) => api.put('/admin/settings', patch), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['admin-settings'] }); setLlm(null); setSignup(null); } });
  const [llm, setLlm] = useState<string | null>(null); const [signup, setSignup] = useState<boolean | null>(null);
  if (!s) return <><PageHead title="Settings" />{error && <Notice kind="error">{(error as any).message}</Notice>}</>;
  const open = signup ?? s.allowSignup !== false; const model = llm ?? s.defaultLlm ?? '';
  const patch = { ...(open !== (s.allowSignup !== false) && { allowSignup: open }), ...(model !== (s.defaultLlm ?? '') && { defaultLlm: model }) };
  const dirty = Object.keys(patch).length > 0;
  return (
    <>
      <PageHead title="Settings" primary={<Btn type="submit" form="platform-form" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>} />
      <form id="platform-form" className="max-w-[760px] space-y-4" onSubmit={e => { e.preventDefault(); if (dirty && !save.isPending) save.mutate(patch); }}>
        {save.error && <Notice kind="error">{(save.error as any).message}</Notice>}
        {save.isSuccess && !dirty && <Notice kind="success">Saved</Notice>}
        <Panel>
          <SettingRow label="Self sign-up" now={open ? 'anybody who reaches the sign-in page can make an account' : 'only invited people get an account'} on={open} disabled={save.isPending} onClick={() => setSignup(!open)} />
          <div className="mt-4"><Input label="Model for AI agent rules that name none" id="s-llm" value={model} onChange={setLlm} placeholder="claude-sonnet-5-5" mono /></div>
        </Panel>
      </form>
    </>
  );
}
