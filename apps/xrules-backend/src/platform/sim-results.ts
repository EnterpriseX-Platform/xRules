// Simulation results as a dataset people query: every row keeps its input words and, per version, its outcome,
// top reason, approved flag and the answer words the run chose. Values are kept as packed columns per chunk
// (numbers, codes into a word list, yes/no), compressed, in sim_cols. Dashboards ask the server for aggregates
// (count, sum, average, rate, percentiles) by groups and filters; rows never go to the browser except samples.
// The query side is not tied to simulations: any source that gives columns (live decisions later) can use it.
import zlib from 'node:zlib';
import { prisma } from '../config/database.js';

// ------------------------------------------------------------------------------------------- packing
type Packed = { kind: 'num' | 'num32' | 'cat' | 'bool'; rows: number; dict?: string[]; data: Buffer };
export function pack(values: any[], precise: boolean): Packed {
  const n = values.length;
  let numeric = true, bool = true, any = false;
  for (const v of values) { if (v === null || v === undefined || v === '') continue; any = true; if (typeof v !== 'number') numeric = false; if (typeof v !== 'boolean') bool = false; if (!numeric && !bool) break; }
  if (any && bool) { const a = new Uint8Array(n); values.forEach((v, i) => { a[i] = v === true ? 1 : v === false ? 0 : 255; }); return { kind: 'bool', rows: n, data: zlib.deflateRawSync(a, { level: 1 }) }; }
  if (any && numeric) {
    const a = precise ? new Float64Array(n) : new Float32Array(n);
    values.forEach((v, i) => { a[i] = typeof v === 'number' ? v : NaN; });
    return { kind: precise ? 'num' : 'num32', rows: n, data: zlib.deflateRawSync(Buffer.from(a.buffer), { level: 1 }) };
  }
  const dict: string[] = []; const at = new Map<string, number>();
  const a = new Uint32Array(n);
  values.forEach((v, i) => {
    if (v === null || v === undefined || v === '') { a[i] = 0xffffffff; return; }
    const s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
    let k = at.get(s); if (k === undefined) { k = dict.length; dict.push(s); at.set(s, k); }
    a[i] = k;
  });
  return { kind: 'cat', rows: n, dict, data: zlib.deflateRawSync(Buffer.from(a.buffer), { level: 1 }) };
}

/** Keep one chunk's columns (replaces what an earlier try of the same chunk kept). */
export async function saveChunk(runId: string, chunk: number, cols: Record<string, any[]>) {
  await prisma.simCol.deleteMany({ where: { runId, chunk } });
  const rows = Object.entries(cols).map(([col, values]) => { const p = pack(values, /^v\d+\./.test(col)); return { runId, chunk, col, kind: p.kind, rows: p.rows, dict: p.dict as any, data: p.data }; });
  for (let i = 0; i < rows.length; i += 20) await prisma.simCol.createMany({ data: rows.slice(i, i + 20) });
}
export async function dropRun(runId: string) { await prisma.simCol.deleteMany({ where: { runId } }); cache.forEach((_, k) => { if (k.startsWith(runId + '|')) cache.delete(k); }); }

// ------------------------------------------------------------------------------------------- reading
/** A whole column of a run: numbers (NaN = blank), codes into one word list (-1 = blank), or yes/no (255 = blank). */
export type Col = { kind: 'num'; v: Float64Array | Float32Array } | { kind: 'cat'; v: Int32Array; dict: string[] } | { kind: 'bool'; v: Uint8Array };
const cache = new Map<string, { col: Col; bytes: number; at: number }>();
let cached = 0; const LIMIT = Number(process.env.XRULES_SIM_CACHE_MB || 400) * 1024 * 1024;
function remember(k: string, col: Col) {
  const bytes = (col.v as any).byteLength; cache.set(k, { col, bytes, at: Date.now() }); cached += bytes;
  while (cached > LIMIT && cache.size > 1) { const old = Array.from(cache.entries()).sort((a, b) => a[1].at - b[1].at)[0]; cache.delete(old[0]); cached -= old[1].bytes; }
}
export async function columnsOf(runId: string): Promise<{ col: string; kind: string }[]> {
  const r: any[] = await prisma.$queryRawUnsafe(`SELECT DISTINCT col, kind FROM sim_cols WHERE "runId" = $1 AND chunk = (SELECT MIN(chunk) FROM sim_cols WHERE "runId" = $1) ORDER BY col`, runId);
  return r.map(x => ({ col: x.col, kind: x.kind }));
}
export async function loadCol(runId: string, col: string): Promise<Col | null> {
  const k = `${runId}|${col}`; const hit = cache.get(k); if (hit) { hit.at = Date.now(); return hit.col; }
  const parts = await prisma.simCol.findMany({ where: { runId, col }, orderBy: { chunk: 'asc' } });
  if (!parts.length) return null;
  const n = parts.reduce((s, p) => s + p.rows, 0); const kind = parts[0].kind;
  let out: Col;
  if (kind === 'bool') {
    const v = new Uint8Array(n); let at = 0;
    for (const p of parts) { v.set(zlib.inflateRawSync(p.data), at); at += p.rows; }
    out = { kind: 'bool', v };
  } else if (kind === 'num' || kind === 'num32') {
    const v = kind === 'num' ? new Float64Array(n) : new Float32Array(n); let at = 0;
    for (const p of parts) {
      const b = zlib.inflateRawSync(p.data);
      if (p.kind === kind) { const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); v.set(kind === 'num' ? new Float64Array(ab) : new Float32Array(ab), at); }
      else v.fill(NaN, at, at + p.rows);   // a chunk whose values were all blank was kept as words
      at += p.rows;
    }
    out = { kind: 'num', v };
  } else {
    // one word list for the run: each chunk's codes mapped into it
    const dict: string[] = []; const at = new Map<string, number>(); const v = new Int32Array(n); let o = 0;
    for (const p of parts) {
      const b = zlib.inflateRawSync(p.data); const codes = new Uint32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
      if (p.kind !== 'cat') { v.fill(-1, o, o + p.rows); o += p.rows; continue; }
      const map = ((p.dict as any as string[]) || []).map(w => { let k = at.get(w); if (k === undefined) { k = dict.length; dict.push(w); at.set(w, k); } return k; });
      for (let i = 0; i < p.rows; i++) v[o + i] = codes[i] === 0xffffffff ? -1 : map[codes[i]];
      o += p.rows;
    }
    out = { kind: 'cat', v, dict };
  }
  remember(k, out); return out;
}

// ------------------------------------------------------------------------------------------- queries
export type Rule = { field: string; op: string; value?: any };
export type Measure = { label?: string; agg: string; field?: string; where?: Rule[] };
export type Widget = { type: string; title?: string; measures?: Measure[]; groupBy?: string; splitBy?: string; bins?: number; range?: [number, number]; where?: Rule[]; limit?: number; sort?: 'value' | 'label' };
export type Calc = { name: string; expr: string };
export type Result = { columns: string[]; rows: (string | number | null)[][]; total: number; note?: string };

/** a field as values per row: real columns, swap flags (vK.swap) and calculated fields */
interface Reader { n: number; num(i: number): number; text(i: number): string | null; kind: 'num' | 'cat' }
async function reader(runId: string, field: string, calc: Calc[], versions: number): Promise<Reader> {
  const m = field.match(/^v(\d+)\.swap$/);
  if (m) {
    const k = Number(m[1]); const a = await loadCol(runId, 'v1.approved'); const b = await loadCol(runId, `v${k}.approved`);
    if (!a || !b || a.kind !== 'bool' || b.kind !== 'bool') throw new Error(`${field}: no approved flags kept`);
    const A = a.v, B = b.v;
    const lab = (i: number) => (A[i] === 1 && B[i] === 0 ? 'Approved → declined' : A[i] === 0 && B[i] === 1 ? 'Declined → approved' : A[i] === 1 ? 'Approved both' : 'Declined both');
    return { n: A.length, kind: 'cat', num: () => NaN, text: lab };
  }
  const c = calc.find(x => x.name === field);
  if (c) return calcReader(runId, c, calc, versions);
  const col = await loadCol(runId, field); if (!col) throw new Error(`No field ${field}`);
  if (col.kind === 'num') { const v = col.v; return { n: v.length, kind: 'num', num: i => v[i], text: i => (Number.isNaN(v[i]) ? null : String(v[i])) }; }
  if (col.kind === 'bool') { const v = col.v; return { n: v.length, kind: 'cat', num: i => (v[i] === 255 ? NaN : v[i]), text: i => (v[i] === 1 ? 'Yes' : v[i] === 0 ? 'No' : null) }; }
  const v = col.v, d = col.dict; return { n: v.length, kind: 'cat', num: i => (v[i] < 0 ? NaN : Number(d[v[i]])), text: i => (v[i] < 0 ? null : d[v[i]]) };
}
/** a calculated field: an expression in the same words as formulas, over the fields of the row */
const calcCache = new Map<string, Reader>();
async function calcReader(runId: string, c: Calc, calc: Calc[], versions: number): Promise<Reader> {
  const key = `${runId}|${c.name}|${c.expr}`; const hit = calcCache.get(key); if (hit) return hit;
  const { compileExpr } = await import('../services/expr.js');
  const { CALC_FUNCS } = await import('../services/execute.service.js');
  const fields = (await columnsOf(runId)).map(x => x.col);
  const code = compileExpr(c.expr, fields, Object.keys(CALC_FUNCS));
  const used = Array.from(new Set(Array.from(code.matchAll(/__get\("((?:[^"\\]|\\.)*)"\)/g)).map(m => JSON.parse(`"${m[1]}"`))));
  const rs = new Map<string, Reader>();
  for (const u of used) if (u !== c.name) rs.set(u, await reader(runId, u, calc.filter(x => x.name !== c.name), versions));
  // run in the formula sandbox (as calculation lines are), compiled once; one scope whose __get reads row i
  const { evalExpression } = await import('../services/sandbox.service.js');
  const n = rs.size ? Array.from(rs.values())[0].n : (await loadCol(runId, 'v1.approved'))?.v.length || 0;
  const out = new Float64Array(n); const txt: (string | null)[] = []; let numeric = true;
  let i = 0;
  const scope = { ...CALC_FUNCS, Math, __get: (p: string) => { const r = rs.get(p); if (!r) return undefined; return r.kind === 'num' ? r.num(i) : r.text(i); } };
  for (i = 0; i < n; i++) {
    let v: any; try { v = evalExpression(code, scope); } catch { v = null; }
    if (typeof v === 'number') out[i] = v; else { out[i] = NaN; if (v !== null && v !== undefined) { numeric = false; txt[i] = typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v); } }
  }
  const r: Reader = numeric ? { n, kind: 'num', num: i => out[i], text: i => (Number.isNaN(out[i]) ? null : String(out[i])) } : { n, kind: 'cat', num: i => out[i], text: i => txt[i] ?? (Number.isNaN(out[i]) ? null : String(out[i])) };
  if (calcCache.size > 50) calcCache.clear();
  calcCache.set(key, r); return r;
}

function test(r: Reader, rule: Rule): (i: number) => boolean {
  const vals = Array.isArray(rule.value) ? rule.value.map(String) : rule.value === undefined || rule.value === null ? [] : String(rule.value).split(',').map(s => s.trim());
  const x = Number(Array.isArray(rule.value) ? rule.value[0] : rule.value); const y = Number(Array.isArray(rule.value) ? rule.value[1] : NaN);
  switch (rule.op) {
    case 'eq': case 'in': { const set = new Set(vals); return i => set.has(r.text(i) ?? ''); }
    case 'ne': case 'notin': { const set = new Set(vals); return i => !set.has(r.text(i) ?? ''); }
    case 'gt': return i => r.num(i) > x; case 'gte': return i => r.num(i) >= x;
    case 'lt': return i => r.num(i) < x; case 'lte': return i => r.num(i) <= x;
    case 'between': return i => r.num(i) >= x && r.num(i) < y;
    case 'filled': return i => r.text(i) !== null; case 'empty': return i => r.text(i) === null;
    default: return () => true;
  }
}
async function mask(runId: string, rules: Rule[], calc: Calc[], versions: number, n: number): Promise<Uint8Array | null> {
  if (!rules?.length) return null;
  const m = new Uint8Array(n).fill(1);
  for (const rule of rules) { const t = test(await reader(runId, rule.field, calc, versions), rule); for (let i = 0; i < n; i++) if (m[i] && !t(i)) m[i] = 0; }
  return m;
}

/** Bands people can read: a round width (1, 2, 2.5 or 5 of a power of ten) from a round start, about `want` of them. */
export function bandsOf(lo: number, hi: number, want: number) {
  const raw = hi > lo ? (hi - lo) / want : 1; const p = 10 ** Math.floor(Math.log10(raw));
  const width = [1, 2, 2.5, 5, 10].map(m => m * p).find(w => w >= raw * (1 - 1e-9))!;
  const first = Math.floor(lo / width + 1e-9); const count = Math.max(1, Math.floor(hi / width + 1e-9) - first + 1);
  const at = (j: number) => Number(((first + j) * width).toPrecision(12));
  const text = (x: number) => (Math.abs(x) >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 2 }) : String(x));
  return { band: (v: number) => Math.max(0, Math.min(count - 1, Math.floor(v / width + 1e-9) - first)), labels: Array.from({ length: count }, (_, j) => `${text(at(j))} to < ${text(at(j + 1))}`) };
}

/** "v*" in a measure means one series per version */
export function expand(w: Widget, versions: string[]): Measure[] {
  const out: Measure[] = [];
  for (const m of w.measures || [{ agg: 'count' }]) {
    const star = (m.field && m.field.includes('v*')) || (m.where || []).some(r => r.field.includes('v*'));
    if (!star) { out.push(m); continue; }
    versions.forEach((label, k) => out.push({ ...m, label: `${m.label || m.agg} · ${label}`, field: m.field?.replace('v*', `v${k + 1}`), where: (m.where || []).map(r => ({ ...r, field: r.field.replace('v*', `v${k + 1}`) })) }));
  }
  return out;
}

/** One widget's numbers: measures by groupBy (and splitBy), under the widget's and the dashboard's filters. */
export async function query(runId: string, w: Widget, filters: Rule[], calc: Calc[], versions: string[]): Promise<Result> {
  const k = versions.length;
  const any = await loadCol(runId, 'v1.approved'); if (!any) return { columns: [], rows: [], total: 0, note: 'This run kept no rows for dashboards' };
  const n = any.v.length;
  const base = await mask(runId, [...(filters || []), ...(w.where || [])], calc, k, n);
  const measures = expand(w, versions);
  // groups: a word's values (top N by rows), or bands of a number (equal width, `bins` of them)
  const groupOf = async (field?: string, bins?: number): Promise<{ key: (i: number) => number; labels: string[] } | null> => {
    if (!field) return null;
    const r = await reader(runId, field, calc, k);
    if (r.kind === 'num') {
      let lo = Infinity, hi = -Infinity;
      if (w.range && field === w.groupBy) [lo, hi] = w.range;
      else for (let i = 0; i < n; i++) { if (base && !base[i]) continue; const v = r.num(i); if (Number.isNaN(v)) continue; if (v < lo) lo = v; if (v > hi) hi = v; }
      const b = Math.max(1, Math.min(Number(bins || 12), 60));
      if (!Number.isFinite(lo)) return { key: () => -1, labels: [] };
      const { band, labels } = bandsOf(lo, hi, b);
      return { key: i => { const v = r.num(i); return Number.isNaN(v) ? -1 : band(v); }, labels };
    }
    const none = /\.reason$/.test(field) ? 'No reason' : '(blank)';
    const counts = new Map<string, number>();
    for (let i = 0; i < n; i++) { if (base && !base[i]) continue; const t = r.text(i) ?? none; counts.set(t, (counts.get(t) || 0) + 1); }
    const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, Math.max(1, Math.min(Number(w.limit || 30), 200))).map(x => x[0]);
    const at = new Map(top.map((t, j) => [t, j]));
    const other = top.length < counts.size; const labels = other ? [...top, 'Other'] : top;
    return { key: i => { const t = r.text(i) ?? none; const j = at.get(t); return j === undefined ? (other ? top.length : -1) : j; }, labels };
  };
  const g1 = await groupOf(w.groupBy, w.bins); const g2 = await groupOf(w.splitBy);
  const n1 = g1 ? g1.labels.length : 1, n2 = g2 ? g2.labels.length : 1;
  const cells = n1 * n2;
  const cols: string[] = [...(g1 ? [w.groupBy!] : []), ...(g2 ? [w.splitBy!] : []), ...measures.map(m => m.label || `${m.agg}${m.field ? ` of ${m.field}` : ''}`)];
  const values: (number | null)[][] = [];
  const counts = new Float64Array(cells);
  for (let i = 0; i < n; i++) { if (base && !base[i]) continue; const a = g1 ? g1.key(i) : 0, b = g2 ? g2.key(i) : 0; if (a < 0 || b < 0) continue; counts[a * n2 + b]++; }
  for (const m of measures) {
    const f = m.field ? await reader(runId, m.field, calc, k) : null;
    const extra = m.where?.length ? await mask(runId, m.where, calc, k, n) : null;
    const agg = String(m.agg || 'count').toLowerCase();
    const sum = new Float64Array(cells), cnt = new Float64Array(cells), mn = new Float64Array(cells).fill(Infinity), mx = new Float64Array(cells).fill(-Infinity);
    const keep: number[][] | null = /^(median|p\d+)$/.test(agg) ? Array.from({ length: cells }, () => []) : null;
    for (let i = 0; i < n; i++) {
      if (base && !base[i]) continue;
      const a = g1 ? g1.key(i) : 0, b = g2 ? g2.key(i) : 0; if (a < 0 || b < 0) continue;
      const c = a * n2 + b;
      if (agg === 'rate') { if (!extra || extra[i]) { if (!f) cnt[c]++; else { const v = f.num(i); if (v === 1 || (f.kind === 'cat' && f.text(i) === 'Yes')) cnt[c]++; } } continue; }
      if (extra && !extra[i]) continue;
      if (agg === 'count') { cnt[c]++; continue; }
      const v = f ? f.num(i) : NaN; if (Number.isNaN(v)) continue;
      sum[c] += v; cnt[c]++; if (v < mn[c]) mn[c] = v; if (v > mx[c]) mx[c] = v; keep?.[c].push(v);
    }
    values.push(Array.from({ length: cells }, (_, c) => {
      if (agg === 'count') return cnt[c];
      if (agg === 'rate') return counts[c] ? cnt[c] / counts[c] : null;
      if (!cnt[c]) return null;
      if (agg === 'sum') return sum[c]; if (agg === 'avg') return sum[c] / cnt[c]; if (agg === 'min') return mn[c]; if (agg === 'max') return mx[c];
      if (keep) { const xs = keep[c].sort((x, y) => x - y); const q = agg === 'median' ? 0.5 : Number(agg.slice(1)) / 100; return xs[Math.min(xs.length - 1, Math.floor(q * (xs.length - 1) + 0.5))]; }
      return null;
    }));
  }
  const rows: (string | number | null)[][] = [];
  for (let a = 0; a < n1; a++) for (let b = 0; b < n2; b++) {
    const c = a * n2 + b; if ((g1 || g2) && !counts[c]) continue;
    rows.push([...(g1 ? [g1.labels[a]] : []), ...(g2 ? [g2.labels[b]] : []), ...values.map(v => v[c])]);
  }
  const total = base ? base.reduce((s, x) => s + x, 0) : n;
  return { columns: cols, rows, total };
}
