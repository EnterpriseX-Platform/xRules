// Decision tables whose lines use "or" groups or raise reason codes are evaluated here, in the API.
// A line: { inputs: [cell per column], match?: 'all'|'any', or?: [{ match?, when: { column: cell } }], reasons?: [code] }
// The line matches when any of its groups matches; a group matches all (or any) of its non-blank cells.
// The same cell language as the table: "-", "= x", "!= x", "< n", "<= n", "> n", ">= n", "BTW a AND b",
// "BTW LO/RO", "!BTW", "IN a,b", "!IN a,b", "null", "!null"/"not null", or a bare value (equals).

import { AsyncLocalStorage } from 'node:async_hooks';
import { evalExpression } from './sandbox.service.js';
import { compileExprWith, wordsSig, getter, pathsOf, asWordValue } from './expr.js';
import { dateWords } from './date-words.js';
import { tableWords } from './rule-tables.js';
import { AppError } from '../utils/errors.js';
import { hasDates, inForce, isDated, linesInForce } from './effective.js';

/** A condition names a group or a counted word the lists in use do not hold: a run on approved content (strict) stops, never "no match".
 *  Any other run goes on with no match and notes it, so a test run says it before a caller meets it. */
class NotHeldError extends AppError { constructor(what: string) { super('NOT_HELD', `${what} is not among the lists and data this decision is worked out with`, 500); } }
const NOTED = new AsyncLocalStorage<Set<string>>();
/** Collects in `notes` what conditions name and nobody holds, also in the rules that are called from here. */
export const noting = <T>(notes: Set<string>, fn: () => T): T => NOTED.run(notes, fn);
export const isNoting = () => !!NOTED.getStore();
/** The notes as warnings of a step (platform/testing.ts shows those). */
export const notedAs = (notes: Set<string>) => [...notes].map(what => ({ line: 0, word: '', message: `${what} is not among the lists and data, so its condition never matches` }));
function notHeld(what: string) { if (!CTX) return; if (CTX.strict) throw new NotHeldError(what); NOTED.getStore()?.add(what); }

// The decision date: "today", "days since", "N days ago" read it; a topic or a test case sets it, else the real date (platform/decision-day.ts).
/** by: who names the day. One that is forced (a simulation) or that the case names holds for everything the run reaches. */
export type RunDay = { asOf: Date | null; by?: 'forced' | 'case' | 'product' | 'today' };
const AS_OF = new AsyncLocalStorage<RunDay>();
export const runDay = (): RunDay | undefined => AS_OF.getStore();
export const onDay = <T>(day: RunDay, fn: () => T): T => AS_OF.run(day, fn);
export function withDecisionDate<T>(d: any, fn: () => T): T { return onDay({ asOf: d ? toDate(d) : null }, fn); }
/** A decision date carried by the data (a "decision date" / "decisionDate" field), if any. */
export function decisionDateIn(input: any): any {
  if (!input || typeof input !== 'object') return null;
  const k = Object.keys(input).find(x => /^(_|as[ _-]?of[ _-]?)?decision[ _-]?date$|^as[ _-]?of$/i.test(x.replace(/\s+/g, ' ')));
  return k ? input[k] : null;
}

type Group = { match?: string; cells: { name: string; cell: any }[] };
type Reason = { code: string; text: string; outcome: string; result?: string | null; priority: number };

const blank = (c: any) => c === null || c === undefined || (typeof c === 'string' && ['', '-', 'any'].includes(c.trim().toLowerCase()));
export const isElseCell = (c: any) => typeof c === 'string' && ['else', '_else_'].includes(c.trim().toLowerCase());
const plainGet = (o: any, path: string) => (o && typeof o === 'object' && path in o ? o[path] : String(path).split('.').reduce((a, k) => (a == null ? undefined : a[k]), o));

// ---- multi-level data: paths through lists (bureau_accounts[].payments[].days_past_due), aggregate words (@name),
// "any:" / "all:" columns over a list, tables run per item of a list, and value sets (codes, groups, extra columns).
type Entry = { v: any; at: string[] };
type Frame = { list: string; item: any; at: string[] };
/** strict: approved content, so what is missing in it is an error. */
export type ProjectCtx = { strict?: boolean; words?: { term: string; path: string }[]; /** the type of each data field, by its path */ types?: Record<string, string>; aggs: Record<string, any>; sets: Record<string, { name: string; rows: any[]; groups: Record<string, string[]>; columns: string[] }> };
let CTX: ProjectCtx | null = null; let ROOT: any = null; let FRAMES: Frame[] = []; let FIRED: string[][] = [];
const singular = (k: string) => k.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_\-]+/g, ' ').toLowerCase().replace(/ies$/, 'y').replace(/(?<!s)s$/, '');
/** Every value at a path, each with the list items it came through ("bureau account 3", "payment 5"). */
export function walk(o: any, path: string, at: string[] = []): Entry[] {
  let cur: Entry[] = [{ v: o, at }];
  for (const seg of String(path).split('.').filter(Boolean)) {
    const isList = seg.endsWith('[]'); const key = isList ? seg.slice(0, -2) : seg; const next: Entry[] = [];
    for (const c of cur) {
      const x = key === '' ? c.v : c.v && typeof c.v === 'object' ? c.v[key] : undefined;
      if (isList) (Array.isArray(x) ? x : []).forEach((it, i) => next.push({ v: it, at: [...c.at, `${singular(key) || 'item'} ${i + 1}`] }));
      else next.push({ v: x, at: c.at });
    }
    cur = next;
  }
  return cur;
}
/** A path read where the current list item (a per-item table, an aggregate) is in force. */
function resolveAll(path: string): Entry[] {
  for (let i = FRAMES.length - 1; i >= 0; i--) { const f = FRAMES[i]; if (path.startsWith(f.list + '.')) return walk(f.item, path.slice(f.list.length + 1), f.at); }
  return walk(ROOT, path);
}
const hasList = (p: string) => p.includes('[]');
function aggValue(path: string, must = true): any {
  const a = CTX?.aggs?.[path]; if (!a || !a.list) { if (must) notHeld(`The data field "${path.replace(/^@/, '')}"`); return undefined; }
  const list = String(a.list).endsWith('[]') ? String(a.list) : `${a.list}[]`;
  const rel = (f: string) => (f.startsWith(list + '.') ? f.slice(list.length + 1) : f);
  const vals: number[] = [];
  for (const e of resolveAll(list)) {
    FRAMES.push({ list, item: e.v, at: e.at });
    try {
      const conds = (Array.isArray(a.where) ? a.where : a.where ? [a.where] : []).filter((w: any) => w?.field && !blank(w.cell));
      if (!conds.every((w: any) => matchCell(w.cell, valueAt(`${list}.${rel(String(w.field))}`, w.field), ROOT))) continue;
      if (String(a.fn).toLowerCase() === 'count') { vals.push(1); continue; }
      const v = num(valueAt(`${list}.${rel(String(a.field || ''))}`, a.field)); if (!isNaN(v)) vals.push(v);
    } finally { FRAMES.pop(); }
  }
  switch (String(a.fn).toLowerCase()) {
    case 'count': return vals.length;
    case 'sum': return vals.reduce((x, y) => x + y, 0);
    case 'max': return vals.length ? Math.max(...vals) : null;
    case 'min': return vals.length ? Math.min(...vals) : null;
    case 'avg': return vals.length ? vals.reduce((x, y) => x + y, 0) / vals.length : null;
  }
  return null;
}
/** The totals ("@total_debt") of a project for a calculation: each is worked out over `input` once, and again only when a line sets
 *  the list it reads. undefined: the name is no total here. */
export function totalsOver(project: ProjectCtx | null | undefined, input: any): { get: (path: string) => any; has: (path: string) => boolean; changed: (name: string) => void } {
  const kept = new Map<string, any>(); const aggs = project?.aggs || {}; const own = project ? { ...project, strict: true } : null;   // what cannot be worked out is an error of the line, never 0
  // a limit that is itself worked out ("> income * 2") may change with any line
  // and one that names another total changes with the list of that one: both are worked out each time
  const fixed = (p: string): boolean => { const a = aggs[p]; return !!a && !String(a.field ?? '').startsWith('@') && [a.where].flat().every((w: any) => !w?.field || (!String(w.field).startsWith('@') && (c => !c || !isFormulaArg(c[2], c[1]))(String(w.cell ?? '').trim().match(/^(>=|<=|!=|>|<|=)\s*(.*)$/)))); };
  return {
    // a field whose name begins with "@" and that is known to the project is a field, also when the request leaves it out
    has: p => p.startsWith('@') && !!project && (!!aggs[p] || (plainGet(input, p) === undefined && !project.words?.some(w => w.path === p))),
    get: p => {
      if (kept.has(p)) return kept.get(p);
      const prev = { CTX, ROOT, FRAMES, FIRED }; CTX = own; ROOT = input; FRAMES = []; FIRED = [];
      try { const v = aggValue(p); if (fixed(p)) kept.set(p, v); return v; } finally { ({ CTX, ROOT, FRAMES, FIRED } = prev); }
    },
    changed: name => { for (const p of [...kept.keys()]) if (String(aggs[p].list).split('.')[0].replace(/\[\]$/, '') === name) kept.delete(p); },
  };
}
function valueAt(full: string, field?: string): any {
  if (field && String(field).startsWith('@')) return aggValue(String(field));
  const es = resolveAll(full); const rest = FRAMES.length && full.startsWith(FRAMES[FRAMES.length - 1].list + '.') ? full.slice(FRAMES[FRAMES.length - 1].list.length + 1) : full;
  return hasList(rest) ? es.map(e => e.v) : es[0]?.v;
}
/** value-set lookups: "margin of business_type" */
function setExtra(word: string, column: string, scope: any): any {
  const vs = CTX?.sets?.[word]; if (!vs) return undefined;
  const code = get(scope, word); const row = vs.rows.find((r: any) => String(r.code) === String(code));
  return row?.extra?.[column] ?? null;
}
const get = (o: any, path: string): any => {
  const p = String(path);
  if (p.startsWith('@')) return aggValue(p);
  if (o && typeof o === 'object' && p in o) return o[p];
  if (hasList(p) || FRAMES.length) return valueAt(p);
  const v = plainGet(o, p);
  if (v === undefined && CTX && p.includes('.')) { const i = p.lastIndexOf('.'); const w = p.slice(0, i); if (CTX.sets[w]) return setExtra(w, p.slice(i + 1), o); }
  return v;
};
const inGroup = (actual: any, g: string) => {
  const sets = Object.values(CTX?.sets || {}); if (!sets.some(s => s.groups?.[g])) notHeld(`The group "${g}"`);
  return sets.some(s => (s.groups?.[g] || []).map(String).includes(String(actual)));
};
const num = (v: any) => (v === '' || v === null || v === undefined ? NaN : Number(String(v).replace(/,/g, '')));
const unq = (s: string) => s.trim().replace(/^["']|["']$/g, '');
const list = (s: string) => String(s ?? '').replace(/^\[|\]$/g, '').split(',').map(unq).filter(x => x !== '');
const same = (a: any, b: string) => { if (/^GROUP:/i.test(String(b).trim())) return inGroup(a, unq(String(b)).replace(/^GROUP:\s*/i, '')); const d = cellDay(b), x = d === null ? null : dayOf(a); if (x !== null) return x === d; const n = num(b); return typeof a === 'number' || (!isNaN(n) && !isNaN(num(a)) && typeof a !== 'boolean') ? num(a) === n : String(a) === unq(b); };

// ---- dates and small formulas inside a line ("is at least monthly_income * 0.8", "is after 180 days ago")
/** A date from 20250115 / "2025-01-15" / an ISO time / a Date; null when it is not one. */
export function toDate(v: any): Date | null {
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v;
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).trim();
  let m = s.match(/^(\d{4})(\d{2})(\d{2})$/) || s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) { const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return isNaN(d.getTime()) ? null : d; }
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return new Date(Date.UTC(+m[3], +m[2] - 1, +m[1]));
  return null;
}
/** The day a value names, null when it is no day of the calendar (99999999 is an amount). */
export function dayOf(v: any): number | null {
  const d = toDate(v); if (!d || v instanceof Date) return d ? d.getTime() : null;
  const s = String(v).trim();
  const ymd = s.includes('/') ? s.split('/').reverse().map(x => x.padStart(2, '0')).join('') : s.replace(/-/g, '').slice(0, 8);
  return txt(d) === ymd ? d.getTime() : null;
}
/** The day written in a condition (2024-01-01, 20240101); a date with a time stays text. */
const cellDay = (s: string): number | null => { const t = unq(String(s)); return /^(\d{8}|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4})$/.test(t) ? dayOf(t) : null; };
const today = () => { const a = AS_OF.getStore()?.asOf; if (a) return new Date(a.getTime()); const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); };
/** The decision date of this run as a time. */
export const currentDay = (): number => today().getTime();
const DAY = 86400000;
const txt = (v: any) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10).replace(/-/g, '') : String(v));
const cnt = (n: any, d = 1) => { const x = Number(n); return n === undefined || n === null || n === '' || isNaN(x) ? d : Math.max(0, Math.floor(x)); };
const CODE = /^[\p{L}\p{M}\p{N}_.-]*$/u;
/** Does a text contain another: one of its items when the text lists codes ("M002:M003", "TH, SG"), else a part of it. An address, a time
 *  with words or a sentence has commas and colons too, and is no list; a text looked for that holds a separator is no item either.
 *  The same rule stands in the Rust engine (src/sim/table.rs `text_has`) and in the Studio (components/rule/textHas.ts). */
export function textHas(text: string, want: string): boolean {
  if (!/[:,]/.test(text)) return text.includes(want);
  const w = want.trim(); const items = /[:,\s]/.test(w) ? null : text.split(/[:,]/).map(x => x.trim());
  return items && items.every(x => CODE.test(x)) ? items.includes(w) : text.includes(w);
}
/** Text and list functions. Positions count from 1. A list is a real list or text split by ":" (SPLIT and ITEM take
 *  another separator as their last value). CONTAINS reads a list when the value is one, or a text that lists codes (textHas), else text. */
export const TEXT_FUNCS = {
  LEFT: (t: any, n?: any) => txt(t).slice(0, cnt(n)),
  RIGHT: (t: any, n?: any) => { const s = txt(t), k = cnt(n); return k ? s.slice(-k) : ''; },
  MID: (t: any, start: any, n?: any) => { const s = txt(t), a = Math.max(1, cnt(start)); return n === undefined ? s.slice(a - 1) : s.slice(a - 1, a - 1 + cnt(n, 0)); },
  LEN: (t: any) => (Array.isArray(t) ? t.length : txt(t).length),
  UPPER: (t: any) => txt(t).toUpperCase(),
  LOWER: (t: any) => txt(t).toLowerCase(),
  TRIM: (t: any) => txt(t).trim().replace(/\s+/g, ' '),
  STARTSWITH: (t: any, p: any) => txt(t).startsWith(txt(p)),
  ENDSWITH: (t: any, p: any) => txt(t).endsWith(txt(p)),
  SPLIT: (v: any, sep: any = ':') => (Array.isArray(v) ? v : txt(v).split(txt(sep) || ':').map(s => s.trim()).filter(s => s !== '')),
  ITEM: (list: any, i: any, sep: any = ':') => { const xs = Array.isArray(list) ? list : txt(list).split(txt(sep) || ':').map(s => s.trim()); const k = Number(i); return !isNaN(k) && k >= 1 ? xs[k - 1] ?? null : k < 0 ? xs[xs.length + k] ?? null : null; },
  // reasons raised so far in the run ("has reason M005", "has a Reject reason"); outcomes compare without case
  __has: (list: any, ...xs: any[]) => { const have = (Array.isArray(list) ? list : []).map(x => txt(x).trim().toLowerCase()); return xs.flat().some(x => have.includes(txt(x).trim().toLowerCase())); },
  CONTAINS: (list: any, v: any) => (Array.isArray(list) ? list.map(x => txt(x).trim()).includes(txt(v).trim()) : textHas(txt(list), txt(v))),
  // a history written one digit a month, latest first ("1113211…"): the worst digit and how many reach a level
  WORST: (t: any, n?: any) => histDigits(t, n).reduce((m, d) => Math.max(m, d), 0),
  COUNT_AT_LEAST: (t: any, level: any, n?: any) => histDigits(t, n).filter(d => d >= Number(level)).length,
};
function histDigits(t: any, n?: any): number[] { const s = txt(t); const k = n === undefined || n === null || n === '' ? s.length : cnt(n, s.length); return s.slice(0, k).split('').filter(c => /\d/.test(c)).map(Number); }
/** Functions a calculation or a line's value can use. */
export const DATE_FUNCS = {
  TODAY: () => today(),
  DATE: (v: any) => toDate(v),
  DAYS: (a: any, b?: any) => { const x = toDate(a), y = b === undefined ? today() : toDate(b); return x && y ? Math.round((y.getTime() - x.getTime()) / DAY) : null; },
  MONTHS: (a: any, b?: any) => { const x = toDate(a), y = b === undefined ? today() : toDate(b); return x && y ? (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + (y.getUTCMonth() - x.getUTCMonth()) - (y.getUTCDate() < x.getUTCDate() ? 1 : 0) : null; },
  YEARS: (a: any, b?: any) => { const m = DATE_FUNCS.MONTHS(a, b); return m === null ? null : Math.floor(m / 12); },
  ADD_DAYS: (a: any, n: any) => { const x = toDate(a); return x ? new Date(x.getTime() + Number(n) * DAY) : null; },
  /** "-" in a formula: the days between two dates, as DAYS(y, x). A date less a value that was not sent is no number. The same rule stands in the Rust engine (src/sim/expr.rs `minus`) and in the Studio (lib/expr.ts `minus`). */
  __minus: (x: any, y: any): number => {
    const told = (v: any) => v instanceof Date || typeof v === 'string', none = (v: any) => v === null || v === undefined || v === '';
    if (told(x) || told(y)) {
      const a = dayOf(x), b = dayOf(y); if (a !== null && b !== null) return Math.round((a - b) / DAY);
      if ((told(x) && a !== null && none(y)) || (told(y) && b !== null && none(x))) return NaN;
    }
    return x - y;
  },
  /** "-" between two data fields of type date (date-words.ts): no number when either is blank, where JavaScript makes 0 of two blanks. The same in the Rust engine (src/sim/expr.rs `less`) and in the Studio (lib/expr.ts `days`). */
  __days: (x: any, y: any): number => {
    const none = (v: any) => v === null || v === undefined || v === ''; if (none(x) || none(y)) return NaN;
    const a = dayOf(x), b = dayOf(y); return a !== null && b !== null ? Math.round((a - b) / DAY) : DATE_FUNCS.__minus(x, y);
  },
  ...TEXT_FUNCS,
  TEXT: (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10).replace(/-/g, '') : String(v ?? '')),
  // two lists read side by side: codes "003:004" with dates "20251015:20251101" (code k goes with date k)
  ZIP: (a: any, b: any, na = 'code', nb = 'date') => { const x = asList(a), y = asList(b); return x.map((v, i) => ({ [na]: v, [nb]: y[i] ?? null })); },
  ANY_PAIR: (codes: any, dates: any, which: any, days?: any) => pairHits(codes, dates, which, days) > 0,
  COUNT_PAIRS: (codes: any, dates: any, which: any, days?: any) => pairHits(codes, dates, which, days),
};
const asList = (v: any): any[] => (Array.isArray(v) ? v : String(v ?? '').split(':').map(s => s.trim()).filter(s => s !== ''));
/** How many pairs have a code in `which` ("003,004", or per-code windows "003=180,004=90") and a date at most `days`
 *  days before the decision date (no days: any date). */
function pairHits(codes: any, dates: any, which: any, days?: any): number {
  const cs = asList(codes), ds = asList(dates);
  const win = new Map<string, number | null>();
  (Array.isArray(which) ? which : String(which ?? '').split(/[,\s]+/)).map(String).filter(Boolean).forEach(w => { const [c, d] = w.split('='); win.set(c.trim(), d !== undefined ? Number(d) : days === undefined || days === null || days === '' ? null : Number(days)); });
  let n = 0;
  cs.forEach((c, i) => {
    const key = String(c).trim(); if (win.size && !win.has(key)) return;
    const lim = win.size ? win.get(key) : days === undefined ? null : Number(days);
    if (lim === null || lim === undefined || isNaN(lim)) { n++; return; }
    const ago = DATE_FUNCS.DAYS(ds[i]); if (ago !== null && ago >= 0 && ago <= lim) n++;
  });
  return n;
}
/** "today", "180 days ago", "in 2 months" → a date */
export function relDate(s: string): Date | null {
  const t = s.trim().toLowerCase();
  if (t === 'today') return today();
  const m = t.match(/^(\d+)\s*(day|week|month|year)s?\s+ago$/) || t.match(/^in\s+(\d+)\s*(day|week|month|year)s?$/);
  if (!m) return null;
  const n = (t.startsWith('in') ? 1 : -1) * Number(m[1]); const d = today();
  if (m[2] === 'day') d.setUTCDate(d.getUTCDate() + n); else if (m[2] === 'week') d.setUTCDate(d.getUTCDate() + 7 * n);
  else if (m[2] === 'month') d.setUTCMonth(d.getUTCMonth() + n); else d.setUTCFullYear(d.getUTCFullYear() + n);
  return d;
}
/** A value side that is a small formula of words and numbers rather than a plain value. */
export const isFormulaArg = (arg: string, op = '>') => {
  const a = String(arg ?? '').trim(); if (!a || !isNaN(num(a)) || relDate(a)) return false;
  return /[*/+×÷()^]|\s-\s/.test(a) || /^[A-Z_]+\(/.test(a) || (['>', '>=', '<', '<='].includes(op) && /[A-Za-z_]/.test(a));
};
/** Word names written as shown ("employee income") turned into their data paths, outside quoted text. */
// the same text with the same project words gives the same paths: remembered per word list (one regular expression
// per word per call made each table cell cost a millisecond in batch runs)
const labelMemo = new WeakMap<object, Map<string, string>>();
function labelsToPaths(text: string): string {
  const key = CTX?.words; if (!key) return labelsToPathsRaw(text);
  let m = labelMemo.get(key); if (!m) { m = new Map(); labelMemo.set(key, m); }
  let v = m.get(text); if (v === undefined) { v = labelsToPathsRaw(text); if (m.size > 20_000) m.clear(); m.set(text, v); }
  return v;
}
function labelsToPathsRaw(text: string): string {
  const ws = (CTX?.words || []).filter(w => w.term && w.path && w.term !== w.path).sort((a, b) => b.term.length - a.term.length);
  if (!ws.length) return text;
  return String(text).split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((part, i) => {
    if (i % 2) return part;
    let out = part;
    for (const w of ws) out = out.replace(new RegExp(`(?<![\\w.])${w.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`, 'gi'), `\u0003${w.path}\u0003`);
    return out.replace(/\u0003/g, '');
  }).join('');
}
const FORMULA_FUNCS = [...Object.keys(DATE_FUNCS), '__of', '__agg', 'IF', 'MIN', 'MAX', 'ROUND', 'OR', 'AND', 'SUM'];
/** The code of a formula in a cell, with its dates in it. */
function formulaCode(arg: string, scope: any): string {
  const e = labelsToPaths(String(arg))
    // "margin of business_type" reads an extra column of the word's value set; @words are aggregates
    .replace(/\b([A-Za-z_]\w*) of ([A-Za-z_][\w.]*)/g, (_m, c, w) => `__of(${JSON.stringify(w)}, ${JSON.stringify(c)})`)
    .replace(/@([A-Za-z_]\w*)/g, (_m, n) => `__agg(${JSON.stringify('@' + n)})`);
  const paths = [...(CTX?.words || []).map(w => w.path), ...pathsOf(scope)]; const code = compileExprWith(e, wordsSig(paths, FORMULA_FUNCS), paths, FORMULA_FUNCS);
  const types = CTX?.types; return dateWords(code, w => types?.[w] === 'date', true);
}
/** A formula that names a date gives its text: a day all the same. */
const namesDate = (arg: string, scope: any) => !!CTX?.types && formulaCode(arg, scope).includes('__date(');
/** must: a condition, which cannot be answered without a counted word; a result cell may hold plain text that only looks like one. */
function formulaValue(arg: string, scope: any, must = true): any {
  try { return evalExpression(formulaCode(arg, scope), { __get: (p: string) => asWordValue(getter(scope)(p)), __date: (p: string) => getter(scope)(p), ...DATE_FUNCS, ...SMALL_FUNCS, Math, __of: (w: string, c: string) => setExtra(w, c, scope), __agg: (p: string) => aggValue(p, must) }); } catch (e) { if (e instanceof NotHeldError) throw e; return undefined; }
}
const SMALL_FUNCS = {
  IF: (c: any, a: any, b: any) => (c ? a : b),
  MIN: (...a: any[]) => Math.min(...a.flat().map(Number)), MAX: (...a: any[]) => Math.max(...a.flat().map(Number)),
  ROUND: (x: any, d = 0) => { const f = Math.pow(10, d); return Math.round(Number(x) * f) / f; },
  OR: (...a: any[]) => a.some(Boolean), AND: (...a: any[]) => a.every(Boolean),
  SUM: (...a: any[]) => a.flat().map((x: any) => asWordValue(x)).reduce((s: number, x: any) => s + (Number(x) || 0), 0),
};
/** What "is" compares with: what the formula comes to, or its own text where it comes to nothing ("m^2" as a text). */
const worked = (arg: string, scope: any): string => { const v = formulaValue(arg, scope); return v === undefined || (typeof v === 'number' && isNaN(v)) ? arg : String(v); };
/** A result value: a number or quoted text stays; a word or a formula of words is worked out. */
export function resultValue(cell: any, scope: any): any {
  if (typeof cell !== 'string') return cell;
  const s = cell.trim(); if (!s || !isNaN(num(s))) return cell;
  if (/^"[^"]*"$|^'[^']*'$/.test(s)) return s.slice(1, -1);
  const withPaths = labelsToPaths(s);
  const paths = new Set([...(CTX?.words || []).map(w => w.path), ...pathsOf(scope)]);
  const namesWord = Array.from(paths).some(p => p && new RegExp(`(?<![\\w.])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`).test(withPaths));
  const looksLikeFormula = /[*/+×÷()−^]|\s-\s|^[A-Z_]+\(|^if\b/i.test(s);
  if (!namesWord && !looksLikeFormula) return cell;
  const v = formulaValue(s, scope, false);
  if (v === undefined || (typeof v === 'number' && isNaN(v))) return namesWord ? null : cell;
  return v;
}

export function matchCell(cell: any, actual: any, scope?: any): boolean {
  if (blank(cell) || isElseCell(cell)) return true;
  if (typeof cell !== 'string') return actual === cell || String(actual) === String(cell);
  const s = cell.trim(); const u = s.toUpperCase();
  // what came to no number (the days between blank dates) goes to a caller as blank, and is blank here
  const empty = actual === undefined || actual === null || actual === '' || Number.isNaN(actual) || (Array.isArray(actual) && !actual.length);
  // "contains" / "does not contain": a list (or text that lists codes, see textHas) has the value; plain text has the part.
  // "list has" (C IN) always reads ":" and "," as what stands between items
  const ci = s.match(/^(!?C IN|!?C TXT)\s*(.*)$/i);
  if (ci) {
    const neg = ci[1].startsWith('!'); const want = ci[2].trim().replace(/^"(.*)"$|^'(.*)'$/, '$1$2').toLowerCase();
    const items = Array.isArray(actual) ? actual : typeof actual === 'string' && /IN$/i.test(ci[1]) && /[:,]/.test(actual) ? actual.split(/[:,]/) : null;
    const has = !want ? false : items ? items.some(x => String(x ?? '').trim().toLowerCase() === want) : textHas(String(actual ?? '').toLowerCase(), want);
    return neg ? !has : has;
  }
  // dates in policy words: "is within the last 365 days", "days since … is more than 30" (counted to the decision date)
  const within = s.match(/^WITHIN\s+(?:(DAY|MONTH|YEAR)S?\s+)?(-?\d+(?:\.\d+)?)\s*(?:(DAY|MONTH|YEAR)S?)?$/i);
  if (within && !Array.isArray(actual)) {
    const unit = String(within[1] || within[3] || 'DAY').toUpperCase(); const n = Number(within[2]);
    const ago = unit === 'DAY' ? DATE_FUNCS.DAYS(actual) : unit === 'MONTH' ? DATE_FUNCS.MONTHS(actual) : DATE_FUNCS.YEARS(actual);
    return ago !== null && ago >= 0 && ago <= n;
  }
  const since = s.match(/^SINCE\s+(DAY|MONTH|YEAR)S?\s*(>=|<=|!=|>|<|=)\s*(-?\d+(?:\.\d+)?)$/i);
  if (since && !Array.isArray(actual)) {
    const unit = since[1].toUpperCase();
    const ago = unit === 'DAY' ? DATE_FUNCS.DAYS(actual) : unit === 'MONTH' ? DATE_FUNCS.MONTHS(actual) : DATE_FUNCS.YEARS(actual);
    return ago !== null && matchCell(`${since[2]} ${since[3]}`, ago, scope);
  }
  const sw = s.match(/^STARTS\s*(.*)$/i);
  if (sw) { const want = sw[1].trim().replace(/^"(.*)"$|^'(.*)'$/, '$1$2').toLowerCase(); return !!want && String(actual ?? '').toLowerCase().startsWith(want); }
  // a list (such as the reasons so far): "is" / "is one of" hold when any item does, "is not" when none does
  if (Array.isArray(actual) && !/^!?NULL$|^NOT NULL$/.test(u)) {
    const neg = /^(!=|!IN)/i.test(s);
    const pos = neg ? s.replace(/^!(=|IN)/i, (_m, x) => (x === '=' ? '=' : 'IN')) : s;
    const anyHit = actual.some(a => matchCell(pos, a, scope));
    return neg ? !anyHit : anyHit;
  }
  if (u === 'NULL') return empty;
  if (u === '!NULL' || u === 'NOT NULL') return !empty;
  const btw = s.match(/^(!?BTW(?:\s+LO|\s+RO)?)\s*(.*?)\s+AND\s*(.*)$/i);
  if (btw) {
    const op = btw[1].toUpperCase().replace(/\s+/g, ' '); let a = num(btw[2]), b = num(btw[3]), v = num(actual);
    const from = cellDay(btw[2]), to = cellDay(btw[3]), day = from === null || to === null ? null : dayOf(actual);
    if (day !== null) { a = from!; b = to!; v = day; }
    if (isNaN(v)) return op.startsWith('!');
    const ends = op.replace('!', ''); const inside = ends === 'BTW LO' ? v > a && v <= b : ends === 'BTW RO' ? v >= a && v < b : v >= a && v <= b;
    return op.startsWith('!') ? !inside : inside;
  }
  const m = s.match(/^(>=|<=|!=|>|<|=|!IN\b|IN\b)\s*(.*)$/i);   // "India" is a text
  if (!m) return same(actual, s);
  const op = m[1].toUpperCase(); const arg = m[2];
  switch (op) {
    case '=': return isFormulaArg(arg, op) ? same(actual, worked(arg, scope)) : same(actual, arg);
    case '!=': return isFormulaArg(arg, op) ? !same(actual, worked(arg, scope)) : !same(actual, arg);
    case 'IN': return list(arg).some(x => same(actual, x)) || actual === s;   // "In progress" as a text
    case '!IN': return !list(arg).some(x => same(actual, x));
    default: {
      // dates: "is after 180 days ago", or a formula that works out a date
      const f = isFormulaArg(arg, op) ? formulaValue(arg, scope) : undefined; const rd = relDate(arg) || (f instanceof Date ? f : null);
      const y = rd ? rd.getTime() : cellDay(arg) ?? (typeof f === 'string' && namesDate(arg, scope) ? dayOf(f) : null); const x = rd ? toDate(actual)?.getTime() ?? null : y === null ? null : dayOf(actual);
      if (rd && x === null) return false;
      if (x !== null && y !== null) {
        return op === '>' ? x > y : op === '>=' ? x >= y : op === '<' ? x < y : x <= y;
      }
      let a = num(arg);
      if (isNaN(a) && f !== undefined) a = num(f);
      const v = num(actual); if (isNaN(v) || isNaN(a)) return false;
      return op === '>' ? v > a : op === '>=' ? v >= a : op === '<' ? v < a : v <= a;
    }
  }
}

export function groupsOf(def: any, row: any): Group[] {
  const cols: any[] = def?.inputs || [];
  // "more": further conditions on a word that already has one in this line ("line is less than prod min and line is at least 0")
  const more = (Array.isArray(row?.more) ? row.more : []).map((m: any) => ({ name: String(m?.name || ''), cell: m?.cell })).filter((x: any) => x.name && !blank(x.cell));
  const main: Group = { match: row?.match, cells: [...cols.map((c, i) => ({ name: c.name, cell: row?.inputs?.[i] })).filter(x => !blank(x.cell) && !isElseCell(x.cell)), ...more] };
  const extra: Group[] = (Array.isArray(row?.or) ? row.or : []).map((g: any) => ({ match: g?.match, cells: Object.entries(g?.when || {}).map(([name, cell]) => ({ name, cell })).filter(x => !blank(x.cell)) }));
  return [main, ...extra].filter(g => g.cells.length);
}

/** One condition: a plain word, or a word over a list ("any:" / "all:", or a list path read as any). */
function cellHolds(name: string, cell: any, input: any): boolean {
  const q = String(name).match(/^(any|all|count):(.*)$/); const path = q ? q[2] : String(name);
  // policy words over a list: "count of rejects where code is any of 001, 002 and date is within the last 365 days is more than 0"
  if (q && (q[1] === 'count' || /^\s*WHERE\b/i.test(String(cell ?? '')) || path.includes('+'))) return listWhere(q[1] as any, path, String(cell ?? ''), input);
  if (!q && !hasList(path)) return matchCell(cell, get(input, path), input);
  if (!q && FRAMES.length && !hasList(path.slice(FRAMES[FRAMES.length - 1].list.length + 1)) && path.startsWith(FRAMES[FRAMES.length - 1].list + '.')) return matchCell(cell, get(input, path), input);
  const es = resolveAll(path);
  if (q?.[1] === 'all') return es.length > 0 && es.every(e => matchCell(cell, e.v, input));
  const hit = es.find(e => matchCell(cell, e.v, input)); if (hit && hit.at.length) FIRED.push(hit.at);
  return !!hit;
}
/** The items of a list word: a list, text listing items with ":" (or ","), or two such words read side by side
 *  ("InternalRecord.EverRejectCode+InternalRecord.EverRejectDate": item k is { EverRejectCode, EverRejectDate }). */
export function listItems(path: string, input: any): any[] {
  const asItems = (v: any): any[] => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : typeof v === 'string' ? v.split(/[:,]/).map(x => x.trim()).filter(x => x !== '') : [v]);
  if (path.includes('+')) {
    const ps = path.split('+').map(p => p.trim()); const cols = ps.map(p => asItems(get(input, p)));
    const keys = ps.map(p => p.split('.').pop() as string);
    return Array.from({ length: Math.max(0, ...cols.map(c => c.length)) }, (_, i) => Object.fromEntries(keys.map((k, j) => [k, cols[j][i] ?? null])));
  }
  if (hasList(path) && !/\[\]$/.test(path)) return resolveAll(path).map(e => e.v);
  return asItems(get(input, path.replace(/\[\]$/, '')));
}
/** "WHERE code IN 001, 002; date WITHIN 365 DAYS; COUNT > 0": what each item must meet, then (count:) how many. */
export function whereParts(cell: string): { conds: { field: string; cell: string }[]; count: string } {
  const body = String(cell ?? '').trim().replace(/^WHERE\b\s*/i, '');
  const conds: { field: string; cell: string }[] = []; let count = '';
  for (const part of body.split(';').map(x => x.trim()).filter(Boolean)) {
    const c = part.match(/^COUNT\s*(.*)$/i); if (c) { count = c[1].trim(); continue; }
    const m = part.match(/^"([^"]+)"\s*(.*)$/) || part.match(/^(\S+)\s*(.*)$/);
    if (m) conds.push({ field: m[1], cell: m[2] });
  }
  return { conds, count };
}
function listWhere(kind: 'any' | 'all' | 'count', path: string, cell: string, input: any): boolean {
  const items = listItems(path, input);
  const isWhere = /^\s*WHERE\b/i.test(cell);
  const { conds, count } = isWhere ? whereParts(cell) : { conds: [], count: kind === 'count' ? cell : '' };
  const field = (item: any, f: string) => {
    if (item === null || typeof item !== 'object') return item;
    if (f in item) return item[f];
    const last = f.split('.').pop() as string; if (last in item) return item[last];
    const rel = f.replace(/^.*\[\]\./, ''); return plainGet(item, rel);
  };
  const ok = (item: any) => conds.every(c => matchCell(c.cell, field(item, c.field), input));
  const plain = !isWhere && kind !== 'count' ? (item: any) => matchCell(cell, item, input) : ok;
  if (kind === 'all') return items.length > 0 && items.every(plain);
  if (kind === 'any') return items.some(plain);
  const n = items.filter(ok).length;
  return matchCell(count || '> 0', n, input);
}
// ---- long tables: a condition is read once and then only compared. `test` gives the answer of matchCell for a plain value (a text, a
// number, nothing), and undefined for what it does not know; a condition with more to it (a formula, a day, a group) has no test.
/** `named`: the only values it can be true for, where it names them one by one. */
type Test = ((actual: any) => boolean | undefined) & { named?: { texts: Set<string>; numbers: Set<number> } };
type ReadCell = { name: string; cell: any; plain: boolean; test: Test | null };
type ReadRow = { cols: any; inputs: any; or: any; more: any; match: any; groups: { any: boolean; cells: ReadCell[] }[] };
const single = (v: any) => v === null || typeof v !== 'object';
const size = (v: any) => (typeof v === 'number' ? v : num(v));
const PLAIN_NUMBER = '(-?\\d+(?:\\.\\d+)?)';
const SIZE_CELL = new RegExp(`^(>=|<=|>|<)\\s*${PLAIN_NUMBER}$`), RANGE_CELL = new RegExp(`^BTW(\\s+LO|\\s+RO)?\\s*${PLAIN_NUMBER}\\s+AND\\s*${PLAIN_NUMBER}$`, 'i');
const NO_VALUE = /^(?:!|[<>=]|C IN|C TXT|WITHIN|SINCE|STARTS|NULL|NOT NULL|BTW|IN\b)/i;   // a bare cell that begins like this is no plain value
/** The values a cell names ("is", "is one of"), or null when one of them is a group, a day or a formula. */
function valuesTest(items: string[], whole?: string): Test | null {
  const texts = new Set<string>(), numbers = new Set<number>();
  for (const x of items) { if (/GROUP:/i.test(x) || cellDay(x) !== null) return null; texts.add(unq(x)); const n = num(x); if (!isNaN(n)) numbers.add(n); }
  const test: Test = a => { if (!single(a)) return undefined; if (typeof a === 'number') return numbers.has(a);
    if (numbers.size && typeof a !== 'boolean') { const n = num(a); if (!isNaN(n) && numbers.has(n)) return true; }
    return texts.has(String(a)) || (whole !== undefined && a === whole); };
  test.named = { texts: whole === undefined ? texts : new Set([...texts, whole]), numbers }; return test;
}
const not = (t: Test | null): Test | null => t && (a => { const x = t(a); return x === undefined ? x : !x; });
export function readCell(cell: any): Test | null {
  if (typeof cell !== 'string') return null;
  const s = cell.trim(); let m = s.match(SIZE_CELL);
  if (m) {
    if (cellDay(m[2]) !== null) return null;
    const n = Number(m[2]);
    switch (m[1]) {
      case '>': return a => (single(a) ? size(a) > n : undefined);
      case '>=': return a => (single(a) ? size(a) >= n : undefined);
      case '<': return a => (single(a) ? size(a) < n : undefined);
      default: return a => (single(a) ? size(a) <= n : undefined);
    }
  }
  m = s.match(RANGE_CELL);
  if (m) {
    if (cellDay(m[2]) !== null || cellDay(m[3]) !== null) return null;
    const lo = Number(m[2]), hi = Number(m[3]), ends = (m[1] || '').trim().toUpperCase();
    return a => { if (!single(a)) return undefined; const v = size(a); return (ends === 'LO' ? v > lo : v >= lo) && (ends === 'RO' ? v < hi : v <= hi); };
  }
  m = s.match(/^(!?)(=|IN\b)\s*(.*)$/i);
  if (m) {
    if (m[2] === '=') return isFormulaArg(m[3], '=') ? null : m[1] ? not(valuesTest([m[3]])) : valuesTest([m[3]]);
    return m[1] ? not(valuesTest(list(m[3]))) : valuesTest(list(m[3]), s);
  }
  return NO_VALUE.test(s) ? null : valuesTest([s]);
}
// what was read stays with the line for as long as the line itself is held (a definition is replaced, never changed in place)
const READ = new WeakMap<object, ReadRow>();
function readRow(def: any, row: any): ReadRow['groups'] {
  const at = READ.get(row);
  if (at && at.cols === def?.inputs && at.inputs === row.inputs && at.or === row.or && at.more === row.more && at.match === row.match) return at.groups;
  const groups = groupsOf(def, row).map(g => ({ any: g.match === 'any', cells: g.cells.map(c => { const plain = !/^(any|all|count):|^@|\[\]/.test(c.name); return { ...c, plain, test: plain ? readCell(c.cell) : null }; }) }));
  READ.set(row, { cols: def?.inputs, inputs: row.inputs, or: row.or, more: row.more, match: row.match, groups });
  return groups;
}
/** The plain fields a table read for the request it is answering: the same for every line. Null outside a table, and per item of a list. */
let SEEN: Map<string, any> | null = null;
function seen(input: any, name: string): any {
  if (!SEEN || FRAMES.length) return get(input, name);
  if (SEEN.has(name)) return SEEN.get(name);
  const v = get(input, name); SEEN.set(name, v); return v;
}
// ---- the lines of a long table that name the value asked about (branch = B12): found, not gone through. Made when the same lines are
// asked a second time, so a table read for one request alone costs nothing more; a published version is kept between requests.
type LineIndex = { name: string; texts: Map<string, number[]>; numbers: Map<number, number[]>; open: number[] };
const INDEX = new WeakMap<object, { inputs: any; index: LineIndex | null | undefined }>();
function indexOf(def: any, lines: any[]): LineIndex | null {
  const known = INDEX.get(lines);
  if (!known || known.inputs !== def.inputs) { INDEX.set(lines, { inputs: def.inputs, index: undefined }); return null; }
  if (known.index !== undefined) return known.index;
  // only a line that is nothing but plain conditions which must all hold is found by one of them; any other is always looked at
  const plain = lines.map(r => { const gs = r && typeof r === 'object' ? readRow(def, r) : []; return gs.length === 1 && !gs[0].any && gs[0].cells.every(c => c.test) ? gs[0].cells : null; });
  let best: LineIndex | null = null, most = 1;
  for (const name of new Set<string>((def.inputs || []).map((c: any) => String(c?.name)))) {
    const at: LineIndex = { name, texts: new Map(), numbers: new Map(), open: [] }; const put = (m: Map<any, number[]>, k: any, i: number) => { const xs = m.get(k); if (!xs) m.set(k, [i]); else if (xs[xs.length - 1] !== i) xs.push(i); };
    plain.forEach((cells, i) => { const named = cells?.find(c => c.name === name && c.test?.named)?.test?.named; if (!named) { at.open.push(i); return; } named.texts.forEach(t => put(at.texts, t, i)); named.numbers.forEach(n => put(at.numbers, n, i)); });
    // how few lines are left to look at, roughly
    const worth = lines.length / (at.open.length + (lines.length - at.open.length) / Math.max(1, at.texts.size)); if (worth > Math.max(2, most)) { best = at; most = worth; }
  }
  known.index = best; return best;
}
/** The lines that may hold for this request, in their order; null when every line has to be looked at. */
function maybeLines(def: any, lines: any[], input: any): any[] | null {
  if (lines.length < LONG_TABLE || FRAMES.length) return null;
  const at = indexOf(def, lines); if (!at) return null;
  const v = seen(input, at.name); if (!single(v)) return null;
  const n = typeof v === 'number' ? v : typeof v === 'boolean' ? NaN : num(v);
  const found = [at.open, (typeof v !== 'number' && at.texts.get(String(v))) || [], (!isNaN(n) && at.numbers.get(n)) || []];
  return [...new Set(found.flat())].sort((a, b) => a - b).map(i => lines[i]);
}
function readHolds(c: ReadCell, input: any): boolean {
  if (!c.plain) return cellHolds(c.name, c.cell, input);
  const v = seen(input, c.name); const x = c.test?.(v);
  return x === undefined ? matchCell(c.cell, v, input) : x;
}
export function rowMatches(def: any, row: any, input: any): boolean {
  if (!row || typeof row !== 'object') return true;
  if (isDated(row) && !inForce(row)) return false;
  const gs = readRow(def, row);
  if (!gs.length) return true;
  return gs.some(g => (g.any ? g.cells.some(c => readHolds(c, input)) : g.cells.every(c => readHolds(c, input))));
}

// "^" alone is worked out by a plain table too: it does not change which line wins there
const cellUsesFormula = (c: any) => { if (typeof c !== 'string') return false; const m = c.trim().match(/^(>=|<=|!=|>|<|=)\s*(.*)$/); return !!m && (isFormulaArg(m[2].replace(/\^/g, ' '), m[1]) || !!relDate(m[2]) || (['>', '>=', '<', '<='].includes(m[1]) && /^\d{8}$/.test(m[2].trim()))); };
/** A line value that is a formula or a date only this evaluator understands. */
export const usesFormulas = (def: any) => (def?.rules || []).some((r: any) => (r?.inputs || []).some(cellUsesFormula) || (Array.isArray(r?.or) && r.or.some((g: any) => Object.values(g?.when || {}).some(cellUsesFormula))));
/** A condition with a power ("= monthly income ^ 2"): the one formula of words that a plain table works out. Asked for every request: kept with the lines. */
const POWER = new WeakMap<object, boolean>();
export function usesPower(def: any): boolean {
  const lines = def?.rules; if (!Array.isArray(lines)) return false; let p = POWER.get(lines);
  if (p === undefined) POWER.set(lines, p = lines.some((r: any) => (r?.inputs || []).some((c: any) => typeof c === 'string' && c.includes('^'))));
  return p;
}
/** Lists, aggregates, per-item tables and value-set groups run only in this evaluator. */
export const usesLists = (def: any) => !!def?.perItem?.list || (def?.inputs || []).some((c: any) => /\[\]|^@|^(any|all|count):/.test(String(c?.name || ''))) || /GROUP:|@[A-Za-z_]| of [A-Za-z_]/.test(JSON.stringify(def?.rules || []));
/** A result cell that is a word or formula rather than a plain value (or quoted text). */
export const usesResultFormulas = (def: any) => (def?.rules || []).some((r: any) => (r?.outputs || []).some((c: any) => typeof c === 'string' && isNaN(num(c)) && !/^"[^"]*"$/.test(c.trim()) && (/[*/+×÷()−]|\s-\s|^if\b/i.test(c) || /\s|[._]/.test(c.trim()))));
/** Comparisons only this evaluator knows (contains / starts with), and empty result cells (they set nothing here). */
const usesOwnOps = (def: any) => (def?.rules || []).some((r: any) => (r?.inputs || []).some((c: any) => typeof c === 'string' && /^\s*(!?C IN|!?C TXT|STARTS|WITHIN|SINCE|WHERE)\b/i.test(c))
  || ((def?.outputs || []).length > 0 && (def.outputs as any[]).some((_: any, i: number) => { const c = r?.outputs?.[i]; return c === null || c === undefined || (typeof c === 'string' && !c.trim()); }) && !(r?.inputs || []).some((c: any) => typeof c === 'string' && /^\s*else\s*$/i.test(c)))
  || Object.values(r?.or || {}).some((g: any) => Object.values(g?.when || {}).some((c: any) => typeof c === 'string' && /^\s*(!?C IN|!?C TXT|STARTS|WITHIN|SINCE|WHERE)\b/i.test(c)) || Object.keys(g?.when || {}).some(k => /^(any|all|count):/.test(k)))
  || (Array.isArray(r?.more) && r.more.some((m: any) => /^(any|all|count):/.test(String(m?.name || '')) || /^\s*(WITHIN|SINCE|WHERE)\b/i.test(String(m?.cell || '')))));
const readsMore = (def: any): boolean => usesOwnOps(def) || usesFormulas(def) || usesResultFormulas(def) || usesLists(def) || (def?.rules || []).some((r: any) => (Array.isArray(r?.or) && r.or.length) || r?.match === 'any' || (Array.isArray(r?.reasons) && r.reasons.length) || (Array.isArray(r?.more) && r.more.length)) || usesReasons(def);
// asked for every request, and answered by reading every line: kept with the lines
const KIND = new WeakMap<object, { inputs: any; outputs: any; list: any; more: boolean }>();
export function usesGroupsOrReasons(def: any): boolean {
  const lines = def?.rules; if (!Array.isArray(lines)) return readsMore(def);
  const k = KIND.get(lines), per = def.perItem?.list;
  if (k && k.inputs === def.inputs && k.outputs === def.outputs && k.list === per) return k.more;
  const more = readsMore(def); KIND.set(lines, { inputs: def.inputs, outputs: def.outputs, list: per, more }); return more;
}
/** What a decision table does when none was chosen for "which line wins": a plain one stops at its first line (plainTable), one with
 *  reasons, "or" groups or formulas takes every line that matches (evaluateIn). The Studio shows this and saves it with the next edit. */
export const winsBy = (def: any): string => String(def?.hitPolicy || (usesGroupsOrReasons(def) ? 'STANDARD' : 'FIRST_MATCH'));
export const usesReasons = (def: any) => (def?.rules || []).some((r: any) => (Array.isArray(r?.reasons) && r.reasons.length) || (Array.isArray(r?.clear) && r.clear.length) || (typeof r?.decision === 'string' && r.decision.trim()));

const isElseRow = (r: any) => Array.isArray(r?.inputs) && r.inputs.some(isElseCell);
/** The groups and counted words the conditions of a table, or the lines of a calculation, name and the catalogue does not hold: read from the table, no input needed. */
export function namesMissing(def: any, catalogue: any): { groups: string[]; words: string[] } {
  const ctx: ProjectCtx = catalogue?.project || { aggs: {}, sets: {} }; const groups = new Set<string>(), words = new Set<string>(), seen = new Set<string>();
  const held = (g: string) => Object.values(ctx.sets).some(s => s.groups?.[g]);
  const word = (name: string) => { const a = ctx.aggs[name]; if (!a?.list) { words.add(name.slice(1)); return; } if (seen.has(name)) return; seen.add(name);
    for (const w of [a.where].flat()) if (w?.field) { text(String(w.field)); text(w.cell); } text(String(a.field || '')); };
  const text = (c: any) => { if (typeof c !== 'string') return;
    // "IN GROUP: North, B7": a list of values; "= GROUP: A, B": one name with a comma in it
    for (const rest of c.split(/GROUP:/i).slice(1)) { const whole = rest.split(';')[0]; const names = [whole, whole.split(',')[0]].map(unq); if (!names.some(held)) groups.add(names[1]); }
    for (const m of c.matchAll(/(?<![\w.])@[A-Za-z_]\w*/g)) word(m[0]); };
  for (const r of def?.rules || []) { if (isElseRow(r)) continue; for (const g of groupsOf(def, r)) for (const c of g.cells) { text(c.name); text(c.cell); } }
  // a calculation: the totals its lines count with
  for (const l of def?.lines || []) for (const c of [l?.expr, ...(l?.table ? tableWords(l.table) : [])])
    for (const m of String(c ?? '').replace(/"[^"]*"|'[^']*'/g, '').matchAll(/(?<![\w.])@[A-Za-z_]\w*/g)) if (ctx.aggs[m[0]]) word(m[0]);
  return { groups: [...groups], words: [...words] };
}
// What the engine's table executor (executor.rs `evaluate_feel`) reads as matchCell does: a blank, a number compared by
// size, "is" / "is not" a text. It knows no BTW, IN, null or dates, finds 5 and 5.0 different, and stops on a value that is no number.
const ENGINE_SIZE = /^(?:>=|<=|>|<)\s*(-?\d+(?:\.\d+)?)$/;
const ENGINE_TEXT = /^!?=\s*(?!(?:true|false|null|nan|inf|infinity)$)\p{L}[\p{L}\p{M}\p{N}_ -]*$/iu;
const engineNumber = (v: any) => (typeof v === 'number' || typeof v === 'string') && /^-?\d+(?:\.\d+)?$/.test(String(v)) && String(v).replace(/\D/g, '').length <= 15;
/** From this many lines on a plain table is worked out here: sending it along with every request costs more than answering it. */
export const LONG_TABLE = 200;
/** Does the engine give the answer of evaluateTable for this plain table and this input? Any doubt is a no: the API works it out. */
export function engineAnswers(def: any, input: any): boolean {
  if (!input || typeof input !== 'object' || (def?.rules || []).length >= LONG_TABLE || hasDates(def?.rules)) return false;
  const cols: any[] = def?.inputs || []; const outs: any[] = def?.outputs || [];
  // the engine reads "a.b" through objects only, not a field named "a.b"
  const sent = (name: string) => (name in input && name.includes('.') ? undefined : name.split('.').reduce((o: any, k) => (o && typeof o === 'object' && !Array.isArray(o) ? o[k] : undefined), input));
  const reads = (c: any, i: number) => {
    if (typeof c !== 'string') return false;
    const s = c.trim(); if (s === '' || s === '-') return true;
    const v = sent(String(cols[i]?.name)); const size = s.match(ENGINE_SIZE);
    return size ? engineNumber(size[1]) && engineNumber(v) : ENGINE_TEXT.test(s) && typeof v === 'string';
  };
  let words: string[] | null = null;
  // a result in quotes, blank, or naming a word of the input is worked out here; the engine gives it back as written
  const asWritten = (c: any) => (typeof c !== 'string' ? c !== null && c !== undefined : !!c.trim() && !/["'^]/.test(c) && !(words ||= pathsOf(input)).some(p => p && c.includes(p)));
  return (def?.rules || []).every((r: any) => (isElseRow(r) || ((r?.inputs || []).length <= cols.length && Array.from(r?.inputs || []).every(reads))) && outs.every((_, i) => asWritten(r?.outputs?.[i])));
}

/** Lines with "or" groups as plain rows for an engine that only knows AND rows (one row per alternative). */
export function expandForEngine(def: any): any[] {
  const cols: any[] = def?.inputs || [];
  const out: any[] = [];
  (def?.rules || []).forEach((r: any, i: number) => {
    if (isElseRow(r) || !inForce(r)) return;   // Else is applied after, when nothing matched
    const id = String(r.id || `row-${i + 1}`);
    const gs = groupsOf(def, r);
    if (!gs.length || (gs.length === 1 && gs[0].match !== 'any' && !(r.or || []).length)) { out.push({ id, inputs: r.inputs || [], outputs: r.outputs || [] }); return; }
    const alts: { name: string; cell: any }[][] = [];
    for (const g of gs) { if (g.match === 'any') g.cells.forEach(c => alts.push([c])); else alts.push(g.cells); }
    alts.forEach((cells, k) => out.push({ id: `${id}#${k + 1}`, inputs: cols.map(c => { const hit = cells.find(x => x.name === c.name); return hit ? hit.cell : '-'; }), outputs: r.outputs || [] }));
  });
  return out;
}

/** Run the whole table here. Hit policies as the studio names them: FIRST_MATCH · STANDARD · ARRAY · EVALUATE_ALL. */
/** Reads conditions with the names of the project, outside of a table that is worked out. */
export function withWords<T>(words: ProjectCtx['words'], fn: () => T): T { if (!words?.length) return fn(); const was = CTX; CTX = { aggs: {}, sets: {}, words }; try { return fn(); } finally { CTX = was; } }
/** words: the names of a plain table's conditions, which has no catalogue; its results are read without them. */
export function evaluateTable(def: any, input: any, catalogue: Reason[] = [], words?: ProjectCtx['words']): any {
  const prev = { CTX, ROOT, FRAMES, FIRED, SEEN };
  CTX = (catalogue as any)?.project || (words?.length ? { aggs: {}, sets: {}, words } : null); ROOT = input; FRAMES = []; FIRED = []; SEEN = new Map();
  try { return evaluateIn(def, input, catalogue); } finally { ({ CTX, ROOT, FRAMES, FIRED, SEEN } = prev); }
}
const ELSE = new WeakMap<object, { row: any }>();
function elseOf(rows: any[]): any {
  let at = ELSE.get(rows); if (!at) ELSE.set(rows, at = { row: rows.find(r => Array.isArray(r?.inputs) && r.inputs.some(isElseCell)) }); return at.row;
}
function evaluateIn(def: any, input: any, catalogue: Reason[]): any {
  const outs: string[] = (def?.outputs || []).map((o: any) => o.name);
  const policy = String(def?.hitPolicy || 'STANDARD').toUpperCase();
  const first = policy === 'FIRST' || policy === 'FIRST_MATCH' || policy === 'UNIQUE' || policy === 'ANY';
  // a line outside its days is not there for this run; what is said about a line counts it where it stands in the table
  const table: any[] = def?.rules || [], rows = linesInForce(table);
  const elseRow = elseOf(rows);
  // an empty result cell sets nothing: the word keeps what it had (a line that only adds a reason leaves the results alone);
  // in the Else row of a plain table (strict, see plainTable) it is null, as after an engine answer
  const bare = def?.strict && CTX;
  const value = (r: any) => { if (!bare) return valueOf(r); const was = CTX; CTX = null; try { return valueOf(r); } finally { CTX = was; } };
  const valueOf = (r: any) => { const o: Record<string, any> = {}; outs.forEach((n, i) => { const c = r?.outputs?.[i]; if (c === null || c === undefined || (typeof c === 'string' && !c.trim())) { if (def?.strict && r === elseRow) o[n] = null; return; } o[n] = resultValue(c, { ...(input || {}), ...frameScope() }); }); return o; };
  const frameScope = () => (FRAMES.length ? { [FRAMES[FRAMES.length - 1].list.replace(/\[\]$/, '')]: FRAMES[FRAMES.length - 1].item } : {});
  const per = def?.perItem?.list ? String(def.perItem.list).replace(/(\[\])?$/, '[]') : '';
  const hits: any[] = []; const all: any[] = []; const trace: string[] = [];
  const tag = (r: any) => (Array.isArray(r?.reasons) && r.reasons.length ? r.reasons.join(', ') : outs.length ? outs.map((n, i) => `${n} ${r?.outputs?.[i] ?? ''}`).join(', ') : `line ${table.indexOf(r) + 1}`);
  const runLines = (where?: string[]) => {
    const got: any[] = [];
    for (const r of (policy !== 'EVALUATE_ALL' && !per && maybeLines(def, rows, input)) || rows) {
      if (r === elseRow) continue;
      FIRED = [];
      const ok = rowMatches(def, r, input);
      if (policy === 'EVALUATE_ALL' && !where) all.push({ _match: ok, ...value(r) });
      if (ok) {
        const at = where?.length ? where.join(' · ') : FIRED[0]?.join(' · ');
        if (at) trace.push(`${at} → ${tag(r)}`);
        got.push(r); if (first) break;
      }
    }
    return got;
  };
  const perItems: { row: any; at: string }[] = [];
  if (per) {
    // the table runs once per item of the list; "first" stops at the first item with a matching line
    for (const e of walk(input, per)) {
      FRAMES = [{ list: per, item: e.v, at: e.at }];
      const got = runLines(e.at);
      FRAMES = [];
      got.forEach(r => perItems.push({ row: r, at: e.at.join(' · ') }));
      if (got.length) hits.push(...got);
      if (got.length && def.perItem.rollup === 'first') break;
    }
  } else hits.push(...runLines());
  if (!hits.length && elseRow) { hits.push(elseRow); if (policy === 'EVALUATE_ALL') all.push({ _match: true, ...value(elseRow) }); }
  let result: any;
  if (policy === 'EVALUATE_ALL') result = all;
  else if (first) result = hits[0] ? value(hits[0]) : null;
  else if (policy === 'ARRAY') { const cols: Record<string, unknown[]> = {}; for (const h of hits) for (const [k, v] of Object.entries(value(h))) (cols[k] ||= []).push(v); result = cols; }
  else result = hits.map(value);
  if (per && perItems.length) result = first || def.perItem.rollup === 'first' ? { ...value(perItems[0].row), _item: perItems[0].at } : perItems.map(h => ({ _item: h.at, ...value(h.row) }));
  // the item that fired, and values that are not in the word's value set
  const extra: any = {};
  if (trace.length) extra._trace = trace;
  const unknown: string[] = [];
  for (const c of def?.inputs || []) {
    const p = String(c?.name || '').replace(/^(any|all):/, ''); const vs = CTX?.sets?.[p]; if (!vs) continue;
    const vals = hasList(p) ? walk(input, p).map(e => e.v) : [get(input, p)];
    for (const v of vals) if (v !== undefined && v !== null && v !== '' && !vs.rows.some((r: any) => String(r.code) === String(v))) unknown.push(`${v} is not in ${vs.name}`);
  }
  if (unknown.length) extra._unknown = Array.from(new Set(unknown));
  const withExtra = (x: any) => (!Object.keys(extra).length ? x : x && typeof x === 'object' && !Array.isArray(x) ? { ...x, ...extra } : { result: x, ...extra });
  if (!usesReasons(def)) return withExtra(result);

  // reasons: every code the matching lines raise, the top one by priority, and its outcome; lines can also clear
  // reasons raised by earlier steps (codes, "outcome:Reject" or "all") and set the decision
  const codes = Array.from(new Set(hits.flatMap((h: any) => (Array.isArray(h.reasons) ? h.reasons : []).map(String))));
  const clears = Array.from(new Set(hits.flatMap((h: any) => (Array.isArray(h.clear) ? h.clear : []).map(String))));
  const decided = [...hits].reverse().find((h: any) => typeof h?.decision === 'string' && h.decision.trim())?.decision?.trim();
  if (clears.length) extra.clear = clears;
  if (decided) extra.setDecision = decided;
  const known = codes.map(c => catalogue.find(x => x.code === c) || { code: c, text: c, outcome: 'Decline', priority: Number.MAX_SAFE_INTEGER });
  const top = [...known].sort((a, b) => a.priority - b.priority)[0];
  const none = (catalogue as any)?.noReason || {};
  const reasons = { reasons: codes, reason: top?.code ?? null, reasonText: top?.text ?? null, outcome: top ? top.outcome : none.outcome || 'Approve',
    decisionResult: top ? (top as any).result || top.outcome : none.result || none.outcome || 'Approve' };
  if (!outs.length) return withExtra(reasons);
  if (result && typeof result === 'object' && !Array.isArray(result)) return withExtra({ ...result, ...reasons });
  return withExtra({ lines: result, ...reasons });
}
