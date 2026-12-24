// The lines an edit of a long decision table changed, put into the table held here (the Studio's side: components/rule/lineSave.ts).
import { AppError, ValidationError } from '../utils/errors.js';

/** The table is not the one the lines were made from: the Studio asks what to keep. */
const changed = () => new AppError('LINES_CHANGED', 'The table was changed by somebody else in the meantime', 409);
const names = (cols: any) => (Array.isArray(cols) ? cols : []).map((c: any) => String(c?.name || c?.id || ''));
const same = (a: string[], b: any) => Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

const plain = (x: any) => JSON.stringify(x ?? null, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/** What somebody else did to other lines stays; a line both changed, or other columns, is refused: people decide which one it is. */
export function putLines(def: any, save: any): any {
  const { from, rest, set, remove = [], put = [] } = save || {}; const object = (x: any) => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!object(from) || (rest !== undefined && !object(rest)) || (set !== undefined && (!object(set) || Object.values(set).some(x => !object(x)))) || !Array.isArray(remove) || !Array.isArray(put) || put.some((p: any) => !object(p?.line) || typeof p.line.id !== 'string' || !p.line.id)) throw new ValidationError('definition_lines does not say which lines changed');
  const { rules: _lines, ...kept } = def || {}; const held: any[] = Array.isArray(def?.rules) ? def.rules : [];
  if (!same(names(def?.inputs), from.inputs) || !same(names(def?.outputs), from.outputs)) throw changed();
  const lines = new Map<string, any>(); for (const r of held) { if (!r?.id || lines.has(r.id)) throw changed(); lines.set(r.id, r); }
  for (const x of remove) { const id = typeof x === 'string' ? x : x?.id; const at = lines.get(id); if (at && x?.was && plain(at) !== plain(x.was)) throw changed(); lines.delete(id); }
  // a setting of the table (which line wins, the columns): only those that were changed. One that was open and is chosen by now stays
  const about: any = { ...(rest || kept) };
  for (const [k, { was, now }] of Object.entries<any>(set || {})) { if (k === 'rules' || plain(kept[k]) === plain(now)) continue; if (plain(kept[k]) !== plain(was)) { if (was == null) continue; throw changed(); } if (now === undefined) delete about[k]; else about[k] = now; }
  // saved before, but the answer got lost: it is there already
  const there = (line: any) => lines.has(line.id) && plain(lines.get(line.id)) === plain(line);
  // a new line goes under the one it was put under, which may be new itself
  const under = new Map<string | null, any[]>(); const added = new Set<string>();
  for (const p of put) {
    if (p.after === undefined) { const at = lines.get(p.line.id); if (at && there(p.line)) continue; if (!at || (p.was && plain(at) !== plain(p.was))) throw changed(); lines.set(p.line.id, p.line); continue; }
    if (there(p.line)) continue;
    if (lines.has(p.line.id) || added.has(p.line.id) || (p.after !== null && !lines.has(p.after) && !added.has(p.after))) throw changed();
    added.add(p.line.id); const at = under.get(p.after); if (at) at.push(p.line); else under.set(p.after, [p.line]);
  }
  const rules: any[] = [];
  // walked with a list of its own: thousands of new lines stand each under the one before
  const place = (first: any[]) => { const todo = [...first].reverse(); while (todo.length) { const line = todo.pop(); rules.push(line); const next = under.get(line.id); if (next) for (let i = next.length - 1; i >= 0; i--) todo.push(next[i]); } };
  place(under.get(null) || []); Array.from(lines.values()).forEach(line => place([line]));
  return { ...about, rules };
}
