'use client';
import { appLocale } from '@/lib/locale';
// Explore: live decisions and simulation rows queried like a log stream. Time range, label filters
// (product, product name, rule, outcome, reason, arm, environment, run), volume over time, breakdowns,
// latency, newest lines, one line in full with its steps, and two simulation runs side by side.
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Btn, Notice } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { DateTimeField } from '@/components/ui/DateTimeField';

type Filters = Record<string, string[]>;
type Range = { from: string; to: string };
const KEYS: { key: string; label: string }[] = [
  { key: 'product', label: 'Product' }, { key: 'topic', label: 'Product name' }, { key: 'rule', label: 'Rule' }, { key: 'outcome', label: 'Outcome' },
  { key: 'reason', label: 'Reason' }, { key: 'arm', label: 'Arm' }, { key: 'environment', label: 'Environment' }, { key: 'run', label: 'Simulation run' },
  { key: 'kind', label: 'Kind' }, { key: 'status', label: 'Status' },
];
const QUICK = [['now-15m', 'Last 15 minutes'], ['now-1h', 'Last hour'], ['now-6h', 'Last 6 hours'], ['now-24h', 'Last 24 hours'], ['now-7d', 'Last 7 days'], ['now-30d', 'Last 30 days']];
const PALETTE = ['#0f62fe', '#198038', '#8a3ffc', '#1192e8', '#9f1853', '#005d5d', '#b28600', '#6f6f6f', '#ee538b', '#002d9c'];
const color = (k: string, all: string[]) => (k === 'error' ? '#da1e28' : PALETTE[Math.max(0, all.filter(x => x !== 'error').indexOf(k)) % PALETTE.length]);
const n = (v: any) => (v === null || v === undefined ? '—' : Math.round(Number(v)).toLocaleString('en-US'));
const box = 'h-10 bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';

function resolve(r: Range) {
  const rel = (s: string) => { const m = /^now(?:-(\d+)([mhd]))?$/.exec(s); if (!m) return new Date(s); return new Date(Date.now() - (m[1] ? Number(m[1]) * { m: 60e3, h: 36e5, d: 864e5 }[m[2] as 'm' | 'h' | 'd'] : 0)); };
  return { from: rel(r.from), to: rel(r.to) };
}
const fmt = (d: Date | string | number) => new Date(d).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const rangeLabel = (r: Range) => QUICK.find(q => q[0] === r.from && r.to === 'now')?.[1] || `${fmt(resolve(r).from)} to ${fmt(resolve(r).to)}`;

export default function ExplorePage() {
  const { projectId } = useParams<{ projectId: string }>();
  const sp = useSearchParams(); const router = useRouter();
  const read = (): { r: Range; inc: Filters; exc: Filters; text: string } => {
    const parse = (s: string | null) => { try { return s ? JSON.parse(s) : {}; } catch { return {}; } };
    return { r: { from: sp?.get('from') || 'now-24h', to: sp?.get('to') || 'now' }, inc: parse(sp?.get('f') ?? null), exc: parse(sp?.get('x') ?? null), text: sp?.get('q') || '' };
  };
  const init = useMemo(read, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [range, setRange] = useState<Range>(init.r);
  const [inc, setInc] = useState<Filters>(init.inc);
  const [exc, setExc] = useState<Filters>(init.exc);
  const [text, setText] = useState(init.text); const [textIn, setTextIn] = useState(init.text);
  const [source, setSource] = useState('');
  const [live, setLive] = useState(false);
  const [tick, setTick] = useState(0);
  const [open, setOpen] = useState<{ kind: string; id: string } | null>(null);
  const [lbOpen, setLbOpen] = useState<string | null>(null);
  const [cmp, setCmp] = useState<{ a: string; b: string }>({ a: sp?.get('a') || '', b: sp?.get('b') || '' });

  useEffect(() => {
    const p = new URLSearchParams({ from: range.from, to: range.to });
    if (Object.keys(inc).length) p.set('f', JSON.stringify(inc)); if (Object.keys(exc).length) p.set('x', JSON.stringify(exc)); if (text) p.set('q', text);
    if (cmp.a) p.set('a', cmp.a); if (cmp.b) p.set('b', cmp.b);
    router.replace(`/p/${projectId}/monitor/explore?${p}`, { scroll: false });
  }, [range, inc, exc, text, cmp, projectId, router]);
  useEffect(() => { if (!live) return; const h = setInterval(() => setTick(t => t + 1), 5000); return () => clearInterval(h); }, [live]);

  const { from, to } = useMemo(() => resolve(range), [range, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const body = { projectId, from: from.toISOString(), to: to.toISOString(), include: inc, exclude: exc, text, source: source || undefined };
  const { data: sources = [] } = useQuery({ queryKey: ['ex-src'], queryFn: () => api.get<any[]>('/platform/explore/sources') });
  const { data: res, error } = useQuery({ queryKey: ['ex-q', body], queryFn: () => api.post<any>('/platform/explore/query', { ...body, limit: 300 }), placeholderData: p => p });
  const { data: labels } = useQuery({ queryKey: ['ex-l', projectId, body.from, body.to, source], queryFn: () => api.post<any>('/platform/explore/labels', { projectId, from: body.from, to: body.to, source: source || undefined }), placeholderData: p => p });
  const runNames: Record<string, string> = labels?.__runNames || {};
  const show = (k: string, v: string) => (k === 'run' ? runNames[v] || v : v);

  const toggle = (k: string, v: string, neg = false) => {
    const [get, set] = neg ? [exc, setExc] : [inc, setInc];
    const cur = get[k] || []; const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v];
    const o = { ...get, [k]: next }; if (!next.length) delete o[k]; set(o);
  };
  const zoom = (a: number, b: number) => setRange({ from: new Date(a).toISOString(), to: new Date(b).toISOString() });
  const outcomes: string[] = Array.from(new Set<string>((res?.breakdown?.outcome || []).map((x: any) => x.value)));
  const chips = [...Object.entries(inc).flatMap(([k, vs]) => vs.map(v => ({ k, v, neg: false }))), ...Object.entries(exc).flatMap(([k, vs]) => vs.map(v => ({ k, v, neg: true })))];
  const runs = Object.entries(labels?.run || {}).filter(([id]) => id !== '—').map(([id, c]) => ({ value: id, label: runNames[id] || id, hint: `${c} rows` }));

  return (
    <div className="page-pad">
      <PageHead title="Decision traces" actions={<>
        {sources.length > 1 && <div className="w-48"><Dropdown value={source || 'store'} onChange={v => setSource(v === 'store' ? '' : v)} options={sources.map((s: any) => ({ value: s.name, label: s.label }))} /></div>}
        <TimePicker value={range} onChange={setRange} />
        <Btn kind={live ? 'secondary' : 'tertiary'} onClick={() => setLive(!live)}>{live ? 'Stop live' : 'Live'}</Btn>
        <Btn onClick={() => setTick(t => t + 1)}>Run query</Btn>
      </>} />

      <div className="bg-white border border-[#e0e0e0] px-4 py-3 mb-4 flex flex-wrap items-center gap-2">
        {chips.map(c => (
          <span key={`${c.neg}${c.k}${c.v}`} className="inline-flex items-center h-8 pl-3 pr-1 bg-[#e0e0e0] text-[13px] text-[#161616]">
            <span className="text-[#525252]">{KEYS.find(x => x.key === c.k)?.label || c.k}</span><span className="mx-1 font-mono">{c.neg ? '!=' : '='}</span>{show(c.k, c.v)}
            <button type="button" aria-label="Remove filter" className="ml-1 h-6 w-6 hover:bg-[#c6c6c6]" onClick={() => toggle(c.k, c.v, c.neg)}>×</button>
          </span>))}
        <AddFilter labels={labels} show={show} onAdd={(k, v, neg) => toggle(k, v, neg)} />
        <input aria-label="Search lines" placeholder="Search rule, reason, outcome, ID" className={`${box} flex-1 min-w-[220px]`} value={textIn} onChange={e => setTextIn(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') setText(textIn.trim()); }} onBlur={() => setText(textIn.trim())} />
        {(chips.length > 0 || text) && <button type="button" className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setInc({}); setExc({}); setText(''); setTextIn(''); }}>Clear all</button>}
      </div>
      {error && <div className="mb-4"><Notice kind="error">{String((error as any).message)}</Notice></div>}

      <div className="grid gap-4 items-start xl:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="bg-white border border-[#e0e0e0] hidden xl:block">
          <div className="px-4 h-10 flex items-center text-[14px] font-semibold border-b border-[#e0e0e0]">Labels</div>
          {KEYS.map(({ key, label }) => { const vals = Object.entries(labels?.[key] || {}) as [string, number][]; const on = lbOpen === key || (inc[key] || []).length > 0; return (
            <div key={key} className="border-b border-[#e0e0e0] last:border-b-0">
              <button type="button" onClick={() => setLbOpen(lbOpen === key ? null : key)} className={`w-full px-4 h-10 flex items-center justify-between text-[14px] hover:bg-[#f4f4f4] ${on ? 'font-semibold' : ''}`}><span>{label}</span><span className="text-[12px] text-[#6f6f6f] tabular-nums">{vals.length}</span></button>
              {on && <div className="pb-2">{vals.sort((a, b) => b[1] - a[1]).slice(0, 40).map(([v, c]) => { const sel = (inc[key] || []).includes(v); return (
                <button key={v} type="button" onClick={() => toggle(key, v)} className={`w-full px-4 h-8 flex items-center justify-between gap-2 text-[13px] ${sel ? 'bg-[#edf5ff] text-[#0043ce]' : 'hover:bg-[#f4f4f4]'}`}>
                  <span className="truncate">{show(key, v)}</span><span className="text-[#6f6f6f] tabular-nums">{c.toLocaleString('en-US')}</span></button>); })}</div>}
            </div>); })}
        </aside>

        <main className="min-w-0 space-y-4">
          {res && <div className="text-[14px] text-[#161616] tabular-nums">
            <b>{n(res.total)}</b> lines · errors <b className={res.errors ? 'text-[#da1e28]' : ''}>{n(res.errors)}</b> ({res.total ? ((res.errors / res.total) * 100).toFixed(1) : '0.0'}%) · p50 <b>{n(res.p50)}</b> ms · p95 <b>{n(res.p95)}</b> ms
            <span className="text-[#6f6f6f]"> · {rangeLabel(range)} · step {res.stepMs >= 36e5 ? `${res.stepMs / 36e5} h` : `${res.stepMs / 6e4} min`} · {res.tookMs} ms · source {res.source === 'store' ? 'xRules decisions' : 'Loki'}</span>
          </div>}

          <section className="bg-white border border-[#e0e0e0]">
            <div className="px-4 h-10 flex items-center gap-4 text-[14px] font-semibold border-b border-[#e0e0e0]"><span>Volume by outcome</span>
              <span className="flex flex-wrap gap-x-4 font-normal text-[13px] text-[#525252]">{outcomes.map(o => <button key={o} type="button" onClick={() => toggle('outcome', o)} className="inline-flex items-center gap-1.5 hover:text-[#161616]"><i className="inline-block w-3 h-3" style={{ background: color(o, outcomes) }} />{o}</button>)}</span></div>
            <Bars rows={res?.volume || []} keys={outcomes} from={+from} to={+to} step={res?.stepMs || 60000} onZoom={zoom} />
          </section>

          <section className="bg-white border border-[#e0e0e0]">
            <div className="px-4 h-10 flex items-center gap-4 text-[14px] font-semibold border-b border-[#e0e0e0]"><span>Latency and errors</span>
              <span className="flex gap-4 font-normal text-[13px] text-[#525252]"><span className="inline-flex items-center gap-1.5"><i className="inline-block w-3 h-[2px] bg-[#0f62fe]" />p50 ms</span><span className="inline-flex items-center gap-1.5"><i className="inline-block w-3 h-[2px] bg-[#8a3ffc]" />p95 ms</span><span className="inline-flex items-center gap-1.5"><i className="inline-block w-3 h-3 bg-[#da1e28] opacity-40" />error rate</span></span></div>
            <Latency rows={res?.latency || []} from={+from} to={+to} step={res?.stepMs || 60000} onZoom={zoom} />
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            {[['outcome', 'Outcomes'], ['reason', 'Reasons'], ['arm', 'Champion and challenger'], ['rule', 'Rules']].map(([k, t]) => (
              <Breakdown key={k} title={t} rows={res?.breakdown?.[k] || []} total={res?.total || 0} label={v => show(k, v)} colorOf={k === 'outcome' ? (v => color(v, outcomes)) : undefined}
                selected={inc[k] || []} onPick={v => toggle(k, v)} onExclude={v => toggle(k, v, true)} />))}
          </div>

          <section className="bg-white border border-[#e0e0e0]">
            <div className="px-4 h-10 flex items-center text-[14px] font-semibold border-b border-[#e0e0e0]">Lines<span className="ml-2 font-normal text-[13px] text-[#6f6f6f]">{res && res.rows.length < res.total ? `newest ${res.rows.length} of ${n(res.total)}` : ''}</span></div>
            <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
              <table className="w-full text-[13px] tabular-nums">
                <thead className="sticky top-0"><tr className="bg-[#e0e0e0] text-left">{['Time', 'Kind', 'Product', 'Rule', 'Outcome', 'Reason', 'Arm', 'Environment', 'ms'].map(h => <th key={h} className="px-3 h-9 font-semibold whitespace-nowrap">{h}</th>)}</tr></thead>
                <tbody>{(res?.rows || []).map((r: any) => (
                  <tr key={r.id} onClick={() => setOpen({ kind: r.kind, id: r.id })} className={`cursor-pointer border-b border-[#e0e0e0] hover:bg-[#f4f4f4] ${open?.id === r.id ? 'bg-[#edf5ff]' : ''}`}>
                    <td className="px-3 h-9 whitespace-nowrap font-mono text-[12px]">{fmt(r.at)}</td>
                    <td className="px-3 whitespace-nowrap">{r.kind === 'simulation' ? <span title={r.runName || r.run}>Simulation</span> : 'Decision'}</td>
                    <td className="px-3 whitespace-nowrap">{r.product}</td>
                    <td className="px-3 whitespace-nowrap font-mono text-[12px]">{r.rule}</td>
                    <td className="px-3 whitespace-nowrap"><span className="inline-flex items-center gap-1.5"><i className="inline-block w-2 h-2" style={{ background: color(r.outcome, outcomes) }} />{r.outcome}</span></td>
                    <td className="px-3 whitespace-nowrap font-mono text-[12px]">{r.reason}</td>
                    <td className="px-3 whitespace-nowrap">{r.arm}</td>
                    <td className="px-3 whitespace-nowrap">{r.environment}</td>
                    <td className="px-3 whitespace-nowrap text-right">{n(r.ms)}</td>
                  </tr>))}</tbody>
              </table>
              {res && !res.rows.length && <div className="px-4 py-6 text-[14px] text-[#525252]">No lines in this time range</div>}
            </div>
          </section>

          <Compare projectId={projectId} runs={runs} value={cmp} onChange={setCmp} onOpen={(id) => setOpen({ kind: 'simulation', id })} />
        </main>
      </div>
      {open && <Detail projectId={projectId} ev={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function TimePicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  const r = resolve(value);
  const local = (d: Date) => new Date(+d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const [a, setA] = useState(local(r.from)); const [b, setB] = useState(local(r.to));
  useEffect(() => { const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as any)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  useEffect(() => { if (open) { const x = resolve(value); setA(local(x.from)); setB(local(x.to)); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen(!open)} className="h-10 px-4 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[14px] text-left min-w-[200px]">{rangeLabel(value)}</button>
      {open && (
        <div className="absolute right-0 z-40 mt-1 bg-white border border-[#e0e0e0] shadow-[0_2px_6px_rgba(0,0,0,.2)] w-[460px] grid grid-cols-[1fr_180px]">
          <div className="p-4 space-y-3 border-r border-[#e0e0e0]">
            <label className="block text-[12px] text-[#525252]">From<div className="mt-1"><DateTimeField value={a} onChange={setA} placeholder="" /></div></label>
            <label className="block text-[12px] text-[#525252]">To<div className="mt-1"><DateTimeField value={b} onChange={setB} placeholder="" /></div></label>
            <Btn onClick={() => { const f = new Date(a), t = new Date(b); if (!isNaN(+f) && !isNaN(+t) && f < t) { onChange({ from: f.toISOString(), to: t.toISOString() }); setOpen(false); } }}>Apply</Btn>
          </div>
          <div className="py-2">{QUICK.map(([k, l]) => <button key={k} type="button" onClick={() => { onChange({ from: k, to: 'now' }); setOpen(false); }} className={`w-full text-left px-4 h-9 text-[14px] hover:bg-[#e8e8e8] ${value.from === k && value.to === 'now' ? 'font-semibold' : ''}`}>{l}</button>)}</div>
        </div>)}
    </div>
  );
}

function AddFilter({ labels, show, onAdd }: { labels: any; show: (k: string, v: string) => string; onAdd: (k: string, v: string, neg: boolean) => void }) {
  const [open, setOpen] = useState(false); const [key, setKey] = useState('outcome'); const [neg, setNeg] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as any)) setOpen(false); }; document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h); }, []);
  const vals = Object.entries(labels?.[key] || {}).sort((a: any, b: any) => b[1] - a[1]) as [string, number][];
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen(!open)} className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]">Add filter</button>
      {open && (
        <div className="absolute left-0 z-40 mt-1 bg-white border border-[#e0e0e0] shadow-[0_2px_6px_rgba(0,0,0,.2)] w-[420px] p-3 space-y-2">
          <div className="grid grid-cols-[1fr_120px] gap-2">
            <Dropdown value={key} onChange={setKey} options={KEYS.map(k => ({ value: k.key, label: k.label }))} />
            <Dropdown value={neg ? '!=' : '='} onChange={v => setNeg(v === '!=')} options={[{ value: '=', label: 'is' }, { value: '!=', label: 'is not' }]} />
          </div>
          <div className="max-h-64 overflow-y-auto border border-[#e0e0e0]">
            {vals.map(([v, c]) => <button key={v} type="button" onClick={() => { onAdd(key, v, neg); setOpen(false); }} className="w-full px-3 h-9 flex justify-between gap-2 text-[13px] hover:bg-[#e8e8e8]"><span className="truncate">{show(key, v)}</span><span className="text-[#6f6f6f] tabular-nums">{c.toLocaleString('en-US')}</span></button>)}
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
function Bars({ rows, keys, from, to, step, onZoom }: { rows: { t: number; outcome: string; n: number }[]; keys: string[]; from: number; to: number; step: number; onZoom: (a: number, b: number) => void }) {
  const H = 120; const drag = useDrag(from, to, onZoom);
  const by = new Map<number, Record<string, number>>(); for (const r of rows) { const m = by.get(r.t) || {}; m[r.outcome] = (m[r.outcome] || 0) + r.n; by.set(r.t, m); }
  const max = Math.max(1, ...Array.from(by.values()).map((m: Record<string, number>) => Object.values(m).reduce((a: number, b: number) => a + b, 0)));
  const bw = Math.max(1, (step / (to - from)) * W - 1);
  const [hover, setHover] = useState<number | null>(null);
  return (
    <div className="px-4 pt-3 pb-2 relative">
      <svg viewBox={`0 0 ${W} ${H + 18}`} className="w-full h-[140px] select-none" preserveAspectRatio="none" {...drag.props}>
        <Axis from={from} to={to} h={H} />
        {Array.from(by.entries()).map(([t, m]) => { let y = H; const x = ((t - from) / (to - from)) * W; return (
          <g key={t} onMouseEnter={() => setHover(t)} onMouseLeave={() => setHover(null)}>{keys.filter(k => m[k]).map(k => { const h = (m[k] / max) * (H - 4); y -= h; return <rect key={k} x={x} y={y} width={bw} height={h} fill={color(k, keys)} />; })}</g>); })}
        {drag.sel && <rect x={Math.min(drag.sel.a, drag.sel.b)} y={0} width={Math.abs(drag.sel.b - drag.sel.a)} height={H} fill="#0f62fe" opacity={0.12} />}
      </svg>
      {hover !== null && by.get(hover) && <div className="absolute top-2 right-4 bg-[#393939] text-white text-[12px] px-3 py-2 tabular-nums pointer-events-none">
        <div>{fmt(hover)}</div>{Object.entries(by.get(hover)!).map(([k, v]) => <div key={k}>{k}: {v.toLocaleString('en-US')}</div>)}</div>}
    </div>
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
      <svg viewBox={`0 0 ${W} ${H + 18}`} className="w-full h-[140px] select-none" preserveAspectRatio="none" {...drag.props}>
        <Axis from={from} to={to} h={H} />
        {rows.filter(r => r.errors).map(r => { const h = (r.errors / Math.max(1, r.n)) * H; return <rect key={r.t} x={((r.t - from) / (to - from)) * W} y={H - h} width={bw} height={h} fill="#da1e28" opacity={0.25}><title>{`${fmt(r.t)} · ${((r.errors / r.n) * 100).toFixed(1)}% errors`}</title></rect>; })}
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
      <div className="px-4 h-10 flex items-center text-[14px] font-semibold border-b border-[#e0e0e0]">{title}</div>
      <div className="max-h-[280px] overflow-y-auto">
        {rows.slice(0, 15).map(r => (
          <div key={r.value} className={`group grid grid-cols-[minmax(0,1fr)_120px_64px_28px] items-center gap-3 px-4 h-9 text-[13px] border-b border-[#f4f4f4] ${selected.includes(r.value) ? 'bg-[#edf5ff]' : 'hover:bg-[#f4f4f4]'}`}>
            <button type="button" onClick={() => onPick(r.value)} className="text-left truncate" title={`Show only ${label(r.value)}`}>{label(r.value)}</button>
            <div className="h-2 bg-[#e0e0e0]"><div className="h-2" style={{ width: `${(r.n / max) * 100}%`, background: colorOf ? colorOf(r.value) : '#0f62fe' }} /></div>
            <span className="text-right tabular-nums">{r.n.toLocaleString('en-US')} <span className="text-[#6f6f6f]">{total ? Math.round((r.n / total) * 100) : 0}%</span></span>
            <button type="button" aria-label={`Hide ${label(r.value)}`} title="Hide this value" onClick={() => onExclude(r.value)} className="h-7 w-7 text-[#6f6f6f] opacity-0 group-hover:opacity-100 hover:bg-[#e0e0e0]">−</button>
          </div>))}
        {!rows.length && <div className="px-4 py-4 text-[13px] text-[#6f6f6f]">Nothing in this time range</div>}
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- one line in full
function Detail({ projectId, ev, onClose }: { projectId: string; ev: { kind: string; id: string }; onClose: () => void }) {
  const { data: d, error } = useQuery({ queryKey: ['ex-ev', ev.kind, ev.id], queryFn: () => api.get<any>(`/platform/explore/event/${ev.kind}/${ev.id}`) });
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [onClose]);
  const out = d?.output || {};
  const steps: any[] = d?.why || (Array.isArray(d?.trace) ? d.trace : []);
  return (
    <div className="fixed inset-y-0 right-0 z-50 w-[min(640px,100vw)] bg-white border-l border-[#e0e0e0] shadow-[-2px_0_8px_rgba(0,0,0,.15)] flex flex-col">
      <div className="px-5 h-14 flex items-center justify-between border-b border-[#e0e0e0]">
        <div className="min-w-0"><div className="text-[16px] truncate">{d?.name || (ev.kind === 'simulation' ? 'Simulation row' : 'Decision')}</div><div className="text-[12px] text-[#6f6f6f] font-mono truncate">{ev.kind} · {ev.id}{d?.idx !== undefined ? ` · row ${d.idx + 1}` : ''}</div></div>
        <button type="button" aria-label="Close" onClick={onClose} className="h-10 w-10 text-[20px] hover:bg-[#e8e8e8]">×</button>
      </div>
      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 text-[14px]">
        {error && <Notice kind="error">{String((error as any).message)}</Notice>}
        {d && <>
          <div className="grid grid-cols-[140px_1fr] gap-y-1.5">
            <span className="text-[#525252]">Outcome</span><span>{out.outcome ?? out.body?.outcome ?? (out.passed === false ? 'fail' : out.passed === true ? 'pass' : '—')}</span>
            <span className="text-[#525252]">Reason</span><span className="font-mono text-[13px]">{out.reason || (out.reasons || []).join(', ') || '—'}{out.reasonText ? ` · ${out.reasonText}` : ''}</span>
            <span className="text-[#525252]">Took</span><span>{n(d.ms)} ms</span>
            {d.run && <><span className="text-[#525252]">Simulation run</span><span>{d.run.name || d.run.id}</span></>}
            {d.error && <><span className="text-[#525252]">Error</span><span className="text-[#da1e28]">{d.error}</span></>}
          </div>
          {d.executionPage && <Link className="text-[#0f62fe]" href={`/p/${projectId}/executions/${d.id}`}>Open the full trace</Link>}
          {steps.length > 0 && <div>
            <div className="text-[14px] font-semibold mb-2">Why</div>
            <div className="border border-[#e0e0e0]">{steps.map((s: any, i: number) => (
              <div key={i} className="px-3 py-2 border-b border-[#e0e0e0] last:border-b-0 grid grid-cols-[28px_minmax(0,1fr)] gap-2">
                <span className="text-[#6f6f6f] tabular-nums">{i + 1}</span>
                <div className="min-w-0">
                  <div className={s.error || s.status === 'error' ? 'text-[#da1e28]' : ''}>{s.name || s.label || s.nodeId || s.kind}{s.ms !== undefined ? <span className="text-[#6f6f6f]"> · {s.ms} ms</span> : null}</div>
                  {s.lines?.length ? <div className="text-[13px] text-[#525252]">Lines {s.lines.join(', ')} matched</div> : null}
                  {s.added?.length ? <div className="text-[13px]">Added <span className="font-mono">{s.added.join(', ')}</span></div> : null}
                  {s.cleared?.length ? <div className="text-[13px]">Cleared <span className="font-mono">{s.cleared.join(', ')}</span></div> : null}
                  {s.decision ? <div className="text-[13px]">Set the decision to {s.decision}</div> : null}
                  {s.error ? <div className="text-[13px] text-[#da1e28]">{s.error}</div> : null}
                </div>
              </div>))}</div>
          </div>}
          <Json title="Input" v={d.input} />
          <Json title="Output" v={d.output} />
        </>}
      </div>
    </div>
  );
}
const Json = ({ title, v }: { title: string; v: any }) => (
  <div><div className="text-[14px] font-semibold mb-2">{title}</div><pre className="bg-[#f4f4f4] p-3 text-[12px] font-mono overflow-x-auto max-h-[320px]">{JSON.stringify(v, null, 2)}</pre></div>
);

// ---------------------------------------------------------------- two runs side by side
function Compare({ projectId, runs, value, onChange, onOpen }: { projectId: string; runs: { value: string; label: string; hint: string }[]; value: { a: string; b: string }; onChange: (v: { a: string; b: string }) => void; onOpen: (rowId: string) => void }) {
  const { data: c, error } = useQuery({ queryKey: ['ex-cmp', value.a, value.b], queryFn: () => api.get<any>(`/platform/explore/compare?project_id=${projectId}&a=${value.a}&b=${value.b}`), enabled: !!value.a && !!value.b && value.a !== value.b });
  const rows = (k: 'outcome' | 'reason') => { const keys = Array.from(new Set([...(c?.a?.[k] || []), ...(c?.b?.[k] || [])].map((x: any) => x.value))); const get = (s: any, v: string) => (s?.[k] || []).find((x: any) => x.value === v)?.n || 0; return keys.map(v => ({ v, a: get(c?.a, v), b: get(c?.b, v) })).sort((x, y) => (y.a + y.b) - (x.a + x.b)); };
  return (
    <section className="bg-white border border-[#e0e0e0]">
      <div className="px-4 h-10 flex items-center text-[14px] font-semibold border-b border-[#e0e0e0]">Compare simulation runs</div>
      <div className="p-4 grid gap-4 md:grid-cols-2">
        <div><div className="text-[12px] text-[#525252] mb-1.5">Run A</div><Dropdown value={value.a} onChange={a => onChange({ ...value, a })} options={runs} placeholder="Choose a run" /></div>
        <div><div className="text-[12px] text-[#525252] mb-1.5">Run B</div><Dropdown value={value.b} onChange={b => onChange({ ...value, b })} options={runs} placeholder="Choose a run" /></div>
      </div>
      {error && <div className="px-4 pb-4"><Notice kind="error">{String((error as any).message)}</Notice></div>}
      {c && <div className="px-4 pb-4 space-y-4">
        <table className="w-full text-[13px] tabular-nums">
          <thead><tr className="bg-[#e0e0e0] text-left"><th className="px-3 h-9 font-semibold" /><th className="px-3 font-semibold">{c.a.name || 'Run A'}</th><th className="px-3 font-semibold">{c.b.name || 'Run B'}</th></tr></thead>
          <tbody>
            {[['Rows', 'total'], ['Errors', 'errors'], ['p50 ms', 'p50'], ['p95 ms', 'p95']].map(([l, k]) => <tr key={k} className="border-b border-[#e0e0e0]"><td className="px-3 h-9 text-[#525252]">{l}</td><td className="px-3">{n(c.a[k])}</td><td className="px-3">{n(c.b[k])}</td></tr>)}
            <tr><td colSpan={3} className="px-3 h-9 font-semibold bg-[#f4f4f4]">Outcomes</td></tr>
            {rows('outcome').map(r => <tr key={`o${r.v}`} className="border-b border-[#e0e0e0]"><td className="px-3 h-9">{r.v}</td><td className="px-3">{r.a.toLocaleString('en-US')}</td><td className="px-3">{r.b.toLocaleString('en-US')} <span className={r.b - r.a > 0 ? 'text-[#198038]' : r.b - r.a < 0 ? 'text-[#da1e28]' : 'text-[#6f6f6f]'}>{r.b - r.a > 0 ? '+' : ''}{(r.b - r.a).toLocaleString('en-US')}</span></td></tr>)}
            <tr><td colSpan={3} className="px-3 h-9 font-semibold bg-[#f4f4f4]">Reasons</td></tr>
            {rows('reason').slice(0, 15).map(r => <tr key={`r${r.v}`} className="border-b border-[#e0e0e0]"><td className="px-3 h-9 font-mono text-[12px]">{r.v}</td><td className="px-3">{r.a.toLocaleString('en-US')}</td><td className="px-3">{r.b.toLocaleString('en-US')} <span className="text-[#6f6f6f]">{r.b - r.a > 0 ? '+' : ''}{(r.b - r.a).toLocaleString('en-US')}</span></td></tr>)}
          </tbody>
        </table>
        <div className="text-[14px]">{c.matched ? <>Same rows in both runs: <b>{n(c.matched)}</b> · answer changed: <b>{n(c.changed)}</b>{c.moves.length ? <span className="text-[#525252]"> · {c.moves.slice(0, 4).map((m: any) => `${m.move} ${m.n}`).join(' · ')}</span> : null}</> : 'The two runs have no rows in common'}</div>
        {c.examples.length > 0 && <table className="w-full text-[13px] tabular-nums">
          <thead><tr className="bg-[#e0e0e0] text-left">{['Row', 'A outcome', 'A reason', 'B outcome', 'B reason'].map(h => <th key={h} className="px-3 h-9 font-semibold">{h}</th>)}</tr></thead>
          <tbody>{c.examples.slice(0, 50).map((x: any) => (
            <tr key={x.idx} className="border-b border-[#e0e0e0] hover:bg-[#f4f4f4]">
              <td className="px-3 h-9">{x.idx + 1}</td>
              <td className="px-3"><button type="button" className="text-[#0f62fe] hover:underline" onClick={() => onOpen(x.a.id)}>{x.a.outcome}</button></td><td className="px-3 font-mono text-[12px]">{x.a.reason}</td>
              <td className="px-3"><button type="button" className="text-[#0f62fe] hover:underline" onClick={() => onOpen(x.b.id)}>{x.b.outcome}</button></td><td className="px-3 font-mono text-[12px]">{x.b.reason}</td>
            </tr>))}</tbody>
        </table>}
      </div>}
    </section>
  );
}
