// The lines an edit of a long decision table changed, put into the table held here (the Studio's side: components/rule/lineSave.ts).
import { AppError, ValidationError } from '../utils/errors.js';

/** The table is not the one the lines were made from: the Studio asks what to keep. */
const changed = () => new AppError('LINES_CHANGED', 'The table was changed by somebody else in the meantime', 409);
const names = (cols: any) => (Array.isArray(cols) ? cols : []).map((c: any) => String(c?.name || c?.id || ''));
const same = (a: string[], b: any) => Array.isArray(b) && a.length === b.length && a.every((x, i) => x === b[i]);

const plain = (x: any) => JSON.stringify(x, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/** What somebody else did to other lines stays; a line both changed, or other columns, is refused: people decide which one it is. */
export function putLines(def: any, save: any): any {
  const { from, rest, remove = [], put = [] } = save || {}; const object = (x: any) => !!x && typeof x === 'object' && !Array.isArray(x);
  if (!object(from) || (rest !== undefined && !object(rest)) || !Array.isArray(remove) || !Array.isArray(put) || put.some((p: any) => !object(p?.line) || typeof p.line.id !== 'string' || !p.line.id)) throw new ValidationError('definition_lines does not say which lines changed');
  const { rules: _lines, ...kept } = def || {}; const held: any[] = Array.isArray(def?.rules) ? def.rules : [];
  if (!same(names(def?.inputs), from.inputs) || !same(names(def?.outputs), from.outputs)) throw changed();
  const lines = new Map<string, any>(); for (const r of held) { if (!r?.id || lines.has(r.id)) throw changed(); lines.set(r.id, r); }
  for (const id of remove) lines.delete(id);
  // a new line goes under the one it was put under, which may be new itself
  const under = new Map<string | null, any[]>(); const added = new Set<string>();
  for (const p of put) {
    if (p.after === undefined) { const at = lines.get(p.line.id); if (!at || (p.was && plain(at) !== plain(p.was))) throw changed(); lines.set(p.line.id, p.line); continue; }
    if (lines.has(p.line.id) || added.has(p.line.id) || (p.after !== null && !lines.has(p.after) && !added.has(p.after))) throw changed();
    added.add(p.line.id); const at = under.get(p.after); if (at) at.push(p.line); else under.set(p.after, [p.line]);
  }
  const rules: any[] = [];
  // walked with a list of its own: thousands of new lines stand each under the one before
  const place = (first: any[]) => { const todo = [...first].reverse(); while (todo.length) { const line = todo.pop(); rules.push(line); const next = under.get(line.id); if (next) for (let i = next.length - 1; i >= 0; i--) todo.push(next[i]); } };
  place(under.get(null) || []); Array.from(lines.values()).forEach(line => place([line]));
  return { ...(rest || kept), rules };
}
