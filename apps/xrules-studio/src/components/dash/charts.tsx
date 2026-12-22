'use client';
// Charts of the dashboards (ported from Case-Management's components/Charts.tsx): grouped bars, lines and a stacked
// bar. Colours are the series colours of the legend only; text uses text tokens; every chart has a legend and a
// hover tooltip. Clicking a bar or a point picks its group (dashboards filter every widget by it).
import { useEffect, useRef, useState } from "react";

/** the size of the plot area: charts fill their widget (width and height) */
function useBox(): [React.RefObject<HTMLDivElement>, number, number] {
  const ref = useRef<HTMLDivElement>(null); const [box, setBox] = useState<[number, number]>([640, 180]);
  useEffect(() => { const el = ref.current; if (!el) return; const ro = new ResizeObserver(() => { const r = el.getBoundingClientRect(); setBox([Math.max(200, Math.round(r.width)), Math.max(120, Math.round(r.height))]); }); ro.observe(el); return () => ro.disconnect(); }, []);
  return [ref, box[0], box[1]];
}

export type Series = { key: string; label: string; color: string };

export function GroupedBars({ data, series, height = 180, xLabel, onPick, fmt = String }: {
  data: { x: string; values: Record<string, number> }[]; series: Series[]; height?: number; xLabel: (x: string) => string; onPick?: (x: string) => void; fmt?: (v: number) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [box, W, H0] = useBox(); const H = height && height !== 180 ? height : H0; const padL = 64, padB = 22, padT = 8;
  const max = Math.max(1e-9, ...data.flatMap((d) => series.map((s) => d.values[s.key] ?? 0)));
  const step = niceStep(max, fmt(0.5) === '0.5' && data.every((d) => series.every((k) => Number.isInteger(d.values[k.key] ?? 0))));
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step);
  const gw = (W - padL) / Math.max(1, data.length);
  // bars fill most of each day's slot so a single busy day stays readable
  const bw = Math.max(3, Math.min(24, (gw * 0.8) / series.length - 2));
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / top);
  const every = Math.ceil(data.length / Math.max(2, Math.floor(W / 90)));
  return (
    <div className="chart">
      <div className="legend">{series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}</div>
      <div className="plot" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={series.map((s) => s.label).join(", ")} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={W} y1={y(t)} y2={y(t)} className="grid" />
              <text x={padL - 6} y={y(t) + 4} textAnchor="end" className="axis">{fmt(t)}</text>
            </g>
          ))}
          {data.map((d, i) => {
            const x0 = padL + i * gw + (gw - series.length * (bw + 2)) / 2;
            return (
              <g key={d.x} onMouseEnter={() => setHover(i)} onClick={() => onPick?.(d.x)} style={onPick ? { cursor: 'pointer' } : undefined}>
                <rect x={padL + i * gw} y={padT} width={gw} height={H - padT - padB} fill="transparent" />
                {series.map((s, j) => {
                  const v = d.values[s.key] ?? 0;
                  const h = Math.max(0, y(0) - y(v));
                  return v > 0 ? <path key={s.key} d={bar(x0 + j * (bw + 2), y(0), bw, h)} fill={s.color} opacity={hover === null || hover === i ? 1 : 0.45} /> : null;
                })}
                {series.every((s) => !(d.values[s.key] ?? 0)) && <line x1={x0} x2={x0 + series.length * (bw + 2) - 2} y1={y(0) - 1} y2={y(0) - 1} className="zero" />}
                {i % every === 0 && <text x={padL + i * gw + gw / 2} y={H - 6} textAnchor="middle" className="axis">{xLabel(d.x)}</text>}
              </g>
            );
          })}
          <line x1={padL} x2={W} y1={y(0)} y2={y(0)} className="base" />
        </svg>
        {hover !== null && data[hover] && (
          <div className="tip" style={{ left: `${((padL + hover * gw + gw / 2) / W) * 100}%` }}>
            <b>{xLabel(data[hover].x)}</b>
            {series.map((s) => <div key={s.key}><i style={{ background: s.color }} />{s.label}<span>{fmt(data[hover].values[s.key] ?? 0)}</span></div>)}
          </div>
        )}
      </div>
    </div>
  );
}

/** Horizontal stacked bar for parts of a whole (e.g. SLA status). */
export function StackBar({ parts }: { parts: { key: string; label: string; value: number; color: string }[] }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  const [hover, setHover] = useState<string | null>(null);
  return (
    <div className="chart">
      <div className="legend">{parts.map((p) => <span key={p.key}><i style={{ background: p.color }} />{p.label} <b>{p.value}</b></span>)}</div>
      <div className="stack" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(", ")}>
        {total === 0 ? <div className="stack-empty" /> : parts.filter((p) => p.value > 0).map((p) => (
          <div key={p.key} style={{ flex: p.value, background: p.color, opacity: hover && hover !== p.key ? 0.45 : 1 }}
            onMouseEnter={() => setHover(p.key)} onMouseLeave={() => setHover(null)} title={`${p.label}: ${p.value} (${Math.round((p.value / total) * 100)}%)`} />
        ))}
      </div>
    </div>
  );
}

function niceStep(max: number, counts = false) {
  const raw = max / 4;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / p;
  const step = (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
  // counts never step below 1; rates (0 to 1) step in fractions
  return counts || max >= 4 ? Math.max(1, step) : step;
}

// bar with 2px rounded data end, flat on the baseline
function bar(x: number, base: number, w: number, h: number) {
  const r = Math.min(2, w / 2, h);
  const t = base - h;
  return `M${x},${base}V${t + r}Q${x},${t} ${x + r},${t}H${x + w - r}Q${x + w},${t} ${x + w},${t + r}V${base}Z`;
}

/** Lines over a category or time axis; same data shape as GroupedBars. */
export function Lines({ data, series, height = 180, xLabel, onPick, fmt = String, marks = [] }: {
  data: { x: string; values: Record<string, number> }[]; series: Series[]; height?: number; xLabel: (x: string) => string; onPick?: (x: string) => void; fmt?: (v: number) => string;
  /** annotations: an index on the x axis and a text */
  marks?: { i: number; text: string }[];
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [box, W, H0] = useBox(); const H = height && height !== 180 ? height : H0; const padL = 64, padB = 22, padT = 8;
  const max = Math.max(1e-9, ...data.flatMap((d) => series.map((s) => d.values[s.key] ?? 0)));
  const step = niceStep(max, fmt(0.5) === '0.5' && data.every((d) => series.every((k) => Number.isInteger(d.values[k.key] ?? 0))));
  const top = Math.ceil(max / step) * step;
  const ticks = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step);
  const gx = (W - padL - 8) / Math.max(1, data.length - 1);
  const x = (i: number) => padL + 4 + i * gx;
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / top);
  const every = Math.ceil(data.length / Math.max(2, Math.floor(W / 90)));
  return (
    <div className="chart">
      <div className="legend">{series.map((s) => <span key={s.key}><i style={{ background: s.color }} />{s.label}</span>)}</div>
      <div className="plot" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={series.map((s) => s.label).join(", ")} onMouseLeave={() => setHover(null)}>
          {ticks.map((t) => <g key={t}><line x1={padL} x2={W} y1={y(t)} y2={y(t)} className="grid" /><text x={padL - 6} y={y(t) + 3} textAnchor="end" className="axis">{fmt(t)}</text></g>)}
          {series.map((s) => (
            <polyline key={s.key} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round"
              points={data.map((d, i) => `${x(i)},${y(d.values[s.key] ?? 0)}`).join(" ")} />
          ))}
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={padT} y2={H - padB} className="grid" />}
          {marks.map((m, k) => <g key={k}><line x1={x(m.i)} x2={x(m.i)} y1={padT} y2={H - padB} className="mark" /><title>{m.text}</title></g>)}
          {data.map((d, i) => (
            <g key={i}>
              {i % every === 0 && <text x={x(i)} y={H - 6} textAnchor="middle" className="axis">{xLabel(d.x)}</text>}
              <rect x={x(i) - gx / 2} y={padT} width={Math.max(gx, 8)} height={H - padT - padB} fill="transparent" onMouseEnter={() => setHover(i)} onClick={() => onPick?.(d.x)} style={onPick ? { cursor: 'pointer' } : undefined} />
              {hover === i && series.map((s) => <circle key={s.key} cx={x(i)} cy={y(d.values[s.key] ?? 0)} r={4} fill={s.color} stroke="var(--cds-layer-01)" strokeWidth={2} />)}
            </g>
          ))}
        </svg>
        {hover !== null && data[hover] && (
          <div className="tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
            <b>{xLabel(data[hover].x)}</b>
            {series.map((s) => <div key={s.key}><i style={{ background: s.color }} />{s.label}<span>{fmt(data[hover].values[s.key] ?? 0)}</span></div>)}
          </div>
        )}
      </div>
    </div>
  );
}
