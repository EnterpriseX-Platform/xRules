'use client';
// The time range of the trace pages: "now-24h" to "now", or two moments; and how a time reads there.
import { useEffect, useRef, useState } from 'react';
import { appLocale } from '@/lib/locale';
import { Btn } from '@/components/pipeline/ui';
import { DateTimeField } from '@/components/ui/DateTimeField';

export type Range = { from: string; to: string };
const QUICK = [['now-15m', 'Last 15 minutes'], ['now-1h', 'Last hour'], ['now-6h', 'Last 6 hours'], ['now-24h', 'Last 24 hours'], ['now-7d', 'Last 7 days'], ['now-30d', 'Last 30 days']];
export function resolveRange(r: Range) {
  const rel = (s: string) => { const m = /^now(?:-(\d+)([mhd]))?$/.exec(s); if (!m) return new Date(isNaN(+new Date(s)) ? Date.now() : s); return new Date(Date.now() - (m[1] ? Number(m[1]) * { m: 60e3, h: 36e5, d: 864e5 }[m[2] as 'm' | 'h' | 'd'] : 0)); };
  return { from: rel(r.from), to: rel(r.to) };
}
export const fmtSec = (d: Date | string | number) => new Date(d).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const rangeLabel = (r: Range) => QUICK.find(q => q[0] === r.from && r.to === 'now')?.[1] || `${fmtSec(resolveRange(r).from)} to ${fmtSec(resolveRange(r).to)}`;
/** Closes an open box on a press outside it and on Escape, which gives the focus back to its button. */
export function useBox() {
  const [open, setOpen] = useState(false); const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); ref.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', off); document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', off); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  return { open, setOpen, ref };
}

export function TimePicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const { open, setOpen, ref } = useBox();
  const local = (d: Date) => new Date(+d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 16);
  const [a, setA] = useState(''); const [b, setB] = useState('');
  useEffect(() => { if (open) { const x = resolveRange(value); setA(local(x.from)); setB(local(x.to)); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = new Date(a), t = new Date(b); const ok = !isNaN(+f) && !isNaN(+t) && f < t;
  return (
    <div className="relative" ref={ref}>
      <button type="button" aria-expanded={open} aria-label={`Time range: ${rangeLabel(value)}`} onClick={() => setOpen(!open)} className="h-10 px-4 bg-white border-b border-[#8d8d8d] text-[14px] text-left min-w-[180px]">{rangeLabel(value)}</button>
      {open && (
        <div className="absolute right-0 z-40 mt-1 bg-white border border-[#e0e0e0] shadow-[0_2px_6px_rgba(0,0,0,.2)] w-[460px] grid grid-cols-[1fr_180px]">
          <div className="p-4 space-y-3 border-r border-[#e0e0e0]">
            <label className="block text-[12px] text-[#525252]">From<div className="mt-1"><DateTimeField value={a} onChange={setA} placeholder="" /></div></label>
            <label className="block text-[12px] text-[#525252]">To<div className="mt-1"><DateTimeField value={b} onChange={setB} placeholder="" /></div></label>
            <Btn disabled={!ok} onClick={() => { onChange({ from: f.toISOString(), to: t.toISOString() }); setOpen(false); }}>Apply</Btn>
          </div>
          <div className="py-2">{QUICK.map(([k, l]) => <button key={k} type="button" aria-pressed={value.from === k && value.to === 'now'} onClick={() => { onChange({ from: k, to: 'now' }); setOpen(false); }} className={`w-full text-left px-4 h-9 text-[14px] hover:bg-[#e8e8e8] ${value.from === k && value.to === 'now' ? 'font-semibold' : ''}`}>{l}</button>)}</div>
        </div>)}
    </div>
  );
}
