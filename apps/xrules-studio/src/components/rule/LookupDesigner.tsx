'use client';
// Lookup: a table with one key column; the row whose key is the value sent is the result.
//   { primaryKey, columns: [{ name, type }], rows: [{ … }] }
import { useMemo, useRef, useState, useEffect } from 'react';
import { useSearchParams } from 'next/navigation';
import { DropZone, Modal, Notice, TableBox } from '@/components/pipeline/ui';
import { OverflowMenu } from '@/components/ui/frame';
import { Select } from '@/components/ui/Select';
import { toastRemoved } from '@/lib/listRemove';
import { readTable } from '@/lib/termImport';
import { EditText, FIELD } from './EditText';
import * as L from './lookupDef';
import { MenuButton } from './MenuButton';
import { Locked, useReadOnly } from './ReadOnly';
import { lineParam, PAGE, pageOf } from './tableDef';

const show = (v: any) => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const ownUndo = () => { (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50); };

export function LookupDesigner({ definition, onChange }: { definition: any; onChange: (next: any) => void }) {
  const readOnly = useReadOnly(); const sp = useSearchParams();
  const [def, setDef] = useState<L.LookupDef>(() => L.withStart(definition)); const latest = useRef(def);
  const change = (d: L.LookupDef) => { latest.current = d; setDef(d); onChange(d); };
  const cols = def.columns || [], rows = def.rows || [], pk = def.primaryKey || '';
  const [find, setFind] = useState(''); const [page, setPage] = useState(0); const [key, setKey] = useState('');
  const [column, setColumn] = useState<string | null>(null); const [importing, setImporting] = useState(false);
  const found = useMemo(() => L.findRows(rows, find), [rows, find]);
  const pages = Math.max(1, Math.ceil(found.length / PAGE)); const pg = Math.min(page, pages - 1); const shown = found.slice(pg * PAGE, pg * PAGE + PAGE);
  const kinds = useMemo(() => new Map(cols.map(c => [c.name, L.holds(def, c.name)])), [def]); // eslint-disable-line react-hooks/exhaustive-deps
  const twice = useMemo(() => L.repeatedKeys(def), [def]);
  const hit = key.trim() ? L.tryKey(def, key) : null;

  const reveal = (ri: number) => { setFind(''); setPage(Math.max(0, pageOf((latest.current.rows || []).map((_, i) => i), ri))); };
  const goRow = (ri: number) => { reveal(ri); setTimeout(() => { const el = document.querySelector<HTMLElement>(`[data-row="${ri + 1}"]`); el?.scrollIntoView({ block: 'center' }); el?.querySelector<HTMLElement>('input')?.focus({ preventScroll: true }); }, 60); };
  // ?line=120: its page is opened here, the page scrolls to it
  const asked = sp?.get('line'); useEffect(() => { const ri = lineParam(asked, (latest.current.rows || []).length); if (ri !== null) reveal(ri); }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps

  const addRow = () => { const d = L.addRow(latest.current); change(d); goRow(d.rows!.length - 1); };
  const addColumn = () => { const d = L.addColumn(latest.current); change(d); setColumn(d.columns![d.columns!.length - 1].name); };
  const removeRow = (ri: number) => { const row = rows[ri]; ownUndo(); change(L.removeRow(latest.current, ri)); toastRemoved(`Removed row ${ri + 1}${show(row[pk]) ? ` (${show(row[pk])})` : ''}`, async () => change(L.restoreRow(latest.current, ri, row))); };
  const removeColumn = (name: string) => { const r = L.removeColumn(latest.current, name); if (!r) return; ownUndo(); change(r.def); toastRemoved(`Removed column ${name}`, async () => change(L.restoreColumn(latest.current, r.gone))); };
  const td = 'h-10 p-0 border-b border-[#e0e0e0]'; const link = 'h-8 text-[#0f62fe] hover:underline';
  const box = 'h-10 px-3 text-[14px] bg-white outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
  // the key stays at the left while the other columns scroll
  const order = [...cols.filter(c => c.name === pk), ...cols.filter(c => c.name !== pk)];
  return (
    <div style={{ '--bar-h': '48px' } as React.CSSProperties}>
      <div className="sticky top-[var(--head-h,0px)] z-10 h-12 flex items-center gap-2 pl-1 pr-1 bg-white border border-[#e0e0e0]">
        <input type="search" value={find} onChange={e => { setFind(e.target.value); setPage(0); }} placeholder="Find rows" aria-label="Find rows" className={`${box} flex-1 min-w-[100px]`} />
        <span role="status" className="shrink-0 px-1 text-[13px] text-[#525252] tabular-nums whitespace-nowrap">{found.length === rows.length ? '' : `${found.length.toLocaleString()} of `}{rows.length.toLocaleString()} row{rows.length === 1 ? '' : 's'}</span>
        <span aria-hidden className="h-6 w-px bg-[#e0e0e0]" />
        <input type="search" value={key} onChange={e => setKey(e.target.value)} placeholder="Try a key" aria-label="Try a key" className={`${box} w-[160px] shrink`} />
        {!readOnly && <MenuButton label="Add" text="Add" keepFocus items={[{ label: 'Row', onClick: addRow }, { label: 'Column', onClick: addColumn }]} />}
        <OverflowMenu label="More for this lookup" items={[{ label: 'Import CSV, Excel or JSON', onClick: () => setImporting(true), hidden: readOnly }]} />
      </div>
      {(key.trim() || twice.length > 0) && <div className="flex flex-wrap items-center gap-x-6 px-4 min-h-8 py-1 bg-white border border-t-0 border-[#e0e0e0] text-[13px]">
        {key.trim() && <span role="status" className="min-w-0 break-words">{hit ? <><button type="button" className={link} onClick={() => goRow(hit.row)}>Row {hit.row + 1}</button>: {order.filter(c => c.name !== pk).map(c => `${c.name} = ${show(rows[hit.row][c.name]) || 'empty'}`).join(', ') || 'no other values'}{/^-?\d/.test(key.trim()) && <span className="text-[#525252]">, when the key is sent as {hit.as === 'number' ? 'a number' : 'text'}</span>}</> : <span className="text-[#da1e28]">No row has the key {key.trim()}, so the result is empty</span>}</span>}
        {twice.length > 0 && <span className="text-[#8e6a00]">{twice.length === 1 ? 'One row repeats an earlier key and is' : `${twice.length.toLocaleString()} rows repeat an earlier key and are`} never used: {twice.slice(0, 5).map((ri, i) => <span key={ri}>{i ? ', ' : ''}<button type="button" className={link} onClick={() => goRow(ri)}>row {ri + 1}</button></span>)}{twice.length > 5 ? ' and more' : ''}</span>}
      </div>}
      <TableBox label="Rows" className="bg-white border border-t-0 border-[#e0e0e0]"><Locked>
        <table className="w-full text-[14px] tabular-nums" style={{ borderCollapse: 'separate', borderSpacing: 0 }}>
          <thead><tr className="bg-[#e0e0e0]">
            <th scope="col" className="!px-2 text-right" style={{ left: 0, zIndex: 3, width: 56, minWidth: 56 }}><span aria-hidden>#</span><span className="sr-only">Row</span></th>
            {order.map(c => <th key={c.name} scope="col" title={c.name} className="group/col !px-2 text-left" style={{ minWidth: 140, ...(c.name === pk ? { left: 56, zIndex: 3 } : {}) }}>
              <span className="block truncate max-w-[240px]">{c.name}{c.name === pk && <span className="ml-2 font-normal text-[#525252]">Key</span>}</span>
              {!readOnly && <MenuButton label={`Change column ${c.name}`} className="absolute right-0 top-1 h-8 w-8 flex items-center justify-center bg-[#e0e0e0] hover:bg-[#d1d1d1] opacity-0 group-hover/col:opacity-100 focus:opacity-100 aria-expanded:opacity-100"
                items={[{ label: 'Change name or type', onClick: () => setColumn(c.name) }, { label: 'Use as the key', onClick: () => change({ ...latest.current, primaryKey: c.name }), hidden: c.name === pk }, { label: 'Remove column', onClick: () => removeColumn(c.name), hidden: c.name === pk, danger: true }]} />}</th>)}
            {!readOnly && <th className="!px-0" style={{ right: 0, zIndex: 3, width: 40, minWidth: 40 }}><span className="sr-only">Actions</span></th>}
          </tr></thead>
          <tbody>{shown.map(ri => { const r = rows[ri]; const used = hit?.row === ri; return (
            <tr key={ri} data-row={ri + 1} className="group bg-white">
              <td className={`${td} sticky z-[1] bg-inherit !px-2 text-right text-[#525252] ${used ? 'shadow-[inset_3px_0_0_#0f62fe]' : ''}`} style={{ left: 0 }}>{ri + 1}{used && <span className="sr-only">, the row this key gives</span>}</td>
              {order.map(c => { const kind = kinds.get(c.name)!; return <td key={c.name} className={`${td} ${c.name === pk ? 'sticky z-[1] bg-inherit font-semibold' : ''}`} style={c.name === pk ? { left: 56 } : undefined}>
                <EditText value={show(r[c.name])} title={show(r[c.name]) || undefined} aria-label={`${c.name}, row ${ri + 1}`} className={`${FIELD} !h-10 ${kind === 'number' ? 'text-right' : ''}`} ok={t => L.readCell(kind, t) !== undefined} onDone={t => change(L.setValue(latest.current, ri, c.name, L.readCell(kind, t)))} /></td>; })}
              {!readOnly && <td className={`${td} sticky z-[1] bg-inherit`} style={{ right: 0 }}><button type="button" aria-label={`Remove row ${ri + 1}`} title="Remove row" className="h-10 w-10 text-[18px] leading-none text-[#525252] hover:bg-[#d1d1d1] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100" onClick={() => removeRow(ri)}>×</button></td>}
            </tr>); })}</tbody>
        </table>
      </Locked></TableBox>
      {!shown.length && <div className="px-4 py-6 bg-white border border-t-0 border-[#e0e0e0] text-[14px]"><p className="m-0 mb-3">{rows.length ? 'No rows match' : 'No rows yet'}</p>
        {rows.length ? <button type="button" className="h-8 px-4 border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white" onClick={() => setFind('')}>Show all rows</button>
          : !readOnly && <div className="flex gap-2"><button type="button" className="h-8 px-4 border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white" onClick={addRow}>Add row</button><button type="button" className="h-8 px-4 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setImporting(true)}>Import</button></div>}</div>}
      {pages > 1 && <div className="flex items-center gap-3 px-4 h-10 bg-white border border-t-0 border-[#e0e0e0] text-[13px] text-[#525252] tabular-nums">
        <span className="flex-1">Showing {(pg * PAGE + 1).toLocaleString()}–{Math.min(found.length, pg * PAGE + PAGE).toLocaleString()} of {found.length.toLocaleString()}</span>
        <button type="button" disabled={pg === 0} className="h-8 px-3 text-[#0f62fe] disabled:text-[#c6c6c6] hover:bg-[#e8e8e8]" onClick={() => setPage(pg - 1)}>Previous</button><span>Page {pg + 1} of {pages}</span>
        <button type="button" disabled={pg >= pages - 1} className="h-8 px-3 text-[#0f62fe] disabled:text-[#c6c6c6] hover:bg-[#e8e8e8]" onClick={() => setPage(pg + 1)}>Next</button></div>}
      {column !== null && <ColumnForm def={def} name={column} onClose={() => setColumn(null)} onSave={d => { change(d); setColumn(null); }} />}
      {importing && <ImportRows def={def} onClose={() => setImporting(false)} onDone={d => { setPage(0); setFind(''); change(d); setImporting(false); }} />}
    </div>
  );
}

function ColumnForm({ def, name, onSave, onClose }: { def: L.LookupDef; name: string; onSave: (d: L.LookupDef) => void; onClose: () => void }) {
  const was = L.holds(def, name); const [to, setTo] = useState(name); const [type, setType] = useState(was); const [err, setErr] = useState('');
  const save = () => { const d = L.renameColumn(def, name, to); if (!d) { setErr(to.trim() ? `There is already a column ${to.trim()}` : 'A column needs a name'); return; } onSave(type === was ? d : L.typeColumn(d, to.trim(), type)); };
  const cap = 'block text-[12px] text-[#525252] mb-1.5';
  return (
    <Modal title={`Column ${name}`} onClose={onClose} onSubmit={save} error={err || null}>
      <div><label htmlFor="lk-name" className={cap}>Name</label><input id="lk-name" autoFocus className="input w-full" value={to} onFocus={e => e.currentTarget.select()} onChange={e => { setTo(e.target.value); setErr(''); }} /></div>
      <div><span className={cap}>Type</span><Select aria-label="Type" value={type} onChange={e => setType(e.target.value as typeof type)}><option value="string">Text</option><option value="number">Number</option><option value="boolean">Yes or no</option></Select></div>
    </Modal>
  );
}

/** Reads the file first and says what would change; nothing is replaced until that is accepted. */
function ImportRows({ def, onDone, onClose }: { def: L.LookupDef; onDone: (d: L.LookupDef) => void; onClose: () => void }) {
  const [err, setErr] = useState(''); const [next, setNext] = useState<{ file: string; def: L.LookupDef; diff: L.Diff } | null>(null);
  const read = async (f: File) => {
    setErr(''); setNext(null);
    try { const d = /\.json$/i.test(f.name) ? L.fromJson(def, await f.text()) : L.fromSheet(def, await readTable(f)); setNext({ file: f.name, def: d, diff: L.importDiff(def, d) }); }
    catch (e: any) { setErr(`${f.name}: ${e?.message || 'the file could not be read'}`); }
  };
  const lost = next ? (def.columns || []).filter(c => !next.def.columns!.some(x => x.name === c.name)).map(c => c.name) : [];
  const list = (title: string, keys: string[]) => keys.length > 0 && <details className="border-t border-[#e0e0e0]"><summary className="h-10 leading-10 cursor-pointer">{keys.length.toLocaleString()} {title}</summary>
    <div className="pb-3 max-h-[160px] overflow-y-auto text-[#525252] break-words">{keys.slice(0, 200).map(k => k || '(empty key)').join(', ')}{keys.length > 200 ? ` and ${(keys.length - 200).toLocaleString()} more` : ''}</div></details>;
  return (
    <Modal title="Import rows" wide onClose={onClose} onSubmit={() => next && onDone(next.def)} submitLabel="Replace the rows" submitDisabled={!next} danger={!!next && next.diff.removed.length > 0}>
      <DropZone accept=".csv,.tsv,.txt,.xlsx,.json" label="Drop a CSV, Excel or JSON file, or click to choose" onFile={read} />
      {err && <div role="alert"><Notice kind="error">{err}</Notice></div>}
      {next && <div role="status">
        <p className="m-0 mb-2">{next.file} has {next.def.rows!.length.toLocaleString()} row{next.def.rows!.length === 1 ? '' : 's'}. The key is {next.def.primaryKey}.</p>
        {lost.length > 0 && <div className="mb-2"><Notice kind="warning">The file does not have the column{lost.length === 1 ? '' : 's'} {lost.join(', ')}</Notice></div>}
        {list('added', next.diff.added)}{list('changed', next.diff.changed)}{list('removed', next.diff.removed)}
        <p className="m-0 pt-2 border-t border-[#e0e0e0] text-[#525252]">{next.diff.same.toLocaleString()} stay{next.diff.same === 1 ? 's' : ''} as {next.diff.same === 1 ? 'it is' : 'they are'}</p>
      </div>}
    </Modal>
  );
}
