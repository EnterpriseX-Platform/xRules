// Where a person is in a product, read from and written to the address: the tab, and on Test the open case, the filter and
// what is compared. Going to a rule and pressing Back returns to the same case and filter.

export const PRODUCT_STEPS = ['data', 'reasons', 'steps', 'rules', 'cases', 'approval', 'golive'] as const;
export type ProductStep = typeof PRODUCT_STEPS[number] | 'details';
/** Set once and rarely changed later: under "Set up" once the product has rules. */
export const SETUP_STEPS: readonly ProductStep[] = ['data', 'reasons', 'steps', 'details'];

// ?step= accepts the step's id or the word on its tab (outcomes, test, tests, cases…); "What if" is now a compare in Test
const ALIAS: Record<string, ProductStep> = { outcomes: 'reasons', 'outcomes-reasons': 'reasons', reasons: 'reasons', test: 'cases', tests: 'cases', cases: 'cases', compare: 'cases', impact: 'cases', 'what-if': 'cases',
  data: 'data', setup: 'data', 'set-up': 'data', steps: 'steps', details: 'details', settings: 'details', rules: 'rules', approval: 'approval', approvals: 'approval', golive: 'golive', 'go-live': 'golive', live: 'golive', release: 'golive' };

/** The step the address asks for; without one, the tab the person's team works on (start), or the first set-up step of a product that has no rules yet. */
export function stepOf(asked: string | null | undefined, view: string | null | undefined, hasRules: boolean, start: ProductStep = 'rules'): ProductStep {
  const step = ALIAS[String(asked || '').toLowerCase()];
  // the guided steps of a new product show its details beside the steps
  if (step) return step === 'details' && !hasRules ? 'steps' : step;
  return view === 'approval' ? 'approval' : hasRules ? start : 'data';
}

type Params = { get(k: string): string | null } | null | undefined;
/** A query with some values set or taken out (null or ''); the rest stays as it was. */
export function patchQuery(query: string, patch: Record<string, string | null | undefined>): string {
  const q = new URLSearchParams(query);
  for (const [k, v] of Object.entries(patch)) { if (v === null || v === undefined || v === '') q.delete(k); else q.set(k, v); }
  return q.toString();
}

export type Ver = 'draft' | number;
export type CompareData = 'saved' | 'recent' | 'vary' | 'own';
/**
 * What Test shows. ?compare=baseline the whole product against its saved baseline · rule one rule, version against version ·
 * live the same against what is live, run at once (the approval page links to it).
 */
export interface TestAddress { caseId: string | null; failing: boolean; compare: '' | 'baseline' | 'rule'; runNow: boolean; rule: string; data: CompareData; now: Ver; with: Ver | 'none' | '' }
const version = (v: string | null): Ver | '' => (v === 'draft' ? 'draft' : v && /^\d+$/.test(v) ? Number(v) : '');
export function testAddress(sp: Params): TestAddress {
  const g = (k: string) => sp?.get(k) || '';
  const c = g('compare').toLowerCase(); const step = g('step').toLowerCase();
  const data = g('data').toLowerCase();
  return {
    caseId: g('case') || null, failing: g('failing') === '1',
    compare: c === 'baseline' || (!c && COMPARE_STEPS.includes(step)) ? 'baseline' : c ? 'rule' : '',
    runNow: c === 'live', rule: g('rule'),
    data: (['recent', 'vary', 'own'].includes(data) ? data : 'saved') as CompareData,
    now: version(g('now')) || 'draft', with: g('with') === 'none' ? 'none' : version(g('with')),
  };
}

const COMPARE_STEPS = ['compare', 'impact', 'what-if'];
/** A change of what Test shows. An address that opened Compare by its ?step= word becomes the plain Test one, or closing Compare would open it again. */
export function testPatch(query: string, patch: Record<string, string | null | undefined>): string {
  const step = String(new URLSearchParams(query).get('step') || '').toLowerCase();
  return patchQuery(query, COMPARE_STEPS.includes(step) ? { step: 'cases', compare: 'baseline', ...patch } : patch);
}

/** The version to compare with: the one asked for, else the live one; never the version that is run itself. */
export function againstOf(a: TestAddress, live?: number): Ver | '' {
  if (a.with === 'none') return '';
  const v = a.with || live || '';
  return v === a.now ? '' : v;
}
