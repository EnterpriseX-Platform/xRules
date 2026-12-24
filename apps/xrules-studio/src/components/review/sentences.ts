// Read a decision-table row back as an English sentence (for review diffs and explanations).
import { dateText, kindOf, type Kind } from '../rule/cellText';
import { dateWords, isDated } from '../rule/lineDates';
import { parseCellExpression, listCondWords } from '../rule/operators';

const OP: Record<string, string> = { '=': 'is', '!=': 'is not', '<': 'is less than', '<=': 'is at most', '>': 'is more than', '>=': 'is at least', 'IN': 'is any of', '!IN': 'is none of', 'WITHIN DAYS': 'is within the last', 'WITHIN MONTHS': 'is within the last (months)', 'SINCE DAYS >': 'is more than (days ago)', 'SINCE DAYS <': 'is less than (days ago)', 'SINCE MONTHS >=': 'is at least (months ago)', 'SINCE MONTHS <': 'is less than (months ago)', 'NULL': 'is empty', '!NULL': 'has a value', 'C IN': 'contains', '!C IN': 'does not contain', 'C TXT': 'contains', '!C TXT': 'does not contain', 'STARTS': 'starts with' };
const num = (v: any) => (v !== '' && v !== null && v !== undefined && /^-?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v).toLocaleString('en-US') : String(v ?? ''));
/** Between, in the words the editor has for it. */
const RANGE: Record<string, [string, string]> = { BTW: ['is between', 'and'], '!BTW': ['is not between', 'and'], 'BTW RO': ['is from', 'to under'], 'BTW LO': ['is over', 'up to'] };
/** Dates are kept as 20240101: read as one in a column of dates, and like the table where "at least" and the like compare anything but a number. */
function value(v: any, kind: Kind, op: string): string {
  const s = String(v ?? '').trim(); const d = kind === 'date' ? s.replace(/\b\d{8}\b/g, x => dateText(x)) : kind !== 'number' && /^[<>]=?$/.test(op) && /^\d{8}$/.test(s) ? dateText(s) : s;
  return d === s ? num(v) : d;
}

export function rowSentence(def: any, row: any, label: (p: string) => string, last: boolean): string {
  const ins: any[] = def?.inputs || []; const outs: any[] = def?.outputs || [];
  const kinds = new Map(ins.map(c => [c?.name, kindOf(c?.type)] as [string, Kind]));
  const conds = ins.map((c, i) => (/^(ANY|ELSE)$/.test(parseCellExpression(row?.inputs?.[i]).operator) ? '' : one(c.name, row?.inputs?.[i]))).filter(Boolean);
  function one(name: string, cell: any): string {
    const lw = listCondWords(name, cell, label, one); if (lw) return lw;
    const { operator, args } = parseCellExpression(cell); const kind = kinds.get(name); const val = (v: any) => value(v, kind, operator);
    const unit = /^WITHIN DAYS/.test(operator) ? ' days' : /^SINCE DAYS/.test(operator) ? ' days ago' : /^SINCE MONTHS/.test(operator) ? ' months ago' : '';
    if (unit) return `${label(name)} ${(OP[operator] || operator).replace(/ \(.*\)$/, '')} ${num(args[0])}${unit}`;
    if (RANGE[operator]) return `${label(name)} ${RANGE[operator][0]} ${val(args[0])} ${RANGE[operator][1]} ${val(args[1])}`;
    return `${label(name)} ${OP[operator] || operator}${args.length && args[0] !== '' ? ' ' + val(args[0]) : ''}`;
  };
  const groups = (row?.or || []).map((g: any) => Object.entries(g?.when || {}).map(([n, c]) => one(n, c)).join(g?.match === 'any' ? ' or ' : ' and ')).filter(Boolean);
  // every action of the line: results it sets (empty ones set nothing), reasons, cleared reasons, the decision
  const more = (row?.more || []).map((m: any) => one(m.name, m.cell));
  conds.push(...more);
  const res = [...outs.map((o, i) => { const v = row?.outputs?.[i]; return v === null || v === undefined || v === '' ? '' : `${label(o.name)} = ${typeof v === 'string' && /^\w+$/.test(v) && label(v) !== v ? label(v) : value(v, kindOf(o.type), '=')}`; }).filter(Boolean),
    ...(row?.reasons || []).map((c: string) => `add reason ${c}`),
    ...(row?.clear || []).map((c: string) => `clear ${/^all$/i.test(c) ? 'all reasons so far' : /^outcome:/i.test(c) ? `every ${c.slice(8)} reason so far` : c}`),
    ...(row?.decision ? [`set outcome ${row.decision}`] : [])].join(', ') || 'nothing';
  const main = conds.join(row?.match === 'any' ? ' or ' : ' and ');
  const all = [main, ...groups].filter(Boolean);
  const days = isDated(row) ? `, ${dateWords(row)}` : '';
  // the "Otherwise" line of an earlier period is not the last one of the table
  const otherwise = last || (!!days && (row?.inputs || []).some((c: any) => parseCellExpression(c).operator === 'ELSE'));
  return all.length ? `If ${all.length > 1 ? all.map(x => `(${x})`).join(' or ') : all[0]} then ${res}${days}` : `${otherwise ? 'Otherwise' : 'Always'} ${res}${days}`;
}

export function tableSentences(def: any, label: (p: string) => string): string[] {
  const rules: any[] = def?.rules || [];
  return rules.map((r, i) => rowSentence(def, r, label, i === rules.length - 1));
}
