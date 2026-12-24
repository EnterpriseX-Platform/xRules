// Overlap and gap checks for a decision table, told in plain words.
// Only claims what it can prove: cells it cannot read (text patterns, arrays) stop the check for that pair or column.
import { date8, dateText, kindOf } from './cellText';
import { dateSign, dateWords, isDated } from './lineDates';
import { parseCellExpression } from './operators';
import { setOf } from '@/lib/terms';

type Num = { k: 'num'; lo: number; loIn: boolean; hi: number; hiIn: boolean };
type Cond = { k: 'any' } | Num | { k: 'set'; vals: string[]; neg: boolean } | { k: 'null'; neg: boolean } | { k: '?' };
/** `unchecked`: from this line on the check stopped, said so nobody takes silence for "no overlaps". */
export type Finding = { kind: 'overlap' | 'gap' | 'unused' | 'unchecked'; rows: number[]; text: string };

const INF = Infinity;
const toNum = (v: any) => (v === '' || v === null || v === undefined || isNaN(Number(String(v).replace(/,/g, ''))) ? NaN : Number(String(v).replace(/,/g, '')));
const list = (v: any): string[] => (Array.isArray(v) ? v : String(v ?? '').replace(/^\[|\]$/g, '').split(',')).map(x => String(x).trim().replace(/^["']|["']$/g, '')).filter(Boolean);

function read(cell: any): Cond {
  const { operator: op, args } = parseCellExpression(cell);
  const a = toNum(args[0]), b = toNum(args[1]);
  switch (op) {
    case 'ANY': case 'ELSE': return { k: 'any' };
    case 'NULL': return { k: 'null', neg: false };
    case '!NULL': return { k: 'null', neg: true };
    case '>': return isNaN(a) ? { k: '?' } : { k: 'num', lo: a, loIn: false, hi: INF, hiIn: false };
    case '>=': return isNaN(a) ? { k: '?' } : { k: 'num', lo: a, loIn: true, hi: INF, hiIn: false };
    case '<': return isNaN(a) ? { k: '?' } : { k: 'num', lo: -INF, loIn: false, hi: a, hiIn: false };
    case '<=': return isNaN(a) ? { k: '?' } : { k: 'num', lo: -INF, loIn: false, hi: a, hiIn: true };
    case 'BTW': return isNaN(a) || isNaN(b) ? { k: '?' } : { k: 'num', lo: a, loIn: true, hi: b, hiIn: true };
    case 'BTW LO': return isNaN(a) || isNaN(b) ? { k: '?' } : { k: 'num', lo: a, loIn: false, hi: b, hiIn: true };
    case 'BTW RO': return isNaN(a) || isNaN(b) ? { k: '?' } : { k: 'num', lo: a, loIn: true, hi: b, hiIn: false };
    case '=': return !isNaN(a) ? { k: 'num', lo: a, loIn: true, hi: a, hiIn: true } : { k: 'set', vals: [String(args[0] ?? '')], neg: false };
    case '!=': return { k: 'set', vals: [String(args[0] ?? '')], neg: true };
    case 'IN': return { k: 'set', vals: list(args[0]), neg: false };
    case '!IN': return { k: 'set', vals: list(args[0]), neg: true };
    default: return { k: '?' };
  }
}

function meet(x: Cond, y: Cond): Cond | null | undefined {   // null = no common value · undefined = cannot tell
  if (x.k === '?' || y.k === '?') return undefined;
  if (x.k === 'any') return y; if (y.k === 'any') return x;
  if (x.k === 'null' || y.k === 'null') {
    if (x.k === 'null' && y.k === 'null') return x.neg === y.neg ? x : null;
    const n = (x.k === 'null' ? x : y) as any; const o = x.k === 'null' ? y : x;
    return n.neg ? o : null;
  }
  if (x.k === 'num' && y.k === 'num') {
    const lo = Math.max(x.lo, y.lo), hi = Math.min(x.hi, y.hi);
    const loIn = x.lo === y.lo ? x.loIn && y.loIn : (x.lo > y.lo ? x.loIn : y.loIn);
    const hiIn = x.hi === y.hi ? x.hiIn && y.hiIn : (x.hi < y.hi ? x.hiIn : y.hiIn);
    if (lo > hi || (lo === hi && !(loIn && hiIn))) return null;
    return { k: 'num', lo, loIn, hi, hiIn };
  }
  if (x.k === 'set' && y.k === 'set') {
    if (!x.neg && !y.neg) { const v = x.vals.filter(a => y.vals.includes(a)); return v.length ? { k: 'set', vals: v, neg: false } : null; }
    if (x.neg && y.neg) return { k: 'set', vals: Array.from(new Set([...x.vals, ...y.vals])), neg: true };
    const pos = x.neg ? y : x, neg = x.neg ? x : y;
    const v = (pos as any).vals.filter((a: string) => !(neg as any).vals.includes(a)); return v.length ? { k: 'set', vals: v, neg: false } : null;
  }
  // number against a list of values: keep the listed numbers inside the range
  const n = (x.k === 'num' ? x : y) as Num, s = (x.k === 'set' ? x : y) as any;
  if (s.neg) return n;
  const v = s.vals.filter((a: string) => { const k = toNum(a); return !isNaN(k) && (k > n.lo || (k === n.lo && n.loIn)) && (k < n.hi || (k === n.hi && n.hiIn)); });
  return v.length ? { k: 'set', vals: v, neg: false } : null;
}

export function rangeText(c: Cond, fmt: (n: number) => string): string {
  if (c.k === 'num') {
    if (c.lo === c.hi) return `= ${fmt(c.lo)}`;
    if (c.lo === -INF) return `${c.hiIn ? 'at most' : 'less than'} ${fmt(c.hi)}`;
    if (c.hi === INF) return `${c.loIn ? 'at least' : 'more than'} ${fmt(c.lo)}`;
    return `${c.loIn ? 'from' : 'over'} ${fmt(c.lo)} ${c.hiIn ? 'to' : 'up to, not including,'} ${fmt(c.hi)}`;
  }
  if (c.k === 'set') return `${c.neg ? 'not' : 'is'} ${c.vals.join(', ')}`;
  if (c.k === 'null') return c.neg ? 'given' : 'not given';
  return '';
}

export function tableChecks(def: any, label: (name: string) => string, fmt: (name: string, n: number) => string): Finding[] {
  return [...plainChecks(def, label, fmt), ...setCoverage(def, label)];
}

/** A table that decides by a value set (first match / only one) should have a line for every value of the set. */
function setCoverage(def: any, label: (name: string) => string): Finding[] {
  const cols: any[] = def?.inputs || []; const rows: any[] = def?.rules || [];
  const policy = String(def?.hitPolicy || '').toUpperCase();
  if (!['FIRST', 'FIRST_MATCH', 'UNIQUE'].includes(policy) || !rows.length) return [];
  if (rows.some(r => (r.inputs || []).some((c: any) => /^\s*(else|_else_)\s*$/i.test(String(c ?? ''))))) return [];
  const out: Finding[] = [];
  cols.forEach((col, k) => {
    const vs = setOf(col.name); if (!vs || !vs.codes.length) return;
    const covered = new Set<string>();
    const expand = (v: string) => (/^GROUP:/i.test(v) ? [] : [v]);
    for (const r of rows) {
      const { operator: op, args } = parseCellExpression(r.inputs?.[k]);
      const vals = (op === 'IN' || op === '!IN' ? list(args[0]) : [String(args[0] ?? '')]).flatMap(v => (/^GROUP:/i.test(v) ? [v] : expand(v)));
      const codes = (v: string) => (/^GROUP:/i.test(v) ? [] : [v]);
      if (op === 'ANY' || op === 'ELSE') return;
      if (op === '=' || op === 'IN') vals.forEach(v => codes(v).forEach(c => covered.add(c)));
      if (op === '!=' || op === '!IN') vs.codes.filter(c => !vals.includes(c)).forEach(c => covered.add(c));
      if (vals.some(v => /^GROUP:/i.test(v))) return; // group members are not known here: cannot prove a gap
    }
    const missing = vs.codes.filter(c => !covered.has(c));
    if (missing.length) out.push({ kind: 'gap', rows: [], text: `No line covers ${label(col.name)} ${missing.slice(0, 8).map(c => vs.labels[c] || c).join(', ')}${missing.length > 8 ? ` and ${missing.length - 8} more` : ''}` });
  });
  return out;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
/** Is every value of `b` also one of `a`: the common part of the two (meet) is `b` itself. */
function covers(a: Cond, b: Cond): boolean {
  if (a.k === 'any') return b.k !== '?';
  if (b.k === 'num' && (b.lo > b.hi || (b.lo === b.hi && !(b.loIn && b.hiIn)))) return false;   // no value at all
  if (a.k === 'num' && b.k === 'num') return (a.lo < b.lo || (a.lo === b.lo && (a.loIn || !b.loIn))) && (a.hi > b.hi || (a.hi === b.hi && (a.hiIn || !b.hiIn)));
  const m = meet(a, b); if (!m || m.k !== b.k) return false;
  if (m.k === 'set' && b.k === 'set') return m.neg === b.neg && sameSet(m.vals, b.vals);
  if (m.k === 'null' && b.k === 'null') return m.neg === b.neg;
  return m.k === 'num' && b.k === 'num' ? m.lo === b.lo && m.hi === b.hi && m.loIn === b.loIn && m.hiIn === b.hiIn : m.k === 'any';
}
/** The values a condition names one by one (= A, IN A, B), as keys that agree wherever `meet` would find a common value;
 *  null for a condition that is no such list (any, a range, not A). */
function namedValues(c: Cond): (string | number)[] | null {
  const key = (v: string) => { const n = toNum(v); return isNaN(n) ? v : n; };
  if (c.k === 'num') return c.lo === c.hi ? [c.lo] : null;
  return c.k === 'set' && !c.neg ? Array.from(new Set(c.vals.map(key))) : null;
}
/** The lines before the one asked about that can have a value in common with it, found by the values they name instead of
 *  going through all of them. Lines are added in order, after they were asked about. */
class Before {
  private cols: { named: Map<string | number, number[]>; open: number[] }[];
  private all: number[] = [];
  constructor(n: number) { this.cols = Array.from({ length: n }, () => ({ named: new Map(), open: [] })); }
  add(ri: number, line: Cond[]) {
    this.all.push(ri);
    line.forEach((c, k) => { const col = this.cols[k]; const vs = namedValues(c); if (!vs) { col.open.push(ri); return; } for (const v of vs) { const at = col.named.get(v); if (at) at.push(ri); else col.named.set(v, [ri]); } });
  }
  /** `covering`: only lines that hold all of this one's cases are wanted, and a list of values never holds an open condition. */
  for(line: Cond[], covering: boolean): number[] {
    let best: number[][] = [this.all], size = this.all.length;
    line.forEach((c, k) => { const { named, open } = this.cols[k]; const vs = namedValues(c); if (!vs && !covering) return;
      const lists = [open, ...(vs || []).map(v => named.get(v)).filter((x): x is number[] => !!x)]; const n = lists.reduce((a, x) => a + x.length, 0); if (n < size) { best = lists; size = n; } });
    return best.length === 1 ? best[0] : Array.from(new Set(best.flat())).sort((a, b) => a - b);
  }
}
/** Pairs of lines compared at most: past this the check stops and says where, rather than holding up the page. */
const MOST_PAIRS = 20_000_000, MOST_OVERLAPS = 500;

/** The days a line holds, as a condition like the others: two lines that never hold on the same day do not meet. */
function period(r: any): Cond {
  if (!isDated(r)) return { k: 'any' }; const at = (v: any, open: number) => (v ? Number(date8(v) ?? NaN) : open); const lo = at(r.validFrom, -INF), hi = at(r.validTo, INF);
  return isNaN(lo) || isNaN(hi) ? { k: '?' } : { k: 'num', lo, loIn: lo > -INF, hi, hiIn: hi < INF };
}
const DAYS = { name: '', type: 'date' };

function plainChecks(def: any, label: (name: string) => string, fmt: (name: string, n: number) => string): Finding[] {
  const asked: any[] = def?.inputs || [];
  const rows: any[] = (def?.rules || []);
  if (!asked.length || !rows.length) return [];
  // the days of the lines are one more column, only where a line has any
  const dated = rows.some(isDated), cols: any[] = dated ? [...asked, DAYS] : asked;
  // the same condition stands on many lines: it is read once
  const known = new Map<string, Cond>(); const cond = (cell: any): Cond => { if (typeof cell !== 'string') return read(cell); let c = known.get(cell); if (!c) known.set(cell, c = read(cell)); return c; };
  const grid: Cond[][] = rows.map(r => [...asked.map((_, i) => cond(r.inputs?.[i])), ...(dated ? [period(r)] : [])]);
  // dates are kept as numbers (20240630): a column holds them by its type, or when that says nothing and every limit is a day
  const isDay = (n: number) => Math.abs(n) === INF || !!date8(n);
  const days = cols.map((c, k) => { const kind = kindOf(c.type); const xs = grid.map(r => r[k]).filter((x): x is Num => x.k === 'num'); return kind === 'date' || (kind !== 'number' && xs.some(x => x.lo !== x.hi) && xs.every(x => isDay(x.lo) && isDay(x.hi))); });
  const say = (k: number) => (n: number) => (days[k] && isDay(n) ? dateText(n) : fmt(cols[k].name, n));
  const at = (n: number) => { const d = date8(n); return d ? Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6)) : NaN; };
  const allAny = (ri: number) => grid[ri].every((c, k) => c.k === 'any' || k >= asked.length);
  const out: Finding[] = [];
  const first = ['FIRST', 'FIRST_MATCH'].includes(String(def?.hitPolicy || '').toUpperCase());
  const unique = String(def?.hitPolicy || '').toUpperCase() === 'UNIQUE';
  // lines with "or" groups or a further condition on a word are not plain intervals: leave them out of the checks
  const grouped = (ri: number) => (rows[ri]?.or || []).length > 0 || (rows[ri]?.more || []).length > 0 || rows[ri]?.match === 'any';
  // "every line that matches" collects: a case no line covers simply adds nothing, so gaps are not reported
  const collects = !first && !unique;

  const before = new Before(cols.length); let pairs = 0;
  const stop = (ri: number, why: string) => out.push({ kind: 'unchecked', rows: [ri + 1], text: `${why}: lines from ${(ri + 1).toLocaleString('en-US')} on are not checked for overlaps` });
  const same = (i: number, j: number) => JSON.stringify(rows[i].inputs) === JSON.stringify(rows[j].inputs) && dateSign(rows[i]) === dateSign(rows[j]);

  // first match: lines overlap on purpose (720, then 660, then 600); told is only the line that can never be reached
  if (first) for (let j = 0; j < rows.length; j++) {
    if (grouped(j)) continue;
    const maybe = before.for(grid[j], true); if (pairs > MOST_PAIRS) { stop(j, 'A long table'); break; }
    let i = -1; for (const x of maybe) { pairs++; if (grid[x].every((c, k) => covers(c, grid[j][k]))) { i = x; break; } }
    // a line that is never reached reaches nothing itself: whatever it covers, the line that covers it does too
    if (i < 0) { before.add(j, grid[j]); continue; }
    out.push(same(i, j) ? { kind: 'overlap', rows: [i + 1, j + 1], text: `Lines ${i + 1} and ${j + 1} have the same conditions` }
      : { kind: 'unused', rows: [i + 1, j + 1], text: `Line ${j + 1} is never used: line ${i + 1} matches first` });
  }

  // only one may match: every column has a common value (lines that collect are meant to overlap)
  if (unique) { const hits: Finding[] = [];
    for (let j = 0; j < rows.length; j++) {
      if (allAny(j) || grouped(j)) continue;
      if (pairs > MOST_PAIRS || hits.length >= MOST_OVERLAPS) { stop(j, pairs > MOST_PAIRS ? 'A long table' : 'Many overlaps'); break; }
      for (const i of before.for(grid[j], false)) {
        pairs++; const common: Cond[] = [];
        for (let k = 0; k < cols.length; k++) { const m = meet(grid[i][k], grid[j][k]); if (!m) break; common.push(m); }
        if (common.length < cols.length) continue;
        const where = common.map((c, k) => (c.k === 'any' || k >= asked.length ? '' : `${label(cols[k].name)} ${rangeText(c, say(k))}`)).filter(Boolean).join(' and ');
        const both = dated ? common[asked.length] : null, when = both?.k === 'num' ? ` ${dateWords({ validFrom: both.lo > -INF ? String(both.lo) : null, validTo: both.hi < INF ? String(both.hi) : null })}` : '';
        hits.push({ kind: 'overlap', rows: [i + 1, j + 1], text: same(i, j) ? `Lines ${i + 1} and ${j + 1} have the same conditions` : `Lines ${i + 1} and ${j + 1} both match ${where ? 'when ' + where : 'every case'}${when} · only one may match` });
      }
      before.add(j, grid[j]);
    }
    out.push(...hits.sort((a, b) => a.rows[0] - b.rows[0] || a.rows[1] - b.rows[1]));
  }

  // gaps: only when every row constrains the same one column (others any) — then the union on that column is exact
  if (collects || rows.some((_, r) => allAny(r) || grouped(r))) return out;
  const used = new Set<number>(); let readable = true;
  grid.forEach(r => r.forEach((c, k) => { if (c.k !== 'any') used.add(k); if (c.k === '?') readable = false; }));
  if (!readable || used.size !== 1) return out;
  const k = Array.from(used)[0]; const name = cols[k].name;
  const conds = grid.map(r => r[k]);
  const nums = conds.filter((c): c is Num => c.k === 'num');
  const onlyNum = conds.every(c => c.k === 'num' || c.k === 'null');
  if (onlyNum && nums.length) {
    const s = [...nums].sort((a, b) => a.lo - b.lo || (a.loIn === b.loIn ? 0 : a.loIn ? -1 : 1));
    let lo = -INF, loIn = false; // uncovered starts at (-inf
    const gaps: Num[] = [];
    let curHi = -INF, curHiIn = false, started = false;
    for (const iv of s) {
      if (!started) {
        if (iv.lo > -INF || (iv.lo === -INF && false)) gaps.push({ k: 'num', lo: -INF, loIn: false, hi: iv.lo, hiIn: !iv.loIn });
        curHi = iv.hi; curHiIn = iv.hiIn; started = true; continue;
      }
      const touches = iv.lo < curHi || (iv.lo === curHi && (iv.loIn || curHiIn));
      if (!touches) gaps.push({ k: 'num', lo: curHi, loIn: !curHiIn, hi: iv.lo, hiIn: !iv.loIn });
      if (iv.hi > curHi || (iv.hi === curHi && iv.hiIn)) { curHi = iv.hi; curHiIn = iv.hiIn; }
    }
    if (curHi < INF) gaps.push({ k: 'num', lo: curHi, loIn: !curHiIn, hi: INF, hiIn: false });
    void lo; void loIn;
    // no day lies between the last of June and the first of July
    for (const g of gaps) if (!(days[k] && !g.loIn && !g.hiIn && at(g.hi) - at(g.lo) === 86400000)) out.push({ kind: 'gap', rows: [], text: `No line covers ${label(name)} ${rangeText(g, say(k))}` });
  }
  if (!conds.some(c => c.k === 'null' && !c.neg)) out.push({ kind: 'gap', rows: [], text: `No line covers ${label(name)} not given` });
  return out;
}
