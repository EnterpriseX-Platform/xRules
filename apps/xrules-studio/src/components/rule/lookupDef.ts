// What each edit of a lookup saves, a key tried the way the server looks it up (the very same value, text apart from
// number), and what an import would change before it does.
import { putBack, setAt, without } from './plainValue';

export type Col = { name: string; type?: string; [k: string]: any };
export type RowOf = Record<string, any>;
export type LookupDef = { primaryKey?: string; columns?: Col[]; rows?: RowOf[]; [k: string]: any };
const NEW: Col[] = [{ name: 'id', type: 'string' }, { name: 'value', type: 'string' }];
export const withStart = (d: LookupDef | null | undefined): LookupDef => ({ ...(d || {}), primaryKey: d?.primaryKey || d?.columns?.[0]?.name || 'id', columns: d?.columns?.length ? d.columns : NEW, rows: d?.rows || [] });
const isNum = (t: string) => /^-?(0|[1-9]\d*)(\.\d+)?$/.test(t);
const blank = (v: any) => v === '' || v === null || v === undefined;

/** Whether a column holds numbers: its type says so, or every value in it is one. */
export function holds(d: LookupDef, name: string): 'number' | 'boolean' | 'string' {
  const type = d.columns?.find(c => c.name === name)?.type; if (type === 'number' || type === 'boolean') return type;
  const vs = (d.rows || []).map(r => r[name]).filter(v => !blank(v)); if (!vs.length) return 'string';
  return vs.every(v => typeof v === 'number') ? 'number' : vs.every(v => typeof v === 'boolean') ? 'boolean' : 'string';
}
/** Text typed in a cell as the column keeps it; undefined when the column can't hold it. */
export function readCell(kind: 'number' | 'boolean' | 'string', text: string): any {
  const t = text.trim(); if (kind === 'string') return text; if (t === '') return '';
  if (kind === 'boolean') return /^(true|yes)$/i.test(t) ? true : /^(false|no)$/i.test(t) ? false : undefined;
  const n = t.replace(/,/g, ''); return n !== '' && !isNaN(Number(n)) ? Number(n) : undefined;
}
export const setValue = (d: LookupDef, ri: number, name: string, v: any): LookupDef => ({ ...d, rows: setAt(d.rows || [], ri, { [name]: v }) });
export const addRow = (d: LookupDef): LookupDef => ({ ...d, rows: [...(d.rows || []), Object.fromEntries((d.columns || []).map(c => [c.name, '']))] });
export const removeRow = (d: LookupDef, ri: number): LookupDef => ({ ...d, rows: without(d.rows || [], ri) });
export const restoreRow = (d: LookupDef, ri: number, row: RowOf): LookupDef => ({ ...d, rows: putBack(d.rows || [], ri, row) });

export function addColumn(d: LookupDef): LookupDef { let k = (d.columns || []).length + 1; while (d.columns?.some(c => c.name === `col${k}`)) k++; return { ...d, columns: [...(d.columns || []), { name: `col${k}`, type: 'string' }] }; }
/** null: the name is empty or taken. The values and the place of the column stay. */
export function renameColumn(d: LookupDef, from: string, to: string): LookupDef | null {
  const t = to.trim(); if (!t || (t !== from && d.columns?.some(c => c.name === t))) return null;
  return { ...d, primaryKey: d.primaryKey === from ? t : d.primaryKey, columns: (d.columns || []).map(c => (c.name === from ? { ...c, name: t } : c)), rows: (d.rows || []).map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k === from ? t : k, v]))) };
}
/** Another type also turns the values into it; one that can't be is left as it is. */
export function typeColumn(d: LookupDef, name: string, type: 'string' | 'number' | 'boolean'): LookupDef {
  const turn = (v: any) => { if (blank(v)) return v; if (type === 'string') return String(v); const x = readCell(type, String(v)); return x === undefined ? v : x; };
  return { ...d, columns: (d.columns || []).map(c => (c.name === name ? { ...c, type } : c)), rows: (d.rows || []).map(r => (name in r ? { ...r, [name]: turn(r[name]) } : r)) };
}
export type GoneColumn = { at: number; col: Col; values: any[] };
/** null for the key: without it no row could be found. */
export function removeColumn(d: LookupDef, name: string): { def: LookupDef; gone: GoneColumn } | null {
  const at = (d.columns || []).findIndex(c => c.name === name); if (at < 0 || name === d.primaryKey) return null;
  return { def: { ...d, columns: without(d.columns!, at), rows: (d.rows || []).map(r => { const { [name]: v, ...rest } = r; void v; return rest; }) }, gone: { at, col: d.columns![at], values: (d.rows || []).map(r => r[name]) } };
}
export const restoreColumn = (d: LookupDef, g: GoneColumn): LookupDef => (d.columns?.some(c => c.name === g.col.name) ? d : { ...d, columns: putBack(d.columns || [], g.at, g.col), rows: (d.rows || []).map((r, i) => (g.values[i] === undefined ? r : { ...r, [g.col.name]: g.values[i] })) });

/** The rows found, by their place in the whole list, so an edit of a found row lands on that row. */
export const findRows = (rows: RowOf[], q: string): number[] => { const s = q.trim().toLowerCase(); return rows.map((_, i) => i).filter(i => !s || Object.values(rows[i]).some(v => String(v ?? '').toLowerCase().includes(s))); };
/** The row a key gives. `as`: how the key has to be sent for it to be found. */
export function tryKey(d: LookupDef, text: string): { row: number; as: 'number' | 'text' } | null {
  const t = text.trim(); const rows = d.rows || []; const at = (v: any) => rows.findIndex(r => r[d.primaryKey || ''] === v);
  const n = isNum(t) ? at(Number(t)) : -1; if (n >= 0) return { row: n, as: 'number' };
  const s = at(t); if (s >= 0) return { row: s, as: 'text' };
  const b = t === 'true' ? at(true) : t === 'false' ? at(false) : -1; return b >= 0 ? { row: b, as: 'text' } : null;
}
/** Rows whose key an earlier row already has: they are never found. */
export function repeatedKeys(d: LookupDef): number[] { const seen = new Set<string>(); return (d.rows || []).flatMap((r, i) => { const v = r[d.primaryKey || '']; if (blank(v)) return []; const k = JSON.stringify(v); if (seen.has(k)) return [i]; seen.add(k); return []; }); }

// ---- import
const cell = (v: any): any => (v instanceof Date ? v.toISOString().slice(0, 10) : v && typeof v === 'object' ? v.result ?? v.text ?? String(v) : v ?? '');
/** A sheet or CSV read into rows. A column the lookup already has keeps its kind, so codes stay text; codes with a leading zero always do. */
export function fromSheet(d: LookupDef, table: any[][]): LookupDef {
  const head = (table[0] || []).map(v => String(cell(v)).trim()); if (!head.some(Boolean)) throw new Error('The first row has no column names');
  const twice = head.find((h, i) => h && head.indexOf(h) !== i); if (twice) throw new Error(`The column "${twice}" is there twice`);
  const names = head.filter(Boolean); const body = table.slice(1).filter(r => r.some(v => String(cell(v)).trim() !== '')); if (!body.length) throw new Error('There are no rows under the column names');
  const kindOf = (h: string): 'number' | 'boolean' | 'string' => { if ((d.rows || []).length && d.columns?.some(c => c.name === h)) return holds(d, h); const vs = body.map(r => String(cell(r[head.indexOf(h)])).trim()).filter(Boolean); return vs.length && vs.every(isNum) ? 'number' : 'string'; };
  const kinds = new Map(names.map(h => [h, kindOf(h)]));
  const rows = body.map(r => Object.fromEntries(names.map(h => { const t = String(cell(r[head.indexOf(h)])).trim(); const v = readCell(kinds.get(h)!, t); return [h, v === undefined ? t : v]; })));
  return { ...d, columns: names.map(h => d.columns?.find(c => c.name === h) || { name: h, type: kinds.get(h) }), primaryKey: names.includes(d.primaryKey || '') ? d.primaryKey : names[0], rows };
}
export function fromJson(d: LookupDef, text: string): LookupDef {
  let j: any; try { j = JSON.parse(text); } catch { throw new Error('The file is not valid JSON'); }
  const rows: any[] = Array.isArray(j) ? j : j?.rows; if (!Array.isArray(rows) || !rows.length) throw new Error('The file has no rows');
  if (rows.some(r => !r || typeof r !== 'object' || Array.isArray(r))) throw new Error('Each row must have named values');
  const names = Array.from(new Set(rows.flatMap(r => Object.keys(r)))); const given: Col[] = Array.isArray(j?.columns) ? j.columns.filter((c: any) => c?.name) : [];
  const next: LookupDef = { ...d, rows, columns: names.map(h => given.find(c => c.name === h) || d.columns?.find(c => c.name === h) || { name: h, type: holds({ rows }, h) }) };
  return { ...next, primaryKey: [j?.primaryKey, d.primaryKey].find(k => k && names.includes(k)) || names[0] };
}
export type Diff = { added: string[]; changed: string[]; removed: string[]; same: number };
/** Rows matched by their key, the first of a repeated key counting. */
export function importDiff(before: LookupDef, after: LookupDef): Diff {
  const rows = (d: LookupDef, pk: string) => { const m = new Map<string, RowOf>(); (d.rows || []).forEach(r => { const k = String(r[pk] ?? ''); if (!m.has(k)) m.set(k, r); }); return m; };
  const pk = after.primaryKey || ''; const was = rows(before, pk), now = rows(after, pk); const sign = (r: RowOf) => JSON.stringify(Object.entries(r).filter(x => !blank(x[1])).sort((a, b) => a[0].localeCompare(b[0])));
  const out: Diff = { added: [], changed: [], removed: [], same: 0 };
  now.forEach((r, k) => { const o = was.get(k); if (!o) out.added.push(k); else if (sign(o) !== sign(r)) out.changed.push(k); else out.same++; });
  was.forEach((_, k) => { if (!now.has(k)) out.removed.push(k); });
  return out;
}
