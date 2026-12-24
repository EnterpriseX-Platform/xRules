'use client';
// Lines brought into a decision table from Excel: a file, or rows pasted from it. Used by both views of the table.
import { useState } from 'react';
import { DropZone, Modal, Notice } from '@/components/pipeline/ui';
import { Segments } from '@/components/test/Segments';
import { readTable } from '@/lib/termImport';
import type { Term } from '@/lib/terms';
import { colName, type Side, type TableDef } from './tableDef';
import type { Names } from './cellText';
import { kindIn, linesFromSheet, newColumns, sheetLines } from './tableSheet';

export function ImportLines({ def, onDone, label, terms, toPaths, names, onAddTerm, onClose }: {
  def: TableDef; onDone: (d: TableDef, mode: 'replace' | 'add') => void; label: (p: string) => string; terms: Term[]; toPaths: (v: string) => string; names?: (path: string) => Names; onAddTerm?: (name: string, type?: string) => Promise<string | null>; onClose: () => void;
}) {
  const [err, setErr] = useState(''); const [pasted, setPasted] = useState(''); const [making, setMaking] = useState(false);
  // columns the table does not have yet: what each one is, is said before the lines are read
  const [fresh, setFresh] = useState<{ sheet: any[][]; mode: 'replace' | 'add'; cols: { title: string; side: Side | 'out'; known: boolean }[]; /** data created so far: a second try after an error does not create it again */ made: Record<string, string>; kinds: Record<string, string> } | null>(null);
  // conditions nobody can read: said before the lines come in
  const [unread, setUnread] = useState<{ def: TableDef; mode: 'replace' | 'add'; cells: string[] } | null>(null);
  const n = (def.rules || []).length;
  // a file is only read here: the same two buttons as for pasted lines say what happens with it
  const [file, setFile] = useState<{ name: string; sheet: any[][] } | null>(null); const lines = file ? sheetLines(file.sheet).length : 0;
  const open = async (f: File) => { setFresh(null); setUnread(null); try { const sheet = await readTable(f); if (!sheetLines(sheet).length) throw new Error(`${f.name} has no lines under its first row`); setFile({ name: f.name, sheet }); setErr(''); } catch (e: any) { setFile(null); setErr(String(e?.message || e)); } };
  const src = file ? file.sheet : pasted; const ready = !!file || !!pasted.trim(); const what = file ? `${lines.toLocaleString()} line${lines === 1 ? '' : 's'}` : '';
  const known = (h: string) => terms.some(t => t.path === h || t.term.toLowerCase() === h.toLowerCase());
  const bring = (sheet: any[][], mode: 'replace' | 'add', o: { made?: Record<string, string>; kinds?: Record<string, string>; sides?: Record<string, Side | 'out'> } = {}) => {
    const r = linesFromSheet(def, sheet, mode, { label, terms, toPaths, names, ...o, leaveOut: true });
    if (r.unread) { setFresh(null); setUnread({ def: r.def!, mode, cells: r.unread }); return; }
    onDone(r.def!, mode); onClose();
  };
  const run = async (src: any[][] | string, mode: 'replace' | 'add') => {
    try {
      setUnread(null); setFresh(null); const sheet = typeof src === 'string' ? await readTable(src) : src; setErr('');
      const cols = newColumns(def, sheet, label).map(c => ({ ...c, known: known(c.title), side: known(c.title) || onAddTerm ? c.side : 'out' as const }));
      if (cols.length) setFresh({ sheet, mode, cols, made: {}, kinds: {} }); else bring(sheet, mode);
    } catch (e: any) { setErr(String(e?.message || e)); }
  };
  const go = async () => {
    if (!fresh) return; setMaking(true); setErr(''); const { made, kinds } = fresh, sides: Record<string, Side | 'out'> = {};
    try {
      for (const c of fresh.cols) {
        sides[c.title] = c.side; if (c.known || c.side === 'out' || made[c.title] || !onAddTerm) continue;
        kinds[c.title] = kindIn(fresh.sheet, c.title, c.side); const p = await onAddTerm(c.title, kinds[c.title]); if (p) made[c.title] = p;
      }
      bring(fresh.sheet, fresh.mode, { made, kinds, sides });
    } catch (e: any) { setErr(String(e?.message || e)); } finally { setMaking(false); }
  };
  const btn = 'h-9 px-3.5 rounded text-[13px] text-white disabled:bg-[#c6c6c6]';
  return (
    <Modal title="Import lines from Excel" wide onClose={onClose} error={err || null}>
      <DropZone accept=".xlsx,.csv" label="Drop a file with the same columns as Export Excel, or click to choose" onFile={open} />
      {file ? <div className="flex items-center gap-3 min-h-10 text-[14px]"><span role="status" className="flex-1 min-w-0 break-words">{file.name}, {what}</span><button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setFile(null); setFresh(null); setUnread(null); }}>Take the file out</button></div>
      : <textarea aria-label="Or paste lines copied from Excel, first row naming the columns" placeholder={`Or paste lines copied from Excel, first row: No.\t${[...(def.inputs || []), ...(def.outputs || [])].map(c => label(colName(c))).join('\t')}\tReasons`} value={pasted} onChange={e => { setPasted(e.target.value); setFresh(null); setUnread(null); }}
        className="w-full h-40 px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[13px] font-mono outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />}
      {!fresh && <div className="flex flex-wrap gap-2"><button type="button" disabled={!ready} className={`${btn} bg-[#0f62fe]`} onClick={() => run(src, 'add')}>{n ? `Add to the ${n.toLocaleString()} line${n === 1 ? '' : 's'}` : 'Add the lines'}</button>
        {n > 0 && <button type="button" disabled={!ready} className={`${btn} !text-[#161616] border border-[#c6c6c6] bg-white hover:bg-[#f4f4f4]`} onClick={() => run(src, 'replace')}>Replace {n === 1 ? 'the line' : `all ${n.toLocaleString()} lines`}</button>}</div>}
      {fresh && <div className="border border-[#e0e0e0]">
        <h3 className="px-3 py-2.5 text-[14px] font-semibold border-b border-[#e0e0e0]">{fresh.cols.length === 1 ? 'New column' : `${fresh.cols.length} new columns`}</h3>
        <ul className="max-h-[320px] overflow-y-auto">{fresh.cols.map((c, i) => <li key={c.title} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 border-b border-[#e0e0e0] last:border-b-0">
          <span className="flex-1 min-w-[140px] break-words text-[14px]">{c.title}{!c.known && c.side !== 'out' && <span className="ml-2 text-[12px] text-[#525252]">New data</span>}</span>
          {c.known || onAddTerm ? <Segments<Side | 'out'> label={`${c.title} is`} value={c.side} options={[{ value: 'inputs', label: 'Condition' }, { value: 'outputs', label: 'Result' }, { value: 'out', label: 'Leave out' }]}
            onChange={side => setFresh(f => f && { ...f, cols: f.cols.map((x, k) => (k === i ? { ...x, side } : x)) })} /> : <span className="text-[13px] text-[#525252]">No data has this name</span>}</li>)}</ul>
        <div className="flex justify-end px-3 py-2.5 border-t border-[#e0e0e0]"><button type="button" disabled={making} className={`${btn} bg-[#0f62fe]`} onClick={go}>{making ? 'Adding' : fresh.mode === 'add' ? 'Add the lines' : 'Replace the lines'}</button></div></div>}
      {unread && <Notice kind="warning"><div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[240px]"><p>{unread.cells.length === 1 ? 'One condition cannot be read' : `${unread.cells.length.toLocaleString()} conditions cannot be read`} and would match only that exact text</p>
          <ul className="mt-1 text-[13px]">{unread.cells.slice(0, 5).map(x => <li key={x} className="break-words">{x}</li>)}{unread.cells.length > 5 && <li>and {(unread.cells.length - 5).toLocaleString()} more</li>}</ul></div>
        <button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { onDone(unread.def, unread.mode); onClose(); }}>Bring the lines in anyway</button></div></Notice>}
    </Modal>
  );
}
