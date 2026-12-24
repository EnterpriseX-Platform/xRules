// What an edit of a long decision table sends: the lines it changed, not the whole table. The server puts them into the table
// it holds (xrules-backend/src/services/line-save.ts) and refuses when that is not the table they were made from.
import { colName, type Line, type TableDef } from './tableDef';

export type LineSave = {
  /** the table the edit was made from */ from: { inputs: string[]; outputs: string[]; lines: number; /** when the rule was last saved, as far as the screen knows */ at?: string };
  /** what changed besides the lines: the columns, which line wins */ set?: Record<string, { was?: any; now?: any }>;
  remove: { id: string; was: Line }[];
  /** a line in place of the one with its id, which was `was`; with `after`, a new line under that one (null: at the top) */
  put: { line: Line; was?: Line; after?: string | null }[];
};
/** The same definition, whatever the order its parts are kept in (the database has an order of its own). */
export function sameValue(a: any, b: any): boolean {
  if (a === b) return true; if (a == null || b == null) return a == null && b == null;
  if (typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  const keys = (o: any) => Object.keys(o).filter(k => o[k] !== undefined); const ks = keys(a);
  return ks.length === keys(b).length && ks.every(k => b[k] !== undefined && sameValue(a[k], b[k]));
}
/** From this many lines on. Under it the whole table is small enough to send. */
export const LONG = 200;

/** Null when the lines alone do not say it: a short table, lines without an id of their own, another order, or most lines changed. */
export function lineSave(was: TableDef | undefined | null, now: TableDef): LineSave | null {
  const old = was?.rules || [], lines = now.rules || []; if (old.length < LONG || lines.length < LONG) return null;
  const at = new Map<string, number>(); for (let i = 0; i < old.length; i++) { const id = old[i]?.id; if (!id || at.has(id)) return null; at.set(id, i); }
  const put: LineSave['put'] = []; const kept = new Set<string>(); let last = -1, before: string | null = null;
  for (const line of lines) {
    const id = line?.id; if (!id || kept.has(id)) return null; kept.add(id);
    const i = at.get(id);
    if (i === undefined) put.push({ line, after: before });
    else { if (i < last) return null; last = i; if (old[i] !== line && !sameValue(old[i], line)) put.push({ line, was: old[i] }); }
    before = id;
  }
  if (put.length > lines.length / 3) return null;
  const a = was as any, b = now as any; const set: NonNullable<LineSave['set']> = {};
  Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).forEach(k => { if (k !== 'rules' && !sameValue(a[k], b[k])) set[k] = { was: a[k], now: b[k] }; });
  return { from: { inputs: (was!.inputs || []).map(colName), outputs: (was!.outputs || []).map(colName), lines: old.length }, ...(Object.keys(set).length > 0 && { set }), remove: old.filter(r => !kept.has(r.id!)).map(r => ({ id: r.id!, was: r })), put };
}
