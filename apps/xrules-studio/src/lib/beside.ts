// Words and numbers of the page "Beside the old system" (platform/shadow.ts on the server).
export type Diff = { field: string; theirs: any; ours: any };
export type Pattern = { field: string; side: 'higher' | 'lower' | null; theirs: string | null; ours: string | null; n: number; open: number; alone: number; gap: number | null };
export type Totals = { total: number; same: number; settled: number; tofix: number; failed: number; open: number };
export type Verdict = 'ours' | 'theirs' | 'agreed';
export const VERDICTS: { value: Verdict; label: string; done: string }[] = [
  { value: 'ours', label: 'XRules is right', done: 'XRules is right' }, { value: 'theirs', label: 'The old system is right', done: 'To fix in XRules' }, { value: 'agreed', label: 'Accept the difference', done: 'Accepted' },
];
export const said = (v?: string | null) => VERDICTS.find(x => x.value === v)?.done || '';
export const show = (v: any): string => (v === null || v === undefined || v === '' ? 'blank' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 6 }) : Array.isArray(v) ? v.map(show).join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** 99.96% is not 100%: only no difference at all is. */
export const share = (part: number, all: number): string => { if (!all) return '—'; if (part === all) return '100%'; return `${(Math.floor((part / all) * 1000) / 10).toFixed(1)}%`; };
export const sayDiffs = (ds: Diff[]): string => ds.slice(0, 3).map(d => `${d.field}: ${show(d.theirs)} → ${show(d.ours)}`).join(' · ') + (ds.length > 3 ? ` · ${ds.length - 3} more` : '');
export const sayPattern = (p: Pattern): [string, string] => (p.side ? ['a number', `${p.side}${p.gap ? `, ${show(Math.abs(Math.round(p.gap * 100) / 100))} on average` : ''}`] : [show(p.theirs === 'true' ? true : p.theirs === 'false' ? false : p.theirs), show(p.ours === 'true' ? true : p.ours === 'false' ? false : p.ours)]);
/** "A = Approve, D = Decline" ↔ { A: 'Approve', D: 'Decline' } */
export const wordsText = (v?: Record<string, string>) => Object.entries(v || {}).map(([a, b]) => `${a} = ${b}`).join(', ');
/** null: not written as "A = Approve, D = Decline". A part without "=" belongs to the word before it, which has a comma of its own. */
export function readWords(t: string): Record<string, string> | null {
  const out: [string, string][] = [];
  for (const part of t.split(/[,\n]/)) {
    const i = part.indexOf('='); if (!part.trim()) continue;
    if (i >= 0) { if (!part.slice(0, i).trim()) return null; out.push([part.slice(0, i).trim(), part.slice(i + 1)]); }
    else if (out.length) out[out.length - 1][1] += `,${part}`; else return null;
  }
  return Object.fromEntries(out.map(([a, b]) => [a, b.trim()]));
}
/** "1,000" is 1000; null: not a number of 0 or more. */
export const readTolerance = (t: string): number | null => { const x = t.trim(); const n = Number(/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(x) ? x.replace(/,/g, '') : x); return Number.isFinite(n) && n >= 0 ? n : null; };
/** A long file goes in parts and the server counts within a part; a person looks for the request in the file.
 *  `n`: how many are in this part. The server gives no number when it is one. */
export const inFile = (message: string, from: number, n: number): string => (n === 1 ? `Request ${from + 1}: ${message}` : message.replace(/^Request (\d+):/, (_, k) => `Request ${from + Number(k)}:`));
export const example = (words: { path: string; type?: string }[], outs: string[]): string => {
  const input: any = {}; for (const w of words.slice(0, 6)) { const ks = w.path.split('.'); let o = input; ks.slice(0, -1).forEach(k => { o = o[k] = o[k] && typeof o[k] === 'object' ? o[k] : {}; }); o[ks[ks.length - 1]] = /number|money|integer/.test(w.type || '') ? 0 : /bool/.test(w.type || '') ? false : ''; }
  return JSON.stringify({ items: [{ key: '2026-000123', at: '2026-12-01T09:30:00+07:00', input, answer: Object.fromEntries((outs.length ? outs.slice(0, 3) : ['decision']).map(o => [o, ''])) }] }, null, 2);
};
