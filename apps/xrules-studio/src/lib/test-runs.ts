// Test results: which run is the latest, what broke since the run before, and the address of each case.
export interface CaseResult { id: string; name: string; pass: boolean; /** what did not match, in words */ checks?: string[] }
export interface CaseRun { id: string; targetType: 'topic' | 'rule'; targetId: string; topicId?: string; projectId?: string; name: string; /** false = the team may not open the rule or product, only see how its cases went */ canView?: boolean; createdAt: string; total: number; passed: number; failed: number; fields?: Record<string, [number, number]>; results?: CaseResult[] }

export const targetKey = (r: CaseRun) => `${r.targetType}:${r.targetId}`;
/** Runs come newest first. One per rule or product (its latest), or every run. */
export function runsShown(all: CaseRun[], kind: string, every: boolean): CaseRun[] {
  const seen = new Set<string>();
  return all.filter(r => !kind || r.targetType === kind).filter(r => every || (!seen.has(targetKey(r)) && !!seen.add(targetKey(r))));
}
/** Products whose saved cases fail and that no run in the list covers: a case run by itself leaves no run, and the product still fails. */
export function failingWithoutRun(topics: { id: string; name: string; projectId?: string; tests?: { total: number; pass: number; run: number } }[], runs: CaseRun[]): CaseRun[] {
  const ran = new Set([...runs.map(targetKey), ...runs.filter(r => r.failed && r.topicId).map(r => `topic:${r.topicId}`)]);
  return topics.filter(t => t.tests && t.tests.run > 0 && t.tests.pass < t.tests.total && !ran.has(`topic:${t.id}`)).map(t => ({ id: `topic:${t.id}`, targetType: 'topic', targetId: t.id, topicId: t.id, projectId: t.projectId, name: t.name,
    total: t.tests!.total, passed: t.tests!.pass, failed: t.tests!.run - t.tests!.pass, createdAt: '' } as CaseRun));
}
/** The run before this one of the same rule or product. */
export const runBefore = (all: CaseRun[], r: CaseRun) => all.slice(all.findIndex(x => x.id === r.id) + 1).find(x => targetKey(x) === targetKey(r));

export interface Since { broken: CaseResult[]; still: CaseResult[]; /** failing, and not in the run before */ fresh: CaseResult[]; fixed: CaseResult[] }
/** What changed since the run before; null when either run kept counts only. */
export function sinceBefore(r: CaseRun, before?: CaseRun): Since | null {
  if (!r.results || !before?.results) return null;
  const was = new Map(before.results.map(x => [x.id, x.pass]));
  const bad = r.results.filter(x => !x.pass);
  return { broken: bad.filter(x => was.get(x.id) === true), still: bad.filter(x => was.get(x.id) === false), fresh: bad.filter(x => !was.has(x.id)), fixed: r.results.filter(x => x.pass && was.get(x.id) === false) };
}
export function sinceText(s: Since | null, before?: CaseRun): string {
  if (!before) return 'First run';
  if (!s) return '—';
  return [s.broken.length && `${s.broken.length} broken`, s.fresh.length && `${s.fresh.length} new failing`, s.fixed.length && `${s.fixed.length} fixed`].filter(Boolean).join(' · ') || 'No change';
}
/** The Test tab of the rule or product with only its failing cases, and one of them open. */
export function casesHref(r: CaseRun, projectId: string, caseId?: string): string {
  const p = r.projectId || projectId; const q = `${caseId ? `case=${encodeURIComponent(caseId)}&` : ''}failing=1`;
  if (!r.failed) return r.targetType === 'rule' ? `/p/${p}/rules/${r.targetId}/tests` : `/p/${p}/topics/${r.targetId}?step=cases`;
  return r.targetType === 'rule' ? `/p/${p}/rules/${r.targetId}/tests?${q}` : `/p/${p}/topics/${r.targetId}?step=cases&${q}`;
}
/** The run open in the panel. The address names the rule or product, so a new run of it stays open; `none` = closed; empty = the first failing one, by name as listed. */
export function openRun(list: CaseRun[], at: string): CaseRun | null {
  if (at === 'none') return null;
  const hit = at && list.find(r => r.id === at || targetKey(r) === at);
  return hit || [...list].filter(r => r.failed > 0).sort((a, b) => a.name.localeCompare(b.name))[0] || null;
}
/** Fields that do not match in every case, worst first. */
export const fieldsOff = (fields?: Record<string, [number, number]>) => Object.entries(fields || {}).filter(([, [ok, n]]) => ok < n).sort((a, b) => a[1][0] / a[1][1] - b[1][0] / b[1][1]);
