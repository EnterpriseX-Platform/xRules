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
// ---- one change in a list that leaves everything else in it as it was
export const setAt = <T,>(xs: T[], i: number, p: Partial<T>): T[] => xs.map((x, k) => (k === i ? { ...x, ...p } : x));
export const without = <T,>(xs: T[], i: number): T[] => xs.filter((_, k) => k !== i);
export const putBack = <T,>(xs: T[], i: number, x: T): T[] => { const at = Math.min(i, xs.length); return [...xs.slice(0, at), x, ...xs.slice(at)]; };
