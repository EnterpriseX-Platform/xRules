'use client';
// Under the name of a product with rules: Draft, Test, Approval, Live, the one it stands at, and whose turn it is. Drawn as the
// bar of scorecards and flows (components/ui/Lifecycle); here each stage opens its tab.
import { STAGES, liveNote, stageOf } from '@/lib/product-stage';
import type { Journey } from './TopicJourney';

export function ProductBar({ journey: j, onPick }: { journey: Journey; onPick: (step: typeof STAGES[number]['step']) => void }) {
  const word = stageOf(j.state.key); const at = STAGES.findIndex(s => s.word === word); const live = j.state.key === 'live'; const note = liveNote(j);
  const edge = live ? 'border-[#198038]' : j.state.key === 'draft' || j.state.key === 'testing' ? 'border-[#8d8d8d]' : 'border-[#f1c21b]';
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]" data-testid="product-bar">
      <ol aria-label="Way to live" className="m-0 p-0 list-none flex items-center">
        {STAGES.map((s, i) => { const past = i < at || (live && i === at); return (
          <li key={s.word}><button type="button" aria-current={i === at ? 'step' : undefined} onClick={() => onPick(s.step)}
            className={`h-8 px-3 flex items-center border-b-2 hover:bg-[#e8e8e8] ${i === at ? `font-semibold text-[#161616] ${edge}` : i < at ? 'text-[#525252] border-[#c6c6c6]' : 'text-[#6f6f6f] border-transparent'}`}>
            {past && <span aria-hidden className="mr-1">✓</span>}{s.word}</button></li>); })}
      </ol>
      {j.state.waitingOn && <span className="text-[#525252]">{j.state.waitingOn === 'you' ? <b className="font-semibold text-[#161616]">Your turn</b> : <>Waiting on <b className="font-semibold text-[#161616]">{j.state.waitingOn}</b></>}</span>}
      {note && <span className="text-[#525252]">{note}</span>}
    </div>
  );
}
