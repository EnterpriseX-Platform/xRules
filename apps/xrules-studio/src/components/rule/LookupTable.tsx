'use client';
// A calculation that is a lookup, read and edited as a table: one column per word it looks at, then the result.
// Editing a cell writes the value back into the same formula (see lib/lookupFormula).
import { useState } from 'react';
import { asLookup, editLookup, opWord, showSpot, toSpot, type Lookup, type Spot } from '@/lib/lookupFormula';

export function LookupTable({ expr, label, result, onChange, lookup }: {
  expr: string; label: (p: string) => string; result: string; onChange?: (expr: string) => void; lookup?: Lookup | null;
}) {
  const lk = lookup ?? asLookup(expr);
  const [draft, setDraft] = useState<{ at: number; text: string } | null>(null);
  if (!lk) return null;
  const th = 'text-left font-semibold px-3 h-8 text-[13px]';
  const cell = (spot: Spot, pre = '', key: string) => {
    if (!onChange) return <span className="tabular-nums">{pre}{showSpot(spot.text)}</span>;
    const v = draft?.at === spot.start ? draft.text : showSpot(spot.text);
    const commit = () => { if (draft?.at !== spot.start) return; const t = toSpot(draft.text, spot.text); setDraft(null); if (t !== spot.text) onChange(editLookup(expr, [{ spot, text: t }])); };
    return <span className="flex items-center gap-1">{pre && <span className="text-[#525252] w-4 shrink-0">{pre.trim()}</span>}
      <input key={key} aria-label="Value" value={v} onChange={e => setDraft({ at: spot.start, text: e.target.value })} onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setDraft(null); }}
        className="h-8 w-full min-w-[72px] bg-[#f4f4f4] border-b border-[#8d8d8d] px-2 text-[14px] tabular-nums outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" /></span>;
  };
  let prevOuter = -1;
  return (
    <table className="w-full max-w-[640px] text-[14px] bg-white border border-[#e0e0e0]">
      <thead><tr className="bg-[#e0e0e0]">{lk.words.map(w => <th key={w} className={th}>{label(w)}</th>)}<th className={th}>{label(result)}</th></tr></thead>
      <tbody>{lk.rows.map((r, i) => {
        const o = r.conds[0]; const first = (o?.value.start ?? -2) !== prevOuter; prevOuter = o?.value.start ?? -2;
        return (
          <tr key={i} className="border-t border-[#e0e0e0]">
            {r.conds.map((c, j) => <td key={j} className="px-3 py-1 align-middle">{c ? (j === 0 && !lk.first && lk.words.length > 1 && !first ? '' : cell(c.value, `${opWord(c.op)} `, `c${i}${j}`))
              : lk.first ? (r.conds.every(x => !x) && j === 0 ? <span className="text-[#525252]">Otherwise</span> : '')
              : j === 0 && lk.words.length > 1 && !first ? '' : <span className="text-[#525252]">Otherwise</span>}</td>)}
            <td className="px-3 py-1 align-middle">{cell(r.result, '', `r${i}`)}</td>
          </tr>);
      })}</tbody>
    </table>
  );
}
