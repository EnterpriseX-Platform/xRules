// Table lines of a calculation: a Points table (score card), a Lookup table and a Grid (two-way matrix).
// A line { name, table } works out its value from the table instead of a formula. The same rules run in the Rust
// engine (apps/xrules-engine/src/engines/rules/tables.rs); both are checked against tests/fixtures/rule_tables.json.
//
// A condition cell is one of:
//   {}                                   any value
//   { lo, hi, loInc, hiInc }             a range of numbers; either end may be left out; loInc defaults to true, hiInc to false
//   { in: [..], not? }                   one of the values (text or numbers); not: none of them
// A value is a number or text (null: nothing).

import { pickArm, pinWarning } from './split.js';
export type Cond = { lo?: number | null; hi?: number | null; loInc?: boolean; hiInc?: boolean; in?: (string | number)[]; not?: boolean };
export type Val = number | string | null;
export type PointsTable = { kind: 'points'; base?: number; attrs: { word: string; bins: { when: Cond; points: number; reason?: string }[] }[] };
export type LookupTable = { kind: 'lookup'; inputs: string[]; outputs?: string[]; rows: { when: Cond[]; then: Val[] }[]; otherwise?: Val[] | null; policy?: 'first' | 'best' };
export type GridTable = { kind: 'grid'; row: string; col: string; rows: Cond[]; cols: Cond[]; values: Val[][]; otherwise?: Val };
/** Split: each key lands in one arm by its percent (repeatable, see split.ts); the arm sets the line and its own words. */
export type SplitTable = { kind: 'split'; key: string; seed?: string; arms: { label: string; percent: number; sets?: Record<string, Val> }[] };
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

export type TableResult = { value: Val; outputs: Record<string, Val>; hit: { row?: number; col?: number; bins?: (number | null)[]; otherwise?: boolean }; reasons?: string[]; warning?: string };

/** Work out a table line. `get` reads a word (the same way the formulas read it); `name` is the line's result. */
export function evalTable(t: RuleTable, get: (word: string) => any, name: string): TableResult {
  if (t.kind === 'split') {
    const seed = String(t.seed || name); const arms = t.arms || [];
    const pinned = get(`Split.${seed}`);
    const hasPin = pinned !== undefined && pinned !== null && pinned !== '';
    // an unfinished split (no word that keeps a case on its side, or fewer than two sides) answers nothing, never a side
    if (!hasPin && (!t.key || arms.length < 2)) return { value: null as any, outputs: { [name]: null as any }, hit: { otherwise: true } } as any;
    const k = get(t.key);
    const label = pinned !== undefined && pinned !== null && pinned !== '' ? String(pinned)
      : pickArm(arms.map(a => ({ name: String(a.label), percent: Number(a.percent) || 0 })), k === undefined || k === null ? '' : String(k), seed);
    const at = arms.findIndex(a => String(a.label) === label);
    const outputs: Record<string, Val> = { ...((at >= 0 && arms[at].sets) || {}), [name]: label };
    const warning = hasPin ? pinWarning(seed, label, arms.map(a => String(a.label))) : undefined;
    return { value: label, outputs, hit: at >= 0 ? { row: at } : { otherwise: true }, ...(warning && { warning }) };
  }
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
export function tableProblems(t: RuleTable): string[] {
  const out: string[] = [];
  if (t.kind === 'points') (t.attrs || []).forEach(a => {
    if (!a.word) out.push('A characteristic has no data chosen');
    const other = (a.bins || []).some(b => isAnyCond(b.when));
    rangeProblems((a.bins || []).filter(b => !isAnyCond(b.when)).map(b => b.when), other).forEach(p => out.push(`${a.word}: ${p}`));
  });
  if (t.kind === 'lookup' && (t.inputs || []).length === 1) rangeProblems((t.rows || []).map(r => r.when?.[0]), !!(t.otherwise && t.otherwise.length)).forEach(p => out.push(p));
  if (t.kind === 'split') { const p = splitProblems(t); out.push(...p); }
  if (t.kind === 'grid') {
    rangeProblems(t.rows || [], t.otherwise !== undefined && t.otherwise !== null).forEach(p => out.push(`Rows: ${p}`));
    rangeProblems(t.cols || [], t.otherwise !== undefined && t.otherwise !== null).forEach(p => out.push(`Columns: ${p}`));
  }
  return out;
}

/** The words a table reads. */
export const tableWords = (t: RuleTable): string[] => (t.kind === 'split' ? [t.key] : t.kind === 'points' ? (t.attrs || []).map(a => a.word) : t.kind === 'lookup' ? t.inputs || [] : [t.row, t.col]).filter(Boolean);

/** What is wrong with a split, in plain words. */
export function splitProblems(t: SplitTable): string[] {
  const out: string[] = []; const arms = t.arms || [];
  if (!t.key) out.push('Choose the data field that keeps an applicant on the same side');
  if (arms.length < 2) out.push('A split needs at least two sides');
  const total = Math.round(arms.reduce((s, a) => s + (Number(a.percent) || 0), 0) * 100) / 100;
  if (arms.length && total !== 100) out.push(`The shares add up to ${total}%, they must add up to 100%`);
  arms.forEach((a, i) => { if (!String(a.label || '').trim()) out.push(`Side ${i + 1} has no name`); if (!(Number(a.percent) >= 0)) out.push(`Side ${i + 1} has no share`); });
  const names = arms.map(a => String(a.label).trim().toLowerCase()); if (new Set(names).size !== names.length) out.push('Two sides have the same name');
  return out;
}
