// Large-scale simulation: what one slice of rows adds up to, decided by version A and version B of a topic.
// Pure functions shared by the worker threads (which aggregate a slice) and the run (which merges chunks).

export interface SimSpec {
  topicId: string; overridesA: Record<string, any>; overridesB: Record<string, any>;
  approve: string[]; lineField: string | null; riskField: string | null;
  segments: { field: string; bands?: number[] }[]; mask: string[]; samplesPerSlice: number;
}
export interface Side { approved: number; line: number; lineN: number; el: number; elN: number; errors: number; outcomes: Record<string, number>; reasons: Record<string, number>; top: Record<string, number> }
export interface SegCell { n: number; aApproved: number; bApproved: number; aLine: number; bLine: number; aEl: number; bEl: number }
export interface Agg { n: number; ms: number; a: Side; b: Side; ad: number; da: number; changed: number; seg: Record<string, Record<string, SegCell>> }
export interface Sample { idx: number; dir: 'ad' | 'da'; input: any; a: Pick1; b: Pick1 }
type Pick1 = { outcome: any; reason: any; line: number | null; reasons: string[] }

export const emptySide = (): Side => ({ approved: 0, line: 0, lineN: 0, el: 0, elN: 0, errors: 0, outcomes: {}, reasons: {}, top: {} });
export const emptyAgg = (): Agg => ({ n: 0, ms: 0, a: emptySide(), b: emptySide(), ad: 0, da: 0, changed: 0, seg: {} });

export const getPath = (o: any, p: string) => { let v = o; for (const k of p.split('.')) { if (v == null) return undefined; v = v[k]; } return v; };
const num = (v: any): number | null => { const x = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN; return Number.isFinite(x) ? x : null; };
const add = (m: Record<string, number>, k: string, by = 1) => { m[k] = (m[k] || 0) + by; };

/** a field that holds personal data, by its name (applicantName, id_card, e-mail, homePhone …); the engine uses the same test */
export const isPersonalKey = (k: string) => /name|surname|idcard|citizen|nationalid|passport|phone|mobile|email|address|accountno|accountnumber|taxid/.test(k.toLowerCase().replace(/[^a-z0-9]/g, '')) || /(^|_|\b)tel($|_|\b)/i.test(k);
/** Personal data never shows in a sample: the dataset's own personal fields, the run's list and anything named like one. */
export function maskRow(v: any, extra: Set<string>): any {
  if (Array.isArray(v)) return v.map(x => maskRow(x, extra));
  if (!v || typeof v !== 'object') return v;
  const o: any = {};
  for (const [k, x] of Object.entries(v)) o[k] = extra.has(k.toLowerCase()) || isPersonalKey(k) ? (x == null || x === '' ? x : '••••') : maskRow(x, extra);
  return o;
}

export function bandOf(v: any, bands?: number[]): string {
  if (v === undefined || v === null || v === '') return '(blank)';
  const x = num(v);
  if (bands?.length && x !== null) {
    if (x < bands[0]) return `< ${fmt(bands[0])}`;
    for (let i = 1; i < bands.length; i++) if (x < bands[i]) return `${fmt(bands[i - 1])} to < ${fmt(bands[i])}`;
    return `≥ ${fmt(bands[bands.length - 1])}`;
  }
  return String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 60);
}
/** where a band starts, to list bands low to high (null: not a band) */
const bandKey = (v: string): number | null => { if (v.startsWith('< ')) return -Infinity; const m = v.match(/^(≥ )?(-?[\d,.]+)( to < |$)/); return m ? Number(m[2].replace(/,/g, '')) : null; };
const fmt = (x: number) => (Math.abs(x) >= 1000 ? Math.round(x).toLocaleString('en-US') : String(Math.round(x * 100) / 100));

/** Decide a slice both ways and add it up. */
export async function aggregateSlice(spec: SimSpec, A: { decide: (i: any, o?: any) => Promise<{ output: any }> }, B: typeof A, rows: any[], base: number): Promise<{ agg: Agg; samples: Sample[] }> {
  const agg = emptyAgg(); const samples: Sample[] = [];
  const ok = new Set(spec.approve.map(x => x.toLowerCase()));
  const mask = new Set(spec.mask.map(x => x.toLowerCase()));
  let sad = 0, sda = 0;
  const t0 = performance.now();
  for (let k = 0; k < rows.length; k++) {
    const input = rows[k] || {};
    const sides: { o: any; approved: boolean; line: number | null; risk: number | null }[] = [];
    for (const [c, side] of [[A, agg.a], [B, agg.b]] as const) {
      let o: any = null;
      try { o = (await c.decide(input, { lines: false })).output || {}; } catch { side.errors++; }
      const outcome = o ? (o.outcome == null || o.outcome === '' ? '(none)' : String(o.outcome)) : '(error)';
      const approved = !!o && ok.has(outcome.toLowerCase());
      const line = spec.lineField ? num(getPath(o, spec.lineField) ?? getPath(input, spec.lineField)) : null;
      let risk = spec.riskField ? num(getPath(o, spec.riskField) ?? getPath(input, spec.riskField)) : null;
      if (risk !== null && risk > 1) risk = risk / 100;
      add(side.outcomes, outcome);
      if (o) { add(side.top, String(o.reason ?? '(no reason)')); for (const r of Array.isArray(o.reasons) ? o.reasons : []) add(side.reasons, String(r)); }
      if (approved) {
        side.approved++;
        if (line !== null) { side.line += line; side.lineN++; if (risk !== null) { side.el += line * risk; side.elN++; } }
      }
      sides.push({ o, approved, line, risk });
    }
    const [a, b] = sides;
    agg.n++;
    const dir = a.approved && !b.approved ? 'ad' : !a.approved && b.approved ? 'da' : null;
    if (dir === 'ad') agg.ad++; else if (dir === 'da') agg.da++;
    if (String(a.o?.outcome) !== String(b.o?.outcome)) agg.changed++;
    for (const s of spec.segments) {
      const v = s.field.startsWith('out.') ? getPath(a.o, s.field.slice(4)) : getPath(input, s.field);
      const bucket = bandOf(v, s.bands);
      const m = (agg.seg[s.field] ||= {}); const c = (m[bucket] ||= { n: 0, aApproved: 0, bApproved: 0, aLine: 0, bLine: 0, aEl: 0, bEl: 0 });
      c.n++;
      if (a.approved) { c.aApproved++; c.aLine += a.line || 0; c.aEl += (a.line || 0) * (a.risk || 0); }
      if (b.approved) { c.bApproved++; c.bLine += b.line || 0; c.bEl += (b.line || 0) * (b.risk || 0); }
    }
    if (dir && (dir === 'ad' ? sad : sda) < spec.samplesPerSlice) {
      if (dir === 'ad') sad++; else sda++;
      const pick = (x: typeof a): Pick1 => ({ outcome: x.o?.outcome ?? null, reason: x.o?.reason ?? null, line: x.line, reasons: Array.isArray(x.o?.reasons) ? x.o.reasons.map(String) : [] });
      samples.push({ idx: base + k, dir, input: maskRow(input, mask), a: pick(a), b: pick(b) });
    }
  }
  agg.ms = performance.now() - t0;
  return { agg, samples };
}

const mergeMap = (to: Record<string, number>, from: Record<string, number>) => { for (const [k, v] of Object.entries(from || {})) to[k] = (to[k] || 0) + v; };
const mergeSide = (to: Side, f: Side) => { to.approved += f.approved; to.line += f.line; to.lineN += f.lineN; to.el += f.el; to.elN += f.elN; to.errors += f.errors; mergeMap(to.outcomes, f.outcomes); mergeMap(to.reasons, f.reasons); mergeMap(to.top, f.top); };
export function mergeAgg(to: Agg, f: Agg): Agg {
  to.n += f.n; to.ms += f.ms; to.ad += f.ad; to.da += f.da; to.changed += f.changed;
  mergeSide(to.a, f.a); mergeSide(to.b, f.b);
  for (const [field, m] of Object.entries(f.seg || {})) {
    const t = (to.seg[field] ||= {});
    for (const [k, c] of Object.entries(m)) { const x = (t[k] ||= { n: 0, aApproved: 0, bApproved: 0, aLine: 0, bLine: 0, aEl: 0, bEl: 0 }); for (const key of Object.keys(x) as (keyof SegCell)[]) x[key] += c[key]; }
  }
  return to;
}

/** The figures people read: rates, averages and the loss proxy per side, segments sorted by size, reasons by count. */
export function summarise(g: Agg, hasRisk: boolean) {
  const side = (s: Side) => ({ approved: s.approved, approvalRate: g.n ? s.approved / g.n : 0, avgLine: s.lineN ? s.line / s.lineN : null, totalLine: s.line,
    expectedLoss: hasRisk && s.elN ? s.el : null, lossRate: hasRisk && s.line ? s.el / s.line : null, errors: s.errors, outcomes: s.outcomes });
  const segments = Object.entries(g.seg).map(([field, m]) => {
    const rows = Object.entries(m).map(([value, c]) => ({ value, n: c.n, aRate: c.n ? c.aApproved / c.n : 0, bRate: c.n ? c.bApproved / c.n : 0,
      aAvgLine: c.aApproved ? c.aLine / c.aApproved : null, bAvgLine: c.bApproved ? c.bLine / c.bApproved : null,
      aLoss: hasRisk ? c.aEl : null, bLoss: hasRisk ? c.bEl : null })).sort((x, y) => { const kx = bandKey(x.value), ky = bandKey(y.value); return kx !== null && ky !== null ? kx - ky : y.n - x.n; });
    const top = rows.slice(0, 40); const rest = rows.slice(40);
    if (rest.length) { const n = rest.reduce((s, r) => s + r.n, 0); top.push({ value: `Other (${rest.length} values)`, n, aRate: rest.reduce((s, r) => s + r.aRate * r.n, 0) / n, bRate: rest.reduce((s, r) => s + r.bRate * r.n, 0) / n, aAvgLine: null, bAvgLine: null, aLoss: null, bLoss: null }); }
    return { field, rows: top };
  });
  const codes = Array.from(new Set([...Object.keys(g.a.reasons), ...Object.keys(g.b.reasons), ...Object.keys(g.a.top), ...Object.keys(g.b.top)]));
  const reasons = codes.map(code => ({ code, a: g.a.reasons[code] || 0, b: g.b.reasons[code] || 0, aTop: g.a.top[code] || 0, bTop: g.b.top[code] || 0 }))
    .sort((x, y) => Math.max(y.a, y.b, y.aTop, y.bTop) - Math.max(x.a, x.b, x.aTop, x.bTop));
  return { rows: g.n, a: side(g.a), b: side(g.b), swaps: { approvedToDeclined: g.ad, declinedToApproved: g.da, outcomeChanged: g.changed }, segments, reasons };
}
