// A value typed in a box and shown in one. A number typed is a number, yes/no words are yes/no, a code with a leading
// zero stays text, and text that would read as something else is shown in quotes, so leaving a box never changes a value.
export function readValue(text: string): any {
  const t = text.trim();
  if (t === 'true') return true; if (t === 'false') return false; if (t === 'null') return null;
  if (/^-?(0|[1-9]\d*)(\.\d+)?$/.test(t) || /^-?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ''));
  if (/^"[^]*"$|^\{[^]*\}$|^\[[^]*\]$/.test(t)) { try { return JSON.parse(t); } catch { /* text that only looks like it */ } }
  return t;
}
export function valueText(v: any): string {
  if (v === undefined) return ''; if (typeof v !== 'string') return typeof v === 'number' ? String(v) : JSON.stringify(v);
  return readValue(v) === v ? v : JSON.stringify(v);
}
// ---- numbers and lists that look alike: 15,000 is a number, 100,200 may be two codes, 1,5 is neither
/** A number as it is typed: digits, with a comma between each three or none at all. */
export const isNumText = (t: string) => /^-?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$|^-?\.\d+$/.test(t.trim());
/** The number without its commas; any other text as it is. */
export const plainNum = (t: string) => (isNumText(t) ? t.replace(/,/g, '').trim() : t.trim());
/** "100,200": one number, or the codes 100 and 200. Null when it can only be a number ("15,000", "100,000"). */
export function threeDigits(t: string): string[] | null {
  if (!/^\d{3}(,\d{3})+$/.test(t.trim())) return null; const xs = t.trim().split(','); return xs.slice(1).includes('000') ? null : xs;
}
/** "1,000, 2,000": the space after a comma parts the numbers. Null when the text is not such a list. */
export function numberList(t: string): string[] | null {
  const xs = t.split(/,\s+/).map(x => x.trim()).filter(Boolean); return xs.length > 1 && xs.every(isNumText) ? xs.map(plainNum) : null;
}
// ---- one change in a list that leaves everything else in it as it was
export const setAt = <T,>(xs: T[], i: number, p: Partial<T>): T[] => xs.map((x, k) => (k === i ? { ...x, ...p } : x));
export const without = <T,>(xs: T[], i: number): T[] => xs.filter((_, k) => k !== i);
export const putBack = <T,>(xs: T[], i: number, x: T): T[] => { const at = Math.min(i, xs.length); return [...xs.slice(0, at), x, ...xs.slice(at)]; };
