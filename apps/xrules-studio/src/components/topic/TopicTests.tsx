'use client';
// The topic's test cases beside the editor: run the whole topic for each case after every save and show pass / fail,
// what came out against what was expected, and which lines of which decision fired.
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { api } from '@/lib/api';
import { Tick } from '@/lib/tick';
import { useTerms } from '@/lib/terms';
import { CaseImport } from '@/components/test/CaseImport';
import { useBulkRemove, RemovedCell } from '@/lib/listRemove';
import { useDevMode } from '@/lib/devmode';
import { PassCount } from '@/components/ui/frame';

const show = (v: any) => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? (v.length ? v.join(' ') : '—') : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** Lines that errored in the last run, across all cases: one erroring line fails every case, so the count of
 *  failing cases says nothing; these are what to fix. */
export function brokenLines(cases: any[]): { ruleId: string; name: string; line?: number; error: string; detail?: string }[] {
  const out = new Map<string, { ruleId: string; name: string; line?: number; error: string; detail?: string }>();
  for (const c of cases) for (const t of c?.lastResult?.output?._trace || []) {
    if (!t?.id) continue;
    if (t.lineErrors) for (const e of Object.values(t.lineErrors) as any[]) { if (e?.dependsOn) continue; const k = `${t.id}:${e?.line}`; if (!out.has(k)) out.set(k, { ruleId: t.id, name: t.name, line: e?.line, error: String(e?.error || ''), detail: e?.detail }); }
    else if (t.error && !out.has(`${t.id}:`)) out.set(`${t.id}:`, { ruleId: t.id, name: t.name, error: String(t.error) });
  }
  return Array.from(out.values());
}

/** "1 line has an error · tests can't run", linking to the first broken line. */
function BrokenNote({ projectId, broken }: { projectId: string; broken: ReturnType<typeof brokenLines> }) {
  const b = broken[0]; const [dev] = useDevMode();
  return (
    <span className="text-[#da1e28]">{broken.length} line{broken.length === 1 ? ' has' : 's have'} an error · tests can't run · <Link href={`/p/${projectId}/rules/${b.ruleId}`} title={dev && b.detail ? `${b.error} (${b.detail})` : b.error} className="text-[#0f62fe]">{b.name}{b.line ? ` line ${b.line}` : ''}</Link></span>
  );
}

/** Whether a rule did anything for a case in its last topic run: matched lines, added or cleared reasons, set the
 *  outcome, or worked out a value. */
export function appliedIn(c: any, ruleId: string): boolean {
  const tr: any[] = c?.lastResult?.output?._trace || [];
  const t = tr.find(x => x?.id === ruleId);
  if (!t || t.error) return false;
  if (t.lines) return t.lines.length > 0 || !!t.added?.length || !!t.cleared?.length || t.decision !== undefined;
  if (t.added?.length || t.cleared?.length || t.decision !== undefined) return true;
  const o = t.output;
  return !!o && typeof o === 'object' && Object.values(o).some(v => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length));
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
        <div role="dialog" aria-label="Case results" className="fixed top-12 right-0 bottom-0 z-40 w-[480px] max-w-full bg-white border-l border-[#e0e0e0] shadow-[-2px_0_6px_rgba(0,0,0,.15)] flex flex-col">
          <div className="flex items-center gap-2 pl-4 pr-1 h-12 border-b border-[#e0e0e0] shrink-0">
            <h2 className="m-0 flex-1 text-[16px] text-[#161616]">{focus && onlyBox ? `Cases where ${focus.name} applied` : 'Case results'}</h2>
            {focus && <button type="button" aria-pressed={onlyBox} className={`h-8 px-2 text-[13px] ${onlyBox ? 'bg-[#161616] text-white' : 'text-[#0f62fe] hover:bg-[#e8e8e8]'}`} onClick={() => setOnlyBox(x => !x)}>Only {focus.name}</button>}
            <button type="button" aria-label="Close case results" className="h-10 w-10 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8]" onClick={() => setOpen(false)}><X className="h-4 w-4" /></button>
          </div>
          <div className="flex-1 overflow-y-auto">
            <TopicTests projectId={projectId} topicId={topicId} canWrite={canWrite} outputs={outputs} focusId={focus?.id} onlyRule={onlyBox ? focus?.id : undefined} bare />
          </div>
        </div>
      )}
    </>
  );
}

export function TopicTests({ projectId, topicId, focusId, canWrite = true, outputs, onlyRule, bare, custom, keyInputs }: {
  projectId: string; topicId: string; focusId?: string; canWrite?: boolean; outputs?: { path: string; name: string }[]; onlyRule?: string; bare?: boolean;
  /** "+ Try your own input": its form, shown in the right panel */ custom?: React.ReactNode; /** the 3-5 inputs shown as columns (default: the first four) */ keyInputs?: string[];
}) {
  const qc = useQueryClient();
  const { label } = useTerms(projectId); const [dev] = useDevMode();
  const [openSet, setOpenSet] = useState<Set<string>>(new Set());
  const [all, setAll] = useState(false);
  const [asTable, setAsTable] = useState(false);
  const isOpen = (id: string) => all || openSet.has(id);
  const toggle = (id: string) => setOpenSet(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const [importing, setImporting] = useState(false);
  const { data: cases = [] } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topicId}`) });
  const tr = useTopicRun(projectId, topicId);
  const run = { isPending: tr.running, mutate: tr.run };
  void qc;
  const [failingOnly, setFailingOnly] = useState(false);
  const [byField, setByField] = useState<string | null>(null);
  const failsField = (c: any, path: string) => (c.expectations || []).some((e: any, i: number) => e?.path === path && c.lastResult?.checks?.[i] && !c.lastResult.checks[i].ok);
  const allCases = cases as any[];
  const inBox = (c: any) => !onlyRule || appliedIn(c, onlyRule);
  const shownCases = allCases.filter(c => c._removed || (inBox(c) && (!failingOnly || c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR') && (!byField || failsField(c, byField))));
  const list = allCases.filter(c => !c._removed);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const bulk = useBulkRemove<any>({ queryKey: ['topic-tests', topicId], also: [['topics', projectId]], noun: 'test case',
    remove: rows => api.post('/platform/tests/remove', { ids: rows.map(r => r.id) }), restore: rows => api.post('/platform/tests/restore', { ids: rows.map(r => r.id) }) });
  const pickedLive = list.filter(c => picked.has(c.id));
  // per expected field: how many of the cases that were run match it
  const fields: { path: string; ok: number; of: number }[] = [];
  for (const c of list) {
    const checks: any[] = c.lastResult?.checks || [];
    (c.expectations || []).forEach((e: any, i: number) => {
      if (!e?.path || !checks[i]) return;
      if (onlyRule && !appliedIn(c, onlyRule)) return;
      let f = fields.find(x => x.path === e.path); if (!f) fields.push(f = { path: e.path, ok: 0, of: 0 });
      f.of++; if (checks[i].ok) f.ok++;
    });
  }
  const pass = list.filter(c => c.lastStatus === 'PASS').length; const fail = list.filter(c => c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR').length;
  const broken = brokenLines(list);

  // one table: Case | key inputs | Expected | Actual | Result; the explanation opens on the right, titled by its case
  const leafKeys = (o: any, pre = ''): string[] => !o || typeof o !== 'object' || Array.isArray(o) ? [pre] : Object.entries(o).flatMap(([k, v]) => leafKeys(v, pre ? `${pre}.${k}` : k));
  const inputKeys = keyInputs?.length ? keyInputs : Array.from(new Set(list.flatMap(c => leafKeys(c.input || {}).filter(Boolean)))).slice(0, 4);
  const [sel, setSel] = useState<string | null>(null);
  const selCase = list.find(c => c.id === sel);
  const firstBad = (c: any) => { const r = c.lastResult || {}; const i = (r.checks || []).findIndex((k: any) => !k.ok); return i >= 0 ? { e: (c.expectations || [])[i], k: r.checks[i], out: readPath(r.output, (c.expectations || [])[i]?.path || '') } : null; };
  const firstExp = (c: any) => (c.expectations || [])[0];
  const allPicked = list.length > 0 && pickedLive.length === list.length;
  return (
    <section className={bare ? 'min-w-0 max-w-full' : 'bg-white border border-[#e0e0e0] min-w-0 max-w-full'}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 min-h-12 py-2 border-b border-[#e0e0e0]">
        <h2 className="m-0 text-[14px] font-semibold text-[#161616]">Cases</h2>
        <span className="text-[13px] flex-1">{run.isPending ? 'Running…' : broken.length ? <BrokenNote projectId={projectId} broken={broken} /> : list.length ? <PassCount pass={pass} total={list.length} ran={pass + fail > 0} /> : null}</span>
        {list.length > 0 && <button type="button" role="switch" aria-checked={failingOnly} onClick={() => setFailingOnly(x => !x)} className="h-8 px-2 flex items-center gap-2 text-[13px] hover:bg-[#e8e8e8]">
          <span aria-hidden className={`w-8 h-4 rounded-full relative ${failingOnly ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${failingOnly ? 'left-[18px]' : 'left-0.5'}`} /></span>Show failing only</button>}
        {canWrite && <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setImporting(true)}>Import</button>}
        {list.length > 0 && <button type="button" data-kind="primary" className="h-8 px-4 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-40" disabled={run.isPending} onClick={() => run.mutate()}>Run all</button>}
      </div>
      {pickedLive.length > 0 && <div className="flex items-center h-10 bg-[#0f62fe] text-white text-[14px]"><span className="px-4 flex-1">{pickedLive.length} selected</span>
        <button type="button" disabled={bulk.busy} className="h-10 px-4 hover:bg-[#0353e9]" onClick={() => { bulk.removeMany(pickedLive); setPicked(new Set()); }}>Remove</button>
        <button type="button" className="h-10 px-4 hover:bg-[#0353e9]" onClick={() => setPicked(new Set())}>Cancel</button></div>}
      <div className={`grid ${sel ? 'lg:grid-cols-[minmax(0,1fr)_380px]' : ''}`}>
        <div className="min-w-0 max-h-[70vh] overflow-auto">
          <table className="w-full text-[13px]">
            <thead className="sticky top-0 z-[1] bg-[#e0e0e0]"><tr className="text-left">
              {canWrite && <th className="w-10 px-4 bg-[#e0e0e0]"><Tick aria-label="Select all test cases" checked={allPicked} indeterminate={pickedLive.length > 0 && !allPicked} onSet={on => setPicked(on ? new Set(list.map(c => c.id)) : new Set())} /></th>}
              <th className="h-10 px-3 font-semibold bg-[#e0e0e0]">Case</th>
              {inputKeys.map(k => <th key={k} className="h-10 px-3 font-semibold bg-[#e0e0e0] whitespace-nowrap">{label(k)}</th>)}
              <th className="h-10 px-3 font-semibold bg-[#e0e0e0]">Expected</th><th className="h-10 px-3 font-semibold bg-[#e0e0e0]">Actual</th><th className="h-10 px-3 font-semibold bg-[#e0e0e0]">Result</th>
            </tr></thead>
            <tbody>
              {!list.length && <tr><td colSpan={inputKeys.length + 5} className="px-4 py-4 text-[14px] text-[#6f6f6f]">No cases yet</td></tr>}
              {shownCases.map(c => {
                if (c._removed) return <tr key={c.id} className="border-t border-[#e0e0e0] text-[#8d8d8d]"><td colSpan={inputKeys.length + 5} className="px-4 h-10"><span className="line-through mr-3">{c.name}</span><RemovedCell onUndo={() => bulk.undoOne(c)} /></td></tr>;
                const bad = c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR'; const fb = bad ? firstBad(c) : null; const ex = fb?.e || firstExp(c);
                const actual = fb ? fb.out : ex ? readPath(c.lastResult?.output, ex.path) : undefined;
                return (
                  <tr key={c.id} onClick={() => setSel(s => s === c.id ? null : c.id)} className={`border-t border-[#e0e0e0] cursor-pointer hover:bg-[#e8e8e8] ${sel === c.id ? 'bg-[#e0e0e0]' : ''}`}>
                    {canWrite && <td className="px-4 w-10" onClick={e => e.stopPropagation()}><Tick aria-label={`Select ${c.name}`} checked={picked.has(c.id)} onSet={on => setPicked(s => { const n = new Set(s); on ? n.add(c.id) : n.delete(c.id); return n; })} /></td>}
                    <td className="h-10 px-3 text-[14px] text-[#161616]">{c.name}</td>
                    {inputKeys.map(k => <td key={k} className="px-3 tabular-nums whitespace-nowrap">{show(readPath(c.input, k))}</td>)}
                    <td className="px-3 whitespace-nowrap">{ex ? <>{ex.path && <span className="text-[#6f6f6f]">{label(String(ex.path).replace(/^\$\.?/, ''))} </span>}{show(ex.value)}</> : '—'}</td>
                    <td className={`px-3 whitespace-nowrap ${fb ? 'bg-[#fff1f1] text-[#a2191f] font-semibold' : ''}`}>{c.lastStatus === 'PENDING' || !c.lastResult ? '—' : show(actual)}</td>
                    <td className="px-3 whitespace-nowrap" data-status={bad ? 'fail' : undefined}>{c.lastStatus === 'PASS' ? <span className="st st-pass"><span aria-hidden className="st-mark" />Pass</span> : bad ? <span className="st st-fail"><span aria-hidden className="st-mark" />{c.lastStatus === 'ERROR' ? 'Error' : `Fail · ${fb?.e?.path ? label(String(fb.e.path).replace(/^\$\.?/, '')) : 'check'}`}</span> : <span className="text-[#6f6f6f]">Not run</span>}</td>
                  </tr>);
              })}
              {custom && <tr onClick={() => setSel(s => s === '__custom' ? null : '__custom')} className={`border-t border-[#e0e0e0] cursor-pointer hover:bg-[#e8e8e8] ${sel === '__custom' ? 'bg-[#e0e0e0]' : ''}`}><td colSpan={inputKeys.length + 5} className="h-10 px-4 text-[14px] text-[#0f62fe]">+ Try your own input</td></tr>}
            </tbody>
          </table>
        </div>
        {sel && <aside className="border-t lg:border-t-0 lg:border-l border-[#e0e0e0] p-4 text-[13px] space-y-3 max-h-[70vh] overflow-auto">
          <div className="flex items-start gap-2"><h3 className="m-0 flex-1 text-[16px] text-[#161616]">{sel === '__custom' ? 'Your own input' : `Case: ${selCase?.name || ''}`}</h3><button type="button" aria-label="Close" onClick={() => setSel(null)} className="h-8 w-8 flex items-center justify-center hover:bg-[#e8e8e8]"><X className="h-4 w-4" /></button></div>
          {sel === '__custom' ? custom : selCase && (() => { const r = selCase.lastResult || {}; const trace: any[] = r.output?._trace || []; return (<>
            {(r.checks || []).map((k: any, i: number) => { const e = (selCase.expectations || [])[i]; return e?.path ? (
              <div key={i} className="grid grid-cols-[1fr_auto] gap-x-3"><span className="text-[#525252]">{label(String(e.path).replace(/^\$\.?/, ''))}</span>
                <span className={k.ok ? 'text-[#198038]' : 'text-[#da1e28]'}>{k.ok ? `${show(e.value)} · matches` : `${show(readPath(r.output, e.path))} · expected ${show(e.value)}`}</span></div>) : <div key={i} className="text-[#da1e28]">{k.message}</div>; })}
            {trace.length > 0 && <div><div className="text-[12px] text-[#525252] mb-1">How it was decided</div><ol className="m-0 pl-5 space-y-1.5">{trace.map(t => (
              <li key={t.id} className="break-words"><span className="font-semibold text-[#161616]">{t.name}</span>{' '}
                {t.error ? <span className="text-[#da1e28]">could not run: {t.error}</span> : t.lines?.length ? <>used {t.lines.map((n: number, i: number) => <span key={n}>{i ? ', ' : ''}<Link href={`/p/${projectId}/rules/${t.id}?line=${n}`}>line {n}</Link></span>)}</> : t.output && typeof t.output === 'object' ? <>worked out {Object.entries(t.output).filter(([k]) => /^[A-Z]/.test(k)).slice(0, 3).map(([k, v]) => `${label(k)} ${show(v)}`).join(', ') || 'its values'}</> : <>no line applied</>}
                {t.added?.length ? <> · set {t.added.join(', ')}</> : null}{t.decision ? <> · decision {t.decision}</> : null}</li>))}</ol></div>}
            <Link href={`/p/${projectId}/why?topic=${topicId}&case=${selCase.id}`} className="inline-block">Open full explanation</Link>
          </>); })()}
        </aside>}
      </div>
      {importing && <CaseImport projectId={projectId} topicId={topicId} outputs={outputs} onClose={() => setImporting(false)} />}
    </section>
  );
}
const readPath = (o: any, p: string) => { const k = String(p).replace(/^\$\.?/, ''); if (o && typeof o === 'object' && k in o) return o[k]; return k.split('.').filter(Boolean).reduce((a, x) => a?.[x], o); };
/** What a calculation worked out for this case: "employee income 36,600 · ever reject 1". */
function workedOut(o: any, label: (p: string) => string) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return show(o);
  const xs = Object.entries(o).filter(([k]) => !k.startsWith('_'));
  if (!xs.length) return 'nothing worked out';
  return xs.map(([k, v]) => `${label(k)} ${typeof v === 'number' ? (Math.round(v * 1e6) / 1e6).toLocaleString('en-US') : show(v)}`).join(' · ');
}
