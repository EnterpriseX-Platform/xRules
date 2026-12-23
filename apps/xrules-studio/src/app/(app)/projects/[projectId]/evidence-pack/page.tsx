'use client';
import { appLocale } from '@/lib/locale';
// Approval › Evidence pack: one review period's changes, approvals, releases, rollbacks, break-glass sessions,
// decision volumes, model inventory and alerts, exported as PDF or XLSX; plus a validation report per model or scorecard.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, downloadFile } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { PageHead, Table, Td, Tag, Btn, Input, Panel, Notice, Tabs, fmtTime } from '@/components/pipeline/ui';

const today = () => new Date().toISOString().slice(0, 10);
const n0 = (v: any) => Number(v ?? 0).toLocaleString(appLocale());
const SECTIONS = ['Changes', 'Releases', 'Break-glass', 'Decisions', 'Models', 'Alerts'];

export default function EvidencePackPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [from, setFrom] = useState(today()); const [to, setTo] = useState(today());
  const [q, setQ] = useState({ from: today(), to: today() });
  const { data: rels = [] } = useQuery({ queryKey: ['releases', projectId], queryFn: () => api.get<any[]>(`/releases?project_id=${projectId}`) });
  const [tab, setTab] = useState('Changes');
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const qs = `project_id=${projectId}&from=${q.from}&to=${q.to}`;
  const { data: pack, error, isFetching } = useQuery({ queryKey: ['evidence', projectId, q], queryFn: () => api.get<any>(`/platform/evidence?${qs}`) });
  const dl = async (key: string, path: string, name: string) => { setBusy(key); setErr(null); try { await downloadFile(path, name); } catch (e: any) { setErr(e.message); } finally { setBusy(null); } };
  const s = pack?.summary;

  return (
    <div className="page-pad">
      <PageHead title="Evidence pack" sub={pack ? `${pack.project.name} · ${q.from} to ${q.to}` : undefined}
        actions={<>
          <Btn kind="tertiary" disabled={!pack || !!busy} onClick={() => dl('xlsx', `/platform/evidence/export?${qs}&format=xlsx`, 'evidence-pack.xlsx')}>{busy === 'xlsx' ? 'Preparing' : 'Export XLSX'}</Btn>
          <Btn disabled={!pack || !!busy} onClick={() => dl('pdf', `/platform/evidence/export?${qs}&format=pdf`, 'evidence-pack.pdf')}>{busy === 'pdf' ? 'Preparing' : 'Export PDF'}</Btn>
        </>} />
      <div className="flex flex-wrap items-end gap-4 mb-6">
        <Input id="ev-from" label="From (YYYY-MM-DD)" mono value={from} onChange={setFrom} className="w-[180px]" />
        <Input id="ev-to" label="To (YYYY-MM-DD)" mono value={to} onChange={setTo} className="w-[180px]" />
        {/* periods in one click: last 7 days, this month, or the span of a release (from the release before it) */}
        <div className="flex gap-1">{[['Last 7 days', 7], ['Last 30 days', 30], ['This month', 0]].map(([l, n]) => <button key={l as string} type="button" className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { const t = new Date(); const f = n ? new Date(Date.now() - (n as number) * 864e5) : new Date(t.getFullYear(), t.getMonth(), 1); const d = (x: Date) => x.toISOString().slice(0, 10); setFrom(d(f)); setTo(d(t)); setQ({ from: d(f), to: d(t) }); }}>{l}</button>)}</div>
        {(rels as any[]).length > 0 && <div className="w-[220px]"><div className="text-[12px] text-[#525252] mb-1.5">Release</div><Dropdown value="" placeholder="Pick a release" onChange={id => { const i = (rels as any[]).findIndex(r => r.id === id); const r = (rels as any[])[i]; const prev = (rels as any[])[i + 1]; const d = (x: any) => new Date(x).toISOString().slice(0, 10); const f = prev ? d(prev.createdAt) : d(new Date(+new Date(r.createdAt) - 30 * 864e5)); setFrom(f); setTo(d(r.createdAt)); setQ({ from: f, to: d(r.createdAt) }); }} options={(rels as any[]).map(r => ({ value: r.id, label: r.name }))} /></div>}
        <Btn kind="secondary" disabled={isFetching || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)} onClick={() => setQ({ from, to })}>{isFetching ? 'Loading' : 'Show period'}</Btn>
      </div>
      {(error || err) && <div className="mb-4"><Notice kind="error">{String((error as any)?.message || err)}</Notice></div>}
      {pack && <>
        <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-px bg-[#e0e0e0] rounded-lg border border-[#e0e0e0] overflow-hidden mb-6">
          {[['Changes', s.changes], ['Approved', s.approved], ['Releases', s.releases], ['Rollbacks', s.rollbacks], ['Break-glass', s.breakGlass], ['Decisions', s.decisions], ['Models validated', `${s.validated} of ${s.models}`], ['Alerts', s.alerts]].map(([k, v]) => (
            <div key={k as string} className="bg-white px-4 py-3"><div className="text-[12px] text-[#525252]">{k}</div><div className="text-[20px] tabular-nums">{typeof v === 'number' ? n0(v) : v}</div></div>))}
        </div>
        <div className="text-[13px] text-[#525252] mb-4">{pack.note}</div>
        <Tabs tabs={SECTIONS} value={tab} onChange={setTab} />
        {tab === 'Changes' && <Table head={['Raised', 'Item', 'Requester', 'Reason', 'Status', 'Approver', 'Decided', 'Tests and simulations']}>
          {pack.changes.map((c: any) => <tr key={c.id}><Td>{fmtTime(c.raised)}</Td><Td><div className="font-semibold">{c.item}</div><div className="text-[12px] text-[#525252]">{c.kind}</div></Td><Td>{c.requester}</Td>
            <Td className="max-w-[260px] truncate">{c.reason || '—'}</Td><Td>{c.status === 'APPROVED' ? <Tag tone="green">Approved</Tag> : c.status === 'REJECTED' ? <Tag tone="red">Rejected</Tag> : <Tag>{c.status.toLowerCase()}</Tag>}</Td>
            <Td>{c.approver || '—'}</Td><Td>{fmtTime(c.decided)}</Td><Td className="max-w-[320px] truncate">{c.evidence || '—'}</Td></tr>)}
        </Table>}
        {tab === 'Releases' && <>
          <Table head={['Created', 'Release', 'Status', 'By', 'Environments']}>
            {pack.releases.map((r: any) => <tr key={r.name}><Td>{fmtTime(r.created)}</Td><Td>{r.name}</Td><Td>{r.status.toLowerCase()}</Td><Td>{r.by}</Td><Td>{r.environments || '—'}</Td></tr>)}
          </Table>
          <div className="mt-6" /><Table head={['When', 'What', 'By', 'Detail']}>
            {pack.releaseEvents.map((e: any, i: number) => <tr key={i}><Td>{fmtTime(e.at)}</Td><Td>{e.rollback ? <Tag tone="orange">{e.what}</Tag> : e.what}</Td><Td>{e.by}</Td><Td mono className="max-w-[520px] truncate">{e.detail}</Td></tr>)}
          </Table>
        </>}
        {tab === 'Break-glass' && <Table head={['Requested', 'Who', 'Reason', 'Ticket', 'Started', 'Ended', 'Confirmed by', 'Actions']}>
          {pack.breakGlass.map((x: any) => <tr key={x.id}><Td>{fmtTime(x.requested)}</Td><Td>{x.who}</Td><Td className="max-w-[260px] truncate">{x.reason}</Td><Td>{x.ticket || '—'}</Td><Td>{fmtTime(x.started)}</Td><Td>{fmtTime(x.ended)}</Td><Td>{x.confirmedBy || '—'}</Td><Td>{x.actions}</Td></tr>)}
        </Table>}
        {tab === 'Decisions' && <Table head={['Product', 'Outcome', 'Decisions', 'Share', 'Average ms']}>
          {pack.decisions.flatMap((p: any) => p.outcomes.map((o: any, i: number) => <tr key={p.product + o.outcome}><Td className={i ? 'text-[#8d8d8d]' : 'font-semibold'}>{i ? '' : p.product}</Td><Td>{o.outcome}</Td><Td>{n0(o.n)}</Td><Td>{p.total ? `${((o.n / p.total) * 100).toFixed(1)}%` : ''}</Td><Td>{i ? '' : n0(p.avgMs)}</Td></tr>))}
        </Table>}
        {tab === 'Models' && <Table head={['Name', 'Kind', 'Owner', 'Live version', 'Validation', 'Metrics', 'Validation report']}>
          {pack.inventory.map((m: any) => <tr key={m.id}><Td><div className="font-semibold">{m.name}</div><div className="font-mono text-[12px] text-[#525252]">{m.slug}</div></Td><Td>{m.type}</Td><Td>{m.owner || '—'}</Td><Td>{m.liveVersion ?? '—'}</Td>
            <Td>{m.liveVersion != null ? <Tag tone="green">{m.validation}</Tag> : <Tag tone="orange">{m.validation}</Tag>}</Td><Td>{m.metrics || '—'}</Td>
            <Td><div className="flex gap-1">
              <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={!!busy} onClick={() => dl(`v-${m.id}`, `/platform/evidence/models/${m.kind}/${m.id}?${qs}&format=pdf`, `model-validation-${m.slug}.pdf`)}>{busy === `v-${m.id}` ? 'Preparing' : 'PDF'}</button>
              <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={!!busy} onClick={() => dl(`x-${m.id}`, `/platform/evidence/models/${m.kind}/${m.id}?${qs}&format=xlsx`, `model-validation-${m.slug}.xlsx`)}>XLSX</button>
            </div></Td></tr>)}
        </Table>}
        {tab === 'Alerts' && <Table head={['Raised', 'Alert', 'Value', 'Threshold', 'Status', 'Resolved', 'Message']}>
          {pack.alerts.map((a: any, i: number) => <tr key={i}><Td>{fmtTime(a.at)}</Td><Td>{a.alert}</Td><Td>{a.value}</Td><Td>{a.threshold}</Td><Td>{a.status === 'FIRING' ? <Tag tone="red">Firing</Tag> : <Tag tone="green">Resolved</Tag>}</Td><Td>{fmtTime(a.resolved)}</Td><Td className="max-w-[360px] truncate">{a.message}</Td></tr>)}
        </Table>}
        <div className="mt-6"><Panel title="Generated">{fmtTime(pack.generatedAt)}</Panel></div>
      </>}
    </div>
  );
}
