'use client';
/** Two to four views of the same thing, one chosen (Carbon content switcher). */
export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-10 border border-[#161616]">
      {options.map(o => <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => { if (o.value !== value) onChange(o.value); }}
        className={`px-4 text-[14px] whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0f62fe] focus-visible:-outline-offset-4 ${value === o.value ? 'bg-[#161616] text-white' : 'bg-white text-[#161616] hover:bg-[#e8e8e8]'}`}>{o.label}</button>)}
    </div>
  );
}
