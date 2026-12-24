'use client';
// Decision table as sentences (default) or as a table. This holds the one definition both show and change; each view only
// says what changed. Finding, paging, which line wins, import and export are here once, for both.
import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Modal } from '@/components/pipeline/ui';
import { BulkBar, OverflowMenu, useSelection } from '@/components/ui/frame';
import { tableSentences } from '@/components/review/sentences';
import { AggregateWord, listsOf } from '@/components/vocab/AggregateWord';
import { useReasons } from '@/components/vocab/ReasonCodes';
import { api } from '@/lib/api';
import { toastRemoved, useLocalRemove } from '@/lib/listRemove';
import { AskForData } from '@/components/vocab/AskForData';
import { showValue, useTerms } from '@/lib/terms';
import { useTopicMakes } from '@/lib/topicMakes';
import { useReadOnly } from './ReadOnly';
import { FindingsLine } from './FindingsLine';
import { ImportLines } from './ImportLines';
import { lineWords } from './lineWords';
import { MenuButton } from './MenuButton';
import { RuleSentences } from './RuleSentences';
import { LineDates } from './Dates';
import { ColumnForm, namesFor, TableDesigner } from './TableDesigner';
import { addLine, copyLine, findLines, keepFound, lineChanges, lineFindings, lineParam, newId, PAGE, pageOf, policyOf, removeLines, restoreLines, setLineDates, setPerItem, undoImport, withColumns, withIds, type Line, type Side, type TableDef } from './tableDef';
import { exportLines, findTexts } from './tableSheet';
import type { Finding } from './tableChecks';
import { useOpenCase } from './useOpenCase';

const VIEW_KEY = 'xrules:table-view';
const CHECKED_AT_ONCE = 500;
const POLICY_TH = [
  { value: 'FIRST_MATCH', label: 'First line that matches' },
  { value: 'STANDARD', label: 'Every line that matches' },
  { value: 'ARRAY', label: 'Every match, as a list' },
  { value: 'EVALUATE_ALL', label: 'Every line with its result' },
];
/** Words that came with an imported or older table: said in the same way, and offered only where the table has one already. */
const POLICY_KEPT: Record<string, string> = { COLLECT: 'Every line that matches', UNIQUE: 'The only line that matches', ANY: 'Any line that matches' };
const policyLabel = (p: string) => POLICY_TH.find(x => x.value === p)?.label || POLICY_KEPT[p] || p;
/** The page offers its own Undo for anything removed; here the row or our own message has it. */
const ownUndo = () => { (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50); };

export function DecisionTableView({ rule, projectId, onChange }: { rule: any; projectId: string; onChange: (def: any) => void }) {
  const readOnly = useReadOnly(); const sp = useSearchParams();
  const [view, setView] = useState<'sentence' | 'table'>(() => { try { return localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'sentence'; } catch { return 'sentence'; } });
  // a table saved without a choice of which line wins shows what the server does with it, and keeps that from the next edit on
  const [def, setDef] = useState<TableDef>(() => { const d = withIds(rule.definition || {}); return d.hitPolicy || !rule.hitPolicy ? d : { ...d, hitPolicy: rule.hitPolicy }; });
  // Undo is pressed later: it works on the definition as it is then
  const latest = useRef(def);
  const change = (d: TableDef) => { latest.current = d; setDef(d); onChange(d); };
  const rules: Line[] = useMemo(() => def.rules || [], [def]);
  const { label, term, terms } = useTerms(projectId, [...(def.inputs || []), ...(def.outputs || [])].map((c: any) => ({ path: c.name, type: c.type })));
  const qc = useQueryClient();
  const { data: reasons = [] } = useReasons(projectId);
  const { data: versions } = useQuery({ queryKey: ['rule-versions', rule.id], queryFn: () => api.get<any[]>(`/rules/${rule.id}/versions`), enabled: !!rule.id });
  const live = (versions as any[] | undefined)?.find(v => String(v.status).toUpperCase() === 'PUBLISHED')?.definition || null;
  const tm = useTopicMakes(rule.topicId, rule.id);
  const oc = useOpenCase(rule.topicId, rule.id);
  const words = useMemo(() => lineWords(terms, tm.made), [terms, tm.made.map(m => m.path + m.label).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps

  // a new term typed in "Choose data": its path is the name in snake case
  const addTerm = async (name: string, type = 'text') => {
    // a name another calculation or decision of the topic works out links to that result (a worked-out word, not an input)
    const lc = name.trim().toLowerCase();
    const hit = tm.made.find(m => m.label.toLowerCase() === lc || m.path.toLowerCase() === lc);
    if (hit) { return linkMade(hit.path, hit.label); }
    const path = name.trim().toLowerCase().replace(new RegExp('[^\\p{L}\\p{N}]+', 'gu'), '_').replace(/^_|_$/g, '') || `field_${Date.now().toString(36)}`;
    const t = await api.post<any>('/platform/vocabulary', { projectId, term: name.trim(), path, type });
    await qc.invalidateQueries({ queryKey: ['vocab', projectId] });
    return t?.path || path;
  };
  // a name nobody has: the request to IT is opened with it, and the line goes on with the data once it is sent
  const [ask, setAsk] = useState<{ name: string; done: (path: string | null) => void } | null>(null);
  const askFor = (name: string) => new Promise<string | null>(done => setAsk({ name, done }));
  const linkMade = async (path: string, name: string) => {
    if (!terms.some(t => t.path === path)) { await api.post<any>('/platform/vocabulary', { projectId, term: name, path, type: 'number' }); await qc.invalidateQueries({ queryKey: ['vocab', projectId] }); }
    return path;
  };
  const lists = listsOf(terms.filter(t => !t.derived && !t.path.startsWith('@')));
  const per: string = def.perItem?.list || '';
  const [open, setOpen] = useState<'setup' | 'total' | 'import' | null>(null);
  const [column, setColumn] = useState<{ side: Side; ci: number | null } | null>(null);
  const [dates, setDates] = useState<number | null>(null);

  // many lines: find, changed only, paging; what changed since the live version
  const [find, setFind] = useState(''); const [changedOnly, setChangedOnly] = useState(false); const [page, setPage] = useState(0);
  const changes = useMemo(() => lineChanges(def, live), [def, live]);
  const only = changedOnly && live ? changes.of : null;
  const texts = useMemo(() => (find.trim() ? findTexts(def, tableSentences(def, label)) : []), [find, def, label]);
  // a line found stays until the search changes: an edit that no longer matches must not take the line (and the focus) away
  const search = find.trim() || only ? `${changedOnly} ${find.trim()}` : ''; const found = useRef({ search: '', ids: new Set<string>() });
  const matched = useMemo(() => {
    if (found.current.search !== search) found.current = { search, ids: new Set() };
    const now = findLines(rules, find, texts, only); return !search ? now : keepFound(rules, now, found.current.ids);
  }, [rules, find, texts, only, search]);
  const pages = Math.max(1, Math.ceil(matched.length / PAGE)); const pg = Math.min(page, pages - 1);
  const shown = matched.slice(pg * PAGE, pg * PAGE + PAGE);
  // a long table is checked once the typing stops; until then the line above the lines keeps what it said
  const check = () => lineFindings(latest.current, label, (n, v) => showValue(v, term(n)));
  const long = rules.length > CHECKED_AT_ONCE; const now = useMemo(() => (long ? null : check()), [def, label, long]); // eslint-disable-line react-hooks/exhaustive-deps
  const [later, setLater] = useState<Finding[]>([]);
  useEffect(() => { if (!long) return; const t = setTimeout(() => setLater(check()), 600); return () => clearTimeout(t); }, [def, label, long]); // eslint-disable-line react-hooks/exhaustive-deps
  const findings = now || later;

  // a line asked for: the filters go, its page opens, and the focus lands on it
  const [goTo, setGoTo] = useState<{ ri: number; at: number } | null>(null);
  const reveal = (ri: number) => { setFind(''); setChangedOnly(false); setPage(Math.max(0, pageOf((latest.current.rules || []).map((_, i) => i), ri))); };
  const goLine = (ri: number) => { reveal(ri); setGoTo({ ri, at: Date.now() }); };
  useEffect(() => {
    if (!goTo) return;
    const t = setTimeout(() => { const el = document.querySelector<HTMLElement>(`[data-row="${goTo.ri + 1}"]`); if (el) { el.tabIndex = -1; el.scrollIntoView({ block: 'center' }); el.focus({ preventScroll: true }); } setGoTo(null); }, 60);
    return () => clearTimeout(t);
  }, [goTo]);
  // ?line=120: the page scrolls to the line once it is drawn; here its page of lines is opened
  const asked = sp?.get('line');
  useEffect(() => { const ri = lineParam(asked, (latest.current.rules || []).length); if (ri !== null) reveal(ri); }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps

  const gone = useLocalRemove<Line>(r => r.id || '');
  const sel = useSelection<string>();
  const add = (kind: 'line' | 'else' = 'line') => { const r = addLine(withColumns(latest.current, view === 'table' ? rule.inputSchema : undefined, view === 'table' ? rule.outputSchema : undefined), kind); if (r.def !== latest.current) change(r.def); sel.clear(); goLine(r.at); };
  const copy = (ri: number) => { change(copyLine(latest.current, ri)); sel.clear(); goLine(ri + 1); };
  // among sentences the line leaves a greyed row with Undo in its place; in the table a message has the Undo
  const removeSentence = (ri: number) => {
    const all = rules.map(r => (r.id ? r : { ...r, id: newId() })); const text = tableSentences({ ...def, rules: all }, label)[ri] || `Line ${ri + 1}`;
    ownUndo(); sel.clear(); change({ ...def, rules: gone.remove(all, ri, `${ri + 1}  ${text}`) });
    // the line that had the focus is gone: the one now in its place takes it
    setTimeout(() => { const el = document.querySelector<HTMLElement>(`[data-row="${Math.min(ri + 1, all.length - 1)}"]`); if (el) { el.tabIndex = -1; el.focus({ preventScroll: true }); } }, 60);
  };
  const restore = (key: string) => change({ ...latest.current, rules: gone.restore(latest.current.rules || [], key) });
  const removeRows = (at: number[]) => {
    const r = removeLines(latest.current, at); ownUndo(); sel.clear(); change(r.def);
    toastRemoved(at.length === 1 ? `Removed line ${at[0] + 1}` : `Removed ${at.length} lines`, async () => { sel.clear(); change(restoreLines(latest.current, r.gone)); });
  };
  const imported = (d: TableDef, mode: 'replace' | 'add') => {
    const before = latest.current; const had = (before.rules || []).length, has = (d.rules || []).length; const many = (n: number) => `${n.toLocaleString()} line${n === 1 ? '' : 's'}`;
    ownUndo(); sel.clear(); change(d); reveal(mode === 'add' ? had : 0);
    toastRemoved(mode === 'add' ? `Added ${many(has - had)}` : `Replaced ${many(had)} with ${has.toLocaleString()}`, async () => { ownUndo(); sel.clear(); change(undoImport(latest.current, before, d, mode)); });
  };
  const pick = (v: 'sentence' | 'table') => { setView(v); sel.clear(); try { localStorage.setItem(VIEW_KEY, v); } catch { /* per-viewer only */ } };

  const about = `${policyLabel(policyOf(def))}${per ? `, for each ${label(per)}, ${def.perItem?.rollup === 'first' ? 'stopping at the first item that matches' : 'keeping every item that matches'}` : ''}`;
  const hit = useMemo(() => new Set(oc.named ? oc.lines.map(n => n - 1) : []), [oc.named, oc.lines]);
  const none = !rules.length ? 'No lines yet' : 'No lines match';
  const seg = (v: 'sentence' | 'table', name: string) => <button key={v} type="button" aria-pressed={view === v} onClick={() => pick(v)} className={`px-3 rounded-[4px] text-[13px] ${view === v ? 'bg-[#edf5ff] text-[#0043ce] font-semibold' : 'text-[#161616] hover:bg-[#e8e8e8]'}`}>{name}</button>;

  return (
    <div style={{ '--bar-h': '48px' } as React.CSSProperties}>
      {sel.size > 0 && !readOnly
        ? <BulkBar count={sel.size} onCancel={sel.clear} actions={[{ label: 'Remove', onClick: () => removeRows(Array.from(sel.sel).map(Number)) }]} />
        : <div className="edit-bar">
          <input type="search" value={find} onChange={e => { setFind(e.target.value); setPage(0); }} placeholder="Find lines" aria-label="Find lines" className="input" />
          {live && <button type="button" aria-pressed={changedOnly} title="Show only the lines that differ from the live version" onClick={() => { setChangedOnly(!changedOnly); setPage(0); }} className={`h-8 px-3 shrink-0 text-[14px] whitespace-nowrap ${changedOnly ? 'bg-[#edf5ff] text-[#0043ce] font-semibold' : 'text-[#161616] hover:bg-[#e8e8e8]'}`}>Changed only ({changes.of.size})</button>}
          <div className="flex shrink-0 h-9 p-0.5 gap-0.5 rounded border border-[#c6c6c6] bg-white" role="group" aria-label="View">{seg('sentence', 'Sentences')}{seg('table', 'Table')}</div>
          {/* where it has no room the count wraps under the edge, so it is whole or not there, never cut */}
          <span role="status" className="min-w-0 h-5 overflow-hidden flex flex-wrap justify-end text-[13px] leading-5 text-[#525252] tabular-nums"><span aria-hidden className="w-0 h-5" /><span className="px-1 whitespace-nowrap">{matched.length === rules.length ? '' : `${matched.length.toLocaleString()} of `}{rules.length.toLocaleString()} line{rules.length === 1 ? '' : 's'}</span></span>
          {!readOnly && (view === 'sentence'
            ? <button type="button" className="h-10 px-3 shrink-0 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] whitespace-nowrap" onClick={() => add()}>Add line</button>
            : <MenuButton label="Add" text="Add" keepFocus items={[{ label: 'Line', onClick: () => add() }, { label: 'Else line', onClick: () => add('else') }, { label: 'Condition', onClick: () => setColumn({ side: 'inputs', ci: null }) }, { label: 'Result', onClick: () => setColumn({ side: 'outputs', ci: null }) }]} />)}
          <OverflowMenu label="More for this table" items={[
            { label: lists.length ? 'Which line wins, run for each' : 'Which line wins', onClick: () => setOpen('setup'), hidden: readOnly },
            { label: 'Add a total over a list', onClick: () => setOpen('total'), hidden: readOnly || !lists.length },
            { label: 'Import from Excel', onClick: () => setOpen('import'), hidden: readOnly },
            { label: 'Export to Excel', onClick: () => { void exportLines(def, label); } },
          ]} />
        </div>}
      <FindingsLine about={about} onAbout={readOnly ? undefined : () => setOpen('setup')} removed={changes.removed} findings={findings} onLine={goLine} used={oc.named ? { name: oc.open?.name || 'The open case', lines: oc.lines } : null} />
      {view === 'sentence'
        ? <RuleSentences def={def} onChange={change} shown={shown} first={pg === 0} label={label} term={term} terms={terms} words={words} onAddTerm={addTerm} onAskFor={askFor} reasons={reasons} changed={changes.of} hit={hit} gone={gone} onRestore={restore} onRemoveLine={removeSentence} onCopyLine={copy} onDates={setDates} made={tm.made} alsoSetBy={tm.alsoSetBy} onLinkMade={linkMade} />
        : <TableDesigner definition={withColumns(def, rule.inputSchema, rule.outputSchema)} onChange={change} shown={shown} label={label} words={words} reasons={reasons} valuesOf={(n: string) => term(n)?.values || []} changed={changes.of} hit={hit} sel={sel} onColumn={(side, ci) => setColumn({ side, ci })} onCopyLine={copy} onRemoveLines={removeRows} onDates={setDates} />}
      {!shown.length && <div className="px-4 py-6 bg-white border border-t-0 border-[#e0e0e0] text-[14px] text-[#161616]"><p className="m-0 mb-3">{none}</p>
        {rules.length ? <button type="button" className="h-8 px-4 border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4]" onClick={() => { setFind(''); setChangedOnly(false); }}>Show all lines</button>
          : !readOnly && <button type="button" className="h-8 px-4 border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4]" onClick={() => add()}>Add line</button>}</div>}
      {pages > 1 && (
        <div className="flex items-center gap-3 px-4 h-10 bg-white border border-t-0 border-[#e0e0e0] text-[13px] text-[#525252] tabular-nums">
          <span className="flex-1">Showing {(pg * PAGE + 1).toLocaleString()}–{Math.min(matched.length, pg * PAGE + PAGE).toLocaleString()} of {matched.length.toLocaleString()}</span>
          <button type="button" disabled={pg === 0} className="h-8 px-3 text-[#0f62fe] disabled:text-[#c6c6c6] hover:bg-[#e8e8e8]" onClick={() => setPage(pg - 1)}>Previous</button>
          <span>Page {pg + 1} of {pages}</span>
          <button type="button" disabled={pg >= pages - 1} className="h-8 px-3 text-[#0f62fe] disabled:text-[#c6c6c6] hover:bg-[#e8e8e8]" onClick={() => setPage(pg + 1)}>Next</button>
        </div>
      )}
      {open === 'setup' && <Setup def={def} lists={lists} label={label} onClose={() => setOpen(null)} onSave={p => { change(setPerItem({ ...latest.current, hitPolicy: p.policy }, p.list, p.rollup)); setOpen(null); }} />}
      {open === 'total' && <AggregateWord projectId={projectId} onClose={() => setOpen(null)} />}
      {open === 'import' && <ImportLines def={def} label={label} terms={terms} toPaths={words.toPaths} names={n => namesFor(term(n)?.values || [], words)} onAddTerm={addTerm} onClose={() => setOpen(null)} onDone={imported} />}
      {column && <ColumnForm def={withColumns(def, rule.inputSchema, rule.outputSchema)} {...column} schema={column.side === 'inputs' ? rule.inputSchema : rule.outputSchema} label={label} terms={terms} onClose={() => setColumn(null)} onSave={change} ask={(name, onDone, onClose) => <AskForData projectId={projectId} topicId={rule.topicId || undefined} ruleId={rule.id} name={name} onDone={onDone} onClose={onClose} />} />}
      {dates !== null && rules[dates] && <LineDates n={dates + 1} line={rules[dates]} onClose={() => setDates(null)} onSave={(from, to) => { change(setLineDates(latest.current, dates, from, to)); setDates(null); }} />}
      {ask && <AskForData projectId={projectId} topicId={rule.topicId || undefined} ruleId={rule.id} name={ask.name} onDone={path => { setAsk(null); ask.done(path); }} onClose={() => { setAsk(null); ask.done(null); }} />}
    </div>
  );
}

function Setup({ def, lists, label, onSave, onClose }: { def: TableDef; lists: string[]; label: (p: string) => string; onSave: (p: { policy: string; list: string; rollup: string }) => void; onClose: () => void }) {
  const [policy, setPolicy] = useState(policyOf(def)); const kept = policyOf(def); const [list, setList] = useState<string>(def.perItem?.list || ''); const [rollup, setRollup] = useState<string>(def.perItem?.rollup || 'all');
  // a list the rule already runs over stays a choice even when the words no longer hold it
  const all = list && !lists.includes(list) ? [...lists, list] : def.perItem?.list && !lists.includes(def.perItem.list) ? [...lists, def.perItem.list] : lists;
  const name = 'block text-[12px] text-[#525252] mb-1.5';
  return (
    <Modal title="How the lines are read" onClose={onClose} onSubmit={() => onSave({ policy, list, rollup })}>
      <div><label htmlFor="dt-wins" className={name}>Which line wins</label><Dropdown id="dt-wins" value={policy} options={POLICY_TH.some(p => p.value === kept) ? POLICY_TH : [{ value: kept, label: `${policyLabel(kept)} (as it is now)` }, ...POLICY_TH]} onChange={setPolicy} /></div>
      {all.length > 0 && <div><label htmlFor="dt-run" className={name}>Run</label><Dropdown id="dt-run" value={list} onChange={setList} options={[{ value: '', label: 'Once for the request' }, ...all.map(l => ({ value: l, label: `For each ${label(l)}` }))]} /></div>}
      {list && <div><label htmlFor="dt-keep" className={name}>Keep</label><Dropdown id="dt-keep" value={rollup} onChange={setRollup} options={[{ value: 'all', label: 'Every item that matches' }, { value: 'first', label: 'The first item that matches' }]} /></div>}
    </Modal>
  );
}
