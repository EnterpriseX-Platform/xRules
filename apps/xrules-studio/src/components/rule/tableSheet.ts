// Lines read from a sheet (Excel, or rows pasted from it) into a decision table, and written out to one.
import { colName, newId, type Line, type TableDef } from './tableDef';

type Word = { term: string; path: string; type?: string };
const lc = (x: string) => x.toLowerCase();
const NOT_DATA = /^(no\.?|reasons?)$/i;

/** The rows under the titles that hold anything. */
export const sheetLines = (sheet: any[][]): any[][] => sheet.slice(1).filter(v => v.some(x => x !== null && x !== undefined && String(x).trim() !== ''));

/** `made`: column title → path of a word just created for it. Titles nobody knows come back in `unknown` unless left out. */
export function linesFromSheet(def: TableDef, sheet: any[][], mode: 'replace' | 'add', o: { label: (p: string) => string; terms: Word[]; toPaths?: (v: string) => string; made?: Record<string, string>; leaveOut?: boolean }): { unknown?: string[]; def?: TableDef } {
  const { label, terms, toPaths = v => v, made = {} } = o;
  const inputs = def.inputs || [], outputs = def.outputs || [], rules = def.rules || [];
  const head = (sheet[0] || []).map((v: any) => String(v ?? '').trim());
  const isCol = (c: any, h: string) => colName(c) === h || lc(label(colName(c))) === lc(h);
  const mine = (h: string) => inputs.some(c => isCol(c, h)) || outputs.some(c => isCol(c, h));
  const wordOf = (h: string): Word | undefined => (made[h] ? { path: made[h], term: h, type: 'text' } : terms.find(t => lc(t.term) === lc(h) || t.path === h));
  const data = head.filter(h => h && !NOT_DATA.test(h));
  const unknown = data.filter(h => !mine(h) && !wordOf(h)); if (unknown.length && !o.leaveOut) return { unknown };
  // columns naming a word this decision does not ask about yet become new conditions
  const extra = data.filter(h => !mine(h)).map(wordOf).filter((t, i, a): t is Word => !!t && a.findIndex(x => x?.path === t.path) === i);
  const cols = [...inputs, ...extra.map(t => ({ name: t.path, type: t.type === 'money' ? 'number' : t.type || 'text', label: t.term }))];
  const at = (name: string) => { const t = terms.find(x => x.path === name); const mk = Object.keys(made).find(h => made[h] === name); return head.findIndex(h => h === name || lc(h) === lc(label(name)) || (!!t && lc(h) === lc(t.term)) || h === mk); };
  // a column of the decision that the sheet leaves out keeps what the line had; on a new line it reads "any" or blank
  const ic = cols.map(c => at(colName(c))), oc = outputs.map(c => at(colName(c))), rc = head.findIndex(h => /^reasons?$/i.test(h)), no = head.findIndex(h => /^no\.?$/i.test(h));
  const old = new Map(mode === 'replace' ? rules.map((r, i) => [i + 1, r] as [number, Line]) : []); const used = new Set<string>();
  const rows: Line[] = sheetLines(sheet).map(v => {
    const prev: Line = (no >= 0 && old.get(Number(v[no]))) || {};
    // a line copied in the sheet carries the number of the line it came from: it is a line of its own
    const id = prev.id && !used.has(prev.id) ? prev.id : newId(); used.add(id);
    return { ...prev, id, inputs: ic.map((i, k) => (i < 0 ? prev.inputs?.[k] ?? '-' : toPaths(String(v[i] ?? '-')) || '-')),
      outputs: oc.map((i, k) => { if (i < 0) return prev.outputs?.[k] ?? null; const x = v[i]; return x === undefined || x === '' ? null : typeof x === 'object' && x?.result !== undefined ? x.result : x; }),
      ...(rc >= 0 && { reasons: String(v[rc] ?? '').split(/\s+/).filter(Boolean) }) };
  });
  const kept = mode === 'add' ? rules.map(r => ({ ...r, inputs: [...inputs.map((_, i) => r.inputs?.[i] ?? '-'), ...extra.map(() => '-')] })) : [];
  return { def: { ...def, inputs: cols, rules: [...kept, ...rows] } };
}

export async function exportLines(def: TableDef, label: (p: string) => string) {
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Lines');
  const inputs = def.inputs || [], outputs = def.outputs || [];
  ws.addRow(['No.', ...inputs.map(c => label(colName(c))), ...outputs.map(c => label(colName(c))), 'Reasons']);
  (def.rules || []).forEach((r, i) => ws.addRow([i + 1, ...inputs.map((_, ci) => String(r.inputs?.[ci] ?? '-')), ...outputs.map((_, oi) => r.outputs?.[oi] ?? ''), (r.reasons || []).join(' ')]));
  const buf = await wb.xlsx.writeBuffer(); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf])); a.download = 'lines.xlsx'; a.click();
}
