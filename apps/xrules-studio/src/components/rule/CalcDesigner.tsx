'use client';
// Calculations in business words: each line is "result = expression", built from vocabulary terms and a few
// functions. Results become terms other rules can use. Beside each line stands what it comes to: for a rule of a product
// with the values of the open case, for any other with values typed in the panel.
import { newKey } from '@/lib/newKey';
import { Locked, useReadOnly } from './ReadOnly';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useTerms, showValue, type Term } from '@/lib/terms';
import { InputFields } from '@/components/test/FieldsEditor';
import { RequestData } from '@/components/topic/RequestData';
import { AskForData } from '@/components/vocab/AskForData';
import { missingName, putField, suggest, take, type Offer, type Suggestion } from '@/lib/suggest';
import { WorkArea } from '@/components/ui/frame';
import { compileExpr, getter, pathsOf, asWordValue, dateDays, days, minus, minusCalls } from '@/lib/expr';
import { wordsInline } from '@/lib/formulaWords';
import { useLocalRemove, RemovedRow } from '@/lib/listRemove';
import { useTopicMakes } from '@/lib/topicMakes';
import { useDevMode } from '@/lib/devmode';
import { asLookup } from '@/lib/lookupFormula';
import { LookupTable } from '@/components/rule/LookupTable';
import { TableLine, KIND_NAME } from '@/components/rule/TableLine';
import { SplitLine } from '@/components/rule/SplitLine';
import { evalTable, formulaAsTable, newTable, tableSummary, tableWords, type RuleTable } from '@/lib/ruleTables';
import { GrowBox } from './GrowBox';
import { lineToFormula, lineToTable, loadLines, nameLine as named, noteOf, setAt, setNote, type CalcLine as Line } from './calcLines';
import { readPath, withValues } from './caseValues';
import { EditText, FIELD } from './EditText';
import { textHas } from './textHas';
import { MenuButton, type Entry } from './MenuButton';
import { useOpenCase } from './useOpenCase';
import { ValuesFrom } from './ValuesFrom';

const lid = () => newKey('l');
const FUNCS: { name: string; insert: string; label: string; help?: string }[] = [
  { name: 'SUM', insert: 'SUM(', label: 'Sum' }, { name: 'AVERAGE', insert: 'AVERAGE(', label: 'Average' }, { name: 'COUNT', insert: 'COUNT(', label: 'Count' },
  { name: 'MIN', insert: 'MIN(', label: 'Lowest' }, { name: 'MAX', insert: 'MAX(', label: 'Highest' }, { name: 'OR', insert: 'OR(', label: 'Any of' }, { name: 'AND', insert: 'AND(', label: 'All of' },
  { name: 'ROUND', insert: 'ROUND(', label: 'Round' }, { name: 'ROUNDDOWN', insert: 'ROUNDDOWN(', label: 'Round down' }, { name: 'IF', insert: 'IF(', label: 'If' },
  { name: 'LN', insert: 'LN(', label: 'Natural log', help: 'LN(x): natural logarithm, x above 0' }, { name: 'EXP', insert: 'EXP(', label: 'e to the power', help: 'EXP(x): e raised to x' },
  { name: 'TODAY', insert: 'TODAY()', label: 'Today' }, { name: 'DAYS', insert: 'DAYS(', label: 'Days since' }, { name: 'MONTHS', insert: 'MONTHS(', label: 'Months since' },
  { name: 'LEFT', insert: 'LEFT(', label: 'Left', help: 'LEFT(text, n): first n characters' }, { name: 'RIGHT', insert: 'RIGHT(', label: 'Right', help: 'RIGHT(text, n): last n characters' },
  { name: 'MID', insert: 'MID(', label: 'Middle', help: 'MID(text, start, n): n characters from position start (first is 1)' }, { name: 'LEN', insert: 'LEN(', label: 'Length', help: 'LEN(text): number of characters (of a list: number of items)' },
  { name: 'UPPER', insert: 'UPPER(', label: 'Upper', help: 'UPPER(text)' }, { name: 'LOWER', insert: 'LOWER(', label: 'Lower', help: 'LOWER(text)' }, { name: 'TRIM', insert: 'TRIM(', label: 'Trim', help: 'TRIM(text): no spaces at the ends, single spaces inside' },
  { name: 'STARTSWITH', insert: 'STARTSWITH(', label: 'Starts with', help: 'STARTSWITH(text, start): yes / no' },
  { name: 'SPLIT', insert: 'SPLIT(', label: 'Split list', help: 'SPLIT(text, ":"): a list; the separator is ":" unless given' }, { name: 'CONTAINS', insert: 'CONTAINS(', label: 'Contains', help: 'CONTAINS(list or text, value): a list (or text that lists codes, such as M002:M003) has the item, else the text has the part' },
  { name: 'ITEM', insert: 'ITEM(', label: 'Item no.', help: 'ITEM(list, n, ":"): item n of a list or of text split by ":" (or the separator given); -1 is the last' },
  { name: 'HAS_REASON', insert: 'has reason ', label: 'Has reason', help: 'has reason M005 · has a Reject reason · no Reject reason: reasons raised by earlier steps' },
  { name: 'ISBLANK', insert: 'ISBLANK(', label: 'Is blank', help: 'ISBLANK(data): yes when the data was not sent or is empty (a number that is not sent otherwise reads as 0)' },
  { name: 'WORST', insert: 'WORST(', label: 'Worst in history', help: 'WORST(history, n): highest digit in the first n months of a history like "1113211" (latest month first)' },
  { name: 'COUNT_AT_LEAST', insert: 'COUNT_AT_LEAST(', label: 'Count months at least', help: 'COUNT_AT_LEAST(history, level, n): months among the first n whose digit is level or more' },
  { name: 'ANY_PAIR', insert: 'ANY_PAIR(', label: 'Any pair' }, { name: 'COUNT_PAIRS', insert: 'COUNT_PAIRS(', label: 'Count pairs' }, { name: 'ZIP', insert: 'ZIP(', label: 'Pair lists' },
];
const OPS = ['+', '−', '×', '÷', '(', ')', '≥', '≤', '='];

const toN = (x: any) => (typeof x === 'number' ? x : x === '' || x == null || typeof x === 'boolean' ? NaN : Number(String(x).replace(/,/g, '').trim()));
const listOf = (a: any[]): any[] => (Array.isArray(a[0]) && a.length === 2 && typeof a[1] === 'string' && isNaN(toN(a[1])) ? a[0].map((x: any) => x?.[a[1]]) : a.flat(Infinity));
const nums = (a: any[]) => listOf(a).map(toN).filter((n: number) => !isNaN(n));
/** cmd+A / ctrl+A selects the whole box (the app's own shortcuts never take it from a text box). */
/** FIELD without its height and size of text, which the growing box sets itself */
const TEXT = FIELD.replace(/\b(h-8|px-2|text-\[14px\]) /g, '');
const selectAllKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); e.currentTarget.select(); return true; } return false; };
const txt = (v: any) => (v === null || v === undefined ? '' : v instanceof Date ? v.toISOString().slice(0, 10).replace(/-/g, '') : String(v));
const cnt = (n: any, d = 1) => { const x = Number(n); return n === undefined || n === null || n === '' || isNaN(x) ? d : Math.max(0, Math.floor(x)); };
// same functions the engine uses
const F: Record<string, any> = {
  SUM: (...a: any[]) => nums(a).reduce((t: number, n: number) => t + n, 0),
  AVG: (...a: any[]) => { const xs = nums(a); return xs.length ? xs.reduce((t: number, n: number) => t + n, 0) / xs.length : 0; },
  COUNT: (...a: any[]) => (a.length === 1 ? (Array.isArray(a[0]) ? a[0].length : a[0] == null || a[0] === '' ? 0 : 1) : listOf(a).filter((x: any) => x != null && x !== '').length),
  MIN: (...a: any[]) => { const xs = nums(a); return xs.length ? Math.min(...xs) : 0; },
  MAX: (...a: any[]) => { const xs = nums(a); return xs.length ? Math.max(...xs) : 0; },
  ROUND: (x: any, d = 0) => { const f = Math.pow(10, d); return Math.round((toN(x) || 0) * f) / f; },
  ROUNDDOWN: (x: any, d = 0) => { const f = Math.pow(10, d); return Math.floor((toN(x) || 0) * f) / f; },
  ROUNDUP: (x: any, d = 0) => { const f = Math.pow(10, d); return Math.ceil((toN(x) || 0) * f) / f; },
  LN: (x: any) => { const n = toN(x); return n > 0 ? Math.log(n) : null; },
  EXP: (x: any) => { const n = toN(x); return isNaN(n) ? null : Math.exp(n); },
  OR: (...a: any[]) => a.some(Boolean), AND: (...a: any[]) => a.every(Boolean), NOT: (x: any) => !x,
  IF: (c: any, a: any, b: any) => (c ? a : b),
  TODAY: () => { const n = new Date(); return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); },
  DATE: (v: any) => toDate(v),
  DAYS: (a: any, b?: any) => { const x = toDate(a), y = b === undefined ? F.TODAY() : toDate(b); return x && y ? Math.round((y.getTime() - x.getTime()) / 86400000) : null; },
  MONTHS: (a: any, b?: any) => { const x = toDate(a), y = b === undefined ? F.TODAY() : toDate(b); return x && y ? (y.getUTCFullYear() - x.getUTCFullYear()) * 12 + (y.getUTCMonth() - x.getUTCMonth()) - (y.getUTCDate() < x.getUTCDate() ? 1 : 0) : null; },
  YEARS: (a: any, b?: any) => { const m = F.MONTHS(a, b); return m === null ? null : Math.floor(m / 12); },
  ADD_DAYS: (a: any, n: any) => { const x = toDate(a); return x ? new Date(x.getTime() + Number(n) * 86400000) : null; },
  __minus: minus, __days: days,
  SPLIT: (v: any, sep: any = ':') => (Array.isArray(v) ? v : txt(v).split(txt(sep) || ':').map((x: string) => x.trim()).filter((x: string) => x !== '')),
  CONTAINS: (list: any, v: any) => (Array.isArray(list) ? list.map((x: any) => txt(x).trim()).includes(txt(v).trim()) : textHas(txt(list), txt(v))),
  ITEM: (list: any, i: any, sep: any = ':') => { const xs = Array.isArray(list) ? list : txt(list).split(txt(sep) || ':').map((x: string) => x.trim()); const k = Number(i); return !isNaN(k) && k >= 1 ? xs[k - 1] ?? null : k < 0 ? xs[xs.length + k] ?? null : null; },
  LEFT: (t: any, n?: any) => txt(t).slice(0, cnt(n)), RIGHT: (t: any, n?: any) => { const x = txt(t), k = cnt(n); return k ? x.slice(-k) : ''; },
  MID: (t: any, a: any, n?: any) => { const x = txt(t), b = Math.max(1, cnt(a)); return n === undefined ? x.slice(b - 1) : x.slice(b - 1, b - 1 + cnt(n, 0)); },
  LEN: (t: any) => (Array.isArray(t) ? t.length : txt(t).length), UPPER: (t: any) => txt(t).toUpperCase(), LOWER: (t: any) => txt(t).toLowerCase(),
  TRIM: (t: any) => txt(t).trim().replace(/\s+/g, ' '), STARTSWITH: (t: any, p: any) => txt(t).startsWith(txt(p)), ENDSWITH: (t: any, p: any) => txt(t).endsWith(txt(p)),
  __has: (list: any, ...xs: any[]) => { const have = (Array.isArray(list) ? list : []).map((x: any) => txt(x).trim().toLowerCase()); return xs.flat().some((x: any) => have.includes(txt(x).trim().toLowerCase())); },
  ZIP: (a: any, b: any, na = 'code', nb = 'date') => { const x = asList(a), y = asList(b); return x.map((v: any, i: number) => ({ [na]: v, [nb]: y[i] ?? null })); },
  ANY_PAIR: (c: any, d: any, w: any, n?: any) => pairHits(c, d, w, n) > 0,
  COUNT_PAIRS: (c: any, d: any, w: any, n?: any) => pairHits(c, d, w, n),
  ISBLANK: (v: any, gap = false) => v === null || v === undefined || v === '' || (gap && Number.isNaN(v)),
  WORST: (t: any, n?: any) => histDigits(t, n).reduce((m: number, d: number) => Math.max(m, d), 0),
  COUNT_AT_LEAST: (t: any, level: any, n?: any) => histDigits(t, n).filter((d: number) => d >= Number(level)).length,
};
function histDigits(t: any, n?: any): number[] { const s = txt(t); const k = n === undefined || n === null || n === '' ? s.length : cnt(n, s.length); return s.slice(0, k).split('').filter((c: string) => /\d/.test(c)).map(Number); }
Object.assign(F, { AVERAGE: F.AVG, LOWEST: F.MIN, HIGHEST: F.MAX, MINIMUM: F.MIN, MAXIMUM: F.MAX });
const asList = (v: any): any[] => (Array.isArray(v) ? v : String(v ?? '').split(':').map((s: string) => s.trim()).filter((s: string) => s !== ''));
function pairHits(codes: any, dates: any, which: any, days?: any): number {
  const cs = asList(codes), ds = asList(dates); const win = new Map<string, number | null>();
  (Array.isArray(which) ? which : String(which ?? '').split(/[,\s]+/)).map(String).filter(Boolean).forEach((w: string) => { const [c, d] = w.split('='); win.set(c.trim(), d !== undefined ? Number(d) : days === undefined || days === '' ? null : Number(days)); });
  let n = 0;
  cs.forEach((c: any, i: number) => { const k = String(c).trim(); if (win.size && !win.has(k)) return; const lim = win.size ? win.get(k) : days === undefined ? null : Number(days);
    if (lim === null || lim === undefined || isNaN(lim)) { n++; return; } const ago = F.DAYS(ds[i]); if (ago !== null && ago >= 0 && ago <= lim) n++; });
  return n;
}
function toDate(v: any): Date | null {
  if (v instanceof Date) return v; if (v === null || v === undefined || v === '') return null;
  const m = String(v).trim().match(/^(\d{4})-?(\d{2})-?(\d{2})/); return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
}
const getPath = readPath;
// the same formula language as the API: if … then … else, quoted text, words with dots and spaces
function evaluate(expr: string, scope: Record<string, any>, words: string[] = [], /** words of type date: 20250301 is a day there, not a number */ dates: string[] = [], /** words an earlier line works out */ made?: Set<string>, /** those that take one date from another: blank without the dates, where any other result that is no number is not */ gaps?: Set<string>) {
  const plain = minusCalls(dateDays(compileExpr(expr, [...words, ...pathsOf(scope)], Object.keys(F)), w => dates.includes(w) && !made?.has(w)));
  const code = plain.replace(/ISBLANK\(\s*__get\(("(?:[^"\\]|\\.)*")\)\s*\)/g, (all, w) => (gaps?.has(JSON.parse(w)) ? `ISBLANK(__get(${w}), true)` : all));
  // eslint-disable-next-line no-new-func
  const get = getter(scope);
  const value = new Function('__get', 'Math', ...Object.keys(F), `"use strict"; return (${code});`)((p: string) => (dates.includes(p) ? get(p) : asWordValue(get(p))), Math, ...Object.values(F));
  return { value, days: code.includes('__days(') };
}
/** Replace outside quoted text only. */
const outsideQuotes = (s: string, fn: (x: string) => string) => s.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((p, i) => (i % 2 ? p : fn(p))).join('');

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function toLabels(expr: string, terms: Term[]) {
  return outsideQuotes(expr, part => {
    let out = part;
    [...terms].filter(t => t.path && t.term).sort((a, b) => b.path.length - a.path.length).forEach(t => { if (t.term !== t.path) out = out.replace(new RegExp(`(?<![\\w.])${esc(t.path)}(?![\\w])`, 'g'), `⟦${t.term}⟧`); });
    return out.replace(/⟦|⟧/g, '').replace(/\s*\*\s*/g, ' × ').replace(/\s*\/\s*/g, ' ÷ ').replace(/\s*>=\s*/g, ' ≥ ').replace(/\s*<=\s*/g, ' ≤ ');
  });
}
function toPaths(text: string, terms: Term[]) {
  return outsideQuotes(text, part => {
    let out = part;
    [...terms].filter(t => t.path && t.term).sort((a, b) => b.term.length - a.term.length).forEach(t => { if (t.term !== t.path) out = out.replace(new RegExp(`(?<![\\w.])${esc(t.term)}(?![\\w])`, 'g'), `⟦${t.path}⟧`); });
    return out.replace(/⟦|⟧/g, '').replace(/−/g, '-');
  });
}
const slug = (s: string, i: number) => { const a = s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''); return /^[a-z]/.test(a) ? a : `result_${i + 1}`; };

export function CalcDesigner({ rule, projectId, onChange }: { rule: any; projectId: string; onChange: (def: any) => void }) {
  const qc = useQueryClient();
  const [dev] = useDevMode();
  const [lines, setLines] = useState<Line[]>(() => loadLines(rule.definition));
  const { terms: vocab, label, term } = useTerms(projectId);
  // result names that are not words yet ("line total") read the same in every formula as words do: written with
  // their name, kept as their data name, so another line using them never breaks
  const terms = useMemo<Term[]>(() => [...vocab, ...lines.filter(l => l.name && l.label && l.label !== l.name && !vocab.some(t => t.path === l.name))
    .map(l => ({ id: `line:${l.name}`, term: l.label!, path: l.name, type: 'number', values: [] } as any))], [vocab, lines]);
  const tm = useTopicMakes(rule.topicId, rule.id);
  const gone = useLocalRemove<Line>(l => l.id || '');
  const [adding, setAddingWord] = useState<{ i: number; error?: string } | null>(null);
  const [focus, setFocus] = useState(-1);
  const refs = useRef<(HTMLTextAreaElement | null)[]>([]);
  // the values the lines are worked out with: the open case, or own ones typed over it
  const oc = useOpenCase(rule.topicId, rule.id); const [typed, setTyped] = useState<Record<string, any> | null>(null); const [showValues, setShowValues] = useState(false);
  const sample = useMemo(() => withValues(oc.values, typed), [oc.values, typed]);
  const latest = useRef(lines); latest.current = lines;
  const emit = (ls: Line[] | ((cur: Line[]) => Line[])) => { const next = typeof ls === 'function' ? ls(latest.current) : ls; latest.current = next; setLines(next); onChange({ ...(rule.definition || {}), lines: next }); };
  // what is typed in the focused formula box stays as typed; it is read into words when it is saved
  const [draft, setDraft] = useState<{ i: number; text: string } | null>(null);
  // a result name that is not a word yet is kept on the line right away (nothing typed is lost) and waits for
  // "Add word" before it becomes a project word, so text glued by mistake never becomes a word
  const isWord = (p: string) => vocab.some(x => x.path === p);
  const nameOf = (l: Line) => (!l.name ? '' : isWord(l.name) ? label(l.name) : l.label || l.name);
  const resultRefs = useRef<(HTMLTextAreaElement | null)[]>([]);
  const [focusResult, setFocusResult] = useState<number | null>(null);
  useEffect(() => { if (focusResult === null) return; const el = resultRefs.current[focusResult]; if (el) { el.focus(); setFocusResult(null); } }, [focusResult, lines.length]);
  const addLine = () => { emit(ls => [...ls, { name: '', expr: '' }]); setFocusResult(latest.current.length - 1); };
  // a table line starts with a name of its own, so it can be renamed like any result
  const addTable = (kind: RuleTable['kind']) => {
    const taken = (p: string) => terms.some(x => x.path === p) || latest.current.some(l => l.name === p);
    const base = kind === 'split' ? 'side' : kind === 'points' ? 'score' : kind === 'grid' ? 'grid_value' : 'looked_up'; let path = base; let n = 2; while (taken(path)) path = `${base}_${n++}`;
    emit(ls => [...ls, { id: lid(), name: path, label: path.replace(/_/g, ' '), expr: '', table: newTable(kind, path) }]); setFocusResult(latest.current.length - 1);
  };
  /** "Turn into a table": the IF chain becomes the table it is; the formula is kept to go back to. */
  const toTable = (i: number) => emit(ls => { const t = ls[i] && formulaAsTable(ls[i].expr, ls[i].name); return t ? lineToTable(ls, i, t) : ls; });
  const toFormula = (i: number) => emit(ls => lineToFormula(ls, i));
  const produced = lines.map(l => l.name).filter(Boolean);
  const used = useMemo(() => {
    const set = new Set<string>();
    lines.forEach(l => l.table && tableWords(l.table).forEach(w => { if (!produced.includes(w)) set.add(w); }));
    lines.forEach(l => (l.expr.match(/[A-Za-z_][\w.]*/g) || []).forEach(w => { const root = w.split('.')[0]; if (!F[root] && !produced.includes(w) && !produced.includes(root) && root !== 'true' && root !== 'false') set.add(w); }));
    return Array.from(set);
  }, [lines]); // eslint-disable-line react-hooks/exhaustive-deps

  function nameLine(i: number, text: string) {
    const t = text.trim(); if (!t) return;
    const cur = latest.current[i];
    if (cur?.name && (t === nameOf(cur) || t === cur.name)) return;
    const existing = vocab.find(x => x.term.toLowerCase() === t.toLowerCase() || x.path === t);
    if (existing) { emit(ls => named(ls, i, existing.path)); return; }
    // not a word yet: kept on the line under a name of its own
    const taken = (p: string) => terms.some(x => x.path === p) || latest.current.some((l, j) => j !== i && l.name === p);
    let path = slug(t, i); let n = 2; while (taken(path)) path = `${slug(t, i)}_${n++}`;
    emit(ls => named(ls, i, path, t));
  }
  async function addWord(i: number) {
    const l = latest.current[i]; if (!l?.name) return;
    setAddingWord({ i });
    try {
      await api.post('/platform/vocabulary', { projectId, term: l.label || l.name, path: l.name, type: 'number' });
      await qc.invalidateQueries({ queryKey: ['vocab', projectId] }); setAddingWord(null);
    } catch (e: any) { setAddingWord({ i, error: String(e?.message || 'the server did not answer') }); }
  }
  const removeLine = (i: number) => {
    const withIds = latest.current.map(l => (l.id ? l : { ...l, id: lid() }));
    const l = withIds[i]; const text = `${nameOf(l) || 'Result'} = ${l.table ? tableSummary(l.table, label) : toLabels(l.expr, terms)}`;
    (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50);   // the greyed row has the Undo
    emit(gone.remove(withIds, i, text));
  };
  const undoLine = (key: string) => emit(ls => gone.restore(ls, key));
  // the caret where the formula was left: the menu takes the focus, what is picked goes back to that place
  const caret = useRef<{ i: number; pos: number } | null>(null);
  const insert = (i: number, text: string) => {
    const el = refs.current[i]; const cur = toLabels(latest.current[i]?.expr || '', terms);
    const at = caret.current?.i === i ? Math.min(caret.current.pos, cur.length) : cur.length;
    const before = cur.slice(0, at) + (at && !/\s$/.test(cur.slice(0, at)) && /^\w/.test(text) ? ' ' : '') + text;
    emit(ls => setAt(ls, i, { expr: toPaths(before + cur.slice(at), terms) }));
    // the caret goes right after what was put in, measured in the text as it will be shown
    const pos = toLabels(toPaths(before, terms), terms).length; caret.current = { i, pos };
    setTimeout(() => { el?.focus(); requestAnimationFrame(() => el?.setSelectionRange(pos, pos)); }, 0);
  };
  /** What a line may use: the data, and the results of the lines above it. */
  const usable = (i: number) => terms.filter(t => !produced.includes(t.path) || lines.findIndex(l => l.name === t.path) < i);
  // names offered under the formula while one is typed; `unknown`: nothing fits, so it can be asked for
  const [offer, setOffer] = useState<{ i: number; caret: number; s: Suggestion | null; unknown: string } | null>(null);
  const [ask, setAsk] = useState<{ i: number; name: string; /** as the line holds it */ held: string } | null>(null);
  const offerAt = (i: number, text: string, caret: number) => {
    const all: Offer[] = [...usable(i).map(t => ({ label: t.term, insert: t.term, kind: 'Field' as const, also: t.path })), ...FUNCS.map(fn => ({ label: fn.label, insert: fn.insert, kind: 'Function' as const, also: fn.name, hint: fn.help }))];
    const s = suggest(text, caret, all); const unknown = s ? '' : missingName(text, caret, all);
    setOffer(s || unknown ? { i, caret, s, unknown } : null);
  };
  const takeOffer = (o: Offer) => {
    if (!offer?.s || draft?.i !== offer.i) return; const i = offer.i;
    const r = take(draft.text, offer.caret, offer.s, o); setDraft({ i, text: r.text }); emit(ls => setAt(ls, i, { expr: toPaths(r.text, terms) })); setOffer(null);
    requestAnimationFrame(() => refs.current[i]?.setSelectionRange(r.at, r.at));
  };
  /** Up, down, Enter and Escape while names are offered; false when the key is not for the list. */
  const offerKey = (e: React.KeyboardEvent, i: number): boolean => {
    if (offer?.i !== i) return false;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOffer(null); return true; }
    const s = offer.s; if (!s) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOffer({ ...offer, s: { ...s, hi: e.key === 'ArrowDown' ? Math.min(s.items.length - 1, s.hi + 1) : Math.max(0, s.hi - 1) } }); return true; }
    if (e.key === 'Enter' && s.items[s.hi]) { e.preventDefault(); takeOffer(s.items[s.hi]); return true; }
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) setOffer(null);
    return false;
  };
  const insertItems = (i: number): Entry[] => [
    ...usable(i).map(t => ({ group: 'Fields', label: t.term, hint: t.path, onClick: () => insert(i, t.term) })),
    ...FUNCS.map(fn => ({ group: 'Functions', label: fn.label, hint: fn.help || fn.name, onClick: () => insert(i, fn.insert) })),
    ...OPS.map(o => ({ group: 'Signs', label: o, onClick: () => insert(i, ` ${o} `) })),
  ];

  const readOnly = useReadOnly();
  // work the sample through the lines
  const scope: Record<string, any> = { ...sample };
  const failed = new Set<string>(), gaps = new Set<string>(), made = new Set<string>();   // a word that a line works out is what that line gives, whatever its type
  const tableGet = (w: string) => { const v = getPath(scope, w); return v === undefined || v === '' ? undefined : asWordValue(v, term(w)?.type); };
  const results = lines.map(l => {
    if (l.table && l.name) {
      const ws = tableWords(l.table);
      if (!ws.length || ws.some(w => getPath(scope, w) === undefined || getPath(scope, w) === '')) return { ok: true, value: undefined as any };
      try { const r = evalTable(l.table, tableGet, l.name); Object.assign(scope, r.outputs); return { ok: true, value: r.value }; }
      catch (e: any) { failed.add(l.name); return { ok: false, error: String(e?.message || e) }; }
    }
    if (!l.name || !l.expr.trim()) return { ok: true, value: undefined as any };
    const dep = Array.from(failed).find(b => new RegExp(`(?<![\\w.])${esc(b)}(?![\\w])`).test(l.expr));
    if (dep) { failed.add(l.name); return { ok: false, error: `depends on ${nameOf(lines.find(x => x.name === dep)!)} (error)` }; }
    // nothing to show until every value the line uses has been given
    const needs = (l.expr.match(/[A-Za-z_][\w.]*/g) || []).filter(w => !F[w.split('.')[0]] && w !== 'true' && w !== 'false');
    if (needs.some(w => getPath(scope, w) === undefined || getPath(scope, w) === '')) return { ok: true, value: undefined as any };
    try {
      const { value: v, days } = evaluate(l.expr, scope, terms.map(t => t.path), terms.filter(t => String(t.type).toLowerCase() === 'date').map(t => t.path), made, gaps);
      scope[l.name] = v; made.add(l.name); if (days) gaps.add(l.name); else gaps.delete(l.name); return { ok: true, value: v };
    }
    catch (e: any) { failed.add(l.name); return { ok: false, error: String(e?.message || e) }; }
  });

  // for the panel: the values the lines use, as far as they are known
  const plainValue = (v: any) => v !== undefined && (v === null || typeof v !== 'object');
  const given: Record<string, any> = { ...Object.fromEntries(used.map(n => [n, readPath(sample, n)] as [string, any]).filter(x => plainValue(x[1]))), ...(typed || {}) };
  const values = <InputFields title="" label={label} fields={used.map(name => ({ name, type: term(name)?.type === 'text' ? 'string' : 'number' }))} value={given} onChange={setTyped} />;
  const hasValues = Object.keys(sample).length > 0; const words = terms.map(t => ({ path: t.path, term: t.term }));
  const worth = (l: Line, i: number) => { const v = results[i]?.ok ? results[i].value : undefined; return v === undefined ? '' : showValue(typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v, term(l.name)); };
  const inProduct = !!rule.topicId; const hasNotes = lines.some(l => !!noteOf(l));   // without a note the formulas get the room

  const line = (l: Line, i: number) => {
    const n = i + 1; const also = l.name ? tm.alsoSetBy(l.name) : null; const isSplit = l.table?.kind === 'split';
    const error = results[i] && !results[i].ok ? (results[i] as any).error : l.name && !l.expr.trim() && !l.table ? 'No formula' : !l.name && (l.expr.trim() || l.table) ? 'No result name' : '';
    const notWord = !!l.name && !isWord(l.name);
    const note = error ? '' : also ? `Also set by ${also.names.join(', ')}. The later step wins (${also.wins}).` : notWord ? `"${nameOf(l)}" is not in the data list yet` : '';
    // a note is a mark on the line, and in full while the line is being worked on; an error is always in full
    const noteOpen = !!note && (focus === i || adding?.i === i);
    const lookup = !l.table && !dev && draft?.i !== i && !!asLookup(l.expr);
    const plain = !l.table && !lookup; const shown = worth(l, i);
    return (
      <div data-calc-line={i} data-row={n} role="group" aria-label={`Line ${n}`} className="group border-b border-[#e0e0e0] last:border-b-0 outline-none">
        <div className="flex flex-wrap items-center gap-x-1 min-h-12 pl-3 pr-1">
          <span className="min-w-6 shrink-0 text-right pr-1 text-[13px] text-[#6f6f6f] tabular-nums">{n}</span>
          <ResultName index={i} inputRef={el => { resultRefs.current[i] = el; }} missing={!l.name && !!l.expr.trim()} name={nameOf(l)} onDone={t => nameLine(i, t)} onFocus={() => setFocus(i)} />
          <span aria-hidden className="shrink-0 px-1 text-[16px] text-[#525252]">=</span>
          {/* where the formula has no room beside its name it goes under it, with what stands after it */}
          <div className="flex items-center gap-1 flex-1 min-w-[min(100%,420px)]">
          {plain ? <div className="relative flex-1 min-w-0">
            <GrowBox ref={el => { refs.current[i] = el; }} aria-label={`Formula ${n}`} title={draft?.i === i ? undefined : toLabels(l.expr, terms) || undefined}
              onFocus={() => { setFocus(i); setDraft({ i, text: toLabels(latest.current[i]?.expr || '', terms) }); }}
              onMouseDown={() => setOffer(null)}
              onBlur={e => { setOffer(null); caret.current = { i, pos: e.currentTarget.selectionStart ?? e.currentTarget.value.length }; setDraft(d => (d?.i === i ? null : d)); }}
              role="combobox" aria-autocomplete="list" aria-expanded={offer?.i === i} aria-controls={offer?.i === i ? `fx-${i}` : undefined} aria-activedescendant={offer?.i === i && offer.s && offer.s.hi >= 0 ? `fx-${i}-${offer.s.hi}` : undefined}
              onKeyDown={e => { if (selectAllKey(e) || offerKey(e, i)) return; if (e.key === 'Enter') { e.preventDefault(); if (i === latest.current.length - 1) addLine(); else setFocusResult(i + 1); } }}
              box={`min-h-10 pl-2 py-2.5 text-[15px] leading-5 ${readOnly ? 'pr-2' : 'pr-2 group-focus-within:pr-[88px]'}`} className={`${TEXT} ${l.name && !l.expr.trim() ? 'border-b-2 border-[#da1e28]' : ''}`}
              value={draft?.i === i ? draft.text : toLabels(l.expr, terms)} placeholder="monthly payment ÷ monthly income × 100"
              onText={(v, el) => { setDraft({ i, text: v }); emit(ls => setAt(ls, i, { expr: toPaths(v, terms) })); offerAt(i, v, el.selectionStart ?? v.length); }} />
            {offer?.i === i && !readOnly && <div id={`fx-${i}`} role="listbox" aria-label="Fields and functions" className="pop absolute left-0 top-full z-30 w-[360px] max-w-full max-h-[280px] overflow-y-auto bg-white text-[14px]">
              {offer.s?.items.map((o, k) => <button key={`${o.kind}${o.also || o.label}`} id={`fx-${i}-${k}`} type="button" role="option" aria-selected={k === offer.s!.hi} tabIndex={-1} title={o.hint} onMouseDown={e => { e.preventDefault(); if (e.button === 0) takeOffer(o); }}
                className={`w-full min-h-9 px-3 py-1.5 flex items-baseline gap-3 text-left hover:bg-[#e8e8e8] ${k === offer.s!.hi ? 'bg-[#e0e0e0]' : ''}`}><span className="flex-1 min-w-0 break-words">{o.label}</span><span className="shrink-0 text-[12px] text-[#525252]">{o.kind === 'Field' ? 'Data' : o.also}</span></button>)}
              {offer.unknown && <button type="button" tabIndex={-1} className="w-full h-9 px-3 text-left text-[#0f62fe] hover:bg-[#e8e8e8] truncate" onMouseDown={e => { e.preventDefault(); if (e.button === 0) { setAsk({ i, name: offer.unknown, held: toPaths(offer.unknown, terms) }); setOffer(null); } }}>Ask IT for &ldquo;{offer.unknown}&rdquo;</button>}
            </div>}
            {!readOnly && <MenuButton label={`Insert into formula ${n}`} text="Insert" find keepFocus items={() => insertItems(i)}
              className="absolute right-0 top-1 h-8 px-2 inline-flex items-center gap-1 bg-white text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] opacity-0 pointer-events-none group-focus-within:opacity-100 group-focus-within:pointer-events-auto aria-expanded:opacity-100" />}
          </div> : <span className="flex-1 min-w-0 truncate px-2 text-[14px] text-[#525252]">{l.table ? KIND_NAME[l.table.kind] : 'Lookup table'}</span>}
          {note && !noteOpen && <span className="shrink-0 text-[13px]" title={note}><span className="st st-attn !mr-0"><span aria-hidden className="st-mark" /><span className="sr-only">{note}</span></span></span>}
          <span className="w-24 shrink-0 text-right text-[14px] tabular-nums text-[#161616] truncate" title={shown ? `${nameOf(l)} = ${l.table ? tableSummary(l.table, label) : wordsInline(l.expr, label, terms.map(t => t.path))} = ${shown}` : undefined}>{shown}</span>
          <div className={hasNotes ? 'flex-[0.35_1_0px] min-w-[64px]' : 'w-14 shrink-0'}><EditText value={noteOf(l)} aria-label={`Note, line ${n}`} title={noteOf(l) || undefined} placeholder={readOnly ? undefined : 'Note'}
            className={`${FIELD} !h-10 truncate placeholder:text-transparent group-hover:placeholder:text-[#6f6f6f] group-focus-within:placeholder:text-[#6f6f6f]`} onDone={t => emit(ls => setNote(ls, i, t))} /></div>
          {!readOnly && <MenuButton label={`Change line ${n}`} className="h-8 w-8 shrink-0 flex items-center justify-center text-[#161616] hover:bg-[#e8e8e8] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 aria-expanded:opacity-100"
            items={() => [
              { label: 'Turn into a table', onClick: () => toTable(i), hidden: !!l.table || !l.expr.trim() || !formulaAsTable(l.expr, l.name) },
              { label: 'Back to the formula', onClick: () => toFormula(i), hidden: !l.table || !l.formula },
              { label: 'Add to the data list', onClick: () => { void addWord(i); }, hidden: !notWord },
              { label: 'Remove line', onClick: () => removeLine(i), danger: true, disabled: lines.length === 1 },
            ]} />}
          </div>
        </div>
        {(error || noteOpen) && <div role="status" className="flex flex-wrap items-center gap-x-3 pl-10 pr-3 pb-2 text-[13px] leading-5">
          {error ? <span className="text-[#da1e28] break-words min-w-0">{error}</span> : <span className="text-[#525252]">{note}</span>}
          {!error && notWord && !also && <><button type="button" data-edit disabled={adding?.i === i && !adding.error} className="h-6 px-2 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]" onMouseDown={e => e.preventDefault()} onClick={() => addWord(i)}>{adding?.i === i && !adding.error ? 'Adding' : 'Add to the data list'}</button>
            {adding?.i === i && adding.error && <span className="text-[#da1e28]">Couldn&apos;t add: {adding.error}</span>}</>}
        </div>}
        {l.table && !isSplit && <div className="pl-10 pr-3 pb-3"><TableLine onBackToFormula={l.formula ? () => toFormula(i) : undefined} table={l.table} name={l.name} label={label} words={words}
          get={used.length > 0 && hasValues ? tableGet : undefined} onChange={t => emit(ls => setAt(ls, i, { table: t }))} /></div>}
        {l.table && l.table.kind === 'split' && <div className="pl-10 pr-3 pb-3"><SplitLine table={l.table} name={l.name} label={label} words={words} onChange={t => emit(ls => setAt(ls, i, { table: t }))} /></div>}
        {lookup && <div className="pl-10 pr-3 pb-3"><LookupTable expr={l.expr} label={label} result={l.name} onChange={x => emit(ls => setAt(ls, i, { expr: x }))} /></div>}
      </div>
    );
  };
  const removed = (g: { key: string; text: string }) => <RemovedRow key={`gone-${g.key}`} text={g.text} onUndo={() => undoLine(g.key)} />;
  const link = 'h-10 px-3 shrink-0 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] whitespace-nowrap';
  const work = (
    <>
      <div className="edit-bar">
        {inProduct && <><ValuesFrom oc={oc} own={!!typed} onCase={() => setTyped(null)} onOwn={() => { setTyped(given); setShowValues(true); }} />
          <button type="button" aria-expanded={showValues} className={link} onClick={() => setShowValues(o => !o)}>{showValues ? 'Hide values' : 'Show values'}</button></>}
        <span className="flex-1" />
        <span className="shrink-0 px-2 text-[13px] text-[#525252] tabular-nums whitespace-nowrap">{lines.length} line{lines.length === 1 ? '' : 's'}</span>
        {!readOnly && <><RequestData projectId={projectId} ruleId={rule.id} className="!h-10 !px-3 !text-[14px] shrink-0 whitespace-nowrap" />
          <MenuButton label="Add" text="Add" keepFocus items={[{ label: 'Line', onClick: addLine }, ...(['points', 'lookup', 'grid', 'split'] as const).map(k => ({ label: KIND_NAME[k], onClick: () => addTable(k) }))]} /></>}
      </div>
      {inProduct && showValues && <div className="mb-4 bg-white border border-[#e0e0e0] p-4 max-h-[280px] overflow-y-auto">{used.length || typed ? values : <span className="text-[14px] text-[#525252]">The lines use no values yet</span>}</div>}
      {ask && <AskForData projectId={projectId} topicId={rule.topicId || undefined} ruleId={rule.id} name={ask.name} onClose={() => setAsk(null)}
        onDone={path => { emit(ls => setAt(ls, ask.i, { expr: putField(ls[ask.i].expr, ask.held, path) })); setAsk(null); }} />}
      <div className="bg-white border border-[#e0e0e0]"><Locked>
        {gone.after(null).map(removed)}
        {lines.map((l, i) => <Fragment key={l.id || i}>{line(l, i)}{!!l.id && gone.after(l.id).map(removed)}</Fragment>)}
        {gone.orphans(lines).map(removed)}
      </Locked></div>
    </>
  );
  // a rule of a product has its cases beside it; any other gets a panel of its own to type values in
  return inProduct ? work : <WorkArea width={320} asideTitle="Try with" closable="calc-values" aside={used.length || typed ? values : <span className="text-[14px] text-[#525252]">The lines use no values yet</span>}>{work}</WorkArea>;
}

/** The result's name: typed freely (cmd+A selects it), read on leaving the box or Enter; shows the saved name
 *  again when the saved name changes and the box is not being typed in. */
function ResultName({ index, name, onDone, inputRef, missing, onFocus }: { index: number; name: string; onDone: (text: string) => void; inputRef?: (el: HTMLTextAreaElement | null) => void; missing?: boolean; onFocus?: () => void }) {
  const [text, setText] = useState<string | null>(null);
  return (
    <span className="block w-[130px] sm:w-[200px] shrink-0"><GrowBox ref={inputRef} aria-label={`Result ${index + 1}`} aria-invalid={missing || undefined} className={`${TEXT} !text-[#0f62fe] ${missing ? 'border-b-2 border-[#da1e28]' : ''}`} title={text === null ? name || undefined : undefined}
      value={text ?? name} placeholder="Result" onFocus={() => { setText(name); onFocus?.(); }} onText={t => setText(t)}
      onKeyDown={e => { if (selectAllKey(e)) return; if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape') { setText(name); } }}
      onBlur={() => { const t = text; setText(null); if (t !== null && t.trim() !== name) onDone(t); }} /></span>
  );
}
