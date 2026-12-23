// Excel workbooks (.xlsx, .csv) of decision tables. The file becomes a list of sheets first (workbookText), then the
// importer reads each block of rows as one table: a title, IF / THEN above the columns when the author gave them, one row
// of column names, then one line per rule. A sheet of test cases becomes the cases of the product.
// What had to be guessed is "partial" in the report and can be put right column by column (opts.fieldMap.tables).
import ExcelJS from 'exceljs';
import type { Importer, ImportPlan, MapRow, PlanRule } from './types.js';
import { pathOf } from './dmn.js';
import { ValidationError } from '../../utils/errors.js';

type Cell = string | number | boolean | null | { date: string } | { formula: string; value: any };
export type Sheet = { name: string; rows: Cell[][]; hidden?: boolean };
export type Role = 'if' | 'then' | 'note' | 'skip';
/** What the reader made of a table, for the person who checks it: `sure` is false where the role of the column was guessed. */
export type TableRead = { key: string; name: string; sheet: string; at: number; lines: number; hitPolicy: string; columns: { title: string; path: string; role: Role; sure: boolean; sample: string }[] };
const MARK = '{"workbook":';
const LIMIT = { sheets: 60, rows: 5000, columns: 120, cells: 400_000 };

// ---- the file
const isDate = (v: any): v is Date => v instanceof Date;
const day = (d: Date) => (isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10));
function plain(v: any): Cell {
  if (v === null || v === undefined) return null;
  if (isDate(v)) return { date: day(v) };
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((t: any) => t.text).join('');
    if (v.formula !== undefined || v.sharedFormula !== undefined) { const r = v.result; return { formula: String(v.formula ?? v.sharedFormula), value: r === undefined || r === null || r?.error ? null : isDate(r) ? day(r) : typeof r === 'object' ? String(r.text ?? '') : r }; }
    if (v.error) return null;
    if (v.text !== undefined) return typeof v.text === 'object' ? plain(v.text) : String(v.text);   // a link
    return String(v);
  }
  return typeof v === 'string' ? v.replace(/\u00a0/g, ' ').trim() : v;
}
/** What the parts of the file say they unpack to: a small file may hold gigabytes. */
function unpacked(buf: Buffer): number { let n = 0; for (let i = buf.indexOf('PK\x01\x02', 0, 'latin1'); i >= 0 && i + 28 <= buf.length; i = buf.indexOf('PK\x01\x02', i + 46, 'latin1')) n += buf.readUInt32LE(i + 24); return n; }
/** The workbook as text, so every importer reads the same kind of thing. */
export async function workbookText(buf: Buffer, fileName = ''): Promise<string> {
  if (unpacked(buf) > 200 * 1024 * 1024) throw new ValidationError('The workbook is too large to read as decision tables. Keep long lists as data sets');
  const wb = new ExcelJS.Workbook();
  try {
    if (/\.csv$/i.test(fileName)) { const { Readable } = await import('node:stream'); await wb.csv.read(Readable.from(buf.toString('utf8').replace(/^\ufeff/, '')), { map: (v: any) => { const t = String(v ?? '').trim(); return t !== '' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(t) ? Number(t) : t; } } as any); }
    else await wb.xlsx.load(buf as any);
  } catch { throw new ValidationError(`${fileName || 'The file'} could not be opened as an Excel workbook. Save it as .xlsx without a password and try again`); }
  if (wb.worksheets.length > LIMIT.sheets) throw new ValidationError(`The workbook has ${wb.worksheets.length} sheets. At most ${LIMIT.sheets} are read at once`);
  let cells = 0; const sheets: Sheet[] = [];
  for (const ws of wb.worksheets) {
    const rows: Cell[][] = [];
    if (ws.rowCount > LIMIT.rows && ws.actualRowCount > LIMIT.rows) throw new ValidationError(`Sheet "${ws.name}" has ${ws.actualRowCount} rows. At most ${LIMIT.rows} are read; keep long lists as a data set`);
    ws.eachRow({ includeEmpty: false }, (row, n) => {
      if (n > LIMIT.rows * 2) return;
      const out: Cell[] = [];
      row.eachCell({ includeEmpty: false }, (c, i) => { if (i <= LIMIT.columns) { out[i - 1] = plain(c.value); cells++; } });
      rows[n - 1] = Array.from(out, x => x ?? null);
    });
    if (cells > LIMIT.cells) throw new ValidationError('The workbook is too large to read as decision tables. Keep long lists as data sets');
    sheets.push({ name: ws.name || `Sheet ${sheets.length + 1}`, rows: Array.from(rows, r => r ?? []), ...(ws.state !== 'visible' && ws.state && { hidden: true }) });
  }
  return `${MARK}${JSON.stringify(sheets)}}`;
}
export const isWorkbook = (buf: Buffer, fileName = '') => /\.(xlsx|xlsm|csv)$/i.test(fileName) || (buf[0] === 0x50 && buf[1] === 0x4b && buf.includes('xl/workbook.xml'));

// ---- what a cell says
const text = (c: Cell): string => (c === null || c === undefined ? '' : typeof c === 'object' ? ('date' in c ? c.date : c.value === null ? '' : String(c.value)) : String(c)).replace(/\s+/g, ' ').trim();
const NUM = /^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$|^-?\.\d+$/;
const plainNum = (s: string) => String(Number(s.replace(/,/g, '')));
const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** 2025-01-31 or 31/01/2025 (day first; a year of the Buddhist era counts as such) as 2025-01-31; '' when it is no date. */
export function dateOf(s: string): string {
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/), d = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/); if (!m && !d) return '';
  let [y, mo, da] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [Number(d![3]), Number(d![2]), Number(d![1])]; if (y > 2400) y -= 543;
  const x = new Date(Date.UTC(y, mo - 1, da)); return x.getUTCMonth() === mo - 1 && x.getUTCDate() === da ? day(x) : '';
}
type Side = { v: string; kind: 'number' | 'date' | 'word' | 'text'; note?: string };
/** One value of a comparison: a number (with or without thousands, "40%" as 0.4), a date, another column, or a text. */
function side(s: string, words: Map<string, string>): Side {
  const t = s.trim(); const n = t.replace(/^(THB|฿|\$|USD)\s*/i, '').replace(/\s*(THB|บาท|baht)$/i, '');
  if (NUM.test(n)) return { v: plainNum(n), kind: 'number' };
  if (/^-?\d+(\.\d+)?\s*%$/.test(n)) { const v = Number((parseFloat(n) / 100).toPrecision(12)); return { v: String(v), kind: 'number', note: `${n} is read as ${v}` }; }
  const d = dateOf(t); if (d) return { v: d, kind: 'date' };
  const w = words.get(t.toLowerCase()); if (w) return { v: w, kind: 'word' };
  return { v: t, kind: 'text' };
}
const OPS: [RegExp, string][] = [
  [/^(>=|=>|≥|at least|not less than|no less than|from|minimum|min|ตั้งแต่|ไม่น้อยกว่า|ไม่ต่ำกว่า|มากกว่าหรือเท่ากับ)\s*/i, '>='], [/^(<=|=<|≤|at most|not more than|no more than|up to|maximum|max|ไม่เกิน|ไม่มากกว่า|น้อยกว่าหรือเท่ากับ)\s*/i, '<='],
  [/^(<>|!=|≠|not equal to|is not|not|ไม่ใช่|ไม่เท่ากับ)\s*/i, '!='], [/^(>|more than|greater than|over|above|after|มากกว่า|เกิน)\s*/i, '>'], [/^(<|less than|under|below|before|น้อยกว่า|ต่ำกว่า)\s*/i, '<'], [/^(=|is|equals?|เท่ากับ)\s*/i, '='],
];
/** A symbol always starts a comparison; a word does when a space or a number follows it ("over 30", "ไม่เกิน 30", not "Island"). */
function opOf(t: string): { op: string; rest: string } | null {
  for (const [re, op] of OPS) { const m = t.match(re); if (!m) continue; const w = m[1], rest = t.slice(m[0].length); if (/^[a-z ]+$/i.test(w) && !/^\s/.test(t.slice(w.length)) && !/^\d/.test(rest)) continue; return { op, rest: rest.trim() }; }
  return null;
}
const ANY = /^(|-|–|—|\*|any|all|n\/a|ทั้งหมด|ทุกค่า|ไม่ระบุ)$/i, ELSE = /^(else|otherwise|default|_else_|others?|all others?|อื่น ?ๆ|กรณีอื่น ?ๆ?)$/i;
export type Read = { cell: string; upTo?: string; note?: string; wrong?: string };
/** The condition in a cell, in the language of decision tables. `wrong`: it cannot be read, so the line would never apply as meant. */
export function readCondition(c: Cell, words: Map<string, string> = new Map(), numeric = false): Read {
  if (typeof c === 'number' || typeof c === 'boolean') return { cell: `= ${c}` };
  if (c && typeof c === 'object') {
    if ('date' in c) return { cell: `= ${c.date}`, ...(numeric && { wrong: `Excel turned this cell into the date ${c.date}. Type it in the workbook as text, such as "1 to 5"` }) };
    return c.value === null ? { cell: '-', wrong: `the formula ${c.formula} has no kept value` } : { ...readCondition(typeof c.value === 'string' ? c.value.trim() : c.value, words, numeric), note: 'the value of a formula, which is not worked out again' };
  }
  const t = text(c); if (ANY.test(t)) return { cell: '-' };
  if (/^(blank|empty|null|is empty|is blank|ว่าง|ไม่มีค่า)$/i.test(t)) return { cell: 'null' };
  if (/^(not (blank|empty|null)|has a value|is not (empty|blank)|มีค่า|ไม่ว่าง)$/i.test(t)) return { cell: '!null' };
  if (/^".*"$/.test(t) && !t.slice(1, -1).includes('"')) return { cell: `= ${t}` };
  const range = (a: string, b: string, over: boolean, under: boolean): Read | null => {
    const x = side(a, words), y = side(b, words); const note = [x.note, y.note].filter(Boolean).join('; ') || undefined;
    if (x.kind === 'number' && y.kind === 'number') { if (Number(x.v) > Number(y.v)) return { cell: '-', wrong: `${t}: the first number is the larger one` }; return over && under ? { cell: `> ${x.v}`, upTo: `< ${y.v}`, note } : { cell: `${over ? 'BTW LO' : under ? 'BTW RO' : 'BTW'} ${x.v} AND ${y.v}`, note }; }
    if (x.kind === 'date' && y.kind === 'date') return x.v > y.v ? { cell: '-', wrong: `${t}: the first date is the later one` } : { cell: `${over ? '>' : '>='} ${x.v}`, upTo: `${under ? '<' : '<='} ${y.v}` };
    return null;
  };
  // [18..65], (0..100], 18-65, 18 – 65, 18 to 65, 18 ถึง 65, 20 to under 30
  const b = t.match(/^([[(\]])\s*(.+?)\s*(?:\.\.|,|;|\bto\b)\s*(.+?)\s*([\])[])$/i); if (b) { const r = range(b[2], b[3], b[1] !== '[', b[4] !== ']'); if (r) return r; }
  const r1 = t.match(/^(?:between\s+|from\s+|ระหว่าง\s*|ตั้งแต่\s*)?(over\s+)?(.+?)\s*(?:\.\.\.?|–|—|~|\bto\b|\band\b|ถึง|(?<=[\d%])\s*-)\s*(under\s+)?(.+)$/i);
  if (r1 && !opOf(r1[2])) { const r = range(r1[2], r1[4], !!r1[1], !!r1[3]); if (r) return r; }
  // >= 600 and < 700
  const two = t.match(/^([<>≥≤=]+)\s*([^<>≥≤=]+?)\s*(?:,|&|&&|\band\b|และ)\s*([<>≥≤=]+)\s*([^<>≥≤=]+)$/i);
  if (two) {
    const p = [opOf(two[1] + two[2]), opOf(two[3] + two[4])]; const lo = p.find(x => x?.op[0] === '>'), hi = p.find(x => x?.op[0] === '<');
    if (lo && hi) { const r = range(lo.rest, hi.rest, lo.op === '>', hi.op === '<'); if (r) return r; }
    return { cell: '-', wrong: `${t} is not read` };
  }
  const o = opOf(t); const rest = o ? o.rest : t; const op = o?.op || '=';
  if (!rest) return { cell: '-', wrong: `${t}: the value is missing` };
  if (/^[<>]/.test(op)) {
    // "Maximum plan", "After sales" are values: a word compares only with a number, a date or a column
    const v = side(rest, words); if (v.kind === 'text') { const f = asFormula(rest, words); if (!f && !/^[<>≥≤=]/.test(t) && !/\d/.test(rest)) return { cell: `= ${t}` }; return f ? { cell: `${op} ${f}` } : { cell: `${op} ${rest}`, wrong: `"${rest}" is not a number, a date or another column` }; }
    return { cell: `${op} ${v.v}`, note: v.note };
  }
  // a list: "A, B", "A; B", one per line; a number with thousands is one number
  if (/[,;]/.test(rest) && !NUM.test(rest)) {
    const xs = rest.split(/\s*[,;]\s*/).map(x => x.trim()).filter(Boolean).map(x => { const v = side(x, words); return v.kind === 'text' || v.kind === 'word' ? x : v.v; });
    return { cell: `${op === '!=' ? '!IN' : 'IN'} ${xs.join(', ')}`, note: 'a list of values' };
  }
  const v = side(rest, words); if (v.kind === 'number' || v.kind === 'date') return { cell: `${op} ${v.v}`, note: v.note };
  return { cell: `${op} ${rest}` };
}
/** "Income * 0.8", "Income x 5 - Debt" with the names of columns: the same with their data paths; '' when anything else is in it. */
function asFormula(s: string, words: Map<string, string>): string {
  let out = s.replace(/×/g, '*').replace(/÷/g, '/').replace(/(\d+(?:\.\d+)?)\s*%/g, (_m, n) => String(Number((Number(n) / 100).toPrecision(12)))); let left = out.toLowerCase(); let hit = false;
  for (const [w, p] of [...words].sort((a, b) => b[0].length - a[0].length)) { const re = new RegExp(`(?<![\\p{L}\\p{N}_.])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_])`, 'giu'); if (re.test(left)) { hit = true; out = out.replace(re, `\u0001${p}\u0001`); left = left.replace(re, ' '); } }
  left = left.replace(/(?<=[\d\s)])x(?=[\d\s(])/g, '*');
  return hit && /[*/+-]/.test(left) && !/[^\d\s.*/+()-]/.test(left) ? out.replace(/(?<=[\d\s)\u0001])x(?=[\d\s(\u0001])/g, '*').replace(/\u0001/g, '') : '';
}
/** What a line gives in a result cell. */
export function readResult(c: Cell, words: Map<string, string> = new Map()): { value: any; note?: string; wrong?: string } {
  if (c === null || c === undefined) return { value: null };
  if (typeof c === 'object') return 'date' in c ? { value: c.date } : c.value === null ? { value: null, wrong: `the formula ${c.formula} has no kept value` } : { value: c.value, note: `the value of the formula ${c.formula}, which is not worked out again` };
  if (typeof c !== 'string') return { value: c };
  const t = c.trim(); if (t === '' || t === '-') return { value: null };
  if (/^(true|false)$/i.test(t)) return { value: /^true$/i.test(t) };
  if (/^=/.test(t)) { const f = asFormula(t.slice(1).trim(), words); return f ? { value: f, note: 'worked out for each request' } : { value: t, wrong: `${t} is not read` }; }
  const f = asFormula(t, words); if (f) return { value: f, note: 'worked out for each request' };
  const v = side(t, words); if (v.kind === 'number' && !/^0\d/.test(t)) return { value: Number(v.v), note: v.note };
  // a text that names a column would be worked out as that column: the quotes keep it a text
  return { value: v.kind === 'word' ? `"${t}"` : t };
}

// ---- the tables in a sheet
const IFS = /^(if|when|conditions?|inputs?|criteria|given|เงื่อนไข|ถ้า|ข้อมูลเข้า)$/i, THENS = /^(then|actions?|results?|outputs?|decisions?|conclusions?|expected( results?)?|ผล|ผลลัพธ์|ผลลัพท์|แล้ว|ข้อมูลออก)$/i;
const AS_THEN = /^(?:=>|->|→|⇒|then\s*[:\-]|results?\s*[:\-]|outputs?\s*[:\-]|out\s*[:\-]|action\s*[:\-])\s*(.+)$|^(.+?)\s*\((?:result|output|out|action|ผลลัพธ์)\)$/i, AS_IF = /^(?:if|when|input|in|condition)\s*[:\-]\s*(.+)$|^(.+?)\s*\((?:input|condition|เงื่อนไข)\)$/i;
const NOTES = /^(no\.?|#|id|rule|line|row|(rule|line|row)[ _-]?(id|no\.?|name|number|#)|seq\.?|sequence|ลำดับ(ที่)?|ข้อ(ที่)?|remarks?|notes?|comments?|descriptions?|explanation|reference|หมายเหตุ|คำอธิบาย|อ้างอิง)$/i;
/** "Line", "Rule" and "ID" alone may be a result (a credit line): they number the rows only as the first column. */
const AMBIGUOUS = /^(id|rule|line|row)$/i;
const NUMBERING = /^(no\.?|#|id|rule|line|row|(rule|line|row)[ _-]?(id|no\.?|name|number|#)|seq\.?|sequence|ลำดับ(ที่)?|ข้อ(ที่)?)$/i;
const OUTCOME = /^(final |credit |system )?(decision|outcome|result|recommendation|approval)( result| outcome| status| code)?$|^ผล(การ)?(พิจารณา|อนุมัติ|ตัดสิน)/i;
const HIT = /^hit ?policy\s*[:=]?\s*(.*)$/i, POLICY: Record<string, string> = { U: 'FIRST', UNIQUE: 'FIRST', F: 'FIRST', FIRST: 'FIRST', A: 'FIRST', ANY: 'FIRST', C: 'COLLECT', COLLECT: 'COLLECT', ALL: 'COLLECT', 'RULE ORDER': 'COLLECT', R: 'COLLECT' };
const CASES = /(^|[^a-z])(test ?)?cases?([^a-z]|$)|^tests?$|กรณีทดสอบ/i, EXPECTED = /^(?:expected|expect|exp|คาดหวัง|ผลที่คาด)[\s:_.-]+(.+)$/i, CASE_NAME = /^(case|name|test|scenario|กรณี|ชื่อ)([ _-]?(id|no\.?|name))?$/i;
type Block = { title: string; at: number; hit?: string; group?: string[]; head: string[]; body: { at: number; cells: Cell[] }[] };
const filled = (r: Cell[]) => r.filter(c => text(c) !== '').length;

function blocksOf(s: Sheet): { blocks: Block[]; left: { at: number; text: string }[] } {
  const parts: { at: number; cells: Cell[] }[][] = []; let cur: { at: number; cells: Cell[] }[] = [];
  s.rows.forEach((cells, i) => { if (filled(cells)) cur.push({ at: i + 1, cells }); else if (cur.length) { parts.push(cur); cur = []; } }); if (cur.length) parts.push(cur);
  const blocks: Block[] = [], left: { at: number; text: string }[] = []; let title = '', titleAt = 0, hit = '';
  for (const part of parts) {
    let i = 0;
    const lead = () => { const t = part[i].cells.map(text).filter(Boolean); return t; };
    while (i < part.length) {
      const t = lead(); const h = t[0].match(HIT); if (h) { hit = (h[1] || t[1] || '').toUpperCase(); i++; continue; }
      // a merged title repeats itself over its columns
      const one = new Set(t).size === 1 && (t.length === 1 || !(IFS.test(t[0]) || THENS.test(t[0])));
      if (!one) break; if (title) left.push({ at: titleAt, text: title }); title = t[0]; titleAt = part[i].at; i++;
    }
    if (i >= part.length) continue;
    const g = part[i].cells.map(text); const isGroup = g.some(x => THENS.test(x)) && g.every(x => !x || IFS.test(x) || THENS.test(x));
    let group: string[] | undefined; if (isGroup && i + 1 < part.length) { let last = ''; group = Array.from({ length: Math.max(g.length, part[i + 1].cells.length) }, (_, k) => (last = g[k] || last)); i++; }
    const head = part[i].cells.map(text); const body = part.slice(i + 1);
    if (!body.length || head.filter(Boolean).length < 2) { for (const r of part.slice(i)) left.push({ at: r.at, text: r.cells.map(text).filter(Boolean).join(' | ') }); if (title) left.push({ at: titleAt, text: title }); title = ''; hit = ''; continue; }
    blocks.push({ title, at: part[i].at, hit: hit || undefined, group, head, body }); title = ''; hit = '';
  }
  if (title) left.push({ at: titleAt, text: title });
  return { blocks, left };
}

// names a product gives meaning to itself: a column called so keeps its own value beside it ("outcome" → "Outcome")
const OWN = new Set(['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult', 'clear', 'setDecision', 'lines']);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype', '']);
/** "Monthly income [applicant.income]" names its data path; else the path is made from the title. */
function titleOf(h: string): { term: string; path: string } {
  const found = h.match(/^(.*?)\s*[[{]([\w.[\]]+)[\]}]$/); const own = found && !found[2].split('.').some(k => UNSAFE.has(k)) ? found : null; const term = (own?.[1] || own?.[2] || h).trim(); const made = own ? own[2] : pathOf(term); const path = UNSAFE.has(made) ? `${made}_value` : made; return { term, path: OWN.has(path) ? path[0].toUpperCase() + path.slice(1) : path };
}
const conditional = (c: Cell) => { if (typeof c !== 'string') return false; const t = c.trim(); if (/^(-|\*|any)$/i.test(t)) return true; const o = opOf(t); if (o && o.op !== '=' && /^[<>≥≤!=]|\d/.test(t)) return true; return /^[[(]?\s*-?[\d,.]+%?\s*(\.\.|-|–|to|ถึง)\s*-?[\d,.]+%?\s*[\])]?$/i.test(t); };

function rolesOf(b: Block): { roles: Role[]; guessed: Set<number>; titles: string[] } {
  const guessed = new Set<number>(); const titles = b.head.map(h => h.match(AS_THEN)?.slice(1).find(Boolean) || h.match(AS_IF)?.slice(1).find(Boolean) || h);
  const first = b.head.findIndex(Boolean);
  const roles: (Role | null)[] = b.head.map((h, i) => (!h ? 'skip' : NOTES.test(h) && !(AMBIGUOUS.test(h) && i !== first) && !(b.group && THENS.test(b.group[i] || '') && !/remark|note|comment|หมายเหตุ/i.test(h)) ? 'note' : b.group ? (THENS.test(b.group[i] || '') ? 'then' : 'if') : AS_THEN.test(h) ? 'then' : AS_IF.test(h) ? 'if' : null));
  if (roles.includes(null)) {
    if (roles.includes('then')) roles.forEach((r, i) => { if (r === null) roles[i] = 'if'; });
    else {
      // nothing says which columns are results: they are the last ones that hold plain values on every line, at least one column stays a condition
      const open = roles.map((r, i) => (r === null ? i : -1)).filter(i => i >= 0); let from = open.length - 1;
      const asks = (i: number) => b.body.some(r => conditional(r.cells[i] ?? null)) || b.body.some(r => text(r.cells[i] ?? null) === '');
      while (from > 1 && !asks(open[from - 1]) && open.slice(0, from - 1).some(asks)) from--;
      open.forEach((i, k) => { roles[i] = k >= from && open.length > 1 ? 'then' : 'if'; guessed.add(i); });
    }
  }
  return { roles: roles as Role[], guessed, titles };
}

export function setPath(o: any, path: string, v: any) { const ks = path.split('.'); let x = o; ks.slice(0, -1).forEach(k => { x = x[k] && typeof x[k] === 'object' ? x[k] : (x[k] = {}); }); x[ks[ks.length - 1]] = v; return o; }
const value = (c: Cell) => { const t = c && typeof c === 'object' ? ('date' in c ? c.date : c.value) : c; if (typeof t !== 'string') return t; const s = t.trim(); return /^(true|false)$/i.test(s) ? /^true$/i.test(s) : /^-?(0|[1-9]\d{0,14}|[1-9]\d{0,2}(,\d{3})+)(\.\d+)?$/.test(s) ? Number(s.replace(/,/g, '')) : s; };
type Case = { name: string; input: any; expected: Record<string, any> };
function casesOf(b: Block, sheet: string): Case[] | null {
  const exp = b.head.map((h, i) => (b.group ? (THENS.test(b.group[i] || '') ? h : '') : h.match(EXPECTED)?.[1] || h.match(AS_THEN)?.slice(1).find(Boolean) || '')); if (!exp.some(Boolean) || !(b.head.some(h => EXPECTED.test(h)) || CASES.test(sheet) || CASES.test(b.title) || b.group?.some(g => /^expected/i.test(g)))) return null;
  const nameAt = b.head.findIndex((h, i) => !exp[i] && (CASE_NAME.test(h) || (NUMBERING.test(h) && (!AMBIGUOUS.test(h) || i === 0))));
  return b.body.map((r, k) => {
    const c: Case = { name: (nameAt >= 0 && text(r.cells[nameAt] ?? null)) || `Case ${k + 1}`, input: {}, expected: {} };
    b.head.forEach((h, i) => { if (!h || i === nameAt || (!exp[i] && NOTES.test(h) && !AMBIGUOUS.test(h))) return; const v = value(r.cells[i] ?? null); if (v === null || v === undefined || v === '') return; const p = titleOf(exp[i] ? exp[i].replace(EXPECTED, '$1') : h).path; if (exp[i]) c.expected[p] = v; else setPath(c.input, p, v); });
    return c;
  });
}
/** Test cases in a workbook: input columns, and columns named "Expected …" (or under a heading Expected). */
export function casesFrom(txt: string): Case[] {
  const all = sheetsOf(txt).flatMap(s => blocksOf(s).blocks.flatMap(b => casesOf(b, s.name) || []));
  if (!all.length) throw new ValidationError('No test cases were found. Give the columns of the old answers a title that starts with "Expected", such as "Expected limit"');
  return all;
}
const sheetsOf = (txt: string): Sheet[] => { try { return JSON.parse(txt).workbook || []; } catch { return []; } };
const colName = (i: number) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };

export type ExcelPlan = ImportPlan & { tables: TableRead[]; cases: Case[] };
export const excel: Importer = {
  key: 'excel', name: 'Excel workbook of decision tables', formats: ['.xlsx', '.xlsm', '.csv'],
  detect: (txt: string) => txt.startsWith(MARK),
  assumptions: [
    'One table for each block of rows. An empty row ends a table; a single text above the column names is its name, else the sheet gives the name.',
    'IF (or Condition, Input) and THEN (or Action, Result, Output) above the columns say what is asked and what is given. Without them the last columns with plain values are taken as results, and you can change that before the project is made.',
    'Conditions: a value, a list (A, B), a range (18-65, 18 to 65, [18..65), >= 600 and < 700), >= <= > < <>, not X, empty, "-" or a blank cell for any value. "Else" or "Otherwise" in the first condition is the line that answers when no other does.',
    'A merged cell counts for every row it covers. Lines are read from the top and the first that matches answers, unless a row says "Hit policy: Collect".',
    'A column name can carry its data path: Monthly income [applicant.income].',
    'A table that uses the result of another runs after it. Each table is one step of the product.',
    'A sheet of test cases (columns named "Expected …") becomes the cases of the product and is run against it at once.',
    'Not read: macros, formulas that point at other cells (their last value is taken), colours, hidden meaning in notes. What is not read is listed.',
  ],
  parse(txt: string, opts: { name?: string; fieldMap?: any } = {}): ExcelPlan {
    const sheets = sheetsOf(txt); const report: MapRow[] = []; const row = (source: string, kind: string, target: string, status: MapRow['status'], note = '') => report.push({ source, kind, target, status, note });
    type T = { read: TableRead; rule: PlanRule; needs: string[]; gives: string[]; order: number };
    const found: { s: Sheet; b: Block }[] = []; const cases: Case[] = [];
    for (const s of sheets) {
      const { blocks, left } = blocksOf(s);
      if (!blocks.length) { row(`Sheet "${s.name}"`, 'sheet', '-', filled(s.rows.flat()) ? 'unmapped' : 'mapped', filled(s.rows.flat()) ? 'no table was found in it' : 'empty'); }
      else for (const l of left) row(`${s.name}, row ${l.at}: ${l.text.slice(0, 160)}`, 'text beside the tables', '-', 'unmapped', 'not part of a table');
      if (s.hidden && blocks.length) row(`Sheet "${s.name}"`, 'sheet', 'read', 'partial', 'the sheet is hidden in the workbook');
      for (const b of blocks) { const cs = casesOf(b, s.name); if (cs) { cases.push(...cs); row(`${s.name}, row ${b.at}`, 'test cases', 'cases of the product', 'mapped', `${cs.length} cases`); } else found.push({ s, b }); }
    }
    // the words of the whole workbook: a condition may be compared with a column of another table
    const words = new Map<string, string>(), terms = new Map<string, { term: string; path: string; type: string }>();
    const over = opts.fieldMap?.tables && typeof opts.fieldMap.tables === 'object' ? opts.fieldMap.tables : {}; const seen = new Map<string, number>();
    const planned = found.map(({ s, b }) => {
      const per = found.filter(x => x.s === s).length; const base = (b.title || (per > 1 ? `${s.name} (row ${b.at})` : s.name)).slice(0, 120); const n = (seen.get(base) || 0) + 1; seen.set(base, n);
      const key = `${s.name}!${b.at}`; const r = rolesOf(b); const o = over[key]?.roles; const asked = Array.isArray(o) ? o : null;
      const roles = r.roles.map((x, i) => (asked && ['if', 'then', 'note', 'skip'].includes(asked[i]) && b.head[i] ? (asked[i] as Role) : x)); const guessed = asked ? new Set<number>() : r.guessed;
      const cols = b.head.map((_, i) => ({ ...titleOf(r.titles[i] || ''), i, role: roles[i], sure: !guessed.has(i) }));
      for (const c of cols) if ((c.role === 'if' || c.role === 'then') && c.path) { words.set(c.term.toLowerCase(), c.path); words.set(c.path.toLowerCase(), c.path); }
      return { s, b, key, name: n > 1 ? `${base} (${n})` : base, cols };
    });
    const tables: T[] = planned.map(({ s, b, key, name, cols }, order) => {
      const ins = cols.filter(c => c.role === 'if'), outs = cols.filter(c => c.role === 'then'), notes = cols.filter(c => c.role === 'note'); const where = (at: number, i: number) => `${s.name}!${colName(i)}${at}`;
      const kindOf = (i: number, result: boolean): string => { const vs = b.body.map(r => r.cells[i] ?? null).filter(c => !ANY.test(text(c)) && !ELSE.test(text(c))); if (!vs.length) return 'string'; const k = vs.map(c => { if (typeof c === 'boolean') return 'boolean'; if (c && typeof c === 'object' && 'date' in c) return 'date'; if (result) { const v = readResult(c, words).value; return typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'string'; } const r = readCondition(c, words); const p = r.cell.replace(/^(!?IN|!?BTW(?: LO| RO)?|[<>=!]+)\s*/, '').split(/,| AND /).map(x => x.trim()); return p.every(x => NUM.test(x)) ? 'number' : p.every(x => ISO.test(x)) ? 'date' : /^(null|!null)$/.test(r.cell) ? '' : 'string'; }).filter(Boolean); const u = new Set(k); if (u.size === 1) return k[0]; u.delete('date'); return u.size === 1 && u.has('number') && !result ? 'number' : 'string'; };
      const inputs = ins.map(c => ({ name: c.path, label: c.term, type: kindOf(c.i, false) })), outputs = outs.map(c => ({ name: c.path, label: c.term, type: kindOf(c.i, true) }));
      for (const [k, c] of [...ins, ...outs].entries()) { const type = (k < ins.length ? inputs[k] : outputs[k - ins.length]).type; const old = terms.get(c.path); if (!old || (old.type === 'text' && type !== 'string')) terms.set(c.path, { term: c.term, path: c.path, type: type === 'string' ? 'text' : type }); }
      // "1-5" typed into Excel becomes a date: a date among numbers and ranges is one of those
      const typed = ins.map(c => { const vs = b.body.map(r => r.cells[c.i] ?? null).filter(v => !ANY.test(text(v))); const dates = vs.filter(v => (v && typeof v === 'object' && 'date' in v) || (typeof v === 'string' && /\d{4}-\d|\d[/.]\d+[/.]\d{4}/.test(v))).length; return dates > 0 && vs.filter(v => /\d/.test(text(v))).length - dates >= dates; });
      const has = (r: { cells: Cell[] }, cs: typeof cols) => cs.some(c => text(r.cells[c.i] ?? null) !== '');
      const rules = b.body.filter(r => { if (has(r, ins) || has(r, outs)) return true; row(`${s.name}, row ${r.at}: ${r.cells.map(text).filter(Boolean).join(' | ').slice(0, 160)}`, 'text beside the tables', '-', 'unmapped', 'the row has no condition and no result'); return false; }).map((r, k) => {
        const isElse = ins.length > 0 && ins.some(c => ELSE.test(text(r.cells[c.i] ?? null))) && ins.every(c => { const t = text(r.cells[c.i] ?? null); return ANY.test(t) || ELSE.test(t); }); const more: { name: string; cell: string }[] = [];
        const cells = isElse ? ins.map(() => '_else_') : ins.map((c, j) => {
          const raw = r.cells[c.i] ?? null; const x = readCondition(raw, words, typed[j]); const at = `${where(r.at, c.i)}: ${text(raw) || (raw as any)?.formula || ''}`;
          if (x.wrong) row(at, 'condition', x.cell === '-' ? 'any value' : x.cell, 'unmapped', x.wrong); else if (x.note && x.note !== 'a list of values') row(at, 'condition', x.cell, 'partial', x.note);
          if (x.upTo) more.push({ name: c.path, cell: x.upTo }); return x.cell;
        });
        const given = outs.map(c => { const raw = r.cells[c.i] ?? null; const x = readResult(raw, words); const at = `${where(r.at, c.i)}: ${text(raw) || (raw as any)?.formula || ''}`; if (x.wrong) row(at, 'result', String(x.value ?? 'blank'), 'unmapped', x.wrong); else if (x.note) row(at, 'result', String(x.value), 'partial', x.note); return x.value; });
        const note = notes.map(c => { const t = text(r.cells[c.i] ?? null); return t && NUMBERING.test(c.term) ? (/^\d+$/.test(t) ? '' : t) : t; }).filter(Boolean).join(' · ');
        return { id: `r${k + 1}`, inputs: cells, outputs: given, ...(more.length && { more }), ...(note && { note }) };
      });
      const asked = String(over[key]?.hitPolicy || b.hit || '').toUpperCase(); const hitPolicy = POLICY[asked] || 'FIRST'; if (asked && !POLICY[asked]) row(`${name}: hit policy ${asked}`, 'hit policy', 'FIRST', 'partial', 'not known; the first line that matches answers');
      const open = rules.findIndex((r, k) => hitPolicy === 'FIRST' && k < rules.length - 1 && r.inputs.length > 0 && r.inputs.every(c => c === '-')); if (open >= 0) row(`${name}, line ${open + 1}`, 'line', 'read', 'partial', `it has no condition, so the ${rules.length - 1 - open} below it never answer`);
      const empty = rules.findIndex(r => r.outputs.length > 0 && r.outputs.every(v => v === null)); if (empty >= 0) row(`${name}, line ${empty + 1}`, 'line', 'read', 'partial', 'it gives no result');
      const guess = cols.filter(c => !c.sure && c.role === 'then').map(c => c.term);
      const problem = !outs.length ? 'no column is a result' : !ins.length ? 'no column is a condition' : new Set(ins.map(c => c.path)).size < ins.length || new Set(outs.map(c => c.path)).size < outs.length ? 'two columns have the same name' : '';
      row(`${s.name}, row ${b.at}: ${name}`, 'decision table', `decision table "${name}"`, problem ? 'unmapped' : guess.length ? 'partial' : 'mapped', problem || `${rules.length} lines, ${ins.length} conditions, ${outs.length} results${guess.length ? `. Taken as results: ${guess.join(', ')}` : ''}`);
      const read: TableRead = { key, name, sheet: s.name, at: b.at, lines: rules.length, hitPolicy, columns: cols.map(c => ({ title: c.term, path: c.path, role: c.role, sure: c.sure, sample: [...new Set(b.body.map(r => text(r.cells[c.i] ?? null)).filter(Boolean))].slice(0, 3).join(' · ').slice(0, 80) })) };
      return { read, rule: { name, type: 'DECISION_TABLE', definition: { hitPolicy, inputs, outputs, rules } }, needs: problem ? [] : ins.map(c => c.path), gives: problem ? [] : outs.map(c => c.path), order, ...(problem && { problem }) } as T;
    });
    const good = tables.filter(t => t.gives.length); const steps: T[] = []; let rest = [...good];
    while (rest.length) {
      const next = rest.find(t => !rest.some(o => o !== t && o.gives.some(g => t.needs.includes(g) && !t.gives.includes(g))));
      if (!next) row(rest.map(t => t.read.name).join(', '), 'order of steps', 'the order of the workbook', 'partial', 'these tables use the results of one another');
      const t = next || rest[0]; steps.push(t); rest = rest.filter(x => x !== t); if (!next) { steps.push(...rest); rest = []; }
    }
    const twice = new Map<string, string[]>(); for (const t of steps) for (const g of t.gives) twice.set(g, [...(twice.get(g) || []), t.read.name]);
    for (const [g, by] of twice) if (by.length > 1) row(`${terms.get(g)?.term || g}: ${by.join(', ')}`, 'result', g, 'partial', `given by ${by.length} tables; the last one that answers stays`);
    // the last table with a column named as a decision says what the product decided: without it every request would count as approved
    const said = [...steps].reverse().map(t => { const d = t.rule.definition; const i = d.hitPolicy === 'FIRST' ? d.outputs.findIndex((o: any) => OUTCOME.test(o.label) && o.type === 'string') : -1; return i >= 0 && new Set(d.rules.map((r: any) => r.outputs[i])).size <= 12 ? { t, i } : null; }).find(Boolean);
    if (said) { const d = said.t.rule.definition; for (const r of d.rules) if (typeof r.outputs[said.i] === 'string') r.decision = r.outputs[said.i].replace(/^"(.*)"$/, '$1'); row(`${said.t.read.name}: ${d.outputs[said.i].label}`, 'outcome of the product', d.outputs[said.i].name, 'mapped', [...new Set(d.rules.map((r: any) => r.decision).filter(Boolean))].join(', ')); }
    else if (steps.length) row(opts.name || 'The workbook', 'outcome of the product', 'Approve', 'partial', 'no result is named Decision, Outcome or Result, so every request counts as approved until a line says otherwise');
    const name = opts.name || 'Imported workbook';
    const inputs = new Set(steps.flatMap(t => t.needs)); for (const c of cases) for (const k of Object.keys(c.expected)) if (!twice.has(k)) { row(`Expected ${k}`, 'test cases', '-', 'unmapped', 'no table gives this result'); break; }
    return { importer: 'excel', name, topics: steps.length ? [{ name, goal: '', steps: steps.map(t => ({ name: t.read.name, rules: [t.rule] })) }] : [],
      words: [...terms.values()].filter(t => inputs.has(t.path) || twice.has(t.path)), report, tables: tables.map(t => t.read), cases };
  },
};
