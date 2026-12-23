'use client';
// The box under a list's Filter button: one part per column, values as buttons, applied at once while it stays open.
import { useEffect, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { valueWord } from '@/lib/kinds';

type Filter = { values?: string[]; min?: string; max?: string };
/** up to this many values stand as buttons; more get a search box and a list to tick */
const AS_BUTTONS = 8;

export function FilterPanel({ columns, filterOf, setFilter, valuesOf, any, clear, close, button }: {
  columns: { name: string; type: 'text' | 'number' | 'date' }[];
  filterOf: (name: string) => Filter | undefined; setFilter: (name: string, f: Filter | null) => void;
  valuesOf: (name: string) => string[]; any: boolean; clear: () => void; close: () => void;
  /** the button that opened it: a press there closes it by itself */ button?: React.RefObject<HTMLElement>;
}) {
  const box = useRef<HTMLDivElement>(null); const shut = useRef(close); shut.current = close;
  useEffect(() => {
    box.current?.focus();
    const off = (e: MouseEvent) => { const at = e.composedPath(); if (!at.includes(box.current!) && !(button?.current && at.includes(button.current))) shut.current(); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); shut.current(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={box} role="dialog" aria-label="Filter" tabIndex={-1} className="pop absolute right-0 top-11 z-40 w-[320px] max-w-full max-h-[min(70vh,560px)] overflow-y-auto bg-white p-4 text-[13px] outline-none">
      <div className="flex items-center gap-2 pb-2 mb-3 border-b border-[#e0e0e0]">
        <span className="flex-1 font-semibold text-[#161616]">Filter</span>
        {any && <button type="button" onClick={clear} className="h-7 px-2 rounded text-[#0f62fe] hover:bg-[#f4f4f4]">Clear</button>}
        <button type="button" aria-label="Close" onClick={close} className="h-7 w-7 flex items-center justify-center rounded text-[#525252] hover:bg-[#f4f4f4]"><X aria-hidden className="h-4 w-4" /></button>
      </div>
      <div className="space-y-4">{columns.map(c => <Part key={c.name} name={c.name} type={c.type} values={c.type === 'text' ? valuesOf(c.name) : []} f={filterOf(c.name)} set={f => setFilter(c.name, f)} />)}</div>
    </div>
  );
}

function Part({ name, type, values, f, set }: { name: string; type: 'text' | 'number' | 'date'; values: string[]; f?: Filter; set: (f: Filter | null) => void }) {
  const [q, setQ] = useState('');
  const on = f?.values || [];
  const flip = (v: string) => set({ values: on.includes(v) ? on.filter(x => x !== v) : [...on, v] });
  if (type !== 'text') return (
    <fieldset><legend className="mb-1.5 text-[12px] text-[#525252]">{name}</legend>
      <div className="grid grid-cols-2 gap-2">
        <input key={`a${f?.min ?? ''}`} type={type} aria-label={`${name} from`} defaultValue={f?.min} onBlur={e => e.target.value !== (f?.min || '') && set({ ...f, min: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} className="input input-sm min-w-0" />
        <input key={`b${f?.max ?? ''}`} type={type} aria-label={`${name} to`} defaultValue={f?.max} onBlur={e => e.target.value !== (f?.max || '') && set({ ...f, max: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} className="input input-sm min-w-0" />
      </div></fieldset>);
  // chosen values stay in the list even when the other filters leave no row with them
  const all = Array.from(new Set([...values, ...on])).filter(Boolean);
  if (!all.length) return null;
  const few = all.length <= AS_BUTTONS; const shown = few ? all : all.filter(v => `${v} ${valueWord(v)}`.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <fieldset><legend className="mb-1.5 text-[12px] text-[#525252]">{name}</legend>
      {few ? <div className="flex flex-wrap gap-1.5">{all.map(v => (
        <button key={v} type="button" aria-pressed={on.includes(v)} title={valueWord(v)} onClick={() => flip(v)}
          className={`h-[30px] max-w-full px-3 truncate rounded border ${on.includes(v) ? 'border-[#0f62fe] bg-[#0f62fe] text-white' : 'border-[#e0e0e0] bg-white text-[#525252] hover:border-[#a8a8a8]'}`}>{valueWord(v)}</button>))}</div>
        : <>
          <div className="relative mb-1"><Search aria-hidden className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#6f6f6f]" />
            <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search" aria-label={`Search ${name} values`} className="input input-sm w-full !pl-8" /></div>
          <div className="max-h-[180px] overflow-y-auto">{shown.map(v => (
            <label key={v} className="flex items-center gap-2 min-h-8 px-1 rounded hover:bg-[#f4f4f4]"><input type="checkbox" checked={on.includes(v)} onChange={() => flip(v)} /><span className="truncate" title={valueWord(v)}>{valueWord(v)}</span></label>))}
            {!shown.length && <div className="px-1 py-2 text-[#6f6f6f]">No value with this text</div>}</div></>}
    </fieldset>
  );
}
