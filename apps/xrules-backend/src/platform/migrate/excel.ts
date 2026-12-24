// Excel workbooks (.xlsx, .csv) of decision tables. The file becomes a list of sheets first (workbookText), then the
// importer reads each block of rows as one table: a title, IF / THEN above the columns when the author gave them, one row
// of column names, then one line per rule. A sheet of test cases becomes the cases of the product.
// What had to be guessed is "partial" in the report and can be put right column by column (opts.fieldMap.tables). What a
// cell says is tried on the table engine as it is read, so a cell that could never match is named and not imported silently.
import { inflateRawSync } from 'node:zlib';
import ExcelJS from 'exceljs';
import type { Importer, ImportPlan, MapRow, PlanRule } from './types.js';
import { pathOf } from './dmn.js';
import { DATE_FUNCS, isFormulaArg, matchCell, relDate, resultValue } from '../../services/table-eval.js';
import { ValidationError } from '../../utils/errors.js';

/** short: shown without its year, which is how Excel shows a "1-5" it took for a day. */
type Cell = string | number | boolean | null | { date: string; time?: string; short?: boolean } | { formula: string; value: any };
export type Sheet = { name: string; rows: Cell[][]; hidden?: boolean; /** rows and columns that are hidden in the workbook */ unseen?: string[]; /** cells whose value is that of a merged cell to their left */ across?: string[]; /** cells that are crossed out */ struck?: string[]; /** cells with a number that is shown as a percentage */ shares?: string[] };
export type Role = 'if' | 'then' | 'note' | 'skip';
/** What the reader made of a table, for the person who checks it: `sure` is false where the role of the column was guessed. */
export type TableRead = { key: string; name: string; sheet: string; at: number; lines: number; hitPolicy: string; columns: { title: string; path: string; role: Role; sure: boolean; sample: string }[] };
const MARK = '{"workbook":';
const LIMIT = { bytes: 20 * 1024 * 1024, sheets: 60, rows: 20_000, columns: 120, cells: 250_000, merges: 5000 };
const ERROR = /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!|FIELD!|BLOCKED!|CONNECT!|BUSY!|UNKNOWN!|GETTING_DATA|EXTERNAL!|DATA!|PYTHON!)$/;

// ---- the file
const isDate = (v: any): v is Date => v instanceof Date;
const day = (d: Date) => (isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10));
/** 2567 of the Buddhist era is 2024. A year such as 2999 or 9999 means "without an end" and stays. */
const yearOf = (y: number) => (y > 2400 && y < 2700 ? y - 543 : y);
/** A day, or the hour alone: Excel keeps "09:30" as a moment of the day 1899-12-30. */
function moment(d: Date, format = ''): Cell {
  if (isNaN(d.getTime())) return null; const serial = (d.getTime() - Date.UTC(1899, 11, 30)) / 864e5;
  if (/[#0]/.test(bareFormat(format).replace(/s\.0+/gi, ''))) return numberCell(serial, format);
  if (/\[h+\]/i.test(format)) { const min = Math.round(serial * 1440); return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`; }
  const time = d.toISOString().slice(11, 19); if (d.getUTCFullYear() < 1900) return time.slice(0, 5);
  // 29 February 2568 is a day to Excel, and none in 2025: kept as the text it shows, so it is named like any day that cannot be read
  const on = dateOf(day(d)); if (!on) return d.toISOString().slice(0, 10).split('-').reverse().join('/');
  const f = bareFormat(format); return { date: on, ...(time !== '00:00:00' && { time }), ...(/d/i.test(f) && !/[ybe]/i.test(f) && { short: true }), ...(/^mmm-(yy|bb)$/i.test(f.trim()) && { short: true }) };
}
/** What the format of a number adds to it: '">="0' shows 700 as ">=700", "00000" shows 42 as "00042". "0 days" is the format of a number, though it has the letters of a day. */
const literal = (f: string) => f.replace(/"([^"]*)"|\\(.)/g, (_m, a, b) => a ?? b);
function numberCell(v: number, format: string): Cell {
  const n = Number(v.toPrecision(15)), f = format.split(';')[0], m = f.match(/^((?:"[^"]*"|\\.|[<>=+ ])*)([#0][#0,.]*%?)((?:"[^"]*"|\\.|[<>=+ ])*)$/); if (!m) return n;
  if (/^0{2,}$/.test(m[2]) && Number.isInteger(n) && n >= 0) return String(n).padStart(m[2].length, '0'); return /[<>≥≤]/.test(literal(m[1])) || /[<>≥≤+]/.test(literal(m[3])) ? `${literal(m[1])}${/%$/.test(m[2]) ? `${Number((n * 100).toPrecision(15))}%` : n}${literal(m[3])}`.trim() : n;
}
const bareFormat = (f: string) => f.replace(/\[[^\]]*\]|"[^"]*"|\\./g, '');
function plain(v: any, format = ''): Cell {
  if (v === null || v === undefined) return null;
  if (isDate(v)) return moment(v, format);
  if (typeof v === 'object') {
    if (v.richText) return plain(v.richText.map((t: any) => t.text).join(''));
    if (v.formula !== undefined || v.sharedFormula !== undefined) { const r = v.result; if (r?.error) return { formula: String(r.error), value: null }; return { formula: String(v.formula ?? v.sharedFormula), value: r === undefined || r === null ? null : ofFormula(isDate(r) ? moment(r, format) : typeof r === 'object' ? plain(r) : typeof r === 'number' ? numberCell(r, format) : r) }; }
    if (v.error) return { formula: String(v.error), value: null };
    if (v.text !== undefined) return typeof v.text === 'object' ? plain(v.text) : plain(String(v.text));   // a link
    return String(v);
  }
  if (typeof v === 'number') return numberCell(v, format); if (typeof v !== 'string') return v;
  const t = v.replace(/\u00a0/g, ' ').replace(/[\u200b\u2060\ufeff]/g, '').trim(); return ERROR.test(t) ? { formula: t, value: null } : t;
}
/** The value of a formula is a plain one: a day with its time is written as both. */
const ofFormula = (c: Cell): any => (c && typeof c === 'object' ? ('date' in c ? c.date + (c.time ? ` ${c.time}` : '') : c.value) : c);
const TOO_LARGE = 'The workbook is too large to read as decision tables. Keep long lists as data sets';
const tooLarge = () => new ValidationError(TOO_LARGE);
/** The parts of the file, unpacked no further than the limit whatever the file says of itself: a small one may hold gigabytes. */
function partsOf(buf: Buffer): { name: string; data: Buffer }[] {
  const end = buf.lastIndexOf('PK\x05\x06', undefined, 'latin1'); if (end < 0 || end + 22 > buf.length) throw new Error('not a zip file');
  let at = buf.readUInt32LE(end + 16), left = LIMIT.bytes; if (at + buf.readUInt32LE(end + 12) !== end) throw new Error('not where it says');
  const out: { name: string; data: Buffer }[] = [];
  for (; buf.readUInt32LE(at) === 0x02014b50; at += 46 + buf.readUInt16LE(at + 28) + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)) {
    const size = buf.readUInt32LE(at + 20), from = buf.readUInt32LE(at + 42), name = buf.toString('utf8', at + 46, at + 46 + buf.readUInt16LE(at + 28));
    if (buf.readUInt32LE(at + 24) > LIMIT.bytes) throw tooLarge();
    if (buf.readUInt32LE(from) !== 0x04034b50) throw new Error('a part is missing');
    const start = from + 30 + buf.readUInt16LE(from + 26) + buf.readUInt16LE(from + 28); let data = buf.subarray(start, start + size);
    if (buf.readUInt16LE(at + 10) !== 0) try { data = inflateRawSync(data, { maxOutputLength: Math.max(1, left) }); } catch (e: any) { throw e?.code === 'ERR_BUFFER_TOO_LARGE' ? tooLarge() : e; }
    left -= data.length; if (left < 0) throw tooLarge(); out.push({ name, data });
  }
  return out;
}
const column = (s: string) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
/** Count before the workbook is built in memory, which costs many times what the file weighs: cells, and what is merged. Gives the
 *  cells of each sheet whose value is said to be a text: a formula there without a value gave an empty text, any other was never worked out. */
function checkParts(buf: Buffer): Map<string, Set<string>> {
  let cells = 0, merges = 0; const texts = new Map<string, Set<string>>();
  for (const p of partsOf(buf)) {
    if (!/worksheets\/sheet\d+\.xml$/i.test(p.name)) continue; const xml = p.data.toString('latin1'), own = new Set<string>(); texts.set(p.name.replace(/^\//, ''), own);
    for (const m of xml.matchAll(/<(?:(c|row)|(mergeCell|col))(?=[\s/>])([^>]*)/g)) {
      if (m[1]) { if (++cells > LIMIT.cells) throw tooLarge(); if (m[1] === 'row' && /\br\s*=\s*["']\d{8}/.test(m[3])) throw new Error('no such row'); if (/\bt\s*=\s*["']str["']/.test(m[3])) own.add(m[3].match(/\br\s*=\s*["']([A-Z]+\d+)["']/)?.[1] || ''); continue; }
      if (m[2] === 'col') { if (/\bm(?:ax|in)\s*=\s*["'](?!\d{1,5}["'])/.test(m[3])) throw new Error('no such column'); continue; }
      const r = m[3].match(/\bref\s*=\s*["']\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?["']/); if (!r) throw new Error('no such range');
      cells += r[3] ? (Math.abs(column(r[3]) - column(r[1])) + 1) * (Math.abs(Number(r[4]) - Number(r[2])) + 1) : 1; if (++merges > LIMIT.merges || cells > LIMIT.cells) throw tooLarge();
    }
  }
  return texts;
}
/** What stands beside the cells is not read; some of it names whole columns, cell by cell. */
const BESIDE = ['dataValidations', 'conditionalFormatting', 'hyperlinks', 'drawing', 'legacyDrawing', 'picture', 'tableParts', 'extLst', 'headerFooter', 'rowBreaks', 'autoFilter'];
async function openWorkbook(wb: ExcelJS.Workbook, buf: Buffer): Promise<void> {
  const texts = checkParts(buf), x = wb.xlsx as any, was = x.parseWorkbook, sheet = x._processWorksheetEntry;
  if (typeof was === 'function') x.parseWorkbook = async (s: any) => { const m = await was.call(x, s); return m && { ...m, definedNames: [] }; };   // a name may stand for a whole sheet
  // the library does not say which formulas gave an empty text
  if (typeof sheet === 'function') x._processWorksheetEntry = async (s: any, model: any, no: any, o: any, path: string) => { await sheet.call(x, s, model, no, o, path); const own = texts.get(path); if (own?.size) for (const row of model.worksheetHash[path]?.rows || []) for (const c of row?.cells || []) if (c.type === ExcelJS.ValueType.Formula && c.result === undefined && own.has(c.address)) { c.result = ''; c.styleId = undefined; } };
  await x.load(buf, { ignoreNodes: BESIDE });
}
/** A CSV file from Excel is not always UTF-8 with commas: Thai Windows writes its own code page, other settings write ";" or tabs. */
function csvText(buf: Buffer): { text: string; delimiter: string } {
  let t: string; if (buf[0] === 0xff && buf[1] === 0xfe) t = buf.toString('utf16le'); else try { t = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { t = new TextDecoder('windows-874').decode(buf); }
  t = t.replace(/^\ufeff/, ''); const said = t.match(/^sep=(.)\r?\n/i); if (said) return { text: t.slice(said[0].length), delimiter: said[1] };
  const first = t.split(/\r?\n/, 20).join('\n').replace(/"[^"]*"/g, ''); const n = (d: string) => first.split(d).length; return { text: t, delimiter: [',', ';', '\t'].sort((a, b) => n(b) - n(a))[0] };
}
async function openCsv(wb: ExcelJS.Workbook, buf: Buffer) {
  const { text: t, delimiter } = csvText(buf); let n = 0; for (const c of t) if ((c === delimiter || c === '\n') && ++n > LIMIT.cells) throw tooLarge();
  const { Readable } = await import('node:stream'); const number = (v: any) => { const s = String(v ?? '').trim(); return s !== '' && /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(s) ? Number(s) : s; };
  // blank rows are kept: they end a table
  await wb.csv.read(Readable.from(t), { map: number, parserOptions: { delimiter, ignoreEmpty: false } } as any);
}
const colName = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
function sheetText(ws: ExcelJS.Worksheet, name: string): { sheet: Sheet; cells: number } {
  const rows: Cell[][] = [], unseen = new Set<string>(), across: string[] = [], struck: string[] = [], shares: string[] = []; let cells = 0;
  if (ws.rowCount > LIMIT.rows && ws.actualRowCount > LIMIT.rows) throw new ValidationError(`Sheet "${ws.name}" has ${ws.actualRowCount} rows. At most ${LIMIT.rows} are read; keep long lists as a data set`);
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const out: Cell[] = [];
    row.eachCell({ includeEmpty: false }, (c, i) => {
      // the value of a formula cell leaves out a result of 0 or FALSE; the cell itself has it
      const from = c.isMerged ? c.master : c, raw: any = from.value; const v = plain(raw && typeof raw === 'object' && (raw.formula !== undefined || raw.sharedFormula !== undefined) ? { formula: raw.formula ?? raw.sharedFormula, result: from.result } : raw, from.numFmt); if (v === null || v === '' || (typeof v === 'object' && 'value' in v && v.value === '')) return;
      if (i > LIMIT.columns || n > LIMIT.rows * 2) throw new ValidationError(`Sheet "${ws.name}" has a value in ${colName(i - 1)}${n}. The first ${LIMIT.columns} columns and ${LIMIT.rows * 2} rows are read: move it nearer to the top left`);
      out[i - 1] = v; cells++; if (from !== c && Number(from.col) !== i) across.push(`${colName(i - 1)}${n}`); if (from.font?.strike || raw?.richText?.some((x: any) => x.font?.strike)) struck.push(`${colName(i - 1)}${n}`); if (/%/.test(bareFormat(from.numFmt || '')) && typeof (typeof v === 'object' && 'value' in v ? v.value : v) === 'number') shares.push(`${colName(i - 1)}${n}`); if (row.hidden) unseen.add(`row ${n}`); if (ws.getColumn(i).hidden) unseen.add(`column ${colName(i - 1)}`);
    });
    if (out.length) rows[n - 1] = Array.from(out, x => x ?? null);
  });
  return { cells, sheet: { name, rows: Array.from(rows, r => r ?? []), ...(ws.state !== 'visible' && ws.state && { hidden: true }), ...(unseen.size && { unseen: [...unseen] }), ...(across.length && { across }), ...(struck.length && { struck }), ...(shares.length && { shares }) } };
}
/** Workbooks are opened one after the other: each keeps the server busy, and two at once only take twice the memory. */
let turn: Promise<unknown> = Promise.resolve();
const inTurn = <T>(fn: () => Promise<T>): Promise<T> => { const p = turn.then(fn); turn = p.catch(() => {}); return p; };
/** The workbook as text, so every importer reads the same kind of thing. */
export const workbookText = (buf: Buffer, fileName = ''): Promise<string> => inTurn(async () => {
  const wb = new ExcelJS.Workbook();
  try { if (/\.csv$/i.test(fileName)) await openCsv(wb, buf); else await openWorkbook(wb, buf); }
  catch (e) { if (e instanceof ValidationError) throw e; throw new ValidationError(`${fileName || 'The file'} could not be opened as an Excel workbook. Save it as .xlsx without a password and try again`); }
  if (wb.worksheets.length > LIMIT.sheets) throw new ValidationError(`The workbook has ${wb.worksheets.length} sheets. At most ${LIMIT.sheets} are read at once`);
  let cells = 0; const sheets: Sheet[] = [];
  for (const ws of wb.worksheets) { const r = sheetText(ws, ws.name || `Sheet ${sheets.length + 1}`); cells += r.cells; if (cells > LIMIT.cells) throw tooLarge(); sheets.push(r.sheet); }
  return `${MARK}${JSON.stringify(sheets)}}`;
});
export const isWorkbook = (buf: Buffer, fileName = '') => /\.(xlsx|xlsm|csv)$/i.test(fileName) || (buf[0] === 0x50 && buf[1] === 0x4b && buf.includes('xl/workbook.xml'));

// ---- what a cell says
const text = (c: Cell): string => (c === null || c === undefined ? '' : typeof c === 'object' ? ('date' in c ? c.date : c.value === null ? '' : String(c.value)) : String(c)).replace(/\s+/g, ' ').trim();
/** What the report shows of a cell: a formula or an error of Excel has no text of its own. */
const shown = (c: Cell): string => text(c) || (c && typeof c === 'object' && 'formula' in c && c.value === null ? c.formula : '');
const lost = (f: string) => (ERROR.test(f) ? `Excel shows the error ${f} in this cell` : `the formula ${f} has no kept value`);
const NUM = /^-?([1-9]\d{0,2}(,\d{3})+|\d{1,15})(\.\d+)?$|^-?\.\d+$/;
/** A code such as 007 keeps its zeros. */
const plainNum = (s: string) => (/^0\d/.test(s) ? s : String(Number(s.replace(/,/g, ''))));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** Thai digits, and the dashes other programs put in the place of "-". */
const western = (s: string) => s.replace(/[๐-๙]/g, d => String(d.charCodeAt(0) - 0x0e50)).replace(/[\u2010-\u2012\u2212]/g, '-');
const MONTHS = ['january|มค|มกราคม', 'february|กพ|กุมภาพันธ์', 'march|มีค|มีนาคม', 'april|เมย|เมษายน', 'may|พค|พฤษภาคม', 'june|มิย|มิถุนายน', 'july|กค|กรกฎาคม', 'august|สค|สิงหาคม', 'september|กย|กันยายน', 'october|ตค|ตุลาคม', 'november|พย|พฤศจิกายน', 'december|ธค|ธันวาคม'].map(m => m.split('|'));
/** 1 to 12 for "Jan", "Sept.", "ม.ค.", "มกราคม"; 0 when it is no month. */
const monthOf = (s: string) => { const w = s.toLowerCase().replace(/\./g, ''); return MONTHS.findIndex(([en, ...th]) => (w.length >= 3 && en.startsWith(w)) || th.includes(w)) + 1; };
/** 2025-01-31, 31/01/2025 (day first), 31 Jan 2025 or Jan 31, 2025, a year of the Buddhist era counting as such, as 2025-01-31; '' when it is no date. */
export function dateOf(s: string): string {
  s = s.replace(/^(?:วันที่|the)\s*(?=\d)/i, '').replace(/^(\p{L}[\p{L}\p{M}.]{2,13}) (\d{1,2}),? (\d{4})$/u, '$2 $1 $3');
  const m = s.match(/^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/), d = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/), w = s.match(/^(\d{1,2})[ -]([\p{L}\p{M}.]{2,14}?)[ -]?(\d{4})$/u); if (!m && !d && !w) return '';
  let [y, mo, da] = m ? [Number(m[1]), Number(m[3]), Number(m[4])] : d ? [Number(d[3]), Number(d[2]), Number(d[1])] : [Number(w![3]), monthOf(w![2]), Number(w![1])]; y = yearOf(y);
  const x = new Date(Date.UTC(y, mo - 1, da)); return mo > 0 && x.getUTCMonth() === mo - 1 && x.getUTCDate() === da ? day(x) : '';
}
/** The columns a cell may name, by title and by data path, and those that hold days. */
type Words = Map<string, string>;
type Side = { v: string; kind: 'number' | 'date' | 'word' | 'text'; note?: string; uses?: string[] };
const NO_DATES = new Set<string>();
/** A column as the table engine works it out: a day has to be read as one, and a name without a Latin letter needs brackets to be seen as a name. */
const named = (p: string, dates: Set<string>) => (dates.has(p) ? `DATE(${p})` : /[A-Za-z_]/.test(p) ? p : `(${p})`);
const CURRENCY = '(?:THB|USD|EUR|GBP|JPY|CNY|SGD|HKD|[฿$€£¥])', MONEY = new RegExp(`^${CURRENCY}\\s*(?=[\\d.-])`, 'i'), MONEY_AFTER = new RegExp(`(?<=[\\d.-])\\s*(?:${CURRENCY}|บาท|baht)$`, 'i');
/** One value of a comparison: a number (with or without thousands, "40%" as 0.4), a date, another column, or a text. */
function side(s: string, words: Words, dates = NO_DATES): Side {
  const raw = s.trim().replace(/\s+/g, ' '); if (raw.length > 300) return { v: raw, kind: 'text' }; const t = western(raw); const n = t.replace(MONEY, '').replace(MONEY_AFTER, '').replace(/^\+\s*(?=[\d.])/, '').replace(/(?<=\d)\.-$/, '').replace(/^ร้อยละ\s*(\d[\d.]*)$/, '$1%').replace(/(?<=\d)\s*(?:percent|per cent|pct\.?|เปอร์เซ็นต์)$/i, '%');
  if (NUM.test(n)) return { v: plainNum(n), kind: 'number', ...(/^\d{3}(,\d{3}){2,}$/.test(n) && !/,000/.test(n) && { note: `read as the number ${plainNum(n)}. For a list put a space after each comma` }) };
  if (/^-?\d+(\.\d+)?\s*%$/.test(n)) { const v = Number((parseFloat(n) / 100).toPrecision(12)); return { v: String(v), kind: 'number', note: `${n} is read as ${v}` }; }
  const d = dateOf(t); if (d) return { v: d, kind: 'date' };
  const w = words.get(raw.toLowerCase()); if (w && !/(^|\.)\d/.test(w)) return { v: named(w, dates), kind: 'word', uses: [w] };
  return { v: raw, kind: 'text' };
}
const MORE = '(?:greater|more|higher|larger|bigger|above|over)(?: than)?', LESS = '(?:less|fewer|lower|smaller|below|under)(?: than)?', SAME = 'equals?(?: to)?';
/** Either way round: "greater than or equal to", "equal to or above". */
const orEqual = (w: string) => `(?:is )?${w} or ${SAME}|(?:is )?${SAME} or ${w}`;
const OPS: [RegExp, string][] = [
  [new RegExp(`^(>=|=>|≥|${orEqual(MORE)}|on or after|at least|not less than|no less than|not lower than|no lower than|not smaller than|not earlier than|not before|not below|not under|starting from|since|from|minimum|min|ตั้งแต่|อย่างน้อย|ขั้นต่ำ|ไม่น้อยกว่า|ไม่ต่ำกว่า|ไม่ก่อน|(?:มากกว่า|สูงกว่า)หรือเท่ากับ|เท่ากับหรือ(?:มากกว่า|สูงกว่า))\\s*`, 'i'), '>='],
  [new RegExp(`^(<=|=<|≤|${orEqual(LESS)}|on or before|at most|not (?:more|greater|higher|later) than|no (?:more|greater|higher|later) than|not over|not above|not after|not exceeding|up to and including|up to|until|till|maximum|max|ไม่เกินกว่า|ไม่เกิน|ไม่มากกว่า|ไม่สูงกว่า|สูงสุดไม่เกิน|จนถึง|(?:น้อยกว่า|ต่ำกว่า)หรือเท่ากับ|เท่ากับหรือ(?:น้อยกว่า|ต่ำกว่า))\\s*`, 'i'), '<='],
  [/^(<>|!=|≠|!|neither|(?:does |is )?not equals?(?: to)?|different from|is not|not|(?:all|any(?:thing|one|body)?|every(?:thing|one|body)?) (?:but|except(?: for)?|other than|excluding|apart from)|except for|except|other than|excluding|apart from|ไม่ใช่|ไม่เท่ากับ|ทุกค่ายกเว้น|ยกเว้น|นอกจาก)\s*/i, '!='], [/^(>|(?:more|greater|higher|larger|bigger|later) than|over|above|after|exceeding|exceeds|มากกว่า|สูงกว่า|เกินกว่า|เกิน|หลังจาก|หลัง)\s*/i, '>'], [/^(<|(?:less|lower|smaller|fewer|earlier) than|under|below|before|น้อยกว่า|ต่ำกว่า|ไม่ถึง|ก่อน)\s*/i, '<'], [/^(=|(?:is )?(?:exactly )?equals? to|(?:is )?exactly|is|equals?|เท่ากับ)\s*/i, '='],
];
/** A symbol always starts a comparison; a word does when a space, a colon or a number follows it ("over 30", "Min. 30", "at least: 30", not "Island"). */
function opOf(t: string): { op: string; rest: string; sign: boolean } | null {
  t = t.replace(/^([<>!])\s+=/, '$1='); for (const [re, op] of OPS) { const m = t.match(re); if (!m) continue; const w = m[1], sign = /^[<>=!≥≤≠]/.test(w), after = t.slice(w.length), mark = sign ? null : after.match(/^(?:\s?:|\.(?=\s))/), rest = after.slice(mark?.[0].length || 0).trim(); if (/^[a-z ]+$/i.test(w) && !mark && !/^\s/.test(after) && !/^\d/.test(rest)) continue; return { op, rest, sign }; }
  return null;
}
/** The same where the names of the columns are known: "Max loan" is the name of one, and not "at most Loan". */
function opIn(t: string, cx: { words: Words }): ReturnType<typeof opOf> {
  const o = opOf(t); if (!o) return o; const from = t.length - o.rest.length, low = t.toLowerCase();
  if (!o.sign) for (const w of cx.words.keys()) if (w.length > from && low.startsWith(w) && !/^[\p{L}\p{M}\p{N}_]/u.test(low.slice(w.length))) return null;
  // "from 20 up" and "ตั้งแต่ 20 ขึ้นไป" say it twice; "from 20 down" turns it round
  const m = /^[<>]=$/.test(o.op) && o.rest.length < 160 ? o.rest.match(/^(.+?)\s*(?:(ขึ้นไป|เป็นต้นไป|(?<=\s)(?:(?:and|or) )?(?:up|above|upwards?|onwards?|over|more|higher|later))|(ลงไป|ลงมา|(?<=\s)(?:(?:and|or) )?(?:down|below|downwards?|under|less|lower|earlier)))$/i) : null;
  if (!m || (side(m[1], cx.words).kind === 'text' && !relDate(m[1]))) return o; const turns = !o.sign && !!m[3] && /^(ตั้งแต่|from|since|starting from)/i.test(t);
  return turns ? { ...o, op: '<=', rest: m[1] } : (o.op === '>=') === !!m[2] ? { ...o, rest: m[1] } : o;
}
const ANY = /^(|[-–—]+|\*|any|any value|all|all values|n\/a|not applicable|ทั้งหมด|ทุกค่า|ทุก(กลุ่ม|ประเภท|ช่วง|กรณี|ระดับ|ราย)|ไม่ระบุ)$/i, ELSE = /^(else|otherwise|default|_else_|others?|(?:all|any) others?|(?:in )?(?:all|any) other cases?|(?:anything|everything) else|(?:the )?rest|remaining|none of the above|no match|อื่น ?ๆ|กรณีอื่น ?ๆ?|นอกนั้น|ที่เหลือ|นอกเหนือจาก(?:นี้|ข้างต้น))[:.]?$/i;
const OPEN = /^(not decided|tbd|tbc|to be (decided|confirmed)|\?+|รอสรุป|รอยืนยัน)$/i, TICK = /^[✓✔√☑✗✘☐]$/;
export type Read = { cell: string; upTo?: string; note?: string; wrong?: string; /** columns the cell is compared with or worked out from */ uses?: string[]; /** values that stay texts */ texts?: string[]; /** a guess: lines with the same one are named together */ of?: string };
const A_LIST = 'a list of values', FORMULA = 'worked out for each request';

const UNITS = '(?:days?|weeks?|months?|mths?|years?|yrs?|times|points?|baht|THB|บาท|วัน|สัปดาห์|เดือน|ปี|ครั้ง|คะแนน|งวด)', UNIT = new RegExp(`^\\d[\\d,.]*\\s*${UNITS}$`, 'i');
const RANGE_LEFT = new RegExp(`^[[(\\]]?\\s*${CURRENCY}?\\s*-?\\d[\\d,.]*\\s*%?\\s*(?:${UNITS}|k|mb?|mn|bn|million|thousand|billion|(?:ล้าน|แสน|หมื่น|พัน)(?:บาท)?)?\\s*(\\.\\.|–|—|~|to\\b|through\\b|ถึง|-\\s*\\d|-\\s*$|\\+)|\\.\\.\\s*\\d`, 'i');
const SHORT_NUMBER = new RegExp(`^${CURRENCY}?\\s*\\d[\\d,.]*\\s*(k|m|mb|mn|bn|million|thousand|billion|ล้าน|แสน|หมื่น|พัน)(บาท)?$`, 'i');
/** "1000,000" and "15.000,50": the commas are not where they part a list or the thousands. */
const MIXED = /^\d+(,\d+)*,0\d+(,\d+)*$|^\d+(\.\d{3})+,\d+$/;
/** A month, a day whose year has two digits, a range of days written in another way. */
function partOfDate(s: string): boolean {
  if (/^\d{1,2}\/\d{4}$|^\d{4}[/.]\d{1,2}$|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\s*(-|–|—|~|to\b|ถึง)|(-|–|—|~|\bto|ถึง)\s*\d{1,2}[/.]\d{1,2}[/.]\d{4}$/i.test(s)) return true;
  const short = s.match(/^\d{1,2}[ -]([\p{L}\p{M}.]{2,14})$|^([\p{L}\p{M}.]{2,14})[ -]\d{1,2}$/u); if (short && monthOf(short[1] || short[2])) return true;
  const m = s.match(/^(?:\d{1,2}[ -])?([\p{L}\p{M}.]{2,14}?)[ -]?(\d{2}|\d{4})(?:\s*(?:-|–|to|ถึง)\s*.+)?$/u); return !!m && monthOf(m[1]) > 0 && (/^\d/.test(s) || /^(1[89]|2[0-6])\d\d$/.test(m[2]) || /[ -]\d{2}$/.test(s));
}
/** Why a text that is left over looks like something that should have been read as a number, a range or a day. */
function misread(t: string): string {
  const s = western(t).replace(/\s+/g, ' '); if (s.length > 300) return '';
  if (TICK.test(s)) return 'a tick names no value';
  if (/\d{1,2}:\d{2}(:\d{2})?\s*([ap]\.?m\.?)?\s*(-|–|—|~|to\b|ถึง)/i.test(s)) return 'the time of day cannot be compared. Give the hour as a number in a column of its own';
  if (/^\d{4}-\d{1,2}-\d{1,2}[ T]\d{1,2}:\d{2}|^\d{1,2}\/\d{1,2}\/\d{4} \d{1,2}:\d{2}/.test(s)) return 'a day with a time cannot be compared. Write the day alone';
  if (/^(ends? with|ending|like|matches)\s|^ลงท้าย/i.test(s)) return 'the comparison is not read. A text can be compared as a whole, by its start or by a part: "starts with X", "contains X"';
  if (/^(yesterday|tomorrow|now|เมื่อวาน(นี้)?|พรุ่งนี้)$/i.test(s)) return 'the day is not read. Write "today", "1 day ago" or "in 1 day"';
  if (/^(same( as)?( the)?( above)?|as above|ditto|["”″]|see (above|below|note).*|เหมือนข้างบน|เหมือนข้อ.*|ดูหมายเหตุ.*)$/i.test(s)) return 'it points at another cell. Repeat the value';
  if (/[<>≥≤≠]/.test(s) || /\b(and|or) not\b/i.test(s) || /^(between|ระหว่าง)/i.test(s) && /\d/.test(s)) return 'the comparison is not read. Write one such as ">= 5", "5-10" or "A, B"';
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(s)) return 'it is not a day that can be read. Write it as 2025-01-31';
  if (partOfDate(s)) return 'it is not a whole day. Write it as 2025-01-31, or as a range from the first day to the last';
  if (/^\d+(-\d+){2,}$/.test(s)) return '';
  if (RANGE_LEFT.test(s)) return 'the range is not read. Write numbers only, such as "5-10" or ">= 5"';
  if (SHORT_NUMBER.test(s) || MIXED.test(s) || /^\d{1,3}( \d{3})+$/.test(s)) return 'the number is not read. Write all its digits';
  return '';
}
/** What a person should know of a text that is taken as it stands. */
function asItStands(t: string): string | undefined {
  if (t.length > 100) return 'kept as one long text: it matches a request that sends exactly this';
  const w = western(t), exact = `kept as a text: it matches a request that sends exactly "${t}"`; if (UNIT.test(w)) return exact;
  if (!t.replace(SET_NAMES, '').trim()) return undefined;
  const both = t.split(/\s*[/|]\s*|\s+(?:and|&|\+)\s+|\s*และ\s*/i).filter(Boolean); if (both.length > 1 && both.every(x => /[\p{L}\d]/u.test(x)) && (/\p{L}\s*[/|]\s*\p{L}|\s(and|&|\+)\s|และ/iu.test(t) || !/\p{L}/u.test(t))) return `kept as one text. For either of them write "${both.join(', ')}"`;
  if (/^(\p{L})\s*(-|–|to|ถึง)\s*(?!\1)\p{L}$|^(\p{L}+)\d+\s*(-|–|to|ถึง)\s*\3\d+$|^\S+\s+(to|ถึง)\s+\S+$|^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\s*[-–]\s*(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?$|^(จันทร์|อังคาร|พุธ|พฤหัส(บดี)?|ศุกร์|เสาร์|อาทิตย์)\s*(-|–|ถึง)\s*(จันทร์|อังคาร|พุธ|พฤหัส(บดี)?|ศุกร์|เสาร์|อาทิตย์)$/iu.test(w)) return 'kept as one text. For all from the first to the last write each of them, such as "A, B, C"';
  if (/^\d+\s*x$/i.test(w)) return exact; if (/[*?]/.test(t)) return `${exact}. A "*" or "?" stands for itself`;
  if (/^(none|nil|nothing|no value|no data|missing|not available|ไม่มี|ไม่มีข้อมูล)$/i.test(t)) return `${exact}. If it stands for no value write "blank"`; if (/^(positive|negative|zero|non-?zero|ศูนย์)$/i.test(t)) return `${exact}. For a number write a comparison, such as "> 0"`;
  // figures that no reading took: without a letter, before a word, or as a range after one
  if ((!/\p{L}/u.test(w) && !/^\d+([-.]\d+)*$/.test(w)) || new RegExp(`^${CURRENCY}?\\d[\\d,.]*%?\\s+\\(?\\p{L}`, 'iu').test(w) || /\p{L}.*\d\s*%?\s*(-|–|to|ถึง)\s*\d/iu.test(w) || new RegExp(`^${CURRENCY}\\s?\\d|\\d\\s*%`, 'i').test(w)) return exact;
  return undefined;
}
/** Texts asked for, written so that the table engine finds each of them; tried on the engine at once. */
function textsCell(op: '=' | '!=', xs: string[], note?: string): Read {
  const why = xs.map(misread).find(Boolean); const not = op === '!=';
  // a text in quotes is one, unless the formula language reads something in it even there
  const plainly = (x: string) => !/["'\\@“”]|\bof\b|[\u0000-\u001f]/i.test(x); const works = (cell: string) => (xs.length > 1 ? xs.every(x => matchCell(`IN ${x}`, x)) : (cell.endsWith(`"${xs[0]}"`) && plainly(xs[0])) || matchCell(cell, xs[0]) !== not);
  // "A+" and "Owner/Partner" would be worked out, in quotes they are texts
  const cells = xs.length > 1 ? [`${not ? '!IN' : 'IN'} ${xs.join(', ')}`] : [...(isFormulaArg(xs[0], '=') ? [] : [`${op} ${xs[0]}`]), `${op} "${xs[0]}"`, `${not ? '!IN' : 'IN'} ${xs[0]}`];
  const cell = cells.find(works); const say = note || (xs.length === 1 ? asItStands(xs[0]) : undefined);
  return { cell: cell || cells[0], texts: xs, ...(say && { note: say }), ...(why ? { wrong: why } : !cell && { wrong: 'this text cannot be asked for. Give the value a plain name' }) };
}
type Ctx = { words: Words; dates: Set<string>; /** what the cells said, once for each text */ says?: Map<string, any>; /** what each column holds, and what says so */ holds?: Map<string, Holds> };
/** by: cells and formulas are sure of it, a title is not. title: the one that decided. */
type Holds = { kind: 'day' | 'number'; by: 'cells' | 'title'; title?: string };
const LOW = /^(-?\s*(∞|inf(inity)?)|min(imum)?|lowest|ต่ำสุด|)$/i, HIGH = /^(\+?\s*(∞|inf(inity)?)|max(imum)?|highest|above|up|over|unlimited|สูงสุด|ขึ้นไป|)$/i;
function range(t: string, a: string, b: string, over: boolean, under: boolean, cx: Ctx, columns = true): Read | null {
  const y = side(b, cx.words, cx.dates), x = side(y.kind === 'number' && /%$/.test(b.trim()) && /\d$/.test(a.trim()) ? `${a}%` : a, cx.words, cx.dates);   // "30-40%"
  const note = [x.note, y.note].filter(Boolean).join('; ') || undefined, uses = [...(x.uses || []), ...(y.uses || [])]; const low = { cell: `${over ? '>' : '>='} ${x.v}`, note, uses }, high = { cell: `${under ? '<' : '<='} ${y.v}`, note, uses };
  if (x.kind !== 'text' && y.kind === 'text' && HIGH.test(b.trim())) return low; if (y.kind !== 'text' && x.kind === 'text' && LOW.test(a.trim())) return high;
  if (x.kind === 'number' && y.kind === 'number') { if (Number(x.v) > Number(y.v)) return { cell: '-', wrong: `${t}: the first number is the larger one` }; return over && under ? { cell: `> ${x.v}`, upTo: `< ${y.v}`, note } : { cell: `${over ? 'BTW LO' : under ? 'BTW RO' : 'BTW'} ${x.v} AND ${y.v}`, note }; }
  if (x.kind === 'date' && y.kind === 'date' && x.v > y.v) return { cell: '-', wrong: `${t}: the first date is the later one` };
  if ((x.kind === 'date' && y.kind === 'date') || (columns && uses.length && x.kind !== 'text' && y.kind !== 'text')) return { ...low, upTo: high.cell };
  return null;
}
const SHORT = 160;   // what is longer is no range
/** Each place where a sign may part a text in two: the first hyphen of "2025-01-01 - 2025-12-31" is not the one that is meant. */
const places = (t: string, re: RegExp): [string, string, string][] => [...t.matchAll(re)].slice(0, 12).map(m => [t.slice(0, m.index).trim(), m[0], t.slice(m.index! + m[0].length).trim()]);
/** "18-65", "[18..65)", "20 to under 30", ">= 600 and < 700", "over 20 but not over 30". */
function rangeOf(t: string, cx: Ctx): Read | null {
  if (t.length > SHORT) return null;
  const b = t.match(/^([[(\]])\s*(.*?)\s*([\])[])$/); if (b) for (const [x, , y] of places(b[2], /\.\.\.?|;|\b(?:up )?to\b|ถึง|–|—|(?<=[\d%])\s*-(?=\s*[-\d])/gi)) { const r = range(t, x, y, b[1] !== '[', b[3] !== ']', cx); if (r) return r; }
  // a comma parts the ends or the thousands: the first place where both sides are values
  const inside = t.match(/^([[(\]])(.+)([\])[])$/); if (inside && !/[;]|\.\./.test(t)) for (let i = inside[2].indexOf(','), n = 0; i >= 0 && n < 8; i = inside[2].indexOf(',', i + 1), n++) { if (/^,\d{3}(?!\d)/.test(inside[2].slice(i)) && /\d$/.test(inside[2].slice(0, i)) && inside[2].indexOf(',', i + 1) >= 0) continue; const round = inside[1] !== '[' && inside[3] !== ']'; const r = range(t, inside[2].slice(0, i), inside[2].slice(i + 1), inside[1] !== '[', inside[3] !== ']', cx); if (r && !(round && r.wrong)) return round ? { ...r, note: r.note || 'read as between the two, both left out. For a list leave out the brackets' } : r; }
  const [, first = '', rest] = t.match(/^(between\s+|from\s+|ระหว่าง\s*|ตั้งแต่\s*)?(.+)$/i)!;
  for (const [x, sep, y] of places(rest, /\.\.\.?|–|—|~|\b(?:up )?to\b|\band\b|ถึง|(?:(?<=[\d%]|บาท|THB|baht)\s*|\s)-/gi)) {
    const [, over, a] = x.match(/^(over\s+|>(?!=)\s*)?(?:>=\s*)?(.*)$/i)!, [, under, z] = y.match(/^(under\s+|<(?!=)\s*)?(?:<=\s*)?(.*)$/i)!; if (!a || !z || (opIn(a, cx) && side(a, cx.words).kind !== 'word')) continue;
    const loose = /and/i.test(sep) && !/^between/i.test(first); const r = range(t, a, z, !!over, !!under, cx, !loose && !/-/.test(sep)); if (r) return loose && !r.wrong ? { ...r, note: r.note || 'read as from the first to the second. For one of the two write a comma' } : r;
  }
  // two comparisons, or a number and a comparison: "20 but under 30"
  for (const m of t.matchAll(/,|&&?|\band\b|\bbut\b|และ|แต่/gi)) {
    const left = t.slice(0, m.index).trim(), right = t.slice(m.index! + m[0].length).trim(); if (!left || !right) continue;
    const q = opIn(right, cx), up = left.match(UP), p = opIn(left, cx) || (up && { op: '>=', rest: up[1] }) || (q && m[0] !== ',' && side(left, cx.words).kind === 'number' ? { op: '>=', rest: left } : null); if (!p || !q) continue;
    const lo = [p, q].find(x => x.op[0] === '>'), hi = [p, q].find(x => x.op[0] === '<'); if (lo && hi) { const r = range(t, lo.rest, hi.rest, lo.op === '>', hi.op === '<', cx); if (r) return r; }
  }
  return null;
}
const UP = /^(.+?)\s*(\+|(?:or|and|&) (?:more|above|higher|over|up|greater|later|better)|หรือ(?:มากกว่า|สูงกว่า)|ขึ้นไป|เป็นต้นไป)$/i, DOWN = /^(.+?)\s*((?:or|and|&) (?:less|below|lower|under|fewer|earlier)|หรือ(?:น้อยกว่า|ต่ำกว่า)|ลงมา|ลงไป)$/i;
/** "700+", "65 and above", "30,000 ขึ้นไป". The order of texts ("B or better") is not known. */
function openEnd(t: string, cx: Ctx): Read | null {
  if (t.length > SHORT) return null; const m = t.match(UP) || t.match(DOWN); if (!m || opIn(m[1], cx)) return null; const v = side(m[1], cx.words, cx.dates);
  if (v.kind === 'text') return m[2] === '+' ? null : { cell: `= ${t}`, wrong: `"${m[1]}" is not a number, a date or another column. Write each value that counts, such as "A, B"` };
  return { cell: `${UP.test(t) ? '>=' : '<='} ${v.v}`, note: v.note, uses: v.uses };
}
/** Turned round, for "not over 30" and "<> 18-65". */
function turned(r: Read, t: string): Read {
  if (r.wrong) return r; const swap: Record<string, string> = { '>=': '<', '>': '<=', '<=': '>', '<': '>=', '=': '!=', '!=': '=' }; const m = r.cell.match(/^(>=|<=|!=|>|<|=)(.*)$/);
  if (r.upTo || r.cell === '-') return { cell: `!= ${t}`, wrong: `${t} is not read. Give each side its own line` };
  return { ...r, cell: m ? swap[m[1]] + m[2] : r.cell[0] === '!' ? r.cell.slice(1) : r.cell === 'null' ? '!null' : `!${r.cell}` };
}
/** The values of a list: "A, B", "A; B", "A or B"; a number with thousands is one number, a value in quotes keeps its comma. */
function itemsOf(t: string): string[] {
  const kept: string[] = []; const s = t.replace(/"([^"]*)"|'([^']*)'(?=\s*(?:[,;)\]]|$))/g, (_m, a, b) => `\u0001${kept.push(a ?? b) - 1}\u0001`);
  const xs = s.split(/\s*;\s*|,\s+(?:(?:and|or|และ|หรือ)\s+)?|\s+or\s+|\s*หรือ\s*/i), last = xs.length > 1 && xs[xs.length - 1].match(/^(.+?)\s*(?:\band\b|และ)\s*(.+)$/i); if (last) xs.splice(-1, 1, last[1], last[2]);
  return xs.flatMap(x => (side(x, NONE.words).kind === 'number' ? [x] : x.split(','))).map(x => x.trim().replace(/\u0001(\d+)\u0001/g, (_m, i) => kept[+i])).filter(Boolean);
}
/** "Maximum plan", "After sales" are values: a word compares only with a number, a date or a column. */
const justWords = (t: string, o: { rest: string; sign: boolean }, cx: Ctx) => !o.sign && !!o.rest && !/\d/.test(western(o.rest)) && !relDate(o.rest) && side(o.rest, cx.words).kind === 'text' && !asFormula(o.rest, cx.words, cx.dates);
/** Quotes as other programs write them, and the Thai word for today. */
function plainWords(t: string): string {
  const q = t.replace(/[“”„]/g, '"').replace(/^[‘']([^‘’']*)[’']$/, '"$1"'), d = q.replace(/วันนี้$/, 'today'); return d !== q && (d === 'today' || opOf(d)?.rest === 'today') ? d : q;
}
/** The words before a list: "one of: A, B". "In progress" starts a value. */
const LISTED = /^(?:either|in|among|(?:is |any )?one of(?: the following| these)?|any of(?: the following| these)?)(?:\s?:\s*|\s+)(?=\S)/i;
function readText(t: string, cx: Ctx): Read {
  t = plainWords(t); if (/^(?:(?:not|is|=)\s*){5}/i.test(t)) return { cell: `= ${t.slice(0, SHORT)}`, wrong: 'the comparison is not read' };
  if (ANY.test(t)) return { cell: '-', ...(/^(n\/a|not applicable|ไม่ระบุ)$/i.test(t) && { note: `"${t}" is read as any value. If requests send it as a value write it in quotes` }) };
  if (/^(blank|empty|null|is empty|is blank|ว่าง|ไม่มีค่า)$/i.test(t)) return { cell: 'null' };
  if (/^(not (blank|empty|null)|has a value|is not (empty|blank)|มีค่า|ไม่ว่าง)$/i.test(t)) return { cell: '!null' };
  if (OPEN.test(t)) return { cell: `= ${t}`, wrong: 'it says nothing yet' };
  if (/^(true|false)$/i.test(t)) return { cell: `= ${t.toLowerCase()}` };
  if (/^".*"$/.test(t) && !t.slice(1, -1).includes('"')) { const x = t.slice(1, -1); return matchCell(`= ${t}`, x) ? { cell: `= ${t}`, texts: [x] } : textsCell('=', [x]); }
  const within = western(t).match(/^(?:within(?: the)?(?: (?:last|past))?|(?:in )?(?:the )?(?:last|past)) (\d+) (day|week|month|year)s?$|^ภายใน\s*(\d+)\s*(วัน|สัปดาห์|เดือน|ปี)$/i);
  if (within && /week|สัปดาห์/i.test(t)) return { cell: `WITHIN ${7 * Number(within[1] || within[3])} DAY`, note: 'counted back from the day of the decision' };
  if (within) return { cell: `WITHIN ${within[1] || within[3]} ${(within[2] || ({ วัน: 'day', เดือน: 'month', ปี: 'year' } as any)[within[4]]).toUpperCase()}`, note: 'counted back from the day of the decision' };
  const part = t.match(/^(contains|containing|includes|does not contain|starts with|starting with|begins with|มีคำว่า|ขึ้นต้นด้วย)\s*(?<=[\s\u0e00-\u0e7f])(.+)$/i); if (part) return { cell: `${/not/i.test(part[1]) ? '!C TXT' : /start|begin|ขึ้น/i.test(part[1]) ? 'STARTS' : 'C TXT'} ${part[2]}`, note: 'compared with a part of the text, capitals or not' };
  if (isCall(t)) {
    const o = opIn(t, cx), op = o?.op || '=', rest = o ? o.rest : t, f = asFormula(rest, cx.words, cx.dates); if (f) {
      const say = { note: f.note || FORMULA, uses: f.uses }; if (f.wrong) return { cell: `${op} ${rest}`, wrong: f.wrong }; if (f.gives === 'boolean' || (f.gives === 'string' && /^[<>]/.test(op)) || (f.gives === 'date' && op === '!=')) return { cell: `${op} ${rest}`, wrong: `${rest} gives nothing the column can be compared with` };
      return f.gives === 'date' && op === '=' ? { cell: `>= ${f.text}`, upTo: `<= ${f.text}`, ...say } : { cell: `${op} ${f.text}`, ...say };
    }
  }
  const r = openEnd(t, cx) || rangeOf(t, cx); if (r) return r;
  let o = opIn(t, cx); if (o && /^[<>]/.test(o.op) && justWords(t, o, cx)) o = null; const rest = o ? o.rest : t; const op = o?.op || '=';
  if (!rest) return o!.sign ? { cell: '-', wrong: `${t}: the value is missing` } : textsCell('=', [t]);
  if (o && /^(or|to|than)\s|^หรือ/i.test(rest)) return { cell: `${op} ${rest}`, wrong: 'the comparison is not read. Write one such as ">= 5", "5-10" or "A, B"' };
  if (op === '!=') {
    const x = readText(rest.replace(LISTED, '').replace(/\s*(?:[,;]|\b(?:and|or|nor)\b)\s*(?:not\s+|<>\s*|!=\s*|≠\s*)|\s+nor\s+/gi, ', '), cx); if (x.cell === '-' && !x.wrong) return { cell: '-', wrong: `${t} is not read` };
    const n = x.texts?.length === 1 && !x.wrong ? textsCell('!=', x.texts) : turned(x, t);
    return !o!.sign && x.texts && !n.wrong && (!n.note || n.note === A_LIST) && /^not\b/i.test(t) ? { ...n, note: `every value but ${x.texts.map(s => `"${s}"`).join(', ')}. For the value itself write it in quotes` } : n;
  }
  if (/^[<>]/.test(op)) {
    const v = side(rest, cx.words, cx.dates); if (v.kind !== 'text') return { cell: `${op} ${v.v}`, note: v.note, uses: v.uses };
    if (relDate(rest)) return { cell: `${op} ${rest.toLowerCase()}`, ...(!/^today$/i.test(rest) && { note: `the day ${rest}, compared with the day in the data` }) };
    const f = asFormula(rest, cx.words, cx.dates); if (f && !f.wrong) return { cell: `${op} ${f.text}`, note: f.note, uses: f.uses };
    return { cell: `${op} ${rest}`, wrong: f?.wrong || `"${rest}" is not a number, a date or another column` };
  }
  if (o) { const x = readText(rest, cx); if (!x.texts) return x; if (cx.words.has(rest.toLowerCase())) return { ...x, note: x.note || `compared with the text "${rest}", not with the column of that name` }; return x; }
  if (relDate(t)) return { cell: `>= ${t.toLowerCase()}`, upTo: `<= ${t.toLowerCase()}` };
  const v = side(t, cx.words); if (v.kind === 'number' || v.kind === 'date') return { cell: `= ${v.v}`, note: v.note };
  // a list: "A, B", "A; B", one per line; a number with thousands is one number
  const inside = /^In \p{Ll}/u.test(t) ? t : t.replace(LISTED, ''), listed = inside.replace(/^[[({]([^]*)[\])}]$/, (all, x) => (/[,;]/.test(x) ? x.trim() : all)); const or = /\sor\s|หรือ/i.test(listed);
  if ((/[,;]/.test(listed) || or) && !NUM.test(western(listed))) {
    const xs = itemsOf(listed).map(x => { const v = side(x, cx.words); return /^(true|false)$/i.test(x) ? x.toLowerCase() : v.kind === 'number' || v.kind === 'date' ? v.v : x; });
    const odd = xs.find(x => opOf(x)?.sign || rangeOf(x, cx) || openEnd(x, cx) || /^(blank|empty|null|ว่าง|any|\*)$/i.test(x)); const l = textsCell('=', xs, or || /\band\b|และ/i.test(listed.slice(listed.search(/[,;][^,;]*$/))) ? `read as one of: ${xs.join(', ')}` : xs.some(x => x.split(' ').length > 6) ? `read as ${xs.length} values, one after each comma` : /^in \p{Ll}/u.test(t) ? `read as one of: ${xs.join(', ')}` : A_LIST); return odd ? { ...l, wrong: `"${odd}" is ${/^[\p{L}*]+$/u.test(odd) ? 'no value like the others' : 'a comparison among values'}. Give it its own line` } : MIXED.test(western(t)) ? { ...l, wrong: 'the number is not read. Write all its digits' } : /^\d+(,\d+)*,\d{3}$/.test(t) ? { ...l, note: `read as ${xs.length} values, one after each comma` } : l;
  }
  const f = asFormula(t, cx.words, cx.dates); if (f && !f.wrong) return { cell: `= ${f.text}`, note: f.note || FORMULA, uses: f.uses };
  const col = cx.words.get(t.toLowerCase()); return textsCell('=', [t], col && `compared with the text "${t}", not with the column of that name`);
}
/** The lines of a cell: each is one value, unless they carry on a comparison. */
function oneLine(c: string): { t: string; lines: boolean } {
  const xs = c.split(/\r?\n/).map(x => x.replace(/^\s*[•·▪]\s*|^\s*-\s+(?=\D)/, '').replace(/[,;]\s*$/, '').trim()).filter(Boolean); if (xs.length < 2) return { t: text(xs[0] ?? c), lines: false };
  const join = xs.slice(1).some(x => /^(and|or|but|และ|หรือ|แต่|to|ถึง)(\s|$)/i.test(x) || /^[-–]/.test(x)) || xs.some(x => /(\b(and|or|but|to)|และ|หรือ|แต่|ถึง|[-–])$/i.test(x)) ? ' ' : xs.every(x => opOf(x)?.sign) ? ' and ' : ', ';
  return { t: text(xs.join(join)), lines: join === ', ' };
}
/** The condition in a cell, in the language of decision tables. `wrong`: it cannot be read, so the line would never apply as meant. */
export function readCondition(c: Cell, words: Words = new Map(), numeric = false, dates = NO_DATES): Read {
  if (typeof c === 'number' || typeof c === 'boolean') return { cell: `= ${c}` };
  if (c && typeof c === 'object') {
    if ('date' in c) return { cell: `= ${c.date}`, ...(c.time && { note: `the time ${c.time} is left out: it matches the whole day` }), ...((numeric || c.short) && { wrong: `Excel turned this cell into the date ${c.date}. Type it in the workbook as text, such as "1 to 5"` }) };
    if (c.value === null) return { cell: '-', wrong: lost(c.formula) }; const at = String(c.value).match(/^(\d{4}-\d\d-\d\d)(?: (\d\d:\d\d:\d\d))?$/), r = readCondition(at ? { date: at[1], time: at[2] } : typeof c.value === 'string' ? c.value.trim() : c.value, words, numeric, dates);
    return { ...r, note: `the value of a formula, which is not worked out again${r.note && r.note !== A_LIST ? `; ${r.note}` : ''}` };
  }
  const { t, lines } = oneLine(c || ''); const cx = { words, dates }; const r = readText(t, cx), w = western(t);
  // other digits and dashes count in numbers; a text keeps its own
  if (w !== t && (r.texts || r.wrong)) { const x = readText(w, cx); if (!x.texts && !x.wrong) return x; }
  return lines && r.texts && r.note === A_LIST ? { ...r, note: 'each line of the cell is one value' } : r;
}
type Finder = { path: string; re: RegExp }[];
const finders = new WeakMap<Words, { n: number; list: Finder }>();
/** The names of the columns, longest first, as they may stand in a formula. */
function finderOf(words: Words): Finder {
  const had = finders.get(words); if (had && had.n === words.size) return had.list;
  const list = [...words].sort((a, b) => b[0].length - a[0].length).map(([w, path]) => ({ path, re: new RegExp(`(?<![\\p{L}\\p{N}_.])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{M}\\p{N}_])`, 'giu') })); finders.set(words, { n: words.size, list }); return list;
}
/** Does the formula language give a number for it? Tried once for each form: which numbers stand in it makes no difference. */
const tried = new Map<string, boolean>();
function workable(f: string, uses: string[]): boolean {
  if (/\/\s*0+(\.0*)?(?![\d.])/.test(f)) return false; const form = f.replace(/(?<![\p{L}\p{M}\p{N}_.])\d+(\.\d+)?(?![\p{L}\p{M}\p{N}_.])/gu, '3'); const had = tried.get(form); if (had !== undefined) return had;
  const v = resultValue(form, uses.reduce((o, u, i) => setPath(o, u, 7 + 4 * i), {})), ok = typeof v === 'number' && isFinite(v); if (tried.size > 5000) tried.clear(); tried.set(form, ok); return ok;
}
type Formula = { text: string; uses: string[]; gives: 'number' | 'string' | 'boolean' | 'date'; note?: string; wrong?: string };
const percents = (s: string) => s.replace(/(\d+(?:\.\d+)?)\s*%/g, (_m, n) => String(Number((Number(n) / 100).toPrecision(12))));
const signs = (s: string) => percents(s.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-')).replace(/(\d)\s*(?:of|times|เท่าของ|เท่า|ของ)\s*(?=[\p{L}\p{M}])/giu, '$1 * ');
/** "Income * 0.8", "5 x Income - Debt", "40% of Income", "MIN(Income * 5, 50000)" with the names of columns: the same with their data paths; null when it is no formula. */
function asFormula(s: string, words: Words, dates = NO_DATES): Formula | null {
  if (isCall(s)) return withCalls(s, words, dates);
  if (s.length > 200 || !/[*/+x×÷\-−]|\bof\b|times|เท่า|ของ/i.test(s)) return null;
  let out = signs(s.replace(/(?<![\d,.])\d{1,3}(?:,\d{3})+(?![\d,])/g, n => n.replace(/,/g, ''))); let left = out; const uses: string[] = [];
  // a name that was found stands aside, so a shorter one is not looked for inside it
  for (const { path, re } of finderOf(words)) { re.lastIndex = 0; if (!re.test(left)) continue; re.lastIndex = 0; const mark = `\u0001${uses.push(path) - 1}\u0002`; out = out.replace(re, mark); left = left.replace(re, ' '); }
  left = left.replace(/(?<=[\d\s)])x(?=[\d\s(])/gi, '*'); if (!uses.length || !/[*/+-]/.test(left) || /[^\d\s.*/+()-]/.test(left)) return null;
  const f = out.replace(/(?<=[\d\s)\u0002])x(?=[\d\s(\u0001])/gi, '*').replace(/\u0001(\d+)\u0002/g, (_m, i) => uses[+i]); const day = uses.find(u => dates.has(u)); if (day) return { text: f, uses, gives: 'number', wrong: `${s}: a day (${day}) cannot be worked out with. Compare two days, or give the number of days its own column` };
  const share = s.match(/[+\-−]\s*(\d+(?:\.\d+)?\s*%)(?!\s*(?:[*×x]|of\b|ของ))/i); return { text: f, uses, gives: 'number', ...(share && { note: `${share[1]} is the number ${percents(share[1])} here, not a share of the column. For that write "Income * 1.05"` }), ...(!workable(f, uses) && { wrong: `${s} cannot be worked out` }) };
}
// ---- functions in a cell: MIN(Income * 5, 50000)
const KNOWN = new Set([...Object.keys(DATE_FUNCS).filter(k => k[0] !== '_'), 'IF', 'MIN', 'MAX', 'ROUND', 'SUM', 'AND', 'OR']);
const UNKNOWN = /^(ABS|INT|MOD|POWER|SQRT|SIGN|ROUNDUP|ROUNDDOWN|MROUND|CEILING|FLOOR|TRUNC|AVERAGE|MEDIAN|COUNT[A-Z]*|SUMIFS?|SUMPRODUCT|[VHX]?LOOKUP|INDEX|MATCH|OFFSET|INDIRECT|IFS|IFERROR|IFNA|SWITCH|CHOOSE|NOT|IS[A-Z]+|CONCAT|CONCATENATE|TEXTJOIN|SUBSTITUTE|FIND|SEARCH|VALUE|PROPER|YEAR|MONTH|DAY|NOW|WEEKDAY|DATEDIF|EDATE|EOMONTH|YEARFRAC|NETWORKDAYS|PMT|IPMT|PPMT|NPER|FV|PV|NPV|IRR)$/;
const CALL = /(?<![\p{L}\p{M}\p{N}_.])(?:([A-Za-z][A-Za-z_]*)|([A-Z][A-Z\d_.]+) )\(/gu;
const callsIn = (s: string) => [...s.replace(/"[^"]*"/g, '""').matchAll(CALL)].map(m => m[1] || m[2]);
/** A function the table engine knows, or a name in capitals with values in brackets, as VLOOKUP(Grade, Rates, 2). */
const isCall = (s: string): boolean => (s.length > 1000 ? isCall(s.slice(0, 40)) : /[A-Za-z] ?\(/.test(s) && callsIn(s).some(f => KNOWN.has(f.toUpperCase()) || UNKNOWN.test(f) || (/^[A-Z][A-Z\d_.]+$/.test(f) && s.includes(`${f}(`) && /\([^)]*[,;*<>=:][^]*\)/.test(s))));
/** How many values a function takes, and what it gives: n a number, t a text, b yes or no, d a day; others take what they are given. */
const TAKES: Record<string, [number, number, string]> = { IF: [3, 3, ''], MIN: [1, 99, 'n'], MAX: [1, 99, 'n'], SUM: [1, 99, 'n'], ROUND: [1, 2, 'n'], DAYS: [1, 2, 'n'], MONTHS: [1, 2, 'n'], YEARS: [1, 2, 'n'], DATE: [1, 1, 'd'], TODAY: [0, 0, 'd'], ADD_DAYS: [2, 2, 'd'], AND: [1, 99, 'b'], OR: [1, 99, 'b'], LEN: [1, 1, 'n'], LEFT: [1, 2, 't'], RIGHT: [1, 2, 't'], MID: [2, 3, 't'], UPPER: [1, 1, 't'], LOWER: [1, 1, 't'], TRIM: [1, 1, 't'], TEXT: [1, 1, 't'], CONTAINS: [2, 2, 'b'], STARTSWITH: [2, 2, 'b'], ENDSWITH: [2, 2, 'b'] };
/** What a formula gives, worked out on kinds alone (c: a column, r: a column of days, as it came in); '' when the engine would take a value for something else, such as a day for a number. */
function kindOf(form: string, fns: string[]): string {
  let bad = false; const no = () => { bad = true; return 'n'; };
  const plainly = (x: string): string => {
    const two = x.split(/<=|>=|<>|<|>|=/); if (two.length > 2) return no();
    if (two.length === 2) { const [a, b] = two.map(plainly); return a === 'r' || b === 'r' || (a === 'd') !== (b === 'd') || (a === 'd' && !/[<>]/.test(x.replace('<>', '='))) || (a === 'n' && b === 't') || (a === 't' && b === 'n') ? no() : 'b'; }
    const t = x.trim(); if (/^[a-z]$/.test(t)) return t; return /^[-+]?\s*[nc](\s*[*/+-]\s*-?\s*[nc])*$/.test(t) ? 'n' : no();
  };
  for (let n = 0, was = ''; form !== was && n < 60; n++) {
    was = form; form = form.replace(/(?:\u0005(\d+)\u0006)?\s*\(([^()]*)\)/, (_m, f, inner) => {
      if (f === undefined) return ` ${plainly(inner)} `;
      const name = fns[+f], as = inner.trim() ? inner.split(',').map(plainly) : [], [least, most, gives] = TAKES[name] || [0, 99, 'c']; if (as.length < least || as.length > most) return no();
      if (/^(MIN|MAX|SUM|ROUND)$/.test(name) && as.some((k: string) => /[drtb]/.test(k))) return no(); if (/^(DAYS|MONTHS|YEARS|DATE)$/.test(name) && as.some((k: string) => /[nb]/.test(k))) return no(); if (/^(AND|OR)$/.test(name) && as.some((k: string) => /[dtrn]/.test(k))) return no(); if (name === 'ADD_DAYS' && (/[nb]/.test(as[0]) || /[drtb]/.test(as[1]))) return no();
      if (name === 'IF') { if (/[dtr]/.test(as[0])) return no(); return ` ${as[1] === as[2] ? as[1] : 'c'} `; } return ` ${gives} `;
    });
  }
  const k = plainly(form); return bad ? '' : k;
}
function withCalls(s: string, words: Words, dates: Set<string>): Formula {
  const no = (wrong: string): Formula => ({ text: s, uses: [], gives: 'number', wrong }); if (s.length > 1000) return no('the formula is too long');
  const odd = callsIn(s).find(f => !KNOWN.has(f.toUpperCase())); if (odd) return no(`${odd} is not a function that can be worked out here`);
  const texts: string[] = [], fns: string[] = [], uses: string[] = []; const keep = (x: string) => `\u0003${texts.push(JSON.stringify(x)) - 1}\u0004`;
  let t = s.replace(/[“”]/g, '"').replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => keep(a ?? b)); if (!t.includes(',')) t = t.replace(/;/g, ',');
  if (/(?<![\d.])\d{1,3},\d{3}(?!\d)/.test(t)) return no('it cannot be told whether a comma parts two values or the thousands. Write numbers without a comma, and a space after each value');
  t = t.replace(/\bDATE\(\s*(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})\s*\)/gi, (m, y, mo, d) => { const x = dateOf(`${y}-${mo}-${d}`); return x ? `DATE(${keep(x)})` : m; });
  t = signs(t).replace(CALL, (_m, a, b) => `\u0005${fns.push((a || b).toUpperCase()) - 1}\u0006(`);
  for (const { path, re } of finderOf(words)) { re.lastIndex = 0; if (!re.test(t)) continue; re.lastIndex = 0; const mark = `\u0001${uses.push(path) - 1}\u0002`; t = t.replace(re, mark); }
  t = t.replace(/(?<=[\d\s)\u0002])x(?=[\d\s(\u0001\u0005])/gi, '*').replace(/(?<![\p{L}_])(true|false)(?![\p{L}_])/giu, x => x.toLowerCase());
  const left = t.replace(/[\u0001\u0003\u0005]\d+[\u0002\u0004\u0006]/g, ' '), name = left.replace(/\b(true|false)\b/g, ' ').match(/[\p{L}_][\p{L}\p{M}\p{N}_.]*/u)?.[0]; if (name) return no(`"${name}" is not the name of a column. A text stands in quotes`);
  if (/[^\d\s.*/+(),<>=a-z-]|=[<>=]|[<>]\s*[<>=]?\s*[<>]\s*[<>=]/.test(left)) return no(`${s} cannot be worked out`);
  const kind = kindOf(t.replace(/\u0001(\d+)\u0002/g, (_m, i) => (dates.has(uses[+i]) ? 'r' : 'c')).replace(/\u0003\d+\u0004/g, 't').replace(/(?<!\u0005)(?<![\d.])\d+(\.\d+)?(?!\d*\u0006)/g, 'n').replace(/\b(true|false)\b/g, 'b'), fns); if (!kind) return no(`${s} cannot be worked out: one of its values is not of the kind that is needed there`);
  const f = t.replace(/\u0001(\d+)\u0002/g, (_m, i) => uses[+i]).replace(/\u0003(\d+)\u0004/g, (_m, i) => texts[+i]).replace(/\u0005(\d+)\u0006/g, (_m, i) => fns[+i]);
  const v = resultValue(f, uses.reduce((o, u, i) => setPath(o, u, dates.has(u) ? `2025-01-${10 + (i % 20)}` : 7 + 4 * i), {})); if (v === null || v === undefined || v === f || (typeof v === 'number' && !isFinite(v)) || /\/\s*0+(\.0*)?(?![\d.])/.test(f)) return no(`${s} cannot be worked out`);
  const pair = /\b(DAYS|MONTHS|YEARS)\([^()]*,/.exec(f); return { text: f, uses, gives: kind === 'n' ? 'number' : kind === 'd' || kind === 'r' ? 'date' : kind === 'b' ? 'boolean' : kind === 't' ? 'string' : v instanceof Date ? 'date' : (typeof v as any), ...(pair && { note: `${pair[1]} counts from the first day to the second` }) };
}
/** A formula with a mark in the place of each column and each function. */
function marked(s: string, words: Words): { t: string; uses: string[]; fns: string[] } {
  const uses: string[] = [], fns: string[] = []; let t = s.replace(/"[^"]*"/g, '""').replace(CALL, (_m, a, b) => `\u0005${fns.push((a || b).toUpperCase()) - 1}\u0006(`);
  for (const { path, re } of finderOf(words)) t = t.replace(re, () => `\u0001${uses.push(path) - 1}\u0002`); return { t, uses, fns };
}
/** The columns a formula asks the days of: YEARS(Joined) says that Joined holds days, whatever its title. */
function daysIn(s: string, words: Words): string[] {
  if (s.length > 1000) return []; const { t, uses, fns } = marked(s, words);
  const found = (re: RegExp, is: RegExp) => [...t.matchAll(re)].filter(m => is.test(fns[+m[1]])).map(m => uses[+m[2]]);
  return [...found(/\u0005(\d+)\u0006\(\s*\u0001(\d+)\u0002\s*(?=[,;)])/g, /^(DAYS|MONTHS|YEARS|DATE|ADD_DAYS)$/), ...found(/\u0005(\d+)\u0006\((?:[^(),;]|\([^()]*\))*[,;]\s*\u0001(\d+)\u0002\s*(?=\))/g, /^(DAYS|MONTHS|YEARS)$/)];
}
/** What a formula says of its columns. numbers: those that are multiplied or divided. alone: those that are only added or taken away.
 *  gives: a number for sure, or nothing: "Due + 30" is a day when Due is one.
 *  apart: two columns whose titles say days, taken from each other in a bracket. "(Paid date - Due date) * 10" multiplies the days between them, which says nothing of the two. */
type Sums = { numbers: string[]; alone: string[]; apart: [string, string][]; gives: 'number' | '' };
function sumsIn(s: string, words: Words, dayTitled: Set<string>): Sums {
  const { t: raw, uses } = marked(signs(s), words), sets = uses.map(u => [u]), numbers = new Set<string>(), apart: [string, string][] = [];
  const between = (inner: string): boolean => {
    const m = inner.match(/^\s*\u0001(\d+)\u0002\s*-\s*\u0001(\d+)\u0002\s*(?:[+-]\s*\d+(?:\.\d+)?\s*)?$/), two = m ? [...sets[+m[1]], ...sets[+m[2]]] : []; if (two.length !== 2 || !two.every(u => dayTitled.has(u))) return false;
    apart.push([two[0], two[1]]); return true;
  };
  let t = raw.replace(/(?<=[\d\s)\u0002])x(?=[\d\s(\u0001\u0005])/gi, '*');
  for (let was = ''; was !== t;) {
    for (const m of t.matchAll(/[*/]\s*-?\s*\u0001(\d+)\u0002|\u0001(\d+)\u0002(?=\s*[*/])/g)) for (const u of sets[+(m[1] ?? m[2])]) numbers.add(u);
    was = t; t = t.replace(/(\u0005\d+\u0006)?\s*\(([^()]*)\)/, (_m, call, inner) => ` \u0001${sets.push(call || between(inner) ? [] : [...inner.matchAll(/\u0001(\d+)\u0002/g)].flatMap(m => sets[+m[1]])) - 1}\u0002 `);
  }
  const terms = [...t.matchAll(/(^|[+-])([^+-]+)/g)].map(m => ({ less: m[1] === '-', cols: sets[+(m[2].match(/^\s*\u0001(\d+)\u0002\s*$/)?.[1] ?? -1)]?.filter(u => !numbers.has(u)) || [] })), bare = terms.filter(x => x.cols.length);
  // what is taken from a number is a number, and so is what lies between two columns
  if (terms.length && !terms[0].cols.length && bare.every(x => x.less)) { bare.forEach(x => x.cols.forEach(u => numbers.add(u))); return { numbers: [...numbers], alone: [], apart, gives: 'number' }; }
  return { numbers: [...numbers], alone: bare.flatMap(x => x.cols), apart, gives: !bare.length || (terms[0]?.cols.length && bare.slice(1).some(x => x.less)) ? 'number' : '' };
}
/** What a cell with the names of columns in it says of them, and of its own column. beside: columns it holds the same kind of value as. apart: two columns that hold the same kind as each other. */
type Tells = { own: 'day' | 'number' | ''; days: string[]; numbers: string[]; beside: string[]; alike: string[]; apart: [string, string][] };
function tellsOf(c: Cell, words: Words, asks: boolean, dayTitled: Set<string>): Tells | null {
  const v = c && typeof c === 'object' && 'formula' in c ? c.value : c; if (typeof v !== 'string') return null; const { t } = oneLine(v); if (t.length > 1000) return null;
  const low = t.toLowerCase(); let named = false; for (const w of words.keys()) if (low.includes(w)) { named = true; break; } if (!named) return null;
  const out: Tells = { own: '', days: isCall(t) ? daysIn(t, words) : [], numbers: [], beside: [], alike: [], apart: [] };
  const heed = (s: string) => { const x = sumsIn(s, words, dayTitled); out.numbers.push(...x.numbers); out.apart.push(...x.apart); return x; };
  const sum = (s: string) => { const x = heed(s); if (x.gives) { out.own = x.gives; out.alike.push(...x.alone); } else out.beside.push(...x.alone); };
  if (!asks) { const s = t.replace(/^=\s*/, ''), f = asFormula(s, words); if (f && !f.wrong && isCall(s)) heed(s); else if (f && !f.wrong) sum(s); return out; }
  const r = readCondition(t, words); if (isCall(t)) { heed(t); return out; } if (r.wrong || !r.uses?.length) return out;
  for (const half of [r.cell, r.upTo || '']) {
    const arg = half.replace(/^(?:[<>]=?|!?=)\s*/, ''), col = r.uses.find(u => arg === u || arg === `(${u})`); if (col) out.beside.push(col); else if (NUM.test(arg)) out.own = 'number'; else if (ISO.test(arg) || relDate(arg)) out.own = 'day'; else if (arg) sum(arg);
  }
  return out;
}
/** Does a column hold days? Its cells anywhere in the workbook say so, then what a formula does with it, then the columns it is compared with,
 *  and last a title that plainly says it. What only a title decided is named where it counts (`undecided`). */
type Seen = { titles: Set<string>; says: Record<Says, number>; days: number; numbers: number };
function holdsOf(columns: Map<string, Seen>, pairs: [string, string][]): Map<string, Holds> {
  const out = new Map<string, Holds>(), next = new Map<string, Set<string>>(); for (const [a, b] of pairs) if (a !== b) for (const [x, y] of [[a, b], [b, a]]) next.set(x, (next.get(x) || new Set<string>()).add(y));
  const spread = (from: string[]) => { for (const p of from) for (const q of next.get(p) || []) if (!out.has(q)) { out.set(q, out.get(p)!); from.push(q); } };
  const first: string[] = [], put = (p: string, h: Holds) => { out.set(p, h); first.push(p); };
  for (const [p, { says, days, numbers }] of columns) {
    if (says.day || says.number) put(p, { kind: says.day > says.number ? 'day' : 'number', by: 'cells' }); else if (numbers || days) put(p, { kind: numbers ? 'number' : 'day', by: 'cells' });
  }
  spread(first); const titled: string[] = [];
  for (const [p, { titles, says }] of columns) if (!out.has(p)) { const title = [...titles].find(t => dayTitle(t, says.year > 0)); if (title) { out.set(p, { kind: 'day', by: 'title', title }); titled.push(p); } }
  spread(titled); return out;
}
/** A comparison of columns whose kind no cell says is named, and one of a day with a number is refused. */
function undecided(r: Read, c: Cell, cx: Ctx, col: { term: string; path: string }): Read {
  const holds = cx.holds; if (!holds) return r; if (r.wrong) return { ...r, wrong: r.wrong + because(c, cx) }; if (!r.uses?.length || r.texts || isCall(text(c))) return r;
  const own = holds.get(col.path), beside = r.uses.find(u => [r.cell, r.upTo || ''].some(x => x.replace(/^(?:[<>]=?|!?=)\s*/, '') === named(u, cx.dates))), other = beside === undefined ? undefined : holds.get(beside);
  if (own && other && own.kind !== other.kind) return { ...r, wrong: `it compares ${own.kind === 'day' ? 'days with numbers' : 'numbers with days'}: the cells of "${col.term}" and of the column it names say so` };
  const open = [col.path, ...r.uses].map(p => holds.get(p)).filter(h => h?.by !== 'cells'); if (!open.length) return r; const day = open.find(h => h?.title);
  return also(r, day ? `compared as days because of the title "${day.title}", since no cell says it. If it holds something else, give it another title` : 'compared as numbers, since no cell says what these columns hold. If they hold days, give them titles that say so, such as "Paid date" or "วันที่ชำระ"');
}
/** Why a day stands in a calculation that is refused: only its title said so. */
function because(c: Cell, cx: Ctx): string {
  const t = c && typeof c === 'object' && 'value' in c ? c.value : c; if (typeof t !== 'string' || !cx.holds) return ''; const day = finderOf(cx.words).map(({ path, re }) => { const h = cx.holds!.get(path); re.lastIndex = 0; return h?.title && re.test(t) ? h.title : ''; }).find(Boolean);
  return day ? `. "${day}" is taken for a day because of its title, since no cell says it` : '';
}
/** "Income * Rate" where only Rate is a column: a sum somebody meant, and the name that is missing for it. */
function missing(t: string, words: Words): string | undefined {
  if (t.length > 200) return undefined; const parts = t.split(/\s*[*+×÷/]\s*|\s+[-−x]\s+/i).map(x => x.replace(/^[(\s]+|[)\s]+$/g, '')); if (parts.length < 2 || parts.some(x => !x)) return undefined;
  const known = (x: string) => words.has(x.toLowerCase()) || NUM.test(x) || /^\d+(\.\d+)?%$/.test(x); return parts.some(known) ? parts.find(x => !known(x)) : undefined;
}
/** What a line gives in a result cell. */
export function readResult(c: Cell, words: Words = new Map(), dates = NO_DATES): { value: any; note?: string; wrong?: string; uses?: string[]; /** what a formula gives */ gives?: string } {
  if (c === null || c === undefined) return { value: null };
  if (typeof c === 'object') { if ('date' in c) return { value: c.date, ...(c.time && { note: `the time ${c.time} is left out` }), ...(c.short && { wrong: `Excel turned this cell into the date ${c.date}. Type it in the workbook as text` }) }; return c.value === null ? { value: null, wrong: lost(c.formula) } : { ...readResult(c.value, words, dates), note: `the value of the formula ${c.formula}, which is not worked out again` }; }
  if (typeof c !== 'string') return { value: c };
  const t = c.trim().replace(/^“([^“”"]*)”$/, '"$1"'); if (/^[-–—]*$/.test(t)) return { value: null };
  if (/^(true|false)$/i.test(t)) return { value: /^true$/i.test(t) };
  const on = t.match(/^=?\s*DATE\(\s*(\d{4})\s*,\s*(\d{1,2})\s*,\s*(\d{1,2})\s*\)$/i), fixed = on && dateOf(`${on[1]}-${on[2]}-${on[3]}`); if (fixed) return { value: fixed };
  // "if Income > 5000 then 3 else 1" is IF(Income > 5000, 3, 1); a sentence that starts with "If" is not
  const when = t.length < 500 && t.replace(/\s+/g, ' ').match(/^if\s+(.+?)\s+then\s+(.+?)\s+else\s+(.+)$/i), said = when && !/\bif\b/i.test(t.slice(2)) ? asFormula(`IF(${when.slice(1).join(', ')})`, words, dates) : null; if (said && !said.wrong) return { value: said.text, uses: said.uses, gives: said.gives, note: said.note || FORMULA };
  const f = asFormula(t.replace(/^=\s*/, ''), words, dates); if (f) return f.wrong ? { value: asText(t, words) ?? null, wrong: f.wrong } : { value: f.text, uses: f.uses, gives: f.gives, note: f.note || FORMULA };
  if (/^=/.test(t)) return { value: asText(t, words) ?? null, wrong: `${t} is not read` };
  const v = side(t, words); if (v.kind === 'number' && !/^0\d/.test(v.v)) return { value: Number(v.v), note: v.note }; if (v.kind === 'date') return { value: v.v };
  const kept = asText(t, words); if (kept === null) return { value: null, wrong: 'a text with both kinds of quotes cannot be given. Use one kind' };
  const lacks = missing(t, words); if (lacks) return { value: kept, note: `kept as the text "${t}": "${lacks}" is not the name of a column, so it cannot be worked out` };
  const sums = /[\d*×÷^&=<>+]/.test(t) && !/^"[^"]*"$|^'[^']*'$/.test(t) && finderOf(words).some(({ re }) => { re.lastIndex = 0; return re.test(t); });
  const odd = when || sums || misread(t) || /^(today|now|null|blank|empty|ว่าง|วันนี้)$/i.test(t) || (/^[\d\s.,+*/()-]+$/.test(western(t)) && !/^0\d+$/.test(t) && !NUM.test(t));
  return { value: kept, ...(OPEN.test(t) ? { wrong: 'it says nothing yet' } : odd ? { note: `kept as the text "${t}"` } : v.kind === 'word' && { note: `the text "${t}", not the value of the column of that name` }) };
}
/** A text that holds the name of a column or a sign of arithmetic would be worked out: quotes keep it a text. */
function asText(t: string, words: Words): string | null {
  if (/^"[^"]*"$|^'[^']*'$/.test(t)) return t; const low = t.toLowerCase();
  const plainly = !/[*/+×÷()−^]|\s-\s|^[A-Z_]+\(|^if\b/i.test(t) && ![...words].some(([w, p]) => low.includes(w) || t.includes(p)); if (plainly) return t;
  return !t.includes('"') ? `"${t}"` : !t.includes("'") ? `'${t}'` : null;
}
const unquoted = (v: any) => (typeof v === 'string' ? v.replace(/^"([^"]*)"$|^'([^']*)'$/, '$1$2') : v);

// ---- the tables in a sheet
const IFS = /^(if|when|and|และ|conditions?|inputs?|criteria|given|เงื่อนไข|ถ้า|ข้อมูลเข้า)$/i, THENS = /^(then|actions?|results?|outputs?|decisions?|conclusions?|expected( results?| answers?)?|ผล|ผลลัพธ์|ผลลัพท์|แล้ว|ข้อมูลออก)$/i;
/** Words nobody uses as the name of a column: above a table they are a heading. "Criteria" and "Result" may be either. */
const HEADING = /^(if|when|then|given|ถ้า|แล้ว|ข้อมูลเข้า|ข้อมูลออก)$/i;
const AS_THEN = /^(?:=>|->|→|⇒|then\s*[:\-]|results?\s*[:\-]|outputs?\s*[:\-]|out\s*[:\-]|action\s*[:\-])\s*(.+)$|^(.+?)\s*\((?:result|output|out|action|ผลลัพธ์)\)$/i, AS_IF = /^(?:if|when|input|in|condition)\s*[:\-]\s*(.+)$|^(.+?)\s*\((?:input|condition|เงื่อนไข)\)$/i;
const NOTES = /^(no\.?|#|id|rule|line|row|(rule|line|row)[ _-]?(id|no\.?|name|number|#)|seq\.?|sequence|ลำดับ(ที่)?|ข้อ(ที่)?|remarks?|notes?|comments?|descriptions?|explanation|reference|หมายเหตุ|คำอธิบาย|อ้างอิง)$/i;
/** "Line", "Rule" and "ID" alone may be a result (a credit line): they number the rows only as the first column. */
const AMBIGUOUS = /^(id|rule|line|row)$/i;
const NUMBERING = /^(no\.?|#|id|rule|line|row|(rule|line|row)[ _-]?(id|no\.?|name|number|#)|seq\.?|sequence|ลำดับ(ที่)?|ข้อ(ที่)?)$/i;
const OUTCOME = /^(final |credit |system )?(decision|outcome|result|recommendation|approval)( result| outcome| status| code)?$|^ผล(การ)?(พิจารณา|อนุมัติ|ตัดสิน)/i;
const HIT = /^hit ?policy\s*[:=]?\s*(.*)$/i, POLICY: Record<string, string> = { U: 'FIRST', UNIQUE: 'FIRST', F: 'FIRST', FIRST: 'FIRST', A: 'FIRST', ANY: 'FIRST', C: 'COLLECT', COLLECT: 'COLLECT', ALL: 'COLLECT', 'RULE ORDER': 'COLLECT', R: 'COLLECT' };
const CASES = /test ?cases?|^tests?$|^cases?$|กรณีทดสอบ/i, EXPECTED = /^(?:expected|expect|คาดหวัง|ผลที่คาด(?:หวัง)?)[\s:_.-]+(.+)$|^exp[:._]\s*(?!date)(.+)$/i, CASE_NAME = /^(case|name|test|scenario|กรณี|ชื่อ)([ _-]?(id|no\.?|name))?$/i;
const expectedOf = (h: string) => h.match(EXPECTED)?.slice(1).find(Boolean) || '';
type Row = { at: number; cells: Cell[] };
/** col: the first column of the table. gap: an empty column stands between its columns. */
type Block = { title: string; at: number; col: number; gap: boolean; hit?: string; group?: string[]; head: string[]; body: Row[] };
type Left = { at: number; text: string; why?: string };
const said = (c: Cell | undefined) => shown(c ?? null) !== '';
const filled = (r: Cell[]) => r.filter(said).length;
const textsOf = (r: Row) => r.cells.map(shown).filter(Boolean);
const byBlankRow = (rows: Row[]) => rows.reduce((a, r) => { if (!filled(r.cells)) a.push([]); else a[a.length - 1].push(r); return a; }, [[]] as Row[][]).filter(p => p.length);

const NONE: Ctx = { words: new Map(), dates: NO_DATES };
/** A cell that asks: a comparison, a range or "any". */
const conditional = (c: Cell | undefined) => { if (typeof c !== 'string') return false; const { t } = oneLine(c); if (/^(-|\*|any)$/i.test(t)) return true; const o = opOf(t); return !!o && o.op !== '=' && (o.sign || /\d/.test(t)) || (/\d/.test(t) && /^(BTW|[<>])/.test(readText(t, NONE).cell)); };
/** A row that may hold names of columns: texts only, none of them a number, a comparison or "Else". */
const titles = (r: Row | undefined) => !!r && r.cells.filter(said).every(c => typeof c === 'string' && !conditional(c) && !ELSE.test(text(c)) && side(c, NONE.words).kind === 'text' && !/^(true|false)$/i.test(c));
/** IF and THEN above the columns. A letter in the corner is the hit policy, as in DMN. */
function headings(r: Row | undefined): { group: string[]; hit: string } | null {
  const k = r ? r.cells.findIndex(said) : -1; if (k < 0) return null; const first = text(r!.cells[k]), hit = /^([UFACRPO]|C[+<>#])$/i.test(first) ? first : ''; if (!hit && !IFS.test(first) && !THENS.test(first)) return null;
  const g = r!.cells.map(text); if (hit) g[k] = '';
  return g.some(x => THENS.test(x)) && g.every(x => !x || IFS.test(x) || THENS.test(x)) ? { group: g, hit } : null;
}
const bothSides = (r: Row) => { const g = headings(r)?.group; return !!g && g.some(x => HEADING.test(x)) && g.some(x => IFS.test(x)); };

/** Tables beside each other, with an empty column between them, are read one by one. A single value off to the side is a remark. */
function apart(part: Row[], left: Left[]): { rows: Row[]; gap: boolean }[] {
  const used = new Set(part.flatMap(r => r.cells.flatMap((c, i) => (said(c) ? [i] : [])))); const runs: number[][] = [];
  for (const i of [...used].sort((a, b) => a - b)) { const last = runs[runs.length - 1]; if (last && last[last.length - 1] === i - 1) last.push(i); else runs.push([i]); }
  if (runs.length < 2) return [{ rows: part, gap: false }];
  const pieces = runs.map(cols => part.map(r => ({ at: r.at, cells: r.cells.map((c, i) => (cols.includes(i) ? c : null)) })));
  const count = pieces.map(p => p.reduce((n, r) => n + filled(r.cells), 0)); if (count.every(n => n < 2) || part.length < 2) return [{ rows: part, gap: false }];
  const big = pieces.filter((p, k) => { if (count[k] > 1) return true; for (const r of p) if (filled(r.cells)) left.push({ at: r.at, text: textsOf(r).join(' | ') }); return false; });
  const whole = () => [{ rows: part.map((r, k) => ({ at: r.at, cells: r.cells.map((_, i) => big.map(p => p[k].cells[i] ?? null).find(c => c !== null) ?? null) })), gap: big.length > 1 }]; if (big.length < 2) return whole();
  const own = big.map(p => p.some(bothSides)), any = part.some(r => headings(r)); const lines = big.map(p => p.map(r => (filled(r.cells) ? 1 : 0)).join('')), wide = big.every(p => p.some(r => filled(r.cells) > 1));
  const heads = big.map(p => new Set(p.filter(r => titles(r)).slice(0, 2).flatMap(r => textsOf(r).map(x => x.toLowerCase())))); const share = heads.some((h, i) => heads.some((o, j) => j > i && [...h].some(x => o.has(x))));
  const alone = big.filter(p => filled(p[0].cells) === 1 && p.length > 2 && filled(p[1].cells) > 1).length > 1;
  return own.every(Boolean) || (!any && wide && (share || alone || new Set(lines).size > 1)) ? big.map(rows => ({ rows, gap: false })) : whole();
}
/** Two rows of names, where a name of the first is merged over names of the second: the second names the columns. */
function twoRows(upper: string[], next: Row | undefined, after: Row | undefined): string[] | null {
  if (!next || !after || !titles(next) || !upper.some((h, i) => h && h === upper[i + 1])) return null;
  const lower = next.cells.map(text); const names = Array.from({ length: Math.max(upper.length, lower.length) }, (_, i) => lower[i] || upper[i] || '');
  const twice = (x: string) => names.filter(n => n.toLowerCase() === x.toLowerCase()).length > 1; return names.map((n, i) => (n && upper[i] && n !== upper[i] && twice(n) ? `${upper[i]} ${n}` : n));
}
function blocksOf(s: Sheet): { blocks: Block[]; left: Left[] } {
  const blocks: Block[] = [], left: Left[] = []; let title = '', titleAt = 0, hit = '';
  const drop = () => { if (title) left.push({ at: titleAt, text: title }); title = ''; hit = ''; }; const entitle = (t: string, at: number) => { if (title) left.push({ at: titleAt, text: title }); title = t; titleAt = at; };
  const read = (part: Row[], gap: boolean): void => {
    let i = 0;
    for (; i < part.length; i++) {
      const t = textsOf(part[i]); const h = t.findIndex(x => HIT.test(x));
      if (h >= 0 && t.length <= 3) { const v = t[h].match(HIT)![1]; hit = (v || t[h + 1] || '').toUpperCase(); const rest = t.filter((_, k) => k !== h && (v || k !== h + 1)); if (rest.length) entitle(rest.join(' '), part[i].at); continue; }
      // a merged title repeats itself over its columns
      const one = new Set(t).size === 1 && (t.length === 1 || !(IFS.test(t[0]) || THENS.test(t[0]))); if (one) { entitle(t[0], part[i].at); continue; }
      // a title with a version or a date beside it
      if (!headings(part[i]) && part[i + 2] && (bothSides(part[i + 1]) || (t.length * 2 <= filled(part[i + 1].cells) && titles(part[i + 1])))) { entitle(t[0], part[i].at); left.push({ at: part[i].at, text: t.slice(1).join(' | ') }); continue; }
      break;
    }
    if (i >= part.length) return;
    const g = headings(part[i]); let group: string[] | undefined;
    // "Criteria" and "Result" are the names of the columns themselves when lines of the table follow at once
    if (g && part[i + 1] && (g.group.some(x => HEADING.test(x)) || new Set(g.group.filter(Boolean)).size < filled(part[i + 1].cells) || (titles(part[i + 1]) && part.slice(i + 2).some(r => !titles(r))))) {
      let last = ''; group = Array.from({ length: Math.max(g.group.length, part[i + 1].cells.length) }, (_, k) => (last = g.group[k] || last)); if (g.hit) hit = g.hit.toUpperCase(); i++;
    }
    // the next table may follow without an empty row
    const line = (r?: Row) => (r ? textsOf(r).join('\n') : ''), above = g && group ? line(part[i - 1]) : ''; const again = (k: number) => !!above && line(part[k]) === above && line(part[k + 1]) === line(part[i]);   // the same table goes on after a page break
    let end = part.findIndex((r, k) => k > i + 1 && bothSides(r) && !again(k)); if (end > 0 && new Set(textsOf(part[end - 1])).size === 1 && end - 1 > i) end--; const next = end > 0 ? part.slice(end) : []; const mine = end > 0 ? part.slice(0, end) : part;
    let head = mine[i].cells.map(c => shown(c).slice(0, 300)); const two = twoRows(head, mine[i + 1], mine[i + 2]); if (two) { head = two; i++; }
    const body = mine.slice(i + 1).filter(r => {
      const t = textsOf(r); if (t.join('\n') === head.filter(Boolean).join('\n') || (above && line(r) === above)) return false;   // the names again, at the top of a printed page
      if (t.length >= 3 && t.length >= head.filter(Boolean).length && new Set(t).size === 1 && titles(r)) { left.push({ at: r.at, text: t[0], why: 'a heading inside the table' }); return false; } return true;
    });
    const wide = Math.max(head.length, ...body.map(r => r.cells.length)); head = Array.from({ length: wide }, (_, k) => head[k] || ''); if (group) group = Array.from({ length: wide }, (_, k) => group![k] ?? group![group!.length - 1]);
    if (!body.length || head.filter(Boolean).length < 2) { for (const r of mine.slice(i)) left.push({ at: r.at, text: textsOf(r).join(' | ') }); drop(); }
    else { blocks.push({ title, at: mine[i].at, col: head.findIndex(Boolean), gap, hit: hit || undefined, group, head, body }); title = ''; hit = ''; }
    if (next.length) read(next, gap);
  };
  for (const part of byBlankRow(s.rows.map((cells, i) => ({ at: i + 1, cells })))) for (const p of apart(part, left)) for (const rows of byBlankRow(p.rows)) read(rows, p.gap);
  drop(); return { blocks, left };
}

// names a product gives meaning to itself: a column called so keeps its own value beside it ("outcome" → "Outcome")
const OWN = new Set(['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult', 'clear', 'setDecision', 'lines']);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
const A_UNIT = /^(THB|USD|EUR|baht|k|m|days?|months?|years?|yrs?|points?|text|number|date|yes|no|Y|N)$/i;
/** Every part of a path is a plain name. */
const safePath = (p: string) => p.split('.').filter(Boolean).map(k => (UNSAFE.has(k) ? `${k}_value` : k)).join('.') || '_value';
/** Signs that a path cannot hold, as the words that keep two titles apart: "Down payment (%)" beside "Down payment". */
const SIGNS: [RegExp, string][] = [[/%/g, 'pct'], [/>\s*=|≥/g, 'from'], [/<\s*=|≤/g, 'to'], [/>/g, 'over'], [/</g, 'under'], [/#/g, 'no'], [/\+/g, 'plus'], [/\$/g, 'usd'], [/€/g, 'eur'], [/£/g, 'gbp'], [/¥/g, 'jpy'], [/฿/g, 'thb']];
type Title = { term: string; path: string; /** the path with its signs as words */ long: string; /** the path stands in the title */ own: boolean };
/** "Monthly income [applicant.income]" names its data path; else the path is made from the title. */
function titleOf(h: string): Title {
  if (!h) return { term: '', path: '', long: '', own: false };
  const found = h.match(/^(.*?)\s*[[{]([\w.[\]]+)[\]}]$/); const own = found && !A_UNIT.test(found[2]) && !found[2].split('.').some(k => UNSAFE.has(k) || !k) ? found : null; const term = (own?.[1] || own?.[2] || h).trim();
  // a dot stands in a path only between two names: "Max. limit" and "Rate 1.5" have none, "D.O.B." is one name
  const made = (t: string) => { const p = safePath(own ? own[2] : pathOf(t.replace(/(?<!\p{L})(\p{L})\.(?=\p{L}(?!\p{L}))/gu, '$1').replace(/(?<![\p{L}\p{M}\p{N}_])\.|\.(?![\p{L}_])/gu, ' '))); return OWN.has(p) ? p[0].toUpperCase() + p.slice(1) : p; };
  return { term, path: made(term), long: made(SIGNS.reduce((t, [re, w]) => t.replace(re, ` ${w} `), term)), own: !!own };
}
/** Where a title stands. table: the block it is in. asks: an input or a condition, else a result; neither for a note. cases: in a list of test cases. */
type Head = { h: string; at?: string; table?: number; asks?: boolean; cases?: boolean };
/** Paths made from titles that differ by a sign and mean two things: they stand in one table, or two tables ask for both or give both.
 *  One that is only given and one that is only asked for elsewhere are most likely the same. */
function apartIn(all: (Head & Title)[]): Set<string> {
  const by = new Map<string, (Head & Title)[]>(), out = new Set<string>(); for (const x of all) if (x.asks !== undefined && !x.own && x.path) { const p = x.path.toLowerCase(), had = by.get(p); if (had) had.push(x); else by.set(p, [x]); }
  for (const [p, xs] of by) if (new Set(xs.map(x => x.long.toLowerCase())).size > 1 && xs.some((x, i) => xs.slice(i + 1).some(y => x.long.toLowerCase() !== y.long.toLowerCase() && (x.table === y.table || (!x.cases && !y.cases && x.asks === y.asks))))) out.add(p);
  return out;
}
/** One spelling for the whole workbook: "Risk Grade" is the column "Risk grade" of the table before it, and a path given with a title counts wherever the title stands. */
function speller(heads: Head[], say: Say): (h: string) => { term: string; path: string } {
  const known = new Map<string, string>(), given = new Map<string, string>();
  const keep = (p: string) => p.split('.').reduce((at, k) => { const full = at ? `${at}.${k}` : k, low = full.toLowerCase(); if (!known.has(low)) known.set(low, full); return known.get(low)!; }, '');
  const all = heads.filter(x => x.h).map(x => ({ ...x, ...titleOf(x.h) }));
  for (const x of all) if (x.own) { const p = keep(x.path), low = x.term.toLowerCase(); given.set(low, given.has(low) && given.get(low) !== p ? '' : p); } for (const x of all) keep(x.path);
  const apart = apartIn(all.filter(x => !given.get(x.term.toLowerCase()))); const spell = (x: Title) => x.path && ((!x.own && given.get(x.term.toLowerCase())) || keep(!x.own && apart.has(x.path.toLowerCase()) ? x.long : x.path));
  // a path that two titles share is always named, and so are two paths that would have been one
  const same = (t: string) => t.toLowerCase().replace(/[\s_]+/g, ' ').trim(), by = new Map<string, Map<string, Head & Title>>(), two = new Map<string, Map<string, Head & Title>>(); const put = (m: typeof by, k: string, t: string, x: Head & Title) => { const had = m.get(k) || new Map<string, Head & Title>(); if (!had.has(t)) had.set(t, x); m.set(k, had); };
  for (const x of all) if (x.asks !== undefined && x.path) { put(by, spell(x), same(x.term), x); if (!x.own && apart.has(x.path.toLowerCase())) put(two, x.path.toLowerCase(), x.long.toLowerCase(), x); }
  const list = (xs: (Head & Title)[]) => xs.slice(0, 6).map(x => `${x.at}: ${x.term}`).join(', ');
  for (const xs of two.values()) say(list([...xs.values()]), 'column', [...xs.values()].map(spell).join(', '), 'partial', 'titles that differ by a sign are read as values of their own. If they mean the same, give them one title');
  for (const [p, m] of by) { const own = [...m.values()].some(x => x.own), xs = [...m].filter(([t, x]) => !(own && !x.own && t === same(p))).map(([, x]) => x); if (xs.length > 1) say(list(xs), 'column', p, 'partial', 'these titles are read as one value. If they mean different things, give them names that differ in more than a sign'); }
  return h => { const x = titleOf(h); return { term: x.term, path: spell(x) }; };
}

const REMARK = /remark|note|comment|หมายเหตุ/i;
/** Does the column only number the lines? 1, 2, 3 for sure; codes that go up, such as R1, R2, most likely. */
function numbers(b: Block, i: number): 'count' | 'codes' | '' {
  const xs = b.body.map(r => text(r.cells[i] ?? null)).filter(Boolean).map(x => western(x).match(/^([\p{L}\p{M}#]{0,6}[-_ .]?)(\d{1,9})[.)]?$/u)); if (!xs.length || xs.some(m => !m || m[1] !== xs[0]![1])) return '';
  const n = xs.map(m => Number(m![2])); if (n.every((x, k) => !k || (x >= n[k - 1] && x <= n[k - 1] + 1)) && n[0] <= 1 && !xs[0]![1]) return 'count'; return n.every((x, k) => !k || x > n[k - 1]) ? 'codes' : '';
}
function rolesOf(b: Block): { roles: Role[]; guessed: Set<number>; titles: string[] } {
  const guessed = new Set<number>(); const titles = b.head.map(h => h.match(AS_THEN)?.slice(1).find(Boolean) || h.match(AS_IF)?.slice(1).find(Boolean) || h);
  const first = b.head.findIndex(Boolean);
  // under IF a column asks, whatever its name: only what plainly numbers the lines, or a remark, does not
  const beside = (h: string, i: number) => {
    if (!NOTES.test(h)) return false; const over = b.group?.[i] || '', n = numbers(b, i); if (REMARK.test(h)) { if (IFS.test(over)) guessed.add(i); return true; }
    if (THENS.test(over)) return false; if (IFS.test(over)) {
      if (NUMBERING.test(h) && !AMBIGUOUS.test(h) && i === first && n === 'count') return true; if (n || i === first || !AMBIGUOUS.test(h)) guessed.add(i);
      return NUMBERING.test(h) && !!n && (i === first || !AMBIGUOUS.test(h));   // "Line" with 1 and 2 beside other conditions is a credit line
    }
    if (AMBIGUOUS.test(h) && i !== first) return false; if (!n && (AMBIGUOUS.test(h) || !NUMBERING.test(h)) && !(b.group && !over)) guessed.add(i); return true;
  };
  const roles: (Role | null)[] = b.head.map((h, i) => (!h ? 'skip' : beside(h, i) ? 'note' : b.group ? (THENS.test(b.group[i] || '') ? 'then' : 'if') : AS_THEN.test(h) ? 'then' : AS_IF.test(h) ? 'if' : null));
  if (b.group) roles.forEach((r, i) => { if (r === 'if' && !b.group![i]) guessed.add(i); });
  if (roles.includes(null)) {
    if (roles.includes('then')) roles.forEach((r, i) => { if (r === null) roles[i] = 'if'; });
    else {
      // nothing says which columns are results: they are the last ones that hold plain values on every line, at least one column stays a condition
      const open = roles.map((r, i) => (r === null ? i : -1)).filter(i => i >= 0); let from = open.length - 1;
      const asks = (i: number) => b.body.some(r => conditional(r.cells[i])) || b.body.some(r => !said(r.cells[i]));
      while (from > 1 && !asks(open[from - 1]) && open.slice(0, from - 1).some(asks)) from--;
      open.forEach((i, k) => { roles[i] = k >= from && open.length > 1 ? 'then' : 'if'; guessed.add(i); });
    }
  }
  return { roles: roles as Role[], guessed, titles };
}
/** A number, a day or a comparison as the name of a column: the table is a grid. */
const isValue = (h: string) => { const t = western(h); return NUM.test(t) || /^[<>≥≤]\s*=?\s*-?\d/.test(t) || /^-?\d[\d.,]*\s*%$/.test(t) || (/^[[(]?\s*-?\d/.test(t) && /^(BTW|[<>])/.test((rangeOf(t, NONE) || openEnd(t, NONE))?.cell || '')); };

export function setPath(o: any, path: string, v: any) {
  const ks = path.split('.'); if (ks.some(k => UNSAFE.has(k))) return o; let x = o; const own = (k: string) => Object.prototype.hasOwnProperty.call(x, k) && x[k] && typeof x[k] === 'object';
  ks.slice(0, -1).forEach(k => { x = own(k) ? x[k] : (x[k] = {}); }); x[ks[ks.length - 1]] = v; return o;
}

// ---- test cases, and decisions of another system
/** at: when it was decided, as the file says. counted: the name only numbers the rows. */
export type Case = { name: string; input: any; expected: Record<string, any>; counted?: true; at?: string };
const value = (c: Cell): any => { const t = c && typeof c === 'object' ? ('date' in c ? c.date : c.value) : c; if (typeof t !== 'string') return t; const s = t.trim(); if (/^[-–—]*$/.test(s)) return ''; if (/^(true|false)$/i.test(s)) return /^true$/i.test(s); const v = side(s, NONE.words); return v.kind === 'number' && !/^0\d/.test(v.v) ? Number(v.v) : v.kind === 'date' ? v.v : s; };
const DECIDED = /^(decided([ _-]?(at|on|time|date))?|decision[ _-]?(date[ _-]?)?time|time of decision|(วัน)?เวลาที่(ตัดสิน(ใจ)?|พิจารณา|อนุมัติ))$/i;
/** A day, or a moment as the clock on the wall showed it; '' when it is neither. */
function timeOf(c: Cell): string {
  if (c && typeof c === 'object') return 'date' in c ? c.date + (c.time ? `T${c.time}` : '') : typeof c.value === 'string' ? timeOf(c.value) : ''; if (typeof c !== 'string') return '';
  const m = western(c).trim().match(/^(.+?)(?:(?:\s+|T|,\s*)(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/); const d = m ? dateOf(m[1].trim()) : ''; if (!d || !m![2]) return d;
  return Number(m![2]) < 24 && Number(m![3]) < 60 && Number(m![4] || 0) < 60 ? `${d}T${m![2].padStart(2, '0')}:${m![3]}:${m![4] || '00'}${m![5] || ''}` : '';
}
const answersOf = (b: Block) => b.head.map((h, i) => expectedOf(h) || (b.group ? (THENS.test(b.group[i] || '') ? h : '') : h.match(AS_THEN)?.slice(1).find(Boolean) || ''));
/** Is this block a list of cases? A test case holds plain values: a table with a comparison in it is a decision table, whatever its name. */
function holdsCases(b: Block, sheet: string): boolean {
  const exp = answersOf(b), titled = b.head.some(h => !!expectedOf(h)), called = CASES.test(sheet) || CASES.test(b.title); if (!exp.some(Boolean)) return false;
  if (b.group?.some(g => /^expected|คาดหวัง/i.test(g)) || (titled && called)) return true; if (b.group ? !called : !titled && !called) return false;
  const asked = b.head.map((h, i) => (h && !exp[i] && !NOTES.test(h) ? i : -1)).filter(i => i >= 0); if (b.body.some(r => asked.some(i => ELSE.test(text(r.cells[i] ?? null)) || (conditional(r.cells[i]) && !ANY.test(text(r.cells[i] ?? null)))))) return false;
  // "Expected loss" in the middle of a table is a column like any other
  return called || Math.max(...asked) < exp.findIndex(Boolean);
}
/** The titles of a list of cases, for the paths they get. */
const headsOf = (b: Block, table: number, sheet = ''): Head[] => { const exp = answersOf(b); return b.head.map((h, i) => ({ h: exp[i] || h, at: `${sheet}!${colName(i)}${b.at}`, table, cases: true, ...((exp[i] || !(NOTES.test(h) || CASE_NAME.test(h) || DECIDED.test(h))) && { asks: !exp[i] }) })); };
function readCases(b: Block, pathFor: (h: string, answer: boolean) => string): { cases: Case[]; odd: { at: string; why: string }[] } {
  const exp = answersOf(b), odd: { at: string; why: string }[] = []; const find = (is: (h: string, i: number) => boolean) => b.head.findIndex((h, i) => !!h && !exp[i] && is(h, i));
  const named = find(h => CASE_NAME.test(h)); const nameAt = named >= 0 ? named : find((h, i) => NUMBERING.test(h) && (!AMBIGUOUS.test(h) || i === b.col)); const timeAt = find(h => DECIDED.test(h));
  const names = b.body.map(r => (nameAt >= 0 ? text(r.cells[nameAt] ?? null) : '')); const row = nameAt >= 0 && NUMBERING.test(b.head[nameAt]) && !/id/i.test(b.head[nameAt]) && names.every((n, k) => /^\d+$/.test(n) && Number(n) === Number(names[0]) + k);
  const cols = b.head.map((h, i) => ({ h, i, path: h ? pathFor(exp[i] || h, !!exp[i]) : '', left: i === nameAt || i === timeAt || (!exp[i] && NOTES.test(h) && !AMBIGUOUS.test(h)) }));
  const cases = b.body.map((r, k) => {
    const from = new Map<string, any>(); const c: Case = { name: names[k] || `Case ${k + 1}`, input: {}, expected: {}, ...((!names[k] || row || names[k] === String(k + 1)) && { counted: true as const }) }; const say = (i: number, why: string) => odd.push({ at: `${colName(i)}${r.at}: ${shown(r.cells[i] ?? null)}`, why });
    if (timeAt >= 0 && said(r.cells[timeAt])) { const at = timeOf(r.cells[timeAt]); if (at) c.at = at; else say(timeAt, 'it is not a time that can be read. Write it as 2025-01-31 or 2025-01-31 14:30'); }
    cols.forEach(({ h, i, path, left }) => {
      const raw = r.cells[i] ?? null; if (!h) { if (said(raw)) say(i, 'the column has no name'); return; } if (left) return;
      if (raw && typeof raw === 'object' && 'formula' in raw && raw.value === null) { say(i, lost(raw.formula)); return; }
      const v = value(raw); if (v === null || v === undefined || v === '') return; if (typeof v === 'string' && /^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(western(v))) { say(i, 'it is not a day that can be read. Write it as 2025-01-31'); return; }
      const at = exp[i] || (raw && typeof raw === 'object' && 'date' in raw ? !raw.time : !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(String(v))) ? '' : timeOf(raw);
      const spot = `${exp[i] ? '>' : ''}${path}`; if (from.has(spot) && from.get(spot) !== (at || v)) { say(i, 'another column with the same name holds another value. Give each its own name'); return; } from.set(spot, at || v);
      if (exp[i]) c.expected[path] = v; else setPath(c.input, path, at || v);
    });
    return c;
  });
  return { cases, odd };
}
/** A word of the project and the path of its data. */
export type Term = { term: string; path: string };
/** The paths of the columns in a file of old decisions. A title that is a word of the project has the path of that word, and no other title gets
 *  it. An answer keeps the name the file gives it, and the words only say which of "Rate" and "Rate (%)" it is. What could be either stops the file. */
function pathsOf(heads: Head[], terms: Term[]): (h: string, answer: boolean) => string {
  type X = Head & Title; const low = (s: string) => s.toLowerCase(), same = (s: string) => low(s).replace(/\s+/g, ' ').trim(), sign = (s: string) => (s.match(/[%<>≥≤]/g) || []).join('');
  const words = terms.filter(t => t.term && t.path && !/[@[\]]/.test(t.path)), known = new Map(words.map(t => [low(t.path), t.path])), exact = new Map(words.map(t => [same(t.term), t.path])), signed = new Map<string, string>();
  for (const t of words) { const k = low(titleOf(t.term).long); signed.set(k, signed.has(k) && signed.get(k) !== t.path ? '' : t.path); }
  const all = heads.filter(x => x.h && x.asks !== undefined).map((x): X => ({ ...x, ...titleOf(x.h) })), apart = apartIn(all), out = new Map<string, string>();
  const word = (x: X) => { const p = x.own ? x.path : exact.get(same(x.term)) || signed.get(low(x.long)) || ''; return !x.asks && !x.own ? [x.path, x.long].find(q => low(q) === low(p)) || '' : p; };
  const stop = (xs: X[], p: string) => { throw new ValidationError(`${xs.map(x => `${x.at}: ${x.term}`).join(', ')}: the project has "${words.find(t => low(t.path) === low(p))!.term}", and it cannot be told ${xs.length > 1 ? 'which of these columns that is' : 'whether this column is the same'}. Give the column the title the project has, or put the path behind its title: "${xs[0].term} [${known.get(low(p))}]"`); };
  for (const side of [true, false]) {
    const xs = [...new Map(all.filter(x => x.asks === side).map(x => [x.h, x])).values()], taken = new Set(xs.map(x => low(word(x))));
    for (const x of xs) {
      let p = word(x); if (!p) {
        const two = apart.has(low(x.path)), like = two ? all.filter(y => !y.own && low(y.path) === low(x.path)) : [x], has = like.filter(y => known.has(low(y.long)));
        if (two && !like.some(word) && has.length && like.some(y => !known.has(low(y.long)))) stop([...new Map(like.map(y => [y.h, y])).values()], has[0].long);
        p = known.has(low(x.long)) || two ? x.long : x.path; const held = words.filter(t => low(t.path) === low(p));
        if (taken.has(low(p))) { if (low(x.long) !== low(p) && !taken.has(low(x.long))) p = x.long; else { let n = 2; while (known.has(low(`${p}_${n}`))) n++; p = `${p}_${n}`; } }
        else if (side && !two && held.length && !/[_.]/.test(x.term) && held.every(t => sign(t.term) !== sign(x.term))) stop([x], p);
        if (side) p = known.get(low(p)) || p;
      }
      out.set(`${side}${x.h}`, p);
    }
  }
  return (h, answer) => out.get(`${!answer}${h}`) ?? titleOf(h).path;
}
/** Test cases in a workbook, or the decisions of another system: input columns, and columns named "Expected …" (or under a heading
 *  Expected or Results). What cannot be read stops it: a request that lacks a value would be decided wrongly. */
export function casesFrom(txt: string, /** the words of the project the file is read for */ terms: Term[] = []): Case[] {
  const all = sheetsOf(txt).flatMap(s => blocksOf(s).blocks.map(b => ({ s, b }))); let use = all.filter(x => holdsCases(x.b, x.s.name)); if (!use.length) use = all.filter(x => answersOf(x.b).some(Boolean));
  if (!use.length) throw new ValidationError('No test cases were found. Give the columns of the old answers a title that starts with "Expected", such as "Expected limit"');
  const pathFor = pathsOf(use.flatMap((x, k) => headsOf(x.b, k, x.s.name)), terms);
  const read = use.map(x => ({ s: x.s, ...readCases(x.b, pathFor) })); const odd = read.flatMap(x => x.odd.map(o => `${x.s.name}!${o.at}: ${o.why}`));
  if (odd.length) throw new ValidationError(`${odd.slice(0, 3).join('. ')}${odd.length > 3 ? `. ${odd.length - 3} more cells cannot be read` : ''}`); return read.flatMap(x => x.cases);
}
/** The text is ours, or sent as it is by a caller: only what has the shape and the size of a workbook is read. */
function sheetsOf(txt: string): Sheet[] {
  let all: any; try { all = JSON.parse(txt).workbook; } catch { return []; } if (!Array.isArray(all)) return []; let cells = 0;
  const cell = (c: any): Cell => (c === null || c === undefined ? null : typeof c === 'object' ? ('date' in c ? { date: String(c.date), ...(c.time && { time: String(c.time) }), ...(c.short && { short: true }) } : { formula: String(c.formula), value: c.value !== null && ['string', 'number', 'boolean'].includes(typeof c.value) ? c.value : null }) : c);
  return all.map((s: any, k: number) => ({ name: String(s?.name || `Sheet ${k + 1}`), ...(s?.hidden && { hidden: true }), ...(Array.isArray(s?.unseen) && { unseen: s.unseen.map(String) }), ...(Array.isArray(s?.across) && { across: s.across.map(String) }), ...(Array.isArray(s?.struck) && { struck: s.struck.map(String) }), ...(Array.isArray(s?.shares) && { shares: s.shares.map(String) }), rows: (Array.isArray(s?.rows) ? s.rows : []).map((r: any) => { const cs = (Array.isArray(r) ? r : []).slice(0, LIMIT.columns).map(cell); cells += cs.filter(said).length; if (cells > LIMIT.cells) throw tooLarge(); return cs; }) }));
}

// ---- the plan
export type ExcelPlan = ImportPlan & { tables: TableRead[]; cases: Case[] };
type Col = { term: string; path: string; i: number; role: Role; sure: boolean };
type Found = { s: Sheet; b: Block; key: string; name: string; cols: Col[] };
/** asks: the texts it compares a column with. gives: what each result column may hold, null when some of it is worked out. */
type T = { read: TableRead; rule: PlanRule; needs: string[]; gives: string[]; asks: { path: string; at: string; value: string }[]; given: Map<string, Set<string> | null> };
type Say = (source: string, kind: string, target: string, status: MapRow['status'], note?: string) => MapRow;
const ROLES = ['if', 'then', 'note', 'skip'];
/** What a condition compares with, for the type of its column. */
function typeOfRead(r: Read): string {
  if (r.uses?.length) return /DATE\(/.test(r.cell) ? 'date' : 'number'; if (/^!?null$|^-$/.test(r.cell)) return ''; if (/today|ago$|^WITHIN/i.test(r.cell)) return 'date';
  const p = r.cell.replace(/^(!?IN|!?BTW(?: LO| RO)?|[<>=!]+)\s*/, '').split(/,| AND /).map(x => x.trim()); return p.every(x => NUM.test(x)) ? 'number' : p.every(x => ISO.test(x)) ? 'date' : p.every(x => /^(true|false)$/.test(x)) ? 'boolean' : 'string';
}
/** One type for a column; days among numbers are numbers Excel took for days. */
function oneType(kinds: string[], result: boolean): string { const k = kinds.filter(Boolean); const u = new Set(k); if (u.size === 1) return k[0]; u.delete('date'); return u.size === 1 && u.has('number') && !result ? 'number' : 'string'; }

// ---- texts that may be more than a text: whatever no pattern above has read is looked at once more, as part of its column
const wordsOf = (s: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}-])(?:${s})(?![\\p{L}\\p{M}\\p{N}-])`, 'iu');
/** Names in which such a word means nothing. A name that is missing here costs one line in the report. */
const SET_NAMES = new RegExp(wordsOf('under (?:review|process|construction|investigation|appeal|contract)|over ?due|over (?:the )?(?:limit|counter)|after[ -]sales?|(?:above|below|over|under) (?:average|standard|market|target|par|expectations?)|(?:exceeds|meets) expectations?|up to date|(?:higher|lower|upper) (?:education|secondary|primary|middle(?: income)?)|(?:top|start|follow|pick|sign|set|back|mark)[ -]up|all[ -]risks?|buy to let|rent to own|made to order').source, 'giu');
const ASKING = wordsOf('or|nor|but|except\\p{L}*|excl\\p{L}*|incl\\p{L}*|apart|aside|besides|unless|until|till|than|thru|through|between|btwn|among|amongst|within|during|beyond|exceed\\p{L}*|excess|least|at (?:the )?most|atleast|atmost|upto|to|from|since|starting|ending|equal\\p{L}*|equivalent|identical|same|similar|different|differs|exact|exactly|precisely|strictly|approx\\p{L}*|about|around|roughly|circa|nearly|almost|close|mostly|mainly|usually|only|solely|just|any\\p{L}*|each|every\\p{L}*|all|both|either|neither|none|nothing|nobody|never|not|cannot|can[’\']?t|\\p{L}+n[’\']t|if|when|whenever|whether|provided|depend\\p{L}*|rest|remaining|remainder|etc|e\\.?g|i\\.?e|such as|like|unlike|match\\p{L}*|onwards?|upwards?|downwards?|must|should|is|are|be|capped|versus|vs|whatever|whichever|as|(?:gte?|lte?|ge|le|eq|ne) \\d+|(?:one|two|some|most|half|part|which) of|(?:top|bottom|first|last|next) \\d+|(?:last|next|this|previous|current|coming) (?:day|week|month|quarter|year)s?');
/** These start many a name ("Under review", "Maximum plan"): between or after other words they compare. */
const LEADING = 'over|under|above|below|before|after|max|maximum|min|minimum|most|more|less|fewer|greater|higher|lower|larger|smaller|bigger|later|earlier|older|younger|better|worse|outside|inside|up';
const BARE = new RegExp(`^(?:${LEADING})$`, 'i'), LEADS = new RegExp(`^(?:${LEADING})\\s+(\\S.*)$`, 'iu'), LATER = new RegExp(`(?<=\\S\\s+)${wordsOf(LEADING).source}`, 'iu');
const THAI = /หรือ|แต่(?!ง|ละ)|เว้น|นอกจาก|นอกเหนือ|กว่า|เกิน(?!กำหนด)|ตั้งแต่|ถึง|จนกว่า|ระหว่าง|อย่าง(?:น้อย|มาก|ต่ำ|สูง)|(?:มาก|น้อย|สูง|ต่ำ)(?:ที่)?สุด|ขั้นต่ำ|ขั้นสูง|เท่ากับ|เท่านั้น|เฉพาะ|(?<!บรร)ทุก(?!ข์)|ทั้ง|ใด|ขึ้นไป|ลงมา|ลงไป|เป็นต้น|ประมาณ|เกือบ|ราวๆ|ภายใน(?!ประเทศ)|(?:ไม่|มิ)ใช่|ไม่(?:รวม|เอา|นับ)|ห้าม|ถ้า|หาก|และ|เช่น|ฯลฯ|ที่เหลือ|เหมือน|ต่างจาก|แตกต่าง|เท่าของ|(?:วัน|สัปดาห์|เดือน|ไตรมาส|ปี)(?:นี้|ก่อน|หน้า|ที่แล้ว)|^(?:ก่อน|หลัง(?!คา))/u;
const FIGURES = 'zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(?:thir|four|fif|six|seven|eigh|nine)teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen', FIGURE = wordsOf(`${FIGURES}|(?:${FIGURES})[ -](?:one|${FIGURES})`);
const SIGN = /[=<>≤≥≠≈≅~～∼±→⇒∞∈∉¬＜＞＝≦≧⩽⩾…^]|\.{2,}|\p{L}\+\p{L}|\p{Ll}\s?\+$|\d\s?\+(?![\p{L}\d])|\s[-–—]$|^[-–—]\s*\p{L}/u, SCALE = wordsOf('(?:very )?(?:lowest|low|lower|small|short|young|medium|mid|middle|moderate|average|normal|large|long|old|high|higher|highest)');
const DASH = /^(.*?\S)(?:\s+[-–—]\s+|(?<=\p{L})[–—](?=\p{L}))(\S.*)$/u, JOINED = /^([\p{L}\p{M} ]+)-(?:to-)?([\p{L}\p{M} ]+)$/u;
const TIMES = wordsOf('times|twice|double|triple|half|plus|minus|percent|x'), OTHERS = /^(?:the )?(?:others?|another|remaining)\s|อื่น/iu;
/** A name as people write one: a capital, then small letters. */
const likeName = (x: string) => /^\p{Lu}\S*\s+\p{Ll}/u.test(x) && !/\d/.test(x) && !FIGURE.test(x);
type Column = { /** the texts of the column, in small letters */ values: Set<string>; /** some of them start with a word that may compare, or have a dash, and are names since there are several */ leads: number; dashes: number; nots: number; words: Words; last: boolean };
const NOT = /^(?:no|non|without|w\/o)[\s-]+(\S.*)$/iu, THAI_NOT = /^ไม่(.+)$/u;
/** The word or sign that makes a text look like a comparison, a range, a list or a negation; '' for a plain name. */
function hintIn(raw: string, c: Column): string {
  if (raw.length > 300) return '';
  const s = western(raw).replace(SET_NAMES, ' ').replace(/(?<=\p{L})-(?=(?:least|most|than|only|or|and|up)(?!\p{L}))|(?<=\bup)-(?=to\b)/giu, ' ').trim(); if (!s) return ''; const low = s.toLowerCase(), sign = s.match(SIGN); if (sign) return sign[0].trim();
  if (/^[\p{L}\p{M}]+[.]?$/u.test(s) && !/[\u0e00-\u0e7f]/.test(s)) return /^(both|either|neither|same|etc|any\p{L}+|every\p{L}+|nobody|nothing|whatever|whichever|except|only)\.?$/iu.test(s) || (c.values.size < 2 && (ASKING.test(s) || BARE.test(s))) ? s : '';
  if (/^\d+(min|max|up|plus|over|under|above|below)$/i.test(s)) return s.replace(/^\d+/, '');
  const word = s.match(ASKING) || s.match(LATER) || s.match(THAI); if (word && !(/^(ก่อน|หลัง)/.test(word[0]) && c.leads > 1 && !/\d/.test(s))) return word[0];
  const lead = s.match(LEADS); if (lead && !(c.leads > 1 && likeName(raw) && !c.values.has(lead[1].toLowerCase()))) return s.split(/\s/)[0];
  const no = s.match(NOT); if (no && c.nots < 2 && !/^(?:No|Non|Without)[\s-]\p{Ll}/u.test(s) && !/^[^\p{Ll}]+$/u.test(s) && !(c.values.has(no[1].toLowerCase()) && !/^\p{Lu}/u.test(no[1]))) return s.split(/[\s-]/)[0];
  const thai = s.match(THAI_NOT); if (thai && c.nots < 2 && !c.values.has(thai[1]) && !/^(มี|เคย|ทราบ|พบ|ผ่าน|อนุมัติ)/.test(thai[1])) return 'ไม่';
  const ends = s.match(DASH) || s.match(JOINED); if (ends) { const [a, b] = [ends[1], ends[2]].map(x => x.trim().toLowerCase()); if ((c.values.has(a) && c.values.has(b)) || (SCALE.test(a) && SCALE.test(b)) || (DASH.test(s) && c.dashes < 2)) return '-'; }
  const title = s.match(/^([^:]+?)\s*:\s*\S/); if (title && c.words.has(title[1].toLowerCase())) return ':';
  const times = s.match(TIMES); if (times && finderOf(c.words).some(({ re }) => { re.lastIndex = 0; return re.test(low); })) return times[0];
  return !c.last && OTHERS.test(s) ? 'other' : '';
}
/** Is the text in quotes in its cell? Then somebody said that it is one. */
const inQuotes = (c: Cell, x: string) => typeof c === 'string' && [`"${x}"`, `'${x}'`].some(q => c.replace(/[“”„]/g, '"').replace(/[‘’]/g, "'").includes(q));
const also = <R extends { note?: string }>(r: R, note: string): R => ({ ...r, note: r.note && r.note !== A_LIST ? `${r.note}; ${note}` : note });

const SHARE = /% is read as/;
/** A title that plainly says days: it starts or ends with the word. "Date 30 days after approval" does, "ยอดหนี้วันที่อนุมัติ" does not. */
const DAY_FIRST = /^date\b(?!.*\bcount\b)|^วัน(?:ที่|เกิด|หมดอายุ|ครบ|เริ่ม|สิ้นสุด)(?!.*จำนวน)/i, DAY_LAST = /\bdate$|\bD\.?O\.?B\.?$|วันที่$/i, DAY_WORD = /\bdate\b|วันที่|วันเกิด/i;
/** An amount, a score, a count, or a value as it was on a day: "Days past due date", "DTI at application date". */
const COUNT_TITLE = /\b(?:days|weeks|months|years|hours)\b|\b(?:amount|balance|income|score|outstanding|total|number|count|age)s?\b|\bno\.? of\b|\bto date$|\S\s(?:on|at|by|before|after|since|until|as of|as at) (?:\S+ )+date$|จำนวน|กี่|ระยะเวลา|ยอด|รายได้|คะแนน|วงเงิน|(?<!หมด|ครบ)อายุ/i;
/** years: its cells hold years, which are days in a column with such a word anywhere. */
function dayTitle(title: string, years = false): boolean {
  const t = title.replace(/(?<=\p{Ll})(?=\p{Lu})/gu, ' ').replace(/[\s_-]+/g, ' ').trim(), bare = t.replace(/\s*[([][^)\]]*[)\]]$/, '').replace(/[\s:.*]+$/, ''); return DAY_FIRST.test(t) || ((DAY_LAST.test(bare) || (years && DAY_WORD.test(t))) && !COUNT_TITLE.test(t));
}
const isYear = (n: string) => /^(19|2[0-6])\d\d$/.test(n);
/** What a cell says of its column: a day, a year (which may be either), a number or a range of numbers, or a text with figures; '' when it says nothing. */
type Says = 'day' | 'year' | 'number' | 'figure' | '';
function saysOf(c: Cell, cx: Ctx): Says {
  if (c === null || typeof c === 'boolean') return ''; if (typeof c === 'number') return isYear(String(c)) ? 'year' : 'number'; if (typeof c === 'object') return 'date' in c ? (c.short ? '' : 'day') : saysOf(c.value, cx);
  const t = western(text(c)), had = cx.says?.get(t); if (had !== undefined) return had; const v = readSays(t, cx); cx.says?.set(t, v); return v;
}
function readSays(t: string, cx: Ctx): Says {
  if (isCall(t)) { const f = asFormula(t.replace(/^(?:[<>=!]+\s*)+/, ''), cx.words); if (f && !f.wrong) return f.gives === 'date' ? 'day' : f.gives === 'number' ? 'number' : ''; }
  if (!/\d|today|วันนี้/i.test(t)) return ''; const r = readText(t, NONE), kind = r.wrong ? '' : typeOfRead(r); if (kind === 'date') return 'day';
  if (kind === 'number') return (`${r.cell} ${r.upTo || ''}`.match(/\d+(\.\d+)?/g) || []).every(isYear) ? 'year' : 'number';
  return !/\d/.test(t) ? '' : /\d{4}-\d|\d[/.]\d+[/.]\d{4}/.test(t) ? 'day' : /(?<!\d)(?:19|2[0-6])\d\d(?!\d)/.test(t) ? 'year' : 'figure';
}
/** A year in a column of days: "before 2024" is before its first day, "after 2024" after its last. */
function yearAsDays(r: Read): Read {
  const from = (n: string) => `${yearOf(Number(n))}-01-01`, to = (n: string) => `${yearOf(Number(n))}-12-31`; const half = (s: string) => { const m = s.match(/^(>=|<=|>|<) (\d+)$/); return m && isYear(m[2]) ? `${m[1]} ${m[1] === '>=' || m[1] === '<' ? from(m[2]) : to(m[2])}` : ''; };
  const one = r.cell.match(/^= (\d+)$/), two = r.cell.match(/^BTW( LO| RO)? (\d+) AND (\d+)$/); let cell = half(r.cell), upTo = r.upTo && half(r.upTo);
  if (one && isYear(one[1])) { cell = `>= ${from(one[1])}`; upTo = `<= ${to(one[1])}`; } if (two && isYear(two[2]) && isYear(two[3])) { cell = two[1] === ' LO' ? `> ${to(two[2])}` : `>= ${from(two[2])}`; upTo = two[1] === ' RO' ? `< ${from(two[3])}` : `<= ${to(two[3])}`; }
  return cell && upTo !== '' ? { cell, ...(upTo && { upTo }), note: 'a year among days is read as its days, from the first to the last' } : { ...r, texts: undefined, wrong: 'it stands among days and is not one. Write the whole day, such as 2025-01-31' };
}
const PERCENTS = 'other lines of this column are percentages, and "40%" is 0.4. Write the sign here too if it is one';
/** The conditions of one column, read together: what stands alone in its column is most often a slip. last: the table has a line for every other request. */
function readColumn(cells: Cell[], cx: Ctx, col: { term: string; path: string }, o: { collect: boolean; last: boolean; /** is the cell the line for every other request? */ other: (t: string) => boolean; /** is the number shown as a percentage? */ share: (i: number) => boolean }): Read[] {
  const { last } = o, asks = cells.map(v => (ANY.test(text(v)) ? '' : saysOf(v, cx))), many = (k: Says) => asks.filter(x => x === k).length, titled = cx.dates.has(col.path);
  // "1-5" typed into Excel becomes a date: a date among numbers and ranges is one of those. Years alone say nothing against days
  const dates = many('day'), others = many('number') + many('figure'), spoken = titled || dates > 0, typed = dates > 0 && others > 0 && others + (titled ? 0 : many('year')) >= dates;
  const first = cells.map((c): Read => { const t = text(c); if (o.other(t)) return { cell: '-', ...(o.collect ? { wrong: 'it has no meaning where every line that matches answers' } : { note: 'any value, since the lines above it are asked first' }) }; const r = readCondition(c, cx.words, typed, cx.dates); return ELSE.test(t) ? also(r, `read as the value "${t}". For every other request write "Else"`) : r; });
  const plainNumber = (r: Read) => !r.wrong && !r.uses?.length && typeOfRead(r) === 'number', numbers = first.filter(plainNumber), figures = (r: Read) => `${r.cell} ${r.upTo || ''}`.match(/\d+(\.\d+)?/g) || [];
  const days = !typed && (first.some(r => !r.wrong && !r.uses?.length && typeOfRead(r) === 'date') || (spoken && numbers.length > 0 && numbers.every(r => figures(r).every(isYear))));
  const reads = (days ? first.map(r => (plainNumber(r) ? yearAsDays(r) : r)) : first).map((r, i) => undecided(r, cells[i], cx, col));
  const compares = (r: Read) => !r.wrong && /^(!?BTW|[<>])/.test(r.cell), sized = reads.some(compares); const plainly = new Map(reads.flatMap(r => (r.cell[0] === '!' ? [] : r.texts || [])).map(x => [x.toLowerCase(), x]));
  const shares = reads.some((r, i) => o.share(i) || SHARE.test(r.note || '')), codes3 = cells.some(c => /^\d{3}$/.test(western(text(c))));
  // among names "Under 18" may be one of them; where numbers are in the majority a name is what stands out
  const isName = (r: Read) => !r.wrong && !!r.texts?.some(t => !/^\d/.test(western(t))), worded = (r: Read, i: number) => !days && compares(r) && plainNumber(r) && typeof cells[i] === 'string' && !/[<>≤≥≠=]/.test(cells[i] as string);
  const names = reads.some(worded) && reads.filter(isName).length > reads.filter(r => plainNumber(r) || compares(r) || r.texts?.some(t => /^\d/.test(western(t)))).length;
  const out = reads.map((r0, i): Read => {
    let r = r0; const c = cells[i]; if (names && worded(r, i)) r = also(r, 'read as a comparison with a number, though most lines of this column are names. For the text itself write it in quotes');
    if (shares && !o.share(i) && plainNumber(r) && !SHARE.test(r.note || '') && figures(r).some(n => Number(n) > 1)) r = also(r, PERCENTS);
    const pair = typeof c === 'string' ? western(text(c)).match(/^\d{3},(\d{3})$/) : null; if (pair && /^= \d+$/.test(r.cell) && pair[1] !== '000' && (codes3 || Number(pair[1]) % 50)) r = also(r, `read as the number ${r.cell.slice(2)}. For a list put a space after each comma`);
    if (!r.texts || r.wrong) return r; const x = r.texts[0];
    // "Not employed" beside "Employed": the value is written as the other lines write it
    const as = r.texts.length === 1 && r.cell[0] === '!' ? plainly.get(x.toLowerCase()) : undefined; if (as && as !== x) return { ...textsCell('!=', [as]), note: `every value but "${as}". For the value itself write it in quotes` };
    const among = days || (!typed && !numbers.length && titled && /\d/.test(western(x))); if (!((sized && !names) || among) || r.texts.every(t => NUM.test(t) || ISO.test(t))) return r;
    return /^\d/.test(western(x)) ? { ...r, wrong: `"${x}" stands among ${among ? 'days' : 'numbers'} and is not one` } : { ...r, note: r.note && r.note !== A_LIST ? r.note : `a text among ${among ? 'days' : 'numbers'}: it matches a request that sends exactly "${r.texts.join('" or "')}"` };
  });
  const all = [...new Set(out.flatMap(r => (r.wrong ? [] : r.texts || [])))], of = (is: (x: string) => boolean) => all.filter(is).length, figured = (x: string) => !NUM.test(x) && (/\d/.test(x) || FIGURE.test(x));
  const column: Column = { values: new Set(all.map(x => x.toLowerCase())), leads: of(x => (LEADS.test(x) && likeName(x)) || /^(ก่อน|หลัง)/.test(x)), dashes: of(x => DASH.test(x)), nots: of(x => NOT.test(x) || THAI_NOT.test(x)), words: cx.words, last }, codes = numbers.length <= of(figured);
  return out.map((r, i): Read => {
    if (!r.texts || r.wrong || (r.note && r.note !== A_LIST)) return r;
    for (const x of r.texts) { if (inQuotes(cells[i], x)) continue; const hint = r.texts.length > 1 && ELSE.test(x) ? x : hintIn(x, column) || (!codes && !days && figured(x) ? 'a number' : ''); if (hint) return { ...r, of: r.cell, note: `a guess: read as the text "${x}", since "${hint}" in it is not understood. For a comparison write one such as ">= 5", "5-10", "A, B" or "not A"; for the text itself write it in quotes` }; }
    return r;
  });
}
const PARTS_OF = wordsOf('(?:lower|lowest|higher|highest|greater|greatest|lesser|least|smaller|smallest|larger|largest|less|more|min|max|minimum|maximum|sum|total|average|avg|mean|difference|product|half|third|quarter|share|portion|percentage|percent|multiple|rest|remainder|double|twice|triple) (?:of|between)|twice|(?:half|double|triple) (?:the|a|an|of)|multipl(?:y|ied)(?: by)?|divided? by|% of|squared?');
const RECKONS = wordsOf('times|plus|minus|less(?! than)|percent|x|half|double|triple|over'), BY = wordsOf('times \\p{L}+|plus|minus|less(?! than)|percent of|x|(?:by|to) \\d[\\d.,]*%?|add|subtract|deduct'), CAPPED = /^(?:min|max|minimum|maximum|at least|at most|up to|capped at|not (?:more|less) than|ไม่เกิน|สูงสุด|ต่ำสุด|อย่างน้อย)[.:]?\s*\S{0,3}\d|\d\s*(?:min|max|minimum|maximum|or (?:more|less))\.?$/iu;
const RECKON_SIGN = /[\p{L}\p{N})]\s*[*×÷^√∑]\s*[\p{L}\p{N}(]|[=≈√∑]|\p{L}\s*[/+]\s*\d|\d\s*[/+]\s*\p{L}|\p{L}{2}\([^)]*[,;*/+]|(?<![\p{L}\d.])\d[\d.]*x\s+\p{L}|^(?:min|max|sum|avg|average|round|abs|if)\s*\(/iu, THAI_RECKON = /คูณ|หารด้วย|ผลรวม|ค่าเฉลี่ย|เท่าของ|\d\s*เท่า|ครึ่งหนึ่งของ|ร้อยละ|เปอร์เซ็นต์/, THAI_BY = /บวก|ลบ|หาร|ครึ่ง|รวม|เท่า/, OF_SHARE = /^\d[\d.,]*\s*%\s*\p{L}/u;
/** Does a text that a line gives look like a sum somebody meant? */
function reckons(t: string, words: Words, shares: number): boolean {
  const s = western(t); if (s.length > 1000) return false; if (PARTS_OF.test(s) || /%\s*of\s/i.test(s) || CAPPED.test(s) || RECKON_SIGN.test(s) || THAI_RECKON.test(s)) return true;
  const named = () => finderOf(words).some(({ re }) => { re.lastIndex = 0; const m = re.exec(s); return !!m && m[0].length < s.length; });
  return ((/\d/.test(s) || FIGURE.test(s)) && (BY.test(s) || THAI_BY.test(s))) || (OF_SHARE.test(s) && shares < 2) || ((RECKONS.test(s) || THAI_BY.test(s) || /%/.test(s)) && named());
}
/** The results of one column. */
type Result = ReturnType<typeof readResult> & { of?: string };
function readResults(cells: Cell[], cx: Ctx, share: (i: number) => boolean): Result[] {
  const reads = cells.map((c): Result => { const r = readResult(c, cx.words, cx.dates); return r.wrong ? { ...r, wrong: r.wrong + because(c, cx) } : r; }), offers = new Set(cells.filter(c => typeof c === 'string' && OF_SHARE.test(western(c)))).size, shares = reads.some((r, i) => share(i) || SHARE.test(r.note || ''));
  return reads.map((r, i): Result => {
    if (shares && !share(i) && !r.wrong && typeof r.value === 'number' && Math.abs(r.value) > 1 && !SHARE.test(r.note || '')) return also(r, PERCENTS);
    const c = cells[i]; if (typeof c !== 'string' || typeof r.value !== 'string' || r.wrong || r.note || r.uses || dateOf(western(c.trim())) || /^\s*["'“‘].*["'”’]\s*$/s.test(c)) return r; const t = text(c);
    return reckons(t, cx.words, offers) ? { ...r, of: t, note: `a guess: read as the text "${t}", though it looks like a calculation. Write one with the names of columns, such as "Income * 5"; for the text itself write it in quotes` } : r;
  });
}
/** What a note says beside its values: notes of one kind in a column are one row of the report. */
const kindOfNote = (n: string) => [...new Set(n.replace(/the formula .*?, which/gs, 'the formula, which').replace(/one of: .*/s, 'one of').replace(/"[^"]*"/g, '""').replace(/[-+]?\d[\d.,]*/g, '#').split('; '))].join('; ');
/** Says each kind of note once for a column, at its first cell, with the number of the others and where the first of them stand. */
function together(say: Say) {
  const had = new Map<string, { row: MapRow; more: string[] }>();
  return { say(col: string, at: string, source: string, kind: string, target: string, note: string, of?: string) { const k = `${kind}\n${col}\n${of === undefined ? kindOfNote(note) : `=${of}`}`, g = had.get(k); if (g) g.more.push(at); else had.set(k, { row: say(source, kind, target, 'partial', note), more: [] }); },
    end() { for (const { row, more } of had.values()) if (more.length) row.note += `. ${more.length} more ${more.length > 1 ? 'lines say' : 'line says'} the same: ${more.slice(0, 8).join(', ')}${more.length > 8 ? ', …' : ''}`; } };
}
const END = /\b(min|minimum|from|lower|low|start|max|maximum|to|upper|high|end)\b\.?|ต่ำสุด|สูงสุด|ขั้นต่ำ|ตั้งแต่|ถึง/gi;
/** What the table as a whole may mean other than it is read: said once, not for each cell. */
function doubts({ s, b, name, cols }: Found, say: Say) {
  const ins = cols.filter(c => c.role === 'if'); const at = (r: Row, i: number) => `${s.name}!${colName(i)}${r.at}`;
  if (b.gap) say(`${name}: an empty column between the others`, 'decision table', 'one table', 'partial', 'read as one table. Put two tables under each other, with an empty row between them');
  for (const c of cols) if (!b.head[c.i]) { const r = b.body.find(x => said(x.cells[c.i])); if (r) say(`${at(r, c.i)}: ${shown(r.cells[c.i])}`, 'column', '-', 'unmapped', 'the column has no name, so it is left out'); }
  const ends = new Map<string, Col[]>(); for (const c of ins) { const base = c.term.replace(END, '').replace(/\s+/g, ' ').trim().toLowerCase(); if (base !== c.term.toLowerCase() && b.body.every(r => /^(|-|\*)$/.test(text(r.cells[c.i] ?? null)) || side(text(r.cells[c.i] ?? null), NONE.words).kind !== 'text')) ends.set(base, [...(ends.get(base) || []), c]); }
  for (const cs of ends.values()) if (cs.length > 1) say(`${name}: ${cs.map(c => c.term).join(', ')}`, 'column', 'a value of its own', 'partial', 'they look like the two ends of a range, and each is asked as a value of the request. Write the range in one column, such as "18-65"');
  const c = ins[0]; const under = c && ins.length > 1 && b.body.find((r, k) => !said(r.cells[c.i]) && b.body.slice(0, k).some(x => said(x.cells[c.i]) && !ELSE.test(text(x.cells[c.i]))) && ins.slice(1).some(o => said(r.cells[o.i]) && !ANY.test(text(r.cells[o.i])))); if (under) say(`${at(under, c.i)}: blank`, 'condition', 'any value', 'partial', 'a blank cell is any value. If it stands for the value above it, merge the cells or repeat the value');
  // one cell merged over two columns is one value to the eye, and two in the table
  const over = new Set(s.across || []); for (const k of ['if', 'then']) { const cs = cols.filter(c => c.role === k), r = b.body.find(r => cs.some((c, j) => j > 0 && over.has(`${colName(c.i)}${r.at}`) && !ANY.test(text(r.cells[c.i])) && !ELSE.test(text(r.cells[c.i])))); const c = r && cs.find((c, j) => j > 0 && over.has(`${colName(c.i)}${r.at}`)); if (c) say(`${at(r!, c.i)}: ${shown(r!.cells[c.i])}`, k === 'if' ? 'condition' : 'result', 'each column', 'partial', 'a cell merged over several columns counts for each of them. Split it if it speaks of one'); }
  const slash = b.body.flatMap(r => r.cells.map((v, i) => ({ v, r, i }))).find(x => { const m = typeof x.v === 'string' && x.v.match(/(?:^|\D)(\d{1,2})[/.-](\d{1,2})[/.-]\d{4}/); return m && Number(m[1]) <= 12 && Number(m[2]) <= 12 && m[1] !== m[2]; }); if (slash) say(`${at(slash.r, slash.i)}: ${text(slash.v)}`, 'date', 'day / month / year', 'partial', 'the day is read before the month, here and in the other cells');
}
/** "Default" is a loan that is not paid back where the title says so, or the other values do: one that has no other meaning, two that may have
 *  one ("Current", "Closed"), or one of those under a title that speaks of a loan, an account or a payment. */
const DEFAULT = /^default[:.]?$/i, A_STATUS = /\b(?:loan|account|payment|repayment|credit|debt|contract|facility|card|mortgage|bureau)s?\b.*\bstatus\b|^status$|^สถานะ$|สถานะ.*(?:บัญชี|สินเชื่อ|หนี้|ชำระ|สัญญา|บัตร)/i, OF_LOANS = /^(?!.*\btype\b).*(?:\b(?:status|loan|account|payment|repayment|debt)s?\b|สถานะ|บัญชี|สินเชื่อ|หนี้|ชำระ)/i;
const ONLY_LOANS = /^(?:overdue|past due|delinquent|(?:non-?)?performing|npl|(?:written|charged)[ -]?off|write[ -]?off|charge[ -]?off|ค้างชำระ)$/i, ALSO_LOANS = /^(?:current|closed|settled|paid(?: (?:off|up))?|restructured|ปกติ|ปิดบัญชี(?:แล้ว)?)$/i;
const ofLoans = (title: string, values: string[]) => { const n = new Set(values.filter(t => ALSO_LOANS.test(t)).map(t => t.toLowerCase())).size; return A_STATUS.test(title) || values.some(t => ONLY_LOANS.test(t)) || n > 1 || (n > 0 && OF_LOANS.test(title)); };
function tableOf(f: Found, asked: { hitPolicy?: any }, all: Ctx, say: Say, sayCell: Say): T & { types: { term: string; path: string; type: string }[] } {
  const { s, b, key, name, cols } = f; const ins = cols.filter(c => c.role === 'if'), outs = cols.filter(c => c.role === 'then'), notes = cols.filter(c => c.role === 'note'); const where = (r: Row, i: number) => `${s.name}!${colName(i)}${r.at}: ${shown(r.cells[i] ?? null)}`;
  // a name means a column of this table before one of another
  const cx: Ctx = { words: new Map([...all.words, ...ins.concat(outs).flatMap(c => [[c.term.toLowerCase(), c.path], [c.path.toLowerCase(), c.path]] as [string, string][])]), dates: all.dates, says: all.says, holds: all.holds };
  const policy = String(asked.hitPolicy || b.hit || '').toUpperCase(); const hitPolicy = POLICY[policy] || 'FIRST'; if (policy && !POLICY[policy]) say(`${name}: hit policy ${policy}`, 'hit policy', 'FIRST', 'partial', 'not known; the first line that matches answers');
  // a loan in default is no line for every other request; under "Marital status" the word means every other request
  const status = new Set(ins.filter(c => { const ts = b.body.map(r => text(r.cells[c.i] ?? null)); return ofLoans(c.term, ts) || ts.some(t => ELSE.test(t) && !DEFAULT.test(t)); }).map(c => c.i)); const other = (t: string, c: Col) => ELSE.test(t) && !(DEFAULT.test(t) && status.has(c.i));
  const isElse = (r: Row) => ins.length > 0 && ins.some(c => other(text(r.cells[c.i] ?? null), c)) && ins.every(c => { const v = r.cells[c.i] ?? null; return other(text(v), c) || (ANY.test(text(v)) && shown(v) === text(v)); });
  const last = b.body.find(isElse);
  const body = b.body.filter(r => {
    if (![...ins, ...outs].some(c => said(r.cells[c.i]))) { sayCell(`${s.name}, row ${r.at}: ${textsOf(r).join(' | ').slice(0, 160)}`, 'text beside the tables', '-', 'unmapped', 'the row has no condition and no result'); return false; }
    if (r !== last && isElse(r)) { sayCell(`${s.name}, row ${r.at}: ${textsOf(r).join(' | ').slice(0, 160)}`, 'line', '-', 'unmapped', 'a second line for every other request: only the first one answers'); return false; } return true;
  });
  const word = last && ins.map(c => text(last.cells[c.i] ?? null)).find(t => /^(others?|(the )?rest|remaining|no match|default)$/i.test(t)); if (word) say(`${s.name}, row ${last!.at}: ${word}`, 'line', 'the line for every other request', 'partial', `it answers when no other line does, not only for the value "${word}"`);
  const after = last && hitPolicy === 'FIRST' ? body.length - 1 - body.indexOf(last) : 0; if (after > 0) say(`${s.name}, row ${last!.at}: ${textsOf(last!).join(' | ').slice(0, 160)}`, 'line', 'the line for every other request', 'partial', `it answers after the ${after} below it too. If the lines below it are not meant to answer, take them out`);
  const marked = new Set(s.shares || []), share = (rs: Row[], c: Col) => (i: number) => marked.has(`${colName(c.i)}${rs[i].at}`);
  const lines = body.filter(r => r !== last), reads = ins.map(c => readColumn(lines.map(r => r.cells[c.i] ?? null), cx, c, { collect: hitPolicy === 'COLLECT', last: !!last, other: t => other(t, c), share: share(lines, c) })), results = outs.map(c => readResults(body.map(r => r.cells[c.i] ?? null), cx, share(body, c)));
  const asks: T['asks'] = [], uses = new Set<string>(), nth = new Map(lines.map((r, i) => [r, i])), numeric = results.map(rs => rs.filter(o => typeof o.value === 'number' || o.uses).length * 2 > body.length), noted = together(sayCell);
  const rules = body.map((r, k) => {
    const n = nth.get(r) ?? -1, more: { name: string; cell: string }[] = [];
    const inputs = ins.map((c, j) => {
      if (r === last) return '_else_'; const x = reads[j][n], at = where(r, c.i); x.uses?.forEach(u => uses.add(u)); for (const v of (x.wrong ? [] : x.texts) || []) asks.push({ path: c.path, at, value: v });
      if (x.wrong) sayCell(at, 'condition', x.cell === '-' ? 'any value' : x.cell, 'unmapped', x.wrong); else if (x.note && x.note !== A_LIST) noted.say(`${c.i}`, `${colName(c.i)}${r.at}`, at, 'condition', x.cell + (x.upTo ? ` and ${x.upTo}` : ''), x.note, x.of);
      if (x.upTo) more.push({ name: c.path, cell: x.upTo }); return x.cell;
    });
    const outputs = outs.map((c, j) => {
      const x = results[j][k], at = where(r, c.i); x.uses?.forEach(u => uses.add(u)); const alone = typeof x.value === 'string' && !x.uses && numeric[j];
      if (x.wrong) sayCell(at, 'result', String(x.value ?? 'blank'), 'unmapped', x.wrong); else if (x.note || alone) noted.say(`${c.i}`, `${colName(c.i)}${r.at}`, at, 'result', String(x.value), x.note || 'a text among numbers', x.of); return x.value;
    });
    const note = notes.map(c => { const t = text(r.cells[c.i] ?? null); return t && NUMBERING.test(c.term) ? (/^\d+$/.test(t) ? '' : t) : t; }).filter(Boolean).join(' · ');
    return { id: `r${k + 1}`, inputs, outputs, ...(more.length && { more }), ...(note && { note }) };
  }); noted.end();
  const inputs = ins.map((c, j) => ({ name: c.path, label: c.term, type: oneType(reads[j].map(typeOfRead), false) })), outputs = outs.map((c, j) => ({ name: c.path, label: c.term, type: oneType(results[j].map((x, k) => (x.value === null ? '' : x.uses ? x.gives || 'number' : typeof x.value !== 'string' ? typeof x.value : dateLike(body[k].cells[c.i] ?? null) ? 'date' : 'string')), true) }));
  const open = rules.findIndex((r, k) => hitPolicy === 'FIRST' && k < rules.length - 1 && r.inputs.length > 0 && r.inputs.every(c => c === '-')), below = rules.slice(open + 1).filter(r => r.inputs[0] !== '_else_').length; if (open >= 0 && below) say(`${name}, line ${open + 1}`, 'line', 'read', 'partial', `it has no condition, so the ${below} below it never answer`);
  const empty = rules.flatMap((r, k) => (r.outputs.length > 0 && r.outputs.every(v => v === null) ? [body[k].at] : [])); if (empty.length) say(`${name}, row ${empty.slice(0, 20).join(', ')}`, 'line', 'read', 'partial', `${empty.length > 1 ? 'they give' : 'it gives'} no result`);
  const twice = (cs: Col[]) => new Set(cs.map(c => c.path)).size < cs.length, grid = [...ins, ...outs].find(c => isValue(c.term));
  const strange = IFS.test(b.head[cols[0]?.i] || b.head.find(Boolean) || '') && b.head.find(h => /^(or|else|หรือ)$/i.test(h));
  const problem = strange ? `"${strange}" above a column is not read. Write IF above what is asked and THEN above what is given, and give each choice a line of its own` : !outs.length ? 'no column is a result' : !ins.length ? 'no column is a condition' : grid ? `the column name "${grid.term}" is a value: this is a grid. Give each rule a line of its own` : twice(ins) || twice(outs) ? 'two columns have the same name' : '';
  const guess = (role: Role) => cols.filter(c => !c.sure && c.role === role).map(c => c.term).join(', '); const taken = [guess('then') ? `. Taken as results: ${guess('then')}` : guess('if') && `. Taken as conditions: ${guess('if')}`, guess('note') && `. Taken as notes, which decide nothing: ${guess('note')}`].filter(Boolean).join('');
  say(`${s.name}, row ${b.at}: ${name}`, 'decision table', `decision table "${name}"`, problem ? 'unmapped' : taken ? 'partial' : 'mapped', problem || `${rules.length} lines, ${ins.length} conditions, ${outs.length} results${taken}`);
  // what stands under IF or THEN and decides nothing is always named
  for (const c of cols) { const over = b.group?.[c.i] || ''; if (c.sure && c.term && (c.role === 'note' || c.role === 'skip') && (IFS.test(over) || THENS.test(over))) say(`${s.name}, row ${b.at}: ${c.term}`, 'column', c.role === 'note' ? 'a note' : '-', 'mapped', `it stands under ${over} and is no ${IFS.test(over) ? 'condition' : 'result'}: ${c.role === 'skip' ? 'left out' : NUMBERING.test(c.term) ? 'it numbers the lines' : 'kept as a note of each line'}`); }
  doubts(f, say);
  const read: TableRead = { key, name, sheet: s.name, at: b.at, lines: rules.length, hitPolicy, columns: cols.map(c => ({ title: c.term, path: c.path, role: c.role, sure: c.sure, sample: [...new Set(b.body.map(r => shown(r.cells[c.i] ?? null)).filter(Boolean))].slice(0, 3).join(' · ').slice(0, 80) })) };
  const given = new Map(outs.map((c, j) => [c.path, results[j].some(x => x.uses) ? null : new Set(results[j].flatMap(x => (x.value === null ? [] : [String(unquoted(x.value))])))]));
  return { read, rule: { name, type: 'DECISION_TABLE', definition: { hitPolicy, inputs, outputs, rules } }, needs: problem ? [] : [...new Set([...ins.map(c => c.path), ...uses])], gives: problem ? [] : outs.map(c => c.path), asks: problem ? [] : asks, given,
    types: [...ins.map((c, j) => ({ term: c.term, path: c.path, type: inputs[j].type })), ...outs.map((c, j) => ({ term: c.term, path: c.path, type: outputs[j].type }))] };
}
const dateLike = (c: Cell) => (!!c && typeof c === 'object' ? 'date' in c : typeof c === 'string' && !!dateOf(western(c)));
/** A table runs after the tables whose results it asks for or works with. */
function inOrder(tables: T[], say: Say): T[] {
  const steps: T[] = []; let rest = tables.filter(t => t.gives.length);
  while (rest.length) {
    const next = rest.find(t => !rest.some(o => o !== t && o.gives.some(g => t.needs.includes(g) && !t.gives.includes(g))));
    if (!next) { say(rest.map(t => t.read.name).join(', '), 'order of steps', 'the order of the workbook', 'partial', 'these tables use the results of one another'); steps.push(...rest); break; }
    steps.push(next); rest = rest.filter(x => x !== next);
  }
  return steps;
}
/** A text asked of a result that no line gives would never match: most often it is written another way. */
function checkAsked(steps: T[], say: Say) {
  for (const t of steps) {
    // what the other tables give is put together once for each column asked, not for each of its texts: both may have thousands
    const known = new Map<string, { of: string; all: Set<string>; low: Map<string, string> } | null>(); const givenAs = (path: string) => {
      const by = steps.filter(o => o !== t && o.gives.includes(path)), sets = by.map(o => o.given.get(path)); if (!by.length || sets.some(x => !x)) return null;
      const all = new Set(sets.flatMap(x => [...x!])), low = new Map<string, string>(); for (const v of all) { const k = v.toLowerCase(); if (!low.has(k)) low.set(k, v); } return { of: by.map(o => `"${o.read.name}"`).join(', '), all, low };
    };
    for (const a of t.asks) {
      let g = known.get(a.path); if (g === undefined) known.set(a.path, g = givenAs(a.path)); if (!g || g.all.has(a.value)) continue;
      const near = g.low.get(a.value.toLowerCase()); say(a.at, 'condition', a.value, 'partial', `no line of ${g.of} gives "${a.value}"${near ? `; it gives "${near}"` : ''}`);
    }
  }
}
/** The last table with a column named as a decision says what the product decided: without it every request would count as approved. */
function outcomeOf(steps: T[], name: string, say: Say) {
  const found = [...steps].reverse().map(t => { const d = t.rule.definition; const i = d.hitPolicy === 'FIRST' ? d.outputs.findIndex((o: any) => OUTCOME.test(o.label) && o.type === 'string') : -1; return i >= 0 && t.given.get(d.outputs[i].name) && new Set(d.rules.map((r: any) => r.outputs[i])).size <= 12 ? { t, i } : null; }).find(Boolean);
  if (!found) { if (steps.length) say(name, 'outcome of the product', 'Approve', 'partial', 'no result is named Decision, Outcome or Result, so every request counts as approved until a line says otherwise'); return; }
  const d = found.t.rule.definition, table = found.t.read.name; for (const r of d.rules) if (typeof r.outputs[found.i] === 'string') r.decision = unquoted(r.outputs[found.i]);
  say(`${table}: ${d.outputs[found.i].label}`, 'outcome of the product', d.outputs[found.i].name, 'mapped', [...new Set(d.rules.map((r: any) => r.decision).filter(Boolean))].join(', '));
  const none = d.rules.flatMap((r: any, k: number) => (r.decision ? [] : [k + 1])); if (none.length) say(`${table}, line ${none.slice(0, 20).join(', ')}`, 'outcome of the product', 'Approve', 'partial', 'without a decision the request counts as approved');
  if (!d.rules.some((r: any) => r.inputs.every((c: string) => c === '_else_' || c === '-') && !r.more)) say(table, 'outcome of the product', 'Approve', 'partial', 'no line starts with "Else": a request that no line answers counts as approved');
}
export const excel: Importer = {
  key: 'excel', name: 'Excel workbook of decision tables', formats: ['.xlsx', '.xlsm', '.csv'],
  detect: (txt: string) => txt.startsWith(MARK),
  assumptions: [
    'One table for each block of rows. An empty row ends a table, and an empty column parts two tables that stand beside each other; a single text above the column names is its name, else the sheet gives the name.',
    'IF (or Condition, Input) and THEN (or Action, Result, Output) above the columns say what is asked and what is given. Without them the last columns with plain values are taken as results, and you can change that before the project is made.',
    'Conditions: a value, a list (A, B), a range (18-65, 18 to 65, [18..65), >= 600 and < 700), >= <= > < <>, 700+, 65 and above, not X, empty, "-" or a blank cell for any value. "Else" or "Otherwise" in the first condition is the line that answers when no other does.',
    'A merged cell counts for every row it covers. Lines are read from the top and the first that matches answers, unless a row says "Hit policy: Collect".',
    'Results: a value, or a formula with the names of columns, such as Income * 5 or MIN(Income * 5, 50000). Functions: IF, MIN, MAX, SUM, ROUND, AND, OR, DAYS, MONTHS, YEARS, DATE, TODAY, LEFT, RIGHT, MID, LEN, UPPER, LOWER, TRIM. A formula with any other function is listed.',
    'A column name can carry its data path: Monthly income [applicant.income]. The same name is the same data in every table, in capitals or not.',
    'A table that uses the result of another runs after it. Each table is one step of the product.',
    'A sheet of test cases (columns named "Expected …") becomes the cases of the product and is run against it at once.',
    'Not read: macros, formulas that point at other cells (their last value is taken), colours, hidden meaning in notes, grids with values as column names. What is not read is listed, and so is a text that looks like a comparison or a calculation; put it in quotes to say that it is a text.',
  ],
  parse(txt: string, opts: { name?: string; fieldMap?: any } = {}): ExcelPlan {
    // what is said of the workbook and of whole tables comes before the rows for single cells
    const sheets = sheetsOf(txt), report: MapRow[] = [], single: MapRow[] = []; const into = (rows: MapRow[]): Say => (source, kind, target, status, note = '') => { const row = { source, kind, target, status, note }; rows.push(row); return row; }, say = into(report), sayCell = into(single);
    const tests: { s: Sheet; b: Block }[] = [], found: { s: Sheet; b: Block }[] = [];
    for (const s of sheets) {
      const { blocks, left } = blocksOf(s); const holds = s.rows.some(r => filled(r));
      if (!blocks.length) say(`Sheet "${s.name}"`, 'sheet', '-', holds ? 'unmapped' : 'mapped', holds ? 'no table was found in it' : 'empty');
      else for (const l of left) sayCell(`${s.name}, row ${l.at}: ${l.text.slice(0, 160)}`, 'text beside the tables', '-', 'unmapped', l.why || 'not part of a table');
      if (s.hidden && blocks.length) say(`Sheet "${s.name}"`, 'sheet', 'read', 'partial', 'the sheet is hidden in the workbook');
      if (s.unseen && blocks.length) say(`${s.name}: ${s.unseen.slice(0, 20).join(', ')}`, 'sheet', 'read', 'partial', 'hidden in the workbook, and read like the others');
      if (s.struck && blocks.length) say(`${s.name}: ${s.struck.slice(0, 20).join(', ')}`, 'sheet', 'read', 'partial', 'crossed out in the workbook, and read like the others');
      for (const b of blocks) (holdsCases(b, s.name) ? tests : found).push({ s, b });
    }
    // the words of the whole workbook: a condition may be compared with a column of another table
    const map = opts.fieldMap?.tables, told = (key: string): any => (map && typeof map === 'object' && Object.prototype.hasOwnProperty.call(map, key) && map[key]) || {}, keys = new Set<string>();
    const read = found.map(({ s, b }) => {
      let key = `${s.name}!${b.at}`; if (keys.has(key)) key = `${s.name}!${colName(b.col)}${b.at}`; keys.add(key); const chosen = Array.isArray(told(key).roles) ? told(key).roles : [], r = rolesOf(b);
      // a person corrects one column: what is guessed of the others stays a guess
      return { key, titles: r.titles, roles: b.head.map((h, i) => { const role = h && ROLES.includes(chosen[i]) ? (chosen[i] as Role) : null; return { role: role || r.roles[i], sure: !!role || !r.guessed.has(i) }; }) };
    });
    const spell = speller([...found.flatMap(({ s, b }, k) => read[k].titles.map((h, i): Head => { const { role } = read[k].roles[i]; return { h, at: `${s.name}!${colName(i)}${b.at}`, table: k, ...((role === 'if' || role === 'then') && { asks: role === 'if' }) }; })), ...tests.flatMap(({ s, b }, k) => headsOf(b, found.length + k, s.name))], say);
    // dayTitled: columns whose title says days. "To date" alone does so beside "From date", though "Income to date" does not
    const all: Ctx = { words: new Map(), dates: new Set(), says: new Map() }, dayTitled = new Set<string>(), seen = new Map<string, number>();
    const planned = found.map(({ s, b }, k): Found => {
      const per = found.filter(x => x.s === s).length; const base = (b.title || (per > 1 ? `${s.name} (row ${b.at})` : s.name)).slice(0, 120); const n = (seen.get(base) || 0) + 1; seen.set(base, n);
      const cols = b.head.map((_h, i): Col => ({ ...spell(read[k].titles[i] || ''), i, ...read[k].roles[i] }));
      for (const c of cols) if ((c.role === 'if' || c.role === 'then') && c.path) { all.words.set(c.term.toLowerCase(), c.path); all.words.set(c.path.toLowerCase(), c.path); if (dayTitle(c.term) || /^to[\s_-]*date$/i.test(c.term)) dayTitled.add(c.path); }
      return { s, b, key: read[k].key, name: n > 1 ? `${base} (${n})` : base, cols };
    });
    // does a column hold days? Its cells say so, in all tables and in the test cases
    const columns = new Map<string, Seen>(), pairs: [string, string][] = [], heard = new Map<string, Tells | null>(); const at = (p: string) => { let x = columns.get(p); if (!x) columns.set(p, x = { titles: new Set(), says: { day: 0, year: 0, number: 0, figure: 0, '': 0 }, days: 0, numbers: 0 }); return x; };
    const tells = (v: Cell, asks: boolean) => { const k = typeof v === 'string' ? `${asks}${v}` : ''; if (!k) return tellsOf(v, all.words, asks, dayTitled); let x = heard.get(k); if (x === undefined) heard.set(k, x = tellsOf(v, all.words, asks, dayTitled)); return x; };
    for (const { b, cols } of planned) for (const c of cols) if ((c.role === 'if' || c.role === 'then') && c.path) {
      const x = at(c.path); x.titles.add(c.term);
      for (const r of b.body) {
        const v = r.cells[c.i] ?? null; x.says[saysOf(v, all)]++; const y = tells(v, c.role === 'if'); if (!y) continue; if (y.own === 'day') x.days++; else if (y.own) x.numbers++;
        for (const p of y.days) at(p).days++; for (const p of y.numbers) at(p).numbers++; for (const p of y.beside) pairs.push([c.path, p]); pairs.push(...y.apart); y.alike.forEach((p, i) => { if (i) pairs.push([y.alike[0], p]); });
      }
    }
    for (const { s, b } of tests) headsOf(b, 0, s.name).forEach((h, i) => { if (h.h && h.asks !== undefined) { const x = at(spell(h.h).path); for (const r of b.body) x.says[saysOf(r.cells[i] ?? null, all)]++; } });
    all.holds = holdsOf(columns, pairs); for (const [p, h] of all.holds) if (h.kind === 'day') all.dates.add(p);
    const tables = planned.map(f => tableOf(f, told(f.key), all, say, sayCell)); const terms = new Map<string, { term: string; path: string; type: string }>();
    for (const c of tables.flatMap(t => t.types)) { const old = terms.get(c.path); if (!old || (old.type === 'text' && c.type !== 'string')) terms.set(c.path, { term: old?.term || c.term, path: c.path, type: c.type === 'string' ? 'text' : c.type }); }
    const steps = inOrder(tables, say), twice = new Map<string, string[]>(); for (const t of steps) for (const g of t.gives) twice.set(g, [...(twice.get(g) || []), t.read.name]);
    for (const [g, by] of twice) if (by.length > 1) say(`${terms.get(g)?.term || g}: ${by.join(', ')}`, 'result', g, 'partial', `given by ${by.length} tables; the last one that answers stays`);
    checkAsked(steps, sayCell); const name = opts.name || 'Imported workbook'; outcomeOf(steps, opts.name || 'The workbook', say);
    const cases = tests.flatMap(({ s, b }) => {
      const r = readCases(b, h => spell(h).path); say(`${s.name}, row ${b.at}`, 'test cases', 'cases of the product', 'mapped', `${r.cases.length} cases`); for (const o of r.odd) sayCell(`${s.name}!${o.at}`, 'test cases', '-', 'unmapped', o.why);
      const lone = answersOf(b).map((e, i) => (e ? b.head[i] : '')).filter(h => h && !twice.has(spell(expectedOf(h) || h).path)); for (const h of lone) say(`${s.name}, row ${b.at}: ${h}`, 'test cases', '-', 'unmapped', 'no table gives this result. If this is a decision table, write IF and THEN above its columns'); return r.cases;
    });
    const used = new Set(steps.flatMap(t => t.needs));
    return { importer: 'excel', name, topics: steps.length ? [{ name, goal: '', steps: steps.map(t => ({ name: t.read.name, rules: [t.rule] })) }] : [],
      words: [...terms.values()].filter(t => used.has(t.path) || twice.has(t.path)), report: [...report, ...single], tables: tables.map(t => t.read), cases };
  },
};
