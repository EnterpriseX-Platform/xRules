// A condition of a decision table as short text (">= 30", "20 to 30", "A, B", nothing for any value) and the text read
// back into the cell that is stored. Short text is used only when reading it back gives the same condition.
import { parseCellExpression, formatCellExpression } from './operators';

const NUM = '-?\\d[\\d,]*(?:\\.\\d+)?|-?\\.\\d+';
const asNum = (t: string) => (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t.trim()) ? t.replace(/,/g, '').trim() : t.trim());
const isListed = (t: string) => t.includes(',') && asNum(t) === t.trim();
const range = new RegExp(`^(not\\s+|over\\s+)?(${NUM})\\s*(?:to|–|\\.\\.)\\s*(under\\s+)?(${NUM})$`, 'i');
/** What the language itself writes in capitals; lower case is a value ("in progress"). */
const RAW = /^(!?BTW|!?IN|!?C TXT|!?C IN|EQ ARR|STARTS|WITHIN|SINCE|WHERE)\b/;

type Names = { show?: (v: string) => string; read?: (v: string) => string };
const each = (t: string, f: (v: string) => string) => t.split(',').map(x => x.trim()).filter(Boolean).map(f).join(', ');

export function parseShort(text: string, { read = v => v }: Names = {}): string {
  const t = text.trim().replace(/^≥/, '>=').replace(/^≤/, '<=').replace(/^≠/, '!=');
  if (!t || t === '-' || /^any$/i.test(t)) return '-';
  if (/^(else|_else_)$/i.test(t)) return '_else_';
  if (/^((is )?empty|null)$/i.test(t)) return 'null';
  if (/^(has a value|not empty|!null)$/i.test(t)) return '!null';
  if (RAW.test(t)) return t;
  const r = t.match(range);
  if (r) { const pre = (r[1] || '').trim().toLowerCase();
    if (!(pre && r[3])) return formatCellExpression(pre === 'not' ? '!BTW' : pre === 'over' ? 'BTW LO' : r[3] ? 'BTW RO' : 'BTW', [asNum(r[2]), asNum(r[4])]); }
  const c = t.match(/^(>=|<=|!=|>|<|=)\s*(.*)$/); if (c) return `${c[1]} ${c[1] === '=' || c[1] === '!=' ? read(asNum(c[2])) : asNum(c[2])}`;
  const w = t.match(/^(contains|does not contain|starts with)\s+(.+)$/i); if (w) return `${({ contains: 'C TXT', 'does not contain': '!C TXT', 'starts with': 'STARTS' } as Record<string, string>)[w[1].toLowerCase()]} ${w[2]}`;
  const no = t.match(/^not\s+(.+)$/i); if (no) return isListed(no[1]) ? `!IN ${each(no[1], read)}` : `!= ${read(asNum(no[1]))}`;
  return isListed(t) ? `IN ${each(t, read)}` : `= ${read(asNum(t))}`;
}

const sign = (cell: any) => { const { operator, args } = parseCellExpression(cell); return JSON.stringify([operator, args.map(a => (/IN$/.test(operator) ? each(String(a ?? ''), x => x) : asNum(String(a ?? ''))))]); };
export function cellShort(cell: any, { show = v => v, read }: Names = {}): string {
  const { operator: op, args } = parseCellExpression(cell); const a = String(args[0] ?? '').trim(), b = String(args[1] ?? '').trim();
  const raw = op === 'ANY' ? '' : typeof cell === 'string' && RAW.test(cell.trim()) ? cell.trim() : formatCellExpression(op, args).trim();
  const nice = ({ ANY: '', ELSE: 'else', NULL: 'empty', '!NULL': 'has a value', '=': show(a), '!=': `not ${show(a)}`, IN: each(a, show), '!IN': `not ${each(a, show)}`,
    BTW: `${a} to ${b}`, 'BTW RO': `${a} to under ${b}`, 'BTW LO': `over ${a} to ${b}`, '!BTW': `not ${a} to ${b}`, 'C TXT': `contains ${a}`, '!C TXT': `does not contain ${a}`, STARTS: `starts with ${a}` } as Record<string, string>)[op];
  return nice !== undefined && sign(parseShort(nice, { read })) === sign(cell) ? nice : raw;
}

/** The comparisons offered beside a cell; `text` puts the values already there into the new form. */
export const COMPARISONS: { label: string; text: (a: string, b: string) => string }[] = [
  { label: 'is any value', text: () => '' }, { label: 'is', text: a => a }, { label: 'is not', text: a => `not ${a}` },
  { label: 'is at least', text: a => `>= ${a}` }, { label: 'is more than', text: a => `> ${a}` }, { label: 'is at most', text: a => `<= ${a}` }, { label: 'is less than', text: a => `< ${a}` },
  { label: 'is between', text: (a, b) => `${a} to ${b}` }, { label: 'is from, up to but not including', text: (a, b) => `${a} to under ${b}` }, { label: 'is over, up to', text: (a, b) => `over ${a} to ${b}` }, { label: 'is not between', text: (a, b) => `not ${a} to ${b}` },
  { label: 'is any of', text: a => (a ? `${a}, ` : '') }, { label: 'is none of', text: a => `not ${a}${a ? ', ' : ''}` },
  { label: 'contains', text: a => `contains ${a}` }, { label: 'does not contain', text: a => `does not contain ${a}` }, { label: 'starts with', text: a => `starts with ${a}` },
  { label: 'list has', text: a => `C IN ${a}` }, { label: 'list does not have', text: a => `!C IN ${a}` }, { label: 'list is exactly', text: a => `EQ ARR ${a}` },
  { label: 'is empty', text: () => 'empty' }, { label: 'has a value', text: () => 'has a value' }, { label: 'else', text: () => 'else' },
];
export const cellArgs = (text: string): [string, string] => { const { args } = parseCellExpression(parseShort(text)); return [String(args[0] ?? ''), String(args[1] ?? '')]; };
/** A comparison whose value is still missing: "not", "contains", ">=", "20 to". */
export const isUnfinished = (text: string) => { const t = text.trim(); return !!t && (/^(>=|<=|!=|>|<|=)$/.test(t) || new RegExp(`^(not\\s+|over\\s+)?(${NUM})?\\s*to(\\s+under)?(\\s+(${NUM}))?$`, 'i').test(t) && !range.test(t)
  || COMPARISONS.some(c => { const e = c.text('', '').trim(); return e === t && !['empty', 'has a value', 'else'].includes(e); })); };
