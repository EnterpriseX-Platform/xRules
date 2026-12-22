'use client';
// Which case the values shown in an editor come from.
import { Select } from '@/components/ui/Select';
import type { useOpenCase } from './useOpenCase';

export function ValuesFrom({ oc, own, onCase, onOwn }: { oc: ReturnType<typeof useOpenCase>; /** values typed here are shown, not the case's */ own?: boolean; onCase?: () => void; onOwn?: () => void }) {
  if (!oc.cases.length && !onOwn) return null;
  return (
    <div className="flex items-center gap-2 min-w-0"><span className="shrink-0 text-[14px] text-[#525252]">Values from</span>
      <div className="w-[220px] min-w-[120px] shrink"><Select aria-label="Values from" value={own ? '' : oc.open?.id || ''} onChange={e => { if (e.target.value) { onCase?.(); oc.show(e.target.value); } else onOwn?.(); }}>
        {oc.cases.map(c => <option key={c.id} value={c.id}>{c.name || 'Case without a name'}</option>)}{onOwn && <option value="">My own values</option>}</Select></div></div>
  );
}
