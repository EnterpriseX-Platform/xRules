'use client';
// The product's cases beside the rule being edited: how many pass, the broken ones with what came out against what was
// expected and the line that gave it, and one case's path. Run again after every save, for every kind of rule.
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { api } from '@/lib/api';
import { useTerms } from '@/lib/terms';
import { useDevMode } from '@/lib/devmode';
import { Status } from '@/components/ui/frame';
import { appliedIn, brokenLines, useTopicRun } from '@/components/topic/TopicTests';
import { CaseDetail } from '@/components/topic/CaseDetail';
import { checksOf, isFailing, setBy, showValue, type Checked } from '@/lib/product-test';
import { isStale, sortCases, withCase } from '@/lib/case-results';

export type CaseRuns = { cases: any[]; loaded: boolean; running: boolean; stale: boolean; run: () => void };
/** The product's cases, run again a moment after each save (`saves` counts them) and when the rule changed after they last
 *  ran. It belongs to the page, not to the panel, so the results stay right while the panel is closed or Test is open. */
export function useCaseRuns({ projectId, topicId, saves, changedAt }: { projectId: string; topicId?: string | null; saves: number; changedAt?: string }): CaseRuns {
  const { data } = useQuery({ queryKey: ['topic-tests', topicId], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topicId}`), enabled: !!topicId });
  const { run, follow, running } = useTopicRun(projectId, topicId || '');
  useEffect(() => { if (topicId) follow(); }, [topicId]); // eslint-disable-line react-hooks/exhaustive-deps
  const cases = useMemo(() => ((data as any[]) || []).filter(c => !c._removed), [data]);
  const stale = isStale(cases, changedAt);
  // asked once per save and per change, so a run that fails is not started over and over; a save made during a run gets its own
  const asked = useRef<{ saves: number; changedAt?: string }>({ saves: 0 });
  useEffect(() => {
    if (!topicId || !cases.length || running || (asked.current.saves === saves && !(stale && asked.current.changedAt !== changedAt))) return;
    const t = setTimeout(() => { asked.current = { saves, changedAt }; run(); }, 400);
    return () => clearTimeout(t);
  }, [topicId, cases, running, saves, changedAt, stale]); // eslint-disable-line react-hooks/exhaustive-deps
  return { cases, loaded: !topicId || data !== undefined, running, stale, run };
}

const FIRST = 20;
const link = 'text-[#0f62fe] hover:underline';
const fold = 'h-8 text-[14px] text-left text-[#0f62fe] hover:underline';

/** The open case is the page's (?case=); its name is the panel's title. */
export function CasePanel({ projectId, topicId, rule, decisions, runs, caseId, onOpen, onCases }: {
  projectId: string; topicId: string; rule: { id: string; name: string }; /** the product's rules and strategies */ decisions?: any[]; runs: CaseRuns;
  caseId?: string | null; onOpen: (id: string | null) => void; /** where cases are added */ onCases: () => void;
}) {
  const { label } = useTerms(projectId); const [dev] = useDevMode(); const router = useRouter();
  const { cases, running, stale, loaded } = runs;
  const [all, setAll] = useState(false); const [passes, setPasses] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const open = cases.find(c => c.id === caseId);
  // the focus follows what was pressed: into the case, and back to its name in the list
  const next = useRef<string | null>(null);
  const go = (id: string | null) => { next.current = id ? '[data-back]' : `[data-case="${CSS.escape(caseId || '')}"]`; onOpen(id); };
  useEffect(() => { if (next.current) { box.current?.querySelector<HTMLElement>(next.current)?.focus(); next.current = null; } }, [open?.id]);
  // the case stays open beside whichever line is followed, in this rule or another
  const keepCase = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a'); const href = a?.getAttribute('href') || ''; const to = withCase(href, caseId);
    if (!a || to === href || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault(); e.stopPropagation(); router.push(to);
  };

  if (open) return (
    <div ref={box} onClickCapture={keepCase}>
      <button type="button" data-back onClick={() => go(null)} className="h-8 -ml-1 px-1 mb-2 inline-flex items-center gap-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]"><ArrowLeft aria-hidden className="h-4 w-4" />All cases</button>
      <div className="mb-3">{isFailing(open) ? <Status tone="attn">{open.lastStatus === 'ERROR' ? 'Could not run' : 'Fails'}</Status> : <Status tone={open.lastStatus === 'PASS' ? 'pass' : 'draft'}>{open.lastStatus === 'PASS' ? 'Passes' : 'Not run yet'}</Status>}</div>
      <CaseDetail projectId={projectId} topicId={topicId} c={open} label={label} decisions={decisions} />
    </div>
  );

  const place = (id: string, name: string, line: number | undefined, caseOf?: string) => {
    const d = decisions?.find(x => x.id === id);
    return <Link key={id} className={`${link} block break-words`} href={d?.kind === 'flow' ? `/p/${projectId}/flows/${id}` : withCase(`/p/${projectId}/rules/${id}${line ? `?line=${line}` : ''}`, caseOf)}>{name}{line ? `, line ${line}` : ''}</Link>;
  };
  // a table says which lines matched; a calculation's line is the one that works the value out
  const lineOf = (t: any, path: string): number | undefined => { if (t.lines?.length) return t.lines[0]; const i = (decisions?.find(d => d.id === t.id)?.definition?.lines || []).findIndex((l: any) => l?.name === path); return i >= 0 ? i + 1 : undefined; };
  const failure = (x: Checked, i: number, c: any) => (
    <div key={i} className="text-[13px] leading-5 mt-1 break-words">
      {!x.path ? <div className="text-[#da1e28]">{x.message || 'A check failed'}</div> : <>
        <div className="text-[#525252]">{label(x.path)}</div>
        <div><span className="text-[#da1e28]">Got {showValue(x.got)}</span>, expected {showValue(x.expected)}</div>
        {setBy(c.lastResult?.output?._trace, x.path).slice(0, 2).map(t => place(t.id, t.name, lineOf(t, x.path), c.id))}</>}
    </div>);

  const pass = cases.filter(c => c.lastStatus === 'PASS').length; const ran = cases.some(c => isFailing(c) || c.lastStatus === 'PASS');
  const { broken, passing, waiting } = sortCases(cases, c => appliedIn(c, rule.id));
  const errors = brokenLines(cases); const total = broken.here.length + broken.other.length;
  const own = decisions?.find(d => d.id === rule.id)?.tests as { total?: number; fail?: number } | undefined;
  const name = (c: any, k = '') => <button type="button" data-case={c.id} onClick={() => go(c.id)} className={`block w-full text-left text-[14px] leading-5 text-[#161616] hover:underline break-words ${k}`}>{c.name}</button>;
  const H = 'm-0 mt-4 mb-1 text-[13px] font-semibold text-[#525252]';
  const group = (title: string, xs: any[]) => xs.length > 0 && <section>
    <h3 className={H}>{title}</h3>
    <ul className="m-0 p-0 list-none">{xs.map(c => { const f = checksOf(c).failed; return (
      <li key={c.id} className="py-2 border-t border-[#e0e0e0]">{name(c, 'font-semibold')}
        {f.slice(0, 3).map((x, i) => failure(x, i, c))}
        {f.length > 3 && <div className="text-[13px] text-[#525252] mt-1">and {f.length - 3} more value{f.length === 4 ? '' : 's'}</div>}
        {!f.length && <div className="text-[13px] text-[#da1e28]">Could not run</div>}</li>); })}</ul></section>;
  const names = (title: string, xs: any[]) => xs.length > 0 && <section><h3 className={H}>{title}</h3><ul className="m-0 p-0 list-none">{xs.map(c => <li key={c.id} className="py-1.5">{name(c)}</li>)}</ul></section>;
  const here = all ? broken.here : broken.here.slice(0, FIRST); const other = all ? broken.other : broken.other.slice(0, FIRST - here.length);

  if (loaded && !cases.length) return (
    <div className="text-[14px] text-[#161616]"><p className="m-0 mb-3">This product has no cases yet</p>
      <button type="button" onClick={onCases} className="h-8 px-4 text-[14px] border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white">Add cases</button></div>);
  return (
    <div ref={box}>
      <div role="status" className="min-h-5">{!loaded ? null : running ? <span className="text-[13px] leading-5 text-[#525252]">Running {cases.length} case{cases.length === 1 ? '' : 's'}</span>
        : !ran ? <Status tone="draft">{cases.length} case{cases.length === 1 ? '' : 's'}, not run yet</Status>
        : <Status tone={pass === cases.length ? 'pass' : 'attn'}>{pass} of {cases.length} pass</Status>}</div>
      {stale && ran && !running && <div className="text-[13px] text-[#525252] mt-1">From before the last change</div>}
      {!!own?.total && <button type="button" onClick={onCases} className="block mt-1 text-[13px] text-[#0f62fe] hover:underline">{own.total} case{own.total === 1 ? '' : 's'} of this rule alone{own.fail ? `, ${own.fail} fail${own.fail === 1 ? 's' : ''}` : ''}</button>}
      {errors.length > 0 && <section className="mt-3 border-l-[3px] border-[#da1e28] bg-[#fff1f1] px-3 py-2 text-[13px]">
        <h3 className="m-0 text-[13px] font-semibold text-[#161616]">{errors.length} line{errors.length === 1 ? ' has' : 's have'} an error, so cases cannot run</h3>
        {errors.slice(0, 5).map((e, i) => <div key={i} className="mt-1 break-words">{place(e.ruleId, e.name, e.line)}<div className="text-[#a2191f]">{e.error}{dev && e.detail ? ` (${e.detail})` : ''}</div></div>)}
      </section>}
      {group('Broken where this rule applied', here)}
      {group(total === other.length ? 'Broken, this rule did not apply' : 'Broken elsewhere in the product', other)}
      {here.length + other.length < total && <button type="button" className={fold} onClick={() => setAll(true)}>Show all {total} broken cases</button>}
      {names(ran ? 'Not run yet' : 'Cases', waiting)}
      {pass > 0 && <div className="mt-3 pt-2 border-t border-[#e0e0e0]">
        <button type="button" aria-expanded={passes} className={fold} onClick={() => setPasses(x => !x)}>{passes ? 'Hide' : 'Show'} {pass} that pass{pass === 1 ? 'es' : ''}{passing.here.length ? `, this rule applied in ${passing.here.length}` : ''}</button>
        {passes && <>{names('Where this rule applied', passing.here)}{names('Elsewhere in the product', passing.other)}</>}
      </div>}
    </div>
  );
}
