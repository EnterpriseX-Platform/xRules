'use client';
// A calculation line that is a Split: applicants go to one side by its share, the same applicant always to the same
// side (chosen by a word such as the applicant id). Each side gives the line its name and can set other words.
// Once the rule is released, changed shares wait for approval.
import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ValueCombo } from './ValueCombo';
import { parseVal, rid, splitProblems, valText, type SplitTable, type Val } from '@/lib/ruleTables';

type Word = { path: string; term: string };
const box = 'h-8 w-full bg-[#f4f4f4] border-b border-[#8d8d8d] px-2 text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2';
const th = 'text-left font-semibold px-2 h-9 text-[13px] text-[#161616] whitespace-nowrap';
const link = 'h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] inline-flex items-center gap-1';

function Pick({ value, words, onChange, label, aria }: { value: string; words: Word[]; onChange: (p: string) => void; label: (p: string) => string; aria: string }) {
  return <ValueCombo className={`${box} !text-[#0f62fe] min-w-[180px]`} value={value ? label(value) : ''} placeholder="Choose data" values={words.map(w => w.term)} ariaLabel={aria}
    onChange={t => { const w = words.find(x => x.term === t) || words.find(x => x.path === t) || words.find(x => x.term.toLowerCase() === t.toLowerCase()); onChange(w ? w.path : t.trim()); }} />;
}

export function SplitLine({ table, name, label, words = [], onChange, readOnly }: {
  table: SplitTable; name: string; label: (p: string) => string; words?: Word[]; onChange?: (t: SplitTable) => void; readOnly?: boolean;
}) {
  const ro = readOnly || !onChange;
  const t = table; const set = (x: SplitTable) => onChange?.(x);
  const arms = t.arms || [];
  const setArm = (i: number, p: Partial<SplitTable['arms'][number]>) => set({ ...t, arms: arms.map((a, j) => (j === i ? { ...a, ...p } : a)) });
  // the other words a side sets: the same list of words for every side
  const extra = Array.from(new Set(arms.flatMap(a => Object.keys(a.sets || {}))));
  const [adding, setAdding] = useState(false);
  const problems = splitProblems(t);
  const total = arms.reduce((s, a) => s + (Number(a.percent) || 0), 0);
  return (
    <div className="mt-2 bg-white border border-[#e0e0e0] p-3">
      <div className="flex flex-wrap items-center gap-2 text-[14px] mb-3">
        <span>The same</span>
        {ro ? <b>{t.key ? label(t.key) : '—'}</b> : <span className="w-64"><Pick value={t.key} words={words} label={label} aria="Same side for" onChange={p => set({ ...t, key: p })} /></span>}
        <span>always gets the same side.</span>
      </div>
      <table className="text-[14px] tabular-nums">
        <thead><tr className="bg-[#e0e0e0]"><th className={th}>Side</th><th className={th}>Share (%)</th>{extra.map(w => <th key={w} className={th}>{label(w)}</th>)}<th className={th}></th></tr></thead>
        <tbody>
          {arms.map((a, i) => (
            <tr key={a.id || i} className="border-b border-[#e0e0e0]">
              <td className="px-2 py-1 w-56">{ro ? a.label : <input aria-label={`Side ${i + 1} name`} className={box} value={a.label} onChange={e => setArm(i, { label: e.target.value })} />}</td>
              <td className="px-2 py-1 w-28">{ro ? a.percent : <input aria-label={`Side ${i + 1} share`} inputMode="decimal" className={`${box} text-right`} value={String(a.percent ?? '')}
                onChange={e => setArm(i, { percent: e.target.value === '' ? 0 : Number(e.target.value.replace(/[^0-9.]/g, '')) })} />}</td>
              {extra.map(w => <td key={w} className="px-2 py-1 w-44">{ro ? valText((a.sets || {})[w] ?? null) : <input aria-label={`Side ${i + 1} ${label(w)}`} className={box} value={valText((a.sets || {})[w] ?? null)}
                onChange={e => setArm(i, { sets: { ...(a.sets || {}), [w]: parseVal(e.target.value) as Val } })} />}</td>)}
              <td className="px-1">{!ro && <button type="button" aria-label={`Remove side ${i + 1}`} disabled={arms.length <= 2} onClick={() => set({ ...t, arms: arms.filter((_, j) => j !== i) })}
                className="h-8 w-8 flex items-center justify-center text-[#525252] hover:bg-[#e8e8e8] disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>}</td>
            </tr>
          ))}
          <tr><td className="px-2 h-9 text-[#525252]">Total</td><td className={`px-2 text-right ${Math.round(total * 100) / 100 === 100 ? '' : 'text-[#da1e28]'}`}>{Math.round(total * 100) / 100}</td><td colSpan={extra.length + 1}></td></tr>
        </tbody>
      </table>
      {!ro && <div className="flex flex-wrap gap-1 mt-2">
        <button type="button" className={link} onClick={() => set({ ...t, arms: [...arms, { id: rid(), label: `Side ${arms.length + 1}`, percent: 0 }] })}><Plus className="h-4 w-4" /> Add side</button>
        {adding ? <span className="w-64"><Pick value="" words={words} label={label} aria="Word each side sets" onChange={p => { if (p) set({ ...t, arms: arms.map(a => ({ ...a, sets: { ...(a.sets || {}), [p]: (a.sets || {})[p] ?? null } })) }); setAdding(false); }} /></span>
          : <button type="button" className={link} onClick={() => setAdding(true)}><Plus className="h-4 w-4" /> Each side also sets</button>}
        {extra.map(w => <button key={w} type="button" className={link} onClick={() => set({ ...t, arms: arms.map(a => { const s = { ...(a.sets || {}) }; delete s[w]; return { ...a, sets: s }; }) })}>Stop setting {label(w)}</button>)}
      </div>}
      {problems.length > 0 && <div className="mt-2 text-[14px] text-[#da1e28]">{problems.join('. ')}</div>}
    </div>
  );
}
