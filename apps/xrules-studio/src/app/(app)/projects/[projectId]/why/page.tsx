'use client';
import { lastCase, rememberCase } from '@/lib/carry';
// Why a case got its result: pick a case (by name or by pasting the application data), then read the run in plain
// words: the data used, one line per step (what fired, reasons added or cleared, values worked out), outcome vs expected.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { notYours } from '@/components/layout/NoView';
import { useTerms } from '@/lib/terms';
import { PageHead } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useReasons } from '@/components/vocab/ReasonCodes';
import { topicWords, useTopicLinks } from '@/components/topic/TopicJourney';
import { StepLinks } from '@/components/test/SetBy';
import { linkCls, stepHref } from '@/components/topic/step-link';
import { answerRows, gaveReason, isBlank, setBy } from '@/lib/product-test';

const show = (v: any) => v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? (v.length ? v.join(', ') : '—') : typeof v === 'number' ? (Math.round(v * 1e4) / 1e4).toLocaleString('en-US') : typeof v === 'object' ? JSON.stringify(v) : String(v);
const flat = (o: any, pre = ''): [string, any][] => !o || typeof o !== 'object' || Array.isArray(o) ? [[pre, o]] : Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' && !Array.isArray(v) ? flat(v, pre ? `${pre}.${k}` : k) : [[pre ? `${pre}.${k}` : k, v] as [string, any]]);
const box = 'h-10 w-full bg-[#f4f4f4] border-b border-[#8d8d8d] px-3 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';

export default function WhyPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const sp = useSearchParams(); const router = useRouter();
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  // the product last worked on, else the one with cases changed most recently
  const lastKey = `xr-last-topic:${projectId}`;
  const remembered = (() => { try { return typeof window !== 'undefined' ? localStorage.getItem(lastKey) || '' : ''; } catch { return ''; } })();
  const withCases = [...(topics as any[])].filter(t => (t.tests?.total || 0) > 0).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const topicId = sp?.get('topic') || (topics as any[]).find(t => t.id === remembered)?.id || withCases[0]?.id || (topics as any[])[0]?.id || '';
  useEffect(() => { if (topicId) try { localStorage.setItem(lastKey, topicId); } catch {} }, [topicId, lastKey]);
  // the case last looked at in this project (from a test tab, test results or here) unless the link names one
  const remCase = typeof window !== 'undefined' ? lastCase(projectId) : '';
  const caseId = sp?.get('case') || ((cases0: any[]) => cases0.some(c => c.id === remCase) ? remCase : '')((globalThis as any).__xrCases?.[topicId] || []);
  useEffect(() => { if (caseId) rememberCase(projectId, caseId); }, [projectId, caseId]);
  const go = (q: Record<string, string>) => router.replace(`/p/${projectId}/why?${new URLSearchParams({ topic: topicId, ...q }).toString()}`, { scroll: false });
  const { data: topic, error: topicErr } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`), enabled: !!topicId });
  const { data: cases = [] } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topicId}`).then(r => { ((globalThis as any).__xrCases ||= {})[topicId] = r; return r; }), enabled: !!topicId });
  const [q, setQ] = useState(''); const [mode, setMode] = useState<'case' | 'paste'>('case'); const [paste, setPaste] = useState(''); const [pasteErr, setPasteErr] = useState<string | null>(null);
  const picked = (cases as any[]).find(c => c.id === caseId);
  const run = useMutation({ meta: { silent: true }, mutationFn: (input: any) => api.post<any>(`/platform/topics/${topicId}/run`, { input }) });
  const [input, setInput] = useState<any>(null);
  useEffect(() => { if (picked) { setInput(picked.input || {}); run.mutate(picked.input || {}); } }, [picked?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const found = (cases as any[]).filter(c => !c._removed && (!q.trim() || String(c.name).toLowerCase().includes(q.trim().toLowerCase()) || String(c.id) === q.trim()));
  const tryPaste = () => { try { const v = JSON.parse(paste); setPasteErr(null); setInput(v); go({}); run.mutate(v); } catch { setPasteErr('This is not application data in JSON'); } };

  return (
    <div className="page-pad">
      <PageHead title="Why this result" />
      <div className="grid gap-8 lg:grid-cols-[320px_minmax(0,1fr)]">
        <section className="min-w-0 space-y-3">
          <div><div className="text-[12px] text-[#525252] mb-1">Product</div>
            <Dropdown value={topicId} options={(topics as any[]).map(t => ({ value: t.id, label: t.name, hint: t.product || undefined }))} onChange={v => router.replace(`/p/${projectId}/why?topic=${v}`, { scroll: false })} /></div>
          <div className="flex border-b border-[#e0e0e0] text-[14px]">
            {(['case', 'paste'] as const).map(m => <button key={m} type="button" aria-pressed={mode === m} onClick={() => setMode(m)} className={`h-10 px-3 -mb-px border-b-2 ${mode === m ? 'border-[#0f62fe] text-[#161616] font-semibold' : 'border-transparent text-[#525252] hover:text-[#161616]'}`}>{m === 'case' ? 'Find a case' : 'Paste application data'}</button>)}
          </div>
          {mode === 'case' ? (<>
            <input aria-label="Case name or ID" placeholder="Case name or ID" className={box} value={q} onChange={e => setQ(e.target.value)} />
            <div className="bg-white border border-[#e0e0e0] max-h-[420px] overflow-y-auto">
              {found.slice(0, 50).map(c => (
                <button key={c.id} type="button" onClick={() => go({ case: c.id })} className={`w-full text-left flex items-center gap-3 px-3 h-10 border-b border-[#e0e0e0] last:border-b-0 text-[14px] ${c.id === caseId ? 'bg-[#edf5ff]' : 'hover:bg-[#f4f4f4]'}`}>
                  <span className="flex-1 truncate">{c.name}</span>
                  <span className={`text-[13px] ${c.lastStatus === 'PASS' ? 'text-[#198038]' : c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR' ? 'text-[#da1e28]' : 'text-[#6f6f6f]'}`}>{c.lastStatus === 'PASS' ? 'Pass' : c.lastStatus === 'FAIL' ? 'Fail' : c.lastStatus === 'ERROR' ? 'Error' : 'Not run'}</span>
                </button>))}
              {!found.length && <div className="px-3 py-3 text-[14px] text-[#6f6f6f]">{(cases as any[]).length ? 'No case matches' : 'No cases for this product'}</div>}
              {found.length > 50 && <div className="px-3 py-2 text-[13px] text-[#525252]">First 50 of {found.length}; type to narrow</div>}
            </div>
          </>) : (<>
            <textarea aria-label="Application data" rows={12} value={paste} onChange={e => setPaste(e.target.value)} placeholder='{ "Application": { "AgeInYear": 35 } }'
              className="w-full px-3 py-2 bg-[#f4f4f4] border-b border-[#8d8d8d] text-[13px] font-mono outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" />
            {pasteErr && <div className="text-[14px] text-[#da1e28]">{pasteErr}</div>}
            <button type="button" disabled={!paste.trim() || !topicId} className="h-9 rounded px-3.5 text-[13px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-40" onClick={tryPaste}>Run</button>
          </>)}
        </section>
        <section className="min-w-0">
          {notYours(topicErr) && <div data-testid="no-view" className="bg-white border border-[#e0e0e0] px-5 py-6 text-[14px] text-[#161616]">{notYours(topicErr)}</div>}
          {!input && !topicErr && <div className="bg-white border border-[#e0e0e0] px-5 py-6 text-[14px] text-[#525252]">Pick a case or paste application data</div>}
          {input && topic && <Trace projectId={projectId} topic={topic} input={input} res={run.data} running={run.isPending} error={run.error ? String((run.error as any).message) : null} expected={picked?.expectations} name={picked?.name} caseId={picked?.id} />}
        </section>
      </div>
    </div>
  );
}

function Trace({ projectId, topic, input, res, running, error, expected, name, caseId }: { projectId: string; topic: any; input: any; res: any; running: boolean; error: string | null; expected?: any[]; name?: string; caseId?: string }) {
  const { label, terms } = useTerms(projectId);
  const { data: reasons = [] } = useReasons(projectId);
  const { data: links } = useTopicLinks(topic);
  const [allIn, setAllIn] = useState(false);
  const rtext = (c: string) => { const r = (reasons as any[]).find(x => x.code === c); return r ? `${c} ${r.text}` : c; };
  // the data the decision reads, in the case's values
  const used = useMemo(() => {
    const names = new Set(topicWords(topic, links).map(w => w.name));
    const paths = new Set(terms.filter(t => names.has(t.term)).map(t => t.path.toLowerCase()));
    const all = flat(input).filter(([k]) => k);
    const hit = all.filter(([k]) => paths.has(k.toLowerCase()) || paths.has(k.split('.').pop()!.toLowerCase()));
    return { hit, total: all.length };
  }, [topic, links, terms, input]);
  const ds: any[] = topic.decisions || [];
  const stages: any[] = topic.shape === 'steps' ? topic.stages || [] : [];
  const trace: any[] = res?.trace || [];
  const stepOf = (id: string) => stages.find(s => s.items.includes(id))?.name;
  const out = res?.output || {};
  const href = (id: string) => { const d = ds.find(x => x.id === id); return d?.kind === 'flow' ? `/p/${projectId}/flows/${id}` : `/p/${projectId}/rules/${id}`; };
  const valuesOf = (o: any) => !o || typeof o !== 'object' || Array.isArray(o) ? [] : Object.entries(o).filter(([k]) => !k.startsWith('_') && !['reasons', 'reason', 'clear', 'setDecision', 'lines', 'reasonText', 'outcome', 'decisionResult'].includes(k));
  const exp = (expected || []).filter((e: any) => e?.path);
  const got = (p: string) => String(p).replace(/^\$\.?/, '').split('.').filter(Boolean).reduce((a: any, k) => a?.[k], out);
  const same = (a: any, b: any) => JSON.stringify(Array.isArray(a) ? [...a].map(String).sort() : String(a ?? '')) === JSON.stringify(Array.isArray(b) ? [...b].map(String).sort() : String(b ?? ''));
  const H = ({ children }: { children: React.ReactNode }) => <h2 className="m-0 mb-2 text-[16px] text-[#161616]">{children}</h2>;
  const shownIn = allIn ? used.hit : used.hit.slice(0, 10);
  const [detail, setDetail] = useState(false);
  const named = (k: string) => terms.some(x => x.path === k || x.term === k) || exp.some((e: any) => String(e.path).replace(/^\$\.?/, '') === k);
  // each value of the answer with the rule line that set it, as the trace holds it
  const at = { projectId, decisions: ds, caseId }; const [allOut, setAllOut] = useState(false);
  const row = 'flex gap-3 px-4 py-2 border-b border-[#e0e0e0] last:border-b-0'; const name0 = 'w-[140px] shrink-0 text-[#525252]';
  const from = (path: string) => { const by = trace.length ? setBy(trace, path) : []; return by.length > 0 && <div className="text-[13px] text-[#525252]">Set by <StepLinks steps={by} path={path} {...at} /></div>; };
  const worked = answerRows(out).filter(([k, v]) => !['outcome', 'decisionResult', 'reasons', 'reasonText', 'reason', 'clear', 'setDecision', 'lines'].includes(k) && !isBlank(v) && named(k));
  // one line per step: reasons given or taken back, the outcome set, and the named values it worked out (not helpers)
  const lines = useMemo(() => {
    const groups: { name: string; items: any[] }[] = [];
    for (const t of trace) { const g = stepOf(t.id) || t.name; const last = groups[groups.length - 1]; if (last && last.name === g) last.items.push(t); else groups.push({ name: g, items: [t] }); }
    return groups.map(g => {
      const err = g.items.find(t => t.error);
      const added = g.items.flatMap(t => t.added || []); const cleared = g.items.flatMap(t => t.cleared || []); const dec = g.items.map(t => t.decision).filter(Boolean).pop();
      const vals = g.items.flatMap(t => valuesOf(t.output)).filter(([k]) => named(k));
      const parts = [
        ...(err ? [`stopped in ${err.name}: ${err.error}`] : []),
        ...(added.length ? [`gave ${added.map(rtext).join(', ')}`] : []),
        ...(cleared.length ? [`took back ${cleared.join(', ')}`] : []),
        ...(dec ? [`set the outcome to ${dec}`] : []),
        ...vals.slice(0, 3).map(([k, v]) => `${label(k)} ${show(v)}`),
      ];
      return { name: g.name, error: !!err, text: parts.length ? parts.join(' · ') : 'no reason given' };
    });
  }, [trace, terms, reasons]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="space-y-6">
      {name && <div className="text-[14px] text-[#525252]">Case {name}</div>}
      {running && <div className="text-[14px] text-[#525252]">Running</div>}
      {error && <div className="text-[14px] text-[#da1e28]">{error}</div>}
      {res && <div>
        <H>{exp.length ? 'Outcome against expected' : 'Outcome'}</H>
        <div className="bg-white border border-[#e0e0e0] text-[14px]">
          <div className={row}><span className={name0}>Outcome</span><span className="min-w-0"><span className="font-semibold">{show(out.outcome)}</span>{out.decisionResult && out.decisionResult !== out.outcome && <span className="text-[#525252]"> sent as {show(out.decisionResult)}</span>}{from('outcome')}</span></div>
          <div className={row}><span className={name0}>Reasons</span><span className="min-w-0">{(out.reasons || []).length ? (out.reasons as string[]).map(r => { const by = gaveReason(trace, r); return <div key={r}>{rtext(r)}{by.length > 0 && <span className="text-[13px] text-[#525252]"> · <StepLinks steps={by} path="reasons" {...at} /></span>}</div>; }) : 'None'}</span></div>
          {exp.map((e: any, i: number) => { const g = got(e.path); const ok = same(g, e.value); const miss = Array.isArray(e.value) && Array.isArray(g) ? (e.value as any[]).filter(x => !g.map(String).includes(String(x))) : []; const extra = Array.isArray(e.value) && Array.isArray(g) ? g.filter((x: any) => !(e.value as any[]).map(String).includes(String(x))) : [];
            return <div key={i} className={row}><span className={name0}>Expected {label(String(e.path).replace(/^\$\.?/, ''))}</span>
              <span className="min-w-0"><span className={ok ? 'text-[#198038]' : 'text-[#da1e28]'}>{ok ? `${show(e.value)} · matches` : <>{show(e.value)} · got {show(g)}{miss.length ? <div>Missing {miss.map(String).map(rtext).join(' · ')}</div> : null}{extra.length ? <div>Not expected {extra.map(String).map(rtext).join(' · ')}</div> : null}</>}</span>{!['outcome', 'reasons'].includes(String(e.path).replace(/^\$\.?/, '')) && from(e.path)}</span></div>; })}
        </div>
      </div>}
      {worked.length > 0 && <div>
        <H>Values worked out · {worked.length}</H>
        <div className="bg-white border border-[#e0e0e0] text-[14px]">
          {(allOut ? worked : worked.slice(0, 8)).map(([k, v]) => <div key={k} className={row}><span className="w-[220px] shrink-0 text-[#525252] break-words" title={k}>{label(k)}</span><span className="w-[160px] shrink-0 tabular-nums break-words">{show(v)}</span><span className="min-w-0 text-[13px] text-[#525252] break-words"><StepLinks steps={setBy(trace, k)} path={k} {...at} /></span></div>)}
        </div>
        {worked.length > 8 && <button type="button" className="mt-1 h-8 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setAllOut(x => !x)}>{allOut ? 'Show fewer' : `Show all ${worked.length}`}</button>}
      </div>}
      <div>
        <H>What came in · {used.hit.length} of {used.total} values used</H>
        <div className="bg-white border border-[#e0e0e0] grid sm:grid-cols-2">
          {shownIn.map(([k, v]) => <div key={k} className="flex gap-3 px-4 h-10 items-center border-b border-[#e0e0e0] text-[14px]"><span className="flex-1 truncate text-[#525252]">{label(k.split('.').pop()!)}</span><span className="tabular-nums">{show(v)}</span></div>)}
        </div>
        {!used.hit.length && <div className="bg-white border border-[#e0e0e0] px-4 py-3 text-[14px] text-[#6f6f6f]">The rules read none of this data</div>}
        {used.hit.length > 10 && <button type="button" className="mt-1 h-8 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setAllIn(x => !x)}>{allIn ? 'Show fewer' : `Show all ${used.hit.length}`}</button>}
      </div>
      <div>
        <H>What happened · {lines.length} step{lines.length === 1 ? '' : 's'}</H>
        <ol className="m-0 p-0 list-none bg-white border border-[#e0e0e0]">
          {lines.map((l, i) => (
            <li key={l.name + i} className="flex gap-3 px-4 py-2 border-b border-[#e0e0e0] last:border-b-0 text-[14px] leading-6">
              <span className="text-[#525252] tabular-nums w-5 shrink-0">{i + 1}</span>
              <span className="font-semibold w-[120px] shrink-0 truncate" title={l.name}>{l.name}</span>
              <span className={`min-w-0 ${l.error ? 'text-[#da1e28]' : ''}`}>{l.text}</span>
            </li>))}
          {res && !trace.length && <li className="px-4 py-3 text-[14px] text-[#6f6f6f]">No rule ran</li>}
        </ol>
        {trace.length > 0 && <button type="button" aria-expanded={detail} className="mt-1 h-8 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setDetail(x => !x)}>{detail ? 'Hide each rule' : `Show each rule · ${trace.length}`}</button>}
        {detail && <ol className="m-0 p-0 list-none bg-white border border-[#e0e0e0]">
          {trace.map((t, i) => { const vals = valuesOf(t.output); return (
            <li key={t.id + i} className="px-4 py-2 border-b border-[#e0e0e0] last:border-b-0 text-[13px] leading-5">
              <Link href={href(t.id)} className="font-semibold">{t.name}</Link> <span className="text-[#525252]">{t.error ? `stopped: ${t.error}` : t.lines ? (t.lines.length ? <>line {t.lines.slice(0, 12).map((n: number, k: number) => <span key={n}>{k > 0 && ', '}<Link href={stepHref(projectId, t.id, ds, n, caseId)} className={linkCls}>{n}</Link></span>)}</> : 'no line applied') : ''}</span>
              {vals.length > 0 && <div className="text-[#525252]">{vals.map(([k, v]) => `${label(k)} ${show(v)}`).join(' · ')}</div>}
            </li>); })}
        </ol>}
      </div>
    </div>
  );
}
