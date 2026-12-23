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
const right = (label: string) => ({ label, right: true });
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
        actions={<Btn kind="tertiary" disabled={!pack || !!busy} onClick={() => dl('xlsx', `/platform/evidence/export?${qs}&format=xlsx`, 'evidence-pack.xlsx')}>{busy === 'xlsx' ? 'Preparing' : 'Export XLSX'}</Btn>}
        primary={<Btn disabled={!pack || !!busy} onClick={() => dl('pdf', `/platform/evidence/export?${qs}&format=pdf`, 'evidence-pack.pdf')}>{busy === 'pdf' ? 'Preparing' : 'Export PDF'}</Btn>} />
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div className="flex flex-wrap items-end gap-3">
          <Input id="ev-from" label="From (YYYY-MM-DD)" mono value={from} onChange={setFrom} className="w-[180px]" />
          <Input id="ev-to" label="To (YYYY-MM-DD)" mono value={to} onChange={setTo} className="w-[180px]" />
          <Btn kind="secondary" disabled={isFetching || !/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)} onClick={() => setQ({ from, to })}>{isFetching ? 'Loading' : 'Show period'}</Btn>
        </div>
        {/* ready periods: last 7 days, this month, or the span of a release (from the release before it) */}
        <div className="flex flex-wrap items-end gap-3">
          <div className="w-[180px]"><div className="text-[12px] text-[#525252] mb-1.5">Period</div><Dropdown value="" placeholder="Pick a period" onChange={v => { const n = Number(v); const t = new Date(); const f = n ? new Date(Date.now() - n * 864e5) : new Date(t.getFullYear(), t.getMonth(), 1); const d = (x: Date) => x.toISOString().slice(0, 10); setFrom(d(f)); setTo(d(t)); setQ({ from: d(f), to: d(t) }); }} options={[{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '0', label: 'This month' }]} /></div>
          {(rels as any[]).length > 0 && <div className="w-[220px]"><div className="text-[12px] text-[#525252] mb-1.5">Release</div><Dropdown value="" placeholder="Pick a release" onChange={id => { const i = (rels as any[]).findIndex(r => r.id === id); const r = (rels as any[])[i]; const prev = (rels as any[])[i + 1]; const d = (x: any) => new Date(x).toISOString().slice(0, 10); const f = prev ? d(prev.createdAt) : d(new Date(+new Date(r.createdAt) - 30 * 864e5)); setFrom(f); setTo(d(r.createdAt)); setQ({ from: f, to: d(r.createdAt) }); }} options={(rels as any[]).map(r => ({ value: r.id, label: r.name }))} /></div>}
        </div>
      </div>
      {(error || err) && <div className="mb-4"><Notice kind="error">{String((error as any)?.message || err)}</Notice></div>}
      {pack && <>
        <div className="mb-4"><Table search={false} head={['Changes', 'Approved', 'Releases', 'Rollbacks', 'Break-glass', 'Decisions', 'Models validated', 'Alerts'].map(right)}>
          <tr>{[s.changes, s.approved, s.releases, s.rollbacks, s.breakGlass, s.decisions, `${s.validated} of ${s.models}`, s.alerts].map((v, i) => <Td key={i} className="text-right">{typeof v === 'number' ? n0(v) : v}</Td>)}</tr>
        </Table></div>
        <div className="text-[13px] text-[#525252] mb-4">{pack.note}</div>
        <Tabs tabs={SECTIONS} value={tab} onChange={setTab} />
        {tab === 'Changes' && <Table head={['Raised', 'Item', 'Requester', 'Reason', 'Status', 'Approver', 'Decided', 'Tests and simulations']}>
          {pack.changes.map((c: any) => <tr key={c.id}><Td>{fmtTime(c.raised)}</Td><Td><div className="font-semibold">{c.item}</div><div className="text-[12px] text-[#525252]">{c.kind}</div></Td><Td>{c.requester}</Td>
            <Td className="max-w-[260px] truncate"><span title={c.reason || undefined}>{c.reason || '—'}</span></Td><Td>{c.status === 'APPROVED' ? <Tag tone="green">Approved</Tag> : c.status === 'REJECTED' ? <Tag tone="red">Rejected</Tag> : <Tag>{c.status.toLowerCase()}</Tag>}</Td>
            <Td>{c.approver || '—'}</Td><Td>{fmtTime(c.decided)}</Td><Td className="max-w-[320px] truncate"><span title={c.evidence || undefined}>{c.evidence || '—'}</span></Td></tr>)}
        </Table>}
        {tab === 'Releases' && <>
          <Table head={['Created', 'Release', 'Status', 'By', 'Environments']}>
            {pack.releases.map((r: any) => <tr key={r.name}><Td>{fmtTime(r.created)}</Td><Td>{r.name}</Td><Td>{r.status.toLowerCase()}</Td><Td>{r.by}</Td><Td>{r.environments || '—'}</Td></tr>)}
          </Table>
          <div className="mt-6" /><Table head={['When', 'What', 'By', 'Detail']}>
            {pack.releaseEvents.map((e: any, i: number) => <tr key={i}><Td>{fmtTime(e.at)}</Td><Td>{e.rollback ? <Tag tone="orange">{e.what}</Tag> : e.what}</Td><Td>{e.by}</Td><Td className="max-w-[520px] truncate"><span title={e.detail}>{e.detail}</span></Td></tr>)}
          </Table>
        </>}
        {tab === 'Break-glass' && <Table head={['Requested', 'Who', 'Reason', 'Ticket', 'Started', 'Ended', 'Confirmed by', right('Actions')]}>
          {pack.breakGlass.map((x: any) => <tr key={x.id}><Td>{fmtTime(x.requested)}</Td><Td>{x.who}</Td><Td className="max-w-[260px] truncate"><span title={x.reason}>{x.reason}</span></Td><Td>{x.ticket || '—'}</Td><Td>{fmtTime(x.started)}</Td><Td>{fmtTime(x.ended)}</Td><Td>{x.confirmedBy || '—'}</Td><Td className="text-right">{x.actions}</Td></tr>)}
        </Table>}
        {tab === 'Decisions' && <Table head={['Product', 'Outcome', right('Decisions'), right('Share'), right('Average ms')]}>
          {pack.decisions.flatMap((p: any) => p.outcomes.map((o: any, i: number) => <tr key={p.product + o.outcome}><Td className={i ? 'text-[#8d8d8d]' : 'font-semibold'}>{i ? '' : p.product}</Td><Td>{o.outcome}</Td><Td className="text-right">{n0(o.n)}</Td><Td className="text-right">{p.total ? `${((o.n / p.total) * 100).toFixed(1)}%` : ''}</Td><Td className="text-right">{i ? '' : n0(p.avgMs)}</Td></tr>))}
        </Table>}
        {tab === 'Models' && <Table head={['Name', 'Kind', 'Owner', 'Live version', 'Validation', 'Metrics', 'Validation report']}>
          {pack.inventory.map((m: any) => <tr key={m.id}><Td><div className="font-semibold">{m.name}</div><div className="font-mono text-[12px] text-[#525252]">{m.slug}</div></Td><Td>{m.type}</Td><Td>{m.owner || '—'}</Td><Td>{m.liveVersion ?? '—'}</Td>
            <Td>{m.liveVersion != null ? <Tag tone="green">{m.validation}</Tag> : <Tag tone="orange">{m.validation}</Tag>}</Td><Td>{m.metrics || '—'}</Td>
            <Td><div className="flex gap-1">
              <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={!!busy} onClick={() => dl(`v-${m.id}`, `/platform/evidence/models/${m.kind}/${m.id}?${qs}&format=pdf`, `model-validation-${m.slug}.pdf`)}>{busy === `v-${m.id}` ? 'Preparing' : 'PDF'}</button>
              <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={!!busy} onClick={() => dl(`x-${m.id}`, `/platform/evidence/models/${m.kind}/${m.id}?${qs}&format=xlsx`, `model-validation-${m.slug}.xlsx`)}>XLSX</button>
            </div></Td></tr>)}
        </Table>}
        {tab === 'Alerts' && <Table head={['Raised', 'Alert', right('Value'), right('Threshold'), 'Status', 'Resolved', 'Message']}>
          {pack.alerts.map((a: any, i: number) => <tr key={i}><Td>{fmtTime(a.at)}</Td><Td>{a.alert}</Td><Td className="text-right">{a.value}</Td><Td className="text-right">{a.threshold}</Td><Td>{a.status === 'FIRING' ? <Tag tone="red">Firing</Tag> : <Tag tone="green">Resolved</Tag>}</Td><Td>{fmtTime(a.resolved)}</Td><Td className="max-w-[360px] truncate"><span title={a.message}>{a.message}</span></Td></tr>)}
        </Table>}
        <div className="mt-6"><Panel title="Generated">{fmtTime(pack.generatedAt)}</Panel></div>
      </>}
    </div>
  );
}
