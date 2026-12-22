// Table lines of a calculation (Points table, Lookup table, Grid) for the studio: the same rules as the API
// (apps/xrules-backend/src/services/rule-tables.ts) and the Rust engine, plus reading typed cells, pasted Excel rows and
// IF chains that are really tables.
//   {}                                   any value
//   { lo, hi, loInc, hiInc }             a range of numbers; either end may be left out; loInc defaults to true, hiInc to false
//   { in: [..], not? }                   one of the values (text or numbers); not: none of them
// A value is a number or text (null: nothing). Rows may carry an id (the studio's, for Undo); the evaluators ignore it.

export type Cond = { lo?: number | null; hi?: number | null; loInc?: boolean; hiInc?: boolean; in?: (string | number)[]; not?: boolean };
export type Val = number | string | null;
export type PointsTable = { kind: 'points'; base?: number; attrs: { word: string; bins: { id?: string; when: Cond; points: number; reason?: string }[]; id?: string }[] };
export type LookupTable = { kind: 'lookup'; inputs: string[]; outputs?: string[]; rows: { id?: string; when: Cond[]; then: Val[] }[]; otherwise?: Val[] | null; policy?: 'first' | 'best' };
export type GridTable = { kind: 'grid'; row: string; col: string; rows: Cond[]; cols: Cond[]; values: Val[][]; otherwise?: Val };
export type SplitTable = { kind: 'split'; key: string; seed?: string; arms: { id?: string; label: string; percent: number; sets?: Record<string, Val> }[] };
export type RuleTable = PointsTable | LookupTable | GridTable | SplitTable;

const toNum = (v: any): number => {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  const t = v.replace(/,/g, '').trim();
  return t === '' || !/^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t) ? NaN : Number(t);
};
const isRange = (c: Cond) => !!c && !Array.isArray(c.in) && ((c.lo !== undefined && c.lo !== null) || (c.hi !== undefined && c.hi !== null));
export const isAnyCond = (c: Cond | null | undefined) => !c || (!isRange(c) && !(Array.isArray(c.in) && c.in.length));

/** Does a value meet a condition cell. */
export function matchCond(c: Cond | null | undefined, v: any): boolean {
  if (isAnyCond(c)) return true;
  const k = c as Cond;
  if (Array.isArray(k.in) && k.in.length) {
    const empty = v === undefined || v === null || v === '';
    const hit = !empty && k.in.some(x => { const a = toNum(v), b = toNum(x); return !isNaN(a) && !isNaN(b) ? a === b : String(v).trim() === String(x).trim(); });
    return k.not ? !hit : hit;
  }
  const n = toNum(v); if (isNaN(n)) return false;
  if (k.lo !== undefined && k.lo !== null) { if (k.loInc === false ? !(n > k.lo) : !(n >= k.lo)) return false; }
  if (k.hi !== undefined && k.hi !== null) { if (k.hiInc ? !(n <= k.hi) : !(n < k.hi)) return false; }
  return true;
}

const specificity = (cs: Cond[]) => cs.filter(c => !isAnyCond(c)).length;

export type TableResult = { value: Val; outputs: Record<string, Val>; hit: { row?: number; col?: number; bins?: (number | null)[]; otherwise?: boolean }; reasons?: string[] };

/** Work out a table line. `get` reads a word (the same way the formulas read it); `name` is the line's result. */
export function evalTable(t: RuleTable, get: (word: string) => any, name: string): TableResult {
  // a split is worked out on the server (same key, same side); a value pinned in Try-with shows here
  if (t.kind === 'split') { const p = get(`Split.${t.seed || name}`); const at = (t.arms || []).findIndex(a => a.label === String(p ?? ''));
    const v = at >= 0 ? t.arms[at].label : null; return { value: v, outputs: { ...((at >= 0 && t.arms[at].sets) || {}), [name]: v }, hit: at >= 0 ? { row: at } : { otherwise: true } }; }
  if (t.kind === 'points') {
    let total = Number(t.base) || 0; const bins: (number | null)[] = []; const reasons: string[] = [];
    for (const a of t.attrs || []) {
      const v = get(a.word); const i = (a.bins || []).findIndex(b => matchCond(b.when, v));
      bins.push(i < 0 ? null : i);
      if (i >= 0) { total += Number(a.bins[i].points) || 0; if (a.bins[i].reason) reasons.push(String(a.bins[i].reason)); }
    }
    total = Math.round(total * 1e9) / 1e9;
    return { value: total, outputs: { [name]: total }, hit: { bins }, ...(reasons.length ? { reasons } : {}) };
  }
  if (t.kind === 'lookup') {
    const outs = t.outputs && t.outputs.length ? t.outputs : [name];
    const vals = (t.inputs || []).map(w => get(w));
    let at = -1, best = -1;
    (t.rows || []).forEach((r, i) => {
      if (at >= 0 && t.policy !== 'best') return;
      if (!(t.inputs || []).every((_, j) => matchCond(r.when?.[j], vals[j]))) return;
      const s = specificity(r.when || []);
      if (at < 0 || (t.policy === 'best' && s > best)) { at = i; best = s; }
    });
    const then: Val[] = at >= 0 ? t.rows[at].then || [] : t.otherwise || [];
    const outputs: Record<string, Val> = {}; outs.forEach((o, j) => { outputs[o] = then[j] ?? null; });
    return { value: outputs[outs[0]] ?? null, outputs: { ...outputs, [name]: outputs[outs[0]] ?? null }, hit: at >= 0 ? { row: at } : { otherwise: true } };
  }
  // grid
  const g = t as GridTable;
  const r = (g.rows || []).findIndex(c => matchCond(c, get(g.row)));
  const c = (g.cols || []).findIndex(x => matchCond(x, get(g.col)));
  const v = r >= 0 && c >= 0 ? g.values?.[r]?.[c] ?? null : g.otherwise ?? null;
  return { value: v, outputs: { [name]: v }, hit: r >= 0 && c >= 0 ? { row: r, col: c } : { row: r < 0 ? undefined : r, col: c < 0 ? undefined : c, otherwise: true } };
}

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 6 });
/** A cell in words: "any", "12 to 13", "less than 96", "Female, Male", "not A". */
export function condText(c: Cond | null | undefined): string {
  if (isAnyCond(c)) return 'any';
  const k = c as Cond;
  if (Array.isArray(k.in) && k.in.length) return `${k.not ? 'not ' : ''}${k.in.join(', ')}`;
  const lo = k.lo ?? null, hi = k.hi ?? null;
  if (lo !== null && hi !== null) return `${k.loInc === false ? 'over ' : ''}${fmt(lo)} to ${k.hiInc ? '' : 'under '}${fmt(hi)}`;
  if (lo !== null) return `${k.loInc === false ? 'over' : 'at least'} ${fmt(lo)}`;
  return `${k.hiInc ? 'up to' : 'under'} ${fmt(hi as number)}`;
}

/** Gaps and overlaps between the ranges of one column, in plain words (text values are not checked). */
export function rangeProblems(cs: (Cond | null | undefined)[], hasOtherwise = false): string[] {
  const rs = cs.map((c, i) => ({ c: c as Cond, i })).filter(x => x.c && isRange(x.c));
  if (rs.length < 1 || rs.length !== cs.filter(c => !isAnyCond(c)).length) return [];
  const lo = (c: Cond) => (c.lo === undefined || c.lo === null ? -Infinity : c.lo);
  const hi = (c: Cond) => (c.hi === undefined || c.hi === null ? Infinity : c.hi);
  const sorted = [...rs].sort((a, b) => lo(a.c) - lo(b.c) || (a.c.loInc === false ? 1 : 0) - (b.c.loInc === false ? 1 : 0));
  const out: string[] = [];
  if (!hasOtherwise && lo(sorted[0].c) !== -Infinity) out.push(`Nothing covers values ${sorted[0].c.loInc === false ? 'up to' : 'under'} ${fmt(lo(sorted[0].c))}`);
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1].c, b = sorted[k].c; const ah = hi(a), bl = lo(b);
    if (ah > bl || (ah === bl && a.hiInc && b.loInc !== false)) out.push(`Lines ${sorted[k - 1].i + 1} and ${sorted[k].i + 1} overlap: ${condText(a)} and ${condText(b)} both take ${ah === bl ? fmt(bl) : `${fmt(bl)} to ${fmt(Math.min(ah, hi(b)))}`}; the first one wins`);
    else if (ah < bl || (ah === bl && !a.hiInc && b.loInc === false)) out.push(`Nothing covers ${ah === bl ? fmt(ah) : `${fmt(ah)} to ${fmt(bl)}`} (between lines ${sorted[k - 1].i + 1} and ${sorted[k].i + 1})`);
  }
  const last = sorted[sorted.length - 1].c;
  if (!hasOtherwise && hi(last) !== Infinity) out.push(`Nothing covers values ${last.hiInc ? 'over' : 'from'} ${fmt(hi(last))}`);
  return out;
}

/** Everything wrong with a table, in plain words. */
export function tableProblems(t: RuleTable, label: (word: string) => string = w => w): string[] {
  const out: string[] = [];
  if (t.kind === 'split') return splitProblems(t);
  if (t.kind === 'points') (t.attrs || []).forEach(a => {
    if (!a.word) out.push('A characteristic has no data chosen');
    const other = (a.bins || []).some(b => isAnyCond(b.when));
    rangeProblems((a.bins || []).filter(b => !isAnyCond(b.when)).map(b => b.when), other).forEach(p => out.push(`${label(a.word)}: ${p}`));
  });
  if (t.kind === 'lookup' && (t.inputs || []).length === 1) rangeProblems((t.rows || []).map(r => r.when?.[0]), !!(t.otherwise && t.otherwise.length)).forEach(p => out.push(p));
  if (t.kind === 'grid') {
    rangeProblems(t.rows || [], t.otherwise !== undefined && t.otherwise !== null).forEach(p => out.push(`Rows: ${p}`));
    rangeProblems(t.cols || [], t.otherwise !== undefined && t.otherwise !== null).forEach(p => out.push(`Columns: ${p}`));
  }
  return out;
}

/** The words a table reads. */
export const tableWords = (t: RuleTable): string[] => (t.kind === 'split' ? [t.key] : t.kind === 'points' ? (t.attrs || []).map(a => a.word) : t.kind === 'lookup' ? t.inputs || [] : [t.row, t.col]).filter(Boolean);

export const rid = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const N = (t: string) => { const x = t.replace(/[,\s]/g, ''); return /^-?(\d+\.?\d*|\.\d+)$/.test(x) ? Number(x) : NaN; };
/** A typed cell read back: "any", "12 to 13", "12 to under 13", "over 5,200 to 8,800", "under 96", "≤ 11", "at least 683",
 *  "Female, Male", "not A, B". Returns null when the text can't be read. */
export function parseCond(text: string): Cond | null {
  const t = String(text ?? '').trim().replace(/[–—]/g, ' to ').replace(/≤/g, '<=').replace(/≥/g, '>=').replace(/\s+/g, ' ');
  if (!t || /^(any|-|\*|anything|any value)$/i.test(t)) return {};
  const one = (x: string): Cond | null => {
    let m = x.match(/^(?:<=|up to|at most|max)\s*(.+)$/i); if (m && !isNaN(N(m[1]))) return { hi: N(m[1]), hiInc: true };
    m = x.match(/^(?:<|under|below|less than)\s*(.+)$/i); if (m && !isNaN(N(m[1]))) return { hi: N(m[1]) };
    m = x.match(/^(?:>=|at least|from|min)\s*(.+)$/i); if (m && !isNaN(N(m[1]))) return { lo: N(m[1]) };
    m = x.match(/^(?:>|over|above|more than)\s*(.+)$/i); if (m && !isNaN(N(m[1]))) return { lo: N(m[1]), loInc: false };
    return null;
  };
  const r = t.match(/^(.+?)\s+to\s+(.+)$/i) || t.match(/^(-?[\d,.]+)\s*-\s*(-?[\d,.]+)$/);
  if (r) {
    const a = r[1].trim(), b = r[2].trim();
    const lo = !isNaN(N(a)) ? { lo: N(a) } : one(a); const hiOver = b.match(/^(?:under|below|less than|<)\s*(.+)$/i);
    const hi = hiOver ? (!isNaN(N(hiOver[1])) ? { hi: N(hiOver[1]) } : null) : !isNaN(N(b)) ? { hi: N(b), hiInc: true } : one(b);
    if (lo && hi && lo.lo !== undefined && hi.hi !== undefined) return { lo: lo.lo, ...(lo.loInc === false ? { loInc: false } : {}), hi: hi.hi, ...(hi.hiInc ? { hiInc: true } : {}) };
  }
  const o = one(t); if (o) return o;
  const neg = t.match(/^not\s+(.+)$/i);
  const vals = (neg ? neg[1] : t).split(',').map(x => x.trim()).filter(Boolean).map(x => (/^".*"$/.test(x) ? x.slice(1, -1) : !isNaN(N(x)) && !/^0\d/.test(x) ? N(x) : x));
  if (!vals.length) return null;
  return neg ? { in: vals, not: true } : { in: vals };
}
/** A result cell read back: a number when it is one ("1,500" too), else the text. */
export const parseVal = (t: any): Val => { if (t === null || t === undefined) return null; if (typeof t === 'number') return t; const s = String(t).trim(); if (!s) return null; const n = N(s); return isNaN(n) || /^0\d/.test(s) ? s.replace(/^"(.*)"$/, '$1') : n; };
export const valText = (v: Val | undefined) => (v === null || v === undefined ? '' : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 6 }) : String(v));

/** A new, empty table of each kind. */
export function newTable(kind: RuleTable['kind'], name: string): RuleTable {
  if (kind === 'split') return { kind, key: '', seed: name, arms: [{ id: rid(), label: 'Champion', percent: 50 }, { id: rid(), label: 'Challenger', percent: 50 }] };
  if (kind === 'points') return { kind, base: 0, attrs: [{ id: rid(), word: '', bins: [{ id: rid(), when: {}, points: 0 }] }] };
  if (kind === 'lookup') return { kind, inputs: [''], outputs: [name], policy: 'first', rows: [{ id: rid(), when: [{}], then: [null] }], otherwise: [null] };
  return { kind, row: '', col: '', rows: [{}], cols: [{}], values: [[null]], otherwise: null };
}

/** One line of a table in words, for summaries and the topic map. */
export function tableSummary(t: RuleTable, label: (p: string) => string): string {
  if (t.kind === 'split') return `split by ${label(t.key)}: ${(t.arms || []).map(a => `${a.label} ${a.percent}%`).join(', ')}`;
  if (t.kind === 'points') return `points table: ${(t.attrs || []).map(a => label(a.word)).join(', ')}`;
  if (t.kind === 'lookup') return `lookup table on ${(t.inputs || []).map(label).join(', ')} (${(t.rows || []).length} lines)`;
  return `grid of ${label(t.row)} by ${label(t.col)}`;
}

// ---- Turn into a table: an IF chain on words that hands back fixed values is a table ----
type Tok = { kind: 'if'; word: string; op: string; value: string; then: Tok; else: Tok } | { kind: 'const'; v: string } | { kind: 'sum'; parts: Tok[] };
const CONST = /^(-?\d+(?:\.\d+)?|"[^"]*"|'[^']*')$/;
function splitTop(s: string, sep: string): string[] {
  const out: string[] = []; let d = 0, q = '', start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '(') d++; else if (c === ')') d--;
    else if (d === 0 && c === sep) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start)); return out;
}
function parseIf(src: string): Tok | null {
  const s = src.trim();
  if (CONST.test(s)) return { kind: 'const', v: s };
  const m = s.match(/^if\s*\(([\s\S]*)\)$/i); if (!m) return null;
  const parts = splitTop(m[1], ','); if (parts.length !== 3) return null;
  // the closing bracket must be the one that opened the IF
  let d = 0; for (let i = 0; i < m[1].length; i++) { if (m[1][i] === '(') d++; if (m[1][i] === ')' && --d < 0) return null; }
  const c = parts[0].trim().match(/^([A-Za-z_][\w.]*)\s*(>=|<=|!=|==|=|>|<|≥|≤)\s*(-?\d+(?:\.\d+)?|"[^"]*"|'[^']*')$/);
  if (!c) return null;
  const then = parseIf(parts[1]); const els = parseIf(parts[2]); if (!then || !els) return null;
  return { kind: 'if', word: c[1], op: c[2].replace('≥', '>=').replace('≤', '<='), value: c[3], then, else: els };
}
const lit = (v: string): Val => (/^["']/.test(v) ? v.slice(1, -1) : Number(v));
function condOf(op: string, v: string): Cond {
  const x = lit(v);
  if (op === '=' || op === '==') return { in: [x as any] };
  if (op === '!=') return { in: [x as any], not: true };
  const n = Number(x);
  return op === '<' ? { hi: n } : op === '<=' ? { hi: n, hiInc: true } : op === '>' ? { lo: n, loInc: false } : { lo: n };
}
/** The rows of a chain of IFs (first one that holds wins); each row: conditions by word, and the value. */
function rowsOf(t: Tok, at: Record<string, Cond> = {}): { when: Record<string, Cond>; v: string }[] | null {
  if (t.kind === 'const') return [{ when: at, v: t.v }];
  if (t.kind !== 'if' || at[t.word] && t.word in at) return null;
  const a = rowsOf(t.then, { ...at, [t.word]: condOf(t.op, t.value) }); const b = rowsOf(t.else, at);
  return a && b ? [...a, ...b] : null;
}
/** A calculation's formula as a table, or null when it is not a plain range/lookup pattern. */
export function formulaAsTable(expr: string, name: string): RuleTable | null {
  const src = String(expr ?? '').trim(); if (!src) return null;
  // a sum of single-word chains (and a starting number) is a points table
  const terms = splitTop(src, '+');
  if (terms.length > 1) {
    let base = 0; const attrs: PointsTable['attrs'] = [];
    for (const p of terms) {
      const s = p.trim(); if (CONST.test(s) && !/^["']/.test(s)) { base += Number(s); continue; }
      const t = parseIf(s); const rows = t && rowsOf(t); if (!t || t.kind !== 'if' || !rows) return null;
      const words = Array.from(new Set(rows.flatMap(r => Object.keys(r.when)))); if (words.length !== 1 || rows.some(r => /^["']/.test(r.v))) return null;
      attrs.push({ id: rid(), word: words[0], bins: tidyBins(rows.map(r => ({ id: rid(), when: r.when[words[0]] || {}, points: Number(r.v) }))) });
    }
    if (attrs.length) return { kind: 'points', base, attrs };
    return null;
  }
  const t = parseIf(src); if (!t || t.kind !== 'if') return null;
  const rows = rowsOf(t); if (!rows || rows.length < 2) return null;
  const words: string[] = []; rows.forEach(r => Object.keys(r.when).forEach(w => { if (!words.includes(w)) words.push(w); }));
  if (words.length > 4) return null;
  const last = rows[rows.length - 1];
  const body = Object.keys(last.when).length ? rows : rows.slice(0, -1);
  const lk: LookupTable = { kind: 'lookup', inputs: words, outputs: [name], policy: 'first',
    rows: body.map(r => ({ id: rid(), when: words.map(w => r.when[w] || {}), then: [lit(r.v)] })), otherwise: Object.keys(last.when).length ? null : [lit(last.v)] };
  // two words where every band of the first has the same bands of the second, and no catch-all: a grid
  if (words.length === 2 && !lk.otherwise) {
    const by = new Map<string, { c: Cond; vals: Val[] }[]>(); const rowConds: Cond[] = [];
    for (const r of lk.rows) { const k = JSON.stringify(r.when[0]); if (!by.has(k)) { by.set(k, []); rowConds.push(r.when[0]); } by.get(k)!.push({ c: r.when[1], vals: r.then }); }
    const cols = Array.from(by.values())[0].map(x => x.c);
    const same = Array.from(by.values()).every(xs => xs.length === cols.length && xs.every((x, i) => JSON.stringify(x.c) === JSON.stringify(cols[i])));
    if (same && rowConds.length > 1 && cols.length > 1) return { kind: 'grid', row: words[0], col: words[1], rows: rowConds, cols, values: Array.from(by.values()).map(xs => xs.map(x => x.vals[0])), otherwise: null };
  }
  return tidy(lk);
}
/** An IF chain on one word compares "at most 11", then "at most 13": as bands they read "up to 11", "over 11 to 13".
 *  Same values (the first line that holds wins either way), no overlaps shown. */
function bands(cs: Cond[]): Cond[] {
  let prev: Cond | null = null;
  return cs.map(c => {
    let out = c;
    const upper = (x: Cond | null) => !!x && !x.in && x.hi !== undefined && x.hi !== null;
    if (prev && upper(c) && (c.lo === undefined || c.lo === null) && upper(prev)) out = { lo: prev.hi as number, ...(prev.hiInc ? { loInc: false } : {}), hi: c.hi, ...(c.hiInc ? { hiInc: true } : {}) };
    // "at least 683", then "at least 627": the second is "627 to under 683"
    const lower = (x: Cond | null) => !!x && !x.in && x.lo !== undefined && x.lo !== null && (x.hi === undefined || x.hi === null);
    if (prev && lower(c) && lower(prev) && (prev.lo as number) > (c.lo as number)) out = { lo: c.lo, ...(c.loInc === false ? { loInc: false } : {}), hi: prev.lo, ...(prev.loInc === false ? { hiInc: true } : {}) };
    prev = c.in ? null : c; return out;
  });
}
function tidy(t: LookupTable): LookupTable {
  if (t.inputs.length !== 1) return t;
  const cs = bands(t.rows.map(r => r.when[0]));
  return { ...t, rows: t.rows.map((r, i) => ({ ...r, when: [cs[i]] })) };
}
/** Points table bins as bands too. */
export function tidyBins<B extends { when: Cond }>(bins: B[]): B[] { const cs = bands(bins.map(b => b.when)); return bins.map((b, i) => ({ ...b, when: cs[i] })); }

// ---- Paste or import from Excel ----
const isHeader = (row: any[]) => row.some(c => typeof c === 'string' && /[A-Za-z]/.test(c) && parseCond(c)?.in && !/^(otherwise|any)$/i.test(c.trim()));
/** Rows read from Excel (first row naming the columns, or not) into a table of the same kind. `word` turns a column
 *  title or characteristic name into its data word. */
export function tableFromRows(kind: RuleTable['kind'], rows: any[][], name: string, word: (title: string) => string, current?: RuleTable): RuleTable {
  const clean = rows.map(r => (r || []).map(c => (c === undefined || c === null ? '' : c instanceof Date ? c.toISOString().slice(0, 10) : c))).filter(r => r.some(c => String(c).trim() !== ''));
  const cell = (c: any) => parseCond(String(c)) || {};
  if (kind === 'grid') {
    const [head, ...body] = clean;
    const corner = String(head[0] ?? ''); const [rw, cw] = corner.split(/\s*[\\/×x]\s*/);
    const cur = current?.kind === 'grid' ? current : null;
    return { kind: 'grid', row: rw ? word(rw) : cur?.row || '', col: cw ? word(cw) : cur?.col || '', cols: head.slice(1).map(cell),
      rows: body.map(r => cell(r[0])), values: body.map(r => head.slice(1).map((_, j) => parseVal(r[j + 1]))), otherwise: cur?.otherwise ?? null };
  }
  if (kind === 'points') {
    // Characteristic · Value (or From · To) · Points · Reason
    const head = clean[0] && isHeader(clean[0]) ? clean[0].map(h => String(h).toLowerCase()) : null;
    const body = head ? clean.slice(1) : clean;
    const at = (n: RegExp, d: number) => { const i = head ? head.findIndex(h => n.test(h)) : -1; return i >= 0 ? i : d; };
    const from = head ? head.findIndex(h => /^from|^min/.test(h)) : -1, to = head ? head.findIndex(h => /^to$|^to\b|^max/.test(h)) : -1;
    const ci = at(/charact|attribute|data|word|field/, 0), vi = at(/value|band|bin|range/, 1);
    const pi = at(/point|score/, from >= 0 ? Math.max(from, to) + 1 : 2), ri = at(/reason/, -1);
    const attrs: PointsTable['attrs'] = []; let cur: PointsTable['attrs'][number] | null = null;
    for (const r of body) {
      const nm = String(r[ci] ?? '').trim();
      if (nm) { const w = word(nm); cur = attrs.find(a => a.word === w) || null; if (!cur) { cur = { id: rid(), word: w, bins: [] }; attrs.push(cur); } }
      if (!cur) continue;
      const when: Cond = from >= 0 ? { ...(String(r[from]).trim() !== '' ? { lo: N(String(r[from])) } : {}), ...(to >= 0 && String(r[to]).trim() !== '' ? { hi: N(String(r[to])), hiInc: true } : {}) } : cell(r[vi]);
      cur.bins.push({ id: rid(), when, points: Number(parseVal(r[pi])) || 0, ...(ri >= 0 && String(r[ri] ?? '').trim() ? { reason: String(r[ri]).trim() } : {}) });
    }
    return { kind: 'points', base: current?.kind === 'points' ? current.base ?? 0 : 0, attrs };
  }
  // lookup: the columns of the current table (conditions, then results), or the last column as the result
  const cur = current?.kind === 'lookup' ? current : null;
  const head = clean[0] && isHeader(clean[0]) ? clean[0].map(String) : null; const body = head ? clean.slice(1) : clean;
  const width = Math.max(...body.map(r => r.length), head?.length || 0);
  const nOut = cur ? Math.max(1, (cur.outputs || [name]).length) : 1; const nIn = Math.max(1, width - nOut);
  const inputs = head ? head.slice(0, nIn).map(h => word(h)) : cur?.inputs?.length === nIn ? cur.inputs : Array.from({ length: nIn }, (_, i) => cur?.inputs?.[i] || '');
  const outputs = head && !cur ? [name] : cur?.outputs?.length ? cur.outputs : [name];
  const other = body.find(r => /^otherwise$/i.test(String(r[0]).trim()));
  return { kind: 'lookup', inputs, outputs, policy: cur?.policy || 'first',
    rows: body.filter(r => r !== other).map(r => ({ id: rid(), when: inputs.map((_, i) => cell(r[i])), then: outputs.map((_, j) => parseVal(r[nIn + j])) })),
    otherwise: other ? outputs.map((_, j) => parseVal(other[nIn + j])) : cur?.otherwise ?? null };
}

/** What is wrong with a split, in plain words (the server checks the same). */
export function splitProblems(t: SplitTable): string[] {
  const out: string[] = []; const arms = t.arms || [];
  if (!t.key) out.push('Choose the data field that keeps an applicant on the same side');
  if (arms.length < 2) out.push('A split needs at least two sides');
  const total = Math.round(arms.reduce((s, a) => s + (Number(a.percent) || 0), 0) * 100) / 100;
  if (arms.length && total !== 100) out.push(`The shares add up to ${total}%, they must add up to 100%`);
  arms.forEach((a, i) => { if (!String(a.label || '').trim()) out.push(`Side ${i + 1} has no name`); });
  const names = arms.map(a => String(a.label).trim().toLowerCase()); if (new Set(names).size !== names.length) out.push('Two sides have the same name');
  return out;
}
