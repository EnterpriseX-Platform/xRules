// The product's cases beside a rule: which to show first, whether their results are older than the rule, and links to a line
// that keep the case open. What failed in a case and what set it is worked out in lib/product-test.
import { isFailing } from './product-test';

type Two = { here: any[]; other: any[] };
/** Broken cases, those that pass and those not run; the ones this rule had a part in apart from the rest. */
export function sortCases(cases: any[], applied: (c: any) => boolean): { broken: Two; passing: Two; waiting: any[] } {
  const two = (xs: any[]): Two => ({ here: xs.filter(applied), other: xs.filter(c => !applied(c)) });
  return { broken: two(cases.filter(isFailing)), passing: two(cases.filter(c => c?.lastStatus === 'PASS')), waiting: cases.filter(c => !isFailing(c) && c?.lastStatus !== 'PASS') };
}

/** True when a case was last run before the rule changed (or never), so its result says nothing about the draft. */
export const isStale = (cases: any[], changedAt?: string | null) => !!changedAt && cases.some(c => { const at = c?.lastResult?.at || c?.updatedAt; return !at || new Date(at).getTime() < new Date(changedAt).getTime(); });

/** A rule's address with the open case on it, so following a line keeps the case in view. Other addresses stay as they are. */
export function withCase(href: string, caseId?: string | null): string {
  const [path, query = ''] = href.split('?');
  if (!caseId || !/\/rules\/[^/]+$/.test(path)) return href;
  const q = new URLSearchParams(query); if (!q.has('case')) q.set('case', caseId);
  return `${path}?${q}`;
}
