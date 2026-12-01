'use client';
// Lifecycle bar for every work item (rule, topic, scorecard, flow, API, product):
// Draft → Testing → Waiting approval → Ready → Live. Says who it is waiting on and gives the next actor one button.
import Link from 'next/link';

export const STAGES = ['Draft', 'Testing', 'Waiting approval', 'Ready', 'Live'] as const;
export type Stage = typeof STAGES[number];

/** Map the item's stored status / review state to a stage. */
export function stageOf(x: { status?: string | null; testsFailing?: number; testsRun?: number; pendingReview?: boolean; approved?: boolean }): Stage {
  const s = String(x.status ?? '').toUpperCase();
  if (s === 'PUBLISHED' || s === 'LIVE' || s === 'ACTIVE') return 'Live';
  if (x.pendingReview || s === 'PENDING' || s === 'IN_REVIEW' || s === 'SUBMITTED') return 'Waiting approval';
  if (x.approved || s === 'APPROVED' || s === 'READY') return 'Ready';
  if ((x.testsRun ?? 0) > 0) return 'Testing';
  return 'Draft';
}

export function LifecycleBar({ stage, waitingOn, failing, next }: {
  stage: Stage;
  /** who must act now, e.g. "Risk team" or "you" */
  waitingOn?: string;
  /** failing tests block the move from Testing */
  failing?: number;
  /** the one button for the next actor; omit when the viewer is not that actor */
  next?: { label: string; onClick?: () => void; href?: string; disabled?: boolean };
}) {
  const at = STAGES.indexOf(stage);
  const btn = 'h-8 px-3 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-40 inline-flex items-center';
  return (
    <div className="lifecycle flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]" aria-label={`Stage: ${stage}`}>
      <ol className="flex items-center">
        {STAGES.map((s, i) => (
          <li key={s} aria-current={i === at ? 'step' : undefined}
            className={`h-8 px-3 flex items-center border-b-2 ${i === at ? `font-semibold text-[#161616] ${stage === 'Live' ? 'border-[#198038]' : stage === 'Waiting approval' ? 'border-[#f1c21b]' : stage === 'Ready' ? 'border-[#198038]' : 'border-[#8d8d8d]'}` : i < at ? 'text-[#525252] border-[#c6c6c6]' : 'text-[#8d8d8d] border-transparent'}`}>
            {i < at && <span aria-hidden className="mr-1">✓</span>}{s}
          </li>
        ))}
      </ol>
      {failing ? <span className="st st-fail"><span aria-hidden className="st-mark" />{failing} failing</span> : null}
      {waitingOn && stage !== 'Live' && <span className="text-[#525252]">Waiting on <b className="font-semibold text-[#161616]">{waitingOn}</b></span>}
      {next && (next.href
        ? <Link href={next.href} className={btn}>{next.label}</Link>
        : <button type="button" className={btn} onClick={next.onClick} disabled={next.disabled}>{next.label}</button>)}
    </div>
  );
}
