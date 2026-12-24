'use client';
// Live decisions: one product against a baseline (an earlier period, or what the test cases or latest backtest expect).
// First approval rate and score, now beside before; then what moved most, with the distribution of the one chosen beside the
// list; then both over time. Outcomes and the seven days of all flows are tabs. What is chosen lives in the address (lib/monitor: readLive).
// Every number comes from hourly rollups on the server, so the page reads a few hundred rows at most.
import { Fragment, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { appLocale } from '@/lib/locale';
import { lastTopic } from '@/lib/carry';
import { toastChanged } from '@/lib/listRemove';
import { pageBase } from '@/lib/project-switch';
import { useCan } from '@/lib/perms';
import { isFew, liveQuery, middleBand, movedMost, psiWord, readCount, readLive, tracesHref, type LiveView, type Moved } from '@/lib/monitor';
import { PageHead, Table, Td, Tag, Btn, Panel, Input, Modal, Notice, TextArea, DropZone, fileToBase64, pct, fmtTime } from '@/components/pipeline/ui';
import { Empty, WorkArea } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { LiveSegments } from '@/components/segments/Segments';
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
const TONE = { 'No baseline': 'gray', 'Few decisions': 'gray', Stable: 'green', Watch: 'orange', Shifted: 'red' } as const;
const small = 'text-[12.5px] leading-[18px] text-[#525252]';
const TOP = 8;     // rows of "What moved most" before Show all
const Reading = ({ v, few }: { v: number | null; few: boolean }) => <Tag tone={TONE[psiWord(v, few)]}>{psiWord(v, few)}</Tag>;

export default function DecisionsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const sp = useSearchParams(); const router = useRouter(); const qc = useQueryClient(); const base = pageBase(projectId);
  const query = sp?.toString() || ''; const v = useMemo(() => readLive(new URLSearchParams(query)), [query]);
  const go = (patch: Partial<LiveView>) => router.replace(`${base}/monitor/decisions?${liveQuery({ ...v, topic, ...patch })}`, { scroll: false });
  const { data: topics, error: topicsErr } = useQuery({ queryKey: ['dm-topics', projectId], queryFn: () => api.get<any[]>(`/platform/monitor/live/topics?project_id=${projectId}`) });
  // arriving from the menu: the product last opened in this project, when it has live decisions
  const topic: string = v.topic || topics?.find(t => t.id === lastTopic(projectId))?.id || topics?.[0]?.id || '';
  const [tick, setTick] = useState(0); const [settings, setSettings] = useState(false); const [upload, setUpload] = useState(false); const [all, setAll] = useState(false);
  const win = useMemo(() => {
    if (v.range === 'custom') return { from: v.from, to: v.to };
    const to = new Date(); return { from: new Date(+to - RANGES.find(r => r[0] === v.range)![2] * 3600_000).toISOString(), to: to.toISOString() };
  }, [v.range, v.from, v.to, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const against = v.baseline === 'custom' && v.baseFrom && v.baseTo ? { base_from: v.baseFrom, base_to: v.baseTo } : null;
  const qs = new URLSearchParams({ topic, from: win.from, to: win.to, baseline: v.baseline === 'custom' && !against ? 'previous' : v.baseline, ...(against || {}) }).toString();
  const { data: d, error } = useQuery({ queryKey: ['dm-live', qs], queryFn: () => api.get<any>(`/platform/monitor/live?${qs}`), enabled: !!topic && v.tab !== 'flows', placeholderData: p => p });
  const { data: flows, error: flowsErr } = useQuery({ queryKey: ['mon-dec', projectId], queryFn: () => api.get<any>(`/platform/monitor/decisions?project_id=${projectId}&hours=168`), enabled: v.tab === 'flows' });
  const refresh = useMutation({ mutationFn: () => api.post('/platform/monitor/live/rollup').catch(() => null), onSuccess: () => { setTick(x => x + 1); qc.invalidateQueries({ queryKey: ['dm-topics', projectId] }); } });

  // the settings belong to the product: the server asks for the right to change it
  const can = useCan({ projectId: projectId?.startsWith('_') ? undefined : projectId });
  const maySet = !!d && can('products', 'edit', { projectId: d.topic.projectId || undefined, product: d.topic.product, topicId: d.topic.id });
  const moved: Moved[] = d ? movedMost(d) : []; const chosen = moved.find(m => m.key === v.item) || moved[0];
  const every = all || moved.findIndex(m => m.key === v.item) >= TOP;
  const quiet = !!d && !d.current.n && !d.baseline?.n;
  const failed = v.tab === 'flows' ? flowsErr : error || topicsErr;
  const pickRange = (r: string) => go(r === 'custom' ? { range: r, from: win.from, to: win.to } : { range: r, from: '', to: '' });
  const pickBase = (b: string) => { const len = +new Date(win.to) - +new Date(win.from); go(b === 'custom' ? { baseline: b, baseFrom: new Date(+new Date(win.from) - len).toISOString(), baseTo: win.from } : { baseline: b, baseFrom: '', baseTo: '' }); };
  // an emptied date keeps the one before it
  const time = (label: string, value: string, set: (iso: string) => void) => <div className="w-48"><DateTimeField id={`dm-${label}`} value={local(value)} onChange={x => x && set(new Date(x).toISOString())} placeholder="" /></div>;
  return (
    <div className="page-pad">
      <PageHead title="Live decisions" tab={v.tab} onTab={tab => go({ tab })} tabs={[{ key: 'now', label: 'Compared' }, { key: 'outcomes', label: 'Outcomes' }, { key: 'flows', label: 'All decisions, 7 days' }]}
        primary={v.tab === 'outcomes' && maySet && <Btn onClick={() => setUpload(true)}>Upload outcomes</Btn>}
        actions={d && v.tab !== 'flows' && <Link href={tracesHref(base, { ...win, topic: d.topic.name })} className="h-9 rounded px-3.5 inline-flex items-center border border-[#c6c6c6] bg-white text-[13px] text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">See these decisions</Link>}
        more={[{ label: 'Refresh', onClick: () => refresh.mutate(), disabled: refresh.isPending }, { label: 'Monitoring settings', onClick: () => setSettings(true), hidden: !maySet || v.tab === 'flows' }]} />
      {failed && <div className="mb-4"><Notice kind="error">{String((failed as any).message || failed)}</Notice></div>}
      {v.tab === 'flows' ? (
        <Table head={['Product', { label: 'Decisions', right: true }, { label: 'Failed', right: true }, { label: 'Average time', right: true }]} empty={flows && !flows.byProduct?.length ? <Empty>No decisions in these 7 days</Empty> : flows ? null : <></>}>
          {(flows?.byProduct || []).map((a: any) => <tr key={a.product || '-'}><Td>{a.product || 'Not tied to a product'}</Td><Td className="text-right">{a.n.toLocaleString()}</Td><Td className="text-right">{a.failed} ({pct(a.failed, a.n)}%)</Td><Td className="text-right">{a.avg_ms ?? '—'} ms</Td></tr>)}
        </Table>
      ) : topics && !topics.length ? <Empty boxed action={<Btn kind="tertiary" onClick={() => router.push(base ? `${base}/topics` : '/projects')}>{base ? 'Open products' : 'Open projects'}</Btn>}>No products in this project</Empty> : <>
        <div className="flex flex-wrap items-center gap-2 mb-4 text-[14px]">
          <label htmlFor="dm-topic" className="sr-only">Product</label><div className="flex-1 min-w-[240px] max-w-[440px]">
            <Dropdown id="dm-topic" value={topic} onChange={t => { setAll(false); go({ topic: t, item: '' }); }} placeholder="Choose a product" options={(topics || []).map(x => ({ value: x.id, label: x.product ? `${x.product} · ${x.name}` : x.name, hint: x.decisions30d ? `${n0(x.decisions30d)} in 30 days` : 'no live decisions' }))} /></div>
          <label htmlFor="dm-range" className="sr-only">Period</label><div className="w-44"><Dropdown id="dm-range" value={v.range} onChange={pickRange} options={[...RANGES.map(r => ({ value: r[0], label: r[1] })), { value: 'custom', label: 'From … to …' }]} /></div>
          <div className="flex items-center gap-2"><label htmlFor="dm-base" className="px-1 whitespace-nowrap text-[#525252]">compared with</label><div className="w-64"><Dropdown id="dm-base" value={v.baseline} onChange={pickBase} options={BASELINES} /></div></div>
        </div>
        {(v.range === 'custom' || v.baseline === 'custom') && (
          <div className="flex flex-wrap gap-x-6 gap-y-2 mb-4 text-[14px]">
            {v.range === 'custom' && <div className="flex flex-wrap gap-2 items-center"><label htmlFor="dm-from">Period</label>{time('from', v.from, from => go({ from }))}<label htmlFor="dm-to">to</label>{time('to', v.to, to => go({ to }))}</div>}
            {v.baseline === 'custom' && <div className="flex flex-wrap gap-2 items-center"><label htmlFor="dm-bfrom">Before</label>{time('bfrom', v.baseFrom || win.from, baseFrom => go({ baseFrom }))}<label htmlFor="dm-bto">to</label>{time('bto', v.baseTo || win.to, baseTo => go({ baseTo }))}</div>}
          </div>)}
        {!d && !failed && <div className="h-64 bg-white" aria-busy="true" />}
        {d && v.tab === 'now' && (quiet ? <Empty boxed>No decisions in this period or the one before</Empty> : <>
          <Measures d={d} onSettings={maySet ? () => setSettings(true) : undefined} />
          <div className="mt-6"><WorkArea width={400} asideTitle={chosen?.name} asideKey={v.item || undefined} aside={chosen && <Chosen d={d} item={chosen} href={tracesHref(base, { ...win, topic: d.topic.name, item: chosen.key })} />}>
            <h2 className="text-[16px] mb-2">What moved most</h2>
            <Table search={every && moved.length > 8} head={[{ label: 'Name' }, { label: 'Now', right: true, width: '92px' }, { label: 'Before', right: true, width: '92px' }, { label: 'Change', right: true, width: '110px' }, { label: 'State', width: '110px' }]} empty={moved.length ? null : <Empty>No score, input field or reason is counted yet</Empty>}>
              {(every ? moved : moved.slice(0, TOP)).map(m => (
                <tr key={m.key} aria-current={m.key === chosen?.key ? 'true' : undefined} className="cursor-pointer hover:bg-[#f4f4f4]" onClick={e => { if (!(e.target as HTMLElement).closest('button')) go({ item: m.key }); }}>
                  <Td className="!whitespace-normal py-2 leading-5"><button type="button" className="text-left text-[#0f62fe] hover:underline break-words" onClick={() => go({ item: m.key })}>{m.name}</button>
                    <div className={small}>{[m.kind === 'Input' ? 'Data sent in' : m.kind, m.kind !== 'Reason' && m.top?.label].filter(Boolean).join(' · ')}</div></Td>
                  <Td className="text-right">{p1(m.top?.curShare)}</Td><Td className="text-right">{p1(m.top?.baseShare)}</Td><Td className="text-right">{pts(m.top?.curShare, m.top?.baseShare)}</Td>
                  <Td>{m.kind === 'Reason' ? '—' : <Reading v={m.index} few={m.few} />}</Td>
                </tr>))}
            </Table>
            {!every && moved.length > TOP && <button type="button" className="mt-2 h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setAll(true)}>Show all {moved.length}</button>}
            <LiveSegments rows={d.segments} />
            <div className="grid grid-cols-1 2xl:grid-cols-2 gap-4 mt-6">
              <Panel title={<h2>Approval rate over time</h2>}><RateLine rows={d.series} base={d.baseline?.approvalRate ?? null} /></Panel>
              <Panel title={<h2>Decisions over time</h2>}><HourBars rows={d.series} /></Panel>
            </div>
          </WorkArea></div>
        </>)}
        {d && v.tab === 'outcomes' && <>
          <div className="text-[14px] mb-2">{d.outcomes.received ? <>Bad rate {p1(d.outcomes.badRate)} on {n0(d.outcomes.received)} outcomes · expected {p1(d.outcomes.expected)}{d.outcomes.expected !== null && d.outcomes.badRate !== null ? ` · ${pts(d.outcomes.badRate, d.outcomes.expected)}` : ''}</> : <>No outcomes yet for decisions in this period</>}</div>
          <Table head={['Score band', ...['Decisions', 'Outcomes', 'Bad', 'Bad rate', 'Expected', 'Gap'].map(label => ({ label, right: true }))]}>
            {d.outcomes.rows.map((r: any) => <tr key={r.bin}><Td>{r.label}</Td>{[n0(r.decisions), n0(r.received), n0(r.bad), p1(r.badRate), p1(r.expected), r.badRate !== null && r.expected !== null ? `${pts(r.badRate, r.expected)}${r.badRate - r.expected > 0.02 ? ' · worse' : ''}` : '—'].map((x, i) => <Td key={i} className="text-right">{x}</Td>)}</tr>)}
          </Table>
        </>}
      </>}
      {upload && d && <Upload key={d.topic.id} topicId={d.topic.id} onClose={() => setUpload(false)} onSaved={() => qc.invalidateQueries({ queryKey: ['dm-live'] })} />}
      {settings && d && <Settings key={d.topic.id} d={d} onClose={() => setSettings(false)} onSaved={() => qc.invalidateQueries({ queryKey: ['dm-live'] })} />}
    </div>
  );
}

/** One measure per row: now, before, and how far apart they are. The two periods are named once, above. */
function Measures({ d, onSettings }: { d: any; onSettings?: () => void }) {
  const c = d.current, b = d.baseline; const errors = (x: any) => (x ? `${n0(x.errors)} (${pct(x.errors, x.n)}%)` : '—'); const share = (x: any) => (x?.n ? x.errors / x.n : null);
  const row = (name: string, sub: string | null, now: React.ReactNode, before: React.ReactNode, change: React.ReactNode, strong = false) => (
    <tr><Td className="!whitespace-normal py-2 leading-5"><span className={strong ? 'font-semibold' : ''}>{name}</span>{sub && <div className={small}>{sub}</div>}</Td>
      <Td className={`text-right ${strong ? 'font-semibold' : ''}`}>{now}</Td><Td className="text-right">{before}</Td><Td className="text-right">{change}</Td></tr>);
  const span = (x: { from: string; to: string }) => `${fmtTime(x.from)} to ${fmtTime(x.to)}`;
  return (<>
    <p className="mb-2 text-[13px] text-[#525252]">Now: {span(d.window)} · {b ? `Before: ${b.from ? span(b) : b.label}` : 'Nothing to compare with yet'}</p>
    <Table search={false} head={['Measure', { label: 'Now', right: true, width: '22%' }, { label: 'Before', right: true, width: '22%' }, { label: 'Change', right: true, width: '24%' }]}>
      {row('Approval rate', null, p1(c.approvalRate), p1(b?.approvalRate), pts(c.approvalRate, b?.approvalRate), true)}
      {d.score.field ? row('Score', `${d.score.field}, middle band`, middleBand(d.score.rows, 'curShare') || '—', b ? middleBand(d.score.rows, 'baseShare') || '—' : '—',
          <span className="inline-flex items-center justify-end gap-3">{d.score.psi !== null && <span>PSI {d.score.psi.toFixed(3)}</span>}<Reading v={d.score.psi} few={isFew(d.score)} /></span>, true)
        : row('Score', null, onSettings ? <button type="button" className="text-[#0f62fe] hover:underline" onClick={onSettings}>Choose the score</button> : 'Not chosen', '—', '—', false)}
      {row('Decisions', null, n0(c.n), n0(b?.n), b?.from ? rel(c.n, b.n) : '—')}
      {row('Average limit', d.profile.limitField || null, n0(c.avgLimit), n0(b?.avgLimit), rel(c.avgLimit, b?.avgLimit))}
      {row('Errors', null, errors(c), errors(b), pts(share(c), share(b)))}
      {d.review && row('Manual review', d.review.capacity ? `${n0(Math.max(0, ...d.review.days.map((x: any) => x.n)))} on the busiest day, ${n0(d.review.capacity)} a day are possible` : null, `${n0(d.review.n)} (${p1(d.review.share)})`, p1(d.review.before), pts(d.review.share, d.review.before))}
      {(d.limits?.rows || []).map((l: any) => <Fragment key={l.id}>{row(`Broke limit "${l.name}"`, l.effect === 'enforce' ? 'Changes the decision' : null, `${n0(l.n)} (${p1(l.share)})`, n0(l.before), l.before === null ? '—' : `${l.n < l.before ? '−' : l.n > l.before ? '+' : ''}${n0(Math.abs(l.n - l.before))}`)}</Fragment>)}
    </Table>
  </>);
}

/** What was chosen in the list: the bands of a score or an input field, or how often a reason was given. */
function Chosen({ d, item, href }: { d: any; item: Moved; href: string }) {
  if (item.kind !== 'Reason') return <>
    {item.index !== null && <p className="mb-3 text-[13px] text-[#525252]">{item.kind === 'Score' ? 'PSI' : 'CSI'} {item.index.toFixed(3)}</p>}
    <Dist rows={item.kind === 'Score' ? d.score.rows : d.fields.find((f: any) => `field:${f.field}` === item.key)?.rows || []} hasBase={!!d.baseline} /></>;
  const r = d.reasons.find((x: any) => `reason:${x.key}` === item.key);
  return (
    <div className="text-[14px] space-y-4">
      <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-y-1.5 tabular-nums">
        <dt className="text-[#525252]">Now</dt><dd className="m-0">{n0(r?.cur)} decisions, {p1(r?.curShare)}</dd>
        <dt className="text-[#525252]">Before</dt><dd className="m-0">{d.baseline ? `${n0(r?.base)} decisions, ${p1(r?.baseShare)}` : '—'}</dd>
        <dt className="text-[#525252]">Change</dt><dd className="m-0">{pts(r?.curShare, r?.baseShare)}</dd>
      </dl>
      <Link href={href} className="text-[#0f62fe]">See the decisions with this reason</Link>
    </div>
  );
}

/** Two bars per bin, this period above the baseline; the share is written beside each bar, so colour is never the only signal. */
function Dist({ rows, hasBase }: { rows: any[]; hasBase: boolean }) {
  const max = Math.max(0.0001, ...rows.map(r => Math.max(r.curShare || 0, r.baseShare || 0)));
  return (
    <div className="bg-white border border-[#e0e0e0]">
      <div className="grid grid-cols-[96px_minmax(0,1fr)_72px] px-3 h-10 items-center text-[12px] font-semibold text-[#525252] bg-[#f4f4f4]"><span>Band</span><span>Share of decisions</span><span className="text-right">Change</span></div>
      {rows.map(r => (
        <div key={r.key} className="grid grid-cols-[96px_minmax(0,1fr)_72px] px-3 py-2 border-t border-[#e0e0e0] items-center text-[13px]">
          <span className="pr-2 break-words">{r.label}</span>
          <div className="space-y-1">
            <div className="flex items-center gap-2"><span className="w-10 shrink-0 text-[12px] text-[#525252]">Now</span><div className="h-3 bg-[#0f62fe]" style={{ width: `${((r.curShare || 0) / max) * 50}%` }} /><span className="tabular-nums">{p1(r.curShare)}</span></div>
            {hasBase && <div className="flex items-center gap-2"><span className="w-10 shrink-0 text-[12px] text-[#525252]">Before</span><div className="h-3 border border-[#525252] bg-[repeating-linear-gradient(45deg,#e0e0e0_0,#e0e0e0_2px,#fff_2px,#fff_5px)]" style={{ width: `${((r.baseShare || 0) / max) * 50}%` }} /><span className="tabular-nums text-[#525252]">{p1(r.baseShare)}</span></div>}
          </div>
          <span className="text-right tabular-nums">{hasBase ? pts(r.curShare, r.baseShare) : ''}</span>
        </div>))}
    </div>
  );
}

const W = 520, H = 160, L = 44, B = 22;
function axisHours(rows: any[]) { const step = Math.max(1, Math.ceil(rows.length / 6)); return rows.map((r, i) => ({ i, label: i % step === 0 ? fmtHour(r.hour) : '' })); }
function HourBars({ rows }: { rows: any[] }) {
  if (!rows.length) return <Empty>No decisions in this period</Empty>;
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
  if (!pts_.length) return <Empty>No decisions in this period</Empty>;
  const bw = (W - L) / Math.max(1, rows.length); const y = (v: number) => H - v * (H - 10);
  const path = rows.map((r, i) => r.approvalRate === null ? null : `${L + i * bw + bw / 2},${y(r.approvalRate)}`).filter(Boolean).join(' ');
  return (
    <svg viewBox={`0 0 ${W} ${H + B}`} className="w-full" role="img" aria-label="Approval rate over time">
      {[0, 0.5, 1].map(f => <g key={f}><line x1={L} x2={W} y1={y(f)} y2={y(f)} stroke="#e0e0e0" /><text x={L - 6} y={y(f) + 4} textAnchor="end" fontSize="11" fill="#525252">{f * 100}%</text></g>)}
      {base !== null && <g><line x1={L} x2={W} y1={y(base)} y2={y(base)} stroke="#525252" strokeDasharray="5 4" /><text x={W - 4} y={y(base) - 4} textAnchor="end" fontSize="11" fill="#525252">Before {p1(base)}</text></g>}
      <polyline points={path} fill="none" stroke="#0f62fe" strokeWidth="2" />
      {rows.map((r, i) => r.approvalRate !== null && <circle key={r.hour} cx={L + i * bw + bw / 2} cy={y(r.approvalRate)} r="2.5" fill="#0f62fe"><title>{`${fmtHour(r.hour)}: ${p1(r.approvalRate)} of ${n0(r.n)}`}</title></circle>)}
      {axisHours(rows).map(a => a.label && <text key={a.i} x={L + a.i * bw} y={H + 15} fontSize="11" fill="#525252">{a.label}</text>)}
    </svg>
  );
}

interface Uploaded { rows: number; stored: number; notFound: number; unreadable: number; problems: { row: number; key: string; why: string }[] }
/** Outcomes from a file, matched by the decision number or by a field of the request. What was not stored is listed with its line. */
function Upload({ topicId, onClose, onSaved }: { topicId: string; onClose: () => void; onSaved: () => void }) {
  const [by, setBy] = useState(''); const [file, setFile] = useState<File | null>(null); const [err, setErr] = useState<string | null>(null);
  const { data, error: noFields } = useQuery({ queryKey: ['dm-fields', topicId], queryFn: () => api.get<{ fields: string[] }>(`/platform/monitor/live/fields?topic=${topicId}`) });
  const send = useMutation({ mutationFn: async (f: File) => api.post<Uploaded>(`/platform/monitor/live/${topicId}/outcomes`, { base64: await fileToBase64(f), fileName: f.name, ...(by && { matchBy: by }) }),
    onSuccess: () => { setFile(null); onSaved(); }, onError: (e: any) => setErr(e.message) });
  const r = send.data; const left = r ? r.notFound + r.unreadable : 0;
  return (
    <Modal title="Upload outcomes" wide onClose={onClose} onSubmit={() => { if (!file) return; setErr(null); send.mutate(file); }} submitLabel={send.isPending ? 'Uploading' : 'Upload'} submitDisabled={!file || send.isPending} error={err || (noFields ? String((noFields as any).message || noFields) : null)}>
      <div><label htmlFor="du-by" className="block text-[12px] text-[#525252] mb-1.5">Match by</label><Dropdown id="du-by" value={by} onChange={setBy} options={[{ value: '', label: 'Decision number' }, ...(data?.fields || []).map(f => ({ value: f, label: f }))]} /></div>
      <DropZone accept=".xlsx,.csv" onFile={f => { setErr(null); send.reset(); setFile(f); }} label={file ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)` : 'Drop an Excel or CSV file here or click to choose'} />
      {r && <Notice kind={left ? 'warning' : 'success'}>{n0(r.stored)} of {n0(r.rows)} outcomes stored{r.notFound > 0 && ` · ${n0(r.notFound)} without a decision`}{r.unreadable > 0 && ` · ${n0(r.unreadable)} not readable`}</Notice>}
      {r && r.problems.length > 0 && <Table search={false} head={[{ label: 'Line', right: true, width: '72px' }, 'Decision', 'Not stored because']}>
        {r.problems.map((p, i) => <tr key={i}><Td className="text-right">{p.row}</Td><Td className="!whitespace-normal break-words">{p.key || '—'}</Td><Td className="!whitespace-normal">{p.why}</Td></tr>)}</Table>}
    </Modal>
  );
}

const typedRates = (byBand: Record<string, number> | undefined): Record<string, string> => Object.fromEntries(Object.entries(byBand || {}).map(([k, v]) => [k, String(Math.round(v * 1000) / 10)]));
function Settings({ d, onClose, onSaved }: { d: any; onClose: () => void; onSaved: () => void }) {
  const p = d.profile;
  const [score, setScore] = useState(p.scoreField || ''); const [limit, setLimit] = useState(p.limitField || '');
  const [approve, setApprove] = useState((p.approveOutcomes || []).join(', '));
  const [review, setReview] = useState((p.reviewOutcomes || []).join(', ')); const [capacity, setCapacity] = useState(p.reviewCapacity ? String(p.reviewCapacity) : '');
  const [keys, setKeys] = useState((p.keyFields || []).join('\n'));
  const [exp, setExp] = useState<Record<string, string>>(() => typedRates(p.expectedBad?.byBand));
  const given = useRef(exp);   // the rates nobody typed over here: they are not sent back
  const [msg, setMsg] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const save = useMutation({ mutationFn: () => api.put<any>(`/platform/monitor/live/${d.topic.id}/settings`, {
      scoreField: score, limitField: limit, approveOutcomes: approve.split(',').map((s: string) => s.trim()).filter(Boolean),
      reviewOutcomes: review.split(',').map((s: string) => s.trim()).filter(Boolean), reviewCapacity: capacity.trim() ? readCount(capacity) ?? capacity : null,
      keyFields: keys.split('\n').map((s: string) => s.trim()).filter(Boolean),
      ...(exp !== given.current && { expectedBad: { byBand: Object.fromEntries(Object.entries(exp).filter(([, v]) => v !== '' && !isNaN(Number(v))).map(([k, v]) => [k, Number(v) / 100])) } }) }),
    onSuccess: (r: any) => { toastChanged(r.recounting ? 'Saved. Counting the last 30 days again; refresh in a minute.' : 'Saved the monitoring settings'); onSaved(); onClose(); }, onError: (e: any) => setErr(e.message) });
  const take = useMutation({ mutationFn: (source: string) => api.post<any>(`/platform/monitor/live/${d.topic.id}/expected`, { source }),
    onSuccess: (r: any) => { setMsg(`Expected distribution taken from ${r.source === 'backtest' ? `backtest "${r.name}"` : 'the test cases'} (${r.n} decisions)${r.recounting ? '. Bands set again. Counting the last 30 days again; refresh in a minute.' : ''}`); if (r.expectedBad) setExp(given.current = typedRates(r.expectedBad.byBand)); onSaved(); }, onError: (e: any) => setErr(e.message) });
  return (
    <Modal title={`Monitoring settings for ${d.topic.product || d.topic.name}`} wide onClose={onClose} onSubmit={() => { setErr(null); setMsg(null); save.mutate(); }} submitDisabled={save.isPending} error={err}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Input id="dm-score" label="Score (name in the answer)" mono value={score} onChange={setScore} />
        <Input id="dm-limit" label="Limit (name in the answer)" mono value={limit} onChange={setLimit} />
      </div>
      <Input id="dm-appr" label="Outcomes that count as approved" value={approve} onChange={setApprove} />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Input id="dm-review" label="Outcomes for manual review" value={review} onChange={setReview} placeholder="Refer, Review, Manual, Pending" />
        <Input id="dm-capacity" label="Manual reviews possible a day" value={capacity} onChange={setCapacity} />
      </div>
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
