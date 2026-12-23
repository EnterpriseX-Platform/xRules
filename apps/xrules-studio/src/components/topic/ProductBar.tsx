'use client';
// Beside the name of a product with rules: where it stands on its way to live, whose turn it is and what callers get. The way
// itself is the tabs under the name (Rules, Test, Approval, Go live): a tab whose part is finished carries a tick.
import { Status } from '@/components/ui/frame';
import { STAGES, listStage, liveNote, stageOf } from '@/lib/product-stage';
import type { Journey } from './TopicJourney';

export function ProductState({ journey: j, waits, brief }: { journey: Journey; /** the page says itself what callers get */ brief?: boolean; /** the line under the tabs says who has to act */ waits?: boolean }) {
  const st = listStage({}, j); const note = liveNote(j);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-3 text-[13px] text-[#525252]" data-testid="product-state">
      <Status tone={st.tone}>{st.words}</Status>
      {j.state.waitingOn && !waits && <span>{j.state.waitingOn === 'you' ? <b className="font-semibold text-[#161616]">Your turn</b> : <>Waiting on <b className="font-semibold text-[#161616]">{j.state.waitingOn}</b></>}</span>}
      {note && !brief && <span>{note}</span>}
    </span>
  );
}

/** The tabs whose part of the way is finished for what the product holds now. */
export function finishedTabs(j?: Journey): string[] {
  if (!j) return [];
  const at = STAGES.findIndex(s => s.word === stageOf(j.state.key));
  return STAGES.filter((_, i) => i < at || (i === at && j.state.key === 'live')).map(s => s.step);
}
