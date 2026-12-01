'use client';
// Platform administration (/admin): tenants, health, operators, audit and Enter tenant. Management data only.
import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHead, Table, Td, Btn, Input, Panel, Notice, Modal, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { api } from '@/lib/api';

const Stat = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="bg-white border border-[#e0e0e0] px-4 py-3"><div className="text-[12px] text-[#525252]">{label}</div><div className="text-[20px] text-[#161616] tabular-nums mt-1">{value}</div></div>
);

export function Overview() {
  const { data: o } = useQuery({ queryKey: ['admin-overview'], queryFn: () => api.get<any>('/admin/overview'), refetchInterval: 30000 });
  return (
    <div className="page-pad">
      <PageHead title="Platform" />
      {o && <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <Stat label="Tenants" value={o.tenants} /><Stat label="Active" value={o.active} /><Stat label="Suspended" value={o.suspended} /><Stat label="Users" value={o.users} />
        <Stat label="Operators" value={o.operators} /><Stat label="API calls, 24 hours" value={o.calls24.toLocaleString()} /><Stat label="API errors, 24 hours" value={o.errors24.toLocaleString()} /><Stat label="Operators inside a tenant" value={o.entries} />
      </div>}
    </div>
  );
}

export function Tenants() {
  const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: ['admin-tenants'], queryFn: () => api.get<any[]>('/admin/tenants') });
  const [open, setOpen] = useState(false); const [f, setF] = useState({ name: '', ownerEmail: '' });
  const [issued, setIssued] = useState<string | null>(null);
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/admin/tenants', f),
    onSuccess: (r: any) => { setOpen(false); setF({ name: '', ownerEmail: '' }); setIssued(`Tenant ${r.slug} created for ${r.ownerEmail}${r.tempPassword ? ' (the owner was given a temporary password)' : ''}`); qc.invalidateQueries({ queryKey: ['admin-tenants'] }); } });
  return (
    <div className="page-pad">
      <PageHead title="Tenants" actions={<Btn onClick={() => setOpen(true)}>New tenant</Btn>} />
      {issued && <div className="mb-4"><Notice kind="success">{issued}</Notice></div>}
      <Table head={['Code', 'Name', 'Status', 'Owner', 'Members', 'Projects', 'Created']}>
        {(list as any[]).map(t => <tr key={t.code}><Td mono><Link href={`/admin/tenants/${t.code}`} className="text-[#0f62fe] hover:underline">{t.code}</Link></Td><Td>{t.name}</Td><Td>{t.status}</Td><Td>{t.owner || '—'}</Td><Td mono>{t.members}</Td><Td mono>{t.projects}</Td><Td>{fmtTime(t.createdAt)}</Td></tr>)}
      </Table>
      {open && <Modal title="New tenant" onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating…' : 'Create'}
        submitDisabled={create.isPending || !f.name.trim() || !f.ownerEmail.trim()} error={create.error ? String((create.error as any).message) : null}>
        <div className="grid gap-4"><Input id="nt-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} /><Input id="nt-owner" label="Owner e-mail" value={f.ownerEmail} onChange={(v: string) => setF({ ...f, ownerEmail: v })} /></div>
      </Modal>}
    </div>
  );
}

export function TenantDetail({ code }: { code: string }) {
  const qc = useQueryClient(); const router = useRouter();
  const { data: t } = useQuery({ queryKey: ['admin-tenant', code], queryFn: () => api.get<any>(`/admin/tenants/${code}`) });
  const [edit, setEdit] = useState<any>(null);
  const [enter, setEnter] = useState<{ reason: string; ticket: string; minutes: string } | null>(null);
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.put<any>(`/admin/tenants/${code}`, edit), onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['admin-tenant', code] }); qc.invalidateQueries({ queryKey: ['admin-tenants'] }); } });
  const go = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/admin/tenants/${code}/enter`, { ...enter, minutes: Number(enter?.minutes) || 60 }),
    onSuccess: (e: any) => { setEnter(null); qc.invalidateQueries({ queryKey: ['admin-tenant', code] }); if (e.status === 'ACTIVE') window.location.href = `/${code}`; } });
  const approve = useMutation({ mutationFn: (id: string) => api.post(`/admin/tenants/${code}/enter/${id}/approve`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-tenant', code] }) });
  if (!t) return <div className="page-pad" />;
  const q = t.quotas;
  return (
    <div className="page-pad">
      <PageHead title={t.name} sub={<span className="font-mono">{t.code} · {t.status}</span>}
        actions={<><Btn kind="ghost" onClick={() => setEdit({ name: t.name, status: t.status, owner: t.owner || '', quotas: { ...q } })}>Edit</Btn><Btn onClick={() => setEnter({ reason: '', ticket: '', minutes: '60' })}>Enter tenant</Btn></>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Profile"><dl className="grid grid-cols-[160px_1fr] gap-y-2 text-[14px]">
          <dt className="text-[#525252]">Code</dt><dd className="font-mono">{t.code}</dd><dt className="text-[#525252]">Status</dt><dd>{t.status}</dd>
          <dt className="text-[#525252]">Owner</dt><dd>{t.owner || '—'}</dd><dt className="text-[#525252]">Created</dt><dd>{fmtTime(t.createdAt)}</dd>
          <dt className="text-[#525252]">Address</dt><dd className="font-mono text-[13px]">/{t.code}</dd></dl></Panel>
        <Panel title="Quotas and usage"><dl className="grid grid-cols-[160px_1fr] gap-y-2 text-[14px]">
          <dt className="text-[#525252]">Users</dt><dd className="tabular-nums">{t.usage.members} of {q.maxUsers ?? 'no limit'}</dd>
          <dt className="text-[#525252]">Projects</dt><dd className="tabular-nums">{t.usage.projects} of {q.maxProjects ?? 'no limit'}</dd>
          <dt className="text-[#525252]">API calls, 24 hours</dt><dd className="tabular-nums">{t.usage.calls24.toLocaleString()} of {q.maxCallsPerDay?.toLocaleString() ?? 'no limit'}</dd>
          <dt className="text-[#525252]">Active API keys</dt><dd className="tabular-nums">{t.usage.apiKeys}</dd></dl></Panel>
      </div>
      <h2 className="text-[20px] mt-8 mb-3">Operator access</h2>
      <Table head={['Operator', 'Reason', 'Ticket', 'Status', 'Until', '']}>
        {(t.entries as any[]).map(e => <tr key={e.id}><Td>{e.email}</Td><Td>{e.reason}</Td><Td mono>{e.ticket}</Td><Td>{e.status === 'ACTIVE' ? 'Inside' : e.status === 'PENDING' ? 'Waiting for a second operator' : e.status === 'EXPIRED' ? 'Expired' : 'Ended'}</Td><Td>{fmtTime(e.until)}</Td>
          <Td>{e.status === 'PENDING' && <button className="text-[#0f62fe] text-[14px] hover:underline" onClick={() => approve.mutate(e.id)}>Approve</button>}</Td></tr>)}
      </Table>
      {approve.error && <div className="mt-3"><Notice kind="error">{String((approve.error as any).message)}</Notice></div>}
      {edit && <Modal title="Edit tenant" onClose={() => setEdit(null)} onSubmit={() => save.mutate()} submitLabel={save.isPending ? 'Saving…' : 'Save'} error={save.error ? String((save.error as any).message) : null}>
        <div className="grid gap-4">
          <Input id="et-name" label="Name" value={edit.name} onChange={(v: string) => setEdit({ ...edit, name: v })} />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Status</div><Dropdown value={edit.status} onChange={(v) => setEdit({ ...edit, status: v })} options={[{ value: 'Active', label: 'Active' }, { value: 'Suspended', label: 'Suspended' }]} /></div>
          <Input id="et-owner" label="Owner e-mail" value={edit.owner} onChange={(v: string) => setEdit({ ...edit, owner: v })} />
          <div className="grid gap-4 sm:grid-cols-3">
            {(['maxUsers', 'maxProjects', 'maxCallsPerDay'] as const).map(k => <Input key={k} id={`et-${k}`} mono label={k === 'maxUsers' ? 'Most users' : k === 'maxProjects' ? 'Most projects' : 'Most API calls a day'} value={edit.quotas[k] ?? ''} onChange={(v: string) => setEdit({ ...edit, quotas: { ...edit.quotas, [k]: v } })} />)}
          </div>
        </div>
      </Modal>}
      {enter && <Modal title={`Enter ${t.code}`} onClose={() => setEnter(null)} onSubmit={() => go.mutate()} submitLabel={go.isPending ? 'Starting…' : 'Enter'}
        submitDisabled={go.isPending || enter.reason.trim().length < 5 || !enter.ticket.trim()} error={go.error ? String((go.error as any).message) : null}>
        <div className="grid gap-4">
          <Input id="en-reason" label="Reason" value={enter.reason} onChange={(v: string) => setEnter({ ...enter, reason: v })} />
          <div className="grid gap-4 sm:grid-cols-[1fr_140px]"><Input id="en-ticket" label="Ticket" mono value={enter.ticket} onChange={(v: string) => setEnter({ ...enter, ticket: v })} />
            <div><div className="text-[12px] text-[#525252] mb-1.5">Minutes</div><Dropdown value={enter.minutes} onChange={(v) => setEnter({ ...enter, minutes: v })} options={['15', '30', '60', '120', '240'].map(m => ({ value: m, label: m }))} /></div></div>
        </div>
      </Modal>}
    </div>
  );
}

export function Health() {
  const { data: h } = useQuery({ queryKey: ['admin-health'], queryFn: () => api.get<any>('/admin/health'), refetchInterval: 15000 });
  return (
    <div className="page-pad">
      <PageHead title="Health" sub={h ? `Checked ${fmtTime(h.at)}` : undefined} />
      {h && <div className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        <Stat label="Database" value={h.db === 'ok' ? `Up · ${h.dbMs} ms` : 'Down'} /><Stat label="Engine" value={h.engine === 'ok' ? `Up · ${h.engineMs} ms` : 'Down'} />
        <Stat label="Decisions a second, last 5 min" value={h.tps} /><Stat label="Errors, last hour" value={h.errorsLastHour} />
        <Stat label="Queue waiting" value={h.queue.ready} /><Stat label="Queue running" value={h.queue.running} /><Stat label="Queue failed, 24 hours" value={h.queue.failed24} />
      </div>}
    </div>
  );
}

export function Operators({ meId }: { meId?: string }) {
  const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: ['admin-operators'], queryFn: () => api.get<any[]>('/admin/operators') });
  const [email, setEmail] = useState('');
  const set = useMutation({ meta: { silent: true }, mutationFn: (b: any) => api.post('/admin/operators', b), onSuccess: () => { setEmail(''); qc.invalidateQueries({ queryKey: ['admin-operators'] }); } });
  return (
    <div className="page-pad">
      <PageHead title="Operators" />
      <div className="flex items-end gap-3 mb-4 max-w-xl"><Input id="op-email" label="E-mail" value={email} onChange={setEmail} className="flex-1" /><Btn disabled={!email.trim() || set.isPending} onClick={() => set.mutate({ email, on: true })}>Add operator</Btn></div>
      {set.error && <div className="mb-4"><Notice kind="error">{String((set.error as any).message)}</Notice></div>}
      <Table head={['E-mail', 'Name', 'Account', '']}>
        {(list as any[]).map(o => <tr key={o.id}><Td>{o.email}</Td><Td>{o.name || '—'}</Td><Td>{o.disabled ? 'Disabled' : 'Active'}</Td>
          <Td>{o.id !== meId && <button className="text-[#da1e28] text-[14px] hover:underline" onClick={() => set.mutate({ email: o.email, on: false })}>Remove</button>}</Td></tr>)}
      </Table>
    </div>
  );
}

export function Audit() {
  const { data: list = [] } = useQuery({ queryKey: ['admin-audit'], queryFn: () => api.get<any[]>('/admin/audit') });
  return (
    <div className="page-pad">
      <PageHead title="Audit" />
      <Table head={['When', 'Operator', 'Action', 'Target', 'Details']}>
        {(list as any[]).map((a, i) => <tr key={i}><Td>{fmtTime(a.at)}</Td><Td>{a.actor}</Td><Td mono>{a.action}</Td><Td mono>{a.target}</Td><Td className="text-[13px] text-[#525252] whitespace-normal">{[a.details?.reason, a.details?.ticket, a.details?.operator].filter(Boolean).join(' · ')}</Td></tr>)}
      </Table>
    </div>
  );
}

/** Shown on every Studio page while a platform operator is inside a tenant. */
export function OperatorBanner() {
  const qc = useQueryClient();
  const { data: e } = useQuery({ queryKey: ['platform-entry'], queryFn: () => api.get<any>('/tenant/platform-entry'), refetchInterval: 60000, retry: false, meta: { silent: true } });
  const end = useMutation({ mutationFn: () => api.post('/tenant/platform-entry/end', {}), onSuccess: () => { qc.clear(); window.location.href = '/admin/tenants'; } });
  if (!e) return null;
  return (
    <div className="bg-[#fcf4d6] border-b border-[#f1c21b] px-6 py-2 text-[14px] text-[#161616] flex items-center gap-4">
      <span>Platform operator access · {e.reason} · ticket <span className="font-mono">{e.ticket}</span> · until {fmtTime(e.until)}</span>
      <button className="ml-auto text-[#0f62fe] hover:underline" onClick={() => end.mutate()}>End access</button>
    </div>
  );
}
