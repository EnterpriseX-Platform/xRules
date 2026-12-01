'use client';
import { appLocale } from '@/lib/locale';
import { lastTopic } from '@/lib/carry';
// How decisions are going: live decisions of one topic against a baseline (an earlier period, or what the
// test cases / latest backtest expect). Volume, approval rate, average limit, reason codes, score distribution
// with PSI, CSI per key input field, and bad rate against expected once outcomes come back.
// Every number comes from hourly rollups on the server, so the page reads a few hundred rows at most.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, Btn, Panel, Input, Notice, pct, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { DateTimeField } from '@/components/ui/DateTimeField';

const RANGES: [string, string, number][] = [['24h', 'Last 24 hours', 24], ['7d', 'Last 7 days', 168], ['30d', 'Last 30 days', 720]];
const BASELINES = [
  { value: 'previous', label: 'The period before' },
  { value: 'custom', label: 'A period I choose' },
  { value: 'expected', label: 'Expected (test cases or backtest)' },
];
const n0 = (v: any) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 }));
const p1 = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);
const pts = (a: number | null | undefined, b: number | null | undefined) => (a == null || b == null ? '—' : `${a >= b ? '+' : '−'}${Math.abs((a - b) * 100).toFixed(1)} pts`);
const rel = (a: number | null | undefined, b: number | null | undefined) => (a == null || !b ? '—' : `${a >= b ? '+' : '−'}${Math.abs(((a - b) / b) * 100).toFixed(1)}%`);
const local = (d: Date) => new Date(+d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
const fmtHour = (s: string) => new Date(s).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const psiWord = (v: number | null) => (v === null ? 'No baseline' : v < 0.1 ? 'Stable' : v <= 0.25 ? 'Watch' : 'Shifted');
const psiTone = (v: number | null): any => (v === null ? 'gray' : v < 0.1 ? 'green' : v <= 0.25 ? 'orange' : 'red');

export default function DecisionsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const sp = useSearchParams();
  const qc = useQueryClient();
  const { data: topics } = useQuery({ queryKey: ['dm-topics', projectId], queryFn: () => api.get<any[]>(`/platform/monitor/live/topics?project_id=${projectId}`) });
  const [topic, setTopic] = useState(sp?.get('topic') || '');
  // arriving from the menu: the product last opened in this project, when it has live decisions
  useEffect(() => { if (!topic && (topics as any[] | undefined)?.some((t: any) => t.id === lastTopic(projectId))) setTopic(lastTopic(projectId)); }, [topics]);
  useEffect(() => { if (!topic && topics?.length) setTopic(topics[0].id); }, [topics, topic]);
  const fromQ = sp?.get('from'), toQ = sp?.get('to');
  const [range, setRange] = useState<string>(fromQ && toQ ? 'custom' : '24h');
  const [custom, setCustom] = useState({ from: fromQ ? local(new Date(fromQ)) : local(new Date(Date.now() - 864e5)), to: toQ ? local(new Date(toQ)) : local(new Date()) });
  const [baseline, setBaseline] = useState(sp?.get('baseline') || 'previous');
  const bf = sp?.get('base_from'), bt = sp?.get('base_to');
  const [base, setBase] = useState({ from: local(bf ? new Date(bf) : new Date(Date.now() - 14 * 864e5)), to: local(bt ? new Date(bt) : new Date(Date.now() - 7 * 864e5)) });
  const [tick, setTick] = useState(0);
  const win = useMemo(() => {
    if (range === 'custom') return { from: new Date(custom.from).toISOString(), to: new Date(custom.to).toISOString() };
    const h = RANGES.find(r => r[0] === range)![2]; const to = new Date();
    return { from: new Date(+to - h * 3600_000).toISOString(), to: to.toISOString() };
  }, [range, custom, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const qs = new URLSearchParams({ topic, from: win.from, to: win.to, baseline, ...(baseline === 'custom' ? { base_from: new Date(base.from).toISOString(), base_to: new Date(base.to).toISOString() } : {}) });
  const { data: d, error } = useQuery({ queryKey: ['dm-live', qs.toString()], queryFn: () => api.get<any>(`/platform/monitor/live?${qs}`), enabled: !!topic, placeholderData: p => p });
  const [field, setField] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const { data: old } = useQuery({ queryKey: ['mon-dec', projectId], queryFn: () => api.get<any>(`/platform/monitor/decisions?project_id=${projectId}&hours=168`) });

  const t = topics?.find(x => x.id === topic);
  const exploreHref = d ? `/p/${projectId}/monitor/explore?from=${encodeURIComponent(win.from)}&to=${encodeURIComponent(win.to)}&f=${encodeURIComponent(JSON.stringify({ topic: [d.topic.name] }))}` : '#';
  return (
    <div className="page-pad max-w-[1200px]">
      <PageHead title="Live decisions" actions={<Btn kind="secondary" onClick={() => { api.post('/platform/monitor/live/rollup').catch(() => {}).then(() => { setTick(x => x + 1); qc.invalidateQueries({ queryKey: ['dm-topics', projectId] }); }); }}>Refresh</Btn>} />
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)] gap-4 mb-3">
        <label className="block text-[12px] text-[#525252]">Product<div className="mt-1.5">
          <Dropdown value={topic} onChange={setTopic} placeholder="Choose a topic" options={(topics || []).map(x => ({ value: x.id, label: x.product ? `${x.product} · ${x.name}` : x.name, hint: x.decisions30d ? `${n0(x.decisions30d)} in 30 days` : 'no live decisions' }))} /></div></label>
        <label className="block text-[12px] text-[#525252]">Period<div className="mt-1.5">
          <Dropdown value={range} onChange={setRange} options={[...RANGES.map(r => ({ value: r[0], label: r[1] })), { value: 'custom', label: 'From … to …' }]} /></div></label>
        <label className="block text-[12px] text-[#525252]">Compare with<div className="mt-1.5">
          <Dropdown value={baseline} onChange={setBaseline} options={BASELINES} /></div></label>
      </div>
      {(range === 'custom' || baseline === 'custom') && (
        <div className="flex flex-wrap gap-6 mb-3">
          {range === 'custom' && <div className="flex gap-2 items-end"><span className="text-[12px] text-[#525252] w-12 pb-3">Period</span>
            <div className="w-48"><DateTimeField value={custom.from} onChange={v => setCustom(c => ({ ...c, from: v }))} placeholder="" /></div><span className="pb-3">to</span>
            <div className="w-48"><DateTimeField value={custom.to} onChange={v => setCustom(c => ({ ...c, to: v }))} placeholder="" /></div></div>}
          {baseline === 'custom' && <div className="flex gap-2 items-end"><span className="text-[12px] text-[#525252] w-16 pb-3">Baseline</span>
            <div className="w-48"><DateTimeField value={base.from} onChange={v => setBase(c => ({ ...c, from: v }))} placeholder="" /></div><span className="pb-3">to</span>
            <div className="w-48"><DateTimeField value={base.to} onChange={v => setBase(c => ({ ...c, to: v }))} placeholder="" /></div></div>}
        </div>)}
      {error && <Notice kind="error">{String((error as any).message || error)}</Notice>}
      {topics && !topics.length && <div className="bg-white border border-[#e0e0e0] px-4 py-6 text-[14px] text-[#525252]">No products in this project</div>}
      {d && (<>
        <div className="text-[14px] text-[#525252] mb-6">
          {fmtTime(d.window.from)} to {fmtTime(d.window.to)} · compared with {d.baseline ? (d.baseline.from ? `${fmtTime(d.baseline.from)} to ${fmtTime(d.baseline.to)}` : d.baseline.label.toLowerCase()) : 'nothing yet'}
          {' · '}<Link href={exploreHref} className="text-[#0f62fe]">See these decisions</Link>
        </div>

        <Table head={['Measure', 'This period', d.baseline?.label || 'Baseline', 'Change']}>
          <tr><Td>Decisions</Td><Td className="tabular-nums">{n0(d.current.n)}</Td><Td className="tabular-nums">{n0(d.baseline?.n)}</Td><Td className="tabular-nums">{d.baseline?.from ? rel(d.current.n, d.baseline.n) : '—'}</Td></tr>
          <tr><Td>Approval rate</Td><Td className="tabular-nums">{p1(d.current.approvalRate)}</Td><Td className="tabular-nums">{p1(d.baseline?.approvalRate)}</Td><Td className="tabular-nums">{pts(d.current.approvalRate, d.baseline?.approvalRate)}</Td></tr>
          <tr><Td>Average limit{d.profile.limitField ? <span className="text-[#525252]"> ({d.profile.limitField})</span> : null}</Td><Td className="tabular-nums">{n0(d.current.avgLimit)}</Td><Td className="tabular-nums">{n0(d.baseline?.avgLimit)}</Td><Td className="tabular-nums">{rel(d.current.avgLimit, d.baseline?.avgLimit)}</Td></tr>
          <tr><Td>Errors</Td><Td className="tabular-nums">{n0(d.current.errors)} ({pct(d.current.errors, d.current.n)}%)</Td><Td className="tabular-nums">{d.baseline ? `${n0(d.baseline.errors)} (${pct(d.baseline.errors, d.baseline.n)}%)` : '—'}</Td><Td /></tr>
          <tr><Td>Score PSI{d.score.field ? <span className="text-[#525252]"> ({d.score.field})</span> : null}</Td><Td className="tabular-nums">{d.score.psi === null ? '—' : d.score.psi.toFixed(3)}</Td><Td /><Td><Tag tone={psiTone(d.score.psi)}>{psiWord(d.score.psi)}</Tag></Td></tr>
        </Table>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-6">
          <Panel title="Decisions per hour"><HourBars rows={d.series} /></Panel>
          <Panel title="Approval rate per hour"><RateLine rows={d.series} base={d.baseline?.approvalRate ?? null} /></Panel>
        </div>

        <h2 className="text-[20px] mt-8 mb-1">Score distribution{d.score.field ? ` · ${d.score.field}` : ''}</h2>
        <div className="text-[14px] mb-3">PSI {d.score.psi === null ? '—' : d.score.psi.toFixed(3)} · {psiWord(d.score.psi)}</div>
        {d.score.field ? <Dist rows={d.score.rows} hasBase={!!d.baseline} /> : <Notice kind="info">Choose the score word in Monitoring settings</Notice>}

        <h2 className="text-[20px] mt-8 mb-3">Input fields (CSI)</h2>
        <Table head={['Field', 'CSI', 'Reading', 'Largest change']} empty={!d.fields.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No input fields watched</div> : undefined}>
          {d.fields.map((f: any) => { const big = [...f.rows].filter((r: any) => r.baseShare !== null).sort((a: any, b: any) => Math.abs(b.curShare - b.baseShare) - Math.abs(a.curShare - a.baseShare))[0]; return (
            <tr key={f.field} className="cursor-pointer hover:bg-[#f4f4f4]" onClick={() => setField(field === f.field ? null : f.field)}>
              <Td><span className="text-[#0f62fe]">{f.field}</span></Td><Td className="tabular-nums">{f.csi === null ? '—' : f.csi.toFixed(3)}</Td><Td><Tag tone={psiTone(f.csi)}>{psiWord(f.csi)}</Tag></Td>
              <Td className="text-[13px]">{big ? `${big.label}: ${p1(big.baseShare)} → ${p1(big.curShare)}` : '—'}</Td></tr>); })}
        </Table>
        {field && d.fields.find((f: any) => f.field === field) && <div className="mt-3"><Panel title={field} actions={<button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setField(null)}>Close</button>}>
          <Dist rows={d.fields.find((f: any) => f.field === field).rows} hasBase={!!d.baseline} /></Panel></div>}

        <h2 className="text-[20px] mt-8 mb-3">Reason codes</h2>
        <Table head={['Reason code', 'This period', 'Share', d.baseline ? 'Baseline share' : '', d.baseline ? 'Change' : '']} empty={!d.reasons.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No decisions in this period</div> : undefined}>
          {d.reasons.slice(0, 25).map((r: any) => <tr key={r.key}><Td>{r.label}</Td><Td className="tabular-nums">{n0(r.cur)}</Td><Td className="tabular-nums">{p1(r.curShare)}</Td><Td className="tabular-nums">{d.baseline ? p1(r.baseShare) : ''}</Td><Td className="tabular-nums">{d.baseline ? pts(r.curShare, r.baseShare) : ''}</Td></tr>)}
        </Table>

        <h2 className="text-[20px] mt-8 mb-1">Outcomes</h2>
        <div className="text-[14px] mb-3">{d.outcomes.received ? <>Bad rate {p1(d.outcomes.badRate)} on {n0(d.outcomes.received)} outcomes · expected {p1(d.outcomes.expected)}{d.outcomes.expected !== null && d.outcomes.badRate !== null ? ` · ${pts(d.outcomes.badRate, d.outcomes.expected)}` : ''}</> : <>No outcomes yet for decisions in this period</>}</div>
        <Table head={['Score band', 'Decisions', 'Outcomes', 'Bad', 'Bad rate', 'Expected', 'Gap']}>
          {d.outcomes.rows.map((r: any) => <tr key={r.bin}><Td>{r.label}</Td><Td className="tabular-nums">{n0(r.decisions)}</Td><Td className="tabular-nums">{n0(r.received)}</Td><Td className="tabular-nums">{n0(r.bad)}</Td><Td className="tabular-nums">{p1(r.badRate)}</Td><Td className="tabular-nums">{p1(r.expected)}</Td>
            <Td className="tabular-nums">{r.badRate !== null && r.expected !== null ? `${pts(r.badRate, r.expected)}${r.badRate - r.expected > 0.02 ? ' · worse' : ''}` : '—'}</Td></tr>)}
        </Table>

        <div className="mt-8"><button className="h-10 px-0 text-[16px] text-[#161616] hover:underline" onClick={() => setSettings(!settings)}>{settings ? '▾' : '▸'} Monitoring settings for {t?.product || d.topic.name}</button>
          {settings && <Settings key={d.topic.id} d={d} onSaved={() => qc.invalidateQueries({ queryKey: ['dm-live'] })} />}</div>
      </>)}

      {old && (<>
        <h2 className="text-[20px] mt-10 mb-3">All decision flows · 7 days</h2>
        <Table head={['Product', 'Decisions', 'Failed', 'Average time']} empty={!old.byProduct?.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No decisions in these 7 days</div> : undefined}>
          {(old.byProduct || []).map((a: any) => <tr key={a.product || '-'}><Td>{a.product || 'Not tied to a product'}</Td><Td>{a.n.toLocaleString()}</Td><Td>{a.failed} ({pct(a.failed, a.n)}%)</Td><Td>{a.avg_ms ?? '—'} ms</Td></tr>)}
        </Table>
      </>)}
    </div>
  );
}

/** Two bars per bin, this period above the baseline; the share is written beside each bar, so colour is never the only signal. */
function Dist({ rows, hasBase }: { rows: any[]; hasBase: boolean }) {
  const max = Math.max(0.0001, ...rows.map(r => Math.max(r.curShare || 0, r.baseShare || 0)));
  return (
    <div className="bg-white border border-[#e0e0e0]">
      <div className="grid grid-cols-[160px_minmax(0,1fr)_90px] px-4 h-10 items-center text-[12px] font-semibold text-[#525252] bg-[#e0e0e0]"><span>Band</span><span>Share of decisions {hasBase && <span className="font-normal">· upper bar this period, lower bar (outlined) baseline</span>}</span><span className="text-right">Change</span></div>
      {rows.map(r => (
        <div key={r.key} className="grid grid-cols-[160px_minmax(0,1fr)_90px] px-4 py-2 border-t border-[#e0e0e0] items-center text-[13px]">
          <span className="truncate pr-2">{r.label}</span>
          <div className="space-y-1">
            <div className="flex items-center gap-2"><span className="w-12 text-[11px] text-[#525252]">Now</span><div className="h-3 bg-[#0f62fe]" style={{ width: `${((r.curShare || 0) / max) * 70}%` }} /><span className="tabular-nums">{p1(r.curShare)}</span></div>
            {hasBase && <div className="flex items-center gap-2"><span className="w-12 text-[11px] text-[#525252]">Baseline</span><div className="h-3 border border-[#525252] bg-[repeating-linear-gradient(45deg,#e0e0e0_0,#e0e0e0_2px,#fff_2px,#fff_5px)]" style={{ width: `${((r.baseShare || 0) / max) * 70}%` }} /><span className="tabular-nums text-[#525252]">{p1(r.baseShare)}</span></div>}
          </div>
          <span className="text-right tabular-nums">{hasBase ? pts(r.curShare, r.baseShare) : ''}</span>
        </div>))}
    </div>
  );
}

const W = 520, H = 160, L = 44, B = 22;
function axisHours(rows: any[]) { const step = Math.max(1, Math.ceil(rows.length / 6)); return rows.map((r, i) => ({ i, label: i % step === 0 ? fmtHour(r.hour) : '' })); }
function HourBars({ rows }: { rows: any[] }) {
  if (!rows.length) return <div className="text-[14px] text-[#525252] py-6">No decisions in this period</div>;
  const max = Math.max(1, ...rows.map(r => r.n)); const bw = (W - L) / rows.length;
  return (
    <svg viewBox={`0 0 ${W} ${H + B}`} className="w-full" role="img" aria-label="Decisions per hour">
      {[0, 0.5, 1].map(f => <g key={f}><line x1={L} x2={W} y1={H - f * (H - 10)} y2={H - f * (H - 10)} stroke="#e0e0e0" /><text x={L - 6} y={H - f * (H - 10) + 4} textAnchor="end" fontSize="11" fill="#525252">{n0(max * f)}</text></g>)}
      {rows.map((r, i) => <rect key={r.hour} x={L + i * bw + 1} y={H - (r.n / max) * (H - 10)} width={Math.max(1, bw - 2)} height={(r.n / max) * (H - 10)} fill="#0f62fe"><title>{`${fmtHour(r.hour)}: ${n0(r.n)} decisions`}</title></rect>)}
      {axisHours(rows).map(a => a.label && <text key={a.i} x={L + a.i * bw} y={H + 15} fontSize="11" fill="#525252">{a.label}</text>)}
    </svg>
  );
}
function RateLine({ rows, base }: { rows: any[]; base: number | null }) {
  const pts_ = rows.filter(r => r.approvalRate !== null);
  if (!pts_.length) return <div className="text-[14px] text-[#525252] py-6">No decisions in this period</div>;
  const bw = (W - L) / Math.max(1, rows.length); const y = (v: number) => H - v * (H - 10);
  const path = rows.map((r, i) => r.approvalRate === null ? null : `${L + i * bw + bw / 2},${y(r.approvalRate)}`).filter(Boolean).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H + B}`} className="w-full" role="img" aria-label="Approval rate per hour">
      {[0, 0.5, 1].map(f => <g key={f}><line x1={L} x2={W} y1={y(f)} y2={y(f)} stroke="#e0e0e0" /><text x={L - 6} y={y(f) + 4} textAnchor="end" fontSize="11" fill="#525252">{f * 100}%</text></g>)}
      {base !== null && <g><line x1={L} x2={W} y1={y(base)} y2={y(base)} stroke="#525252" strokeDasharray="5 4" /><text x={W - 4} y={y(base) - 4} textAnchor="end" fontSize="11" fill="#525252">Baseline {p1(base)}</text></g>}
      <polyline points={path} fill="none" stroke="#0f62fe" strokeWidth="2" />
      {rows.map((r, i) => r.approvalRate !== null && <circle key={r.hour} cx={L + i * bw + bw / 2} cy={y(r.approvalRate)} r="2.5" fill="#0f62fe"><title>{`${fmtHour(r.hour)}: ${p1(r.approvalRate)} of ${n0(r.n)}`}</title></circle>)}
      {axisHours(rows).map(a => a.label && <text key={a.i} x={L + a.i * bw} y={H + 15} fontSize="11" fill="#525252">{a.label}</text>)}
    </svg>
  );
}

function Settings({ d, onSaved }: { d: any; onSaved: () => void }) {
  const p = d.profile;
  const [score, setScore] = useState(p.scoreField || ''); const [limit, setLimit] = useState(p.limitField || '');
  const [approve, setApprove] = useState((p.approveOutcomes || []).join(', '));
  const [keys, setKeys] = useState((p.keyFields || []).join('\n'));
  const [exp, setExp] = useState<Record<string, string>>(Object.fromEntries(Object.entries(p.expectedBad?.byBand || {}).map(([k, v]: any) => [k, String(Math.round(v * 1000) / 10)])));
  const [msg, setMsg] = useState<string | null>(null);
  const save = useMutation({ mutationFn: () => api.put<any>(`/platform/monitor/live/${d.topic.id}/settings`, {
      scoreField: score, limitField: limit, approveOutcomes: approve.split(',').map((s: string) => s.trim()).filter(Boolean),
      keyFields: keys.split('\n').map((s: string) => s.trim()).filter(Boolean),
      expectedBad: { byBand: Object.fromEntries(Object.entries(exp).filter(([, v]) => v !== '' && !isNaN(Number(v))).map(([k, v]) => [k, Number(v) / 100])) } }),
    onSuccess: (r: any) => { setMsg(r.recounting ? 'Saved. Counting the last 30 days again; refresh in a minute.' : 'Saved'); onSaved(); }, onError: (e: any) => setMsg(e.message) });
  const take = useMutation({ mutationFn: (source: string) => api.post<any>(`/platform/monitor/live/${d.topic.id}/expected`, { source }),
    onSuccess: (r: any) => { setMsg(`Expected distribution taken from ${r.source === 'backtest' ? `backtest "${r.name}"` : 'the test cases'} (${r.n} decisions)`); onSaved(); }, onError: (e: any) => setMsg(e.message) });
  return (
    <div className="bg-white border border-[#e0e0e0] p-4 mt-2 space-y-4 max-w-[900px]">
      {msg && <Notice kind="info">{msg}</Notice>}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Input id="dm-score" label="Score word (answer)" mono value={score} onChange={setScore} />
        <Input id="dm-limit" label="Limit word (answer)" mono value={limit} onChange={setLimit} />
        <Input id="dm-appr" label="Outcomes that count as approved" value={approve} onChange={setApprove} />
      </div>
      <div><label htmlFor="dm-keys" className="block text-[12px] text-[#525252] mb-1.5">Input fields to watch (one per line)</label>
        <textarea id="dm-keys" rows={6} className="input w-full font-mono text-[13px] !h-auto py-2" value={keys} onChange={e => setKeys(e.target.value)} /></div>
      <div><div className="text-[12px] text-[#525252] mb-1.5">Expected bad rate by score band (%)</div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {d.outcomes.rows.filter((r: any) => !['missing', 'other'].includes(r.bin)).map((r: any) => <Input key={r.bin} id={`dm-e-${r.bin}`} label={r.label} value={exp[r.bin] ?? ''} onChange={(v: string) => setExp(x => ({ ...x, [r.bin]: v }))} />)}
        </div></div>
      <div className="flex flex-wrap gap-2 items-center">
        <Btn onClick={() => save.mutate()} disabled={save.isPending}>Save</Btn>
        <Btn kind="secondary" onClick={() => take.mutate('tests')} disabled={take.isPending}>Expected from test cases</Btn>
        <Btn kind="secondary" onClick={() => take.mutate('backtest')} disabled={take.isPending}>Expected from latest backtest</Btn>
        {p.expected && <span className="text-[13px] text-[#525252]">Expected now: {p.expected.source === 'backtest' ? `backtest "${p.expected.name}"` : 'test cases'}, {p.expected.n} decisions, {fmtTime(p.expected.at)}</span>}
      </div>
    </div>
  );
}
