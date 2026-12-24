// Lines are typed with the project's words and stored with their data paths. Both views of a table read and write alike.
import { date8, dateText } from './cellText';
import { isNumText, plainNum } from './plainValue';
type Word = { term?: string; path?: string };
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function lineWords(terms: Word[], made: { label: string; path: string }[] = []) {
  const own = terms.filter(t => t.term && t.path && t.term !== t.path) as { term: string; path: string }[];
  const byPath = [...own].sort((a, b) => b.path.length - a.path.length), byTerm = [...own].sort((a, b) => b.term.length - a.term.length);
  const known = [...terms.filter(t => t.term && t.path).map(t => ({ term: t.term!, path: t.path! })), ...made.map(m => ({ term: m.label, path: m.path }))].sort((a, b) => b.term.length - a.term.length);
  const signs = (o: string) => o.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
  /** A value that is a small formula, shown with the words. */
  const toWords = (v: any) => { let o = String(v ?? ''); if (!/[A-Za-z_]/.test(o)) return o; byPath.forEach(t => { if (o.includes(t.path)) o = o.replace(new RegExp(`(?<![\\w.])${esc(t.path)}(?![\\w])`, 'g'), `⟦${t.term}⟧`); }); return o.replace(/⟦|⟧/g, '').replace(/\s*\*\s*/g, ' × ').replace(/\s*\/\s*/g, ' ÷ '); };
  // in one go, the longest name first; what is written as a path stays one. Another letter case is read as the word only in a text
  // that is a formula through and through: "Self-employed (Income)" is a value
  const exact = new Map(byTerm.map(t => [t.term, t.path] as [string, string])), paths = new Set(terms.map(t => t.path).filter(Boolean) as string[]);
  const anyCase = new Map<string, string>(); byTerm.forEach(t => { if (!anyCase.has(t.term.toLowerCase())) anyCase.set(t.term.toLowerCase(), t.path); });
  const names = Array.from(new Set([...Array.from(exact.keys()), ...Array.from(paths)])).sort((a, b) => b.length - a.length);
  const anyName = names.length ? new RegExp(`(?<![\\p{L}\\p{N}_.])(?:${names.map(esc).join('|')})(?![\\p{L}\\p{N}_])`, 'giu') : null;
  const letter = new RegExp('\\p{L}', 'u');
  const toPaths = (v: string) => { if (!/[×÷*/+()^]|\s-\s|^[A-Z_]+\(/.test(v)) return v; if (!anyName || !own.length) return signs(v);
    const formula = !letter.test(v.replace(anyName, '').replace(/[A-Z_]+\(/g, '('));
    return signs(v.replace(anyName, m => exact.get(m) ?? (paths.has(m) || !formula ? m : anyCase.get(m.toLowerCase()) ?? m))); };
  /** Does the text name a word (whole, not inside another)? Yes while no word is known yet. */
  const all = Array.from(new Set(known.flatMap(k => [k.term.toLowerCase(), k.path.toLowerCase()]))); const inWord = new RegExp('[\\p{L}\\p{N}_.]', 'u'), after = new RegExp('[\\p{L}\\p{N}_]', 'u');
  const has = (t: string) => { const s = t.toLowerCase(); return !all.length || all.some(x => { for (let i = s.indexOf(x); i >= 0; i = s.indexOf(x, i + 1)) if (!inWord.test(s[i - 1] || ' ') && !after.test(s[i + x.length] || ' ')) return true; return false; }); };
  /** A whole cell of the table with its formula in words; as stored when there is no word in it, so "A/B" stays a value. */
  const cellWords = (t: string) => { const bare = (x: string) => signs(x).replace(/\s/g, ''); const w = toWords(t); return bare(w) !== bare(t) && bare(toPaths(w)) === bare(t) ? w : t; };
  /** A result: a number, yes / no, "quoted text", or a word (or a formula of words) that is worked out. */
  const toResult = (v: string): any => {
    const x = v.trim(); if (x === '') return null;
    // 001 is a code: as a number it would lose its zeros
    if (/^-?0\d+$/.test(x)) return `"${x}"`;
    if (isNumText(x)) return Number(plainNum(x)); if (x === 'true' || x === 'false') return x === 'true';
    if (x.includes('/') && date8(x)) return dateText(x);   // 31/12/2026 is a day, not a division
    if (/^".*"$|^'.*'$/.test(x)) return `"${x.slice(1, -1)}"`;
    const lc = x.toLowerCase(); const w = known.find(k => k.term.toLowerCase() === lc || k.path.toLowerCase() === lc); if (w) return w.path;
    let o = x; known.forEach(k => { if (k.term !== k.path) o = o.replace(new RegExp(`(?<![\\p{L}\\p{N}_.])${esc(k.term)}(?![\\p{L}\\p{N}_])`, 'giu'), k.path); });
    return signs(o);
  };
  const resultText = (c: any): string => { if (c === null || c === undefined) return ''; if (typeof c !== 'string') return String(c); const w = known.find(k => k.path === c); return w ? w.term : toWords(c); };
  /** How a typed result is read, shown beside it. `type` = what the result holds: in a text result a plain word such as A or Refer is that text. */
  const resultKind = (c: any, type?: string): 'text' | 'word' | 'formula' | 'unknown' | null => { if (typeof c !== 'string' || !c.trim()) return null; if (/^".*"$/.test(c.trim())) return 'text';
    if (known.some(k => k.path === c)) return 'word'; if (/[*/+()^]|\s-\s|^if\b/i.test(c)) return 'formula'; return /^(string|text)$/i.test(type || '') ? 'text' : 'unknown'; };
  return { has, toWords, toPaths, cellWords, toResult, resultText, resultKind };
}
export type LineWords = ReturnType<typeof lineWords>;
