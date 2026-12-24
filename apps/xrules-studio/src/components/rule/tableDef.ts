// What each edit of a decision table saves. Every function takes the definition as it is and gives it back with that one
// change, so what the open view does not show (run for each, reasons, notes, "or" groups) is never dropped.
import { newKey } from '../../lib/newKey';
import { isDateArg, kindOf } from './cellText';
import { dateSign, isDated, withDates } from './lineDates';
import { parseCellExpression, formatCellExpression } from './operators';
import { tableChecks, type Finding } from './tableChecks';

export type Line = {
  id?: string; inputs?: any[]; outputs?: any[]; annotation?: string; match?: string; seq?: string[];
  or?: { match?: string; when: Record<string, any> }[]; more?: { name: string; cell: any }[];
  reasons?: string[]; clear?: string[]; decision?: string;
  /** the first and the last day it holds; none = always */ validFrom?: string | null; validTo?: string | null; [k: string]: any;
};
export type TableDef = { hitPolicy?: string; inputs?: any[]; outputs?: any[]; rules?: Line[]; perItem?: any; [k: string]: any };
export type Side = 'inputs' | 'outputs';
export const PAGE = 100;

export const newId = () => newKey('r');
export const colName = (c: any): string => String(c?.name || c?.id || '');
const EMPTY: Record<Side, any> = { inputs: '-', outputs: null };
const isElse = (cell: any) => parseCellExpression(cell).operator === 'ELSE';
export const isAny = (cell: any) => ['ANY', 'ELSE'].includes(parseCellExpression(cell).operator);
export const noResult = (v: any) => v === null || v === undefined || v === '';
/** No condition of any kind: the line is true for every case. */
export const noConditions = (r: Line) => (r.inputs || []).every(isAny) && !(r.or || []).length && !(r.more || []).length;
/** Nothing written on the line yet. */
export const isEmptyLine = (r: Line) => noConditions(r) && !(r.inputs || []).some(isElse) && !(r.reasons || []).length && !(r.clear || []).length && !r.decision && !r.annotation && !isDated(r) && (r.outputs || []).every(noResult);
/** The cells of a line, one for each of `n` columns: lines saved before a column was added may have fewer. */
export const fill = (cells: any[] | undefined, n: number, empty: any) => Array.from({ length: Math.max(n, cells?.length || 0) }, (_, i) => (cells?.[i] === undefined ? empty : cells[i]));

/** A new table has no columns of its own yet: it starts with the fields of the rule's schemas. */
export function withColumns(def: TableDef, inputSchema?: any, outputSchema?: any): TableDef {
  const from = (s: any) => Object.entries(s?.properties || {}).map(([name, x]: [string, any]) => ({ name, type: x?.type || 'string' }));
  const inputs = def.inputs?.length ? def.inputs : from(inputSchema); const outputs = def.outputs?.length ? def.outputs : from(outputSchema);
  return inputs === def.inputs && outputs === def.outputs ? def : { ...def, inputs, outputs };
}

/** Which line wins, by the names the engine knows. */
export const policyOf = (def: TableDef) => { const p = String(def.hitPolicy || 'STANDARD').toUpperCase(); return p === 'FIRST' ? 'FIRST_MATCH' : p; };
/** Run once (no list), or once for each item of a list. */
export function setPerItem(def: TableDef, list: string, rollup?: string): TableDef {
  if (list) return { ...def, perItem: { ...(def.perItem || {}), list, rollup: rollup || def.perItem?.rollup || 'all' } };
  const { perItem, ...rest } = def; void perItem; return rest;
}

export const setLine = (def: TableDef, ri: number, p: Partial<Line>): TableDef => ({ ...def, rules: (def.rules || []).map((r, i) => (i === ri ? { ...r, ...p } : r)) });
/** A line saved with fewer cells than there are columns gets the missing ones, or the value typed there would be lost. */
export const setCell = (def: TableDef, ri: number, side: Side, ci: number, v: any): TableDef =>
  setLine(def, ri, { [side]: Object.assign(fill(def.rules?.[ri]?.[side], def[side]?.length || 0, EMPTY[side]), { [ci]: v }) });

/** A range of dates is two conditions of the line: the cell opens it (>=, >) and a further condition on the same word closes
 *  it (<=, <). Its place among the further conditions, or -1 when the cell opens no range. */
export function closesAt(r: Line, col: any, cell: any): number {
  if (r.match === 'any' || kindOf(col?.type) === 'number') return -1;
  const end = (c: any, op: RegExp) => { const p = parseCellExpression(c); return op.test(p.operator) && isDateArg(p.args[0]); };
  return end(cell, /^>=?$/) ? (r.more || []).findIndex(m => m.name === colName(col) && end(m.cell, /^<=?$/)) : -1;
}
/** A condition typed in a cell, with the second one a range of dates needs; the one the old range had goes with it. */
export function setCond(def: TableDef, ri: number, ci: number, cell: any, upTo?: string): TableDef {
  const r = def.rules?.[ri]; const next = setCell(def, ri, 'inputs', ci, cell); if (!r) return next;
  const col = def.inputs?.[ci]; const at = closesAt(r, col, r.inputs?.[ci]); if (at < 0 && !upTo) return next;
  const more = [...(r.more || []).filter((_, i) => i !== at), ...(upTo ? [{ name: colName(col), cell: upTo }] : [])];
  return setLine(next, ri, { more: more.length ? more : undefined });
}
/** What decides a line beside its cells, in words; empty when every cell must hold and there is nothing more. */
export function alsoWhen(r: Line, cols: any[], say: (name: string, cell: any) => string): string {
  const shown = new Set(cols.map((c, i) => closesAt(r, c, r.inputs?.[i]))); const any = r.match === 'any';
  return [...(any && (r.inputs || []).filter(c => !isAny(c)).length > 1 ? ['any one of the conditions on the left'] : []),
    ...(r.more || []).filter((_, i) => !shown.has(i)).map(m => `${any ? 'or' : 'and'} ${say(m.name, m.cell)}`),
    ...(r.or || []).map(g => `or ${Object.entries(g.when || {}).map(([n, c]) => say(n, c)).join(g.match === 'any' ? ' or ' : ' and ')}`)].join('; ');
}

/** A new line, before the "Otherwise" line at the end. An empty line already waiting is used instead of adding another. */
export function addLine(def: TableDef, kind: 'line' | 'else' = 'line', id = newId()): { def: TableDef; at: number } {
  const rules = def.rules || []; const outputs = (def.outputs || []).map(() => null); const cols = def.inputs || [];
  if (kind === 'else') {
    const has = rules.findIndex(r => (r.inputs || []).some(isElse)); if (has >= 0) return { def, at: has };
    return { def: { ...def, rules: [...rules, { id, inputs: cols.map(() => '_else_'), outputs }] }, at: rules.length };
  }
  const waiting = rules.findIndex(isEmptyLine); if (waiting >= 0) return { def, at: waiting };
  const last = rules[rules.length - 1];
  const otherwise = !!last && noConditions(last) && ((last.inputs || []).some(isElse) || policyOf(def) === 'FIRST_MATCH' || !(last.reasons || []).length);
  // the "Otherwise" lines of other periods stand together at the end: a new line goes above them all
  let at = otherwise ? rules.length - 1 : rules.length; if (otherwise && isDated(last)) while (at > 0 && isDated(rules[at - 1]) && noConditions(rules[at - 1])) at--;
  return { def: { ...def, rules: [...rules.slice(0, at), { id, inputs: cols.map(() => '-'), outputs }, ...rules.slice(at)] }, at };
}
export function copyLine(def: TableDef, ri: number, id = newId()): TableDef {
  const rules = def.rules || []; if (!rules[ri]) return def;
  return { ...def, rules: [...rules.slice(0, ri + 1), { ...JSON.parse(JSON.stringify(rules[ri])), id }, ...rules.slice(ri + 1)] };
}
/** The days a line holds, as they were read (lineDates.ts); '' = open. */
export const setLineDates = (def: TableDef, ri: number, from: string, to: string): TableDef => ({ ...def, rules: (def.rules || []).map((r, i) => (i === ri ? withDates(r, from, to) : r)) });
export type GoneLines = { at: number; line: Line }[];
export function removeLines(def: TableDef, at: number[]): { def: TableDef; gone: GoneLines } {
  const out = new Set(at); const rules = def.rules || [];
  return { def: { ...def, rules: rules.filter((_, i) => !out.has(i)) }, gone: rules.map((line, i) => ({ at: i, line })).filter(x => out.has(x.at)) };
}
/** Undo puts the lines back where they were and leaves every edit made since as it is. */
export function restoreLines(def: TableDef, gone: GoneLines): TableDef {
  const rules = [...(def.rules || [])]; [...gone].sort((a, b) => a.at - b.at).forEach(g => rules.splice(Math.min(g.at, rules.length), 0, g.line));
  return { ...def, rules };
}

export function addColumn(def: TableDef, side: Side, name?: string): TableDef {
  const cols = def[side] || []; let k = cols.length + 1; const base = side === 'inputs' ? 'input' : 'output';
  let n = name || `${base}${k}`; while (cols.some(c => colName(c) === n)) n = `${base}${++k}`;
  return { ...def, [side]: [...cols, { name: n, type: 'string' }], rules: (def.rules || []).map(r => ({ ...r, [side]: [...fill(r[side], cols.length, EMPTY[side]), EMPTY[side]] })) };
}
/** Another field or type for a column; null when the name is empty or already a column on that side. */
export function setColumn(def: TableDef, side: Side, ci: number, p: { name?: string; type?: string }): TableDef | null {
  const cols = def[side] || []; const was = colName(cols[ci]); const name = p.name === undefined ? was : p.name.trim();
  if (!name || cols.some((c, i) => i !== ci && colName(c) === name)) return null;
  // the label belongs to the field the column had; the order the conditions are read in goes by name
  const { label, ...rest } = cols[ci] || {};
  const next = { ...def, [side]: cols.map((c, i) => (i === ci ? { ...rest, ...(name === was && label !== undefined ? { label } : {}), name, type: p.type || rest.type || 'string' } : c)) };
  if (side !== 'inputs' || name === was) return next;
  return { ...next, rules: (def.rules || []).map(r => { const end = closesAt(r, cols[ci], r.inputs?.[ci]);
    return { ...r, ...(r.seq?.includes(was) ? { seq: r.seq.map(s => (s === was ? name : s)) } : {}), ...(end >= 0 ? { more: r.more!.map((m, i) => (i === end ? { ...m, name } : m)) } : {}) }; }) };
}
export type GoneColumn = { side: Side; at: number; column: any; cells: { id?: string; cell: any; /** the condition that closed its range of dates */ upTo?: { name: string; cell: any } }[] };
export function removeColumn(def: TableDef, side: Side, ci: number): { def: TableDef; gone: GoneColumn } {
  const rules = def.rules || []; const col = (def[side] || [])[ci]; const end = (r: Line) => (side === 'inputs' ? closesAt(r, col, r.inputs?.[ci]) : -1);
  return { def: { ...def, [side]: (def[side] || []).filter((_, i) => i !== ci), rules: rules.map(r => { const e = end(r); return { ...r, [side]: (r[side] || []).filter((_: any, i: number) => i !== ci), ...(e >= 0 ? { more: r.more!.filter((_, i) => i !== e) } : {}) }; }) },
    gone: { side, at: ci, column: col, cells: rules.map(r => { const e = end(r); return { id: r.id, cell: r[side]?.[ci], ...(e >= 0 ? { upTo: r.more![e] } : {}) }; }) } };
}
export function restoreColumn(def: TableDef, g: GoneColumn): TableDef {
  const cols = def[g.side] || []; const at = Math.min(g.at, cols.length);
  const was = (r: Line, i: number) => (r.id ? g.cells.find(c => c.id === r.id) : g.cells[i]);
  const cellOf = (r: Line, i: number) => { const cell = was(r, i)?.cell; return cell === undefined ? EMPTY[g.side] : cell; };
  return { ...def, [g.side]: [...cols.slice(0, at), g.column, ...cols.slice(at)],
    rules: (def.rules || []).map((r, i) => { const xs = fill(r[g.side], cols.length, EMPTY[g.side]); const end = was(r, i)?.upTo; return { ...r, [g.side]: [...xs.slice(0, at), cellOf(r, i), ...xs.slice(at)], ...(end ? { more: [...(r.more || []), end] } : {}) }; }) };
}

// ---- reading many lines: what changed, what is found, where a line is

// a line is replaced when it is edited, never changed in place: what it says is worked out once
const SIGNS = new WeakMap<Line, { inputs: any; outputs: any; text: string }>();
/** What a line says, whatever the order of its columns, so a column added to the table does not make every line "Changed". */
export function lineSign(def: TableDef, r: Line): string {
  const known = SIGNS.get(r); if (known && known.inputs === def.inputs && known.outputs === def.outputs) return known.text;
  const cell = (c: any) => { const p = parseCellExpression(c); return formatCellExpression(p.operator, p.args); };
  const named = (cols: any[] | undefined, cells: any[] | undefined, skip: (c: any) => boolean, as: (c: any) => any) => (cols || []).map((c, i) => [colName(c), cells?.[i]] as [string, any]).filter(x => !skip(x[1])).map(([n, c]) => [n, as(c)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const text = JSON.stringify([named(def.inputs, r.inputs, isAny, cell), (r.inputs || []).some(isElse), named(def.outputs, r.outputs, noResult, x => x),
    r.or || [], r.more || [], r.match || '', r.reasons || [], r.clear || [], r.decision || '', r.annotation || '', ...(isDated(r) ? [dateSign(r)] : [])]);
  SIGNS.set(r, { inputs: def.inputs, outputs: def.outputs, text }); return text;
}
export function lineChanges(def: TableDef, live?: TableDef | null): { of: Map<number, 'New' | 'Changed'>; removed: number } {
  const of = new Map<number, 'New' | 'Changed'>(); if (!live) return { of, removed: 0 };
  const rules = def.rules || [], old = live.rules || []; const left = new Set(old.map((_, i) => i)); const was = new Map<number, number>();
  const signs = rules.map(r => lineSign(def, r)), oldSigns = old.map(r => lineSign(live, r));
  // by id; lines saved before they had one: by what they say, then by their place
  const ids = new Map(old.map((r, o) => [r.id, o] as [string | undefined, number])); rules.forEach((r, i) => { const o = r.id ? ids.get(r.id) : undefined; if (o !== undefined && left.has(o)) { was.set(i, o); left.delete(o); } });
  const noId = (i: number, o: number) => !rules[i].id || !old[o].id;
  if (was.size < rules.length && left.size) {
    const says = new Map<string, number[]>(); left.forEach(o => { const xs = says.get(oldSigns[o]); if (xs) xs.push(o); else says.set(oldSigns[o], [o]); });
    const take = (i: number, o: number | undefined) => { if (o !== undefined) { was.set(i, o); left.delete(o); } };
    rules.forEach((_, i) => { if (!was.has(i)) take(i, says.get(signs[i])?.find(o => left.has(o) && noId(i, o))); });
    rules.forEach((_, i) => { if (!was.has(i) && left.has(i) && noId(i, i)) take(i, i); });
  }
  rules.forEach((_, i) => { const o = was.get(i); if (o === undefined) of.set(i, 'New'); else if (oldSigns[o] !== signs[i]) of.set(i, 'Changed'); });
  return { of, removed: left.size };
}
/** The lines to show, by index. `texts`: each line in words. */
export function findLines(rules: Line[], q: string, texts: string[], only?: Map<number, unknown> | null): number[] {
  const s = q.trim().toLowerCase();
  return rules.map((_, i) => i).filter(i => (!only || only.has(i)) && (!s || `${texts[i] || ''} ${rules[i].annotation || ''} ${(rules[i].reasons || []).join(' ')} ${JSON.stringify([rules[i].inputs, rules[i].outputs])}`.toLowerCase().includes(s)));
}
/** Lines found stay while they are edited: `held` has the ids found since the search was made and takes in those that match
 *  now, so a line whose value no longer matches does not leave from under the person typing in it. */
export function keepFound(rules: Line[], now: number[], held: Set<string>): number[] {
  const at = new Set(now); now.forEach(i => { if (rules[i]?.id) held.add(rules[i].id!); });
  return rules.map((_, i) => i).filter(i => at.has(i) || (!!rules[i].id && held.has(rules[i].id!)));
}
/** Every line with an id of its own; lines saved long ago may have none, and lines imported together may share one. */
export function withIds(def: TableDef): TableDef {
  const seen = new Set<string>(); let all = true;
  const rules = (def.rules || []).map(r => { if (r.id && !seen.has(r.id)) { seen.add(r.id); return r; } all = false; return { ...r, id: newId() }; });
  return all ? def : { ...def, rules };
}
/** Undo of an import: lines added are taken out again, lines replaced come back as they were. */
export function undoImport(now: TableDef, before: TableDef, after: TableDef, mode: 'replace' | 'add'): TableDef {
  if (mode === 'replace') return { ...now, inputs: before.inputs, outputs: before.outputs, rules: before.rules };
  const old = new Set((before.rules || []).map(r => r.id)); const added = new Set((after.rules || []).filter(r => !old.has(r.id)).map(r => r.id));
  const left: TableDef = { ...now, rules: (now.rules || []).filter(r => !added.has(r.id)) };
  // a column the import brought goes too, unless a line that stays now uses it
  const without = (from: TableDef, side: Side, blank: (v: any) => boolean) => (after[side] || []).slice((before[side] || []).length).map(colName).reduce((d, n) => {
    const ci = (d[side] || []).findIndex(c => colName(c) === n); return ci < 0 || (d.rules || []).some(r => !blank(r[side]?.[ci])) ? d : removeColumn(d, side, ci).def; }, from);
  return without(without(left, 'inputs', isAny), 'outputs', noResult);
}

/** The page that holds line `ri` (0-based) of the lines shown; -1 when it is not among them. */
export const pageOf = (shown: number[], ri: number, size = PAGE) => { const at = shown.indexOf(ri); return at < 0 ? -1 : Math.floor(at / size); };
/** ?line=120 → 119; null when it is not a line of this rule. */
export const lineParam = (v: string | null | undefined, count: number) => { const n = Number(v); return v && Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : null; };

/** Lines with the same conditions as an earlier one: index → the earlier line's index. */
export function repeats(rules: Line[]): Map<number, number> {
  const seen = new Map<string, number>(); const out = new Map<number, number>();
  rules.forEach((r, i) => { if (noConditions(r)) return; const k = JSON.stringify([r.inputs || [], r.or || [], r.more || [], r.match || '', dateSign(r)]); const at = seen.get(k); if (at === undefined) seen.set(k, i); else out.set(i, at); });
  return out;
}
/** Gaps first (a case nobody decides), then lines that overlap or repeat. */
export function lineFindings(def: TableDef, label: (n: string) => string, fmt: (n: string, v: number) => string): Finding[] {
  const found = tableChecks(def, label, fmt); const told = new Set(found.filter(f => f.kind === 'overlap').map(f => f.rows.join('-')));
  repeats(def.rules || []).forEach((first, i) => { if (!told.has(`${first + 1}-${i + 1}`)) found.push({ kind: 'overlap', rows: [first + 1, i + 1], text: `Lines ${first + 1} and ${i + 1} have the same conditions` }); });
  // a check that stopped is said right after the gaps, before a long list of overlaps
  const of = (...kinds: Finding['kind'][]) => found.filter(f => kinds.includes(f.kind)); return [...of('gap'), ...of('unchecked'), ...of('overlap', 'unused')];
}
/** "2 gaps, 1 repeat" */
export function findingsText(fs: Finding[]): string {
  const n = (k: Finding['kind']) => fs.filter(f => f.kind === k).length; const g = n('gap'), u = n('unused'), o = n('overlap');
  return [g ? `${g} gap${g === 1 ? '' : 's'}` : '', o ? `${o} overlap${o === 1 ? '' : 's'}` : '', u ? `${u} line${u === 1 ? '' : 's'} never used` : '', n('unchecked') ? 'some lines not checked' : ''].filter(Boolean).join(', ');
}
