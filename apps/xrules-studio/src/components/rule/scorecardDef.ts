// A scorecard's bands as short text, and its score worked out as the server does it (execute.service.ts, runScorecard).
import { isNumText, numberList, readValue, threeDigits, valueText } from './plainValue';

const NUM = '-?[\\d,]*\\.?\\d+'; const n = (t: string) => Number(t.replace(/,/g, ''));
const SIGN: Record<string, string> = { lt: '<', lte: '<=', gt: '>', gte: '>=' };
const RANGE = new RegExp(`^(${NUM})\\s*(?:to|\\.\\.|–)\\s*(${NUM})$`, 'i');
const DATES = /^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}\s*(?:to|\.\.|–)\s*\d{1,4}[-/]\d{1,2}[-/]\d{1,4}$/i;
/** Do the other bands hold codes of three digits? */
export const bandCodes = (bands: any[], but: number): boolean => bands.some((b, i) => i !== but && [b?.match?.eq, ...(Array.isArray(b?.match?.in) ? b.match.in : [])].some(v => /^\d{3}$/.test(String(v ?? ''))));
/** The parts of a list; a comma inside quotes belongs to its part. */
const parts = (t: string) => (t.match(/"(?:[^"\\]|\\.)*"|[^,]+/g) || []).map(x => x.trim()).filter(Boolean);
/** One value of a band. Text with a comma, or that would read as a comparison, is quoted. */
const one = (v: any) => (typeof v === 'string' && v !== '' && (/,/.test(v) || /^[<>≤≥=]/.test(v) || RANGE.test(v)) ? JSON.stringify(v) : valueText(v));

export function matchText(m: any): string {
  if (!m || typeof m !== 'object') return ''; if ('eq' in m) return one(m.eq);
  for (const k of Object.keys(SIGN)) if (k in m) return `${SIGN[k]} ${m[k]}`;
  if (Array.isArray(m.btw)) return `${m.btw[0]} to ${m.btw[1]}`; if (Array.isArray(m.in)) return m.in.map(one).join(', ');
  return '';
}
/** null: it can't be read ("< abc", "30 to 20"), so nothing is saved. `codes`: the attribute has bands of three-digit codes,
 *  so "100,200" is two of them. */
export function readMatch(text: string, codes = false): any | null {
  const t = text.trim().replace(/^≤/, '<=').replace(/^≥/, '>=');
  const c = t.match(/^(<=|>=|<|>)\s*(.*)$/);
  if (c) return isNumText(c[2]) ? { [Object.keys(SIGN).find(k => SIGN[k] === c[1])!]: n(c[2]) } : null;
  const r = t.match(RANGE); if (r) return isNumText(r[1]) && isNumText(r[2]) && n(r[1]) <= n(r[2]) ? { btw: [n(r[1]), n(r[2])] } : null;
  // a band compares numbers only: a range of dates would never hold
  if (DATES.test(t)) return null;
  const list = numberList(t) || (codes ? threeDigits(t) : null); if (list) return { in: list.map(readValue) };
  const v = readValue(t); if (typeof v !== 'string' || !t.includes(',') || /^"[^]*"$/.test(t) && parts(t).length === 1) return { eq: v };
  const xs = parts(t).map(readValue); return xs.length > 1 ? { in: xs } : { eq: xs[0] ?? '' };
}

function inBand(value: any, m: any): boolean {
  if (!m || typeof m !== 'object') return false; if ('eq' in m) return value === m.eq;
  if ('lt' in m) return Number(value) < Number(m.lt); if ('lte' in m) return Number(value) <= Number(m.lte);
  if ('gt' in m) return Number(value) > Number(m.gt); if ('gte' in m) return Number(value) >= Number(m.gte);
  if (Array.isArray(m.btw)) return Number(value) >= Number(m.btw[0]) && Number(value) <= Number(m.btw[1]);
  return Array.isArray(m.in) && m.in.includes(value);
}
/** `bands`: the band each attribute takes (null: none). `threshold`: the one that gives the decision, by its place in the definition. */
export function scoreOf(def: any, get: (name: string) => any): { score: number; bands: (number | null)[]; threshold: number | null; decision: any } {
  const bands = (def?.attributes || []).map((a: any) => { const i = (a.bands || []).findIndex((b: any) => inBand(get(a.name), b.match)); return i < 0 ? null : i; });
  const score = bands.reduce((t: number, b: number | null, i: number) => t + (b === null ? 0 : Number(def.attributes[i].bands[b].points || 0)), 0);
  const hit = byScore(def?.thresholds || []).find(x => score >= Number(x.t.score));
  return { score, bands, threshold: hit ? hit.i : null, decision: hit ? hit.t.decision : null };
}
/** Thresholds from high to low, each with its place in the definition. */
export const byScore = (ts: any[]): { t: any; i: number }[] => ts.map((t, i) => ({ t, i })).sort((a, b) => Number(b.t.score) - Number(a.t.score));
export const mostPoints = (def: any): number => (def?.attributes || []).reduce((t: number, a: any) => t + ((a.bands || []).length ? Math.max(...a.bands.map((b: any) => Number(b.points) || 0)) : 0), 0);
