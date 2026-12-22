'use client';
// A decision table read and edited as business sentences:
//   1  If monthly income is less than 15,000 THB then approved limit = 0 THB
// Same definition as the table view ({ inputs, outputs, rules }); only the presentation differs. Finding, paging and the
// lines shown are up to DecisionTableView. What adds to or removes from a line shows while the line has the pointer or
// the focus, and takes no room of its own.
import { Locked, useReadOnly } from './ReadOnly';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { ValueCombo } from './ValueCombo';
import { parseCellExpression, formatCellExpression, LIST_KIND, COUNT_OPS, whereParts, whereCell, fieldWord } from './operators';
import { valueCode, valueLabel, type Term } from '@/lib/terms';
import { argText, exactOf, kindOf, listed, readArg, readList, type Names } from './cellText';
import { plainNum } from './plainValue';
import { FmtInput } from '@/components/ui/FmtInput';
import { AddToList, isNewValue } from './AddToList';
import { rankName } from '@/lib/suggest';
import { RemovedRow, toastChanged, type useLocalRemove } from '@/lib/listRemove';
import type { Made } from '@/lib/topicMakes';
import { MenuButton } from './MenuButton';
import type { LineWords } from './lineWords';
import { fill, isAny, newId, noConditions, noResult, repeats, setCell as withCell, setLine, type Line, type TableDef as Def } from './tableDef';

/** Words every step of a topic run can read: what the earlier steps raised. */
export const RUN_WORDS = ['reasons so far', 'outcomes so far', 'top reason so far', 'top outcome so far'];

export const OP_TH: { value: string; label: string; args: 0 | 1 | 2 }[] = [
  { value: '=', label: 'is', args: 1 },
  { value: '!=', label: 'is not', args: 1 },
  { value: '<', label: 'is less than', args: 1 },
  { value: '<=', label: 'is at most', args: 1 },
  { value: '>', label: 'is more than', args: 1 },
  { value: '>=', label: 'is at least', args: 1 },
  { value: 'BTW', label: 'is between', args: 2 },
  { value: '!BTW', label: 'is not between', args: 2 },
  { value: 'BTW RO', label: 'is from', args: 2 },
  { value: 'BTW LO', label: 'is over', args: 2 },
  { value: 'IN', label: 'is any of', args: 1 },
  { value: '!IN', label: 'is none of', args: 1 },
  { value: 'NULL', label: 'is empty', args: 0 },
  { value: '!NULL', label: 'has a value', args: 0 },
  { value: 'C IN', label: 'contains', args: 1 },
  { value: '!C IN', label: 'does not contain', args: 1 },
  { value: 'C TXT', label: 'contains', args: 1 },
  { value: '!C TXT', label: 'does not contain', args: 1 },
  { value: 'STARTS', label: 'starts with', args: 1 },
  { value: 'WITHIN DAYS', label: 'is within the last', args: 1 },
  { value: 'SINCE DAYS >', label: 'was more than', args: 1 },
  { value: 'SINCE DAYS <', label: 'was less than', args: 1 },
  { value: 'SINCE MONTHS >=', label: 'was at least', args: 1 },
  { value: 'SINCE MONTHS <', label: 'was under', args: 1 },
];
/** Between, with one end left out: offered only where a line already has it. */
const HALF_OPEN = ['BTW RO', 'BTW LO'];
const TO: Record<string, string> = { 'BTW RO': 'to under', 'BTW LO': 'up to' };
/** Comparisons for dates, counted back from the decision date. */
const DATE_OPS = ['WITHIN DAYS', 'SINCE DAYS >', 'SINCE DAYS <', 'SINCE MONTHS >=', 'SINCE MONTHS <'];
const isDateWord = (name: string, t?: Term) => String(t?.type || '').toLowerCase() === 'date' || /date|day$|\bdob\b/i.test(String(name).split('.').pop() || '');
/** Lists the conditions can count or look through: lists of items ("Loans[]"), and code and date words that go together
 *  ("EverRejectCode" with "EverRejectDate": item k of one goes with item k of the other). */
export function listWords(terms: Term[]): { path: string; label: (l: (p: string) => string) => string }[] {
  const out: { path: string; label: (l: (p: string) => string) => string }[] = [];
  const roots = Array.from(new Set(terms.map(t => t.path).filter(p => p.includes('[]')).map(p => p.slice(0, p.indexOf('[]') + 2))));
  roots.forEach(r => out.push({ path: r, label: l => l(r.replace(/\[\]$/, '')) || r }));
  terms.forEach(t => { const m = t.path.match(/^(.*?)(Code|Codes)$/); if (!m) return; const d = terms.find(x => x.path === `${m[1]}Date` || x.path === `${m[1]}Dates`); if (d) out.push({ path: `${t.path}+${d.path}`, label: l => `${l(t.path)} with ${l(d.path)}` }); });
  return out;
}

const TEXT_OPS = ['C TXT', '!C TXT', 'STARTS'];
/** Words that hold a list: compared with "contains / does not contain" (and "is empty"). */
export const LIST_WORDS = ['reasons so far', 'outcomes so far'];
const LIST_OPS = ['C IN', '!C IN', 'NULL', '!NULL'];

function Chip({ children, className = '', title }: { children: React.ReactNode; className?: string; title?: string }) {
  return <span title={title} className={`inline-flex items-center h-8 px-1 border-b-2 border-[#0f62fe] text-[#0f62fe] ${className}`}>{children}</span>;
}
const plain = 'h-8 bg-transparent outline-none border-b-2 border-[#0f62fe] text-[#0f62fe] px-1 text-[15px] focus:bg-[#edf5ff]';

/** Takes something off the line: sits on the corner of what it removes, so nothing moves when it shows. */
const X = 'absolute -top-2 -right-4 z-[5] h-5 w-5 flex items-center justify-center bg-white border border-[#8d8d8d] text-[14px] leading-none text-[#525252] hover:text-white hover:bg-[#da1e28] hover:border-[#da1e28] opacity-0 group-hover/c:opacity-100 group-focus-within/c:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0f62fe]';
const part = 'group/c relative inline-flex flex-wrap items-center gap-x-1.5';

type Reason = { code: string; text: string; outcome: string; priority: number };
const word = 'h-8 px-1 text-[14px] text-[#0f62fe] hover:underline';

/** Choose a term, or type a new name and add it as a term. */
function TermPicker({ options, onPick, onCreate, onAsk, placeholder = 'Choose data', onClose, emptyText = 'Type a name to add data' }: {
  options: { value: string; label: string }[]; onPick: (v: string) => void; onCreate?: (name: string) => Promise<string | null>; /** ask IT for the data; its path once it is asked for */ onAsk?: (name: string) => Promise<string | null>; placeholder?: string; onClose: () => void; emptyText?: string;
}) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const make = async (how: (name: string) => Promise<string | null>) => { setBusy(true); const p = await how(q.trim()).catch(() => null); setBusy(false); if (p) onPick(p); else box.current?.focus(); };
  // focus after the box left behind has finished its blur, so nothing typed lands in the old value
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { const h = setTimeout(() => box.current?.focus(), 140); box.current?.focus(); return () => clearTimeout(h); }, []);
  // exact first, then names that start with what is typed, then a word inside that starts with it, then anywhere
  const ql = q.trim().toLowerCase();
  const shown = options.map(o => ({ o, r: rankName(ql, o.label, o.value) })).filter(x => x.r < 9).sort((a, b) => a.r - b.r || a.o.label.length - b.o.label.length).slice(0, 40);
  const exact = options.some(o => o.label.toLowerCase() === ql);
  // Enter takes the highlighted one; a hit only somewhere inside a name is never taken without the arrow keys
  const [hi, setHi] = useState(0);
  useEffect(() => { setHi(shown[0] && shown[0].r <= 2 ? 0 : -1); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useRef<HTMLSpanElement>(null);
  useEffect(() => { (list.current?.children[hi] as HTMLElement | undefined)?.scrollIntoView?.({ block: 'nearest' }); }, [hi]);
  return (
    <span className="relative inline-block min-w-[220px]">
      <input ref={box} aria-label={placeholder} placeholder={placeholder} className={`${plain} w-full`} value={q} onChange={e => setQ(e.target.value)}
        role="combobox" aria-expanded="true" aria-autocomplete="list" aria-activedescendant={hi >= 0 ? `tp-${hi}` : undefined}
        onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); }
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(shown.length - 1, h + 1)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(0, h - 1)); }
          if (e.key === 'Enter') { e.preventDefault(); if (hi >= 0 && shown[hi]) onPick(shown[hi].o.value); } }}
        onBlur={() => setTimeout(() => { if (!busy) onClose(); }, 150)} />
      <span ref={list} role="listbox" className="absolute left-0 top-full z-50 mt-px w-[320px] max-h-[280px] overflow-auto bg-white shadow-[0_2px_6px_rgba(0,0,0,.3)] text-[14px] text-[#161616] leading-normal">
        {shown.map(({ o }, k) => <button key={o.value} id={`tp-${k}`} role="option" aria-selected={k === hi} tabIndex={-1} type="button" className={`block w-full text-left px-3 min-h-9 py-2 leading-5 hover:bg-[#e8e8e8] whitespace-normal break-words ${k === hi ? 'bg-[#e0e0e0]' : ''}`} onMouseEnter={() => setHi(k)} onMouseDown={e => { e.preventDefault(); e.stopPropagation(); if (e.button === 0) onPick(o.value); }}>{o.label}</button>)}
        {onCreate && q.trim() && !exact && (
          <button type="button" tabIndex={-1} className="block w-full text-left px-3 h-9 text-[#0f62fe] hover:bg-[#e8e8e8] border-t border-[#e0e0e0] truncate" disabled={busy} onMouseDown={e => e.preventDefault()}
            onClick={() => make(onCreate)}>Add data &ldquo;{q.trim()}&rdquo;</button>
        )}
        {onAsk && q.trim() && !exact && <button type="button" tabIndex={-1} className="block w-full text-left px-3 h-9 text-[#0f62fe] hover:bg-[#e8e8e8] truncate" disabled={busy} onMouseDown={e => e.preventDefault()} onClick={() => make(onAsk)}>Ask IT for this data</button>}
        {!shown.length && !q.trim() && <span className="block px-3 py-2 text-[#6f6f6f]">{emptyText}</span>}
      </span>
    </span>
  );
}

export function RuleSentences({ def, onChange, shown, first, label, term, terms, words, onAddTerm, onAskFor, reasons = [], changed, hit, gone, onRestore, onRemoveLine, onCopyLine, made = [], alsoSetBy, onLinkMade }: {
  def: Def; onChange: (d: Def) => void; /** the lines of this page, by index */ shown: number[]; first: boolean; label: (path: string) => string; term: (path: string) => Term | undefined; terms: Term[]; words: LineWords;
  onAddTerm?: (name: string) => Promise<string | null>; onAskFor?: (name: string) => Promise<string | null>; reasons?: Reason[]; changed: Map<number, 'New' | 'Changed'>; /** lines the open case used */ hit: Set<number>;
  gone: ReturnType<typeof useLocalRemove<Line>>; onRestore: (key: string) => void; onRemoveLine: (ri: number) => void; onCopyLine: (ri: number) => void;
  made?: Made[]; alsoSetBy?: (path: string) => { names: string[]; wins: string } | null; onLinkMade?: (path: string, name: string) => Promise<string>;
}) {
  const { toWords, toResult, resultText, resultKind } = words;
  // a result shows on the lines that set it; one just picked for a line shows there (empty) until it is typed
  const [shownOut, setShownOut] = useState<Set<string>>(() => new Set());
  const madeLabel = (p: string) => { const m = made.find(x => x.path === p); return m && !terms.some(t => t.path === p) ? m.label : null; };
  const inputs: any[] = def.inputs || []; const outputs: any[] = def.outputs || []; const rules: any[] = def.rules || [];
  // what is known about each word, looked up once for all its conditions
  const abouts = useMemo(() => new Map<string, Names>(), [terms, words, def.inputs]); // eslint-disable-line react-hooks/exhaustive-deps
  const about = (name: string): Names => { let k = abouts.get(name); if (!k) { const vs = term(name)?.values || []; k = { show: valueLabel, read: v => valueCode(v, vs.length ? vs : undefined), exact: exactOf(vs, valueLabel), kind: kindOf(term(name)?.type || inputs.find(c => c.name === name)?.type), has: words.has, toPaths: words.toPaths }; abouts.set(name, k); } return k; };
  // which picker is open: "and" on the main group, "or" for a new group, a group index, a result or a reason
  const [adding, setAddingRaw] = useState<{ ri: number; to: 'and' | 'or' | number | 'result' | 'reason' | 'clear' | 'decision' } | null>(null);
  // opening a picker cancels a focus move still waiting from the condition just added (it used to close the picker again)
  const setAdding = (x: typeof adding) => { if (x) setFocusAt(null); setAddingRaw(x); };
  const setCell = (ri: number, side: 'inputs' | 'outputs', ci: number, v: any) => onChange(withCell(def, ri, side, ci, v));
  const setRow = (ri: number, p: any) => onChange(setLine(def, ri, p));
  const twins = repeats(rules);
  // make sure a column exists for the field (new columns start as "any" on every line)
  function withColumn(path: string): { nextInputs: any[]; nextRules: any[]; ci: number } {
    let ci = inputs.findIndex(c => c.name === path);
    if (ci >= 0) return { nextInputs: inputs, nextRules: rules, ci };
    const t = term(path);
    const nextInputs = [...inputs, { name: path, type: t?.type === 'money' ? 'number' : (t?.type || 'string'), label: t?.term }];
    return { nextInputs, nextRules: rules.map(r => ({ ...r, inputs: [...fill(r.inputs, inputs.length, '-'), '-'] })), ci: nextInputs.length - 1 };
  }
  function addCondition(ri: number, path: string, to: 'and' | 'or' | number) {
    setAdding(null);
    const { nextInputs, nextRules, ci } = withColumn(path);
    // the new condition's comparison takes the focus next (always the same order: word → comparison → value)
    const again = to === 'and' && !isAny(nextRules[ri]?.inputs?.[ci]);
    // the value takes the focus (the comparison starts as "is"); typing never lands in the comparison box
    setFocusAt({ ri, key: again ? `x${(nextRules[ri]?.more || []).length}` : to === 'and' ? `m${ci}` : `g${to === 'or' ? (rules[ri]?.or || []).length : to}${path}`, part: 1 });
    const rows = nextRules.map((r, i) => {
      if (i !== ri) return r;
      // a word that already has a condition here is never overwritten: it becomes its own "or" condition
      // a word that already has a condition here gets a further "and" condition of its own
      if (to === 'and' && !isAny(r.inputs?.[ci])) return { ...r, more: [...(r.more || []), { name: path, cell: '= ' }] };
      if (to === 'and') return { ...r, inputs: Object.assign([...(r.inputs || [])], { [ci]: '= ' }), seq: [...(r.seq || nextInputs.filter((_: any, k: number) => !isAny(r.inputs?.[k])).map((c: any) => c.name)).filter((n: string) => n !== path), path] };
      const or = [...(r.or || [])];
      if (to === 'or') or.push({ when: { [path]: '= ' } }); else or[to] = { ...or[to], when: { ...(or[to]?.when || {}), [path]: '= ' } };
      return { ...r, or };
    });
    onChange({ ...def, inputs: nextInputs, rules: rows });
  }
  function addResult(path: string, ri?: number) {
    setAdding(null);
    const id = ri !== undefined ? rules[ri]?.id : undefined;
    if (id) setShownOut(x => new Set(x).add(`${id}:${path}`));
    if (outputs.some(o => o.name === path)) return;
    const t = term(path);
    onChange({ ...def, outputs: [...outputs, { name: path, type: t?.type === 'money' ? 'number' : (t?.type || 'string'), label: t?.term }], rules: rules.map(r => ({ ...r, outputs: [...fill(r.outputs, outputs.length, null), null] })) });
  }
  const [focusAt, setFocusAt] = useState<{ ri: number; key: string; part: number } | null>(null);
  useEffect(() => {
    if (!focusAt) return;
    const h = setTimeout(() => {
      const el = document.querySelectorAll<HTMLInputElement>(`[data-line="${focusAt.ri}"] [data-cond="${focusAt.key}"] input`)[focusAt.part];
      if (el) el.focus(); setFocusAt(null);
    }, 150);
    return () => clearTimeout(h);
  }, [focusAt]);
  const readOnly = useReadOnly();
  const setOrCell = (ri: number, gi: number, name: string, v: any) => {
    const or = [...(rules[ri].or || [])]; const when = { ...(or[gi]?.when || {}) };
    if (v === '-') delete when[name]; else when[name] = v;
    or[gi] = { ...or[gi], when };
    setRow(ri, { or: or.filter(g => Object.keys(g.when || {}).length) });
  };

  // "count of rejects where code is any of 001, 002 and date is within the last 365 days is more than 0"
  const listEditor = (key: string, kind: string, list: string, cell: any, set: (v: any) => void, ri: number) => {
    const { conds, count } = whereParts(cell);
    const put = (cs: typeof conds, c = count) => set(whereCell(kind, cs, c));
    const fields = list.includes('+') ? list.split('+').map(p => ({ field: p.split('.').pop() as string, word: p }))
      : terms.filter(t => t.path.startsWith(list.replace(/\[\]$/, '') + '[].')).map(t => ({ field: t.path.slice(list.replace(/\[\]$/, '').length + 3), word: t.path }));
    const items = list.includes('+') ? list.split('+').map(label).join(' with ') : label(list.replace(/\[\]$/, ''));
    const cm = count.match(/^(>=|<=|>|<|=)\s*(.*)$/) || ['', '>', '0'];
    return (
      <span key={key} data-cond={key} className={part}>
        <Chip title={list}>{LIST_KIND[kind]} {items}</Chip>
        {conds.length > 0 && <span>where</span>}
        {conds.map((c, k) => <span key={`${c.field}${k}`} className="inline-flex flex-wrap items-center gap-x-1.5">{k > 0 && <span>and</span>}
          {condEditor(`${key}w${k}`, fieldWord(list, c.field), c.cell, v => put(v === '-' ? conds.filter((_, j) => j !== k) : conds.map((x, j) => (j === k ? { ...x, cell: v } : x))), ri)}</span>)}
        {fields.filter(f => !conds.some(c => c.field === f.field)).length > 0 && <ValueCombo clearOnPick className={`${plain} min-w-[90px]`} value="" placeholder={conds.length ? 'and where' : 'where'} ariaLabel={`${items} where`}
          values={fields.filter(f => !conds.some(c => c.field === f.field)).map(f => label(f.word))}
          onChange={v => { const f = fields.find(x => label(x.word) === v); if (f) put([...conds, { field: f.field, cell: '= ' }]); }} />}
        {kind === 'count' && <>
          <ValueCombo className={`${plain} w-[110px]`} value={COUNT_OPS.find(o => o.op === cm[1])?.label || 'is more than'} values={COUNT_OPS.map(o => o.label)} ariaLabel={`${items} count comparison`}
            onChange={l => { const o = COUNT_OPS.find(x => x.label === l); if (o) put(conds, `${o.op} ${cm[2] || '0'}`); }} />
          <LeaveBox className={`${plain} text-right w-[60px]`} value={cm[2] ?? '0'} aria-label={`${items} count`} wrong={v => problemOf('SINCE', v, {})} onDone={v => put(conds, `${cm[1] || '>'} ${plainNum(v)}`)} />
        </>}
        <button type="button" aria-label={`Remove condition ${items}`} className={X} onClick={() => set('-')}>×</button>
      </span>
    );
  };
  const condEditor = (key: string, name: string, cell: any, set: (v: any) => void, ri = -1): React.ReactNode => {
    const lq = String(name).match(/^(any|all|count):(.*)$/);
    if (lq && (lq[1] === 'count' || /^\s*WHERE\b/i.test(String(cell ?? '')) || lq[2].includes('+') || /^\s*=\s*$/.test(String(cell ?? '')))) return listEditor(key, lq[1], lq[2], cell, set, ri);
    const { operator, args } = parseCellExpression(cell);
    const isList = LIST_WORDS.includes(name);
    const isText = ['text', 'string', 'enum'].includes(String(term(name)?.type || ''));
    const isDate = !isList && isDateWord(name, term(name));
    const known = isList ? { ...about(name), kind: 'text' as const } : about(name);
    // what is typed, as the server reads it; text no comparison can use is kept as text
    const arg = (op: string, v: string) => { const r = readArg(op, /^!?=$/.test(op) ? listed(v, known) ?? v : v, known); return 'arg' in r ? r.arg : v.trim(); };
    // between is for numbers: a range of dates is two conditions, "is at least" and "is at most"
    const ops = OP_TH.filter(o => ((!HALF_OPEN.includes(o.value) && (known.kind !== 'date' || !o.value.includes('BTW'))) || o.value === operator) && (isList ? LIST_OPS.includes(o.value) : !o.value.includes('C IN') && (isText || !TEXT_OPS.includes(o.value)) && (isDate || !DATE_OPS.includes(o.value))));
    const spec = OP_TH.find(o => o.value === operator) || ops[0];
    const t0 = term(name);
    // the reasons so far take reason codes, the outcomes so far take outcomes
    const t: Term | undefined = name === 'reasons so far' ? { ...(t0 || {} as any), path: name, term: name, type: 'text', values: reasons.map(x => x.code) }
      : name === 'outcomes so far' ? { ...(t0 || {} as any), path: name, term: name, type: 'text', values: Array.from(new Set(reasons.map(x => x.outcome).filter(Boolean))) } : t0;
    const put = (op: string, a: any[]) => set(formatCellExpression(op, a));
    // another comparison keeps the value, written the way that comparison stores it
    const compare = (o: { value: string; args: number }) => {
      const a = argText(operator, args[0], known); const list = o.value === 'IN' || o.value === '!IN'; const many = list && !/IN$/.test(operator) && a ? readList(a, known) : null;
      if (many && 'problem' in many) { toastChanged(many.problem); return; }
      put(o.value, o.args === 2 ? [a, args[1] ?? ''] : [many ? many.list.join(', ') : a ? arg(o.value, a) : '']); if (o.args > 0 && ri >= 0) setFocusAt({ ri, key, part: 1 });
    };
    const box = (k: 0 | 1, name: string) => { const a = args[k] ?? ''; const text = argText(operator, a, known);
      return <LeaveBox className={`${plain} text-right`} plain={known.kind === 'date'} value={toWords(text)} aria-label={name} wrong={v => problemOf(operator, v, known)} onDone={v => put(operator, spec.args === 2 ? (k ? [args[0] ?? '', arg(operator, v)] : [arg(operator, v), args[1] ?? '']) : [arg(operator, v)])} />; };
    const shown = argText(operator, args[0], known); const cantRead = shown ? problemOf(operator, shown, known) : '';
    // a value the word does not allow (its allowed values or value set); formulas and dates like "180 days ago" are not checked
    // only a value set is a closed list; values seen in imported samples are suggestions, numbers are never checked
    const notKnown = (v: any) => { const x = String(v ?? '').trim(); if (terms.some(w => w.path === x || w.term?.toLowerCase() === x.toLowerCase())) return false; const vs = t?.values || []; return !!x && !!(t?.valueSetId || t?.valueSet) && isNaN(Number(x.replace(/,/g, ''))) && vs.length > 0 && !/^GROUP:/i.test(x) && !/[*/+×÷()]|\s-\s|\bago$|^today$|^in \d/i.test(x) && !vs.includes(x) && !vs.some(o => valueLabel(o).toLowerCase() === x.toLowerCase()); };
    return (
      <span key={key} data-cond={key} className={part}>
        <Chip title={name}>{label(name)}</Chip>
        <span className="inline-block">
          {/* typed or picked with the arrow keys; no page jump */}
          <ValueCombo className={`${plain} w-[120px]`} value={isList && spec.value === '=' ? 'contains' : isList && spec.value === '!=' ? 'does not contain' : spec.label} values={ops.map(o => o.label)} ariaLabel={`${label(name)} comparison`}
            onChange={l => { const o = ops.find(x => x.label === l) || ops.find(x => x.label.toLowerCase().startsWith(l.toLowerCase())); if (o) compare(o); }} />
        </span>
        {(operator === 'IN' || operator === '!IN') ? (() => {
          // one of several values: each value a removable piece, Enter adds the next one
          const vals = String(args[0] ?? '').split(',').map(x => x.trim()).filter(Boolean);
          return <>
            {vals.map((v, k) => <span key={v} className="inline-flex items-center"><Chip className={notKnown(v) ? '!text-[#da1e28] !border-[#da1e28]' : ''} title={notKnown(v) ? `${v} is not one of the values of ${label(name)}` : undefined}>{valueLabel(v)}</Chip><button type="button" aria-label={`Remove ${v}`} className="h-6 w-5 text-[#8d8d8d] hover:text-[#da1e28]" onClick={() => put(operator, [vals.filter((_, i) => i !== k).join(', ')])}>×</button></span>)}
            <ValueCombo clearOnPick className={`${plain} min-w-[90px]`} value="" placeholder={vals.length ? 'another' : 'value'} values={(t?.values || []).filter(x => !vals.includes(x) && !x.includes(','))} ariaLabel={`${label(name)} value`}
              onChange={v => { if (!v.trim()) return; const add = readList(v, { ...known, codes: true }); if ('problem' in add) toastChanged(`Not added. ${add.problem}`); else put(operator, [Array.from(new Set([...vals, ...add.list])).join(', ')]); }} />
            {t0 && vals.filter(v => isNewValue(v, t0, terms)).map(v => <AddToList key={`add-${v}`} value={v} term={t0} />)}
          </>;
        })()
        : DATE_OPS.includes(spec.value) ? <><LeaveBox className={`${plain} text-right w-[70px]`} value={args[0] ?? ''} aria-label={`${label(name)} number`} wrong={v => problemOf(operator, v, known)} onDone={v => put(operator, [arg(operator, v)])} />
            <span className="text-[#525252]">{/MONTHS/.test(spec.value) ? 'months' : 'days'}{/^SINCE/.test(spec.value) ? ' ago' : ''}</span></>
        : spec.args >= 1 && ((t?.type === 'enum' || t?.type === 'text' || t?.type === 'string' || t?.values?.length) && spec.args === 1
          ? <><ValueCombo className={`${plain} min-w-[90px] ${notKnown(args[0]) || cantRead ? '!text-[#da1e28] !border-[#da1e28]' : ''}`} value={known.exact?.has(shown) ? shown : toWords(shown)} values={t?.values || []} ariaLabel={`${label(name)} value`} onChange={v => put(operator, [v.trim() ? arg(operator, v) : ''])} />
              {/* said in the box's tip and to screen readers, so the line does not move */}
              {(notKnown(args[0]) || cantRead) && <span role="status" className="sr-only">{cantRead || `not a value of ${label(name)}`}</span>}
              {t0 && isNewValue(args[0], t0, terms) && <AddToList value={String(args[0]).trim()} term={t0} />}</>
          : spec.args >= 1 && box(0, `${label(name)} value`))}
        {spec.args === 2 && <><span>{TO[spec.value] || 'and'}</span>{box(1, `${label(name)} to`)}</>}
        {spec.args >= 1 && t?.unit && <span className="text-[#525252]">{t.unit}</span>}
        <button type="button" aria-label={`Remove condition ${label(name)}`} className={X} onClick={() => set('-')}>×</button>
      </span>
    );
  };
  const modeToggle = (mode: string | undefined, onSet: (m: 'all' | 'any') => void) => (
    <button type="button" className="h-8 px-1 text-[15px] text-[#0f62fe] border-b-2 border-dashed border-[#0f62fe]" title="Switch between all of and any of" onClick={() => onSet(mode === 'any' ? 'all' : 'any')}>{mode === 'any' ? 'any of' : 'all of'}</button>
  );
  // results worked out by the topic's other calculations and decisions come first; picking one that is not a word yet makes it
  // a worked-out word with the calculation's own name (never a new input word)
  const picker = (ri: number, to: 'and' | 'or' | number, exclude: string[]) => (
    <TermPicker onClose={() => setAdding(null)} onCreate={onAddTerm} onAsk={onAskFor}
      onPick={async p => { if (!p) return; const m = madeLabel(p); if (m && onLinkMade) await onLinkMade(p, m).catch(() => null); addCondition(ri, p, to); }}
      options={[...made.map(m => m.path).filter((p, i, a) => a.indexOf(p) === i && !exclude.includes(p) && !outputs.some(o => o.name === p)).map(p => { const m = made.find(x => x.path === p)!; return { value: p, label: `${madeLabel(p) || label(p)} · worked out by ${m.by}` }; }),
        ...[...inputs.map(c => c.name).filter(n => !/^(any|all|count):/.test(n)), ...terms.map(t => t.path), ...RUN_WORDS].filter(p => !made.some(m => m.path === p)).filter((p, i, a) => a.indexOf(p) === i && !exclude.includes(p) && !outputs.some(o => o.name === p)).map(p => ({ value: p, label: label(p) })),
        // policy words over lists: no helper words needed
        ...listWords(terms).flatMap(l => (['count', 'any', 'all'] as const).map(k => ({ value: `${k}:${l.path}`, label: `${LIST_KIND[k]} ${l.label(label)} where …` }))).filter(o => !exclude.includes(o.value))]} />
  );

  const reasonText = (c: string) => reasons.find(x => x.code === c)?.text || '';
  const removed = (g: { key: string; text: string }) => <RemovedRow key={`gone-${g.key}`} text={g.text} onUndo={() => onRestore(g.key)} />;
  // a line needs an id to remember a result picked for it but not typed yet
  const addTo = (ri: number, to: NonNullable<typeof adding>['to']) => { if (to === 'result' && !rules[ri].id) setRow(ri, { id: newId() }); setAdding({ ri, to }); };
  const done = () => setAdding(null);
  const pickers = (ri: number, r: any, open: NonNullable<typeof adding>['to'] | null): React.ReactNode => {
    const own: string[] = r.reasons || [];
    if (open === 'clear') return <TermPicker placeholder="Reasons to clear" onClose={done} onPick={v => { done(); setRow(ri, { clear: Array.from(new Set([...(r.clear || []), v])) }); }}
      options={[{ value: 'all', label: 'All reasons so far' }, ...Array.from(new Set(reasons.map(x => x.outcome).filter(Boolean))).map(o => ({ value: `outcome:${o}`, label: `Every ${o} reason so far` })), ...reasons.map(x => ({ value: x.code, label: `${x.code} ${x.text}` }))].filter(o => !(r.clear || []).includes(o.value))} />;
    if (open === 'decision') return <TermPicker placeholder="Decision" onClose={done} onPick={v => { done(); setRow(ri, { decision: v }); }}
      options={Array.from(new Set(['Approve', ...reasons.map(x => x.outcome).filter(Boolean)])).map(o => ({ value: o, label: o }))} />;
    if (open === 'result') return <TermPicker placeholder="Choose result" onClose={done} onCreate={onAddTerm} onPick={p => addResult(p, ri)}
      options={[...outputs.map(o => o.name).filter((_, oi) => noResult(r.outputs?.[oi])), ...terms.map(t => t.path).filter(p => !outputs.some(o => o.name === p) && !inputs.some(c => c.name === p))].map(p => { const a = alsoSetBy?.(p); return { value: p, label: a ? `${label(p)} · also set by ${a.names.join(', ')}` : label(p) }; })} />;
    if (open === 'reason') return <TermPicker placeholder="Choose reason" emptyText="No reasons yet (Data, tab Reasons)" onClose={done} onPick={code => { done(); setRow(ri, { reasons: Array.from(new Set([...own, code])) }); }}
      options={reasons.filter(x => !own.includes(x.code)).map(x => ({ value: x.code, label: `${x.code} ${x.text}` }))} />;
    return null;
  };

  return (
    <div className="bg-white border border-[#e0e0e0]"><Locked>
      {first && gone.after(null).map(removed)}
      {shown.map(ri => { const r = rules[ri]; if (!r) return null;
        const seq: string[] = r.seq || [];
        const conds = inputs.map((c, ci) => ({ c, ci, cell: r.inputs?.[ci] })).filter(x => !isAny(x.cell))
          .sort((a, b) => { const x = seq.indexOf(a.c.name), y = seq.indexOf(b.c.name); return (x < 0 ? -1 : x) - (y < 0 ? -1 : y) || a.ci - b.ci; });
        const groups: any[] = r.or || [];
        const join = r.match === 'any' ? 'or' : 'and';
        const open = adding?.ri === ri ? adding.to : null;
        const nothing = noConditions(r);
        const otherwise = nothing && (ri === rules.length - 1 || (r.inputs || []).some((c: any) => parseCellExpression(c).operator === 'ELSE'));
        const twin = twins.get(ri); const n = ri + 1;
        const orGroup = !nothing && join === 'and';
        // what the line gives, each with its own way to take it off
        const gives: { key: string; node: React.ReactNode }[] = [
          ...outputs.flatMap((o, oi) => {
            const t = term(o.name); const cell = r.outputs?.[oi];
            if (noResult(cell) && !shownOut.has(`${r.id}:${o.name}`)) return [];
            const kind = resultKind(cell, o.type); const also = alsoSetBy?.(o.name);
            return [{ key: `o${oi}`, node: <>
              <Chip title={also ? `Also set by ${also.names.join(', ')} · the later step wins (${also.wins})` : undefined}
                className={also ? '!border-[#f1c21b]' : ''}>{label(o.name)}</Chip><span>=</span>
              <LeaveBox className={`${plain} text-right ${kind === 'unknown' ? '!text-[#da1e28] !border-[#da1e28]' : kind === 'word' ? 'underline' : ''}`} value={resultText(cell)} aria-label={`${label(o.name)} result`}
                title={kind === 'unknown' ? 'No data with this name: put text in quotes, or pick from the list' : kind === 'word' ? 'The value of this data' : kind === 'text' ? 'Text' : undefined}
                onDone={v => setCell(ri, 'outputs', oi, toResult(v))} />
              {t?.unit && <span className="text-[#525252]">{t.unit}</span>}
              <button type="button" data-edit aria-label={`Do not set ${label(o.name)} on this line`} className={X}
                onClick={() => { setShownOut(x => { const s = new Set(x); s.delete(`${r.id}:${o.name}`); return s; }); setCell(ri, 'outputs', oi, null); }}>×</button></> }];
          }),
          ...(r.reasons || []).map((code: string) => ({ key: `r${code}`, node: <><span>add reason</span>
            <Chip className="!inline-block !h-auto min-h-8 py-1 leading-5 whitespace-normal break-words max-w-[520px]"><span className="font-mono text-[13px] mr-1.5">{code}</span>{reasonText(code)}</Chip>
            <button type="button" aria-label={`Remove reason ${code}`} className={X} onClick={() => setRow(ri, { reasons: (r.reasons || []).filter((x: string) => x !== code) })}>×</button></> })),
          ...(r.clear || []).map((c: string) => ({ key: `c${c}`, node: <><span>clear</span>
            <Chip>{/^all$/i.test(c) ? 'all reasons so far' : /^outcome:/i.test(c) ? `every ${c.slice(8)} reason so far` : <><span className="font-mono text-[13px] mr-1.5">{c}</span>{reasonText(c)}</>}</Chip>
            <button type="button" data-edit aria-label={`Do not clear ${c}`} className={X} onClick={() => setRow(ri, { clear: (r.clear || []).filter((x: string) => x !== c) })}>×</button></> })),
          ...(r.decision ? [{ key: 'd', node: <><span>set decision</span><Chip>{r.decision}</Chip>
            <button type="button" data-edit aria-label="Do not set the decision" className={X} onClick={() => setRow(ri, { decision: undefined })}>×</button></> }] : []),
        ];
        return (
          <Fragment key={r.id || ri}>
          <div data-line={ri} data-row={n} role="group" aria-label={`Line ${n}`} className={`group flex items-start gap-3 pl-3 pr-1 py-1 border-b border-[#e0e0e0] last:border-b-0 text-[15px] text-[#161616] leading-8 outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2 ${hit.has(ri) ? 'shadow-[inset_3px_0_0_#0f62fe]' : ''}`}>
            <span className="min-w-6 shrink-0 text-right text-[13px] text-[#6f6f6f] tabular-nums" title={hit.has(ri) ? 'Used by the open case' : undefined}>{n}{hit.has(ri) && <span className="sr-only">, used by the open case</span>}</span>
            {twin !== undefined && <span className="st st-attn shrink-0 text-[12px]" data-status="fail" title="This line has the same conditions as an earlier one"><span aria-hidden className="st-mark" />Same as line {twin + 1}</span>}
            <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-1.5">
              <span>{otherwise ? 'Otherwise' : nothing ? 'Always' : 'If'}</span>
              {conds.length > 1 && modeToggle(r.match, m => setRow(ri, { match: m === 'any' ? 'any' : undefined }))}
              {conds.map(({ c, ci, cell }, k) => (
                <span key={ci} className="inline-flex flex-wrap items-center gap-x-1.5">{k > 0 && <span>{join}</span>}{condEditor(`m${ci}`, c.name, cell, v => setCell(ri, 'inputs', ci, v), ri)}</span>
              ))}
              {(r.more || []).map((m: any, k: number) => (
                <span key={`x${k}`} className="inline-flex flex-wrap items-center gap-x-1.5"><span>{join}</span>{condEditor(`x${k}`, m.name, m.cell, v => setRow(ri, { more: v === '-' ? (r.more || []).filter((_: any, j: number) => j !== k) : (r.more || []).map((x: any, j: number) => (j === k ? { ...x, cell: v } : x)) }), ri)}</span>
              ))}
              {open === 'and' ? picker(ri, 'and', []) : nothing && <button type="button" data-edit className={word} onClick={() => addTo(ri, 'and')}>Add condition</button>}
              {groups.map((g, gi) => {
                const cells = Object.entries(g.when || {});
                return (
                  <span key={gi} className="inline-flex flex-wrap items-center gap-x-1.5 pl-2 border-l-2 border-[#8d8d8d]">
                    <span className="font-semibold">or</span>
                    {cells.length > 1 && modeToggle(g.match, m => { const or = [...groups]; or[gi] = { ...g, match: m === 'any' ? 'any' : undefined }; setRow(ri, { or }); })}
                    {cells.map(([name, cell], k) => <span key={name} className="inline-flex flex-wrap items-center gap-x-1.5">{k > 0 && <span>{g.match === 'any' ? 'or' : 'and'}</span>}{condEditor(`g${gi}${name}`, name, cell, v => setOrCell(ri, gi, name, v), ri)}</span>)}
                    {open === gi && picker(ri, gi, cells.map(([c]) => c))}
                  </span>
                );
              })}
              {open === 'or' && picker(ri, 'or', [])}
              <span className="mx-1">then</span>
              {gives.map((g, k) => <span key={g.key} className="inline-flex flex-wrap items-center gap-x-1.5"><span className={part}>{g.node}</span>{k < gives.length - 1 && <span className="-ml-1.5">,</span>}</span>)}
              {pickers(ri, r, open) || (!gives.length && <>
                <button type="button" data-edit className={word} onClick={() => addTo(ri, 'result')}>Add result</button>
                <button type="button" data-edit className={word} onClick={() => addTo(ri, 'reason')}>Add reason</button></>)}
            </div>
            {changed.has(ri) && <span className={`shrink-0 text-[13px] ${changed.get(ri) === 'New' ? 'text-[#198038]' : 'text-[#0043ce]'}`}>{changed.get(ri)}</span>}
            {!readOnly && <MenuButton label={`Change line ${n}`} keepFocus
              className="h-8 w-8 shrink-0 flex items-center justify-center text-[#161616] hover:bg-[#e8e8e8] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100"
              items={[
                { label: conds.length ? `Add condition (${join})` : 'Add condition', onClick: () => addTo(ri, 'and') },
                { label: 'Add "or" group', onClick: () => addTo(ri, 'or'), hidden: !orGroup },
                ...groups.map((g, gi) => ({ label: `Add to "or" group${groups.length > 1 ? ` ${gi + 1}` : ''}`, onClick: () => addTo(ri, gi) })),
                { label: 'Add result', onClick: () => addTo(ri, 'result') }, { label: 'Add reason', onClick: () => addTo(ri, 'reason') },
                { label: 'Clear reasons', onClick: () => addTo(ri, 'clear') }, { label: 'Set decision', onClick: () => addTo(ri, 'decision'), hidden: !!r.decision },
                { label: 'Duplicate line', onClick: () => onCopyLine(ri) }, { label: 'Remove line', onClick: () => onRemoveLine(ri), danger: true },
              ]} />}
          </div>
          {!!r.id && gone.after(r.id).map(removed)}
          </Fragment>
        );
      })}
      {gone.orphans(rules).map(removed)}
    </Locked></div>
  );
}

const problemOf = (op: string, text: string, n: Names) => { const r = readArg(op, text, n); return 'problem' in r ? r.problem : ''; };
/** A value or a result is read when it is left: "max loan × 2" half typed is not a result yet, and the 1 of 18,000 is no
 *  value. Text that can't be read stays in the box, marked with the reason, and is not saved; Escape puts the old one back. */
function LeaveBox({ value, onDone, wrong, className, title, ...rest }: { value: string; onDone: (v: string) => void; /** why this text can't be used; '' when it can */ wrong?: (v: string) => string; plain?: boolean; className?: string; title?: string; 'aria-label': string }) {
  const [draft, setDraft] = useState<string | null>(null); const [left, setLeft] = useState(false);
  // half typed is not wrong yet; what is stored and can't be read is
  const bad = wrong ? (draft === null ? (value ? wrong(value) : '') : left ? wrong(draft) : '') : '';
  return <><FmtInput {...rest} raw title={bad || title} aria-invalid={!!bad || undefined} className={`${className || ''} ${bad ? '!text-[#da1e28] !border-[#da1e28]' : ''}`} value={draft ?? value} onChange={v => { setDraft(v); setLeft(false); }}
    onBlur={() => { const d = draft; if (d === null) return; if (d !== value && wrong?.(d)) { setLeft(true); return; } setDraft(null); if (d !== value) onDone(d); }}
    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } if (e.key === 'Escape' && draft !== null) { e.preventDefault(); e.stopPropagation(); setDraft(null); } }} />
    {bad && draft !== null && <span role="status" className="text-[13px] text-[#da1e28]">{bad}. Not saved</span>}</>;
}
