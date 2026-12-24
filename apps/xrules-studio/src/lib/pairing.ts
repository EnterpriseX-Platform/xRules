// The pairs of a legacy import as a person sees them, and the field map they are sent as. What a dropped map says beside the names
// (values, code, join, stopWhen) stays with the entries that keep both names.
export type Word = { term: string; path: string; type: string };
export type Pair = { word: string; legacy: string; score: number };
type Entry = { from: string; to: string; [k: string]: any };
export type FieldMap = { inputs?: Entry[]; outputs?: Entry[]; [k: string]: any };
export type As = 'in' | 'out';
export type PairRow = { key: string; word: string; term: string; legacy: string; as: As; suggested: boolean };

const list = (x: any): Entry[] => (Array.isArray(x) ? x.filter(e => e && typeof e === 'object') : []);
/** One row for each pair of the map, then the words it does not name, with the suggestion for them. */
export function rowsOf(words: Word[], pairs: Pair[], map?: FieldMap | null): PairRow[] {
  const term = new Map(words.map(w => [w.path, w.term])); const mapped: PairRow[] = [];
  const add = (as: As, word: string, legacy: string, i: number) => { if (term.has(word)) mapped.push({ key: `${as}:${i}`, word, term: term.get(word)!, legacy, as, suggested: false }); };
  list(map?.inputs).forEach((e, i) => add('in', e.from, e.to, i)); list(map?.outputs).forEach((e, i) => add('out', e.to, e.from, i));
  const named = new Set(mapped.map(r => r.word)), used = new Set([...list(map?.inputs).map(e => e.to), ...list(map?.outputs).map(e => e.from)]); const near = new Map(pairs.filter(p => !used.has(p.legacy)).map(p => [p.word, p.legacy]));
  const open = words.filter(w => !named.has(w.path)).map((w): PairRow => ({ key: `word:${w.path}`, word: w.path, term: w.term, legacy: near.get(w.path) || '', as: 'in', suggested: near.has(w.path) }));
  return [...mapped, ...open.filter(r => r.legacy), ...open.filter(r => !r.legacy)];
}
/** The field map of these rows; null when nothing is paired and the dropped map says nothing else. */
export function mapOf(rows: PairRow[], dropped?: FieldMap | null): FieldMap | null {
  const shown = new Set(rows.map(r => r.word)); const { inputs: _in, outputs: _out, ...more } = dropped || {};
  const side = (as: As): Entry[] => {
    const word = as === 'in' ? 'from' : 'to', legacy = as === 'in' ? 'to' : 'from'; const old = list(as === 'in' ? dropped?.inputs : dropped?.outputs);
    // an entry for a name that is no word of the project (reasons, setDecision) has no row, and stays
    return [...rows.filter(r => r.as === as && r.legacy).map(r => old.find(e => e[word] === r.word && e[legacy] === r.legacy) || ({ [word]: r.word, [legacy]: r.legacy } as Entry)), ...old.filter(e => !shown.has(e[word]))];
  };
  const inputs = side('in'), outputs = side('out'); return inputs.length || outputs.length || Object.keys(more).length ? { ...more, inputs, outputs } : null;
}
/** Do two maps say the same pairs, in whatever order? */
export const samePairs = (a?: FieldMap | null, b?: FieldMap | null): boolean => {
  const say = (m?: FieldMap | null) => JSON.stringify([list(m?.inputs), list(m?.outputs)].map(x => x.map(e => `${e.from}\n${e.to}`).sort())); return say(a) === say(b);
};
