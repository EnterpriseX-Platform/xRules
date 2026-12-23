'use client';
/** Two to four views of the same thing, one chosen (content switcher). */
export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-9 p-0.5 gap-0.5 rounded border border-[#c6c6c6] bg-white">
      {options.map(o => <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => { if (o.value !== value) onChange(o.value); }}
        className={`px-3 rounded-[4px] text-[13px] whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0f62fe]  ${value === o.value ? 'bg-[#edf5ff] text-[#0043ce] font-semibold' : 'text-[#161616] hover:bg-[#f4f4f4]'}`}>{o.label}</button>)}
    </div>
  );
}
