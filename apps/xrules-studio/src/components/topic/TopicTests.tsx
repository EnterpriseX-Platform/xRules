'use client';
// A product's saved cases: failing first, what came out against what was expected, and beside the list the case that is open
// with the step and line that gave each value. TopicTestsLine is the same as one line that opens a drawer.
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Tick } from '@/lib/tick';
import { useTerms } from '@/lib/terms';
import { CaseImport } from '@/components/test/CaseImport';
import { useBulkRemove, RemovedCell } from '@/lib/listRemove';
import { useDevMode } from '@/lib/devmode';
import { BulkBar, PassCount, Status, WorkArea } from '@/components/ui/frame';
import { Btn, TableBox } from '@/components/pipeline/ui';
import { useTestAddress } from '@/components/test/kept';
import { CaseDetail } from './CaseDetail';
import { appliedIn, brokenLines, checksOf, failingFirst, isFailing, leafPaths, nextFailing, readPath, showValue, strip } from '@/lib/product-test';

export { appliedIn, brokenLines };

/** "1 line has an error · tests can't run", linking to the first broken line. */
function BrokenNote({ projectId, broken }: { projectId: string; broken: ReturnType<typeof brokenLines> }) {
  const b = broken[0]; const [dev] = useDevMode();
  return (
    <span className="text-[#da1e28]">{broken.length} line{broken.length === 1 ? ' has' : 's have'} an error · tests can't run · <Link href={`/p/${projectId}/rules/${b.ruleId}${b.line ? `?line=${b.line}` : ''}`} title={dev && b.detail ? `${b.error} (${b.detail})` : b.error} className="text-[#0f62fe]">{b.name}{b.line ? ` line ${b.line}` : ''}</Link></span>
  );
}

/** One run of the topic's cases at a time, shared by the header line and the drawer: the run goes on on the server and
 *  is followed until it has finished, then the results are shown (no reload). */
export function useTopicRun(projectId: string, topicId: string) {
  const qc = useQueryClient();
  const run = useMutation({ mutationKey: ['topic-run', topicId], meta: { failLabel: "Couldn't run" }, mutationFn: async (follow?: boolean) => {
      // follow: a run already going on the server (the page was opened or reloaded mid-run) is waited for, not started again
      let st = follow ? await api.get<any>(`/platform/topics/${topicId}/tests/run`) : await api.post<any>(`/platform/topics/${topicId}/tests/run`);
      const until = Date.now() + 10 * 60_000;
      while (st?.running && Date.now() < until) {
        await new Promise(r => setTimeout(r, 1000));
        st = await api.get<any>(`/platform/topics/${topicId}/tests/run`);
      }
      return st;
    },
    onSettled: () => { qc.invalidateQueries({ queryKey: ['topic-tests', topicId] }); qc.invalidateQueries({ queryKey: ['topics', projectId] }); qc.invalidateQueries({ queryKey: ['topic', topicId] }); } });
  const running = useIsMutating({ mutationKey: ['topic-run', topicId] }) > 0;
  return { run: () => { if (!running) run.mutate(false); }, follow: () => { if (!running) run.mutate(true); }, running };
}

/** The topic's tests as one line ("Tests 24 of 47 pass · Run"); the results open in a drawer on the right that can stay
 *  open beside the map or an editor. Runs again a moment after each save. focus: a box, to open the drawer on its fields. */
export function TopicTestsLine({ projectId, topicId, runKey, staleSince, canWrite = true, outputs, focus }: {
  projectId: string; topicId: string; runKey?: any; staleSince?: string; canWrite?: boolean; outputs?: { path: string; name: string }[];
  focus?: { id: string; name: string; fields: string[] };
}) {
  const { data: cases = [] } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topicId}`) });
  const { run, running, follow } = useTopicRun(projectId, topicId);
  const [open, setOpen] = useState(false);
  useEffect(() => { follow(); }, [topicId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [onlyBox, setOnlyBox] = useState(false);
  const first = useRef(true);
  useEffect(() => { if (first.current) { first.current = false; return; } if (!(cases as any[]).length) return; const t = setTimeout(run, 900); return () => clearTimeout(t); }, [runKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const staleRun = useRef<string | null>(null);
  useEffect(() => {
    const all = cases as any[]; if (!staleSince || !all.length || running || staleRun.current === staleSince) return;
    if (all.some(c => !c.updatedAt || c.updatedAt < staleSince)) { staleRun.current = staleSince; const t = setTimeout(run, 900); return () => clearTimeout(t); }
  }, [staleSince, cases]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = (cases as any[]).filter(c => !c._removed);
  // a case belongs to a rule when the rule did something for it in the last topic run (lines matched, reasons added
  // or cleared, outcome set, values worked out), whatever fields the case checks
  const applied = (c: any) => !!focus && appliedIn(c, focus.id);
  const mine = focus ? list.filter(applied) : list;
  const failing = mine.filter(c => c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR').length;
  const pass = list.filter(c => c.lastStatus === 'PASS').length;
  const of = list.length;
  const broken = brokenLines(list);
  return (
    <>
      <span className="inline-flex items-center gap-1 text-[14px] text-[#161616] whitespace-nowrap">
        <button type="button" className="h-8 px-2 hover:bg-[#e8e8e8] text-left tabular-nums" aria-expanded={open} onClick={() => { setOnlyBox(!!focus); setOpen(true); }}>
          {!list.length ? 'No cases yet' : focus ? (list.every(c => !c.lastResult) ? `${list.length} cases, not run yet` : <>{mine.length} case{mine.length === 1 ? '' : 's'} where this rule applied{mine.length > 0 && <> · <span className={failing ? 'text-[#da1e28]' : 'text-[#198038]'}>{failing ? `${failing} of them fail` : 'all pass'}</span></>}</>)
                : broken.length ? null : <>Cases <span className={pass < of ? 'text-[#da1e28]' : 'text-[#198038]'}>{pass} of {of}</span> pass</>}
        </button>
        {!focus && list.length > 0 && broken.length > 0 && <span className="px-2"><BrokenNote projectId={projectId} broken={broken} /></span>}
        {list.length > 0 && <button type="button" disabled={running} className="h-8 min-w-[76px] px-2 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#525252] text-left" onClick={run}>{running ? 'Running…' : 'Run'}</button>}
      </span>
      {open && (
        <div role="dialog" aria-label="Case results" className="fixed top-14 right-0 bottom-0 z-40 w-[480px] max-w-full bg-white border-l border-[#e0e0e0] shadow-[-2px_0_6px_rgba(0,0,0,.15)] flex flex-col">
          <div className="flex items-center gap-2 pl-4 pr-1 h-12 border-b border-[#e0e0e0] shrink-0">
            <h2 className="m-0 flex-1 text-[16px] text-[#161616]">{focus && onlyBox ? `Cases where ${focus.name} applied` : 'Case results'}</h2>
            {focus && <button type="button" aria-pressed={onlyBox} className={`h-8 px-2 text-[13px] ${onlyBox ? 'bg-[#edf5ff] text-[#0043ce] font-semibold' : 'text-[#0f62fe] hover:bg-[#e8e8e8]'}`} onClick={() => setOnlyBox(x => !x)}>Only {focus.name}</button>}
            <button type="button" aria-label="Close case results" className="h-10 w-10 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8]" onClick={() => setOpen(false)}><X className="h-4 w-4" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <TopicTests projectId={projectId} topicId={topicId} canWrite={canWrite} outputs={outputs} onlyRule={onlyBox ? focus?.id : undefined} bare />
          </div>
        </div>
      )}
    </>
  );
}

/** Filled button of the page: in the page's head when it gives a place for it, else where it is written. */
export function HeadButton({ slot, children }: { slot?: HTMLElement | null; children: React.ReactNode }) {
  return slot === undefined ? <>{children}</> : slot ? createPortal(children, slot) : null;
}

/** ?case= of the panel for an input of your own. */
export const OWN = 'own';
const iconBtn = 'h-10 w-10 shrink-0 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8] disabled:text-[#c6c6c6] disabled:hover:bg-transparent';
const cell = 'px-4 h-10 border-b border-[#e0e0e0] truncate';

export function TopicTests({ projectId, topicId, canWrite = true, outputs, onlyRule, bare, own, keyInputs, address, switcher, headSlot, onRun, decisions }: {
  projectId: string; topicId: string; focusId?: string; canWrite?: boolean; outputs?: { path: string; name: string }[]; onlyRule?: string;
  /** in a narrow drawer: the open case takes the place of the list */ bare?: boolean;
  /** "Try your own input": the panel's title, its content and the buttons in its heading */ own?: { title: string; body: React.ReactNode; actions?: React.ReactNode };
  /** the inputs shown as columns while no case is open (default: the first two) */ keyInputs?: string[];
  /** keep the open case and the filter in the address (?case=, ?failing=1) */ address?: boolean;
  /** first thing in the toolbar */ switcher?: React.ReactNode; /** where Run all goes; the pass count is then in the head too */ headSlot?: HTMLElement | null;
  /** also run when Run all is pressed */ onRun?: () => void; /** the product's rules and flows, for the links */ decisions?: any[];
}) {
  const { label } = useTerms(projectId);
  const addr = useTestAddress();
  const [mine, setMine] = useState<{ sel: string | null; failing: boolean }>({ sel: null, failing: false });
  const sel = address ? addr.caseId : mine.sel; const failingOnly = address ? addr.failing : mine.failing;
  const setSel = (id: string | null) => (address ? addr.set({ case: id }) : setMine(m => ({ ...m, sel: id })));
  const setFailingOnly = (on: boolean) => (address ? addr.set({ failing: on ? '1' : null }) : setMine(m => ({ ...m, failing: on })));
  const [importing, setImporting] = useState(false);
  const { data: cases = [], isFetched } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topicId}`) });
  const tr = useTopicRun(projectId, topicId);
  const runAll = () => { tr.run(); onRun?.(); };
  const all = failingFirst((cases as any[]).filter(c => !onlyRule || c._removed || appliedIn(c, onlyRule)));
  const list = all.filter(c => !c._removed);
  // the open case stays in the list when it passes now: the person came back to see that
  const shown = all.filter(c => !failingOnly || isFailing(c) || c.id === sel);
  const hidden = list.filter(c => !shown.includes(c));
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const bulk = useBulkRemove<any>({ queryKey: ['topic-tests', topicId], also: [['topics', projectId]], noun: 'test case',
    remove: rows => api.post('/platform/tests/remove', { ids: rows.map(r => r.id) }), restore: rows => api.post('/platform/tests/restore', { ids: rows.map(r => r.id) }) });
  // only what is on screen can be removed
  const live = shown.filter(c => !c._removed); const pickedLive = live.filter(c => picked.has(c.id));
  const allPicked = live.length > 0 && pickedLive.length === live.length;
  const pass = list.filter(c => c.lastStatus === 'PASS').length; const fail = list.filter(isFailing).length;
  const broken = brokenLines(list);
  const selCase = list.find(c => c.id === sel); const ownOpen = sel === OWN && !!own; const open = ownOpen || !!selCase;
  // the inputs give way to the panel
  const inputKeys = open || bare ? [] : keyInputs?.length ? keyInputs : Array.from(new Set(list.flatMap(c => leafPaths(c.input || {})))).slice(0, 2);
  // back from a rule: the row that was open is in view again
  const body = useRef<HTMLTableSectionElement>(null); const came = useRef(false);
  useEffect(() => {
    if (came.current || !list.length) return; came.current = true;
    if (selCase) Array.from(body.current?.rows || []).find(r => r.dataset.case === sel)?.scrollIntoView({ block: 'nearest' });
  }, [list.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const step = (back: boolean) => { const n = nextFailing(list, sel, back); if (n) setSel(n.id); };
  const walk = selCase && fail > (isFailing(selCase) ? 1 : 0) ? <>
    <button type="button" aria-label="Previous failing case" title="Previous failing case" className={iconBtn} onClick={() => step(true)}><ChevronUp className="h-4 w-4" /></button>
    <button type="button" aria-label="Next failing case" title="Next failing case" className={iconBtn} onClick={() => step(false)}><ChevronDown className="h-4 w-4" /></button></> : null;
  const detail = selCase && <CaseDetail projectId={projectId} topicId={topicId} c={selCase} label={label} decisions={decisions} />;

  const cols = (canWrite ? 1 : 0) + 4 + inputKeys.length;
  const th = 'h-10 px-4 text-left font-semibold truncate';
  const table = (
    <div className="list-box" style={pickedLive.length ? { ['--bar-h' as any]: '48px' } : undefined}>
      <BulkBar count={pickedLive.length} onCancel={() => setPicked(new Set())} actions={[{ label: 'Remove', disabled: bulk.busy, onClick: () => { bulk.removeMany(pickedLive); setPicked(new Set()); } }]} />
      <TableBox label="Cases"><table className="w-full min-w-[720px] table-fixed text-[14px]">
        <thead><tr>
          {canWrite && <th className="w-12 px-4 h-10"><Tick aria-label="Select all test cases" checked={allPicked} indeterminate={pickedLive.length > 0 && !allPicked} onSet={on => setPicked(on ? new Set(live.map(c => c.id)) : new Set())} /></th>}
          <th className={th} style={{ width: inputKeys.length ? '26%' : '32%' }}>Case</th><th className={th} style={{ width: inputKeys.length ? '22%' : '28%' }}>Failing value</th><th className={th}>Expected</th><th className={th}>Got</th>
          {inputKeys.map(k => <th key={k} className={th} title={k}>{label(k)}</th>)}
        </tr></thead>
        <tbody ref={body}>
          {shown.map(c => {
            if (c._removed) return <tr key={c.id} className="text-[#6f6f6f]"><td colSpan={cols} className={cell}><span className="line-through mr-3">{c.name}</span><RemovedCell onUndo={() => bulk.undoOne(c)} /></td></tr>;
            const bad = isFailing(c); const { failed: wrong, notes } = checksOf(c); const failed = bad ? wrong : []; const f = failed.find(k => k.path) || failed[0];
            const first = (c.expectations || []).find((e: any) => e?.path); const ran = c.lastStatus !== 'PENDING' && !!c.lastResult;
            const name = !bad ? '' : f?.path ? label(f.path) : c.lastStatus === 'ERROR' ? 'Could not run' : f?.ruleId ? 'A step stopped' : 'Check';
            const expected = bad ? (f?.path ? showValue(f.expected) : '—') : first ? showValue(first.value) : '—';
            const got = bad ? (f?.path ? showValue(f.got) : f?.message || '—') : ran && first ? showValue(readPath(c.lastResult?.output, first.path)) : '—'; const note = notes.map(k => k.message).join('\n');
            return (
              <tr key={c.id} data-case={c.id} aria-current={sel === c.id ? 'true' : undefined} onClick={() => setSel(sel === c.id ? null : c.id)} className={`cursor-pointer ${sel === c.id ? 'bg-[#e0e0e0]' : 'hover:bg-[#e8e8e8]'}`}>
                {canWrite && <td className="px-4 h-10 border-b border-[#e0e0e0]" onClick={e => e.stopPropagation()}><Tick aria-label={`Select ${c.name}`} checked={picked.has(c.id)} onSet={on => setPicked(s => { const n = new Set(s); on ? n.add(c.id) : n.delete(c.id); return n; })} /></td>}
                {/* the press goes up to the row; the button is for the keyboard */}
                <td className={cell}><button type="button" title={c.name} className="block w-full truncate text-left text-[#161616] hover:underline">{c.name}</button></td>
                <td className={cell} title={bad ? failed.map(k => (k.path ? label(k.path) : k.message)).join(', ') : undefined}>{bad ? <><Status tone="fail">{name}</Status>{failed.length > 1 && <span className="text-[13px] text-[#525252]"> and {failed.length - 1} more</span>}</>
                  : c.lastStatus === 'PASS' ? <><Status tone="pass">Pass</Status>{note && <span className="text-[13px] text-[#6f6f6f]" title={note}> · {notes[0].message}</span>}</> : <Status tone="draft">Not run</Status>}</td>
                <td className={`${cell} tabular-nums`} title={!bad && first ? `${label(strip(first.path))}: ${expected}` : expected}>{expected}</td>
                <td className={`${cell} tabular-nums ${bad ? 'text-[#a2191f] font-semibold' : ''}`} title={got}>{got}</td>
                {inputKeys.map(k => <td key={k} className={`${cell} tabular-nums`}>{showValue(readPath(c.input, k))}</td>)}
              </tr>);
          })}
          {hidden.length > 0 && <tr><td colSpan={cols} className={`${cell} text-[#525252]`}>{fail ? '' : 'No case fails · '}{hidden.length} that {hidden.length === 1 ? 'does' : 'do'} not fail {hidden.length === 1 ? 'is' : 'are'} hidden <button type="button" className="h-8 px-2 text-[#0f62fe] hover:underline" onClick={() => setFailingOnly(false)}>Show all</button></td></tr>}
        </tbody>
      </table></TableBox>
      {isFetched && !list.length && !all.length && <div className="px-4 py-6 text-[14px] text-[#161616]">{onlyRule ? 'This rule did nothing in any case' : 'No cases yet'}
        {!onlyRule && canWrite && <div className="mt-3 flex flex-wrap gap-2"><Btn kind="tertiary" onClick={() => setImporting(true)}>Import cases</Btn>{own && <Btn kind="ghost" onClick={() => setSel(OWN)}>Try your own input</Btn>}</div>}</div>}
    </div>);

  return (
    <section aria-label="Cases" className="min-w-0 max-w-full">
      {!(bare && open) && <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 min-h-12 pb-2 ${bare ? 'px-4 pt-2' : ''}`}>
        {switcher}
        <span className="flex-1 text-[14px] min-w-0">{broken.length ? <BrokenNote projectId={projectId} broken={broken} /> : list.length && headSlot === undefined ? <PassCount pass={pass} total={list.length} ran={pass + fail > 0} /> : null}</span>
        {list.length > 0 && <button type="button" role="switch" aria-checked={failingOnly} onClick={() => setFailingOnly(!failingOnly)} className="h-10 px-2 flex items-center gap-2 text-[14px] hover:bg-[#e8e8e8]">
          <span aria-hidden className={`w-8 h-4 rounded-full relative ${failingOnly ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${failingOnly ? 'left-[18px]' : 'left-0.5'}`} /></span>Failing only</button>}
        {own && <button type="button" aria-pressed={ownOpen} className={`h-10 px-4 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] ${ownOpen ? 'bg-[#e0e0e0]' : ''}`} onClick={() => setSel(ownOpen ? null : OWN)}>Try your own input</button>}
        {canWrite && <button type="button" className="h-10 px-4 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setImporting(true)}>Import</button>}
        {(list.length > 0 || !!onRun) && <HeadButton slot={headSlot}><Btn disabled={tr.running} onClick={runAll}>{tr.running ? 'Running' : 'Run all'}</Btn></HeadButton>}
      </div>}
      {bare ? (open
        ? <div className="px-4 pb-4"><div className="flex items-center gap-1 h-12"><button type="button" className="h-10 pr-3 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setSel(null)}>All cases</button><h3 className="m-0 flex-1 min-w-0 truncate text-[14px] font-semibold">{selCase?.name}</h3>{walk}</div>{detail}</div>
        : table)
        : <WorkArea width={400} asideTitle={ownOpen ? own!.title : selCase?.name} asideKey={open ? sel! : undefined} asideActions={ownOpen ? own!.actions : walk} onClose={() => setSel(null)} aside={ownOpen ? own!.body : detail}>{table}</WorkArea>}
      {importing && <CaseImport projectId={projectId} topicId={topicId} outputs={outputs} onClose={() => setImporting(false)} />}
    </section>
  );
}
