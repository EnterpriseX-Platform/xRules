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

export function TopicTests({ projectId, topicId, focusId, canWrite = true, outputs, onlyRule, bare }: {
  projectId: string; topicId: string; focusId?: string; canWrite?: boolean; outputs?: { path: string; name: string }[]; onlyRule?: string; bare?: boolean;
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

  return (
    <section className={bare ? 'min-w-0 max-w-full' : 'bg-white border border-[#e0e0e0] min-w-0 max-w-full overflow-hidden'}>
      <div className="flex items-center gap-2 px-4 h-12 border-b border-[#e0e0e0]">
        <h2 className="m-0 flex-1 text-[14px] font-semibold text-[#161616]">Cases</h2>
        {list.length > 0 && <span className="min-w-[150px] text-right text-[13px] tabular-nums text-[#525252]">{run.isPending ? 'Running…' : broken.length ? <BrokenNote projectId={projectId} broken={broken} /> : <><span className="text-[#198038]">{pass} pass</span>{fail ? <> · <span className="text-[#da1e28]">{fail} fail</span></> : null}</>}</span>}
        {list.length > 0 && <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]" disabled={run.isPending} onClick={() => run.mutate()}>Run</button>}
        {canWrite && <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setImporting(true)}>Import</button>}
      </div>
      {canWrite && list.length > 0 && (
        <div className="flex items-center gap-2 px-4 h-10 border-b border-[#e0e0e0] text-[13px]">
          <label className="flex items-center gap-2 flex-1 cursor-pointer"><Tick aria-label="Select all test cases"
            checked={pickedLive.length === list.length} indeterminate={pickedLive.length > 0 && pickedLive.length < list.length}
            onSet={on => setPicked(on ? new Set(list.map(c => c.id)) : new Set())} />{pickedLive.length ? `${pickedLive.length} selected` : 'Select'}</label>
          {pickedLive.length > 0 && <button type="button" disabled={bulk.busy} className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1] disabled:text-[#8d8d8d]" onClick={() => { bulk.removeMany(pickedLive); setPicked(new Set()); }}>Remove {pickedLive.length}</button>}
        </div>
      )}
      {!list.length && <div className="px-4 py-4 text-[14px] text-[#6f6f6f]">No cases yet</div>}
      {fields.length > 0 && (
        <div className="px-4 py-2 border-b border-[#e0e0e0] text-[13px]">
          {/* each expected word: how many cases match; click to see only the cases that miss it */}
          {fields.map(f => <button key={f.path} type="button" aria-pressed={byField === f.path} title={f.ok === f.of ? undefined : 'Show the cases that miss this'}
            onClick={() => setByField(b => (b === f.path ? null : f.path))}
            className={`w-full text-left grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 py-1 items-center hover:bg-[#f4f4f4] ${byField === f.path ? 'bg-[#e0e0e0]' : ''}`}>
            <span className="text-[#161616] break-words min-w-0">{label(String(f.path).replace(/^\$\.?/, ''))}</span>
            <span className={`tabular-nums ${f.ok === f.of ? 'text-[#198038]' : 'text-[#da1e28]'}`}>{f.ok} of {f.of}</span>
            <span className="col-span-2 h-[3px] bg-[#e0e0e0] mt-1"><span className={`block h-full ${f.ok === f.of ? 'bg-[#198038]' : 'bg-[#da1e28]'}`} style={{ width: `${f.of ? (100 * f.ok) / f.of : 0}%` }} /></span>
          </button>)}
          <div className="flex flex-wrap gap-1 pt-1">
            <button type="button" aria-pressed={failingOnly} className={`h-8 px-2 text-[13px] ${failingOnly ? 'bg-[#161616] text-white' : 'text-[#0f62fe] hover:bg-[#e8e8e8]'}`} onClick={() => setFailingOnly(x => !x)}>Failing only</button>
            {byField && <button type="button" className="h-8 px-2 text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setByField(null)}>Missing {label(byField.replace(/^\$\.?/, ''))} · show all</button>}
            <button type="button" className="h-8 px-2 text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setAsTable(false); setAll(a => !a); setOpenSet(new Set()); }}>{all ? 'Collapse all' : 'Expand all'}</button>
            <button type="button" className="h-8 px-2 text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setAsTable(t => !t)}>{asTable ? 'Show as list' : 'Show as table'}</button>
          </div>
        </div>
      )}
      {asTable && fields.length > 0 && (
        <div className="max-h-[70vh] max-w-full overflow-auto">
          <table className="text-[13px] border-collapse">
            <thead className="sticky top-0 bg-[#e0e0e0]"><tr><th className="h-9 px-3 text-left font-semibold whitespace-nowrap">Case</th>{fields.map(f => <th key={f.path} className="h-9 px-3 text-left font-semibold whitespace-nowrap">{label(String(f.path).replace(/^\$\.?/, ''))}</th>)}</tr></thead>
            <tbody>{list.map(c => { const r = c.lastResult || {}; return (
              <tr key={c.id} className="border-b border-[#e0e0e0]"><td className="h-9 px-3 whitespace-nowrap">{c.name}</td>
                {fields.map(f => { const i = (c.expectations || []).findIndex((e: any) => e?.path === f.path); const k = i >= 0 ? (r.checks || [])[i] : null; const e = i >= 0 ? c.expectations[i] : null;
                  return <td key={f.path} className={`h-9 px-3 whitespace-nowrap ${!k ? 'text-[#8d8d8d]' : k.ok ? 'text-[#198038]' : 'text-[#da1e28]'}`}>{!k ? '—' : k.ok ? show(e.value) : `${show(readPath(r.output, e.path))} · expected ${show(e.value)}`}</td>; })}
              </tr>); })}</tbody>
          </table>
        </div>
      )}
      {!asTable && <div className={bare ? '' : 'max-h-[70vh] overflow-auto'}>
        {shownCases.map(c => {
          if (c._removed) return <div key={c.id} className="flex items-center gap-3 px-4 h-10 border-b border-[#e0e0e0] text-[14px] text-[#8d8d8d]"><span className="flex-1 truncate line-through">{c.name}</span><RemovedCell onUndo={() => bulk.undoOne(c)} /></div>;
          const r = c.lastResult || {}; const bad = c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR';
          const trace: any[] = r.output?._trace || [];
          const here = focusId ? trace.find(t => t.id === focusId) : null;
          return (
            <div key={c.id} className="border-b border-[#e0e0e0] last:border-b-0">
              <div className="flex items-center">
              {canWrite && <Tick className="ml-4 h-4 w-4 shrink-0 accent-[#161616]" aria-label={`Select ${c.name}`} checked={picked.has(c.id)} onSet={on => setPicked(s => { const n = new Set(s); on ? n.add(c.id) : n.delete(c.id); return n; })} />}
              <button type="button" className="flex-1 min-w-0 flex items-start gap-3 px-4 py-2 min-h-10 text-left hover:bg-[#f4f4f4]" onClick={() => toggle(c.id)} aria-expanded={isOpen(c.id)}>
                <span className={`w-12 shrink-0 text-[13px] leading-5 ${c.lastStatus === 'PASS' ? 'text-[#198038]' : bad ? 'text-[#da1e28]' : 'text-[#6f6f6f]'}`}>{c.lastStatus === 'PASS' ? 'Pass' : c.lastStatus === 'ERROR' ? 'Error' : bad ? 'Fail' : 'Not run'}</span>
                <span className="flex-1 min-w-0">
                  <span className="block truncate text-[14px] text-[#161616]">{c.name}{here?.lines?.length ? <span className="ml-2 text-[12px] text-[#525252] tabular-nums">{here.lines.map((n: number, k: number) => `line ${n}${here.from?.[k] ? ` · ${here.from[k]}` : ''}`).join(', ')}</span> : null}</span>
                  {bad && !isOpen(c.id) && (r.checks || []).map((k: any, i: number) => { const e = (c.expectations || [])[i]; if (k.ok) return null;
                    return <span key={i} className="block text-[12px] text-[#da1e28] break-words">{e?.path ? `${label(String(e.path).replace(/^\$\.?/, ''))}: expected ${show(e.value)} · got ${show(readPath(r.output, e.path))}` : k.message}</span>; })}
                </span>
              </button>
              </div>
              {isOpen(c.id) && (
                <div className="px-4 pb-3 text-[13px] space-y-2">
                  <Link href={`/p/${projectId}/why?topic=${topicId}&case=${c.id}`} className="inline-block text-[13px]">Why this result</Link>
                  {(r.checks || []).map((k: any, i: number) => {
                    const e = (c.expectations || [])[i];
                    return e?.path ? (
                      <div key={i} className="grid grid-cols-[1fr_auto] gap-x-3">
                        <span className="text-[#525252]">{label(String(e.path).replace(/^\$\.?/, ''))}</span>
                        <span className={k.ok ? 'text-[#198038]' : 'text-[#da1e28]'}>{k.ok ? show(e.value) : `${show(readPath(r.output, e.path))} · expected ${show(e.value)}`}</span>
                      </div>
                    ) : <div key={i} className="text-[#da1e28]">{k.message}</div>;
                  })}
                  {trace.length > 0 && <div className="pt-1 text-[#525252] space-y-1">{trace.map(t => <div key={t.id} className={`break-words ${t.id === focusId ? 'text-[#161616]' : ''}`}>
                    <span className="font-semibold">{t.name}</span>{t.version ? <span className="text-[12px] text-[#6f6f6f] tabular-nums"> v{t.version} {t.state === 'published' ? 'live' : t.state || ''}</span> : null}: {t.error ? <span className="text-[#da1e28]">{t.error}</span> : t.lines ? (t.lines.length ? t.lines.map((n: number, k: number) => `line ${n}${t.from?.[k] ? ` (${t.from[k]})` : ''}`).join(', ') : 'no line') : workedOut(t.output, label)}
                    {t.added?.length ? <span> · added {t.added.join(' ')}</span> : null}
                    {t.cleared?.length ? <span> · cleared {t.cleared.join(' ')}</span> : null}
                    {t.decision ? <span> · decision set to {t.decision}</span> : null}
                    {t.overrides?.length ? <span className="text-[#8e6a00]"> · {t.overrides.map((o: any) => `${label(o.word)} replaces the value from ${o.earlier}`).join(' · ')}</span> : null}
                    {t.lineErrors && Object.entries(t.lineErrors).map(([w, e]: [string, any]) => <div key={w} className="text-[#da1e28]">line {e?.line} {/^line \d+$/.test(w) ? '' : label(w)}: {e?.dependsOn ? `depends on ${label(e.dependsOn)} (error)` : e?.error}{dev && e?.detail ? ` (${e.detail})` : ''}</div>)}
                  </div>)}</div>}
                </div>
              )}
            </div>
          );
        })}
      </div>}
      {importing && <CaseImport projectId={projectId} topicId={topicId} outputs={outputs} onClose={() => setImporting(false)} />}
    </section>
  );
}
const readPath = (o: any, p: string) => String(p).replace(/^\$\.?/, '').split('.').filter(Boolean).reduce((a, k) => a?.[k], o);
/** What a calculation worked out for this case: "employee income 36,600 · ever reject 1". */
function workedOut(o: any, label: (p: string) => string) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return show(o);
  const xs = Object.entries(o).filter(([k]) => !k.startsWith('_'));
  if (!xs.length) return 'nothing worked out';
  return xs.map(([k, v]) => `${label(k)} ${typeof v === 'number' ? (Math.round(v * 1e6) / 1e6).toLocaleString('en-US') : show(v)}`).join(' · ');
}
