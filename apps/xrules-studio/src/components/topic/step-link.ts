// The link to a step of a run, for the case, Compare and Why this result.
export const linkCls = 'text-[#0f62fe] hover:underline';
/** The address of a rule or flow of the product, at a line when one is known; `caseId` opens the same case beside the rule. */
export function stepHref(projectId: string, id: string, decisions?: any[], line?: number, caseId?: string) {
  if (decisions?.find(d => d.id === id)?.kind === 'flow') return `/p/${projectId}/flows/${id}`;
  const q = [line ? `line=${line}` : '', caseId ? `case=${caseId}` : ''].filter(Boolean).join('&');
  return `/p/${projectId}/rules/${id}${q ? `?${q}` : ''}`;
}
