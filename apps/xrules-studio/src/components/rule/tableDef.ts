// What each edit of a decision table saves. Every function takes the definition as it is and gives it back with that one
// change, so what the open view does not show (run for each, reasons, notes, "or" groups) is never dropped.
import { parseCellExpression, formatCellExpression } from './operators';
import { tableChecks, type Finding } from './tableChecks';

export type Line = {
  id?: string; inputs?: any[]; outputs?: any[]; annotation?: string; match?: string; seq?: string[];
  or?: { match?: string; when: Record<string, any> }[]; more?: { name: string; cell: any }[];
  reasons?: string[]; clear?: string[]; decision?: string; [k: string]: any;
};
export type TableDef = { hitPolicy?: string; inputs?: any[]; outputs?: any[]; rules?: Line[]; perItem?: any; [k: string]: any };
export type Side = 'inputs' | 'outputs';
export const PAGE = 100;

export const newId = () => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
export const colName = (c: any): string => String(c?.name || c?.id || '');
const EMPTY: Record<Side, any> = { inputs: '-', outputs: null };
const isElse = (cell: any) => parseCellExpression(cell).operator === 'ELSE';
export const isAny = (cell: any) => ['ANY', 'ELSE'].includes(parseCellExpression(cell).operator);
export const noResult = (v: any) => v === null || v === undefined || v === '';
/** No condition of any kind: the line is true for every case. */
export const noConditions = (r: Line) => (r.inputs || []).every(isAny) && !(r.or || []).length && !(r.more || []).length;
/** Nothing written on the line yet. */
export const isEmptyLine = (r: Line) => noConditions(r) && !(r.inputs || []).some(isElse) && !(r.reasons || []).length && !(r.clear || []).length && !r.decision && !r.annotation && (r.outputs || []).every(noResult);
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
  const at = otherwise ? rules.length - 1 : rules.length;
  return { def: { ...def, rules: [...rules.slice(0, at), { id, inputs: cols.map(() => '-'), outputs }, ...rules.slice(at)] }, at };
}
export function copyLine(def: TableDef, ri: number, id = newId()): TableDef {
  const rules = def.rules || []; if (!rules[ri]) return def;
  return { ...def, rules: [...rules.slice(0, ri + 1), { ...JSON.parse(JSON.stringify(rules[ri])), id }, ...rules.slice(ri + 1)] };
}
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
  return side === 'inputs' && name !== was ? { ...next, rules: (def.rules || []).map(r => (r.seq?.includes(was) ? { ...r, seq: r.seq.map(s => (s === was ? name : s)) } : r)) } : next;
}
export type GoneColumn = { side: Side; at: number; column: any; cells: { id?: string; cell: any }[] };
export function removeColumn(def: TableDef, side: Side, ci: number): { def: TableDef; gone: GoneColumn } {
  const rules = def.rules || [];
  return { def: { ...def, [side]: (def[side] || []).filter((_, i) => i !== ci), rules: rules.map(r => ({ ...r, [side]: (r[side] || []).filter((_: any, i: number) => i !== ci) })) },
    gone: { side, at: ci, column: (def[side] || [])[ci], cells: rules.map(r => ({ id: r.id, cell: r[side]?.[ci] })) } };
}
export function restoreColumn(def: TableDef, g: GoneColumn): TableDef {
  const cols = def[g.side] || []; const at = Math.min(g.at, cols.length);
  const cellOf = (r: Line, i: number) => { const hit = r.id ? g.cells.find(c => c.id === r.id) : g.cells[i]; return hit?.cell === undefined ? EMPTY[g.side] : hit.cell; };
  return { ...def, [g.side]: [...cols.slice(0, at), g.column, ...cols.slice(at)],
    rules: (def.rules || []).map((r, i) => { const xs = fill(r[g.side], cols.length, EMPTY[g.side]); return { ...r, [g.side]: [...xs.slice(0, at), cellOf(r, i), ...xs.slice(at)] }; }) };
}

// ---- reading many lines: what changed, what is found, where a line is

/** What a line says, whatever the order of its columns, so a column added to the table does not make every line "Changed". */
export function lineSign(def: TableDef, r: Line): string {
  const cell = (c: any) => { const p = parseCellExpression(c); return formatCellExpression(p.operator, p.args); };
  const named = (cols: any[] | undefined, cells: any[] | undefined, skip: (c: any) => boolean, as: (c: any) => any) => (cols || []).map((c, i) => [colName(c), cells?.[i]] as [string, any]).filter(x => !skip(x[1])).map(([n, c]) => [n, as(c)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return JSON.stringify([named(def.inputs, r.inputs, isAny, cell), (r.inputs || []).some(isElse), named(def.outputs, r.outputs, noResult, x => x),
    r.or || [], r.more || [], r.match || '', r.reasons || [], r.clear || [], r.decision || '', r.annotation || '']);
}
export function lineChanges(def: TableDef, live?: TableDef | null): { of: Map<number, 'New' | 'Changed'>; removed: number } {
  const of = new Map<number, 'New' | 'Changed'>(); if (!live) return { of, removed: 0 };
  const rules = def.rules || [], old = live.rules || []; const left = new Set(old.map((_, i) => i)); const was = new Map<number, number>();
  const signs = rules.map(r => lineSign(def, r)), oldSigns = old.map(r => lineSign(live, r));
  const pair = (test: (i: number, o: number) => boolean) => rules.forEach((_, i) => { if (was.has(i)) return; const o = Array.from(left).find(x => test(i, x)); if (o !== undefined) { was.set(i, o); left.delete(o); } });
  // by id; lines saved before they had one: by what they say, then by their place
  const ids = new Map(old.map((r, o) => [r.id, o] as [string | undefined, number])); rules.forEach((r, i) => { const o = r.id ? ids.get(r.id) : undefined; if (o !== undefined && left.has(o)) { was.set(i, o); left.delete(o); } });
  const noId = (i: number, o: number) => !rules[i].id || !old[o].id;
  if (was.size < rules.length && left.size) { pair((i, o) => noId(i, o) && signs[i] === oldSigns[o]); pair((i, o) => i === o && noId(i, o)); }
  rules.forEach((_, i) => { const o = was.get(i); if (o === undefined) of.set(i, 'New'); else if (oldSigns[o] !== signs[i]) of.set(i, 'Changed'); });
  return { of, removed: left.size };
}
/** The lines to show, by index. `texts`: each line in words. */
export function findLines(rules: Line[], q: string, texts: string[], only?: Map<number, unknown> | null): number[] {
  const s = q.trim().toLowerCase();
  return rules.map((_, i) => i).filter(i => (!only || only.has(i)) && (!s || `${texts[i] || ''} ${rules[i].annotation || ''} ${(rules[i].reasons || []).join(' ')} ${JSON.stringify([rules[i].inputs, rules[i].outputs])}`.toLowerCase().includes(s)));
}
/** The page that holds line `ri` (0-based) of the lines shown; -1 when it is not among them. */
export const pageOf = (shown: number[], ri: number, size = PAGE) => { const at = shown.indexOf(ri); return at < 0 ? -1 : Math.floor(at / size); };
/** ?line=120 → 119; null when it is not a line of this rule. */
export const lineParam = (v: string | null | undefined, count: number) => { const n = Number(v); return v && Number.isInteger(n) && n >= 1 && n <= count ? n - 1 : null; };

/** Lines with the same conditions as an earlier one: index → the earlier line's index. */
export function repeats(rules: Line[]): Map<number, number> {
  const seen = new Map<string, number>(); const out = new Map<number, number>();
  rules.forEach((r, i) => { if (noConditions(r)) return; const k = JSON.stringify([r.inputs || [], r.or || [], r.more || [], r.match || '']); const at = seen.get(k); if (at === undefined) seen.set(k, i); else out.set(i, at); });
  return out;
}
/** Gaps first (a case nobody decides), then lines that overlap or repeat. */
export function lineFindings(def: TableDef, label: (n: string) => string, fmt: (n: string, v: number) => string): Finding[] {
  const found = tableChecks(def, label, fmt); const told = new Set(found.filter(f => f.kind === 'overlap').map(f => f.rows.join('-')));
  repeats(def.rules || []).forEach((first, i) => { if (!told.has(`${first + 1}-${i + 1}`)) found.push({ kind: 'overlap', rows: [first + 1, i + 1], text: `Lines ${first + 1} and ${i + 1} have the same conditions` }); });
  return [...found.filter(f => f.kind === 'gap'), ...found.filter(f => f.kind !== 'gap')];
}
/** "2 gaps, 1 repeat" */
export function findingsText(fs: Finding[]): string {
  const g = fs.filter(f => f.kind === 'gap').length, o = fs.length - g;
  return [g ? `${g} gap${g === 1 ? '' : 's'}` : '', o ? `${o} overlap${o === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');
}
