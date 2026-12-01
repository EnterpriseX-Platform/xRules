'use client';
// A calculation line that is a table: Points table (characteristic → bands → points, added up), Lookup table
// (conditions → results, first or best match, Otherwise) or Grid (row bands × column bands → value).
// Cells are typed in plain words ("12 to 13", "under 96", "Female, Male", "any") and read back on leaving the cell.
// With the Try-with values given, the line each value takes is marked and its worked value is shown on hover.
import { Fragment, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ValueCombo } from './ValueCombo';
import { DropZone } from '@/components/pipeline/ui';
import { readTable } from '@/lib/termImport';
import { useLocalRemove, RemovedRow } from '@/lib/listRemove';
import { condText, evalTable, isAnyCond, parseCond, parseVal, rid, tableFromRows, tableProblems, valText, type Cond, type GridTable, type LookupTable, type PointsTable, type RuleTable, type Val } from '@/lib/ruleTables';

type Word = { path: string; term: string };
const box = 'h-8 w-full min-w-[120px] bg-[#f4f4f4] border-b border-[#8d8d8d] px-2 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
const th = 'text-left font-semibold px-2 h-9 text-[13px] text-[#161616] whitespace-nowrap';
const link = 'h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] inline-flex items-center gap-1';
const hitBg = 'bg-[#edf5ff]';
export const KIND_NAME: Record<RuleTable['kind'], string> = { points: 'Points table', lookup: 'Lookup table', grid: 'Grid', split: 'Split' };

/** A cell typed in words; shown in words again once it is read. Text that can't be read stays, marked. */
function CondCell({ value, onChange, label, readOnly }: { value: Cond | undefined; onChange: (c: Cond) => void; label: string; readOnly?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = isAnyCond(value) ? 'any' : condText(value);
  if (readOnly) return <span className="tabular-nums">{shown}</span>;
  const bad = draft !== null && parseCond(draft) === null;
  return <input aria-label={label} aria-invalid={bad || undefined} value={draft ?? shown} placeholder="any" onFocus={e => { setDraft(shown === 'any' ? '' : shown); setTimeout(() => e.target.select(), 0); }}
    onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(null); } }}
    onBlur={() => { if (draft === null) return; const c = parseCond(draft); setDraft(null); if (c) onChange(c); }}
    className={`${box} ${bad ? 'border-[#da1e28] border-b-2' : ''}`} />;
}
function ValCell({ value, onChange, label, readOnly, numeric }: { value: Val | undefined; onChange: (v: Val) => void; label: string; readOnly?: boolean; numeric?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (readOnly) return <span className="tabular-nums">{valText(value ?? null)}</span>;
  return <input aria-label={label} value={draft ?? valText(value ?? null)} onFocus={e => { setDraft(valText(value ?? null)); setTimeout(() => e.target.select(), 0); }}
    onChange={e => setDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setDraft(null); }}
    onBlur={() => { if (draft === null) return; const v = parseVal(draft); setDraft(null); onChange(numeric && typeof v !== 'number' ? (v === null ? 0 : v) : v); }}
    className={`${box} text-right tabular-nums`} />;
}
function WordPick({ value, words, onChange, label, readOnly }: { value: string; words: Word[]; onChange: (p: string) => void; label: (p: string) => string; readOnly?: boolean }) {
  if (readOnly) return <span>{value ? label(value) : '—'}</span>;
  return <ValueCombo className={`${box} !text-[#0f62fe] min-w-[160px]`} value={value ? label(value) : ''} placeholder="Choose data" values={words.map(w => w.term)} ariaLabel="Data"
    onChange={t => { const w = words.find(x => x.term === t) || words.find(x => x.path === t) || words.find(x => x.term.toLowerCase() === t.toLowerCase()); onChange(w ? w.path : t.trim()); }} />;
}
const Remove = ({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) => (
  <button type="button" tabIndex={-1} aria-label={label} disabled={disabled} onClick={onClick} className="h-8 w-8 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8] disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>
);

export function TableLine({ table, name, label, words = [], get, onChange, readOnly, onBackToFormula }: {
  table: RuleTable; name: string; label: (p: string) => string; words?: Word[];
  /** reads a Try-with value; undefined: no values given yet */ get?: (w: string) => any;
  onChange?: (t: RuleTable) => void; readOnly?: boolean; onBackToFormula?: () => void;
}) {
  const ro = readOnly || !onChange;
  const set = (t: RuleTable) => onChange?.(t);
  const [importing, setImporting] = useState(false);
  const [pasted, setPasted] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  // read view first: only the data rows in a tight grid; a click opens the table for changes
  const [editing, setEditing] = useState(false);
  const [all, setAll] = useState(false);
  const gone = useLocalRemove<any>(x => x.id);
  const given = get && (() => { try { return evalTable(table as any, get, name); } catch { return null; } })();
  const show = (w: string) => { const v = get?.(w); return v === undefined || v === null || v === '' ? 'empty' : String(v); };
  const problems = tableProblems(table as any, w => label(w) || w);
  const wordOf = (title: string) => { const t = String(title).trim(); const w = words.find(x => x.term.toLowerCase() === t.toLowerCase() || x.path === t); return w ? w.path : t; };
  const doImport = async (src: File | string) => {
    try { setImportError(null); const rows = await readTable(src); if (!rows.length) throw new Error('No rows found'); set(tableFromRows(table.kind, rows, name, wordOf, table)); setImporting(false); setPasted(''); }
    catch (e: any) { setImportError(String(e?.message || e)); }
  };
  const hint = table.kind === 'points' ? 'Characteristic · Value · Points · Reason' : table.kind === 'lookup' ? `${(table.inputs || []).map(w => label(w) || 'Condition').join(' · ')} · ${((table.outputs || []).length ? table.outputs! : [name]).map(label).join(' · ')}` : 'first row: row data / column data, then the column bands; each next row: a row band, then its values';

  let body: React.ReactNode;
  if (table.kind === 'points') {
    const t = table as PointsTable;
    const setAttr = (i: number, a: Partial<PointsTable['attrs'][number]>) => set({ ...t, attrs: t.attrs.map((x, k) => (k === i ? { ...x, ...a } : x)) });
    const ensure = (xs: any[]) => xs.map(x => (x.id ? x : { ...x, id: rid() }));
    body = (
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-[14px]"><span className="text-[#525252]">Starting points</span>
          <span className="w-[100px]"><ValCell numeric readOnly={ro} label="Starting points" value={t.base ?? 0} onChange={v => set({ ...t, base: Number(v) || 0 })} /></span></div>
        <table className="w-full max-w-[760px] text-[14px] bg-white border border-[#e0e0e0]">
          <thead><tr className="bg-[#e0e0e0]"><th className={th}>Characteristic</th><th className={th}>Value</th><th className={`${th} text-right`}>Points</th><th className={th}>Reason</th>{!ro && <th className="w-8" />}</tr></thead>
          <tbody>
            {gone.after(null).map(g => <tr key={g.key}><td colSpan={5} className="p-0"><RemovedRow text={g.text} onUndo={() => set({ ...t, attrs: gone.restore(t.attrs, g.key) })} /></td></tr>)}
            {t.attrs.map((a, i) => {
              const bins = a.bins || []; const hit = given?.hit.bins?.[i];
              return (
                <Fragment key={a.id || i}>
                  {bins.map((b, j) => (
                    <Fragment key={b.id || j}>
                      <tr className={`border-t border-[#e0e0e0] ${get && hit === j ? hitBg : ''}`} title={get && hit === j ? `${label(a.word)} = ${show(a.word)} takes this line: ${b.points} points` : undefined}>
                        <td className="px-2 py-1 align-top w-[220px]">{j === 0 && <span className="flex items-center gap-1"><WordPick readOnly={ro} value={a.word} words={words} label={label} onChange={p => setAttr(i, { word: p })} />
                          {!ro && <Remove label={`Remove characteristic ${label(a.word)}`} onClick={() => set({ ...t, attrs: gone.remove(ensure(t.attrs), i, `${label(a.word) || 'Characteristic'} · ${bins.length} values`) })} />}</span>}</td>
                        <td className="px-2 py-1"><CondCell readOnly={ro} label={`${label(a.word)} value ${j + 1}`} value={b.when} onChange={c => setAttr(i, { bins: bins.map((x, k) => (k === j ? { ...x, when: c } : x)) })} /></td>
                        <td className="px-2 py-1 w-[110px]"><ValCell numeric readOnly={ro} label={`Points ${j + 1}`} value={b.points} onChange={v => setAttr(i, { bins: bins.map((x, k) => (k === j ? { ...x, points: Number(v) || 0 } : x)) })} /></td>
                        <td className="px-2 py-1"><ValCell readOnly={ro} label={`Reason ${j + 1}`} value={b.reason ?? null} onChange={v => setAttr(i, { bins: bins.map((x, k) => (k === j ? { ...x, reason: v === null ? undefined : String(v) } : x)) })} /></td>
                        {!ro && <td><Remove label={`Remove value ${j + 1}`} disabled={bins.length === 1} onClick={() => setAttr(i, { bins: gone.remove(ensure(bins), j, `${label(a.word)} ${condText(b.when)} → ${b.points}`) })} /></td>}
                      </tr>
                      {gone.after(b.id || '').map(g => <tr key={g.key}><td colSpan={5} className="p-0"><RemovedRow text={g.text} onUndo={() => setAttr(i, { bins: gone.restore(bins, g.key) })} /></td></tr>)}
                    </Fragment>
                  ))}
                  {!ro && <tr><td /><td colSpan={4}><button type="button" className={link} onClick={() => setAttr(i, { bins: [...bins, { id: rid(), when: {}, points: 0 }] })}><Plus className="h-4 w-4" /> Add value</button></td></tr>}
                  {gone.after(a.id || '').map(g => <tr key={g.key}><td colSpan={5} className="p-0"><RemovedRow text={g.text} onUndo={() => set({ ...t, attrs: gone.restore(t.attrs, g.key) })} /></td></tr>)}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {!ro && <button type="button" className={link} onClick={() => set({ ...t, attrs: [...t.attrs, { id: rid(), word: '', bins: [{ id: rid(), when: {}, points: 0 }] }] })}><Plus className="h-4 w-4" /> Add characteristic</button>}
      </div>
    );
  } else if (table.kind === 'lookup') {
    const t = table as LookupTable; const outs = t.outputs && t.outputs.length ? t.outputs : [name];
    const rows = t.rows || []; const n = t.inputs.length + outs.length + 1;
    const setRows = (rs: LookupTable['rows']) => set({ ...t, rows: rs });
    const setRow = (i: number, p: Partial<LookupTable['rows'][number]>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
    const ensure = (xs: any[]) => xs.map(x => (x.id ? x : { ...x, id: rid() }));
    const rowText = (r: LookupTable['rows'][number]) => `${r.when.map(condText).join(' · ')} → ${r.then.map(v => valText(v)).join(' · ')}`;
    const hitRow = given?.hit.row; const hitOther = !!given?.hit.otherwise;
    const worked = (i: number | 'otherwise') => get ? `${t.inputs.map(w => `${label(w)} = ${show(w)}`).join(', ')} ${i === 'otherwise' ? 'meet no line: Otherwise' : `take line ${i + 1}`}` : undefined;
    body = (
      <div className="space-y-2">
        {!ro && <div className="flex items-center gap-1 text-[14px]">
          {(['first', 'best'] as const).map(p => <button key={p} type="button" aria-pressed={(t.policy || 'first') === p} onClick={() => set({ ...t, policy: p })}
            className={`h-8 px-3 border ${(t.policy || 'first') === p ? 'bg-[#161616] text-white border-[#161616]' : 'border-[#8d8d8d] text-[#161616] hover:bg-[#e8e8e8]'}`}>{p === 'first' ? 'First line that matches' : 'Line that matches most closely'}</button>)}
        </div>}
        <div className="overflow-x-auto"><table className="text-[14px] bg-white border border-[#e0e0e0]">
          <thead><tr className="bg-[#e0e0e0]">
            {t.inputs.map((w, j) => <th key={`i${j}`} className={th}><span className="flex items-center gap-1"><WordPick readOnly={ro} value={w} words={words} label={label} onChange={p => set({ ...t, inputs: t.inputs.map((x, k) => (k === j ? p : x)) })} />
              {!ro && t.inputs.length > 1 && <Remove label={`Remove column ${label(w)}`} onClick={() => set({ ...t, inputs: t.inputs.filter((_, k) => k !== j), rows: rows.map(r => ({ ...r, when: r.when.filter((_, k) => k !== j) })) })} />}</span></th>)}
            {outs.map((o, j) => <th key={`o${j}`} className={`${th} border-l-2 border-[#8d8d8d]`}><span className="flex items-center gap-1">{j === 0 || ro ? label(o) : <input aria-label={`Result ${j + 1} name`} className={box} defaultValue={o} onBlur={e => { const v = e.target.value.trim(); if (v && v !== o) set({ ...t, outputs: outs.map((x, k) => (k === j ? v : x)) }); }} />}
              {!ro && j > 0 && <Remove label={`Remove result ${o}`} onClick={() => set({ ...t, outputs: outs.filter((_, k) => k !== j), rows: rows.map(r => ({ ...r, then: r.then.filter((_, k) => k !== j) })), otherwise: (t.otherwise || []).filter((_, k) => k !== j) })} />}</span></th>)}
            {!ro && <th className="w-8" />}
          </tr></thead>
          <tbody>
            {gone.after(null).map(g => <tr key={g.key}><td colSpan={n} className="p-0"><RemovedRow text={g.text} onUndo={() => setRows(gone.restore(rows, g.key))} /></td></tr>)}
            {rows.map((r, i) => (
              <Fragment key={r.id || i}>
                <tr className={`border-t border-[#e0e0e0] ${get && hitRow === i ? hitBg : ''}`} title={get && hitRow === i ? worked(i) : undefined}>
                  {t.inputs.map((w, j) => <td key={j} className="px-2 py-1"><CondCell readOnly={ro} label={`Line ${i + 1} ${label(w)}`} value={r.when[j]} onChange={c => setRow(i, { when: t.inputs.map((_, k) => (k === j ? c : r.when[k] || {})) })} /></td>)}
                  {outs.map((o, j) => <td key={`o${j}`} className="px-2 py-1 border-l-2 border-[#e0e0e0]"><ValCell readOnly={ro} label={`Line ${i + 1} ${label(o)}`} value={r.then[j]} onChange={v => setRow(i, { then: outs.map((_, k) => (k === j ? v : r.then[k] ?? null)) })} /></td>)}
                  {!ro && <td><Remove label={`Remove line ${i + 1}`} disabled={rows.length === 1} onClick={() => setRows(gone.remove(ensure(rows), i, rowText(r)))} /></td>}
                </tr>
                {gone.after(r.id || '').map(g => <tr key={g.key}><td colSpan={n} className="p-0"><RemovedRow text={g.text} onUndo={() => setRows(gone.restore(rows, g.key))} /></td></tr>)}
              </Fragment>
            ))}
            <tr className={`border-t-2 border-[#8d8d8d] ${get && hitOther ? hitBg : ''}`} title={get && hitOther ? worked('otherwise') : undefined}>
              <td colSpan={t.inputs.length} className="px-2 py-1 text-[#525252]">Otherwise</td>
              {outs.map((o, j) => <td key={j} className="px-2 py-1 border-l-2 border-[#e0e0e0]"><ValCell readOnly={ro} label={`Otherwise ${label(o)}`} value={t.otherwise?.[j] ?? null} onChange={v => set({ ...t, otherwise: outs.map((_, k) => (k === j ? v : t.otherwise?.[k] ?? null)) })} /></td>)}
              {!ro && <td />}
            </tr>
          </tbody>
        </table></div>
        {!ro && <div className="flex flex-wrap gap-1">
          <button type="button" className={link} onClick={() => setRows([...rows, { id: rid(), when: t.inputs.map(() => ({})), then: outs.map(() => null) }])}><Plus className="h-4 w-4" /> Add line</button>
          <button type="button" className={link} onClick={() => set({ ...t, inputs: [...t.inputs, ''], rows: rows.map(r => ({ ...r, when: [...r.when, {}] })) })}><Plus className="h-4 w-4" /> Add condition column</button>
          <button type="button" className={link} onClick={() => set({ ...t, outputs: [...outs, `${name}_${outs.length + 1}`], rows: rows.map(r => ({ ...r, then: [...r.then, null] })), otherwise: [...(t.otherwise || outs.map(() => null)), null] })}><Plus className="h-4 w-4" /> Add result column</button>
        </div>}
      </div>
    );
  } else {
    const t = table as GridTable;
    const items = (t.rows || []).map((c, i) => ({ id: (t as any).rowIds?.[i] || `g${i}`, cond: c, vals: t.values?.[i] || [] }));
    const fromItems = (xs: typeof items) => set({ ...t, rows: xs.map(x => x.cond), values: xs.map(x => x.vals), rowIds: xs.map(x => x.id) } as any);
    const ensure = () => items.map((x, i) => ({ ...x, id: (t as any).rowIds?.[i] || rid() }));
    const n = t.cols.length + 2;
    const hr = given?.hit.row, hc = given?.hit.col; const both = hr !== undefined && hc !== undefined && !given?.hit.otherwise;
    body = (
      <div className="space-y-2">
        <div className="overflow-x-auto"><table className="text-[14px] bg-white border border-[#e0e0e0]">
          <thead>
            <tr className="bg-[#e0e0e0]"><th className={th}><span className="flex items-center gap-1 text-[#525252]">Rows <WordPick readOnly={ro} value={t.row} words={words} label={label} onChange={p => set({ ...t, row: p })} /></span></th>
              <th colSpan={t.cols.length} className={th}><span className="flex items-center gap-1 text-[#525252]">Columns <WordPick readOnly={ro} value={t.col} words={words} label={label} onChange={p => set({ ...t, col: p })} /></span></th>{!ro && <th className="w-8" />}</tr>
            <tr className="bg-[#f4f4f4]"><th className={th} />
              {t.cols.map((c, j) => <th key={j} className={`${th} ${get && hc === j ? hitBg : ''}`}><span className="flex items-center gap-1"><CondCell readOnly={ro} label={`Column ${j + 1}`} value={c} onChange={x => set({ ...t, cols: t.cols.map((y, k) => (k === j ? x : y)) })} />
                {!ro && t.cols.length > 1 && <Remove label={`Remove column ${j + 1}`} onClick={() => set({ ...t, cols: t.cols.filter((_, k) => k !== j), values: t.values.map(r => r.filter((_, k) => k !== j)) })} />}</span></th>)}
              {!ro && <th />}</tr>
          </thead>
          <tbody>
            {gone.after(null).map(g => <tr key={g.key}><td colSpan={n} className="p-0"><RemovedRow text={g.text} onUndo={() => fromItems(gone.restore(items, g.key))} /></td></tr>)}
            {items.map((r, i) => (
              <Fragment key={r.id}>
                <tr className="border-t border-[#e0e0e0]">
                  <td className={`px-2 py-1 bg-[#f4f4f4] ${get && hr === i ? hitBg : ''}`}><CondCell readOnly={ro} label={`Row ${i + 1}`} value={r.cond} onChange={c => fromItems(items.map((x, k) => (k === i ? { ...x, cond: c } : x)))} /></td>
                  {t.cols.map((_, j) => <td key={j} className={`px-2 py-1 ${get && both && hr === i && hc === j ? `${hitBg} outline outline-2 outline-[#0f62fe] -outline-offset-2` : ''}`}
                    title={get && both && hr === i && hc === j ? `${label(t.row)} = ${show(t.row)}, ${label(t.col)} = ${show(t.col)} take this cell` : undefined}>
                    <ValCell readOnly={ro} label={`Row ${i + 1} column ${j + 1}`} value={r.vals[j]} onChange={v => fromItems(items.map((x, k) => (k === i ? { ...x, vals: t.cols.map((_, c) => (c === j ? v : x.vals[c] ?? null)) } : x)))} /></td>)}
                  {!ro && <td><Remove label={`Remove row ${i + 1}`} disabled={items.length === 1} onClick={() => { const xs = ensure(); const rest = gone.remove(xs, i, `${condText(r.cond)} → ${r.vals.map(v => valText(v)).join(' · ')}`); fromItems(rest); }} /></td>}
                </tr>
                {gone.after(r.id).map(g => <tr key={g.key}><td colSpan={n} className="p-0"><RemovedRow text={g.text} onUndo={() => fromItems(gone.restore(items, g.key))} /></td></tr>)}
              </Fragment>
            ))}
            <tr className={`border-t-2 border-[#8d8d8d] ${get && given?.hit.otherwise ? hitBg : ''}`}><td className="px-2 py-1 text-[#525252]">Otherwise</td>
              <td colSpan={t.cols.length} className="px-2 py-1 max-w-[160px]"><ValCell readOnly={ro} label="Otherwise" value={t.otherwise ?? null} onChange={v => set({ ...t, otherwise: v })} /></td>{!ro && <td />}</tr>
          </tbody>
        </table></div>
        {!ro && <div className="flex flex-wrap gap-1">
          <button type="button" className={link} onClick={() => fromItems([...ensure(), { id: rid(), cond: {}, vals: t.cols.map(() => null) }])}><Plus className="h-4 w-4" /> Add row</button>
          <button type="button" className={link} onClick={() => set({ ...t, cols: [...t.cols, {}], values: t.values.map(r => [...r, null]) })}><Plus className="h-4 w-4" /> Add column</button>
        </div>}
      </div>
    );
  }

  if ((ro || !editing) && table.kind !== 'split' as any) {
    const head: string[] = []; const rows: { cells: string[]; hit?: boolean }[] = []; const num: boolean[] = [];
    if (table.kind === 'points') {
      const t = table as PointsTable; head.push('Characteristic', 'Value', 'Points'); num.push(false, false, true);
      if (t.base) rows.push({ cells: ['Starting points', '', valText(t.base)] });
      t.attrs.forEach((a, i) => (a.bins || []).forEach((b, j) => rows.push({ cells: [j === 0 ? label(a.word) : '', condText(b.when), valText(b.points) + (b.reason ? ` · ${b.reason}` : '')], hit: !!get && given?.hit.bins?.[i] === j })));
    } else if (table.kind === 'lookup') {
      const t = table as LookupTable; const outs = t.outputs && t.outputs.length ? t.outputs : [name];
      head.push(...t.inputs.map(label), ...outs.map(label)); num.push(...t.inputs.map(() => false), ...outs.map(() => true));
      (t.rows || []).forEach((r, i) => rows.push({ cells: [...t.inputs.map((_, j) => (isAnyCond(r.when[j]) ? 'any' : condText(r.when[j]))), ...outs.map((_, j) => valText(r.then[j] ?? null))], hit: !!get && given?.hit.row === i }));
      if ((t.otherwise || []).some(v => v !== null && v !== undefined)) rows.push({ cells: ['Otherwise', ...t.inputs.slice(1).map(() => ''), ...outs.map((_, j) => valText(t.otherwise?.[j] ?? null))], hit: !!get && !!given?.hit.otherwise });
    } else {
      const t = table as GridTable; head.push(`${label(t.row)} \\ ${label(t.col)}`, ...t.cols.map(condText)); num.push(false, ...t.cols.map(() => true));
      (t.rows || []).forEach((c, i) => rows.push({ cells: [condText(c), ...t.cols.map((_, j) => valText(t.values?.[i]?.[j] ?? null))], hit: !!get && given?.hit.row === i }));
      if (t.otherwise !== null && t.otherwise !== undefined) rows.push({ cells: ['Otherwise', valText(t.otherwise)] });
    }
    const shown = all || rows.length <= 8 ? rows : rows.slice(0, 8);
    const td = 'px-2 h-6 whitespace-nowrap';
    return (
      <div data-table-kind={table.kind} className="space-y-0.5">
        <table onClick={ro ? undefined : () => setEditing(true)} title={ro ? undefined : 'Click to change the table'}
          className={`text-[13px] leading-6 bg-white border border-[#e0e0e0] ${ro ? '' : 'cursor-pointer hover:outline hover:outline-1 hover:outline-[#0f62fe]'}`}>
          <thead><tr className="bg-[#e0e0e0]">{head.map((h, i) => <th key={i} className={`${td} font-semibold ${num[i] ? 'text-right' : 'text-left'}`}>{h}</th>)}</tr></thead>
          <tbody>{shown.map((r, i) => <tr key={i} className={`border-t border-[#e0e0e0] ${r.hit ? hitBg : ''}`}>{r.cells.map((c, j) => <td key={j} className={`${td} tabular-nums ${num[j] ? 'text-right' : ''} ${c === 'any' || c === 'Otherwise' ? 'text-[#6f6f6f]' : ''}`}>{c}</td>)}</tr>)}</tbody>
        </table>
        {rows.length > 8 && <button type="button" className="h-6 px-2 text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setAll(!all)}>{all ? 'Show fewer rows' : `Show all ${rows.length} rows`}</button>}
        {problems.length > 0 && <div className="text-[13px] text-[#8e6a00]">{problems.join(' · ')}</div>}
      </div>
    );
  }
  return (
    <div className="space-y-1" data-table-kind={table.kind}>
      {!ro && <div className="flex gap-1"><button type="button" className={link} onClick={() => setEditing(false)}>Done</button>{onBackToFormula && <button type="button" className={link} onClick={onBackToFormula}>Back to the formula</button>}</div>}
      {body}
      {problems.length > 0 && <ul className="text-[14px] text-[#8e6a00] space-y-0.5">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
      {get && given && <div className="text-[14px] text-[#525252]">With the Try-with values: <b className="font-semibold text-[#161616] tabular-nums">{label(name)} = {valText(given.value)}</b>{given.reasons?.length ? ` · ${given.reasons.join(', ')}` : ''}</div>}
      {!ro && <div className="-mt-2">
        <button type="button" className={link} onClick={() => setImporting(!importing)}>{importing ? 'Close paste' : 'Paste from Excel'}</button>
        {importing && <div className="space-y-2 mt-1 max-w-[760px]">
          <DropZone accept=".xlsx,.csv" label="Drop an Excel file, or click to choose" onFile={f => doImport(f)} />
          <textarea aria-label="Rows copied from Excel" placeholder={`Or paste rows copied from Excel: ${hint}`} value={pasted} onChange={e => setPasted(e.target.value)}
            className="w-full h-28 px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[13px] font-mono outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />
          <button type="button" disabled={!pasted.trim()} className="h-10 px-4 text-[14px] bg-[#0f62fe] text-white disabled:bg-[#c6c6c6]" onClick={() => doImport(pasted)}>Replace the table</button>
          {importError && <div role="alert" className="text-[14px] text-[#da1e28]">Couldn&apos;t read the rows: {importError}</div>}
        </div>}
      </div>}
    </div>
  );
}
