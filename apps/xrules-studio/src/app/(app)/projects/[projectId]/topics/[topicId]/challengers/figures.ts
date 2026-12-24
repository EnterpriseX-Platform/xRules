// The figures behind the page: how sure a difference between the two sides is, and result cells that stay numbers.

export type Gap = { by: number; low: number; high: number };
const Z = 1.959964;   // 95%
/** The range a rate lies in, given how many were counted (Wilson): it also holds for few cases and for rates of 0% or 100%. */
function range(hits: number, n: number) {
  const p = hits / n, z2 = Z * Z, mid = (p + z2 / (2 * n)) / (1 + z2 / n), half = (Z / (1 + z2 / n)) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { p, low: Math.max(0, mid - half), high: Math.min(1, mid + half) };
}
/** Challenger minus champion, with its 95% range (Newcombe); null while one side has no cases. */
export function gapOf(champion: { hits?: number; n?: number }, challenger: { hits?: number; n?: number }): Gap | null {
  if (!champion.n || !challenger.n) return null;
  const a = range(champion.hits || 0, champion.n), b = range(challenger.hits || 0, challenger.n); const by = b.p - a.p;
  return { by, low: by - Math.sqrt((b.p - b.low) ** 2 + (a.high - a.p) ** 2), high: by + Math.sqrt((b.high - b.p) ** 2 + (a.p - a.low) ** 2) };
}
/** A difference of two rates in points: +3.2, −0.4, 0.0 */
export const points = (x: number): string => { const n = Math.round(x * 1000) / 10; return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}`; };

/** A table as it is saved: a number typed into a column that holds numbers is a number again. Cells nobody touched stay as they are. */
export function numbersKept(typed: any, saved: any, champion?: any): any {
  if (!Array.isArray(typed?.rules)) return typed;
  const holds = (k: number) => [saved, champion].some(d => (d?.rules || []).some((r: any) => typeof r?.outputs?.[k] === 'number'));
  const cell = (v: any, i: number, k: number) => (typeof v !== 'string' || v === saved?.rules?.[i]?.outputs?.[k] || !/^\s*-?\d+(\.\d+)?\s*$/.test(v) || !holds(k) ? v : Number(v));
  return { ...typed, rules: typed.rules.map((r: any, i: number) => (Array.isArray(r?.outputs) ? { ...r, outputs: r.outputs.map((v: any, k: number) => cell(v, i, k)) } : r)) };
}
