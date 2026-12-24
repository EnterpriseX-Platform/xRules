'use client';
// Lines brought into a decision table from Excel: a file, or rows pasted from it. What they would change is shown against the
// table as it is; nothing is saved before the last button. Used by both views of the table.
import { useEffect, useRef, useState } from 'react';
import { DropZone, Modal, Notice } from '@/components/pipeline/ui';
import { ChangedLines } from '@/components/review/ChangedLines';
import type { Change, RowKind } from '@/components/review/changes';
import { Segments } from '@/components/test/Segments';
import { readTable } from '@/lib/termImport';
import type { Term } from '@/lib/terms';
import { colName, type Side, type TableDef } from './tableDef';
import type { Names } from './cellText';
import { importChange, importKinds, importWords } from './importChange';
import { kindIn, linesFromSheet, newColumns, sheetLines } from './tableSheet';

type Mode = 'replace' | 'add'; type Sides = Record<string, Side | 'out'>; type Texts = Record<string, string>;
/** The table after the import, not saved yet. `kinds`: new data by its column title, created when the lines are brought in. */
type Plan = { def: TableDef; mode: Mode; change: Change; /** conditions nobody can read */ unread: string[]; sheet: any[][]; sides: Sides; kinds: Texts };
const KIND: Record<RowKind, string> = { changed: 'Changed', new: 'New', removed: 'Removed', moved: 'Moved', same: 'Unchanged' };
const many = (k: number) => `${k.toLocaleString()} line${k === 1 ? '' : 's'}`;

export function ImportLines({ def, onDone, label, terms, toPaths, names, onAddTerm, onClose }: {
  def: TableDef; onDone: (d: TableDef, mode: Mode) => void; label: (p: string) => string; terms: Term[]; toPaths: (v: string) => string; names?: (path: string) => Names; onAddTerm?: (name: string, type?: string) => Promise<string | null>; onClose: () => void;
}) {
  const [err, setErr] = useState(''); const [pasted, setPasted] = useState(''); const [busy, setBusy] = useState(false);
  // columns the table does not have yet: what each one is, is said before the lines are compared
  const [fresh, setFresh] = useState<{ sheet: any[][]; mode: Mode; cols: { title: string; side: Side | 'out'; known: boolean }[] } | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null); const [only, setOnly] = useState<RowKind | 'all'>('all');
  // data created so far: a second try after an error does not create it again
  const made = useRef<Texts>({});
  // closed while new data is being created: no line comes in after that
  const closed = useRef(false); useEffect(() => { closed.current = false; return () => { closed.current = true; }; }, []);
  const n = (def.rules || []).length; const clear = () => { setFresh(null); setPlan(null); };
  const during = async (work: () => Promise<void>) => { if (busy) return; setBusy(true); setErr(''); try { await work(); } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); } };
  // a file is only read here: the same two buttons as for pasted lines say what happens with it
  const [file, setFile] = useState<{ name: string; sheet: any[][] } | null>(null); const lines = file ? sheetLines(file.sheet).length : 0;
  // another file chosen while a long one is read takes its place
  const reading = useRef<File | null>(null);
  const open = async (f: File) => {
    if (busy && !reading.current) return; reading.current = f; clear(); setFile(null); setErr(''); setBusy(true);
    try { const sheet = await readTable(f); if (reading.current !== f) return; if (!sheetLines(sheet).length) throw new Error(`${f.name} has no lines under its first row`); setFile({ name: f.name, sheet }); }
    catch (e: any) { if (reading.current === f) setErr(String(e?.message || e)); }
    finally { if (reading.current === f) { reading.current = null; setBusy(false); } }
  };
  const ready = !!file || !!pasted.trim();
  const known = (h: string) => terms.some(t => t.path === h || t.term.toLowerCase() === h.toLowerCase());
  const read = (sheet: any[][], mode: Mode, sides: Sides, kinds: Texts, paths: Texts) => linesFromSheet(def, sheet, mode, { label, terms, toPaths, names, made: paths, kinds, sides, leaveOut: true });
  const show = async (sheet: any[][], mode: Mode, sides: Sides = {}, kinds: Texts = {}) => {
    await new Promise(r => setTimeout(r, 30));   // the press is drawn before a long table is compared
    // new data does not exist yet: its column title stands in for its path
    const r = read(sheet, mode, sides, kinds, Object.fromEntries(Object.keys(kinds).map(t => [t, t])));
    if (r.badDates) throw new Error(`${r.badDates.slice(0, 3).join('. ')}${r.badDates.length > 3 ? ` and ${(r.badDates.length - 3).toLocaleString()} more` : ''}`);
    setFresh(null); setOnly('all'); setPlan({ def: r.def!, mode, change: importChange(def, r.def!, p => (kinds[p] ? p : label(p))), unread: r.unread || [], sheet, sides, kinds });
  };
  // the changes on screen stay until the new ones are there, so the dialog keeps its width
  const run = (mode: Mode) => during(async () => {
    const sheet = file ? file.sheet : await readTable(pasted);
    const cols = newColumns(def, sheet, label).map(c => ({ ...c, known: known(c.title), side: known(c.title) || onAddTerm ? c.side : 'out' as const }));
    if (cols.length) { setPlan(null); setFresh({ sheet, mode, cols }); } else await show(sheet, mode);
  });
  const compare = () => during(async () => {
    if (!fresh) return; const sides: Sides = {}, kinds: Texts = {};
    for (const c of fresh.cols) { sides[c.title] = c.side; if (!c.known && c.side !== 'out') kinds[c.title] = kindIn(fresh.sheet, c.title, c.side); }
    await show(fresh.sheet, fresh.mode, sides, kinds);
  });
  const bring = () => during(async () => {
    if (!plan) return; const titles = Object.keys(plan.kinds);
    for (const t of titles) if (!made.current[t]) { if (closed.current) return; const p = await onAddTerm?.(t, plan.kinds[t]); if (!p) throw new Error(`${t} could not be added to the data`); made.current[t] = p; }
    if (closed.current) return;
    onDone(titles.length ? read(plan.sheet, plan.mode, plan.sides, plan.kinds, Object.fromEntries(titles.map(t => [t, made.current[t]]))).def! : plan.def, plan.mode); onClose();
  });
  const found = plan ? importKinds(plan.change) : []; const after = plan?.def.rules?.length || 0;
  const choice = (mode: Mode, words: string) => <button type="button" disabled={!ready} aria-pressed={plan?.mode === mode} onClick={() => run(mode)}
    className={`h-9 px-3.5 rounded text-[13px] border border-[#c6c6c6] disabled:text-[#a8a8a8] ${plan?.mode === mode ? 'bg-[#edf5ff] text-[#0043ce] font-semibold' : 'bg-white text-[#161616] hover:bg-[#f4f4f4]'}`}>{words}</button>;
  return (
    <Modal title="Import lines from Excel" wide={plan ? 'xl' : true} onClose={onClose} error={err || null} onSubmit={bring} submitDisabled={!found.length || busy}
      submitLabel={!plan ? 'Import lines' : plan.mode === 'add' ? `Add ${many(after - n)}` : `Replace with ${many(after)}`}>
      <DropZone accept=".xlsx,.csv" label="Drop a file with the same columns as Export Excel, or click to choose" onFile={open} />
      {file ? <div className="flex items-center gap-3 min-h-10 text-[14px]"><span role="status" className="flex-1 min-w-0 break-words">{file.name}, {many(lines)}</span><button type="button" className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setFile(null); clear(); }}>Take the file out</button></div>
      : <textarea aria-label="Or paste lines copied from Excel, first row naming the columns" placeholder={`Or paste lines copied from Excel, first row: No.\t${[...(def.inputs || []), ...(def.outputs || [])].map(c => label(colName(c))).join('\t')}\tReasons`} value={pasted} onChange={e => { setPasted(e.target.value); clear(); }}
        className="w-full h-40 px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[13px] font-mono outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />}
      {!fresh && <div className="flex flex-wrap gap-2">{choice('add', n ? `Add to the ${many(n)}` : 'Add the lines')}{n > 0 && choice('replace', `Replace ${n === 1 ? 'the line' : `all ${many(n)}`}`)}</div>}
      {fresh && <div className="border border-[#e0e0e0]">
        <h3 className="px-3 py-2.5 text-[14px] font-semibold border-b border-[#e0e0e0]">{fresh.cols.length === 1 ? 'New column' : `${fresh.cols.length} new columns`}</h3>
        <ul className="max-h-[320px] overflow-y-auto">{fresh.cols.map((c, i) => <li key={c.title} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 border-b border-[#e0e0e0] last:border-b-0">
          <span className="flex-1 min-w-[140px] break-words text-[14px]">{c.title}{!c.known && c.side !== 'out' && <span className="ml-2 text-[12px] text-[#525252]">New data</span>}</span>
          {c.known || onAddTerm ? <Segments<Side | 'out'> label={`${c.title} is`} value={c.side} options={[{ value: 'inputs', label: 'Condition' }, { value: 'outputs', label: 'Result' }, { value: 'out', label: 'Leave out' }]}
            onChange={side => setFresh(f => f && { ...f, cols: f.cols.map((x, k) => (k === i ? { ...x, side } : x)) })} /> : <span className="text-[13px] text-[#525252]">No data has this name</span>}</li>)}</ul>
        <div className="flex justify-end px-3 py-2.5 border-t border-[#e0e0e0]"><button type="button" disabled={busy} className="h-9 px-3.5 rounded text-[13px] text-white bg-[#0f62fe] disabled:bg-[#c6c6c6]" onClick={compare}>Show the changes</button></div></div>}
      {plan && plan.unread.length > 0 && <Notice kind="warning"><p>{plan.unread.length === 1 ? 'One condition cannot be read' : `${plan.unread.length.toLocaleString()} conditions cannot be read`} and would match only that exact text</p>
        <ul className="mt-1 text-[13px]">{plan.unread.slice(0, 5).map(x => <li key={x} className="break-words">{x}</li>)}{plan.unread.length > 5 && <li>and {(plan.unread.length - 5).toLocaleString()} more</li>}</ul></Notice>}
      {plan && <>
        <div className="flex flex-wrap items-center gap-3"><p role="status" className="m-0 flex-1 min-w-[200px] text-[14px] font-semibold tabular-nums">{importWords(plan.change)}</p>
          {found.length > 1 && <Segments<RowKind | 'all'> label="Lines shown" value={only} onChange={setOnly} options={[{ value: 'all', label: 'All' }, ...found.map(k => ({ value: k, label: KIND[k] }))]} />}</div>
        <ChangedLines parts={[{ key: `${plan.mode}-${only}`, change: only === 'all' ? plan.change : { ...plan.change, rows: plan.change.rows.filter(r => r.kind === only) } }]} sides={['Now', 'After import']} />
      </>}
    </Modal>
  );
}
