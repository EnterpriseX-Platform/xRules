'use client';
// Carbon-style dropdown (no native <select>).
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Check } from 'lucide-react';

export interface Option { value: string; label: string; hint?: string }

export function Dropdown({ id, value, options, onChange, placeholder = 'Select', disabled, label }: {
  id?: string; value?: string; options: Option[]; onChange: (v: string) => void; placeholder?: string; disabled?: boolean; /** Said to screen readers where no label stands beside it. */ label?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as any)) setOpen(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, []);
  const cur = options.find(o => o.value === value);
  return (
    <div className="relative" ref={ref}>
      <button id={id} type="button" disabled={disabled} aria-expanded={open} aria-label={label && `${label}: ${cur?.label || value || placeholder}`} onClick={() => setOpen(o => !o)}
        className="input w-full flex items-center justify-between gap-2 text-left disabled:opacity-60">
        <span className={cur ? 'text-[#161616] truncate' : 'text-[#6f6f6f]'}>{cur?.label || value || placeholder}</span>
        <ChevronDown className={`h-4 w-4 text-[#161616] transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="pop absolute z-40 left-0 right-0 mt-1 p-1 bg-white max-h-64 overflow-y-auto">
          {options.length === 0 && <div className="px-3 py-2 text-[13px] text-[#6f6f6f]">Nothing here</div>}
          {options.map(o => (
            <button key={o.value} type="button" onClick={() => { onChange(o.value); setOpen(false); }}
              className="w-full px-2.5 min-h-9 py-1.5 rounded flex items-center justify-between gap-2 text-left text-[13px] hover:bg-[#f4f4f4]">
              <span className="truncate">{o.label}{o.hint && <span className="ml-2 text-[12px] text-[#6f6f6f]">{o.hint}</span>}</span>
              {o.value === value && <Check className="h-4 w-4 text-[#0f62fe]" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
