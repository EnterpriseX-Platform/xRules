'use client';
// Live decisions: one product against a baseline (an earlier period, or what the test cases or latest backtest expect).
// First the measures; then what moved most, on the right, and the distribution of the one chosen, on the left. Outcomes and
// the seven days of all flows are tabs. What is chosen lives in the address (lib/monitor: readLive).
// Every number comes from hourly rollups on the server, so the page reads a few hundred rows at most.
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { appLocale } from '@/lib/locale';
import { lastTopic } from '@/lib/carry';
import { toastChanged } from '@/lib/listRemove';
import { pageBase } from '@/lib/project-switch';
import { useCan } from '@/lib/perms';
import { liveQuery, movedMost, psiWord, readLive, tracesHref, type LiveView, type Moved } from '@/lib/monitor';
import { PageHead, Table, Td, Tag, Btn, Panel, Input, Modal, Notice, TextArea, pct, fmtTime } from '@/components/pipeline/ui';
import { WorkArea } from '@/components/ui/frame';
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
const local = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? '' : new Date(+d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
const fmtHour = (s: string) => new Date(s).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const TONE = { 'No baseline': 'gray', Stable: 'green', Watch: 'orange', Shifted: 'red' } as const;
const Reading = ({ v }: { v: number | null }) => <Tag tone={TONE[psiWord(v)]}>{psiWord(v)}</Tag>;

export default function DecisionsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const sp = useSearchParams(); const router = useRouter(); const qc = useQueryClient(); const base = pageBase(projectId);
  const query = sp?.toString() || ''; const v = useMemo(() => readLive(new URLSearchParams(query)), [query]);
  const go = (patch: Partial<LiveView>) => router.replace(`${base}/monitor/decisions?${liveQuery({ ...v, topic, ...patch })}`, { scroll: false });
  const { data: topics } = useQuery({ queryKey: ['dm-topics', projectId], queryFn: () => api.get<any[]>(`/platform/monitor/live/topics?project_id=${projectId}`) });
  // arriving from the menu: the product last opened in this project, when it has live decisions
  const topic: string = v.topic || topics?.find(t => t.id === lastTopic(projectId))?.id || topics?.[0]?.id || '';
  const [tick, setTick] = useState(0); const [settings, setSettings] = useState(false);
  const win = useMemo(() => {
    if (v.range === 'custom') return { from: v.from, to: v.to };
    const to = new Date(); return { from: new Date(+to - RANGES.find(r => r[0] === v.range)![2] * 3600_000).toISOString(), to: to.toISOString() };
  }, [v.range, v.from, v.to, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const against = v.baseline === 'custom' && v.baseFrom && v.baseTo ? { base_from: v.baseFrom, base_to: v.baseTo } : null;
  const qs = new URLSearchParams({ topic, from: win.from, to: win.to, baseline: v.baseline === 'custom' && !against ? 'previous' : v.baseline, ...(against || {}) }).toString();
  const { data: d, error } = useQuery({ queryKey: ['dm-live', qs], queryFn: () => api.get<any>(`/platform/monitor/live?${qs}`), enabled: !!topic && v.tab !== 'flows', placeholderData: p => p });
  const { data: flows } = useQuery({ queryKey: ['mon-dec', projectId], queryFn: () => api.get<any>(`/platform/monitor/decisions?project_id=${projectId}&hours=168`), enabled: v.tab === 'flows' });
  const refresh = useMutation({ mutationFn: () => api.post('/platform/monitor/live/rollup').catch(() => null), onSuccess: () => { setTick(x => x + 1); qc.invalidateQueries({ queryKey: ['dm-topics', projectId] }); } });

  // the settings belong to the product: the server asks for the right to change it
  const can = useCan({ projectId: projectId?.startsWith('_') ? undefined : projectId });
  const maySet = !!d && can('products', 'edit', { projectId: d.topic.projectId || undefined, product: d.topic.product, topicId: d.topic.id });
  const moved: Moved[] = d ? movedMost(d) : []; const chosen = moved.find(m => m.key === v.item) || moved[0];
  const pickRange = (r: string) => go(r === 'custom' ? { range: r, from: win.from, to: win.to } : { range: r, from: '', to: '' });
  const pickBase = (b: string) => { const len = +new Date(win.to) - +new Date(win.from); go(b === 'custom' ? { baseline: b, baseFrom: new Date(+new Date(win.from) - len).toISOString(), baseTo: win.from } : { baseline: b, baseFrom: '', baseTo: '' }); };
  // an emptied date keeps the one before it
  const time = (label: string, value: string, set: (iso: string) => void) => <div className="w-48"><DateTimeField id={`dm-${label}`} value={local(value)} onChange={x => x && set(new Date(x).toISOString())} placeholder="" /></div>;
  const line = 'px-4 py-4 flex flex-wrap items-center gap-4 text-[14px] text-[#525252] bg-white';
  return (
    <div className="page-pad">
      <PageHead title="Live decisions" tab={v.tab} onTab={tab => go({ tab })} tabs={[{ key: 'now', label: 'Compared' }, { key: 'outcomes', label: 'Outcomes' }, { key: 'flows', label: 'All decisions, 7 days' }]}
        actions={d && v.tab !== 'flows' && <Link href={tracesHref(base, { ...win, topic: d.topic.name })} className="h-10 px-4 flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">See these decisions</Link>}
        more={[{ label: 'Refresh', onClick: () => refresh.mutate(), disabled: refresh.isPending }, { label: 'Monitoring settings', onClick: () => setSettings(true), hidden: !maySet || v.tab === 'flows' }]} />
      {v.tab === 'flows' ? (
        <Table head={['Product', { label: 'Decisions', right: true }, { label: 'Failed', right: true }, { label: 'Average time', right: true }]} empty={flows && !flows.byProduct?.length ? <div className={line}>No decisions in these 7 days</div> : flows ? null : <></>}>
          {(flows?.byProduct || []).map((a: any) => <tr key={a.product || '-'}><Td>{a.product || 'Not tied to a product'}</Td><Td className="text-right">{a.n.toLocaleString()}</Td><Td className="text-right">{a.failed} ({pct(a.failed, a.n)}%)</Td><Td className="text-right">{a.avg_ms ?? '—'} ms</Td></tr>)}
        </Table>
      ) : topics && !topics.length ? <div className={line}>No products in this project<Btn kind="ghost" onClick={() => router.push(base ? `${base}/topics` : '/projects')}>{base ? 'Open products' : 'Open projects'}</Btn></div> : <>
        <div className="flex flex-wrap items-center gap-2 mb-2 text-[14px]">
          <label htmlFor="dm-topic" className="sr-only">Product</label><div className="flex-1 min-w-[240px] max-w-[440px]">
            <Dropdown id="dm-topic" value={topic} onChange={t => go({ topic: t, item: '' })} placeholder="Choose a product" options={(topics || []).map(x => ({ value: x.id, label: x.product ? `${x.product} · ${x.name}` : x.name, hint: x.decisions30d ? `${n0(x.decisions30d)} in 30 days` : 'no live decisions' }))} /></div>
          <label htmlFor="dm-range" className="sr-only">Period</label><div className="w-44"><Dropdown id="dm-range" value={v.range} onChange={pickRange} options={[...RANGES.map(r => ({ value: r[0], label: r[1] })), { value: 'custom', label: 'From … to …' }]} /></div>
          <label htmlFor="dm-base" className="px-1 text-[#525252]">compared with</label><div className="w-72"><Dropdown id="dm-base" value={v.baseline} onChange={pickBase} options={BASELINES} /></div>
        </div>
        {(v.range === 'custom' || v.baseline === 'custom') && (
          <div className="flex flex-wrap gap-x-6 gap-y-2 mb-2 text-[14px]">
            {v.range === 'custom' && <div className="flex gap-2 items-center"><label htmlFor="dm-from">Period</label>{time('from', v.from, from => go({ from }))}<label htmlFor="dm-to">to</label>{time('to', v.to, to => go({ to }))}</div>}
            {v.baseline === 'custom' && <div className="flex gap-2 items-center"><label htmlFor="dm-bfrom">Baseline</label>{time('bfrom', v.baseFrom || win.from, baseFrom => go({ baseFrom }))}<label htmlFor="dm-bto">to</label>{time('bto', v.baseTo || win.to, baseTo => go({ baseTo }))}</div>}
          </div>)}
        {error && <div className="mb-2"><Notice kind="error">{String((error as any).message || error)}</Notice></div>}
        {d && v.tab === 'now' && <>
          <Measures d={d} />
          <div className="mt-4"><WorkArea width={400} closable="live-moved" asideTitle="Moved most" asideFlush aside={
            <ul>{moved.map(m => (
              <li key={m.key} className="border-b border-[#e0e0e0]"><button type="button" aria-current={m.key === chosen?.key ? 'true' : undefined} onClick={() => go({ item: m.key })} className={`w-full px-4 py-2 text-left text-[14px] ${m.key === chosen?.key ? 'bg-[#e0e0e0]' : 'hover:bg-[#f4f4f4]'}`}>
                <span className="flex items-center justify-between gap-3"><span className="min-w-0 truncate" title={m.name}>{m.name}</span><span className="shrink-0 tabular-nums">{m.kind === 'Reason' ? pts(m.top?.curShare, m.top?.baseShare) : <Reading v={m.index} />}</span></span>
                <span className="block text-[12px] text-[#525252] truncate tabular-nums">{m.kind}{m.index !== null && ` · ${m.kind === 'Score' ? 'PSI' : 'CSI'} ${m.index.toFixed(3)}`}{m.top && ` · ${m.kind === 'Reason' ? '' : `${m.top.label}: `}${p1(m.top.baseShare)} to ${p1(m.top.curShare)}`}</span>
              </button></li>))}
              {!moved.length && <li className="px-4 py-4 text-[14px] text-[#525252]">No score, input field or reason is counted yet</li>}</ul>}>
            <div className="space-y-4">
              {!d.score.field && <Notice><span className="flex flex-wrap items-center justify-between gap-2">The score of this product is not chosen, so it is not compared.{maySet && <button type="button" className="text-[#0f62fe] hover:underline" onClick={() => setSettings(true)}>Choose the score</button>}</span></Notice>}
              {chosen && <Chosen d={d} item={chosen} href={tracesHref(base, { ...win, topic: d.topic.name, item: chosen.key })} onPick={item => go({ item })} />}
              <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4">
                <Panel title={<h2>Decisions over time</h2>}><HourBars rows={d.series} /></Panel>
                <Panel title={<h2>Approval rate over time</h2>}><RateLine rows={d.series} base={d.baseline?.approvalRate ?? null} /></Panel>
              </div>
            </div>
          </WorkArea></div>
        </>}
        {d && v.tab === 'outcomes' && <>
          <div className="text-[14px] mb-2">{d.outcomes.received ? <>Bad rate {p1(d.outcomes.badRate)} on {n0(d.outcomes.received)} outcomes · expected {p1(d.outcomes.expected)}{d.outcomes.expected !== null && d.outcomes.badRate !== null ? ` · ${pts(d.outcomes.badRate, d.outcomes.expected)}` : ''}</> : <>No outcomes yet for decisions in this period</>}</div>
          <Table head={['Score band', ...['Decisions', 'Outcomes', 'Bad', 'Bad rate', 'Expected', 'Gap'].map(label => ({ label, right: true }))]}>
            {d.outcomes.rows.map((r: any) => <tr key={r.bin}><Td>{r.label}</Td>{[n0(r.decisions), n0(r.received), n0(r.bad), p1(r.badRate), p1(r.expected), r.badRate !== null && r.expected !== null ? `${pts(r.badRate, r.expected)}${r.badRate - r.expected > 0.02 ? ' · worse' : ''}` : '—'].map((x, i) => <Td key={i} className="text-right">{x}</Td>)}</tr>)}
          </Table>
        </>}
      </>}
      {settings && d && <Settings key={d.topic.id} d={d} onClose={() => setSettings(false)} onSaved={() => qc.invalidateQueries({ queryKey: ['dm-live'] })} />}
    </div>
  );
}

/** The measures side by side, so the baseline and the change stand right under each figure. */
function Measures({ d }: { d: any }) {
  const c = d.current, b = d.baseline; const right = (label: string) => ({ label, right: true });
  const row = (name: React.ReactNode, cells: React.ReactNode[]) => <tr><Td className="!whitespace-normal">{name}</Td>{cells.map((x, i) => <Td key={i} className="text-right">{x}</Td>)}</tr>;
  return (
    <Table search={false} head={['Period', right('Decisions'), right('Approval rate'), right(`Average limit${d.profile.limitField ? ` (${d.profile.limitField})` : ''}`), right('Errors'), right(`Score PSI${d.score.field ? ` (${d.score.field})` : ''}`)]}>
      {row(`${fmtTime(d.window.from)} to ${fmtTime(d.window.to)}`, [n0(c.n), p1(c.approvalRate), n0(c.avgLimit), `${n0(c.errors)} (${pct(c.errors, c.n)}%)`, d.score.psi === null ? '—' : d.score.psi.toFixed(3)])}
      {row(b ? (b.from ? `${fmtTime(b.from)} to ${fmtTime(b.to)}` : b.label) : 'Nothing to compare with yet', b ? [n0(b.n), p1(b.approvalRate), n0(b.avgLimit), `${n0(b.errors)} (${pct(b.errors, b.n)}%)`, ''] : ['—', '—', '—', '—', ''])}
      {row('Change', [b?.from ? rel(c.n, b.n) : '—', pts(c.approvalRate, b?.approvalRate), rel(c.avgLimit, b?.avgLimit), '', <Reading key="psi" v={d.score.psi} />])}
    </Table>
  );
}

/** What was chosen on the right: the bands of a score or an input field, or all reasons with the chosen one marked. */
function Chosen({ d, item, href, onPick }: { d: any; item: Moved; href: string; onPick: (key: string) => void }) {
  if (item.kind !== 'Reason') return (
    <section><h2 className="text-[16px] mb-2">{item.name}</h2><Dist rows={item.kind === 'Score' ? d.score.rows : d.fields.find((f: any) => `field:${f.field}` === item.key)?.rows || []} hasBase={!!d.baseline} /></section>);
  // the 25 most frequent, and the chosen one when it is a rarer one
  const rows = d.reasons.filter((r: any, i: number) => i < 25 || `reason:${r.key}` === item.key);
  return (
    <section>
      <div className="flex items-baseline justify-between gap-4 mb-2"><h2 className="text-[16px]">Reason codes</h2><Link href={href} className="text-[14px] text-[#0f62fe]">See the decisions with {item.name}</Link></div>
      <Table search={false} head={['Reason', { label: 'Decisions', right: true }, { label: 'Share', right: true }, { label: 'Baseline', right: true }, { label: 'Change', right: true }]}>
        {rows.map((r: any) => { const key = `reason:${r.key}`; return <tr key={r.key} aria-current={key === item.key ? 'true' : undefined}><Td className="!whitespace-normal"><button type="button" className="text-left text-[#0f62fe] hover:underline" onClick={() => onPick(key)}>{r.label}</button></Td><Td className="text-right">{n0(r.cur)}</Td><Td className="text-right">{p1(r.curShare)}</Td><Td className="text-right">{p1(r.baseShare)}</Td><Td className="text-right">{pts(r.curShare, r.baseShare)}</Td></tr>; })}
      </Table>
    </section>
  );
}

/** Two bars per bin, this period above the baseline; the share is written beside each bar, so colour is never the only signal. */
function Dist({ rows, hasBase }: { rows: any[]; hasBase: boolean }) {
  const max = Math.max(0.0001, ...rows.map(r => Math.max(r.curShare || 0, r.baseShare || 0)));
  return (
    <div className="bg-white border border-[#e0e0e0]">
      <div className="grid grid-cols-[160px_minmax(0,1fr)_90px] px-4 h-10 items-center text-[12px] font-semibold text-[#525252] bg-[#f4f4f4]"><span>Band</span><span>Share of decisions {hasBase && <span className="font-normal">· upper bar this period, lower bar (outlined) baseline</span>}</span><span className="text-right">Change</span></div>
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
    <svg viewBox={`0 0 ${W} ${H + B}`} className="w-full" role="img" aria-label="Decisions over time">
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
    <svg viewBox={`0 0 ${W} ${H + B}`} className="w-full" role="img" aria-label="Approval rate over time">
      {[0, 0.5, 1].map(f => <g key={f}><line x1={L} x2={W} y1={y(f)} y2={y(f)} stroke="#e0e0e0" /><text x={L - 6} y={y(f) + 4} textAnchor="end" fontSize="11" fill="#525252">{f * 100}%</text></g>)}
      {base !== null && <g><line x1={L} x2={W} y1={y(base)} y2={y(base)} stroke="#525252" strokeDasharray="5 4" /><text x={W - 4} y={y(base) - 4} textAnchor="end" fontSize="11" fill="#525252">Baseline {p1(base)}</text></g>}
      <polyline points={path} fill="none" stroke="#0f62fe" strokeWidth="2" />
      {rows.map((r, i) => r.approvalRate !== null && <circle key={r.hour} cx={L + i * bw + bw / 2} cy={y(r.approvalRate)} r="2.5" fill="#0f62fe"><title>{`${fmtHour(r.hour)}: ${p1(r.approvalRate)} of ${n0(r.n)}`}</title></circle>)}
      {axisHours(rows).map(a => a.label && <text key={a.i} x={L + a.i * bw} y={H + 15} fontSize="11" fill="#525252">{a.label}</text>)}
    </svg>
  );
}

function Settings({ d, onClose, onSaved }: { d: any; onClose: () => void; onSaved: () => void }) {
  const p = d.profile;
  const [score, setScore] = useState(p.scoreField || ''); const [limit, setLimit] = useState(p.limitField || '');
  const [approve, setApprove] = useState((p.approveOutcomes || []).join(', '));
  const [keys, setKeys] = useState((p.keyFields || []).join('\n'));
  const [exp, setExp] = useState<Record<string, string>>(Object.fromEntries(Object.entries(p.expectedBad?.byBand || {}).map(([k, v]: any) => [k, String(Math.round(v * 1000) / 10)])));
  const [msg, setMsg] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const save = useMutation({ mutationFn: () => api.put<any>(`/platform/monitor/live/${d.topic.id}/settings`, {
      scoreField: score, limitField: limit, approveOutcomes: approve.split(',').map((s: string) => s.trim()).filter(Boolean),
      keyFields: keys.split('\n').map((s: string) => s.trim()).filter(Boolean),
      expectedBad: { byBand: Object.fromEntries(Object.entries(exp).filter(([, v]) => v !== '' && !isNaN(Number(v))).map(([k, v]) => [k, Number(v) / 100])) } }),
    onSuccess: (r: any) => { toastChanged(r.recounting ? 'Saved. Counting the last 30 days again; refresh in a minute.' : 'Saved the monitoring settings'); onSaved(); onClose(); }, onError: (e: any) => setErr(e.message) });
  const take = useMutation({ mutationFn: (source: string) => api.post<any>(`/platform/monitor/live/${d.topic.id}/expected`, { source }),
    onSuccess: (r: any) => { setMsg(`Expected distribution taken from ${r.source === 'backtest' ? `backtest "${r.name}"` : 'the test cases'} (${r.n} decisions)`); onSaved(); }, onError: (e: any) => setErr(e.message) });
  return (
    <Modal title={`Monitoring settings for ${d.topic.product || d.topic.name}`} wide onClose={onClose} onSubmit={() => { setErr(null); setMsg(null); save.mutate(); }} submitDisabled={save.isPending} error={err}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Input id="dm-score" label="Score (name in the answer)" mono value={score} onChange={setScore} />
        <Input id="dm-limit" label="Limit (name in the answer)" mono value={limit} onChange={setLimit} />
      </div>
      <Input id="dm-appr" label="Outcomes that count as approved" value={approve} onChange={setApprove} />
      <TextArea id="dm-keys" label="Input fields to watch (one per line)" rows={6} value={keys} onChange={setKeys} />
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Expected bad rate by score band (%)</legend>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {d.outcomes.rows.filter((r: any) => !['missing', 'other'].includes(r.bin)).map((r: any) => <Input key={r.bin} id={`dm-e-${r.bin}`} label={r.label} value={exp[r.bin] ?? ''} onChange={(x: string) => setExp(o => ({ ...o, [r.bin]: x }))} />)}
        </div></fieldset>
      <fieldset><legend className="text-[12px] text-[#525252] mb-1.5">Expected distribution{p.expected ? `: ${p.expected.source === 'backtest' ? `backtest "${p.expected.name}"` : 'test cases'}, ${p.expected.n} decisions, ${fmtTime(p.expected.at)}` : ''}</legend>
        <div className="flex flex-wrap gap-2">
          <Btn type="button" kind="tertiary" onClick={() => { setErr(null); take.mutate('tests'); }} disabled={take.isPending}>Take from test cases</Btn>
          <Btn type="button" kind="tertiary" onClick={() => { setErr(null); take.mutate('backtest'); }} disabled={take.isPending}>Take from latest backtest</Btn>
        </div></fieldset>
      {msg && <Notice kind="success">{msg}</Notice>}
    </Modal>
  );
}
