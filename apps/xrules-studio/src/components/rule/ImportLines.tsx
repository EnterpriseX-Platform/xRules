'use client';
// Lines brought into a decision table from Excel: a file, or rows pasted from it. Used by both views of the table.
import { useState } from 'react';
import { DropZone, Modal, Notice } from '@/components/pipeline/ui';
import { readTable } from '@/lib/termImport';
import type { Term } from '@/lib/terms';
import { colName, type TableDef } from './tableDef';
import type { Names } from './cellText';
import { kindIn, linesFromSheet, sheetLines } from './tableSheet';

export function ImportLines({ def, onDone, label, terms, toPaths, names, onAddTerm, onClose }: {
  def: TableDef; onDone: (d: TableDef, mode: 'replace' | 'add') => void; label: (p: string) => string; terms: Term[]; toPaths: (v: string) => string; names?: (path: string) => Names; onAddTerm?: (name: string, type?: string) => Promise<string | null>; onClose: () => void;
}) {
  const [err, setErr] = useState(''); const [pasted, setPasted] = useState(''); const [making, setMaking] = useState(false);
  // columns that name no word yet: offered to create before the lines are read
  const [unknown, setUnknown] = useState<{ src: any[][] | string; mode: 'replace' | 'add'; names: string[] } | null>(null);
  // conditions nobody can read: said before the lines come in
  const [unread, setUnread] = useState<{ def: TableDef; mode: 'replace' | 'add'; cells: string[] } | null>(null);
  const n = (def.rules || []).length;
  // a file is only read here: the same two buttons as for pasted lines say what happens with it
  const [file, setFile] = useState<{ name: string; sheet: any[][] } | null>(null); const lines = file ? sheetLines(file.sheet).length : 0;
  const open = async (f: File) => { setUnknown(null); setUnread(null); try { const sheet = await readTable(f); if (!sheetLines(sheet).length) throw new Error(`${f.name} has no lines under its first row`); setFile({ name: f.name, sheet }); setErr(''); } catch (e: any) { setFile(null); setErr(String(e?.message || e)); } };
  const src = file ? file.sheet : pasted; const ready = !!file || !!pasted.trim(); const what = file ? `${lines.toLocaleString()} line${lines === 1 ? '' : 's'}` : '';
  const run = async (src: any[][] | string, mode: 'replace' | 'add', made: Record<string, string> = {}, leaveOut = false, kinds: Record<string, string> = {}) => {
    try {
      setUnread(null);
      const r = linesFromSheet(def, typeof src === 'string' ? await readTable(src) : src, mode, { label, terms, toPaths, names, made, kinds, leaveOut }); setErr('');
      if (r.unknown) { setUnknown({ src, mode, names: r.unknown }); return; }
      setUnknown(null); if (r.unread) { setUnread({ def: r.def!, mode, cells: r.unread }); return; }
      onDone(r.def!, mode); onClose();
    } catch (e: any) { setErr(String(e?.message || e)); }
  };
  const make = async () => {
    if (!unknown || !onAddTerm) return; setMaking(true); const made: Record<string, string> = {}, kinds: Record<string, string> = {};
    try { const sheet = typeof unknown.src === 'string' ? await readTable(unknown.src) : unknown.src; for (const x of unknown.names) { kinds[x] = kindIn(sheet, x); const p = await onAddTerm(x, kinds[x]); if (p) made[x] = p; } await run(unknown.src, unknown.mode, made, true, kinds); }
    catch (e: any) { setErr(String(e?.message || e)); } finally { setMaking(false); }
  };
  const btn = 'h-9 px-3.5 rounded text-[13px] text-white disabled:bg-[#c6c6c6]';
  return (
    <Modal title="Import lines from Excel" wide onClose={onClose} error={err || null}>
      <DropZone accept=".xlsx,.csv" label="Drop a file with the same columns as Export Excel, or click to choose" onFile={open} />
      {file ? <div className="flex items-center gap-3 min-h-10 text-[14px]"><span role="status" className="flex-1 min-w-0 break-words">{file.name}, {what}</span><button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setFile(null); setUnknown(null); setUnread(null); }}>Take the file out</button></div>
      : <textarea aria-label="Or paste lines copied from Excel, first row naming the columns" placeholder={`Or paste lines copied from Excel, first row: No.\t${[...(def.inputs || []), ...(def.outputs || [])].map(c => label(colName(c))).join('\t')}\tReasons`} value={pasted} onChange={e => { setPasted(e.target.value); setUnknown(null); setUnread(null); }}
        className="w-full h-40 px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[13px] font-mono outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />}
      <div className="flex flex-wrap gap-2"><button type="button" disabled={!ready} className={`${btn} bg-[#0f62fe]`} onClick={() => run(src, 'add')}>{n ? `Add to the ${n.toLocaleString()} line${n === 1 ? '' : 's'}` : 'Add the lines'}</button>
        {n > 0 && <button type="button" disabled={!ready} className={`${btn} !text-[#161616] border border-[#c6c6c6] bg-white hover:bg-[#f4f4f4]`} onClick={() => run(src, 'replace')}>Replace {n === 1 ? 'the line' : `all ${n.toLocaleString()} lines`}</button>}</div>
      {unknown && <Notice kind="warning"><div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 min-w-[240px]">No data named {unknown.names.map(x => `"${x}"`).join(', ')}</span>
        {onAddTerm && <button type="button" disabled={making} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]" onClick={make}>{making ? 'Adding' : `Add ${unknown.names.length === 1 ? 'it' : `all ${unknown.names.length}`}`}</button>}
        <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => run(unknown.src, unknown.mode, {}, true)}>Leave them out</button></div></Notice>}
      {unread && <Notice kind="warning"><div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[240px]"><p>{unread.cells.length === 1 ? 'One condition cannot be read' : `${unread.cells.length.toLocaleString()} conditions cannot be read`} and would match only that exact text</p>
          <ul className="mt-1 text-[13px]">{unread.cells.slice(0, 5).map(x => <li key={x} className="break-words">{x}</li>)}{unread.cells.length > 5 && <li>and {(unread.cells.length - 5).toLocaleString()} more</li>}</ul></div>
        <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { onDone(unread.def, unread.mode); onClose(); }}>Bring the lines in anyway</button></div></Notice>}
    </Modal>
  );
}
