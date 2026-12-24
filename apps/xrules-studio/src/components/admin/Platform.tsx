'use client';
// Platform administration (/admin): tenants, health, operators, audit and Enter tenant. Management data only.
import Link from 'next/link';
import { browserPath } from '@/lib/tenant-path';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageHead, Table, Td, Btn, Input, Panel, Notice, Modal, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { api } from '@/lib/api';

/** `tenant.create` as a person says it. */
const said = (action: string) => { const t = String(action).replace(/[._]/g, ' '); return t[0]?.toUpperCase() + t.slice(1); };

export function Overview() {
  const { data: o, error } = useQuery({ queryKey: ['admin-overview'], queryFn: () => api.get<any>('/admin/overview'), refetchInterval: 30000 });
  const { data: h } = useQuery({ queryKey: ['admin-health'], queryFn: () => api.get<any>('/admin/health'), refetchInterval: 30000 });
  const { data: tenants = [] } = useQuery({ queryKey: ['admin-tenants'], queryFn: () => api.get<any[]>('/admin/tenants') });
  const rate = o && o.decisions24 ? (100 * o.failed24) / o.decisions24 : 0;
  const row = (k: string, v: React.ReactNode) => <><dt className="text-[#525252]">{k}</dt><dd className="m-0">{v}</dd></>;
  return (
    <div className="page-pad">
      <PageHead title="Overview"
        primary={<Link href="/admin/tenants?new=1" className="h-9 rounded px-3.5 inline-flex items-center text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">New tenant</Link>} />
      {!o && error ? <Notice kind="error">{(error as any).message}</Notice> : !o ? <div className="grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map(i => <div key={i} className="h-40 bg-white" />)}</div> : (
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Decisions, last 24 hours">
          <dl className="grid grid-cols-[180px_1fr] gap-y-2 text-[14px]">
            {row('Decisions', <span className="tabular-nums">{Number(o.decisions24 ?? 0).toLocaleString()}</span>)}
            {row('Through API keys', <span className="tabular-nums">{Number(o.calls24).toLocaleString()}</span>)}
            {row('Errors', <span className={`st ${o.failed24 ? 'st-attn' : 'st-pass'}`}><span aria-hidden className="st-mark" />{Number(o.failed24 ?? 0).toLocaleString()} · {rate.toFixed(rate && rate < 1 ? 2 : 1)}%</span>)}
            {row('Open alerts', o.openAlerts ? <span className="st st-attn"><span aria-hidden className="st-mark" />{o.openAlerts} firing</span> : <span className="st st-pass"><span aria-hidden className="st-mark" />None</span>)}
            {row('Operators inside a tenant', o.entries ? <span className="st st-attn"><span aria-hidden className="st-mark" />{o.entries}</span> : 'None')}
          </dl>
        </Panel>
        <Panel title="Health" actions={<Link href="/admin/health" className="text-[14px]">Details</Link>}>
          {!h ? <div className="text-[14px] text-[#525252]">Checking</div> : <dl className="grid grid-cols-[180px_1fr] gap-y-2 text-[14px]">
            {row('Database', <span className={`st ${h.db === 'ok' ? 'st-pass' : 'st-fail'}`}><span aria-hidden className="st-mark" />{h.db === 'ok' ? `Up · ${h.dbMs} ms` : 'Down'}</span>)}
            {row('Engine', <span className={`st ${h.engine === 'ok' ? 'st-pass' : 'st-fail'}`}><span aria-hidden className="st-mark" />{h.engine === 'ok' ? `Up · ${h.engineMs} ms` : 'Down'}</span>)}
            {row('API', <span className="st st-pass"><span aria-hidden className="st-mark" />Up · {h.tps} decisions a second</span>)}
            {row('Background jobs', <span className={`st ${h.queue.failed24 ? 'st-attn' : 'st-pass'}`}><span aria-hidden className="st-mark" />{h.queue.ready} waiting · {h.queue.running} running · {h.queue.failed24} failed in 24 h</span>)}
          </dl>}
        </Panel>
        <Panel title="Tenants" actions={<Link href="/admin/tenants" className="text-[14px]">All tenants</Link>}>
          <Table search={false} head={['Tenant', 'Status', { label: 'Members', right: true }, { label: 'Projects', right: true }]}>
            {(tenants as any[]).slice(0, 8).map(t => <tr key={t.code}><Td className="max-w-[220px]"><Link href={`/admin/tenants/${t.code}`} className="block whitespace-normal break-words">{t.name}</Link></Td><Td><span className={`st ${t.status === 'Active' ? 'st-pass' : 'st-draft'}`}><span aria-hidden className="st-mark" />{t.status}</span></Td><Td className="text-right">{t.members}</Td><Td className="text-right">{t.projects}</Td></tr>)}
          </Table>
        </Panel>
        <Panel title="Recent operator actions" actions={<Link href="/admin/audit" className="text-[14px]">Audit</Link>}>
          {!(o.recent || []).length ? <div className="text-[14px] text-[#525252]">No operator actions yet</div> :
            <ul className="m-0 p-0 list-none space-y-2 text-[14px]">{(o.recent as any[]).map((a, i) => <li key={i}><span className="text-[#525252]">{fmtTime(a.at)} · {a.actor}</span><div>{said(a.action)} {a.target ? <span className="font-mono text-[13px]">{a.target}</span> : null}</div></li>)}</ul>}
        </Panel>
      </div>)}
    </div>
  );
}

export function Tenants() {
  const qc = useQueryClient();
  const { data: list = [], isFetched, error } = useQuery({ queryKey: ['admin-tenants'], queryFn: () => api.get<any[]>('/admin/tenants') });
  const [open, setOpen] = useState(() => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('new') === '1'); const [f, setF] = useState({ name: '', ownerEmail: '' });
  const [issued, setIssued] = useState<string | null>(null);
  const create = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/admin/tenants', f),
    onSuccess: (r: any) => { setOpen(false); setF({ name: '', ownerEmail: '' }); setIssued(`Tenant ${r.slug} created for ${r.ownerEmail}${r.tempPassword ? ' (the owner was given a temporary password)' : ''}`); qc.invalidateQueries({ queryKey: ['admin-tenants'] }); } });
  return (
    <div className="page-pad">
      <PageHead title="Tenants" primary={<Btn onClick={() => setOpen(true)}>New tenant</Btn>} />
      {issued && <div className="mb-4"><Notice kind="success">{issued}</Notice></div>}
      {error && <div className="mb-4"><Notice kind="error">{(error as any).message}</Notice></div>}
      <Table head={['Tenant', 'Status', 'Owner', { label: 'Members', right: true }, { label: 'Projects', right: true }, 'Created']} empty={isFetched && !error && !(list as any[]).length ? <Empty>No tenants yet</Empty> : null}>
        {(list as any[]).map(t => <tr key={t.code}><Td className="max-w-[280px]"><Link href={`/admin/tenants/${t.code}`} className="block whitespace-normal break-words text-[#0f62fe] hover:underline">{t.name}</Link><div className="truncate font-mono text-[12px] leading-4 text-[#6f6f6f]">{t.code}</div></Td><Td>{t.status}</Td><Td className="max-w-[220px]"><div className="whitespace-normal break-words">{t.owner || '—'}</div></Td><Td className="text-right">{t.members}</Td><Td className="text-right">{t.projects}</Td><Td>{fmtTime(t.createdAt)}</Td></tr>)}
      </Table>
      {open && <Modal title="New tenant" onClose={() => setOpen(false)} onSubmit={() => create.mutate()} submitLabel={create.isPending ? 'Creating' : 'Create tenant'}
        submitDisabled={create.isPending || !f.name.trim() || !f.ownerEmail.trim()} error={create.error ? String((create.error as any).message) : null}>
        <div className="grid gap-4"><Input id="nt-name" label="Name" value={f.name} onChange={(v: string) => setF({ ...f, name: v })} /><Input id="nt-owner" label="Owner e-mail" value={f.ownerEmail} onChange={(v: string) => setF({ ...f, ownerEmail: v })} /></div>
      </Modal>}
    </div>
  );
}

export function TenantDetail({ code }: { code: string }) {
  const qc = useQueryClient(); const router = useRouter();
  const { data: t, error } = useQuery({ queryKey: ['admin-tenant', code], queryFn: () => api.get<any>(`/admin/tenants/${code}`) });
  const [edit, setEdit] = useState<any>(null);
  const [enter, setEnter] = useState<{ reason: string; ticket: string; minutes: string } | null>(null);
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.put<any>(`/admin/tenants/${code}`, edit), onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['admin-tenant', code] }); qc.invalidateQueries({ queryKey: ['admin-tenants'] }); } });
  const go = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/admin/tenants/${code}/enter`, { ...enter, minutes: Number(enter?.minutes) || 60 }),
    onSuccess: (e: any) => { setEnter(null); qc.invalidateQueries({ queryKey: ['admin-tenant', code] }); if (e.status === 'ACTIVE') window.location.href = browserPath(`/${code}`, null); } });
  const approve = useMutation({ mutationFn: (id: string) => api.post(`/admin/tenants/${code}/enter/${id}/approve`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-tenant', code] }) });
  if (!t) return <div className="page-pad">{error && <Notice kind="error">{(error as any).message}</Notice>}</div>;
  const q = t.quotas;
  return (
    <div className="page-pad">
      <PageHead title={t.name} sub={<><span className="font-mono">{t.code}</span> · {t.status}</>}
        actions={<Btn kind="ghost" onClick={() => setEdit({ name: t.name, status: t.status, owner: t.owner || '', quotas: { ...q } })}>Edit</Btn>}
        primary={<Btn onClick={() => setEnter({ reason: '', ticket: '', minutes: '60' })}>Enter tenant</Btn>} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Profile"><dl className="grid grid-cols-[160px_1fr] gap-y-2 text-[14px]">
          <dt className="text-[#525252]">Owner</dt><dd>{t.owner || '—'}</dd><dt className="text-[#525252]">Created</dt><dd>{fmtTime(t.createdAt)}</dd>
          <dt className="text-[#525252]">Address</dt><dd className="font-mono text-[13px]">/{t.code}</dd></dl></Panel>
        <Panel title="Quotas and usage"><dl className="grid grid-cols-[160px_1fr] gap-y-2 text-[14px]">
          <dt className="text-[#525252]">Users</dt><dd className="tabular-nums">{t.usage.members} of {q.maxUsers ?? 'no limit'}</dd>
          <dt className="text-[#525252]">Projects</dt><dd className="tabular-nums">{t.usage.projects} of {q.maxProjects ?? 'no limit'}</dd>
          <dt className="text-[#525252]">API calls, 24 hours</dt><dd className="tabular-nums">{t.usage.calls24.toLocaleString()} of {q.maxCallsPerDay?.toLocaleString() ?? 'no limit'}</dd>
          <dt className="text-[#525252]">Active API keys</dt><dd className="tabular-nums">{t.usage.apiKeys}</dd></dl></Panel>
      </div>
      <h2 className="text-[16px] text-[#161616] mt-8 mb-2">Operator access</h2>
      <Table head={['Reason', 'Operator', 'Status', 'Until', '']} empty={(t.entries as any[]).length ? null : <Empty>No operator has entered this tenant</Empty>}>
        {(t.entries as any[]).map(e => <tr key={e.id}><Td className="max-w-[320px]"><div className="whitespace-normal break-words">{e.reason}</div><div className="truncate font-mono text-[12px] leading-4 text-[#6f6f6f]">{e.ticket}</div></Td><Td className="max-w-[240px]"><div className="whitespace-normal break-words">{e.email}</div></Td><Td>{e.status === 'ACTIVE' ? 'Inside' : e.status === 'PENDING' ? 'Waiting for a second operator' : e.status === 'EXPIRED' ? 'Expired' : 'Ended'}</Td><Td>{fmtTime(e.until)}</Td>
          <Td>{e.status === 'PENDING' && <button type="button" disabled={approve.isPending} className="text-[#0f62fe] text-[14px] hover:underline disabled:opacity-40" onClick={() => approve.mutate(e.id)}>Approve</button>}</Td></tr>)}
      </Table>
      {approve.error && <div className="mt-3"><Notice kind="error">{String((approve.error as any).message)}</Notice></div>}
      {edit && <Modal title="Edit tenant" onClose={() => setEdit(null)} onSubmit={() => save.mutate()} submitLabel={save.isPending ? 'Saving' : 'Save'} submitDisabled={save.isPending} error={save.error ? String((save.error as any).message) : null}>
        <div className="grid gap-4">
          <Input id="et-name" label="Name" value={edit.name} onChange={(v: string) => setEdit({ ...edit, name: v })} />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Status</div><Dropdown value={edit.status} onChange={(v) => setEdit({ ...edit, status: v })} options={[{ value: 'Active', label: 'Active' }, { value: 'Suspended', label: 'Suspended' }]} />
            {edit.status === 'Suspended' && t.status !== 'Suspended' && <div className="mt-1.5 text-[13px] text-[#525252]">Its members can no longer sign in to it until it is active again. Nothing is deleted.</div>}</div>
          <Input id="et-owner" label="Owner e-mail" value={edit.owner} onChange={(v: string) => setEdit({ ...edit, owner: v })} />
          <div className="grid gap-4 sm:grid-cols-3">
            {(['maxUsers', 'maxProjects', 'maxCallsPerDay'] as const).map(k => <Input key={k} id={`et-${k}`} mono label={k === 'maxUsers' ? 'Most users' : k === 'maxProjects' ? 'Most projects' : 'Most API calls a day'} value={edit.quotas[k] ?? ''} onChange={(v: string) => setEdit({ ...edit, quotas: { ...edit.quotas, [k]: v } })} />)}
          </div>
        </div>
      </Modal>}
      {enter && <Modal title={`Enter ${t.name}`} onClose={() => setEnter(null)} onSubmit={() => go.mutate()} submitLabel={go.isPending ? 'Starting' : 'Enter tenant'}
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
  const { data: h, error } = useQuery({ queryKey: ['admin-health'], queryFn: () => api.get<any>('/admin/health'), refetchInterval: 15000 });
  const row = (k: string, ok: boolean | 'warn', v: React.ReactNode) => <tr key={k}><Td>{k}</Td><Td><span className={`st ${ok === true ? 'st-pass' : ok === 'warn' ? 'st-attn' : 'st-fail'}`}><span aria-hidden className="st-mark" />{v}</span></Td></tr>;
  return (
    <div className="page-pad">
      <PageHead title="Health" sub={h ? `Checked ${fmtTime(h.at)} · read again every 15 seconds` : undefined} />
      {error && <div className="mb-4"><Notice kind="error">{(error as any).message}</Notice></div>}
      {!h ? !error && <div className="h-60 bg-white" /> : <Table search={false} head={[{ label: 'Part', width: '300px' }, 'Now']}>
        {h.version && row('Program', true, h.version)}
        {row('Database', h.db === 'ok', h.db === 'ok' ? `Up · ${h.dbMs} ms` : 'Down')}
        {row('Engine', h.engine === 'ok', h.engine === 'ok' ? ['Up', `${h.engineMs} ms`, h.engineVersion].filter(Boolean).join(' · ') : 'Down')}
        {row('Decisions a second, last 5 minutes', true, String(h.tps))}
        {row('Errors, last hour', h.errorsLastHour ? 'warn' : true, String(h.errorsLastHour))}
        {row('Background jobs', h.queue.failed24 ? 'warn' : true, `${h.queue.ready} waiting · ${h.queue.running} running · ${h.queue.failed24} failed in 24 hours`)}
      </Table>}
    </div>
  );
}

export function Operators({ meId }: { meId?: string }) {
  const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: ['admin-operators'], queryFn: () => api.get<any[]>('/admin/operators') });
  const [email, setEmail] = useState(''); const [adding, setAdding] = useState(false); const [out, setOut] = useState<any>(null);
  const set = useMutation({ meta: { silent: true }, mutationFn: (b: any) => api.post('/admin/operators', b), onSuccess: () => { setEmail(''); setAdding(false); setOut(null); qc.invalidateQueries({ queryKey: ['admin-operators'] }); } });
  return (
    <div className="page-pad">
      <PageHead title="Operators" primary={<Btn onClick={() => { set.reset(); setAdding(true); }}>Add operator</Btn>} />
      {adding && <Modal title="Add operator" onClose={() => setAdding(false)} onSubmit={() => set.mutate({ email, on: true })} submitLabel="Add operator" submitDisabled={!email.trim() || set.isPending} error={set.error ? String((set.error as any).message) : null}><Input id="op-email" label="E-mail of an existing user" value={email} onChange={setEmail} /></Modal>}
      {out && <Modal title={`Remove ${out.name || out.email}?`} danger submitLabel="Remove operator" submitDisabled={set.isPending} error={set.error ? String((set.error as any).message) : null} onClose={() => setOut(null)} onSubmit={() => set.mutate({ email: out.email, on: false })}>
        <p>{out.email} can no longer open the platform console or enter tenants. The account itself stays.</p></Modal>}
      <Table head={['Operator', 'Account', '']}>
        {(list as any[]).map(o => <tr key={o.id}><Td className="max-w-[320px]"><div className="whitespace-normal break-words">{o.name || o.email}{o.id === meId && <span className="text-[12px] text-[#525252]"> (you)</span>}</div>{o.name && <div className="truncate text-[12px] leading-4 text-[#6f6f6f]" title={o.email}>{o.email}</div>}</Td><Td>{o.disabled ? 'Disabled' : 'Active'}</Td>
          <Td>{o.id !== meId && <button type="button" aria-label={`Remove ${o.email}`} className="text-[#da1e28] text-[14px] hover:underline" onClick={() => { set.reset(); setOut(o); }}>Remove</button>}</Td></tr>)}
      </Table>
    </div>
  );
}

export function Audit() {
  const { data: list = [], isFetched, error } = useQuery({ queryKey: ['admin-audit'], queryFn: () => api.get<any[]>('/admin/audit') });
  return (
    <div className="page-pad">
      <PageHead title="Audit" />
      {error && <div className="mb-4"><Notice kind="error">{(error as any).message}</Notice></div>}
      <Table head={['What happened', 'Who', 'When', 'Why']} empty={isFetched && !error && !(list as any[]).length ? <Empty>No operator actions yet</Empty> : null}>
        {(list as any[]).map((a, i) => { const more = [a.details?.reason, a.details?.ticket, a.details?.operator].filter(Boolean).join(' · '); return <tr key={i}><Td className="max-w-[320px]"><div>{said(a.action)}</div>{a.target && <div className="truncate font-mono text-[12px] leading-4 text-[#6f6f6f]" title={a.target}>{a.target}</div>}</Td><Td className="max-w-[240px]"><div className="whitespace-normal break-words">{a.actor}</div></Td><Td>{fmtTime(a.at)}</Td><Td className="max-w-[320px] text-[#525252]"><div className="whitespace-normal break-words">{more || '—'}</div></Td></tr>; })}
      </Table>
    </div>
  );
}

/** Shown on every Studio page while a platform operator is inside a tenant. */
export function OperatorBanner() {
  const qc = useQueryClient();
  const { data: e } = useQuery({ queryKey: ['platform-entry'], queryFn: () => api.get<any>('/tenant/platform-entry'), refetchInterval: 60000, retry: false, meta: { silent: true } });
  const end = useMutation({ mutationFn: () => api.post('/tenant/platform-entry/end', {}), onSuccess: () => { qc.clear(); window.location.href = browserPath('/admin/tenants', null); } });
  if (!e) return null;
  return (
    <div className="bg-[#fcf4d6] border-b border-[#f1c21b] px-6 py-2 text-[14px] text-[#161616] flex items-center gap-4">
      <span>Platform operator access · {e.reason} · ticket <span className="font-mono">{e.ticket}</span> · until {fmtTime(e.until)}</span>
      <button className="ml-auto text-[#0f62fe] hover:underline" onClick={() => end.mutate()}>End access</button>
    </div>
  );
}
