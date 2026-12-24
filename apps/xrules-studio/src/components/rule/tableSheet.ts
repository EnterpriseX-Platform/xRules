// Lines read from a sheet (Excel, or rows pasted from it) into a decision table, and written out to one.
import { cellShort, date8, dateText, holdsCodes, kindOf, readArg, readCond, type Kind, type Names } from './cellText';
import { anyDated, DATE_TITLES, datesProblem, readDay, withDates } from './lineDates';
import { parseCellExpression } from './operators';
import { isNumText, plainNum } from './plainValue';
import { closesAt, colName, newId, type Line, type Side, type TableDef } from './tableDef';

type Word = { term: string; path: string; type?: string };
const lc = (x: string) => x.toLowerCase();
const NOT_DATA = /^(no\.?|reasons?|valid (from|until))$/i;

/** The rows under the titles that hold anything. */
export const sheetLines = (sheet: any[][]): any[][] => sheet.slice(1).filter(v => v.some(x => x !== null && x !== undefined && String(x).trim() !== ''));

/** A cell of a sheet as text: a day as 2024-01-31, a formula by what it came to. */
const dayText = (d: Date) => (isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10));
const cellIn = (v: any): any => (v instanceof Date ? dayText(v) : v && typeof v === 'object' && v.result !== undefined ? cellIn(v.result) : v);
/** What a column of a sheet holds, when every cell of it reads so: for a column that becomes new data. A result (`side`) is
 *  a value and never a comparison: "> 5" there is text. */
export function kindIn(sheet: any[][], title: string, side: Side = 'inputs'): 'number' | 'date' | 'text' {
  const i = (sheet[0] || []).findIndex((v: any) => String(v ?? '').trim() === title); if (i < 0) return 'text';
  const cells = sheetLines(sheet).map(v => String(cellIn(v[i]) ?? '').trim()).filter(x => x && !/^(-|any|else|_else_|null|(is |not )?empty|!null|not null|has a value)$/i.test(x));
  // "contains x" and "IN A, B" read in every kind of column: the values themselves have to fit
  const fits = (x: string, kind: Kind) => {
    const n: Names = { kind, has: () => false }, r = readCond(x, n); if (!('cell' in r) || /^(!?C (IN|TXT)|STARTS|WHERE)\b/.test(r.cell)) return false;
    const { operator: op, args } = parseCellExpression(r.cell); if (op === '!NULL' || (side === 'outputs' && (op !== '=' || /^\s*=/.test(x)))) return false;
    return !/^!?(=|IN)$/.test(op) || String(args[0] ?? '').split(op.endsWith('IN') ? ',' : '\n').every(a => !/^\s*("|GROUP:)/i.test(a) && !(kind === 'number' && /^\s*0\d/.test(a)) && 'arg' in readArg('=', a, n));
  };
  // 001 is a code, not the number 1
  const all = (kind: Kind) => cells.length > 0 && cells.every(x => !(kind === 'number' && /^0\d/.test(x)) && fits(x, kind));
  return all('date') ? 'date' : all('number') ? 'number' : 'text';
}

const lineOf = (def: TableDef, label: (p: string) => string, side: Side) => (h: string) => (def[side] || []).some(c => colName(c) === h || lc(label(colName(c))) === lc(h));
/** The columns of a sheet this table does not have yet, each with what it most likely is. Results stand after the conditions:
 *  so does what comes after a result the table has, and the last column when the table has no result at all. */
export function newColumns(def: TableDef, sheet: any[][], label: (p: string) => string): { title: string; side: Side }[] {
  const heads = (sheet[0] || []).map((v: any) => String(v ?? '').trim()).filter((h, i, a) => h && !NOT_DATA.test(h) && a.findIndex(x => lc(x) === lc(h)) === i);
  const asks = lineOf(def, label, 'inputs'), gives = lineOf(def, label, 'outputs');
  const from = heads.findIndex(gives), last = !(def.outputs || []).length && heads.length > 1 ? heads.length - 1 : -1;
  return heads.map((title, i) => ({ title, side: ((from >= 0 && i > from) || i === last ? 'outputs' : 'inputs') as Side })).filter(c => !asks(c.title) && !gives(c.title));
}

/** `made`: column title → path of a word just created for it. Titles nobody knows come back in `unknown` unless left out. */
export function linesFromSheet(def: TableDef, sheet: any[][], mode: 'replace' | 'add', o: { label: (p: string) => string; terms: Word[]; toPaths?: (v: string) => string; made?: Record<string, string>; kinds?: Record<string, string>; /** what is known about a word, as the table reads its cells */ names?: (path: string) => Names; leaveOut?: boolean; /** column title → a condition, a result, or left out; a condition when nothing is said */ sides?: Record<string, Side | 'out'> }): { unknown?: string[]; def?: TableDef; /** days of a line that are no dates: nothing is brought in until they are */ badDates?: string[]; /** conditions no comparison can read: kept as text, which matches only that text */ unread?: string[] } {
  const { label, terms, toPaths = v => v, made = {}, kinds = {}, sides = {} } = o; const unread: string[] = [];
  const inputs = def.inputs || [], outputs = def.outputs || [], rules = def.rules || [];
  const head = (sheet[0] || []).map((v: any) => String(v ?? '').trim());
  const asks = lineOf(def, label, 'inputs'), gives = lineOf(def, label, 'outputs'); const mine = (h: string) => asks(h) || gives(h);
  const wordOf = (h: string): Word | undefined => (made[h] ? { path: made[h], term: h, type: kinds[h] || 'text' } : terms.find(t => lc(t.term) === lc(h) || t.path === h));
  const data = head.filter(h => h && !NOT_DATA.test(h) && (mine(h) || sides[h] !== 'out'));
  const unknown = data.filter(h => !mine(h) && !wordOf(h)); if (unknown.length && !o.leaveOut) return { unknown };
  // columns naming a word this decision does not hold yet become new conditions, or results where that was chosen
  const fresh = (side: Side) => data.filter(h => !mine(h) && (sides[h] || 'inputs') === side).map(wordOf).filter((t, i, a): t is Word => !!t && a.findIndex(x => x?.path === t.path) === i);
  const asCols = (ts: Word[]) => ts.map(t => ({ name: t.path, type: t.type === 'money' ? 'number' : t.type || 'text', label: t.term }));
  const extra = fresh('inputs'), results = fresh('outputs'); const cols = [...inputs, ...asCols(extra)], outs = [...outputs, ...asCols(results)];
  const at = (name: string) => { const t = terms.find(x => x.path === name); const mk = Object.keys(made).find(h => made[h] === name); return mk !== undefined && head.includes(mk) ? head.indexOf(mk) : head.findIndex(h => h === name || lc(h) === lc(label(name)) || (!!t && lc(h) === lc(t.term))); };
  // a column of the decision that the sheet leaves out keeps what the line had; on a new line it reads "any" or blank
  const ic = cols.map(c => at(colName(c))), oc = outs.map(c => at(colName(c))), rc = head.findIndex(h => /^reasons?$/i.test(h)), no = head.findIndex(h => /^no\.?$/i.test(h));
  // the days of a line; under a title that is also a column of the table, the last one of that name
  const dates = DATE_TITLES.map(t => { const all = head.flatMap((h, i) => (lc(h) === lc(t) ? [i] : [])); return all.length > (mine(t) ? 1 : 0) ? all[all.length - 1] : -1; }); const badDates: string[] = [];
  const old = new Map(mode === 'replace' ? rules.map((r, i) => [i + 1, r] as [number, Line]) : []); const used = new Set<string>();
  const known = cols.map((c, k): Names => { const n = o.names?.(colName(c)); return { ...n, kind: kindOf(c.type), codes: holdsCodes(rules.map(r => r.inputs?.[k]), Array.from(n?.exact?.values() || [])) }; });
  // stored as it is written where the server reads it so; a value that looks like a condition or a formula gets its "="
  const plain = (text: string) => parseCellExpression(text).operator === '=' && !/[*/+×÷()^]|\s-\s|^[<>=!]|^(C (IN|TXT)|STARTS|(IN|BTW|WITHIN|SINCE|WHERE|EQ ARR)\b)/i.test(text);
  // a result pasted, or read from a .csv, is all text: a number is one again where the column holds numbers
  const outKind = outs.map((c, k) => (rules.some(r => typeof r.outputs?.[k] === 'number') ? 'number' : kindOf(c.type)));
  const asResult = (x: any, k: number) => { if (x === undefined || x === null || x === '') return null; if (typeof x !== 'string') return x; const s = x.trim();
    return outKind[k] === 'number' && isNumText(s) && !/^-?0\d/.test(s) ? Number(plainNum(s)) : outKind[k] === 'boolean' && /^(true|false)$/i.test(s) ? lc(s) === 'true'
      // 31/12/2026 is a day, whatever else the column holds; as it stands it would be worked out as a division
      : s.includes('/') && date8(s) ? dateText(s) : x; };
  const rows: Line[] = sheetLines(sheet).map((v, at) => {
    const prev: Line = (no >= 0 && old.get(Number(v[no]))) || {};
    // a line copied in the sheet carries the number of the line it came from: it is a line of its own
    const id = prev.id && !used.has(prev.id) ? prev.id : newId(); used.add(id);
    // a range of dates is one text in the sheet and two conditions of the line; what the sheet says takes the place of both
    let more = prev.more;
    const cells = ic.map((i, k) => {
      if (i < 0) return prev.inputs?.[k] ?? '-'; const text = String(cellIn(v[i]) ?? '-').trim(), name = colName(cols[k]), n = known[k];
      const was = prev.inputs?.[k], end = prev.more?.[closesAt(prev, cols[k], was)];
      // a range nobody touched stays as it is stored, with its end in the same place
      if (end && text === cellShort(was, { kind: n.kind }, end.cell).trim()) return was;
      if (end) more = more?.filter(m => m !== end);
      if (was !== undefined && text === asIs(was, n.kind).trim()) return was;
      const got = readCond(text, n); const problem = 'problem' in got ? got.problem : got.upTo && prev.match === 'any' ? 'A range of dates needs a line where every condition must hold' : '';
      if ('problem' in got || problem) { unread.push(`Line ${at + 1}, ${label(name)} "${text}": ${problem}`); return toPaths(text) || '-'; }
      if (got.upTo) { more = [...(more || []), { name, cell: got.upTo }]; return got.cell; }
      // a comparison and a plain value stay as they are written; "20 to 30", "A, B", "not A" and "contains x" become the condition they say
      if (/^[<>]/.test(text) && /^[<>]/.test(got.cell)) return toPaths(text.replace(/^([<>]=?)\s*/, '$1 '));
      return got.cell === `= ${text}` && plain(text) ? toPaths(text) : got.cell;
    });
    const [from, to] = dates.map((i, k) => (i < 0 ? prev[k ? 'validTo' : 'validFrom'] || '' : String(cellIn(v[i]) ?? '').trim())); const wrong = datesProblem(from, to); if (wrong) badDates.push(`Line ${at + 1}: ${wrong}`);
    return { ...withDates(prev, readDay(from) || '', readDay(to) || ''), id, inputs: cells, ...(more !== prev.more && { more: more?.length ? more : undefined }),
      outputs: oc.map((i, k) => { if (i < 0) return prev.outputs?.[k] ?? null; return asResult(cellIn(v[i]), k); }),
      ...(rc >= 0 && { reasons: String(v[rc] ?? '').split(/\s+/).filter(Boolean) }) };
  });
  if (badDates.length) return { badDates };
  const kept = mode === 'add' ? rules.map(r => ({ ...r, inputs: [...inputs.map((_, i) => r.inputs?.[i] ?? '-'), ...extra.map(() => '-')], ...(results.length && { outputs: outs.map((_, i) => r.outputs?.[i] ?? null) }) })) : [];
  return { def: { ...def, inputs: cols, ...(results.length && { outputs: outs }), rules: [...kept, ...rows] }, ...(unread.length && { unread }) };
}

/** A value stored without its "=" that would come back from the sheet as something else ("Not employed", "A, B") is written with it. */
const asIs = (cell: any, kind: Kind): string => {
  if (typeof cell !== 'string' || /^\s*[<>=!]/.test(cell) || parseCellExpression(cell).operator !== '=') return String(cell ?? '-');
  const r = readCond(cell, { kind }); return 'cell' in r && parseCellExpression(r.cell).operator !== '=' ? `= ${cell.trim()}` : cell;
};
/** The conditions of a line as a sheet has them: as they are stored, a range of dates in one text. */
const lineCells = (def: TableDef, r: Line): string[] => (def.inputs || []).map((c, i) => { const cell = r.inputs?.[i]; const end = closesAt(r, c, cell); return end < 0 ? asIs(cell, kindOf(c.type)) : cellShort(cell, { kind: kindOf(c.type) }, r.more![end].cell); });
export const sheetOfLines = (def: TableDef, label: (p: string) => string): any[][] => {
  const outputs = def.outputs || []; const dated = anyDated(def.rules || []);
  return [['No.', ...(def.inputs || []).map(c => label(colName(c))), ...outputs.map(c => label(colName(c))), 'Reasons', ...(dated ? DATE_TITLES : [])],
    ...(def.rules || []).map((r, i) => [i + 1, ...lineCells(def, r), ...outputs.map((_, oi) => r.outputs?.[oi] ?? ''), (r.reasons || []).join(' '), ...(dated ? [r.validFrom || '', r.validTo || ''] : [])])];
};
/** What Find reads of each line: its sentence, and its dates as the table shows them. */
export const findTexts = (def: TableDef, sentences: string[]): string[] => (def.rules || []).map((r, i) => `${sentences[i] || ''} ${lineCells(def, r).join(' ').replace(/\b\d{8}\b/g, d => dateText(d))}`);

export async function exportLines(def: TableDef, label: (p: string) => string) {
  const ExcelJS = (await import('exceljs')).default; const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Lines');
  sheetOfLines(def, label).forEach(row => ws.addRow(row));
  const buf = await wb.xlsx.writeBuffer(); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf])); a.download = 'lines.xlsx'; a.click();
}
