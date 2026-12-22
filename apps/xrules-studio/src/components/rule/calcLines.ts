// What each edit of a calculation saves: a line keeps its id, its table and the formula the table came from.
import type { RuleTable } from '@/lib/ruleTables';

export type CalcLine = { name: string; expr: string; label?: string; id?: string; table?: RuleTable; formula?: string; [k: string]: any };
export const setAt = (lines: CalcLine[], i: number, p: Partial<CalcLine>): CalcLine[] => lines.map((l, j) => (j === i ? { ...l, ...p } : l));
/** The result's name. `label`: what it reads as while it is no word of the project yet; a word has its own name, so none is kept. */
export const nameLine = (lines: CalcLine[], i: number, name: string, label?: string): CalcLine[] => lines.map((l, j) => {
  if (j !== i) return l; const { label: was, ...rest } = l; void was;
  // the first result of a lookup table is the line itself, under its old name
  if (l.table?.kind === 'lookup' && l.table.outputs?.[0] === l.name) rest.table = { ...l.table, outputs: [name, ...l.table.outputs.slice(1)] };
  return label === undefined ? { ...rest, name } : { ...rest, name, label };
});
/** The lines of a saved calculation. One that is a table may have been saved without a formula: it gets an empty one. */
export const loadLines = (def: any): CalcLine[] => (Array.isArray(def?.lines) && def.lines.length ? (def.lines as any[]).map(l => (typeof l.expr === 'string' ? l : { ...l, expr: String(l.expr ?? '') })) : [{ name: '', expr: '' }]);
/** Where a line comes from, kept as `annotation` like the note of a table's line; imported lines may have it as `note`. */
export const noteOf = (l: { annotation?: any; note?: any }): string => Array.from(new Set([l.annotation, l.note].filter(x => typeof x === 'string' && x.trim()))).join(' · ');
export const setNote = (lines: CalcLine[], i: number, text: string): CalcLine[] => lines.map((l, j) => { if (j !== i) return l; const { annotation, note, ...rest } = l; void annotation; void note; return (text.trim() ? { ...rest, annotation: text.trim() } : rest) as CalcLine; });
/** "Turn into a table" keeps the formula, "Back to the formula" takes it back. */
export const lineToTable = (lines: CalcLine[], i: number, table: RuleTable): CalcLine[] => lines.map((l, j) => (j === i ? { ...l, table, formula: l.expr, expr: '' } : l));
export const lineToFormula = (lines: CalcLine[], i: number): CalcLine[] => lines.map((l, j) => { if (j !== i || !l.formula) return l; const { table, formula, ...rest } = l; void table; return { ...rest, expr: formula } as CalcLine; });
