'use client';
// One case beside the list: the values that failed and what set them, then the steps with links to the line; what matches
// and what came in are folded. Also the parts it shares with "Try your own input" and Compare.
import { useState } from 'react';
import Link from 'next/link';
import { useDevMode } from '@/lib/devmode';
import { checksOf, leafPaths, readPath, setBy, showValue, stepActed, stepErrors, stepValues, type Checked } from '@/lib/product-test';

export const linkCls = 'text-[#0f62fe] hover:underline';
type Label = (p: string) => string;
/** The address of a rule or flow of the product, at a line when one is known; `caseId` opens the same case beside the rule. */
export function stepHref(projectId: string, id: string, decisions?: any[], line?: number, caseId?: string) {
  if (decisions?.find(d => d.id === id)?.kind === 'flow') return `/p/${projectId}/flows/${id}`;
  const q = [line ? `line=${line}` : '', caseId ? `case=${caseId}` : ''].filter(Boolean).join('&');
  return `/p/${projectId}/rules/${id}${q ? `?${q}` : ''}`;
}

/** A section that starts closed: "Show 4 that match". */
export function Fold({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="border-t border-[#e0e0e0]">
      <button type="button" aria-expanded={open} onClick={() => setOpen(o => !o)} className={`w-full h-10 text-left text-[14px] ${linkCls}`}>{open ? 'Hide' : 'Show'} {title}</button>
      {open && <div className="pb-3">{children}</div>}
    </div>
  );
}

/** Name and value, one per line. */
export function ValueRows({ rows, label }: { rows: [string, any][]; label: Label }) {
  return <dl className="m-0">{rows.map(([k, v]) => (
    <div key={k} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3 py-1 text-[13px]"><dt className="text-[#525252] break-words" title={k}>{label(k)}</dt><dd className="m-0 text-[#161616] tabular-nums break-words text-right">{showValue(v)}</dd></div>))}</dl>;
}

/** The steps of a run: those that did something with links to their lines, those that stopped in red, the rest as a count. */
export function StepList({ projectId, trace, label, decisions, caseId, about = [] }: { projectId: string; trace: any[]; label: Label; decisions?: any[]; caseId?: string; /** the values asked about, shown first in each step */ about?: string[] }) {
  const [dev] = useDevMode();
  const shown = trace.filter(t => stepActed(t) || t.error || t.lineErrors); const idle = trace.filter(t => !shown.includes(t));
  if (!trace.length) return null;
  return (
    <section>
      <h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616]">Steps</h3>
      <ol className="m-0 p-0 list-none">{shown.map(t => {
        const vals = stepValues(t, about); const errs = stepErrors([t]);
        return (
          <li key={t.id} className="py-2 border-t border-[#e0e0e0] break-words text-[13px]">
            <Link href={stepHref(projectId, t.id, decisions, t.lines?.[0], caseId)} className={`text-[14px] ${linkCls}`}>{t.name}</Link>
            {t.lines?.length > 0 && <span className="text-[#525252]"> · {t.lines.slice(0, 12).map((n: number, i: number) => <span key={n}>{i ? ', ' : ''}<Link href={stepHref(projectId, t.id, decisions, n, caseId)} className={linkCls}>line {n}</Link></span>)}{t.lines.length > 12 ? ` and ${t.lines.length - 12} more` : ''}</span>}
            {errs.map((e, i) => <div key={i} className="text-[#da1e28]">{e.line ? <Link href={stepHref(projectId, t.id, decisions, e.line, caseId)} className={linkCls}>Line {e.line}</Link> : 'Could not run'}: {e.error}{dev && e.detail ? ` (${e.detail})` : ''}</div>)}
            {t.added?.length > 0 && <div>Gave {t.added.join(', ')}</div>}
            {t.cleared?.length > 0 && <div>Took back {t.cleared.join(', ')}</div>}
            {t.decision && <div>Set the outcome to {t.decision}</div>}
            {vals.slice(0, 4).map(([k, v]) => <div key={k} className={about.includes(k) ? 'font-semibold' : 'text-[#525252]'}>{label(k)}: <span className="text-[#161616] tabular-nums">{showValue(v)}</span></div>)}
            {vals.length > 4 && <div className="text-[#525252]" title={vals.slice(4).map(([k, v]) => `${label(k)}: ${showValue(v)}`).join('\n')}>and {vals.length - 4} more value{vals.length === 5 ? '' : 's'}</div>}
          </li>);
      })}</ol>
      {idle.length > 0 && <Fold title={`${idle.length} step${idle.length === 1 ? '' : 's'} that did nothing`}><ul className="m-0 p-0 list-none text-[13px]">{idle.map(t => <li key={t.id} className="py-1"><Link href={stepHref(projectId, t.id, decisions, undefined, caseId)} className={linkCls}>{t.name}</Link></li>)}</ul></Fold>}
    </section>
  );
}

function Failed({ k, label, trace, projectId, decisions, caseId }: { caseId: string; k: Checked; label: Label; trace: any[]; projectId: string; decisions?: any[] }) {
  if (!k.path) return <div className="py-2 text-[14px] text-[#da1e28] break-words">{k.message || 'A check failed'}</div>;
  const by = setBy(trace, k.path);
  return (
    <div className="py-2">
      <div className="text-[14px] font-semibold text-[#161616] break-words" title={k.path}>{label(k.path)}</div>
      <dl className="m-0 grid grid-cols-[72px_minmax(0,1fr)] gap-y-0.5 text-[14px]">
        <dt className="text-[#525252]">Expected</dt><dd className="m-0 tabular-nums break-words">{showValue(k.expected)}</dd>
        <dt className="text-[#525252]">Got</dt><dd className="m-0 tabular-nums break-words text-[#da1e28] font-semibold">{showValue(k.got)}</dd>
        {trace.length > 0 && <><dt className="text-[#525252]">Set by</dt><dd className="m-0 break-words">{by.length ? by.map((t, i) => <span key={t.id}>{i ? ', ' : ''}<Link href={stepHref(projectId, t.id, decisions, t.lines?.[0], caseId)} className={linkCls}>{t.name}{t.lines?.length ? ` line ${t.lines[0]}` : ''}</Link></span>) : 'No step'}</dd></>}
      </dl>
    </div>
  );
}

export function CaseDetail({ projectId, topicId, c, label, decisions }: { projectId: string; topicId: string; c: any; label: Label; decisions?: any[] }) {
  const { failed, matched, notes } = checksOf(c); const trace: any[] = c.lastResult?.output?._trace || [];
  const inputs = leafPaths(c.input || {});
  return (
    <div className="space-y-4">
      {failed.length > 0 ? <section><h3 className="m-0 text-[14px] font-semibold text-[#161616]">{failed.length} value{failed.length === 1 ? '' : 's'} failed</h3>
          <div className="divide-y divide-[#e0e0e0]">{failed.map((k, i) => <Failed key={i} k={k} label={label} trace={trace} projectId={projectId} decisions={decisions} caseId={c.id} />)}</div></section>
        : <div className="text-[14px] text-[#161616]">{c.lastStatus === 'PASS' ? 'Every value matches' : 'Not run yet'}</div>}
      {notes.length > 0 && <ul className="m-0 p-0 list-none text-[13px] text-[#6f6f6f]">{notes.map((k, i) => <li key={i} className="py-0.5 break-words">{k.message}</li>)}</ul>}
      <StepList projectId={projectId} trace={trace} label={label} decisions={decisions} caseId={c.id} about={failed.map(k => k.path).filter(Boolean)} />
      <div>
        {matched.length > 0 && <Fold title={`${matched.length} that match${matched.length === 1 ? 'es' : ''}`}><ValueRows label={label} rows={matched.map(k => [k.path || k.message, k.path ? k.got : 'matches'])} /></Fold>}
        {inputs.length > 0 && <Fold title={`${inputs.length} input${inputs.length === 1 ? '' : 's'}`}><ValueRows label={label} rows={inputs.map(k => [k, readPath(c.input, k)])} /></Fold>}
        {/* before a case has run it still says what it expects */}
        {!failed.length && !matched.length && (c.expectations || []).some((e: any) => e?.path) && <Fold title="what it expects"><ValueRows label={label} rows={(c.expectations || []).filter((e: any) => e?.path).map((e: any) => [String(e.path).replace(/^\$\.?/, ''), e.value])} /></Fold>}
      </div>
      <Link href={`/p/${projectId}/why?topic=${topicId}&case=${c.id}`} className={`inline-block text-[14px] ${linkCls}`}>Open full explanation</Link>
    </div>
  );
}
