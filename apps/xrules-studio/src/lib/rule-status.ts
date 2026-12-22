// How a product's cases stand for one rule, and the state of a rule in a list of rules.
import { appliedIn, brokenLines, isFailing } from './product-test';

export type RuleCases = { fail: number; total: number; /** the line that stops every case, when it is in this rule */ broken?: number };
/** Per rule: the cases it had a part in, of the product and of its own, and how many of them fail. */
export function casesByRule(ds: any[], cases: any[]): Map<string, RuleCases> {
  const ran = cases.filter(c => !c?._removed && (isFailing(c) || c?.lastStatus === 'PASS')); const stops = brokenLines(ran);
  return new Map(ds.map(d => {
    const mine = ran.filter(c => appliedIn(c, d.id)); const stop = stops.find(e => e.ruleId === d.id);
    return [d.id, { fail: mine.filter(isFailing).length + (d.tests?.fail || 0), total: mine.length + (d.tests?.total || 0), ...(stop && { broken: stop.line ?? 0 }) }] as [string, RuleCases];
  }));
}
export const fails = (c?: RuleCases) => !!c && (c.fail > 0 || c.broken !== undefined);
/** Failing cases no rule had a part in: nothing in the list of failing rules shows them. */
export const failingNowhere = (ds: any[], cases: any[]): number => cases.filter(c => !c?._removed && isFailing(c) && !ds.some(d => appliedIn(c, d.id)) && !brokenLines([c]).length).length;

export function listState(d: any): { tone: 'pass' | 'attn' | 'draft'; words: string } {
  if (String(d?.status).toLowerCase() === 'archived') return { tone: 'draft', words: 'Archived' };
  if (String(d?.reviewState || '').toUpperCase() === 'PENDING') return { tone: 'attn', words: 'In approval' };
  return String(d?.status).toLowerCase() === 'published' ? { tone: 'pass', words: `Live${d.version ? ` v${d.version}` : ''}` } : { tone: 'draft', words: 'Draft' };
}

/** How far to move an item so that it passes the next one the list shows: an archived rule keeps its place but is not shown. */
export function stepOver(items: string[], shown: (id: string) => boolean, id: string, by: -1 | 1): number {
  const at = items.indexOf(id); if (at < 0) return 0;
  for (let i = at + by; i >= 0 && i < items.length; i += by) if (shown(items[i])) return i - at;
  return 0;
}
