// Names offered while they are typed: the same order in the list of the sentence editor and in a formula.
export type Offer = { label: string; insert: string; kind: 'Field' | 'Function'; /** another name it is known by: the data path, SUM */ also?: string; hint?: string };

/** How well a name fits: 0 the name itself, 1 starts with it, 2 a word inside starts with it, 3 somewhere inside, 9 not at all. */
export function rankName(q: string, label: string, also = ''): number {
  const t = q.trim().toLowerCase(), l = label.toLowerCase(), v = also.toLowerCase();
  if (!t || l === t || v === t) return 0;
  if (l.startsWith(t) || (v && v.startsWith(t))) return 1;
  if (l.split(/[\s_.:\-]+/).some(w => w.startsWith(t))) return 2;
  return l.includes(t) || v.includes(t) ? 3 : 9;
}

const LANGUAGE = /^(if|then|else|and|or|not|true|false|has|reason|no|a)$/i;
/** The name being typed ends at the caret and starts after the last sign; `null` inside quoted text. */
function typed(text: string, caret: number): { from: number; words: { at: number; text: string }[] } | null {
  const before = text.slice(0, caret);
  let quote = ''; for (const c of before) { if (quote ? c === quote : c === '"' || c === "'") quote = quote ? '' : c; }
  if (quote) return null;
  const from = before.search(/[^+\-−*×/÷()=<>≥≤,!"'%]*$/); const words: { at: number; text: string }[] = [];
  for (const m of Array.from(before.slice(from).matchAll(/\S+/g))) words.push({ at: from + m.index!, text: m[0] });
  return { from, words: /\s$/.test(before) ? [] : words };
}

export type Suggestion = { from: number; /** the one Enter takes, -1 for none */ hi: number; items: Offer[] };
/** What to offer at the caret. A name may have spaces: the longest run of typed words that begins one is taken. */
export function suggest(text: string, caret: number, offers: Offer[], max = 8): Suggestion | null {
  for (const w of typed(text, caret)?.words || []) {
    const q = text.slice(w.at, caret);
    if (q.length < 2 || LANGUAGE.test(q) || /^[\d.]/.test(q)) continue;
    const fit = offers.map(o => ({ o, r: rankName(q, o.label, o.also) })).filter(x => x.r <= 2);
    if (!fit.length) continue;
    const done = fit.some(x => x.o.kind === 'Field' && x.o.label.toLowerCase() === q.toLowerCase());
    // the whole name is there: only longer names that begin with it are news, and none is chosen
    if (done && !fit.some(x => x.r === 1)) return null;
    const items = fit.filter(x => !done || x.r === 1).sort((a, b) => a.r - b.r || a.o.label.length - b.o.label.length).slice(0, max).map(x => x.o);
    return { from: w.at, hi: done ? -1 : 0, items };
  }
  return null;
}

/** The text with the suggestion in the place of what was typed of it, and where the caret goes. */
export function take(text: string, caret: number, s: Suggestion, o: Offer): { text: string; at: number } {
  const rest = text.slice(caret).replace(new RegExp('^[\\p{L}\\p{N}_]+', 'u'), ''); const head = text.slice(0, s.from) + o.insert;
  return { text: head + rest, at: head.length };
}

/** The name at the caret when nothing of that name is known: it can be asked for. Empty for a number, a sign or a known name. */
export function missingName(text: string, caret: number, offers: Offer[]): string {
  const t = typed(text, caret); if (!t || suggest(text, caret, offers)) return '';
  const words = [...t.words]; while (words.length && LANGUAGE.test(words[0].text)) words.shift();
  if (!words.length || words.some(w => LANGUAGE.test(w.text))) return '';
  const q = text.slice(words[0].at, caret);
  return q.length >= 3 && !/^[\d.]/.test(q) && !offers.some(o => rankName(q, o.label, o.also) === 0) ? q : '';
}

/** A field that was asked for, in the place of its name in a stored line. `name` = as the line holds it: known words in it are paths there. Quoted text stays. */
export const putField = (expr: string, name: string, path: string): string => expr.split(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/).map((p, i) => (i % 2 ? p
  : p.replace(new RegExp(`(?<![\\p{L}\\p{N}_.])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'gu'), () => path))).join('');
