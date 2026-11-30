// Read a decision-table row back as an English sentence (for review diffs and explanations).
import { parseCellExpression } from '../rule/operators';

const OP: Record<string, string> = { '=': 'is', '!=': 'is not', '<': 'is less than', '<=': 'is at most', '>': 'is more than', '>=': 'is at least', 'IN': 'is one of', '!IN': 'is not one of', 'NULL': 'is empty', '!NULL': 'has a value', 'C IN': 'contains', '!C IN': 'does not contain', 'C TXT': 'contains', '!C TXT': 'does not contain', 'STARTS': 'starts with' };
const num = (v: any) => (v !== '' && v !== null && v !== undefined && /^-?\d+(\.\d+)?$/.test(String(v).trim()) ? Number(v).toLocaleString('en-US') : String(v ?? ''));

export function rowSentence(def: any, row: any, label: (p: string) => string, last: boolean): string {
  const ins: any[] = def?.inputs || []; const outs: any[] = def?.outputs || [];
  const conds = ins.map((c, i) => {
    const { operator, args } = parseCellExpression(row?.inputs?.[i]);
    if (operator === 'ANY' || operator === 'ELSE') return '';
    if (operator.startsWith('BTW')) return `${label(c.name)} is between ${num(args[0])} and ${num(args[1])}`;
    const o = OP[operator] || operator;
    return `${label(c.name)} ${o}${args.length && args[0] !== '' ? ' ' + num(args[0]) : ''}`;
  }).filter(Boolean);
  const one = (name: string, cell: any) => {
    const { operator, args } = parseCellExpression(cell);
    if (operator.startsWith('BTW')) return `${label(name)} is between ${num(args[0])} and ${num(args[1])}`;
    return `${label(name)} ${OP[operator] || operator}${args.length && args[0] !== '' ? ' ' + num(args[0]) : ''}`;
  };
  const groups = (row?.or || []).map((g: any) => Object.entries(g?.when || {}).map(([n, c]) => one(n, c)).join(g?.match === 'any' ? ' or ' : ' and ')).filter(Boolean);
  // every action of the line: results it sets (empty ones set nothing), reasons, cleared reasons, the decision
  const more = (row?.more || []).map((m: any) => one(m.name, m.cell));
  conds.push(...more);
  const res = [...outs.map((o, i) => { const v = row?.outputs?.[i]; return v === null || v === undefined || v === '' ? '' : `${label(o.name)} = ${typeof v === 'string' && /^\w+$/.test(v) && label(v) !== v ? label(v) : num(v)}`; }).filter(Boolean),
    ...(row?.reasons || []).map((c: string) => `add reason ${c}`),
    ...(row?.clear || []).map((c: string) => `clear ${/^all$/i.test(c) ? 'all reasons so far' : /^outcome:/i.test(c) ? `every ${c.slice(8)} reason so far` : c}`),
    ...(row?.decision ? [`set decision ${row.decision}`] : [])].join(', ') || 'nothing';
  const main = conds.join(row?.match === 'any' ? ' or ' : ' and ');
  const all = [main, ...groups].filter(Boolean);
  return all.length ? `If ${all.length > 1 ? all.map(x => `(${x})`).join(' or ') : all[0]} then ${res}` : `${last ? 'Otherwise' : 'Always'} ${res}`;
}

export function tableSentences(def: any, label: (p: string) => string): string[] {
  const rules: any[] = def?.rules || [];
  return rules.map((r, i) => rowSentence(def, r, label, i === rules.length - 1));
}
