// The days a line of a table, or a whole rule, holds: validFrom and validTo beside its content (2026-03-01, both days included).
// What is typed for them, how they read, and their two columns in a sheet. Nothing is written for a line that always holds.
import { date8, dateText } from './cellText';

export type Dated = { validFrom?: string | null; validTo?: string | null };
/** The titles of their columns, in the table and in a sheet. */
export const DATE_TITLES = ['Valid from', 'Valid until'] as const;
export const isDated = (x: Dated | null | undefined): boolean => !!(x?.validFrom || x?.validTo);
export const anyDated = (xs: (Dated | null | undefined)[]): boolean => xs.some(isDated);

/** "31/3/2026", "20260331" and "2026-03-31" → "2026-03-31"; '' for nothing, null when it is no date. */
export const readDay = (text: any): string | null => { const t = String(text ?? '').trim(); return !t ? '' : date8(t) ? dateText(t) : null; };
/** What is wrong with the two days as they are typed; '' when nothing is. */
export function datesProblem(from: any, to: any): string {
  const [a, b] = [readDay(from), readDay(to)]; const bad = a === null ? from : b === null ? to : null;
  if (bad !== null) return `"${String(bad).trim()}" is not a date`;
  return a && b && b < a ? 'The end date is before the start date' : '';
}
/** The line with these days in place of its own; a line without them holds no word of them. */
export function withDates<T extends object>(line: T, from: string, to: string): T {
  const { validFrom, validTo, ...rest } = line as T & Dated; void validFrom; void validTo;
  return { ...rest, ...(from && { validFrom: from }), ...(to && { validTo: to }) } as unknown as T;
}
/** An editor sends the whole content of a rule, some of them only what they know of it: the days of the rule stay as they are kept. */
export function keepDates(now: any, held: any): any {
  if (!now || typeof now !== 'object') return now; const kept = (['validFrom', 'validTo'] as const).filter(k => held?.[k] !== undefined && now[k] === undefined);
  return kept.length ? { ...now, ...Object.fromEntries(kept.map(k => [k, held[k]])) } : now;
}
/** "from 2026-03-01 until 2026-03-31" */
export const dateWords = (x: Dated | null | undefined): string => [x?.validFrom && `from ${dateText(x.validFrom)}`, x?.validTo && `until ${dateText(x.validTo)}`].filter(Boolean).join(' ');
/** The same days compared as a text, '' for a line that always holds. */
export const dateSign = (x: Dated | null | undefined): string => (isDated(x) ? `${x!.validFrom || ''}/${x!.validTo || ''}` : '');
