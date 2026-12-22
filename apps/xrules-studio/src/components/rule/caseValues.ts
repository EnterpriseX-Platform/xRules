// The values of a test case as this rule sees them: what was sent, and what the steps before the rule worked out.
export type TestCase = { id: string; name?: string; input?: any; lastStatus?: string; lastResult?: any; _removed?: boolean };
const traceOf = (c?: TestCase | null): any[] => c?.lastResult?.output?._trace || [];
const bad = (c: TestCase) => c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR';

export function caseValues(c: TestCase | null | undefined, ruleId: string): Record<string, any> {
  const trace = traceOf(c); const at = trace.findIndex(t => t?.id === ruleId); const out: Record<string, any> = { ...(c?.input && typeof c.input === 'object' ? c.input : {}) };
  // without the rule in the last run nothing says which steps come before it: only what was sent
  trace.slice(0, Math.max(0, at)).forEach(t => { if (t?.output && typeof t.output === 'object' && !Array.isArray(t.output)) Object.entries(t.output).forEach(([k, v]) => { if (!k.startsWith('_') && v !== null && v !== undefined) out[k] = v; }); });
  return out;
}
/** The lines of this rule the case used in its last run (1, 2, …). */
export const caseLines = (c: TestCase | null | undefined, ruleId: string): number[] => traceOf(c).find(t => t?.id === ruleId)?.lines || [];

/** The case to show: the one in the address, else the first failing one this rule took part in, else the first it took part in. */
export function pickCase(cases: TestCase[], id: string | null | undefined, ruleId: string): TestCase | undefined {
  const list = cases.filter(c => !c._removed); const named = id ? list.find(c => c.id === id) : undefined; if (named) return named;
  const mine = list.filter(c => traceOf(c).some(t => t?.id === ruleId && !t.skipped));
  return mine.find(bad) || mine[0] || list.find(bad) || list[0];
}
export const readPath = (o: any, p: string): any => (o && typeof o === 'object' && p in o ? o[p] : String(p).split('.').reduce((a: any, k) => (a === null || a === undefined ? undefined : a[k]), o));
/** The values with some typed over them, by path ("applicant.age"). What was not typed stays. */
export function withValues(base: Record<string, any>, typed: Record<string, any> | null): Record<string, any> {
  if (!typed) return base; const out: Record<string, any> = { ...base };
  for (const [path, v] of Object.entries(typed)) {
    const ks = path.split('.'); let at = out;
    // a value inside a list has no one place: it is only read by its full path
    for (const k of ks.slice(0, -1)) { const cur = at[k]; if (Array.isArray(cur)) { at = {}; break; } at = at[k] = cur && typeof cur === 'object' ? { ...cur } : {}; }
    at[ks[ks.length - 1]] = v; out[path] = v;
  }
  return out;
}
