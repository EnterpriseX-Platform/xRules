// How often a product run beside the old system gave the same answer: by result, and by the rule or flow that gave ours. The database counts;
// here the counts get their names and their order.
import { prisma } from '../config/database.js';
import { LIMITS, UNKNOWN } from './migrate/reconcile.js';

export type FieldCount = { field: string; total: number; same: number };
/** rule: an id, or what giver() says when there is none. */
export type RuleCount = { rule: string | null; total: number; same: number };
/** ruleId null: no rule or flow of the product; the name says why. */
export type RuleRate = { ruleId: string | null; name: string; kind: 'rule' | 'flow' | null; total: number; same: number };

/** The most differences first, then what was compared most often. */
const byDifferences = <T extends { total: number; same: number }>(xs: T[], name: (x: T) => string): T[] => [...xs].sort((a, b) => (b.total - b.same) - (a.total - a.same) || b.total - a.total || name(a).localeCompare(name(b)));
export const fieldRates = (rows: FieldCount[]): FieldCount[] => byDifferences(rows, x => x.field);
export function ruleRates(rows: RuleCount[], known: Map<string, { name: string; kind: 'rule' | 'flow' }>): RuleRate[] {
  const out = new Map<string, RuleRate>();
  for (const x of rows) {
    const id = x.rule ?? '', k = known.get(id); const name = k?.name ?? (id === '' ? 'No rule gives it' : id === UNKNOWN ? 'Unknown' : id === LIMITS ? 'Limits' : 'Removed rule');
    // rules that are gone are one row: nobody can open them
    const at = k ? id : `-${name}`, r = out.get(at) || { ruleId: k ? id : null, name, kind: k?.kind ?? null, total: 0, same: 0 }; r.total += x.total; r.same += x.same; out.set(at, r);
  }
  return byDifferences([...out.values()], x => x.name);
}
export async function ratesOf(fields: FieldCount[], rules: RuleCount[]): Promise<{ byField: FieldCount[]; byRule: RuleRate[] }> {
  const ids = [...new Set(rules.map(r => r.rule).filter((x): x is string => !!x && x !== UNKNOWN && x !== LIMITS))]; const which = { where: { id: { in: ids } }, select: { id: true, name: true } };
  const [rs, fs] = ids.length ? await Promise.all([prisma.rule.findMany(which), prisma.flow.findMany(which)]) : [[], []];
  return { byField: fieldRates(fields), byRule: ruleRates(rules, new Map<string, { name: string; kind: 'rule' | 'flow' }>([...rs.map(x => [x.id, { name: x.name, kind: 'rule' as const }] as const), ...fs.map(x => [x.id, { name: x.name, kind: 'flow' as const }] as const)])) };
}
