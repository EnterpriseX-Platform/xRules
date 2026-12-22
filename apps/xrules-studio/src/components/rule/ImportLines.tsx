'use client';
// Lines brought into a decision table from Excel: a file, or rows pasted from it. Used by both views of the table.
import { useState } from 'react';
import { DropZone, Modal, Notice } from '@/components/pipeline/ui';
import { readTable } from '@/lib/termImport';
import type { Term } from '@/lib/terms';
import { colName, type TableDef } from './tableDef';
import { linesFromSheet } from './tableSheet';

export function ImportLines({ def, onDone, label, terms, toPaths, onAddTerm, onClose }: {
  def: TableDef; onDone: (d: TableDef) => void; label: (p: string) => string; terms: Term[]; toPaths: (v: string) => string; onAddTerm?: (name: string) => Promise<string | null>; onClose: () => void;
}) {
  const [err, setErr] = useState(''); const [pasted, setPasted] = useState(''); const [making, setMaking] = useState(false);
  // columns that name no word yet: offered to create before the lines are read
  const [unknown, setUnknown] = useState<{ src: File | string; mode: 'replace' | 'add'; names: string[] } | null>(null);
  const n = (def.rules || []).length;
  const run = async (src: File | string, mode: 'replace' | 'add', made: Record<string, string> = {}, leaveOut = false) => {
    try {
      const r = linesFromSheet(def, await readTable(src), mode, { label, terms, toPaths, made, leaveOut }); setErr('');
      if (r.unknown) { setUnknown({ src, mode, names: r.unknown }); return; }
      onDone(r.def!); onClose();
    } catch (e: any) { setErr(String(e?.message || e)); }
  };
  const make = async () => {
    if (!unknown || !onAddTerm) return; setMaking(true); const made: Record<string, string> = {};
    try { for (const x of unknown.names) { const p = await onAddTerm(x); if (p) made[x] = p; } await run(unknown.src, unknown.mode, made, true); }
    catch (e: any) { setErr(String(e?.message || e)); } finally { setMaking(false); }
  };
  const btn = 'h-10 px-4 text-[14px] text-white disabled:bg-[#c6c6c6]';
  return (
    <Modal title="Import lines from Excel" wide onClose={onClose} error={err || null}>
      <DropZone accept=".xlsx,.csv" label="Drop a file with the same columns as Export Excel, or click to choose" onFile={f => run(f, 'replace')} />
      <textarea aria-label="Or paste lines copied from Excel, first row naming the columns" placeholder={`Or paste lines copied from Excel, first row: No.\t${[...(def.inputs || []), ...(def.outputs || [])].map(c => label(colName(c))).join('\t')}\tReasons`} value={pasted} onChange={e => setPasted(e.target.value)}
        className="w-full h-40 px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[13px] font-mono outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />
      <div className="flex flex-wrap gap-px"><button type="button" disabled={!pasted.trim()} className={`${btn} bg-[#0f62fe]`} onClick={() => run(pasted, 'add')}>Add to the {n} line{n === 1 ? '' : 's'}</button>
        <button type="button" disabled={!pasted.trim()} className={`${btn} bg-[#393939]`} onClick={() => run(pasted, 'replace')}>Replace all lines</button></div>
      {unknown && <Notice kind="warning"><div className="flex flex-wrap items-center gap-2">
        <span className="flex-1 min-w-[240px]">No word for {unknown.names.map(x => `"${x}"`).join(', ')}</span>
        {onAddTerm && <button type="button" disabled={making} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]" onClick={make}>{making ? 'Creating' : `Create ${unknown.names.length === 1 ? 'the word' : `${unknown.names.length} words`}`}</button>}
        <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => run(unknown.src, unknown.mode, {}, true)}>Leave them out</button></div></Notice>}
    </Modal>
  );
}
