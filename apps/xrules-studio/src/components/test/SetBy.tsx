'use client';
// Values of an answer, each with the rule line that set it. Everything comes from the trace of the run.
import Link from 'next/link';
import { linkCls, stepHref } from '@/components/topic/step-link';
import { unseen } from '@/lib/rule-lines';
import { linesFor, setBy, showValue } from '@/lib/product-test';

type At = { projectId: string; decisions?: any[]; caseId?: string };
/** "Credit policy, line 3, 7": the rule, then every line of it that applied. */
export function StepLinks({ steps, path, projectId, decisions, caseId }: At & { steps: any[]; path: string }) {
  return <>{steps.slice(0, 3).map((t, i) => { const lines = linesFor(t, path, decisions); const plain = decisions?.some((d: any) => d.id === t.id && unseen(d)); return (
    <span key={`${t.id}${i}`}>{i > 0 && '; '}{plain ? t.name : lines.length ? <>{t.name}, line {lines.slice(0, 4).map((n, k) => <span key={n}>{k > 0 && ', '}<Link href={stepHref(projectId, t.id, decisions, n, caseId)} aria-label={`${t.name}, line ${n}`} className={linkCls}>{n}</Link></span>)}{lines.length > 4 && ` and ${lines.length - 4} more`}</>
      : <Link href={stepHref(projectId, t.id, decisions, undefined, caseId)} className={linkCls}>{t.name}</Link>}</span>); })}{steps.length > 3 && ` and ${steps.length - 3} more`}</>;
}

/** Name, value and what set it, one per line; `trace` missing (a rule tried alone) leaves the links out. */
export function SetRows({ rows, label, trace, ...at }: At & { rows: [string, any][]; label: (p: string) => string; trace?: any[] }) {
  return <dl className="m-0">{rows.map(([k, v]) => { const by = trace?.length ? setBy(trace, k) : []; return (
    <div key={k} className="py-1 text-[13px]">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-3"><dt className="text-[#525252] break-words" title={k}>{label(k)}</dt><dd className="m-0 text-[#161616] tabular-nums break-words text-right">{showValue(v)}</dd></div>
      {by.length > 0 && <dd className="m-0 text-[#525252] break-words">Set by <StepLinks steps={by} path={k} {...at} /></dd>}
    </div>); })}</dl>;
}
