'use client';
// Decision traces: decisions and simulation rows as one list, the chosen one in full beside it. Tab Charts: volume, latency
// and breakdowns of the same filter. Range, filters, tab and the open line live in the address (lib/monitor: readTraces).
import { useEffect, useMemo, useState } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { appLocale } from '@/lib/locale';
import { pageBase } from '@/lib/project-switch';
import { readTraces, traceColumns, tracesQuery, type TraceView } from '@/lib/monitor';
import { PageHead, Btn, Notice, SearchBox, Table, Td } from '@/components/pipeline/ui';
import { Empty, WorkArea } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { TimePicker, fmtSec, rangeLabel, resolveRange, useBox } from '@/components/monitor/TimeRange';
import { TraceDetail } from '@/components/monitor/TraceDetail';
import { SaveDecisions } from '@/components/monitor/SaveDecisions';
import { savable } from '@/lib/save-decisions';
import { useCan } from '@/lib/perms';
import { CompareRuns } from '@/components/simulation/CompareRuns';

const KEYS: { key: string; label: string }[] = [
  { key: 'product', label: 'Product' }, { key: 'topic', label: 'Product name' }, { key: 'rule', label: 'Rule' }, { key: 'outcome', label: 'Outcome' },
  { key: 'reason', label: 'Reason' }, { key: 'arm', label: 'Arm' }, { key: 'environment', label: 'Environment' }, { key: 'run', label: 'Simulation run' },
  { key: 'kind', label: 'Kind' }, { key: 'status', label: 'Status' },
];
const PALETTE = ['#0f62fe', '#198038', '#8a3ffc', '#1192e8', '#9f1853', '#005d5d', '#b28600', '#6f6f6f', '#ee538b', '#002d9c'];
const color = (k: string, all: string[]) => (k === 'error' ? '#da1e28' : PALETTE[Math.max(0, all.filter(x => x !== 'error').indexOf(k)) % PALETTE.length]);
const n = (v: any) => (v === null || v === undefined ? '—' : Math.round(Number(v)).toLocaleString('en-US'));

const isOwn = (projectId: string) => !projectId.startsWith('_');

export default function ExplorePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const sp = useSearchParams(); const router = useRouter();
  // comparing two runs has its own page in a project; all projects together have it here
  const compare = sp?.get('tab') === 'compare' || !!sp?.get('a') || !!sp?.get('b'); const own = isOwn(projectId);
  useEffect(() => {
    if (!compare || !own) return;
    const p = new URLSearchParams(); for (const k of ['a', 'b']) { const v = sp?.get(k); if (v) p.set(k, v); }
    router.replace(`/p/${projectId}/simulations/compare?${p}`);
  }, [compare, own, projectId, router, sp]);
  if (compare) return own ? null : <CompareRuns projectId={projectId} />;
  return <Traces projectId={projectId} />;
}

function Traces({ projectId }: { projectId: string }) {
  const sp = useSearchParams(); const router = useRouter(); const base = pageBase(projectId);
  const query = sp?.toString() || ''; const v = useMemo(() => readTraces(new URLSearchParams(query)), [query]);
  const [textIn, setTextIn] = useState(v.text); useEffect(() => setTextIn(v.text), [v.text]);
  // the box is part of every address: a press right after typing comes before the address of the search has arrived
  const go = (patch: Partial<TraceView>) => router.replace(`${base}/monitor/explore?${tracesQuery({ ...v, text: textIn.trim(), ...patch })}`, { scroll: false });
  const clear = () => { setTextIn(''); go({ inc: {}, exc: {}, text: '' }); };
  const [live, setLive] = useState(false); const [tick, setTick] = useState(0);
  useEffect(() => { if (!live) return; const h = setInterval(() => setTick(t => t + 1), 5000); return () => clearInterval(h); }, [live]);

  const { from, to } = useMemo(() => resolveRange(v), [v.from, v.to, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = { projectId, from: from.toISOString(), to: to.toISOString(), include: v.inc, exclude: v.exc, text: v.text, source: v.source || undefined };
  const { data: sources = [] } = useQuery({ queryKey: ['ex-src'], queryFn: () => api.get<any[]>('/platform/explore/sources') });
  const { data: res, error } = useQuery({ queryKey: ['ex-q', body], queryFn: () => api.post<any>('/platform/explore/query', { ...body, limit: 300 }), placeholderData: p => p });
  const { data: labels } = useQuery({ queryKey: ['ex-l', projectId, body.from, body.to, v.source], queryFn: () => api.post<any>('/platform/explore/labels', { projectId, from: body.from, to: body.to, source: body.source }), placeholderData: p => p });
  const show = (k: string, x: string) => (k === 'run' ? labels?.__runNames?.[x] || x : x);

  const toggle = (k: string, x: string, neg = false) => {
    const now = neg ? v.exc : v.inc; const cur = now[k] || []; const next = cur.includes(x) ? cur.filter(y => y !== x) : [...cur, x];
    const o = { ...now, [k]: next }; if (!next.length) delete o[k];
    go(neg ? { exc: o } : { inc: o });
  };
  const zoom = (a: number, b: number) => go({ from: new Date(a).toISOString(), to: new Date(b).toISOString() });
  const search = () => { if (textIn.trim() !== v.text) go({}); };
  const outcomes: string[] = Array.from(new Set<string>((res?.breakdown?.outcome || []).map((x: any) => x.value)));
  const chips = [...Object.entries(v.inc).flatMap(([k, vs]) => vs.map(x => ({ k, x, neg: false }))), ...Object.entries(v.exc).flatMap(([k, vs]) => vs.map(x => ({ k, x, neg: true })))];
  // decisions of one project, read from its own store: those can be saved to work with
  const can = useCan({ projectId }); const [saveAs, setSaveAs] = useState<'set' | 'cases' | null>(null); const toSave = isOwn(projectId) && !v.source ? savable(res?.rows || []) : [];
  const rows: any[] = res?.rows || []; const cols = ['Product', ...traceColumns(rows, !!v.open).filter(c => c !== 'Product' && c !== 'Time'), 'Time'];
  const errorRate = res?.total ? `${((res.errors / res.total) * 100).toFixed(1)}%` : '0%';
  // a rule called by itself answers for no product: it goes by its own name
  const nameOf = (r: any): string => [r.topic, r.product, r.rule].find(x => x && x !== '—') || 'Decision';
  const openRow = (r: any) => go({ open: { kind: r.kind, id: r.id } });
  const cell: Record<string, (r: any) => React.ReactNode> = {
    Outcome: r => <span className="inline-flex items-center gap-1.5"><i aria-hidden className="inline-block w-2 h-2 shrink-0" style={{ background: color(r.outcome, outcomes) }} />{r.outcome}</span>,
    Time: r => fmtSec(r.at), Rule: r => r.rule, Reason: r => r.reason, Kind: r => (r.kind === 'simulation' ? 'Simulation' : 'Decision'), Arm: r => r.arm, Environment: r => r.environment, ms: r => n(r.ms),
  };

  return (
    <div className="page-pad">
      <PageHead title="Decision traces" tab={v.charts ? 'charts' : 'decisions'} onTab={k => go({ charts: k === 'charts' })} tabs={[{ key: 'decisions', label: 'Decisions' }, { key: 'charts', label: 'Charts' }]}
        actions={live && <Btn kind="tertiary" aria-pressed onClick={() => setLive(false)}>Stop live</Btn>}
        more={[{ label: 'Live: read again every 5 seconds', hidden: live, onClick: () => setLive(true) }, { label: 'Refresh', onClick: () => setTick(t => t + 1) }, { label: 'Save as data set', hidden: !toSave.length || !can('data'), onClick: () => setSaveAs('set') }, { label: 'Save as test cases', hidden: !toSave.length || !can('products'), onClick: () => setSaveAs('cases') }, { label: 'Compare simulation runs', href: isOwn(projectId) ? `/p/${projectId}/simulations/compare` : '/monitor/explore?tab=compare' }]} />

      {saveAs && <SaveDecisions projectId={projectId} as={saveAs} rows={toSave} from={body.from} to={body.to} outcomes={v.inc.outcome || []} reasons={v.inc.reason || []} open={v.open?.id} onClose={() => setSaveAs(null)} />}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-4">
        {/* Enter or leaving the box searches */}
        <form role="search" className="flex-1 basis-[280px]" onSubmit={e => { e.preventDefault(); search(); }} onBlur={search}><SearchBox label="Search rule, reason, outcome, ID" placeholder="Search rule, reason, outcome, ID" value={textIn} onChange={setTextIn} /></form>
        <div className="ml-auto flex flex-wrap items-center gap-2">
        {sources.length > 1 && <div className="w-48"><label htmlFor="ex-source" className="sr-only">Source: {sources.find((s: any) => s.name === (v.source || 'store'))?.label}</label><Dropdown id="ex-source" value={v.source || 'store'} onChange={s => go({ source: s === 'store' ? '' : s })} options={sources.map((s: any) => ({ value: s.name, label: s.label }))} /></div>}
        <TimePicker value={v} onChange={r => go(r)} />
        <AddFilter labels={labels} show={show} onAdd={toggle} />
        </div>
      </div>
      {/* a line of their own, so that Add filter and its box stay at the right */}
      {(chips.length > 0 || v.text || (!v.charts && !!res?.total)) && <div className="flex flex-wrap items-center gap-2 mb-3 min-h-7 text-[13px]">
        {chips.map(c => { const what = KEYS.find(x => x.key === c.k)?.label || c.k; return (
          <span key={`${c.neg}${c.k}${c.x}`} className="inline-flex items-center gap-1 h-7 pl-2.5 pr-1 rounded border border-[#a6c8ff] bg-[#edf5ff] text-[#0043ce] max-w-[320px]">
            <span className="truncate" title={show(c.k, c.x)}>{what} {c.neg ? 'is not' : 'is'} {show(c.k, c.x)}</span>
            <button type="button" aria-label={`Remove filter ${what} ${show(c.k, c.x)}`} className="h-5 w-5 rounded hover:bg-[#d0e2ff]" onClick={() => toggle(c.k, c.x, c.neg)}>×</button>
          </span>); })}
        {(chips.length > 0 || v.text) && <button type="button" className="h-7 px-2 rounded text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={clear}>Clear all</button>}
        {!v.charts && !!res?.total && <span className="ml-auto text-[#525252] tabular-nums">{n(res.total)} found{res.errors ? <> · <span className="text-[#da1e28]">{n(res.errors)} failed ({errorRate})</span></> : null}</span>}
      </div>}
      {error && <div className="mb-4"><Notice kind="error">{(error as Error).message}</Notice></div>}

      {!v.charts ? <>
        <WorkArea width={400} aside={v.open ? <TraceDetail projectId={projectId} ev={v.open} /> : null} asideTitle={v.open?.kind === 'simulation' ? 'Simulation row' : 'Trace'} asideKey={v.open?.id} onClose={() => go({ open: null })}>
          <Table search={false} head={cols.map(c => (c === 'ms' ? { label: c, right: true } : c))} empty={res && !rows.length ? <Empty action={chips.length || v.text ? <Btn kind="tertiary" onClick={clear}>Clear filter</Btn> : v.from !== 'now-30d' && <Btn kind="tertiary" onClick={() => go({ from: 'now-30d', to: 'now' })}>Show the last 30 days</Btn>}>
            No decisions in {rangeLabel(v).toLowerCase()}{chips.length || v.text ? ' with this filter' : ''}</Empty> : res ? null : <></>}>
            {rows.map(r => (
              <tr key={`${r.kind}:${r.id}`} aria-current={v.open?.id === r.id ? 'true' : undefined} onClick={() => openRow(r)} className="cursor-pointer hover:bg-[#f4f4f4]">
                {cols.map(c => c === 'Product'
                  ? <Td key={c} className="max-w-[260px] truncate"><button type="button" title={nameOf(r)} className="max-w-full truncate align-middle text-left text-[#0f62fe] hover:underline" onClick={e => { e.stopPropagation(); openRow(r); }}>{nameOf(r)}</button></Td>
                  : <Td key={c} className={c === 'ms' ? 'text-right' : c === 'Time' ? 'text-[#525252]' : 'max-w-[200px] truncate'}>{cell[c](r)}</Td>)}
              </tr>))}
          </Table>
          {res && rows.length < res.total && <div className="pt-4 text-[13px] text-[#6f6f6f]">The newest {n(rows.length)} of {n(res.total)}. Filter or shorten the time to see others.</div>}
        </WorkArea>
      </> : <div className="space-y-4">
        {res && <div className="text-[14px] tabular-nums">{n(res.total)} decision{res.total === 1 ? '' : 's'} · {n(res.errors)} failed ({errorRate}) · p50 {n(res.p50)} ms · p95 {n(res.p95)} ms
          <span className="text-[#6f6f6f]"> · step {res.stepMs >= 36e5 ? `${res.stepMs / 36e5} h` : `${res.stepMs / 6e4} min`} · read in {res.tookMs} ms from {res.source === 'store' ? 'xRules decisions' : 'Loki'}</span></div>}
        <section className="bg-white border border-[#e0e0e0]">
          <div className="px-4 min-h-10 flex flex-wrap items-center gap-x-4 text-[14px] border-b border-[#e0e0e0]"><h2 className="font-semibold">Volume by outcome</h2>
            {outcomes.map(o => <button key={o} type="button" aria-pressed={(v.inc.outcome || []).includes(o)} onClick={() => toggle('outcome', o)} className="h-10 inline-flex items-center gap-1.5 text-[13px] text-[#525252] hover:text-[#161616]"><i aria-hidden className="inline-block w-3 h-3" style={{ background: color(o, outcomes) }} />{o}</button>)}</div>
          <div className="px-4 pt-3 pb-2 relative"><Bars rows={res?.volume || []} keys={outcomes} from={+from} to={+to} step={res?.stepMs || 60000} onZoom={zoom} /></div>
        </section>
        <section className="bg-white border border-[#e0e0e0]">
          <div className="px-4 h-10 flex items-center gap-4 text-[14px] border-b border-[#e0e0e0]"><h2 className="font-semibold">Latency and errors</h2>
            <span className="flex gap-4 text-[13px] text-[#525252]"><span className="inline-flex items-center gap-1.5"><i aria-hidden className="inline-block w-3 h-[2px] bg-[#0f62fe]" />p50 ms</span><span className="inline-flex items-center gap-1.5"><i aria-hidden className="inline-block w-3 h-[2px] bg-[#8a3ffc]" />p95 ms</span><span className="inline-flex items-center gap-1.5"><i aria-hidden className="inline-block w-3 h-3 bg-[#da1e28] opacity-40" />Error rate</span></span></div>
          <Latency rows={res?.latency || []} from={+from} to={+to} step={res?.stepMs || 60000} onZoom={zoom} />
        </section>
        <div className="grid gap-4 lg:grid-cols-2">
          {[['outcome', 'Outcomes'], ['reason', 'Reasons'], ['arm', 'Champion and challenger'], ['rule', 'Rules']].map(([k, t]) => (
            <Breakdown key={k} title={t} rows={res?.breakdown?.[k] || []} total={res?.total || 0} label={x => show(k, x)} colorOf={k === 'outcome' ? (x => color(x, outcomes)) : undefined}
              selected={v.inc[k] || []} onPick={x => toggle(k, x)} onExclude={x => toggle(k, x, true)} />))}
        </div>
      </div>}
    </div>
  );
}
function AddFilter({ labels, show, onAdd }: { labels: any; show: (k: string, v: string) => string; onAdd: (k: string, v: string, neg: boolean) => void }) {
  const { open, setOpen, ref } = useBox(); const [key, setKey] = useState('outcome'); const [neg, setNeg] = useState(false);
  const vals = (Object.entries(labels?.[key] || {}) as [string, number][]).sort((a, b) => b[1] - a[1]);
  return (
    <div className="relative" ref={ref}>
      <Btn type="button" kind="tertiary" aria-expanded={open} onClick={() => setOpen(!open)}>Add filter</Btn>
      {open && (
        <div className="pop absolute right-0 z-40 mt-1 bg-white w-[420px] p-3 space-y-2">
          <div className="grid grid-cols-[1fr_120px] gap-2">
            <div className="min-w-0"><label htmlFor="ex-field" className="sr-only">Field: {KEYS.find(k => k.key === key)?.label}</label><Dropdown id="ex-field" value={key} onChange={setKey} options={KEYS.map(k => ({ value: k.key, label: k.label }))} /></div>
            <div><label htmlFor="ex-is" className="sr-only">Condition: {neg ? 'is not' : 'is'}</label><Dropdown id="ex-is" value={neg ? '!=' : '='} onChange={v => setNeg(v === '!=')} options={[{ value: '=', label: 'is' }, { value: '!=', label: 'is not' }]} /></div>
          </div>
          <div className="max-h-64 overflow-y-auto border border-[#e0e0e0]">
            {vals.map(([v, c]) => <button key={v} type="button" onClick={() => { onAdd(key, v, neg); setOpen(false); }} className="w-full px-3 h-9 flex items-center justify-between gap-2 text-[13px] hover:bg-[#e8e8e8]"><span className="truncate">{show(key, v)}</span><span className="text-[#6f6f6f] tabular-nums">{c.toLocaleString('en-US')}</span></button>)}
            {!vals.length && <div className="px-3 py-2 text-[13px] text-[#6f6f6f]">No values in this time range</div>}
          </div>
        </div>)}
    </div>
  );
}

// ---------------------------------------------------------------- charts (SVG, drag to zoom)
const W = 1000;
function useDrag(from: number, to: number, onZoom: (a: number, b: number) => void) {
  const [d, setD] = useState<{ a: number; b: number } | null>(null);
  const x = (e: React.MouseEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(); return Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1) * W; };
  const t = (px: number) => from + (px / W) * (to - from);
  return {
    sel: d,
    props: {
      onMouseDown: (e: React.MouseEvent<SVGSVGElement>) => setD({ a: x(e), b: x(e) }),
      onMouseMove: (e: React.MouseEvent<SVGSVGElement>) => d && setD({ ...d, b: x(e) }),
      onMouseUp: () => { if (d && Math.abs(d.b - d.a) > 6) onZoom(t(Math.min(d.a, d.b)), t(Math.max(d.a, d.b))); setD(null); },
      onMouseLeave: () => setD(null),
    },
  };
}
function Axis({ from, to, h }: { from: number; to: number; h: number }) {
  const ticks = 6; const span = to - from;
  return <>{Array.from({ length: ticks + 1 }, (_, i) => { const t = from + (span * i) / ticks; const px = (i / ticks) * W; return (
    <g key={i}><line x1={px} x2={px} y1={0} y2={h} stroke="#e0e0e0" /><text x={Math.min(Math.max(px, 30), W - 30)} y={h + 14} fontSize="11" textAnchor="middle" fill="#6f6f6f">
      {span > 2 * 864e5 ? new Date(t).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' }) : new Date(t).toLocaleTimeString(appLocale(), { hour: '2-digit', minute: '2-digit' })}</text></g>); })}</>;
}
/** Decisions per step, stacked by outcome. */
function Bars({ rows, keys, from, to, step, onZoom }: { rows: { t: number; outcome: string; n: number }[]; keys: string[]; from: number; to: number; step: number; onZoom: (a: number, b: number) => void }) {
  const H = 120; const drag = useDrag(from, to, onZoom);
  const by = new Map<number, Record<string, number>>(); for (const r of rows) { const m = by.get(r.t) || {}; m[r.outcome] = (m[r.outcome] || 0) + r.n; by.set(r.t, m); }
  const max = Math.max(1, ...Array.from(by.values()).map(m => Object.values(m).reduce((a, b) => a + b, 0)));
  const bw = Math.max(1, (step / (to - from)) * W - 1);
  const [hover, setHover] = useState<number | null>(null);
  return (
    <>
      <svg role="img" aria-label="Volume by outcome over time" viewBox={`0 0 ${W} ${H + 18}`} className="w-full select-none h-[140px]" preserveAspectRatio="none" {...drag.props}>
        <Axis from={from} to={to} h={H} />
        {Array.from(by.entries()).map(([t, m]) => { let y = H; const x = ((t - from) / (to - from)) * W; return (
          <g key={t} onMouseEnter={() => setHover(t)} onMouseLeave={() => setHover(null)}>{keys.filter(k => m[k]).map(k => { const h = (m[k] / max) * (H - 4); y -= h; return <rect key={k} x={x} y={y} width={bw} height={h} fill={color(k, keys)} />; })}</g>); })}
        {drag.sel && <rect x={Math.min(drag.sel.a, drag.sel.b)} y={0} width={Math.abs(drag.sel.b - drag.sel.a)} height={H} fill="#0f62fe" opacity={0.12} />}
      </svg>
      {hover !== null && by.get(hover) && <div className="absolute right-4 top-2 z-10 bg-[#393939] text-white text-[12px] px-3 py-2 tabular-nums pointer-events-none">
        <div>{fmtSec(hover)}</div>{Object.entries(by.get(hover)!).map(([k, v]) => <div key={k}>{k}: {v.toLocaleString('en-US')}</div>)}</div>}
    </>
  );
}
function Latency({ rows, from, to, step, onZoom }: { rows: { t: number; n: number; errors: number; p50: number | null; p95: number | null }[]; from: number; to: number; step: number; onZoom: (a: number, b: number) => void }) {
  const H = 120; const drag = useDrag(from, to, onZoom);
  const max = Math.max(1, ...rows.map(r => r.p95 || 0));
  const x = (t: number) => ((t + step / 2 - from) / (to - from)) * W;
  const line = (k: 'p50' | 'p95') => rows.filter(r => r[k] !== null).map((r, i) => `${i ? 'L' : 'M'}${x(r.t).toFixed(1)},${(H - ((r[k] as number) / max) * (H - 4)).toFixed(1)}`).join(' ');
  const bw = Math.max(1, (step / (to - from)) * W - 1);
  return (
    <div className="px-4 pt-3 pb-2">
      <svg role="img" aria-label="Latency and error rate over time" viewBox={`0 0 ${W} ${H + 18}`} className="w-full h-[140px] select-none" preserveAspectRatio="none" {...drag.props}>
        <Axis from={from} to={to} h={H} />
        {rows.filter(r => r.errors).map(r => { const h = (r.errors / Math.max(1, r.n)) * H; return <rect key={r.t} x={((r.t - from) / (to - from)) * W} y={H - h} width={bw} height={h} fill="#da1e28" opacity={0.25}><title>{`${fmtSec(r.t)} · ${((r.errors / r.n) * 100).toFixed(1)}% errors`}</title></rect>; })}
        <path d={line('p95')} fill="none" stroke="#8a3ffc" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        <path d={line('p50')} fill="none" stroke="#0f62fe" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
        <text x={4} y={12} fontSize="11" fill="#6f6f6f">{Math.round(max).toLocaleString('en-US')} ms</text>
        {drag.sel && <rect x={Math.min(drag.sel.a, drag.sel.b)} y={0} width={Math.abs(drag.sel.b - drag.sel.a)} height={H} fill="#0f62fe" opacity={0.12} />}
      </svg>
    </div>
  );
}
function Breakdown({ title, rows, total, label, colorOf, selected, onPick, onExclude }: { title: string; rows: { value: string; n: number }[]; total: number; label: (v: string) => string; colorOf?: (v: string) => string; selected: string[]; onPick: (v: string) => void; onExclude: (v: string) => void }) {
  const max = Math.max(1, ...rows.map(r => r.n));
  return (
    <section className="bg-white border border-[#e0e0e0]">
      <h2 className="px-4 h-10 flex items-center text-[14px] font-semibold border-b border-[#e0e0e0]">{title}</h2>
      {rows.slice(0, 15).map(r => (
        <div key={r.value} className={`grid grid-cols-[minmax(0,1fr)_120px_84px_28px] items-center gap-3 px-4 h-9 text-[13px] border-b border-[#f4f4f4] ${selected.includes(r.value) ? 'bg-[#edf5ff]' : 'hover:bg-[#f4f4f4]'}`}>
          <button type="button" aria-pressed={selected.includes(r.value)} onClick={() => onPick(r.value)} className="text-left truncate" title={`Show only ${label(r.value)}`}>{label(r.value)}</button>
          <div aria-hidden className="h-2 bg-[#e0e0e0]"><div className="h-2" style={{ width: `${(r.n / max) * 100}%`, background: colorOf ? colorOf(r.value) : '#0f62fe' }} /></div>
          <span className="text-right tabular-nums">{r.n.toLocaleString('en-US')} <span className="text-[#6f6f6f]">{total ? Math.round((r.n / total) * 100) : 0}%</span></span>
          <button type="button" aria-label={`Hide ${label(r.value)}`} title="Hide this value" onClick={() => onExclude(r.value)} className="h-7 w-7 text-[#6f6f6f] hover:bg-[#e0e0e0]">−</button>
        </div>))}
      {!rows.length && <Empty>Nothing in this time range</Empty>}
    </section>
  );
}
