// What a person can act on, from GET /platform/home. The feed holds only what they have the right to do, so the launcher,
// the bell and My work show it as it comes.
export interface Need { key: string; title: string; sub?: string; href: string; act: string; bad?: boolean }
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
/** one per change, like the Approvals list counts them */
export const waitingOf = (h: any): number => new Set(((h?.toApprove || []) as any[]).map(r => `${r.targetType}:${r.targetId}`)).size;

export function needsOf(h: any, signOff = false): Need[] {
  const waiting = waitingOf(h);
  return [
    ...((h?.failingTests || []) as any[]).map(c => ({ key: `f${c.id}`, title: c.count > 1 ? `${c.count} cases fail` : 'A case fails', sub: c.count > 1 ? [c.target, c.project].filter(Boolean).join(' · ') : `${c.target} · ${c.name}`, bad: true, act: 'Open',
      href: c.targetType === 'rule' ? `/p/${c.projectId}/rules/${c.targetId}/tests` : c.targetType === 'topic' ? `/p/${c.projectId}/topics/${c.targetId}?step=cases` : `/p/${c.projectId}/flows/${c.targetId}` })),
    ...(waiting ? [{ key: 'approve', title: `${waiting} waiting for ${signOff ? 'your sign-off' : 'you'}`, href: '/approvals', act: 'Open approvals' }] : []),
    ...((h?.toRelease || []) as any[]).map(r => ({ key: `r${r.projectId}`, title: `${n(r.count, 'approved change')} not in a release`, sub: [r.project, (r.products?.length ? r.products.map((p: any) => p.name) : r.items || []).slice(0, 3).join(', ')].filter(Boolean).join(' · '), href: `/p/${r.projectId}/releases`, act: 'Open releases' })),
    ...((h?.toPromote || []) as any[]).map(r => ({ key: `p${r.releaseId}`, title: `${r.release} can go to ${r.to}`, sub: `${r.project} · ${r.from ? `live in ${r.from}` : 'not live anywhere yet'}`, href: `/p/${r.projectId}/releases`, act: 'Open releases' })),
    ...((h?.dataReady || []) as any[]).map(d => (d.status === 'DECLINED'
      ? { key: `d${d.id}`, title: `"${d.term}" will not come`, sub: d.answer || undefined, href: `/p/${d.projectId}/vocabulary`, act: 'Open data', bad: true }
      : { key: `d${d.id}`, title: `"${d.term}" is ready`, sub: d.answer || undefined, href: `/p/${d.projectId}/vocabulary`, act: 'Open data' })),
    ...((h?.myRequests || []) as any[]).filter(r => r.status === 'APPROVED' || r.status === 'REJECTED').slice(0, 3).map(r => ({ key: `m${r.id}`, title: `${r.title} ${r.status === 'APPROVED' ? 'approved' : 'sent back'}`, sub: r.decisionNote || undefined, href: `/p/${r.projectId}/approvals?review=${r.id}`, act: 'Open', bad: r.status === 'REJECTED' })),
  ];
}

/** The open work of one app, in words, for its place in the launcher. */
export function openWork(app: string, h: any): string {
  if (!h) return '';
  const some = (k: number, one: string, many?: string) => (k ? n(k, one, many) : '');
  const drafts = ((h.topics || []) as any[]).filter(t => t.state === 'draft' || t.state === 'empty').length;
  const parts: Record<string, string[]> = {
    studio: [some(drafts, 'draft'), some((h.failingTests || []).length, 'failing test')],
    approvals: [some(waitingOf(h), 'waiting', 'waiting')],
    integration: [some((h.dataRequests || []).length, 'data request'), some(new Set(((h.apiErrors || []) as any[]).map(e => `${e.kind}:${e.targetId}`)).size, 'API with errors', 'APIs with errors')],
    models: [some(((h.toApprove || []) as any[]).filter(r => r.targetType === 'model' || /scorecard/i.test(r.title || '')).length, 'sign-off due', 'sign-offs due')],
    release: [some(((h.toRelease || []) as any[]).reduce((a, r) => a + r.count, 0), 'change to release', 'changes to release'), some((h.toPromote || []).length, 'release to promote', 'releases to promote')],
  };
  return (parts[app] || []).filter(Boolean).join(' · ') || 'No open items';
}
