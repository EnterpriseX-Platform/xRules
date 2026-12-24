'use client';
// A decision table as a table: one row per line, conditions on the left, results after the heavy rule. It keeps no copy of
// the definition: every edit takes the whole one it was given, changes one thing and hands all of it back (tableDef.ts),
// so what this view does not show (run for each, which line wins, "or" groups) is saved as it was.
import { Fragment, useMemo, useRef, useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Modal, TableBox } from '@/components/pipeline/ui';
import { Select } from '@/components/ui/Select';
import { SelectBox, type useSelection } from '@/components/ui/frame';
import { toastRemoved } from '@/lib/listRemove';
import { valueCode, valueLabel } from '@/lib/terms';
import { cellArgs, cellShort, cellWrong, compareText, COMPARISONS, exactOf, holdsCodes, kindOf, pickedText, readCond, toRead, type Cond, type Names, type Problem } from './cellText';
import { EditText, FIELD } from './EditText';
import { anyDated, DATE_TITLES } from './lineDates';
import { lineWords, type LineWords } from './lineWords';
import { threeDigits } from './plainValue';
import { MenuButton } from './MenuButton';
import { Locked, useReadOnly } from './ReadOnly';
import { addColumn, alsoWhen, closesAt, colName, removeColumn, restoreColumn, setCell, setColumn, setCond, setLine, type Line, type Side, type TableDef } from './tableDef';
import { ValueCombo } from './ValueCombo';

const TYPES = [['string', 'Text'], ['number', 'Number'], ['boolean', 'Yes or no'], ['date', 'Date']];
const SEL_W = 40, NO_W = 48;

/** What is known about a word when a condition on it is read: its values with their labels, and the words of the project. */
export const namesFor = (values: string[], w: LineWords): Names => ({ show: valueLabel, read: v => valueCode(v, values.length ? values : undefined), exact: exactOf(values, valueLabel), has: w.has, toPaths: w.toPaths });

export function TableDesigner({ definition, onChange, shown, label = (k: string) => k, words, reasons = [], valuesOf, changed, hit, sel, onColumn, onCopyLine, onRemoveLines, onDates }: {
  definition: TableDef; onChange: (next: TableDef) => void; /** the lines of this page, by index; none = all */ shown?: number[];
  label?: (k: string) => string; words?: LineWords; reasons?: { code: string; text: string }[]; valuesOf?: (name: string) => string[];
  changed?: Map<number, 'New' | 'Changed'>; /** lines the open case used */ hit?: Set<number>; sel?: ReturnType<typeof useSelection<string>>;
  onColumn?: (side: Side, ci: number) => void; onCopyLine?: (ri: number) => void; onRemoveLines?: (at: number[]) => void; onDates?: (ri: number) => void;
}) {
  const readOnly = useReadOnly(); const w = useMemo(() => words || lineWords([]), [words]);
  // Undo and a cell being left run later: they work on the definition as it is then
  const latest = useRef(definition); latest.current = definition; const latestChange = useRef(onChange); latestChange.current = onChange;
  const inputs = definition.inputs || [], outputs = definition.outputs || [], rules: Line[] = definition.rules || [];
  const at = shown || rules.map((_, i) => i);
  // columns for what only some lines have: read here, changed among the sentences
  const some = (f: (r: Line) => any) => rules.some(f);
  const hasOr = some(r => alsoWhen(r, inputs, () => '')), hasWhy = some(r => (r.reasons || []).length || (r.clear || []).length || r.decision), hasState = !!changed && changed.size > 0, hasDays = anyDated(rules);
  // what is known about a word, looked up once for all its cells
  const known = new Map<string, Names>();
  const names = (n: string): Names => { let k = known.get(n); if (!k) { const vs = valuesOf?.(n) || []; k = { ...namesFor(vs, w), kind: kindOf(inputs.find(c => colName(c) === n)?.type) }; known.set(n, k); } return k; };
  const text = (cell: any, n: string, upTo?: any) => w.cellWords(cellShort(cell, names(n), upTo));
  const closes = (r: Line | undefined, ci: number) => { const end = r ? closesAt(r, inputs[ci], r.inputs?.[ci]) : -1; return end < 0 ? undefined : r!.more![end].cell; };
  const cellOf = (r: Line | undefined, ci: number) => text(r?.inputs?.[ci], colName(inputs[ci]), closes(r, ci));
  const read = (ri: number, ci: number, t: string): Cond | Problem => {
    const n = colName(inputs[ci]); const got = readCond(t, { ...names(n), codes: holdsCodes(rules.map(r => r.inputs?.[ci]), valuesOf?.(n)) });
    return 'upTo' in got && got.upTo && rules[ri]?.match === 'any' ? { problem: 'A range of dates needs a line where every condition must hold' } : got;
  };
  const resultOf = (v: any) => w.resultText(v);
  /** As wide as its longest text, between 112 and 160px; the rest is read in the cell. */
  const width = (texts: string[], name: string) => Math.min(160, Math.max(112, 24 + 8 * Math.max(name.length, ...texts.map(t => t.length), 0)));
  const widths = useMemo(() => ({ inputs: inputs.map((c, i) => width(at.map(ri => cellOf(rules[ri], i)), label(colName(c)))), outputs: outputs.map((c, i) => width(at.map(ri => resultOf(rules[ri]?.outputs?.[i])), label(colName(c)))) }), [definition, shown, label, w]); // eslint-disable-line react-hooks/exhaustive-deps
  const say = (r: Line) => alsoWhen(r, inputs, (n, c) => `${label(n)} ${text(c, n)}`);
  const why = (r: Line) => [...(r.reasons || []).map(c => `${c} ${reasons.find(x => x.code === c)?.text || ''}`.trim()), ...(r.clear || []).map(c => `clear ${/^all$/i.test(c) ? 'all reasons so far' : /^outcome:/i.test(c) ? `every ${c.slice(8)} reason so far` : c}`), ...(r.decision ? [`set outcome ${r.decision}`] : [])].join('; ');
  const removeCol = (side: Side, ci: number) => {
    const r = removeColumn(latest.current, side, ci); (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50);
    onChange(r.def); toastRemoved(`Removed column ${label(colName(r.gone.column))}`, async () => latestChange.current(restoreColumn(latest.current, r.gone)));
  };

  const all = at.map(String); const allOn = !!sel && all.length > 0 && all.every(i => sel.has(i));
  const left = (px: number): React.CSSProperties => ({ left: px }); const lead = readOnly || !sel ? 0 : SEL_W;
  const pin = 'sticky z-[1] bg-inherit';
  const head = (c: any, side: Side, ci: number) => {
    const name = label(colName(c)); const first = side === 'inputs' && ci === 0; const px = widths[side][ci];
    return (
      <th key={side + ci} scope="col" title={colName(c)} className={`group/col text-left !px-2 ${side === 'outputs' && ci === 0 ? 'border-l-2 border-[#8d8d8d]' : ''}`} style={{ minWidth: px, width: px, ...(first ? { left: lead + NO_W, zIndex: 3 } : {}) }}>
        <span className="block truncate" style={{ maxWidth: Math.max(px, 160) }}><span className="sr-only">{side === 'inputs' ? 'If ' : 'Then '}</span>{name}</span>
        {!readOnly && <MenuButton label={`Change column ${name}`} className="absolute right-0 top-1 h-8 w-8 flex items-center justify-center bg-[#f4f4f4] hover:bg-[#e0e0e0] opacity-0 group-hover/col:opacity-100 focus:opacity-100 aria-expanded:opacity-100"
          items={[{ label: 'Change field or type', onClick: () => onColumn?.(side, ci), hidden: !onColumn }, { label: 'Remove column', onClick: () => removeCol(side, ci), danger: true }]} />}
      </th>
    );
  };
  const plainHead = (name: string, minWidth: number) => <th scope="col" className="text-left !px-2 whitespace-nowrap" style={{ minWidth }}>{name}</th>;
  return (
    <TableBox label="Lines" className="bg-white border border-[#e0e0e0]">
      <Locked>
        <table className="w-full text-[14px] tabular-nums" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
          <thead><tr className="">
            {lead > 0 && sel && <th className="!px-3" style={{ left: 0, zIndex: 3, width: SEL_W, minWidth: SEL_W }}><SelectBox checked={allOn} onChange={() => sel.setAll(all, !allOn)} label="Select every line shown" /></th>}
            <th scope="col" className="text-right !px-2" style={{ left: lead, zIndex: 3, width: NO_W, minWidth: NO_W }}><span aria-hidden>#</span><span className="sr-only">Line</span></th>
            {inputs.map((c, i) => head(c, 'inputs', i))}
            {hasOr && plainHead('Also when', 180)}
            {outputs.map((c, i) => head(c, 'outputs', i))}
            {hasWhy && plainHead('Reasons', 180)}
            {hasDays && DATE_TITLES.map(t => <Fragment key={t}>{plainHead(t, 96)}</Fragment>)}
            {hasState && plainHead('Change', 80)}
            {plainHead('Note', 140)}
            {!readOnly && <th className="!px-0" style={{ right: 0, zIndex: 3, width: 40, minWidth: 40 }}><span className="sr-only">Actions</span></th>}
          </tr></thead>
          <tbody>{at.map(ri => { const r = rules[ri]; if (!r) return null; const n = ri + 1; const used = hit?.has(ri);
            const td = 'h-10 p-0 border-b border-[#e0e0e0]';
            return (
              <tr key={r.id || ri} data-row={n} className="group bg-white outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2">
                {lead > 0 && sel && <td className={`${td} ${pin} !px-3`} style={left(0)}><SelectBox checked={sel.has(String(ri))} onChange={() => sel.toggle(String(ri))} label={`Select line ${n}`} /></td>}
                <td className={`${td} ${pin} !px-2 text-right ${used ? '!bg-[#d0e2ff] font-semibold text-[#0043ce]' : 'text-[#525252]'}`} style={left(lead)} title={used ? 'Used by the open case' : undefined}>{n}{used && <span className="sr-only">, used by the open case</span>}</td>
                {inputs.map((c, ci) => <td key={ci} className={`${td} ${ci === 0 ? pin : ''}`} style={ci === 0 ? left(lead + NO_W) : undefined}>
                  <CondCell text={cellOf(r, ci)} name={`${label(colName(c))}, line ${n}`} values={valuesOf?.(colName(c)) || []} names={names(colName(c))} wrong={cellWrong(r.inputs?.[ci], names(colName(c)), closes(r, ci))}
                    read={t => read(ri, ci, t)} onDone={x => latestChange.current(setCond(latest.current, ri, ci, x.cell, x.upTo))} /></td>)}
                {hasOr && <td className={`${td} !px-2 text-[#525252]`}><span className="block truncate max-w-[260px]" title={say(r)}>{say(r)}</span></td>}
                {outputs.map((c, ci) => { const v = r.outputs?.[ci]; const odd = w.resultKind(v, c?.type) === 'unknown' && !!words;
                  return <td key={ci} className={`${td} ${ci === 0 ? 'border-l-2 border-l-[#8d8d8d]' : ''}`}>
                    <EditText value={resultOf(v)} aria-label={`${label(colName(c))}, line ${n}`} title={odd ? 'No data with this name: put text in quotes, or type the name of the data' : resultOf(v) || undefined}
                      className={`${FIELD} !h-10 ${odd ? '!text-[#da1e28]' : ''}`} onDone={t => onChange(setCell(latest.current, ri, 'outputs', ci, w.toResult(t)))} /></td>; })}
                {hasWhy && <td className={`${td} !px-2`}><span className="block truncate max-w-[260px]" title={why(r)}>{why(r)}</span></td>}
                {hasDays && [r.validFrom, r.validTo].map((d, i) => <td key={`d${i}`} className={`${td} !px-2 whitespace-nowrap`}>{d || ''}</td>)}
                {hasState && <td className={`${td} !px-2 text-[13px] ${changed!.get(ri) === 'New' ? 'text-[#198038]' : 'text-[#0043ce]'}`}>{changed!.get(ri) || ''}</td>}
                <td className={td}><EditText value={r.annotation || ''} aria-label={`Note, line ${n}`} title={r.annotation || undefined} className={`${FIELD} !h-10`} onDone={t => onChange(setLine(latest.current, ri, { annotation: t }))} /></td>
                {!readOnly && <td className={`${td} ${pin}`} style={{ right: 0 }}><MenuButton label={`Change line ${n}`} className="h-10 w-10 flex items-center justify-center hover:bg-[#d1d1d1] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 aria-expanded:opacity-100"
                  items={[{ label: 'Duplicate line', onClick: () => onCopyLine?.(ri), hidden: !onCopyLine }, { label: 'Dates', onClick: () => onDates?.(ri), hidden: !onDates }, { label: 'Remove line', onClick: () => onRemoveLines?.([ri]), hidden: !onRemoveLines, danger: true }]} /></td>}
              </tr>
            ); })}</tbody>
        </table>
      </Locked>
    </TableBox>
  );
}

type Opt = { group: string; label: string; next: () => string; /** picking it is the whole answer */ whole: boolean };
/** A condition as text. Typing ">=30" is enough; the list under it offers the word's values and the comparisons. Text that
 *  can't be read stays in the cell, marked with the reason, and is not saved; Escape puts the saved condition back. */
function CondCell({ text, name, values, names, wrong, read, onDone }: { text: string; /** what is wrong with the condition as it is stored */ wrong: string; name: string; values: string[]; names: Names; read: (text: string) => Cond | Problem; onDone: (x: Cond) => void }) {
  const [q, setText] = useState<string | null>(null); const typed = useRef<string | null>(null); const [bad, setBad] = useState(''); const setQ = (t: string | null) => { typed.current = t; setText(t); setBad(''); };
  const [rect, setRect] = useState<DOMRect | null>(null); const [hi, setHi] = useState(-1);
  const box = useRef<HTMLInputElement>(null); const list = useRef<HTMLDivElement>(null); const id = useMemo(() => `cc${Math.random().toString(36).slice(2)}`, []);
  const now = q ?? text; const open = !!rect;
  const place = () => { if (box.current) setRect(box.current.getBoundingClientRect()); };
  useEffect(() => { if (!open) return; const move = (e: Event) => { if (!list.current?.contains(e.target as Node)) place(); };
    window.addEventListener('scroll', move, true); window.addEventListener('resize', move); return () => { window.removeEventListener('scroll', move, true); window.removeEventListener('resize', move); }; }, [open]);
  // only what comes after the last comma is looked up, so "Gold, Si" still offers Silver
  // a value picked is kept as that value: "Not employed" is no "not", and "Bangkok, Thailand" no list
  const whole = !!names.exact?.has(now.trim()); const cut = whole || !!threeDigits(now) ? 0 : now.lastIndexOf(',') + 1; const part = now.slice(cut).trim().toLowerCase(); const typing = q !== null && !!part && now !== 'not ';
  const nameOf = (v: string) => (names.exact?.get(valueLabel(v)) === v ? valueLabel(v) : v); const both = q !== null && !whole ? threeDigits(now) : null; const args = open ? cellArgs(now, names) : ['', ''] as [string, string];
  const options: Opt[] = !open ? [] : [
    ...(both ? [{ group: 'Read as', label: `One number, ${now.trim()}`, next: () => both.join(''), whole: true }, { group: 'Read as', label: `Any of ${both.join(', ')}`, next: () => both.join(', '), whole: true }] : []),
    ...values.filter(v => (!cut || !`${v}${valueLabel(v)}`.includes(',')) && (!typing || valueLabel(v).toLowerCase().includes(part) || v.toLowerCase().includes(part))).slice(0, 40).map(v => ({ group: 'Values', label: valueLabel(v), next: () => pickedText(now, nameOf(v), names, cut), whole: true })),
    ...COMPARISONS.filter(c => !typing || c.label.includes(part)).map(c => ({ group: 'Comparisons', label: c.label, next: () => compareText(c, args[0], args[1], names), whole: ['is any value', 'is empty', 'has a value', 'else'].includes(c.label) || (args[0] !== '' && !/between|up to|any of|none of/.test(c.label)) })),
  ];
  const close = () => { setRect(null); setHi(-1); };
  const save = (t: string | null) => {
    close(); if (!toRead(t, text, wrong)) { setQ(null); return; }
    const got = read(t); if ('problem' in got) { setQ(t); setBad(got.problem); if (document.activeElement === box.current) place(); return; } setQ(null); onDone(got);
  };
  const pick = (o: Opt) => { const t = o.next(); if (o.whole) { save(t); box.current?.blur(); return; }
    // the comparison is there, its value is not: the caret waits where it goes
    setQ(t); setHi(-1); requestAnimationFrame(() => { const el = box.current; if (!el) return; el.focus(); const gap = t.search(/\s(to|under)\b/); const end = /^\s*(not |over )?\s*(to)/.test(t) && gap >= 0 ? gap : t.length; el.setSelectionRange(end, end); }); };
  return (
    <>
      <input ref={box} value={now} title={bad || (q === null && wrong ? `${text}: ${wrong}` : text) || undefined} placeholder="any" aria-label={name} aria-invalid={!!bad || (q === null && !!wrong) || undefined} aria-describedby={bad ? `${id}-why` : undefined} role="combobox" aria-expanded={open} aria-controls={open ? id : undefined} aria-autocomplete="list" aria-activedescendant={hi >= 0 ? `${id}-${hi}` : undefined} autoComplete="off"
        className={`${FIELD} !h-10 truncate placeholder:text-[#8d8d8d] ${bad ? '!outline !outline-2 !outline-[#da1e28] -outline-offset-2' : q === null && wrong ? '!text-[#da1e28]' : ''}`}
        onFocus={e => { place(); const el = e.currentTarget; requestAnimationFrame(() => { if (document.activeElement === el && el.selectionStart === el.selectionEnd) el.select(); }); }}
        onChange={e => { setQ(e.target.value); setHi(-1); place(); }} onBlur={() => save(typed.current)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!open) { place(); return; } const k = Math.max(0, Math.min(options.length - 1, hi + (e.key === 'ArrowDown' ? 1 : -1))); setHi(k); requestAnimationFrame(() => document.getElementById(`${id}-${k}`)?.scrollIntoView({ block: 'nearest' })); }
          else if (e.key === 'Enter') { e.preventDefault(); if (hi >= 0 && options[hi]) pick(options[hi]); else save(typed.current); }
          else if (e.key === 'Escape' && (open || q !== null)) { e.preventDefault(); e.stopPropagation(); setQ(null); close(); }
        }} />
      {bad && <span id={`${id}-why`} role="status" className="sr-only">{bad}. Not saved</span>}
      {rect && bad && createPortal(<div aria-hidden className="fixed z-[1001] w-max max-w-[320px] px-3 py-1.5 bg-[#fff1f1] border border-[#ffb3b8] rounded text-[13px] text-[#161616]" style={{ left: Math.min(rect.left, window.innerWidth - 328), bottom: window.innerHeight - rect.top }}>{bad}. Not saved</div>, document.body)}
      {rect && options.length > 0 && createPortal(
        <div ref={list} id={id} role="listbox" aria-label={name} className="pop fixed z-[1000] w-[260px] overflow-y-auto bg-white py-1 text-[14px] text-[#161616]"
          style={{ left: Math.min(rect.left, window.innerWidth - 268), maxHeight: 280, ...(window.innerHeight - rect.bottom > 290 || rect.top < 290 ? { top: rect.bottom } : { bottom: window.innerHeight - rect.top }) }}>
          {options.map((o, i) => <div key={`${o.group}${o.label}`}>
            {o.group !== options[i - 1]?.group && <div role="presentation" className="px-3 pt-2 pb-1 text-[12px] text-[#525252]">{o.group}</div>}
            <div id={`${id}-${i}`} role="option" aria-selected={i === hi} onMouseEnter={() => setHi(i)} onMouseDown={e => { e.preventDefault(); if (e.button === 0) pick(o); }} className={`px-3 py-1.5 leading-5 cursor-pointer ${i === hi ? 'bg-[#e8e8e8]' : ''}`}>{o.label}</div></div>)}
        </div>, document.body)}
    </>
  );
}

/** The field and type of a column, for a new one (`ci` null) and for one that is there. */
export function ColumnForm({ def, side, ci, schema, label, terms, onSave, onClose, ask }: {
  def: TableDef; side: Side; ci: number | null; schema?: any; label: (p: string) => string; terms: { path: string; type: string }[]; onSave: (d: TableDef) => void; onClose: () => void;
  /** draws the request to IT for a name that is no data yet */ ask?: (name: string, onDone: (path: string) => void, onClose: () => void) => React.ReactNode;
}) {
  const [asking, setAsking] = useState(false);
  const col = ci === null ? null : (def[side] || [])[ci];
  const [name, setName] = useState(col ? colName(col) : ''); const [type, setType] = useState<string>(col?.type || 'string'); const [err, setErr] = useState('');
  const paths = Array.from(new Set([...Object.keys(schema?.properties || {}), ...terms.map(t => t.path)]));
  const byWord = new Map<string, string>(); paths.forEach(p => { const l = label(p); if (!byWord.has(l)) byWord.set(l, p); });
  const pick = (v: string) => { const p = byWord.get(v) || v.trim(); setName(p); setErr(''); const t = schema?.properties?.[p]?.type || terms.find(x => x.path === p)?.type; if (t && p !== colName(col)) setType(t === 'money' || t === 'integer' ? 'number' : TYPES.some(x => x[0] === t) ? t : 'string'); };
  const save = () => {
    const n = name.trim(); if (!n) { setErr('Choose a field'); return; }
    if ((def[side] || []).some((c, i) => i !== ci && colName(c) === n)) { setErr(`${label(n)} is already a column`); return; }
    const base = ci === null ? addColumn(def, side, n) : def; const next = setColumn(base, side, ci ?? (base[side] || []).length - 1, { name: n, type });
    if (next) { onSave(next); onClose(); }
  };
  // a column read from data nobody sends yet: ask for it here and go on with the column
  const unknown = !!ask && side === 'inputs' && !!name.trim() && !paths.includes(name.trim());
  if (asking && ask) return <>{ask(name.trim(), path => { setName(path); setAsking(false); }, () => setAsking(false))}</>;
  const what = side === 'inputs' ? 'condition' : 'result'; const cap = 'block text-[12px] text-[#525252] mb-1.5';
  return (
    <Modal title={col ? `Change column ${label(colName(col))}` : `Add ${what}`} submitLabel={col ? 'Save' : 'Add'} onClose={onClose} onSubmit={save} error={err || null}>
      <div><label htmlFor="col-field" className={cap}>Field</label><ValueCombo id="col-field" block value={label(name) || name} values={Array.from(byWord.keys())} placeholder="Choose or type a field" onChange={pick} className="input w-full" />
        {unknown && <button type="button" className="mt-1 h-8 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setAsking(true)}>Ask IT for this data</button>}</div>
      <div><span className={cap}>Type</span><Select aria-label="Type" value={type} onChange={e => setType(e.target.value)}>{!TYPES.some(t => t[0] === type) && <option value={type}>{type}</option>}{TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></div>
    </Modal>
  );
}
