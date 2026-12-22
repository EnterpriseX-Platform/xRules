'use client';
// Text input that shows numbers with thousands separators (15,000) and the raw value while typing.
import { useState } from 'react';

const isNum = (v: any) => v !== '' && v !== null && v !== undefined && /^-?\d+(\.\d+)?$/.test(String(v).trim());
/** Commas go only from what is a number so far; in "Bangkok, Thailand" and MIN(a, b) they are part of the text. */
export const typedText = (t: string) => { const s = t.replace(/^\s+/, ''); return /^-?[\d,]*\.?\d*\s*$/.test(s) ? s.replace(/,/g, '') : s; };
export const fmtNum = (v: any) => (isNum(v) ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 6 }) : String(v ?? ''));

export function FmtInput({ value, onChange, className, size, plain, raw, ...rest }: { /** the text comes back as typed, commas too: for a box that reads it when it is left */ raw?: boolean; /** shown as it is, without separators: a date, a code */ plain?: boolean; value: any; onChange: (v: string) => void; className?: string; size?: number } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'size'>) {
  const [focus, setFocus] = useState(false);
  const shown = focus || plain ? String(value ?? '') : fmtNum(value);
  return (
    <input {...rest} className={className} value={shown} size={size ?? Math.max(4, shown.length + 1)}
      // the shown text changes on focus (15,000 → 15000): select it after, so typing replaces it
      onFocus={e => { setFocus(true); const el = e.currentTarget; requestAnimationFrame(() => { if (document.activeElement === el) el.select(); }); rest.onFocus?.(e); }}
      onKeyDown={e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); e.stopPropagation(); e.currentTarget.select(); return; } rest.onKeyDown?.(e); }}
      onBlur={e => { setFocus(false); rest.onBlur?.(e); }}
      onChange={e => onChange(raw ? e.target.value : typedText(e.target.value))} />
  );
}
