'use client';
import { appLocale } from '@/lib/locale';
// One dashboard: view, or edit with a panel of widgets (ported from Case-Management's dashboards/[id]/page.tsx).
// Widgets sit on a 24-column grid; drag the title to move, the corner to resize. Every number comes from the server
// (POST /platform/dashboards/query). Clicking a bar or a row filters every widget by that value (shown as a chip).
// Used by the Dashboards pages, the Simulation results step and Monitor.
import './dash.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api, projectsApi } from '@/lib/api';
import { Btn, PageHead } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { GroupedBars, Lines } from './charts';
import { AGGS, Dash, DashVar, Field, Measure, OPS, Pos, Report, Result, Rule, SOURCES, Widget, WIDGET_TYPES, Annotation, Calc } from './model';

const COLORS = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];
const ROW_H = 36;
const RANGES = [['now-1h', 'Last hour'], ['now-6h', 'Last 6 hours'], ['now-24h', 'Last 24 hours'], ['now-7d', 'Last 7 days'], ['now-30d', 'Last 30 days'], ['now-90d', 'Last 90 days']];
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const overlap = (a: Pos, b: Pos) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const fmtNum = (v: unknown, rate = false): string => (typeof v === 'number' ? (rate ? `${(v * 100).toFixed(1)}%` : v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) < 10 ? 3 : 0 })) : v == null || v === '' ? '—' : String(v));
const isRate = (label: string, w: Widget) => /rate|share/i.test(label) || (w.measures || []).some(m => m.agg === 'rate' && label.startsWith(m.label));

/** Dashboards are kept by whoever may change the project, a viewer only looks (platform/dashboards save asks the same). */
export function useMayKeep(projectId: string) {
  const { data } = useQuery({ queryKey: ['project', projectId], queryFn: () => projectsApi.get(projectId), enabled: !!projectId && !projectId.startsWith('_'), staleTime: 60_000 });
  return !!(data as any)?.myRole && (data as any).myRole !== 'VIEWER';
}

export function Dashboard({ projectId, initial, embedded, onSaved, runs, versions }: {
  projectId: string; initial: Dash; embedded?: boolean; onSaved?: (d: Dash) => void;
  /** simulation results: runs to compare with (same product) and how many versions the run has */
  runs?: { value: string; label: string }[]; versions?: number;
}) {
  const [d, setD] = useState<Dash>(() => ({ ...initial, widgets: layout(initial.widgets || []) }));
  const [edit, setEdit] = useState(false); const mayKeep = useMayKeep(projectId);
  const [sel, setSel] = useState(-1);
  const [tab, setTab] = useState<'widgets' | 'settings'>('widgets');
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState<string>();
  const [err, setErr] = useState<string>();
  const [tick, setTick] = useState(0);
  const [picks, setPicks] = useState<Rule[]>([]);
  const [vars, setVars] = useState<Record<string, string[]>>({});
  const [varOpts, setVarOpts] = useState<Record<string, string[]>>({});
  const [fields, setFields] = useState<Field[]>([]);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [marks, setMarks] = useState<{ t: number; text: string }[]>([]);
  const grid = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ i: number; mode: 'move' | 'size'; x0: number; y0: number; pos: Pos } | null>(null);
  useEffect(() => { setD({ ...initial, widgets: layout(initial.widgets || []) }); setDirty(false); setPicks([]); }, [initial]);
  const sim = d.source.kind === 'simulation';
  const srcKey = JSON.stringify(d.source);
  useEffect(() => { api.post<any>('/platform/dashboards/fields', { projectId, source: d.source }).then(r => { setFields(r.fields || []); setTokens(r.tokens || {}); }).catch(() => setFields([])); }, [projectId, srcKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // variables: values from the data or a fixed list
  const varKey = JSON.stringify([d.variables, srcKey, d.from, d.to]);
  useEffect(() => {
    (async () => {
      const opts: Record<string, string[]> = {}; const vals = { ...vars };
      for (const v of d.variables || []) {
        opts[v.name] = v.type === 'values' && v.field ? await api.post<string[]>('/platform/dashboards/values', { projectId, source: d.source, field: v.field, filter: { from: d.from, to: d.to } }).catch(() => []) : v.options || [];
        if (!vals[v.name]) vals[v.name] = v.default?.length ? v.default : v.includeAll ? ['$__all'] : opts[v.name].slice(0, v.type === 'textbox' ? 0 : 1);
      }
      setVarOpts(opts); setVars(vals);
    })();
  }, [varKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const annKey = JSON.stringify([d.annotations, d.from, d.to, tick]);
  useEffect(() => {
    if (!(d.annotations || []).some(a => !a.hidden && a.action) || sim) { setMarks([]); return; }
    api.post<{ t: number; text: string }[]>('/platform/dashboards/marks', { projectId, annotations: d.annotations, from: d.from, to: d.to }).then(setMarks).catch(() => setMarks([]));
  }, [annKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!d.refresh || edit || sim) return; const h = setInterval(() => setTick(x => x + 1), Math.max(10, d.refresh) * 1000); return () => clearInterval(h); }, [d.refresh, edit, sim]);
  // drag and resize on the 24-column grid
  useEffect(() => {
    if (!drag) return;
    const cell = () => { const g = grid.current!.getBoundingClientRect(); return { cw: (g.width + 8) / 24, rh: ROW_H + 8 }; };
    const mv = (ev: PointerEvent) => {
      const { cw, rh } = cell();
      const dx = Math.round((ev.clientX - drag.x0) / cw), dy = Math.round((ev.clientY - drag.y0) / rh);
      const p = drag.mode === 'move' ? { ...drag.pos, x: clamp(drag.pos.x + dx, 0, 24 - drag.pos.w), y: Math.max(0, drag.pos.y + dy) }
        : { ...drag.pos, w: clamp(drag.pos.w + dx, 3, 24 - drag.pos.x), h: Math.max(3, drag.pos.h + dy) };
      setD(cur => ({ ...cur, widgets: cur.widgets.map((w, j) => (j === drag.i ? { ...w, pos: p } : w)) }));
    };
    const up = () => { setD(cur => ({ ...cur, widgets: compact(cur.widgets, drag.i) })); setDrag(null); setDirty(true); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
    return () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
  }, [drag]);

  const upd = (p: Partial<Dash>) => { setD(cur => ({ ...cur, ...p })); setDirty(true); setMsg(undefined); };
  const updW = (i: number, p: Partial<Widget>) => upd({ widgets: d.widgets.map((w, j) => (j === i ? { ...w, ...p } : w)) });
  const bottom = () => d.widgets.reduce((m, w) => Math.max(m, (w.pos?.y ?? 0) + (w.pos?.h ?? 0)), 0);
  const add = (type: string) => {
    const base = WIDGET_TYPES.find(x => x.value === type)!;
    const first = fields.find(f => f.type === 'text' || f.type === 'bool')?.value; const time = fields.find(f => f.type === 'time')?.value;
    const w: Widget = { id: `w${Date.now().toString(36)}`, type, title: base.label,
      ...(type === 'chart' ? { chart: 'bars', groupBy: time || first, measures: [{ label: 'Rows', agg: 'count' }] } : {}),
      ...(type === 'figures' ? { measures: [{ label: 'Rows', agg: 'count' }] } : {}),
      ...(type === 'pivot' ? { groupBy: first, splitBy: fields.filter(f => f.type === 'text')[1]?.value, measures: [{ label: 'Rows', agg: 'count' }] } : {}),
      ...(type === 'hist' ? { groupBy: fields.find(f => f.type === 'num')?.value, bins: 15, measures: [{ label: 'Rows', agg: 'count' }] } : {}),
      ...(type === 'dist' ? { groupBy: fields.find(f => f.value.startsWith('v*.') && f.type === 'num')?.value, bins: 15, measures: [{ label: 'Rows', agg: 'count' }] } : {}),
      ...(type === 'table' ? { groupBy: first, measures: [{ label: 'Rows', agg: 'count' }], chart: 'table' } : {}),
      ...(type === 'swap' ? { vs: 2, minVersions: 2 } : {}), ...(type === 'stream' ? { limit: 50 } : {}), ...(type === 'text' ? { text: '' } : {}),
      pos: { x: 0, y: bottom(), w: type === 'figures' ? 8 : type === 'stream' ? 24 : 12, h: type === 'text' ? 4 : 8 } };
    upd({ widgets: [...d.widgets, w] }); setSel(d.widgets.length);
  };
  const save = async (asNew = false) => {
    setErr(undefined);
    try {
      const x = await api.post<Dash>('/platform/dashboards', { ...d, id: asNew || d.starter ? undefined : d.id, projectId, starter: undefined });
      setD({ ...x, source: d.source, widgets: layout(x.widgets) }); setDirty(false); setMsg('Saved'); onSaved?.(x);
    } catch (e: any) { setErr(e.message); }
  };
  const exportXlsx = async () => {
    setMsg('Preparing the Excel file');
    try {
      const r = await api.post<{ fileName: string; base64: string }>('/platform/dashboards/export', { projectId, dashboard: d, filter: { from: d.from, to: d.to, where: [...(d.where || []), ...picks], vars, calc: d.calc } });
      const a = document.createElement('a'); a.href = `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${r.base64}`; a.download = r.fileName; a.click(); setMsg(undefined);
    } catch (e: any) { setMsg(undefined); setErr(e.message); }
  };
  const cur = d.widgets[sel];
  const filter = { from: d.from, to: d.to, where: [...(d.where || []), ...picks], vars, calc: d.calc };
  const pick = (w: Widget, value: string, field = w.groupBy) => {
    if (!field || edit) return;
    const f = fields.find(x => x.value === field); if (f?.type === 'time') return;
    const band = value.match(/^(-?[\d,.]+) to < (-?[\d,.]+)$/);
    const rule: Rule = band ? { field, op: 'between', value: [Number(band[1].replace(/,/g, '')), Number(band[2].replace(/,/g, ''))] } : { field, op: 'eq', value };
    if (field.includes('v*')) return;   // a group of every version is not one field
    setPicks(p => [...p.filter(r => r.field !== field), rule]);
  };
  const label = (field?: string) => fields.find(f => f.value === field)?.label || field || '';
  const ruleText = (r: Rule) => `${label(r.field)} ${OPS.find(o => o.value === r.op)?.label || r.op} ${Array.isArray(r.value) ? (r.op === 'between' ? r.value.join(' to ') : r.value.join(', ')) : r.value ?? ''}`;
  const visible = d.widgets.filter(w => sim ? (!w.minVersions || (versions ?? 1) >= w.minVersions) && (!w.maxVersions || (versions ?? 1) <= w.maxVersions) || edit : true);

  return (
    <div className={`db${edit ? ' db-edit' : ''}`}>
      {/* a page of its own has the head of every page; inside another page it is a heading there */}
      {!embedded ? <PageHead title={edit ? <input className="fb-name" value={d.name} onChange={x => upd({ name: x.target.value })} aria-label="Dashboard name" /> : d.name} status={msg && <span className="text-[13px] text-[#198038]">{msg}</span>}
        sub={<><Link href={`/p/${projectId}/dashboards`} className="text-[#0f62fe] hover:underline">Dashboards</Link> · {SOURCES.find(s => s.value === d.source.kind)?.label}{d.shared ? ' · shared with the team' : ' · only you'}{d.template ? ' · template' : ''}</>}
        actions={edit && <Btn kind="ghost" className="db-noprint" onClick={() => { setEdit(false); setSel(-1); }}>View</Btn>}
        more={[
          { label: 'Save as new', hidden: !edit || !d.id || !!d.starter, onClick: () => { save(true); } },
          // the menu is closed before the page is printed
          { label: 'Print or save as PDF', hidden: edit, onClick: () => { setTimeout(() => window.print(), 50); } },
          { label: 'Download Excel', hidden: edit, onClick: () => { exportXlsx(); } },
        ]}
        primary={edit ? <Btn className="db-noprint" disabled={!dirty && !d.starter && !!d.id} onClick={() => save(false)}>Save</Btn> : mayKeep && <Btn className="db-noprint" onClick={() => setEdit(true)}>Edit</Btn>} />
      : <div className="db-head">
        <div className="db-titles">
          {edit ? <input className="fb-name" value={d.name} onChange={x => upd({ name: x.target.value })} aria-label="Dashboard name" /> : <h2 className="text-[20px] font-normal m-0">{d.name}</h2>}
        </div>
        <span className="fb-sp" />
        {msg && <span className="small" style={{ color: 'var(--st-pass)' }}>{msg}</span>}
        {mayKeep && <div className="fb-seg db-noprint"><button className={!edit ? 'on' : ''} onClick={() => { setEdit(false); setSel(-1); }}>View</button><button className={edit ? 'on' : ''} onClick={() => setEdit(true)}>Edit</button></div>}
        {edit ? <>
          {d.id && !d.starter && <button className="btn-s" onClick={() => save(true)}>Save as new</button>}
          <button className="h-9 rounded px-3.5 bg-[#0f62fe] text-white text-[13px] disabled:opacity-40" disabled={!dirty && !d.starter && !!d.id} onClick={() => save(false)}>Save</button>
        </> : <span className="db-noprint pe-row">
          <button className="btn-s" onClick={() => window.print()}>PDF</button>
          <button className="btn-s" onClick={exportXlsx}>Excel</button>
        </span>}
      </div>}
      {err && <div className="mb-3 text-[13px]" style={{ color: 'var(--st-fail)' }}>{err}</div>}
      <div className="db-filters">
        {!sim && <div className="dd-w"><Dropdown label="Period" value={d.from || 'now-24h'} onChange={v => upd({ from: v, to: 'now' })} options={RANGES.map(([value, label]) => ({ value, label }))} /></div>}
        {sim && runs && runs.length > 0 && <div className="dd-w"><Dropdown value={d.source.compareRunId || ''} placeholder="Compare with an earlier run" onChange={v => setD(cur => ({ ...cur, source: { ...cur.source, compareRunId: v || undefined } }))} options={[{ value: '', label: 'No earlier run' }, ...runs]} /></div>}
        {(d.variables || []).filter(v => !v.hidden).map(v => (
          <label key={v.name} className="db-var"><span>{v.label || v.name}</span>
            {v.type === 'textbox' ? <input value={vars[v.name]?.[0] ?? ''} onChange={x => setVars({ ...vars, [v.name]: [x.target.value] })} style={{ height: 36 }} />
              : <div className="dd-w"><Dropdown value={vars[v.name]?.[0] ?? ''} onChange={x => setVars({ ...vars, [v.name]: [x] })} options={[...(v.includeAll ? [{ value: '$__all', label: 'All' }] : []), ...(varOpts[v.name] || []).map(o => ({ value: o, label: o }))]} /></div>}
          </label>
        ))}
        {(d.where || []).map((w, i) => <span key={`w${i}`} className="wq-chip">{ruleText(w)}{edit && <button aria-label="Remove" onClick={() => upd({ where: (d.where || []).filter((_, j) => j !== i) })}>×</button>}</span>)}
        {picks.map((w, i) => <span key={`p${i}`} className="wq-chip">{ruleText(w)}<button aria-label="Remove" onClick={() => setPicks(picks.filter((_, j) => j !== i))}>×</button></span>)}
        {edit && <AddRule fields={fields} onAdd={x => upd({ where: [...(d.where || []), x] })} label="Filter for every widget" />}
        {(d.annotations || []).length > 0 && !sim && <span className="pe-row">{(d.annotations || []).map((a, i) => <button key={i} className={`ob-ck${a.hidden ? '' : ' on'}`} onClick={() => upd({ annotations: (d.annotations || []).map((x, j) => (j === i ? { ...x, hidden: !x.hidden } : x)) })}>{a.name}</button>)}</span>}
      </div>
      <div className="db-body">
        <div className="db-grid" ref={grid} style={{ gridAutoRows: ROW_H }}>
          {visible.map(w => { const i = d.widgets.indexOf(w); const pos = w.pos ?? { x: 0, y: 0, w: 12, h: 8 }; return (
            <section key={w.id ?? i} data-widget={w.id} className={`db-w${sel === i ? ' sel' : ''}`} style={{ gridColumn: `${pos.x + 1} / span ${pos.w}`, gridRow: `${pos.y + 1} / span ${pos.h}`, order: pos.y * 24 + pos.x }} onClick={() => edit && setSel(i)}>
              <h4 className={edit ? 'db-drag' : ''} onPointerDown={ev => { if (!edit || (ev.target as HTMLElement).closest('button')) return; ev.preventDefault(); setDrag({ i, mode: 'move', x0: ev.clientX, y0: ev.clientY, pos }); }}>
                <span>{titleOf(w.title, tokens)}</span>
                {!edit && w.type !== 'text' && <button className="btn-s db-pedit db-noprint" onClick={() => png(w, d.name)}>PNG</button>}
              </h4>
              <div className="db-wbody"><WidgetView projectId={projectId} source={d.source} w={w} filter={filter} tick={tick} marks={marks} onPick={(v, f) => pick(w, v, f)} edit={edit} /></div>
              {edit && <span className="db-rs" onPointerDown={ev => { ev.preventDefault(); ev.stopPropagation(); setDrag({ i, mode: 'size', x0: ev.clientX, y0: ev.clientY, pos }); }} />}
            </section>
          ); })}
          {!d.widgets.length && <div style={{ gridColumn: '1 / -1' }}><Empty boxed>{edit ? 'Add a widget from the panel' : 'This dashboard has no widgets yet'}</Empty></div>}
        </div>
        {edit && (
          <aside className="db-side">
            <div className="fb-seg" style={{ marginBottom: 12 }}><button className={tab === 'widgets' ? 'on' : ''} onClick={() => setTab('widgets')}>Widgets</button><button className={tab === 'settings' ? 'on' : ''} onClick={() => { setTab('settings'); setSel(-1); }}>Settings</button></div>
            {tab === 'settings' ? <DashSettings d={d} upd={upd} fields={fields} embedded={embedded} /> : <>
              <h3>Add</h3>
              <div className="fb-pal">{WIDGET_TYPES.filter(x => (!(x as any).sim || sim) && (!(x as any).live || d.source.kind === 'decisions')).map(x => <button key={x.value} onClick={() => add(x.value)}>{x.label}</button>)}</div>
              {cur && <WidgetEditor w={cur} fields={fields} sim={sim} versions={versions ?? 1} onChange={p => updW(sel, p)}
                onRemove={() => { upd({ widgets: compact(d.widgets.filter((_, j) => j !== sel)) }); setSel(-1); }}
                onDuplicate={() => upd({ widgets: [...d.widgets, { ...JSON.parse(JSON.stringify(cur)), id: `w${Date.now().toString(36)}`, pos: { ...(cur.pos ?? { x: 0, y: 0, w: 12, h: 8 }), y: bottom() } }] })} />}
              {sim && <CalcFields calc={d.calc || []} onChange={c => upd({ calc: c })} />}
            </>}
          </aside>
        )}
      </div>
    </div>
  );
}

/** a starter's title with the run's own words ($segment → Application.Channel) */
const titleOf = (t: string, tokens: Record<string, string>) => Object.entries(tokens).reduce((s, [k, v]) => s.split(k).join(String(v).replace(/^in\./, '').replace(/^v1\./, '').replace(/_/g, ' ')), t || '');

/** a widget's chart as a PNG file (its SVG drawn on a canvas at twice the size) */
function png(w: Widget, dash: string) {
  const el = document.querySelector(`[data-widget="${w.id}"] svg`) as SVGSVGElement | null;
  if (!el) { window.print(); return; }
  const xml = new XMLSerializer().serializeToString(el); const box = el.viewBox.baseVal; const img = new Image();
  img.onload = () => { const c = document.createElement('canvas'); c.width = (box.width || 640) * 2; c.height = (box.height || 200) * 2; const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height); const a = document.createElement('a'); a.href = c.toDataURL('image/png'); a.download = `${dash} - ${w.title}.png`.replace(/[^\w .-]+/g, ' '); a.click(); };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml.replace(/var\(--series-(\d)\)/g, (_m, k) => ['#6929c4', '#1192e8', '#005d5d', '#9f1853', '#fa4d56', '#570408', '#198038', '#002d9c'][Number(k) - 1]))}`;
}

/** Gives widgets without a place one on the 24-column grid. */
function layout(ws: Widget[]): Widget[] {
  let x = 0, y = 0, rowH = 0;
  return compact(ws.map(w => {
    if (w.pos) return w;
    const width = 12, h = w.type === 'text' ? 4 : 8;
    if (x + width > 24) { x = 0; y += rowH; rowH = 0; }
    const pos = { x, y, w: width, h }; x += width; rowH = Math.max(rowH, h);
    return { ...w, pos };
  }));
}
/** Moves widgets up into free space and pushes overlapping ones down. */
function compact(ws: Widget[], moved = -1): Widget[] {
  const order = ws.map((_, i) => i).sort((a, b) => { if (a === moved) return -1; if (b === moved) return 1; const pa = ws[a].pos!, pb = ws[b].pos!; return pa.y - pb.y || pa.x - pb.x; });
  const placed: Pos[] = []; const res = ws.slice();
  for (const i of order) {
    const p = { ...(ws[i].pos ?? { x: 0, y: 0, w: 12, h: 8 }) };
    if (i !== moved) while (p.y > 0 && !placed.some(q => overlap({ ...p, y: p.y - 1 }, q))) p.y--;
    while (placed.some(q => overlap(p, q))) p.y++;
    placed.push(p); res[i] = { ...ws[i], pos: p };
  }
  return res;
}

// ------------------------------------------------------------------------------------------- one widget
function WidgetView({ projectId, source, w, filter, tick, marks, onPick, edit }: { projectId: string; source: Dash['source']; w: Widget; filter: any; tick: number; marks: { t: number; text: string }[]; onPick: (v: string, field?: string) => void; edit: boolean }) {
  const [res, setRes] = useState<Result | null>(null);
  const [err, setErr] = useState<string>();
  const key = JSON.stringify([w.type, w.measures, w.groupBy, w.splitBy, w.where, w.bins, w.limit, w.compare, w.vs, w.minVersions, source, filter, tick]);
  useEffect(() => {
    if (w.type === 'text') return;
    let dead = false; setRes(null);
    api.post<Result>('/platform/dashboards/query', { projectId, source, widget: w, filter }).then(x => { if (!dead) { setRes(x); setErr(undefined); } }).catch(x => !dead && setErr(x.message));
    return () => { dead = true; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (w.type === 'text') return <div className="db-text">{w.text}</div>;
  if (err) return <div className="small" style={{ color: 'var(--st-fail)' }}>{err}</div>;
  if (!res) return <div className="db-wait">Working out the numbers</div>;
  if (res.hidden) return <div className="small muted">{edit ? 'Shown when the run compares versions' : ''}</div>;
  if (!res.rows?.length) return <div className="small muted">{res.note || 'No data for this period'}</div>;
  if (w.type === 'figures') return <Figures w={w} res={res} />;
  if (w.type === 'swap') return <Swap res={res} />;
  if (w.type === 'stream') return <Stream projectId={projectId} res={res} />;
  const rateCols = res.columns.slice(1).map(c => isRate(c, w));
  const fmt = (v: number) => (rateCols.every(Boolean) ? `${Math.round(v * 1000) / 10}%` : v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 2 : 0 }));
  const timeline = /^time\./.test(w.groupBy || '');
  const asChart = (w.type === 'chart' && (w.chart ?? 'bars') !== 'table') || w.type === 'hist' || w.type === 'dist';
  if (asChart && res.columns.length > 1) {
    const series = res.columns.slice(1).map((c, i) => ({ key: `${i}`, label: c, color: COLORS[i % COLORS.length] }));
    const data = res.rows.map(r => ({ x: String(r[0]), values: Object.fromEntries(series.map((s, i) => [s.key, Number(r[i + 1]) || 0])) }));
    const xl = (x: string) => (timeline && /^\d{4}-\d{2}-\d{2}/.test(x) ? (x.length > 10 ? x.slice(11) : new Date(x).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short' })) : x.length > 16 ? `${x.slice(0, 15)}…` : x);
    const mk = timeline ? marks.map(m => ({ i: data.findIndex(p => +new Date(p.x.replace(' ', 'T')) >= m.t), text: m.text })).filter(m => m.i >= 0) : [];
    return w.chart === 'lines' ? <Lines data={data} series={series} xLabel={xl} fmt={fmt} onPick={x => onPick(x)} marks={mk} /> : <GroupedBars data={data} series={series} xLabel={xl} fmt={fmt} onPick={x => onPick(x)} />;
  }
  return (
    <div className="db-scroll"><table className="db-tbl"><thead><tr>{res.columns.map((c, i) => <th key={i} className={i ? 'r' : ''}>{i === 0 ? '' : c}</th>)}</tr></thead>
      <tbody>{res.rows.map((r, i) => <tr key={i} className="pick" onClick={() => onPick(String(r[0]))}>{r.map((v, j) => <td key={j} className={j ? 'r' : ''}>{j ? fmtNum(v, rateCols[j - 1]) : fmtNum(v)}</td>)}</tr>)}</tbody></table>
      {res.note && <div className="small muted">{res.note}</div>}</div>
  );
}

/** key figures; with one figure per version ("Approval rate · Live"), versions side by side and the change from the first */
function Figures({ w, res }: { w: Widget; res: Result }) {
  const byVersion = res.columns[2] === 'Version';
  const rows = res.rows.map(r => ({ label: String(r[0]), v: r[1] as number | null, prev: !byVersion && r.length > 2 ? (r[2] as number | null) : undefined }));
  const split = res.rows.map(r => ({ m: String(r[0]), ver: byVersion ? String(r[2]) : '', v: r[1] as number | null }));
  const vers = Array.from(new Set(split.map(x => x.ver))).filter(Boolean);
  if (vers.length > 1) {
    const ms = Array.from(new Set(split.map(x => x.m)));
    return (
      <table className="kt-db"><thead><tr><th /> {vers.map(v => <th key={v}>{v}</th>)}</tr></thead><tbody>{ms.map(m => {
        const vals = vers.map(v => split.find(x => x.m === m && x.ver === v)?.v ?? null); const rate = isRate(m, w);
        return <tr key={m}><td>{m}</td>{vals.map((v, i) => { const d = i > 0 && v != null && vals[0] != null ? v - (vals[0] as number) : null; return <td key={i} className="r">{fmtNum(v, rate)}{d != null && d !== 0 && <div className="d">{d > 0 ? '+' : '−'}{rate ? `${Math.abs(d * 100).toFixed(1)} pts` : fmtNum(Math.abs(d))}</div>}</td>; })}</tr>;
      })}</tbody></table>
    );
  }
  return (
    <table className="kt-db"><tbody>{rows.map((r, i) => {
      const rate = isRate(r.label, w); const delta = r.prev != null && r.v != null && r.prev ? Math.round(((r.v - r.prev) / Math.abs(r.prev)) * 100) : null;
      return <tr key={i}><td>{r.label}</td><td className="r">{fmtNum(r.v, rate)}{r.prev !== undefined && <div className="d">previous {fmtNum(r.prev, rate)}{delta !== null ? ` · ${delta >= 0 ? '+' : '−'}${Math.abs(delta)}%` : ''}</div>}</td></tr>;
    })}</tbody></table>
  );
}
/** approved / declined by the first version against the other: the moves are the off-diagonal cells */
function Swap({ res }: { res: Result }) {
  const n = (k: string) => Number(res.rows.find(r => r[0] === k)?.[1] ?? 0);
  const [a, b] = String(res.columns[0]).split(' → ');
  return (
    <table className="db-swap"><thead><tr><th>{a} \ {b}</th><th>Approved</th><th>Declined</th></tr></thead><tbody>
      <tr><th>Approved</th><td>{n('Approved both').toLocaleString('en-US')}</td><td className="move">{n('Approved → declined').toLocaleString('en-US')}</td></tr>
      <tr><th>Declined</th><td className="move">{n('Declined → approved').toLocaleString('en-US')}</td><td>{n('Declined both').toLocaleString('en-US')}</td></tr>
    </tbody></table>
  );
}
/** the newest decisions as lines, each opening in Explore */
function Stream({ projectId, res }: { projectId: string; res: Result }) {
  const cols = res.columns.filter(c => c !== '_id'); const id = res.columns.indexOf('_id');
  return (
    <div className="db-scroll"><table className="db-tbl"><thead><tr>{cols.map(c => <th key={c}>{c}</th>)}<th /></tr></thead>
      <tbody>{res.rows.map((r, i) => <tr key={i}>{cols.map((c, j) => <td key={c} className={c.includes('ms') ? 'r' : ''}>{j === 0 && r[0] ? new Date(String(r[0])).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : fmtNum(r[res.columns.indexOf(c)])}</td>)}
        <td>{id >= 0 && <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/monitor/explore?q=${encodeURIComponent(String(r[id]))}`}>Why</Link>}</td></tr>)}</tbody></table></div>
  );
}

// ------------------------------------------------------------------------------------------- editing
function WidgetEditor({ w, fields, sim, versions, onChange, onRemove, onDuplicate }: { w: Widget; fields: Field[]; sim: boolean; versions: number; onChange: (p: Partial<Widget>) => void; onRemove: () => void; onDuplicate: () => void }) {
  const groupOpts = [{ value: '', label: '—' }, ...fields.map(f => ({ value: f.value, label: f.label, hint: f.group }))];
  const numOpts = fields.filter(f => f.type === 'num' || f.type === 'bool').map(f => ({ value: f.value, label: f.label, hint: f.group }));
  const single = w.type === 'pivot' || !!w.splitBy;
  return (
    <div>
      <div className="fb-selbar"><b>{w.title || '—'}</b><span className="fb-sp" /><button className="btn-s" onClick={onDuplicate}>Duplicate</button><button className="btn-s danger" onClick={onRemove}>Remove</button></div>
      <label className="fb-prop"><span>Title</span><input value={w.title} onChange={x => onChange({ title: x.target.value })} /></label>
      <div className="fb-prop"><span>Shown as</span><Dropdown value={w.type} onChange={v => onChange({ type: v })} options={WIDGET_TYPES.filter(x => (!(x as any).sim || sim)).map(x => ({ value: x.value, label: x.label }))} /></div>
      {w.type === 'text' && <label className="fb-prop"><span>Text</span><textarea rows={5} value={w.text ?? ''} onChange={x => onChange({ text: x.target.value })} /></label>}
      {w.type === 'swap' && <div className="fb-prop"><span>Version against the first</span><Dropdown value={String(w.vs || 2)} onChange={v => onChange({ vs: Number(v) })} options={Array.from({ length: Math.max(1, versions - 1) }, (_, i) => ({ value: String(i + 2), label: `Version ${i + 2}` }))} /></div>}
      {['chart', 'figures', 'pivot', 'hist', 'dist', 'table'].includes(w.type) && (
        <div className="fb-prop"><span>{w.type === 'figures' ? 'Figures' : 'Measures'}</span>
          {(w.measures ?? []).map((m, mi) => <MeasureRow key={mi} m={m} numbers={numOpts} fields={fields} single={single}
            onChange={p => onChange({ measures: (w.measures ?? []).map((x, j) => (j === mi ? { ...x, ...p } : x)) })}
            onRemove={() => onChange({ measures: (w.measures ?? []).filter((_, j) => j !== mi) })} />)}
          {!single && <button className="link" onClick={() => onChange({ measures: [...(w.measures ?? []), { label: 'Rows', agg: 'count' }] })}>+ {w.type === 'figures' ? 'Figure' : 'Measure'}</button>}
        </div>
      )}
      {['chart', 'pivot', 'hist', 'dist', 'table'].includes(w.type) && <>
        <div className="fb-prop"><span>{w.type === 'pivot' ? 'Rows' : 'Group by'}</span><Dropdown value={w.groupBy ?? ''} onChange={v => onChange({ groupBy: v || undefined })} options={groupOpts} /></div>
        {w.type !== 'hist' && w.type !== 'dist' && <div className="fb-prop"><span>{w.type === 'pivot' ? 'Columns' : 'Split by'}</span><Dropdown value={w.splitBy ?? ''} onChange={v => onChange({ splitBy: v || undefined })} options={groupOpts.filter(o => !o.value.includes('v*'))} /></div>}
        {(w.type === 'hist' || w.type === 'dist' || fields.find(f => f.value === w.groupBy)?.type === 'num') && <label className="fb-prop"><span>Bands of a number</span><input inputMode="numeric" value={w.bins ?? ''} placeholder="12" onChange={x => onChange({ bins: x.target.value === '' ? undefined : Number(x.target.value) })} /></label>}
      </>}
      {w.type === 'chart' && <div className="fb-prop"><span>Chart</span><div className="fb-seg">{[{ v: 'bars', l: 'Bars' }, { v: 'lines', l: 'Lines' }, { v: 'table', l: 'Table' }].map(x => <button key={x.v} className={(w.chart ?? 'bars') === x.v ? 'on' : ''} onClick={() => onChange({ chart: x.v })}>{x.l}</button>)}</div></div>}
      {w.type === 'figures' && !sim && <button type="button" className="fb-toggle" onClick={() => onChange({ compare: !w.compare })}><span>Compare with the previous period</span><i className={w.compare ? 'on' : ''} /></button>}
      {sim && <button type="button" className="fb-toggle" onClick={() => onChange({ minVersions: w.minVersions ? undefined : 2 })}><span>Show only when versions are compared</span><i className={w.minVersions ? 'on' : ''} /></button>}
      {['chart', 'pivot', 'table', 'stream'].includes(w.type) && <label className="fb-prop"><span>Rows shown</span><input inputMode="numeric" value={w.limit ?? ''} placeholder="50" onChange={x => onChange({ limit: x.target.value === '' ? undefined : Number(x.target.value) })} /></label>}
      {!['text'].includes(w.type) && <div className="fb-prop"><span>Only where</span>
        {(w.where ?? []).map((r, wi) => <span key={wi} className="wq-chip">{fields.find(o => o.value === r.field)?.label ?? r.field} {OPS.find(o => o.value === r.op)?.label} {Array.isArray(r.value) ? r.value.join(', ') : r.value}<button aria-label="Remove" onClick={() => onChange({ where: (w.where ?? []).filter((_, j) => j !== wi) })}>×</button></span>)}
        <AddRule fields={fields} onAdd={x => onChange({ where: [...(w.where ?? []), x] })} label="Condition" />
      </div>}
    </div>
  );
}
function MeasureRow({ m, numbers, fields, single, onChange, onRemove }: { m: Measure; numbers: { value: string; label: string }[]; fields: Field[]; single: boolean; onChange: (p: Partial<Measure>) => void; onRemove: () => void }) {
  return (
    <div className="db-measure">
      <input value={m.label} onChange={x => onChange({ label: x.target.value })} aria-label="Label" />
      <div className="db-mrow">
        <Dropdown value={m.agg} onChange={v => onChange({ agg: v, field: v === 'count' ? undefined : m.field ?? numbers[0]?.value })} options={AGGS} />
        {m.agg !== 'count' ? <Dropdown value={m.field} onChange={v => onChange({ field: v })} options={numbers} placeholder="Of" /> : <span className="small muted">of rows</span>}
        {!single ? <button className="fb-x" aria-label="Remove" onClick={onRemove}>×</button> : <span />}
      </div>
      {(m.where ?? []).map((w, i) => <span key={i} className="wq-chip">{fields.find(o => o.value === w.field)?.label ?? w.field} {OPS.find(o => o.value === w.op)?.label} {w.value}<button aria-label="Remove" onClick={() => onChange({ where: (m.where ?? []).filter((_, j) => j !== i) })}>×</button></span>)}
      <AddRule fields={fields} onAdd={x => onChange({ where: [...(m.where ?? []), x] })} label="Only where" small />
    </div>
  );
}
function AddRule({ fields, onAdd, label, small }: { fields: Field[]; onAdd: (r: Rule) => void; label: string; small?: boolean }) {
  const [open, setOpen] = useState(false);
  const [r, setR] = useState<Rule>({ field: '', op: 'eq' });
  if (!open) return <button className={`link${small ? ' small' : ''}`} onClick={() => setOpen(true)}>+ {label}</button>;
  const needs = !['filled', 'empty'].includes(r.op);
  return (
    <div className="db-addrule">
      <Dropdown value={r.field} onChange={v => setR({ ...r, field: v })} options={fields.map(f => ({ value: f.value, label: f.label, hint: f.group }))} placeholder="Field" />
      <Dropdown value={r.op} onChange={v => setR({ ...r, op: v })} options={OPS} />
      {needs ? <input value={r.value ?? ''} placeholder={r.op === 'between' ? 'from, to' : 'Value or $variable'} onChange={x => setR({ ...r, value: x.target.value })} style={{ height: 40 }} /> : <span />}
      <button className="btn-s" disabled={!r.field || (needs && !r.value)} onClick={() => { onAdd(r.op === 'between' ? { ...r, value: String(r.value).split(',').map(s => Number(s.trim())) } : r); setR({ field: '', op: 'eq' }); setOpen(false); }}>Add</button>
      <button className="fb-x" aria-label="Cancel" onClick={() => setOpen(false)}>×</button>
    </div>
  );
}
function CalcFields({ calc, onChange }: { calc: Calc[]; onChange: (c: Calc[]) => void }) {
  return (
    <div>
      <h3>Calculated fields</h3>
      {calc.map((c, i) => <div key={i} className="db-vared">
        <div className="pe-row"><input value={c.name} placeholder="name" onChange={x => onChange(calc.map((y, j) => (j === i ? { ...y, name: x.target.value } : y)))} /><button className="fb-x" onClick={() => onChange(calc.filter((_, j) => j !== i))}>×</button></div>
        <input value={c.expr} placeholder="v2.FinalCreditLine - v1.FinalCreditLine" onChange={x => onChange(calc.map((y, j) => (j === i ? { ...y, expr: x.target.value } : y)))} style={{ fontFamily: 'monospace' }} />
      </div>)}
      <button className="link small" onClick={() => onChange([...calc, { name: `calc${calc.length + 1}`, expr: '' }])}>+ Calculated field</button>
    </div>
  );
}
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function DashSettings({ d, upd, fields, embedded }: { d: Dash; upd: (p: Partial<Dash>) => void; fields: Field[]; embedded?: boolean }) {
  const vars = d.variables ?? []; const setV = (i: number, p: Partial<DashVar>) => upd({ variables: vars.map((v, j) => (j === i ? { ...v, ...p } : v)) });
  const anns = d.annotations ?? []; const setA = (i: number, p: Partial<Annotation>) => upd({ annotations: anns.map((a, j) => (j === i ? { ...a, ...p } : a)) });
  const r: Report = d.report ?? { enabled: false, every: 'weekly', at: '08:00', weekday: 1 }; const setR = (p: Partial<Report>) => upd({ report: { ...r, ...p } });
  const sim = d.source.kind === 'simulation';
  return (
    <div>
      {!embedded && <div className="fb-prop"><span>Shows</span><Dropdown value={d.source.kind} onChange={v => upd({ source: { kind: v as any } })} options={SOURCES} /></div>}
      <button type="button" className="fb-toggle" onClick={() => upd({ shared: !d.shared })}><span>Share with the team</span><i className={d.shared ? 'on' : ''} /></button>
      <button type="button" className="fb-toggle" onClick={() => upd({ template: !d.template })}><span>Keep as a template{sim ? ' for this product' : ''}</span><i className={d.template ? 'on' : ''} /></button>
      <button type="button" className="fb-toggle" onClick={() => upd({ pins: { ...(d.pins || {}), nav: !d.pins?.nav } })}><span>Pin to the side menu</span><i className={d.pins?.nav ? 'on' : ''} /></button>
      <button type="button" className="fb-toggle" onClick={() => upd({ pins: { ...(d.pins || {}), home: !d.pins?.home } })}><span>Pin to Home</span><i className={d.pins?.home ? 'on' : ''} /></button>
      <label className="fb-prop" style={{ marginTop: 12 }}><span>Tags</span><input value={(d.tags || []).join(', ')} onChange={x => upd({ tags: x.target.value.split(',').map(s => s.trim()).filter(Boolean) })} /></label>
      {!sim && <div className="fb-prop"><span>Refresh</span><Dropdown value={String(d.refresh || 0)} onChange={v => upd({ refresh: Number(v) || undefined })} options={[0, 30, 60, 300, 900].map(s => ({ value: String(s), label: s ? `Every ${s < 60 ? `${s} s` : `${s / 60} min`}` : 'Off' }))} /></div>}
      <h3>Variables</h3>
      {vars.map((v, i) => <div key={i} className="db-vared">
        <div className="pe-row"><input value={v.name} placeholder="name" onChange={x => setV(i, { name: x.target.value.replace(/\W/g, '') })} /><input value={v.label ?? ''} placeholder="Label" onChange={x => setV(i, { label: x.target.value })} /><button className="fb-x" onClick={() => upd({ variables: vars.filter((_, j) => j !== i) })}>×</button></div>
        <Dropdown value={v.type} onChange={x => setV(i, { type: x })} options={[{ value: 'values', label: 'Values of a field' }, { value: 'custom', label: 'Fixed list' }, { value: 'textbox', label: 'Free text' }]} />
        {v.type === 'values' && <Dropdown value={v.field} onChange={x => setV(i, { field: x })} options={fields.filter(f => f.type !== 'num').map(f => ({ value: f.value, label: f.label }))} placeholder="Field" />}
        {v.type === 'custom' && <input value={(v.options ?? []).join(', ')} placeholder="a, b, c" onChange={x => setV(i, { options: x.target.value.split(',').map(y => y.trim()).filter(Boolean) })} />}
        <div className="pe-row"><button className={`ob-ck${v.includeAll ? ' on' : ''}`} onClick={() => setV(i, { includeAll: !v.includeAll })}>Include All</button></div>
      </div>)}
      <button className="link small" onClick={() => upd({ variables: [...vars, { name: `var${vars.length + 1}`, type: 'values', includeAll: true }] })}>+ Variable</button>
      {!sim && <>
        <h3>Annotations</h3>
        {anns.map((a, i) => <div key={i} className="db-vared"><div className="pe-row"><input value={a.name} placeholder="Name" onChange={x => setA(i, { name: x.target.value })} /><input value={a.action} placeholder="release" onChange={x => setA(i, { action: x.target.value })} /><button className="fb-x" onClick={() => upd({ annotations: anns.filter((_, j) => j !== i) })}>×</button></div></div>)}
        <button className="link small" onClick={() => upd({ annotations: [...anns, { name: 'Releases', action: 'release' }] })}>+ Annotation (changes whose action starts with…)</button>
      </>}
      <h3>Scheduled report</h3>
      <button type="button" className="fb-toggle" onClick={() => setR({ enabled: !r.enabled })}><span>Send the figures to the team's inbox</span><i className={r.enabled ? 'on' : ''} /></button>
      {r.enabled && <div className="db-vared">
        <div className="pe-row">
          <div className="dd-w"><Dropdown value={r.every} onChange={v => setR({ every: v as any })} options={[{ value: 'daily', label: 'Every day' }, { value: 'weekly', label: 'Every week' }, { value: 'monthly', label: 'Every month' }]} /></div>
          {r.every === 'weekly' && <div className="dd-w"><Dropdown value={String(r.weekday ?? 1)} onChange={v => setR({ weekday: Number(v) })} options={DAYS.map((x, i) => ({ value: String(i), label: x }))} /></div>}
          {r.every === 'monthly' && <div className="dd-w"><Dropdown value={String(r.day ?? 1)} onChange={v => setR({ day: Number(v) })} options={Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: `Day ${i + 1}` }))} /></div>}
          <div className="dd-w"><Dropdown value={r.at ?? '08:00'} onChange={v => setR({ at: v })} options={['06:00', '07:00', '08:00', '09:00', '12:00', '17:00', '18:00'].map(x => ({ value: x, label: x }))} /></div>
        </div>
        <div className="pe-row">{r.lastSent && <span className="small muted">Last sent {new Date(r.lastSent).toLocaleString(appLocale(), { dateStyle: 'medium', timeStyle: 'short' })}</span>}<span className="fb-sp" />
          <button className="btn-s" disabled={!d.id || d.starter} onClick={() => api.post(`/platform/dashboards/${d.id}/report`, {}).then(() => alertSent()).catch(() => {})}>Send now</button></div>
      </div>}
    </div>
  );
}
const alertSent = () => { const el = document.createElement('div'); el.textContent = 'Report sent to the inbox'; el.style.cssText = 'position:fixed;bottom:24px;right:24px;background:#161616;color:#fff;padding:12px 16px;font-size:14px;z-index:99'; document.body.appendChild(el); setTimeout(() => el.remove(), 2500); };

export function useDashboards(projectId: string, kind?: string, topicId?: string) {
  const [list, setList] = useState<Dash[]>([]); const [starters, setStarters] = useState<Dash[]>([]);
  /** the list is read, or could not be */
  const [ready, setReady] = useState(false); const [error, setError] = useState('');
  const reload = useMemo(() => () => {
    api.get<Dash[]>(`/platform/dashboards?project_id=${projectId}${kind ? `&kind=${kind}` : ''}${topicId ? `&topic_id=${topicId}` : ''}`).then(l => { setList(l); setError(''); }).catch(e => { setList([]); setError(String(e?.message || e)); }).finally(() => setReady(true));
    api.get<Dash[]>(`/platform/dashboards/templates${kind ? `?kind=${kind}` : ''}`).then(setStarters).catch(() => setStarters([]));
  }, [projectId, kind, topicId]);
  useEffect(() => { reload(); }, [reload]);
  return { list, starters, reload, ready, error };
}
