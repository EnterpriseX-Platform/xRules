// Pairs the words of a project with the names of another system by how the names are written: monthly_income with App.MonthlyIncome.
// It only suggests: a person looks at the pairs before the file is read with them.
import { prisma } from '../../config/database.js';
import { ValidationError } from '../../utils/errors.js';
import { assertEdit } from '../../services/_access.js';
import type { AuthUser } from '../../middleware/auth.js';

export type LegacyField = { path: string; type: 'number' | 'text' };
export type Word = { term: string; path: string; type: string };
export type Pair = { word: string; legacy: string; score: number };
export const FIELDS_MAX = 2000;
const KEEP = 0.6, OTHER_TYPE = 0.3;

/** The parts of the last name of a path: App.MonthlyIncome12M gives monthly, income, 12, m. */
export function partsOf(path: string): string[] {
  const last = String(path).split(/[./\\]/).filter(Boolean).pop() || '';
  return last.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2').replace(/(\p{N})(\P{N})/gu, '$1 $2').replace(/(\P{N})(\p{N})/gu, '$1 $2').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
}
// yes or no is a number in one system and a letter in another, and so is a date: those say nothing about a pair
const kind = (type: string) => (type === 'number' || type === 'money' ? 'number' : type === 'text' || type === 'enum' ? 'text' : null);
const asOne = (path: string) => partsOf(path).join('');

/** One word for one name at most. Where two are equally near nothing is suggested: a guess there would look like a finding. */
export function suggestPairs(words: Word[], fields: LegacyField[]): Pair[] {
  const byPart = new Map<string, number[]>(), byName = new Map<string, number[]>(); const parts = fields.map(f => new Set(partsOf(f.path)));
  const add = (m: Map<string, number[]>, k: string, i: number) => { const at = m.get(k); if (at) at.push(i); else m.set(k, [i]); };
  fields.forEach((f, i) => { for (const p of parts[i]) add(byPart, p, i); const one = asOne(f.path); if (one) add(byName, one, i); });
  const near: Pair[] = [];
  for (const w of words) {
    const best = new Map<number, number>(); const put = (i: number, score: number) => { if (score > (best.get(i) || 0)) best.set(i, score); };
    for (const name of new Set([w.path, w.term])) {
      const mine = new Set(partsOf(name)); for (const i of byName.get(asOne(name)) || []) put(i, 1);
      const shared = new Map<number, number>(); for (const p of mine) for (const i of byPart.get(p) || []) shared.set(i, (shared.get(i) || 0) + 1);
      for (const [i, n] of shared) put(i, (2 * n) / (mine.size + parts[i].size));
    }
    for (const [i, s] of best) { const a = kind(w.type); const score = Math.round((s - (a && a !== fields[i].type ? OTHER_TYPE : 0)) * 1000) / 1000; if (score >= KEEP) near.push({ word: w.path, legacy: fields[i].path, score }); }
  }
  // the nearest first; what is taken, or stands between two, is not offered again
  const out: Pair[] = [], usedWords = new Set<string>(), usedNames = new Set<string>();
  for (const score of [...new Set(near.map(p => p.score))].sort((a, b) => b - a)) {
    const level = near.filter(p => p.score === score && !usedWords.has(p.word) && !usedNames.has(p.legacy));
    const count = (of: 'word' | 'legacy') => { const m = new Map<string, number>(); for (const p of level) m.set(p[of], (m.get(p[of]) || 0) + 1); return m; };
    const perWord = count('word'), perName = count('legacy');
    for (const p of level) { if (perWord.get(p.word) === 1 && perName.get(p.legacy) === 1) out.push(p); usedWords.add(p.word); usedNames.add(p.legacy); }
  }
  return out;
}

/** The words of the project and the pairs suggested for these names. */
export async function pairs(body: { projectId?: string; fields?: LegacyField[] }, user: AuthUser): Promise<{ words: Word[]; pairs: Pair[] }> {
  if (!body.projectId) throw new ValidationError('projectId required'); const p = await assertEdit(String(body.projectId), user, 'products');
  const seen = new Set<string>(), fields: LegacyField[] = [];
  for (const f of (Array.isArray(body.fields) ? body.fields : []).slice(0, FIELDS_MAX)) { const path = typeof f?.path === 'string' ? f.path.slice(0, 300) : ''; if (path && !seen.has(path)) { seen.add(path); fields.push({ path, type: f.type === 'number' ? 'number' : 'text' }); } }
  // a total over a list is worked out, never sent
  const list = await prisma.vocabularyTerm.findMany({ where: { projectId: p.id, deletedAt: null }, select: { term: true, path: true, type: true }, orderBy: { term: 'asc' }, take: 5000 });
  const words = Array.from(new Map(list.filter(w => !w.path.startsWith('@')).map(w => [w.path, { term: w.term, path: w.path, type: w.type }])).values());
  return { words, pairs: suggestPairs(words, fields) };
}
