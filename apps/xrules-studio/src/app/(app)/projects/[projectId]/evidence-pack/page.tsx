'use client';
import { appLocale } from '@/lib/locale';
// Evidence pack: one review period's changes, approvals, releases, rollbacks, break-glass sessions,
// decision volumes, model inventory and alerts, exported as PDF or XLSX; plus a validation report per model or scorecard.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api, downloadFile } from '@/lib/api';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { PageHead, Table, Td, Tag, Btn, Input, Notice, fmtTime } from '@/components/pipeline/ui';
import { Empty, TabRow } from '@/components/ui/frame';
import { StatusPill } from '@/components/EntityList';
import { facts } from '../audit-trail/detail';

const day = (d: any) => new Date(d).toISOString().slice(0, 10);
const today = () => day(new Date());
const daysAgo = (n: number) => day(Date.now() - n * 864e5);
const n0 = (v: any) => Number(v ?? 0).toLocaleString(appLocale());
const right = (label: string) => ({ label, right: true });
const KIND: Record<string, string> = { topic: 'Product', api_spec: 'API', param_change: 'Live setting', unit_release: 'Release', unit_activate: 'Put live', unit_rollback: 'Roll back', release_promote: 'Release', limit: 'Limit' };
const kindWord = (k: any) => KIND[k] || String(k || '').replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(+new Date(s));
/** Two facts in one cell: the main one, and a small line under it. */
const Two = ({ a, b, className = 'max-w-[280px]' }: { a?: string | null; b?: string | null; className?: string }) => (
  <div className={`${className} py-1.5 whitespace-normal break-words leading-5`}>{a || '—'}{b && <div title={b} className="line-clamp-2 text-[12px] leading-4 text-[#6f6f6f]">{b}</div>}</div>);
/** The details of an event come as JSON text, cut when it is long: the name first, the reason given last (facts leaves both out). */
const eventText = (t: any): string => { try { const d = JSON.parse(String(t)); return [d.name, ...facts({ details: d }).filter(f => !f.id).map(f => `${f.label}: ${f.value}`), d.note || d.decisionNote || d.reason || d.comment || d.message].filter(Boolean).join(' · '); } catch { return String(t || ''); } };

export default function EvidencePackPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [from, setFrom] = useState(daysAgo(30)); const [to, setTo] = useState(today());
  const [q, setQ] = useState({ from: daysAgo(30), to: today() });
  const { data: rels = [] } = useQuery({ queryKey: ['releases', projectId], queryFn: () => api.get<any[]>(`/releases?project_id=${projectId}`) });
  const [tab, setTab] = useState('changes');
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const qs = `project_id=${projectId}&from=${q.from}&to=${q.to}`;
  const { data: pack, error, isFetching } = useQuery({ queryKey: ['evidence', projectId, q], queryFn: () => api.get<any>(`/platform/evidence?${qs}`) });
  const dl = async (key: string, path: string, name: string) => { setBusy(key); setErr(null); try { await downloadFile(path, name); } catch (e: any) { setErr(e.message); } finally { setBusy(null); } };
  const show = (f: string, t: string) => { setFrom(f); setTo(t); setQ({ from: f, to: t }); };
  const wrong = !isDay(from) || !isDay(to) ? 'Dates are written YYYY-MM-DD' : from > to ? 'From is after To' : '';
  const removed = /Decisions made before[\s\S]*$/.exec(String(pack?.note || ''))?.[0];
  const said = String(pack?.note || '').replace(/\s*Decisions made before[\s\S]*$/, '');      // what the pack is, and is not
  const none = (what: string) => <Empty>No {what} in this period</Empty>;

  return (
    <div className="page-pad">
      <PageHead title="Evidence pack" sub={pack ? `${pack.project.name} · ${q.from} to ${q.to} · made ${fmtTime(pack.generatedAt)}` : undefined}
        actions={<Btn kind="tertiary" disabled={!pack || !!busy} onClick={() => dl('xlsx', `/platform/evidence/export?${qs}&format=xlsx`, 'evidence-pack.xlsx')}>{busy === 'xlsx' ? 'Preparing' : 'Export XLSX'}</Btn>}
        primary={<Btn disabled={!pack || !!busy} onClick={() => dl('pdf', `/platform/evidence/export?${qs}&format=pdf`, 'evidence-pack.pdf')}>{busy === 'pdf' ? 'Preparing' : 'Export PDF'}</Btn>} />
      {/* the period: a ready one (days, this month, the span of a release from the one before it) or two dates */}
      <div className="flex flex-wrap items-end gap-3 mb-6">
        <div className="w-[180px]"><div className="text-[12px] text-[#525252] mb-1.5">Period</div><Dropdown label="Period" value="" placeholder="Pick a period" onChange={v => { const n = Number(v); const t = new Date(); show(n ? daysAgo(n) : day(new Date(t.getFullYear(), t.getMonth(), 1)), day(t)); }} options={[{ value: '7', label: 'Last 7 days' }, { value: '30', label: 'Last 30 days' }, { value: '0', label: 'This month' }]} /></div>
        {(rels as any[]).length > 0 && <div className="w-[200px]"><div className="text-[12px] text-[#525252] mb-1.5">Release</div><Dropdown label="Release" value="" placeholder="Pick a release" onChange={id => { const i = (rels as any[]).findIndex(r => r.id === id); const r = (rels as any[])[i]; const prev = (rels as any[])[i + 1]; show(prev ? day(prev.createdAt) : day(+new Date(r.createdAt) - 30 * 864e5), day(r.createdAt)); }} options={(rels as any[]).map(r => ({ value: r.id, label: r.name }))} /></div>}
        <Input id="ev-from" label="From" mono placeholder="YYYY-MM-DD" value={from} onChange={setFrom} className="w-[140px]" />
        <Input id="ev-to" label="To" mono placeholder="YYYY-MM-DD" value={to} onChange={setTo} className="w-[140px]" />
        <Btn kind="secondary" disabled={isFetching || !!wrong} onClick={() => setQ({ from, to })}>{isFetching ? 'Loading' : 'Show period'}</Btn>
        {wrong && <div role="status" className="h-9 flex items-center text-[13px] text-[#da1e28]">{wrong}</div>}
      </div>
      {(error || err) && <div className="mb-4"><Notice kind="error">{String((error as any)?.message || err)}</Notice></div>}
      {pack && <>
        {removed && <div className="mb-4"><Notice kind="warning">{removed}</Notice></div>}
        <TabRow tab={tab} onTab={setTab} tabs={[
          { key: 'changes', label: 'Changes', count: pack.changes.length }, { key: 'releases', label: 'Releases', count: pack.releases.length }, { key: 'break-glass', label: 'Break-glass', count: pack.breakGlass.length },
          { key: 'decisions', label: 'Decisions', count: Number(pack.summary.decisions || 0) }, { key: 'models', label: 'Models', count: pack.inventory.length }, { key: 'alerts', label: 'Alerts', count: pack.alerts.length }]} />
        <div className="mt-4">
        {tab === 'changes' && <Table head={['Item', 'Reason', 'Requested by', 'Decided by', 'Status']} empty={pack.changes.length ? undefined : none('changes')}>
          {pack.changes.map((c: any) => <tr key={c.id}><Td><Two a={c.item} b={kindWord(c.kind)} /></Td><Td><Two a={c.reason} b={c.evidence} /></Td>
            <Td><Two a={c.requester} b={fmtTime(c.raised)} className="max-w-[220px]" /></Td><Td>{c.approver ? <Two a={c.approver} b={[fmtTime(c.decided), c.selfApproved && 'own request', c.decisionNote].filter(Boolean).join(' · ')} className="max-w-[220px]" /> : '—'}</Td>
            <Td><StatusPill status={c.status} /></Td></tr>)}
        </Table>}
        {tab === 'releases' && <>
          <Table head={['Release', 'Status', 'Environments', 'Created by', 'Created']} empty={pack.releases.length ? undefined : none('releases')}>
            {pack.releases.map((r: any, i: number) => <tr key={i}><Td><Two a={r.name} b={r.description} className="max-w-[320px]" /></Td><Td>{kindWord(String(r.status || '').toLowerCase())}</Td><Td>{r.environments || '—'}</Td><Td>{r.by || '—'}</Td><Td>{fmtTime(r.created)}</Td></tr>)}
          </Table>
          <h2 className="mt-8 mb-3 text-[16px] text-[#161616]">Moves and rollbacks</h2>
          <Table head={['What happened', 'By', 'When']} empty={pack.releaseEvents.length ? undefined : none('moves')}>
            {pack.releaseEvents.map((e: any, i: number) => <tr key={i}><Td><Two a={e.what} b={eventText(e.detail)} className={`max-w-[560px] ${e.rollback ? 'text-[#8a3800]' : ''}`} /></Td><Td>{e.by || '—'}</Td><Td>{fmtTime(e.at)}</Td></tr>)}
          </Table>
        </>}
        {tab === 'break-glass' && <Table head={['Who', 'Reason', 'Requested', 'Started', 'Ended', right('Actions')]} empty={pack.breakGlass.length ? undefined : none('break-glass sessions')}>
          {pack.breakGlass.map((x: any) => <tr key={x.id}><Td><Two a={x.who} b={x.confirmedBy ? `confirmed by ${x.confirmedBy}` : ''} className="max-w-[240px]" /></Td><Td><Two a={x.reason} b={x.ticket} /></Td><Td>{fmtTime(x.requested)}</Td><Td>{fmtTime(x.started)}</Td><Td>{fmtTime(x.ended)}</Td><Td className="text-right">{x.actions}</Td></tr>)}
        </Table>}
        {tab === 'decisions' && <Table head={['Product', 'Outcome', right('Decisions'), right('Share'), right('Average ms')]} empty={pack.decisions.length ? undefined : none('decisions')}>
          {pack.decisions.flatMap((p: any) => p.outcomes.map((o: any, i: number) => <tr key={p.product + o.outcome}><Td className={i ? 'text-[#6f6f6f]' : ''}>{p.product}</Td><Td>{o.outcome}</Td><Td className="text-right">{n0(o.n)}</Td><Td className="text-right">{p.total ? `${((o.n / p.total) * 100).toFixed(1)}%` : ''}</Td><Td className="text-right">{i ? '' : n0(p.avgMs)}</Td></tr>))}
        </Table>}
        {tab === 'models' && <Table head={['Model', 'Validation', right('Live version'), 'Metrics', 'Validation report']} empty={pack.inventory.length ? undefined : <Empty>No models or scorecards in this project</Empty>}>
          {pack.inventory.map((m: any) => <tr key={m.id}><Td><Two a={m.name} b={[kindWord(String(m.type || '').toLowerCase()), m.owner].filter(Boolean).join(' · ')} /></Td>
            <Td>{m.liveVersion != null ? <Two a={m.validation} /> : <Tag tone="orange">{m.validation}</Tag>}</Td><Td className="text-right">{m.liveVersion ?? '—'}</Td><Td><Two a={m.metrics} className="max-w-[200px]" /></Td>
            <Td><div className="flex gap-1">
              <button type="button" aria-label={`Validation report of ${m.name}, PDF`} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={!!busy} onClick={() => dl(`v-${m.id}`, `/platform/evidence/models/${m.kind}/${m.id}?${qs}&format=pdf`, `model-validation-${m.slug}.pdf`)}>{busy === `v-${m.id}` ? 'Preparing' : 'PDF'}</button>
              <button type="button" aria-label={`Validation report of ${m.name}, XLSX`} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={!!busy} onClick={() => dl(`x-${m.id}`, `/platform/evidence/models/${m.kind}/${m.id}?${qs}&format=xlsx`, `model-validation-${m.slug}.xlsx`)}>{busy === `x-${m.id}` ? 'Preparing' : 'XLSX'}</button>
            </div></Td></tr>)}
        </Table>}
        {tab === 'alerts' && <Table head={['Alert', 'Status', right('Value'), right('Alert at'), 'Raised', 'Resolved']} empty={pack.alerts.length ? undefined : none('alerts')}>
          {pack.alerts.map((a: any, i: number) => <tr key={i}><Td><Two a={a.alert} b={a.message} className="max-w-[360px]" /></Td><Td>{a.status === 'FIRING' ? <Tag tone="red">Firing</Tag> : <Tag tone="green">Resolved</Tag>}</Td><Td className="text-right">{a.value}</Td><Td className="text-right">{a.threshold}</Td><Td>{fmtTime(a.at)}</Td><Td>{fmtTime(a.resolved)}</Td></tr>)}
        </Table>}
        </div>
        {said && <div className="mt-6 max-w-[760px] text-[13px] text-[#525252]">{said}</div>}
      </>}
    </div>
  );
}
