'use client';
// What calls to other systems cost: the price on a step, and what a run made, left out and saved.
import { useEffect, useState } from 'react';
import { appCurrency, appLocale } from '@/lib/locale';

export interface CallCounts { made: number; avoided: number; reused: number; cost: number; saved: number; currency?: string | null }

/** 12.5 → "12.50 THB"; without a currency only the number. */
export function money(v: number, currency?: string | null): string {
  const n = Number(v) || 0; const whole = Number.isInteger(n);
  return `${n.toLocaleString(appLocale(), { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 4 })}${currency ? ` ${currency}` : ''}`;
}
/** "1 made · 2 avoided, 1 of them reused · cost 12.50 THB · saved 25 THB" */
export function callsLine(c: CallCounts): string {
  const n = (x: number) => (x || 0).toLocaleString(appLocale());
  return [`${n(c.made)} made`, `${n(c.avoided)} avoided${c.reused ? `, ${n(c.reused)} of them reused` : ''}`, `cost ${money(c.cost, c.currency)}`, `saved ${money(c.saved, c.currency)}`].join(' · ');
}
/** One sum per currency: two kinds of money are never added up. */
export function callTotals(rows: CallCounts[]): CallCounts[] {
  const by = new Map<string, CallCounts>();
  for (const r of rows) {
    const k = r.currency || ''; const t = by.get(k) || { made: 0, avoided: 0, reused: 0, cost: 0, saved: 0, currency: k };
    by.set(k, { made: t.made + r.made, avoided: t.avoided + r.avoided, reused: t.reused + r.reused, cost: t.cost + r.cost, saved: t.saved + r.saved, currency: k });
  }
  return Array.from(by.values());
}

/** The price a person typed: nothing or 0 = no price, null = not a price. */
export function priceFrom(text: string): number | undefined | null {
  const s = text.replace(/,/g, '').trim(); if (!s) return undefined;
  const n = Number(s); return Number.isFinite(n) && n >= 0 ? n || undefined : null;
}
export function PriceField({ value, onChange }: { value?: number | string; onChange: (v: number | undefined) => void }) {
  const kept = value == null || value === '' ? undefined : priceFrom(String(value)) ?? undefined;
  const [text, setText] = useState(kept === undefined ? '' : String(kept));
  // another step, or undo: the box follows; what is being typed ("12.") stays as it is
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if ((priceFrom(text) ?? undefined) !== kept) setText(kept === undefined ? '' : String(kept)); }, [kept]);
  const bad = priceFrom(text) === null; const currency = appCurrency();
  return (
    <div className="space-y-1.5">
      <label htmlFor="st-price" className="block text-[12px] text-[#525252]">Price per call{currency ? ` (${currency})` : ''}</label>
      <input id="st-price" inputMode="decimal" className={`input w-full tabular-nums ${bad ? 'text-[#da1e28]' : ''}`} aria-invalid={bad} value={text} onChange={e => { setText(e.target.value); onChange(priceFrom(e.target.value) ?? undefined); }} />
    </div>
  );
}
