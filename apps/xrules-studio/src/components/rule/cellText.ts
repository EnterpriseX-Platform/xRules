// A condition of a decision table as short text (">= 30", "20 to 30", "A, B", nothing for any value) and the text read
// back into the cell that is stored. Short text is used only when reading it back gives the same condition, and text the
// server would read as something else (table-eval.ts, matchCell) is refused with the reason, never stored.
import { parseCellExpression, formatCellExpression } from './operators';
import { isNumText, numberList, plainNum, threeDigits } from './plainValue';

export type Kind = 'number' | 'date' | 'boolean' | 'text' | undefined;
/** What a column holds, by the type of its column or word. */
export function kindOf(type: any): Kind {
  const t = String(type || '').toLowerCase();
  return /^(number|money|integer|decimal|percent)$/.test(t) ? 'number' : t === 'date' ? 'date' : t === 'boolean' ? 'boolean' : /^(string|text|enum)$/.test(t) ? 'text' : undefined;
}
/** What is known about the column a condition is typed for. */
export type Names = {
  show?: (v: string) => string; read?: (v: string) => string; /** each value of the word and its label → the value */ exact?: Map<string, string>;
  kind?: Kind; /** the column already holds codes of three digits */ codes?: boolean;
  /** does the text name a word of the project */ has?: (t: string) => boolean; toPaths?: (t: string) => string;
};
export function exactOf(values: string[], show: (v: string) => string = v => v): Map<string, string> {
  const m = new Map(values.map(v => [v, v] as [string, string])); values.forEach(v => { if (!m.has(show(v))) m.set(show(v), v); }); return m;
}
/** The names of a word's values without their capitals, kept with the list; null where two values differ in nothing else. */
const LOW = new WeakMap<Map<string, string>, Map<string, string | null>>();
/** The value of the word that a text names, as the list writes it: the same text, else the one that differs in capitals only. */
export function listed(text: string, n: Names): string | undefined {
  const t = text.trim(); const all = n.exact; if (!all) return undefined; if (all.has(t)) return t;
  let low = LOW.get(all); if (!low) { const m = new Map<string, string | null>(); all.forEach((v, k) => { const l = k.toLowerCase(), was = m.get(l); m.set(l, was === undefined || (was !== null && all.get(was) === v) ? k : null); }); LOW.set(all, m); low = m; }
  return low.get(t.toLowerCase()) ?? undefined;
}
/** Text that is a condition unless a value is written exactly so. */
const OWN_WORDS = /^(any|else|null|(is |not )?empty|has a value)$|^(contains|does not contain|starts with)\s/i;
/** The value a condition typed whole names. "not Employed", as the list of comparisons writes it, is "is not Employed" also where "Not employed" is a value. */
const asValue = (t: string, n: Names) => (n.exact?.has(t) ? t : OWN_WORDS.test(t) || (/^not\s/.test(t) && n.exact?.has(t.slice(4).trim())) ? undefined : listed(t, n));
/** `upTo`: the second condition on the same word that a range of dates needs, because the server's "between" is for numbers. */
export type Cond = { cell: string; upTo?: string };
export type Problem = { problem: string };
type Arg = { arg: string } | Problem;
const bad = (problem: string): Problem => ({ problem });

// ---- dates
const REL = /^(today|\d+\s*(day|week|month|year)s?\s+ago|in\s+\d+\s*(day|week|month|year)s?)$/i;
/** "2024-01-31", "20240131" and "31/01/2024" → "20240131"; null when it is no date of the calendar. */
export function date8(text: any): string | null {
  const t = String(text ?? '').trim(); const m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/) || t.match(/^(\d{4})(\d{2})(\d{2})$/); const s = m ? null : t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const [y, mo, d] = m ? [+m[1], +m[2], +m[3]] : s ? [+s[3], +s[2], +s[1]] : [0, 0, 0]; if (y < 1000) return null;
  const at = new Date(Date.UTC(y, mo - 1, d)); return at.getUTCMonth() === mo - 1 && at.getUTCDate() === d ? `${y}${String(mo).padStart(2, '0')}${String(d).padStart(2, '0')}` : null;
}
export const isDateArg = (a: any) => !!date8(a) || REL.test(String(a ?? '').trim());
/** 20240131 → 2024-01-31, for reading. */
export const dateText = (a: any) => { const d = date8(a); return d ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : String(a ?? ''); };
/** A date by its look: eight digits alone are one only where dates are expected. */
const looksDate = (t: string, kind: Kind) => isDateArg(t) && (kind === 'date' || !/^\d{8}$/.test(t.trim()));

// ---- one value
/** "min income of this product": the run puts the product's own value in its place before the line is read. */
const SETTING = /\bof this product\b/i;
const FUNC = /\b(TODAY|DATE|DAYS|MONTHS|YEARS|ADD_DAYS|LEFT|RIGHT|MID|LEN|UPPER|LOWER|TRIM|SPLIT|ITEM|CONTAINS|STARTSWITH|ENDSWITH|WORST|COUNT_AT_LEAST|TEXT|ZIP|ANY_PAIR|COUNT_PAIRS|IF|MIN|MAX|ROUND|SUM|AND|OR)\(/;
/** Text with something in it to work out: a word, a setting or a function. */
const hasWord = (t: string, n: Names) => SETTING.test(t) || FUNC.test(t) || (n.has ? n.has(t) : true);
const isNumber = (t: string) => isNumText(t) || SETTING.test(t);
const unq = (a: string) => a.replace(/^"([^"]*)"$/, '$1');
/** The server works these out as a formula, or drops the commas of a number: as text they need quotes. */
const needsQuotes = (v: string) => !/^GROUP:/i.test(v) && (/[*/+×÷()^]|\s-\s/.test(v) || /^[A-Z_]+\(/.test(v) || (/^-?[\d,.]*,[\d,.]*$/.test(v) && !isNumText(v)));
const quoted = (v: string) => (needsQuotes(v) && !/"/.test(v) ? `"${v}"` : v);
/** What "is" and "is not" compare with. */
function valueArg(text: string, n: Names): Arg {
  const t = text.trim(); if (!t) return bad('The value is missing');
  const hit = n.exact?.get(t); if (hit !== undefined) return { arg: quoted(hit) };
  if (/^"[^"]*"$/.test(t)) return { arg: t };
  const v = (n.read || (x => x))(t); if (v !== t || /^GROUP:/i.test(v)) return { arg: quoted(v) };
  const formula = SETTING.test(t) || (needsQuotes(t) && !date8(t) && hasWord(t, n));
  const sum = needsQuotes(t) && n.kind !== 'text' && !date8(t) && /^[\d\s.,*/+()×÷-]+$/.test(t) && !/^[\d,.]+$/.test(t);
  if (n.kind === 'number' && !isNumText(t) && !formula && !sum) return bad('Not a number');
  if (n.kind === 'date' && !formula) return date8(t) ? { arg: /\//.test(t) ? dateText(t) : t } : bad(REL.test(t) ? 'Use >=, > , <= or < with this date' : 'Not a date, such as 2024-01-31');
  if (n.kind === 'boolean') { const b = /^(yes|y|true)$/i.test(t) ? 'true' : /^(no|n|false)$/i.test(t) ? 'false' : ''; return b ? { arg: b } : bad('Yes or no'); }
  if (formula || sum) return { arg: (n.toPaths || (x => x))(t) };
  if (/[*×÷]/.test(t) && /[A-Za-z]/.test(t)) return bad('No data with this name. Put text in quotes');
  return { arg: isNumText(t) ? plainNum(t) : quoted(t) };
}
/** What "at least", "more than", "at most" and "less than" compare with: a number, a date, a word or a small formula. */
function orderArg(text: string, n: Names): Arg {
  const t = text.trim(); if (!t) return bad('The value is missing');
  if (looksDate(t, n.kind)) return n.kind === 'number' ? bad('Not a number') : { arg: date8(t) || t.toLowerCase() };
  if (isNumText(t)) return n.kind === 'date' ? bad('Not a date, such as 2024-01-31') : { arg: plainNum(t) };
  const words = /[A-Za-z\u0080-\uffff]/.test(t) && !/^\d+[A-Za-z]/.test(t);
  if ((words && hasWord(t, n)) || (/[*/+()×÷]|\s-\s/.test(t) && /^[\d\s.,*/+()×÷-]+$/.test(t))) return { arg: (n.toPaths || (x => x))(t) };
  return bad(words ? 'No data with this name' : n.kind === 'date' ? 'Not a date, such as 2024-01-31' : n.kind === 'number' ? 'Not a number' : 'Not a number or a date');
}
/** The values of "is any of", for a box that takes only such values and for a condition typed whole. */
export function readList(text: string, n: Names = {}): { list: string[] } | Problem {
  const t = text.trim(); const key = listed(t, n); const one = key === undefined ? key : n.exact?.get(key); const shows = Array.from(n.exact?.keys() || []);
  const comma = one?.includes(',') ? t : shows.find(v => v.includes(',') && t.toLowerCase().includes(v.toLowerCase())); if (comma) return bad(`"${comma}" has a comma: it can only be compared on its own`);
  if (one !== undefined) return { list: [one] };
  const xs = numberList(t) || (isNumText(t) && !/^0\d/.test(t) && !(n.codes && threeDigits(t)) ? [plainNum(t)] : t.split(',').map(x => x.trim()).filter(Boolean)); const list: string[] = [];
  for (const x of xs) {
    const k = listed(x, n); const v = (k !== undefined && n.exact?.get(k)) || (n.read || (y => y))(x); if (n.kind && n.kind !== 'text' && v === x && k === undefined) { const r = valueArg(x, n); if ('problem' in r) return bad(`${x}: ${r.problem}`); list.push(r.arg); } else list.push(v);
  }
  return list.length ? { list: Array.from(new Set(list)) } : bad('The value is missing');
}
/** The value typed for a comparison, as it is stored. */
export function readArg(op: string, text: string, n: Names = {}): Arg {
  const o = op.toUpperCase();
  if (o === '=' || o === '!=') return valueArg(text, n); if (/^[<>]=?$/.test(o)) return orderArg(text, n);
  if (/^!?BTW/.test(o)) return isNumber(text) ? { arg: plainNum(text) } : bad(isDateArg(text) ? 'Between is for numbers. For dates, use "is at least" and "is at most"' : 'Not a number');
  if (/^(WITHIN|SINCE)/.test(o)) return isNumber(text) ? { arg: plainNum(text) } : bad('Not a number');
  if (o === 'IN' || o === '!IN') { const r = readList(text, n); return 'problem' in r ? r : { arg: r.list.join(', ') }; }
  return text.trim() ? { arg: text.trim() } : bad('The value is missing');
}
/** A stored value for reading: without its quotes when typing it so gives the same value again. */
export function argText(op: string, a: any, n: Names = {}): string {
  const s = String(a ?? ''); const back = (t: string) => { const r = readArg(op, t, n); return 'arg' in r && r.arg === s; };
  if (/^[<>]=?$/.test(op) && n.kind !== 'number' && /^\d{8}$/.test(s) && back(dateText(s))) return dateText(s);
  return unq(s) !== s && back(unq(s)) ? unq(s) : s;
}

// ---- a whole condition
/** What the language itself writes in capitals; lower case is a value ("in progress"). */
const RAW = /^(!?BTW|!?IN|!?C TXT|!?C IN|EQ ARR|STARTS|WITHIN|SINCE|WHERE)\b/;
const RANGE = /^(not\s+)?(over\s+)?(\S.*?)\s*(?:\bto\b|(?<=\d)to(?=\s*\S)|–|\.\.)\s*(under\s+)?(\S.*)$/i;
const TXT: Record<string, string> = { contains: 'C TXT', 'does not contain': '!C TXT', 'starts with': 'STARTS' };

/** "20 to 30", "over 20 to 30", "20 to under 30", "not 20 to 30"; null when the text is not a range. */
function readRange(a: string, b: string, w: { not: boolean; over: boolean; under: boolean }, kind: Kind): Cond | Problem | null {
  if (looksDate(a, kind) && looksDate(b, kind)) {
    if (kind === 'number') return bad('Not a number'); if (w.not) return bad('A range of dates cannot be left out. Use two lines');
    const x = date8(a), y = date8(b); if (x && y && x > y) return bad('The first date is the later one');
    return { cell: `${w.over ? '>' : '>='} ${x || a.toLowerCase()}`, upTo: `${w.under ? '<' : '<='} ${y || b.toLowerCase()}` };
  }
  if (!isNumber(a) || !isNumber(b) || kind === 'date') return null;
  if ([w.not, w.over, w.under].filter(Boolean).length > 1) return bad('Use two conditions for this range');
  const x = plainNum(a), y = plainNum(b); if (Number(x) > Number(y)) return bad('The first number is the larger one');
  return { cell: formatCellExpression(w.not ? '!BTW' : w.over ? 'BTW LO' : w.under ? 'BTW RO' : 'BTW', [x, y]) };
}
function readRaw(t: string, n: Names): Cond | Problem {
  const { operator: op, args } = parseCellExpression(t); const a = String(args[0] ?? ''), b = String(args[1] ?? '');
  if (/^!?BTW/.test(op)) return readRange(a, b, { not: op[0] === '!', over: op === 'BTW LO', under: op === 'BTW RO' }, n.kind) || bad('A range takes two numbers or two dates');
  if (/^WHERE\b/.test(t)) return { cell: t };
  // the name of a code is stored as its code; anything else stays as it is written
  if (/^!?IN$/.test(op) && a) { const xs = a.split(',').map(x => x.trim()); const vs = xs.map(x => n.exact?.get(x) ?? x); return { cell: vs.some((v, i) => v !== xs[i]) ? `${op} ${vs.filter(Boolean).join(', ')}` : t }; }
  if (/^(WITHIN|SINCE)/.test(t) ? !SETTING.test(t) && !/^(WITHIN\s+((DAY|MONTH|YEAR)S?\s+)?-?\d+(\.\d+)?(\s*(DAY|MONTH|YEAR)S?)?|SINCE\s+(DAY|MONTH|YEAR)S?\s*(>=|<=|!=|>|<|=)\s*-?\d+(\.\d+)?)$/.test(t) : !a) return bad('The value is missing');
  return op === 'EQ ARR' ? bad('"List is exactly" is not worked out in a table') : { cell: t };
}
export function readCond(text: string, n: Names = {}): Cond | Problem {
  const t = text.trim().replace(/^≥/, '>=').replace(/^≤/, '<=').replace(/^≠/, '!='); const put = (op: string, r: Arg): Cond | Problem => ('problem' in r ? r : { cell: `${op} ${r.arg}` });
  const several = (x: string) => x.includes(',') && !(isNumText(x) && !/^0\d/.test(x) && !((n.codes || n.kind === 'text') && threeDigits(x))) && !/^"[^"]*"$/.test(x);
  // a value of the word is that value, whatever its text looks like: "Not employed", "10 to 20", "Any". A list that starts with one is a list of values
  const own = t ? asValue(t, n) : undefined; if (own !== undefined) return put('=', valueArg(own, n));
  if (several(t) && asValue(t.split(',')[0].trim(), n) !== undefined) return put('IN', readArg('IN', t, { ...n, codes: true }));
  if (!t || t === '-' || /^any$/i.test(t)) return { cell: '-' };
  const no = t.match(/^not\s+(.+)$/i); const but = no && (n.exact?.has(no[1]) || !OWN_WORDS.test(t)) ? listed(no[1], n) : undefined; if (but !== undefined) return put('!=', valueArg(but, n));
  if (/^(else|_else_)$/i.test(t)) return { cell: '_else_' };
  if (/^((is )?empty|null)$/i.test(t)) return { cell: 'null' };
  if (/^(has a value|not empty|not null|!null)$/i.test(t)) return { cell: '!null' };
  if (isUnfinished(t)) return bad('The value is missing');
  if (RAW.test(t)) return readRaw(t, n);
  // "18-25" in a column of numbers is a range; "25 - 18" is worked out, and in any other column it may be a code
  const dash = n.kind === 'number' ? t.match(/^(-?[\d,.]+)\s*-\s*([\d,.]+)$/) : null;
  if (dash && isNumText(dash[1]) && isNumText(dash[2]) && Number(plainNum(dash[1])) < Number(plainNum(dash[2]))) return { cell: formatCellExpression('BTW', [plainNum(dash[1]), plainNum(dash[2])]) };
  const r = t.match(RANGE); const range = r && readRange(r[3], r[5], { not: !!r[1], over: !!r[2], under: !!r[4] }, n.kind); if (range) return range;
  const c = t.match(/^(>=|<=|!=|>|<|=)\s*(.*)$/); if (c) return put(c[1], readArg(c[1], c[2], n));
  const w = t.match(/^(contains|does not contain|starts with)\s+(.+)$/i); if (w) return { cell: `${TXT[w[1].toLowerCase()]} ${w[2]}` };
  const x = no ? no[1] : t;
  if (several(x)) return put(no ? '!IN' : 'IN', readArg('IN', x, { ...n, codes: true }));
  return put(no ? '!=' : '=', valueArg(x, n));
}

/** The same condition, however it is spaced. */
const sign = (cell: any) => { const { operator, args } = parseCellExpression(cell); return JSON.stringify([operator, args.map(a => (/IN$/.test(operator) ? String(a ?? '').split(',').map(x => x.trim()).filter(Boolean).join() : (/^[<>]/.test(operator) && date8(a)) || plainNum(String(a ?? ''))))]); };
/** Is this stored condition what the server makes of its text: '' when it is, else what is wrong with it. */
export function cellWrong(cell: any, n: Names = {}, upTo?: any): string {
  const t = cellShort(cell, n, upTo); if (!t) return ''; const r = readCond(t, n); if ('problem' in r) return r.problem;
  return sign(r.cell) === sign(cell) && !r.upTo === (upTo === undefined) ? '' : 'Not read as it looks. Type it again';
}
export function cellShort(cell: any, n: Names = {}, upTo?: any): string {
  const { operator: op, args } = parseCellExpression(cell); const a = String(args[0] ?? '').trim(), b = String(args[1] ?? '').trim(); const show = n.show || (v => v);
  const raw = op === 'ANY' ? '' : typeof cell === 'string' && RAW.test(cell.trim()) ? cell.trim() : formatCellExpression(op, args).trim();
  const each = (t: string) => t.split(',').map(x => x.trim()).filter(Boolean).map(show).join(', ');
  const same = (t: string) => { const r = readCond(t, n); return 'cell' in r && sign(r.cell) === sign(cell) && (upTo === undefined ? r.upTo === undefined : r.upTo !== undefined && sign(r.upTo) === sign(upTo)); };
  if (upTo !== undefined) { const hi = parseCellExpression(upTo); const t = `${op === '>' ? 'over ' : ''}${dateText(a)} to ${hi.operator === '<' ? 'under ' : ''}${dateText(hi.args[0])}`; return same(t) ? t : `${raw}, ${String(upTo)}`; }
  const u = unq(a);
  const ways = ({ ANY: [''], ELSE: ['else'], NULL: ['empty'], '!NULL': ['has a value'], '=': [show(u), u, show(a)], '!=': [`not ${show(u)}`, `not ${u}`, `not ${show(a)}`], IN: [each(a)], '!IN': [`not ${each(a)}`],
    BTW: [`${a} to ${b}`], 'BTW RO': [`${a} to under ${b}`], 'BTW LO': [`over ${a} to ${b}`], '!BTW': [`not ${a} to ${b}`], 'C TXT': [`contains ${a}`], '!C TXT': [`does not contain ${a}`], STARTS: [`starts with ${a}`],
    ...(/^[<>]=?$/.test(op) ? { [op]: [`${op} ${argText(op, a, n)}`] } : {}) } as Record<string, string[]>)[op];
  return ways?.find(same) ?? raw;
}

/** The comparisons offered beside a cell; `text` puts the values already there into the new form. */
export const COMPARISONS: { label: string; text: (a: string, b: string) => string }[] = [
  { label: 'is any value', text: () => '' }, { label: 'is', text: a => a }, { label: 'is not', text: a => `not ${a}` },
  { label: 'is at least', text: a => `>= ${a}` }, { label: 'is more than', text: a => `> ${a}` }, { label: 'is at most', text: a => `<= ${a}` }, { label: 'is less than', text: a => `< ${a}` },
  { label: 'is between', text: (a, b) => `${a} to ${b}` }, { label: 'is from, up to but not including', text: (a, b) => `${a} to under ${b}` }, { label: 'is over, up to', text: (a, b) => `over ${a} to ${b}` }, { label: 'is not between', text: (a, b) => `not ${a} to ${b}` },
  { label: 'is any of', text: a => (a ? `${a}, ` : '') }, { label: 'is none of', text: a => `not ${a}${a ? ', ' : ''}` },
  { label: 'contains', text: a => `contains ${a}` }, { label: 'does not contain', text: a => `does not contain ${a}` }, { label: 'starts with', text: a => `starts with ${a}` },
  { label: 'list has', text: a => `C IN ${a}` }, { label: 'list does not have', text: a => `!C IN ${a}` },
  { label: 'is empty', text: () => 'empty' }, { label: 'has a value', text: () => 'has a value' }, { label: 'else', text: () => 'else' },
];
/** "not X", or "!= X" where "not X" is a value of its own. */
const notText = (x: string, n: Names) => (x && asValue(`not ${x}`, n) !== undefined ? `!= ${x}` : `not ${x}`);
/** The text of a comparison picked beside a cell, with the values already there. */
export function compareText(c: (typeof COMPARISONS)[number], a: string, b: string, n: Names = {}): string {
  if (c.label === 'is not') return notText(a, n); const t = c.text(a, b);
  return c.label === 'is none of' && a && asValue(t.split(',')[0], n) !== undefined ? `!IN ${a}, ` : t;
}
/** The text of a cell after a value is picked while `now` stands in it: it adds to a list, follows "is not", or is the condition. */
export const pickedText = (now: string, value: string, n: Names = {}, cut = now.lastIndexOf(',') + 1) => (cut ? `${now.slice(0, cut)} ${value}` : now === 'not ' ? notText(value, n) : value);
/** Is what was typed read: when it is another text, and when the condition it stands for is marked wrong. */
export const toRead = (typed: string | null, shown: string, wrong: string): typed is string => typed !== null && (typed.trim() !== shown.trim() || !!wrong);
/** The values in a condition as text, for putting them into another comparison. */
export function cellArgs(text: string, n: Names = {}): [string, string] {
  const r = readCond(text, n); if ('problem' in r) return [text.trim().replace(/^(>=|<=|!=|>|<|=|not\b|over\b|contains\b|does not contain\b|starts with\b|!?C IN\b)\s*/i, '').replace(/\s*\bto\b.*$/i, ''), ''];
  const { operator: op, args } = parseCellExpression(r.cell); const show = n.show || (v => v); const say = (a: any) => (/IN$/.test(op) ? String(a ?? '').split(',').map(x => show(x.trim())).join(', ') : show(argText(op, a, n)));
  return [args.length ? say(args[0]) : '', r.upTo ? dateText(parseCellExpression(r.upTo).args[0]) : args.length > 1 ? say(args[1]) : ''];
}
const PART = '(-?[\\d,.]+|\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}/\\d{1,2}/\\d{4}|today|\\d+ \\w+ ago)';
const HALF = [new RegExp(`^(not\\s+)?(over\\s+)?${PART}?\\s*to(\\s+under)?$`, 'i'), new RegExp(`^(not\\s+|over\\s+)*to(\\s+under)?\\s+${PART}$`, 'i')];
/** A comparison whose value is still missing: "not", "contains", ">=", "20 to". */
export const isUnfinished = (text: string) => { const t = text.trim(); return !!t && (/^(>=|<=|!=|>|<|=)$/.test(t) || HALF.some(h => h.test(t)) || COMPARISONS.some(c => { const e = c.text('', '').trim(); return e === t && !['empty', 'has a value', 'else'].includes(e); })); };
/** Does a column hold codes of three digits: then "100,200" is two of them, not one number. */
export const holdsCodes = (cells: any[], values: string[] = []) => values.some(v => /^\d{3}$/.test(v)) || cells.some(c => { const { operator: op, args } = parseCellExpression(c); return /^(!?=|!?IN)$/.test(op) && String(args[0] ?? '').split(',').some(x => /^\d{3}$/.test(unq(x.trim()))); });
