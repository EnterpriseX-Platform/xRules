// What a person can act on, from GET /platform/home. The feed holds only what they have the right to do, so the launcher,
// the bell and My work show it as it comes.
export interface Need { key: string; title: string; sub?: string; href: string; bad?: boolean;
  /** the kind of work, in the word of the button that finishes it */ type: string; project?: string; /** who asked */ from?: string; /** waiting since */ since?: string }
const n = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;
const time = (s?: string | null) => (s ? +new Date(s) || 0 : 0);
/** one per change, like the Approvals list counts them: asking again for the same change replaces the older request */
export const changesWaiting = (h: any): any[] => {
  const by = new Map<string, any>();
  for (const r of (h?.toApprove || []) as any[]) { const k = `${r.targetType}:${r.targetId}`; const x = by.get(k); if (!x || time(r.createdAt) > time(x.createdAt)) by.set(k, r); }
  return Array.from(by.values());
};
/** The one number of approvals waiting for this person: on the bell, in the menu (there of one project when the item opens one). */
export const waitingOf = (h: any, projectId?: string): number => changesWaiting(h).filter(r => !projectId || r.projectId === projectId).length;
/** Oldest first. What has no date in the feed keeps its place after the dated ones. */
export const oldestFirst = <T extends { since?: string }>(rows: T[]): T[] => [...rows].sort((a, b) => (time(a.since) || Infinity) === (time(b.since) || Infinity) ? 0 : (time(a.since) || Infinity) - (time(b.since) || Infinity));

/** One row per real item, each opening the item itself. */
export function needsOf(h: any, signOff = false): Need[] {
  // the cases step takes ?case=<id> (that case open) and failing=1 (only the failing ones)
  const cases = (c: any) => { const q = `${c.count > 1 ? '' : `case=${c.id}&`}failing=1`;
    return c.targetType === 'rule' ? `/p/${c.projectId}/rules/${c.targetId}/tests?${q}` : c.targetType === 'topic' ? `/p/${c.projectId}/topics/${c.targetId}?step=cases&${q}` : `/p/${c.projectId}/flows/${c.targetId}`; };
  return oldestFirst([
    ...((h?.failingTests || []) as any[]).map((c): Need => ({ key: `f${c.id}`, type: 'Fix cases', title: c.count > 1 ? `${c.target}: ${c.count} cases fail` : `${c.target}: 1 case fails`, sub: c.count > 1 ? undefined : c.name, bad: true, project: c.project, since: c.updatedAt, href: cases(c) })),
    ...changesWaiting(h).map((r): Need => ({ key: `a${r.id}`, type: signOff ? 'Sign off' : 'Approve', title: r.title, href: `/approvals?review=${r.id}`, project: r.project, from: r.submittedBy || undefined, since: r.createdAt })),
    ...((h?.toRelease || []) as any[]).map((r): Need => ({ key: `r${r.projectId}`, type: 'Release', title: `${n(r.count, 'approved change')} not in a release`, sub: (r.products?.length ? r.products.map((p: any) => p.name) : r.items || []).slice(0, 3).join(', ') || undefined, project: r.project, from: r.by || undefined, since: r.since, href: `/p/${r.projectId}/releases?tab=ready` })),
    ...((h?.toPromote || []) as any[]).map((r): Need => ({ key: `p${r.releaseId}`, type: 'Promote', title: `${r.release} can go to ${r.to}`, sub: r.from ? `live in ${r.from}` : 'not live anywhere yet', project: r.project, since: r.createdAt, href: `/p/${r.projectId}/releases?to=${encodeURIComponent(String(r.to || '').toUpperCase())}&release=${r.releaseId}` })),
  ]);
}

export interface Asked { key: string; title: string; state: string; tone: 'pass' | 'attn' | 'fail'; note?: string; project?: string; href: string; at?: string }
/** What came of this person's own requests: changes they submitted and data they asked for. Sent back and declined first, then waiting. */
export function myRequestsOf(h: any): Asked[] {
  const names = new Map<string, string>();
  for (const l of ['topics', 'toApprove', 'failingTests', 'dataRequests', 'myDataRequests', 'toRelease', 'toPromote']) for (const x of (h?.[l] || []) as any[]) if (x?.projectId && x.project) names.set(x.projectId, x.project);
  const at = (x: any): string | undefined => x.project || names.get(x.projectId);
  const REVIEW: Record<string, [string, Asked['tone']]> = { REJECTED: ['Sent back', 'fail'], PENDING: ['Waiting for approval', 'attn'], APPROVED: ['Approved', 'pass'] };
  const rank = { fail: 0, attn: 1, pass: 2 };
  return [
    ...((h?.myRequests || []) as any[]).filter(r => REVIEW[r.status]).map((r): Asked => ({ key: `m${r.id}`, title: r.title, state: REVIEW[r.status][0], tone: REVIEW[r.status][1], note: r.decisionNote || undefined, project: at(r), href: `/p/${r.projectId}/approvals?review=${r.id}`, at: r.createdAt })),
    ...((h?.myDataRequests || []) as any[]).map((d): Asked => ({ key: `o${d.id}`, title: `Data: ${d.term}`, state: 'No answer yet', tone: 'attn', project: at(d), href: `/p/${d.projectId}/vocabulary`, at: d.createdAt })),
    ...((h?.dataReady || []) as any[]).map((d): Asked => ({ key: `d${d.id}`, title: `Data: ${d.term}`, state: d.status === 'DECLINED' ? 'Will not come' : 'Ready', tone: d.status === 'DECLINED' ? 'fail' : 'pass', note: d.answer || undefined, project: at(d), href: `/p/${d.projectId}/vocabulary`, at: d.doneAt || d.createdAt })),
  ].sort((a, b) => rank[a.tone] - rank[b.tone] || time(b.at) - time(a.at));
}

/** Fix sessions that changed something in a project of this person: told once, in the bell. The audit trail is only for who may read it. */
export const fixNews = (h: any, readsAudit: (projectId: string) => boolean = () => true): { id: string; text: string; href: string; at?: string }[] => ((h?.fixSessions || []) as any[]).map(s => ({ id: `fix:${s.id}:${s.projectId}`,
  text: `${s.by ? `${s.by} changed ${n(s.actions, 'thing')}` : `${n(s.actions, 'thing')} changed`} in ${s.project} in a fix session${s.reason ? `: ${s.reason}` : ''}`, href: `/p/${s.projectId}${readsAudit(s.projectId) ? '/audit-trail' : ''}`, at: s.endedAt }));

/** Products with something open: a draft, changes not approved yet, a review or a failing case. The failing ones first. */
export const openProducts = (h: any): any[] => ((h?.topics || []) as any[]).filter(t => t.state !== 'live' || t.changes > 0 || t.tests?.fail > 0).sort((a, b) => (b.tests?.fail || 0) - (a.tests?.fail || 0));

/** The open work of one app, in words, for its place in the launcher. */
export function openWork(app: string, h: any): string {
  if (!h) return '';
  const some = (k: number, one: string, many?: string) => (k ? n(k, one, many) : '');
  const drafts = ((h.topics || []) as any[]).filter(t => t.state === 'draft' || t.state === 'empty').length;
  const parts: Record<string, string[]> = {
    studio: [some(drafts, 'draft'), some((h.failingTests || []).length, 'failing test')],
    approvals: [some(waitingOf(h), 'waiting', 'waiting')],
    integration: [some((h.dataRequests || []).length, 'data request')],
    // the failed calls are listed on Monitor › Overview
    monitor: [some(new Set(((h.apiErrors || []) as any[]).map(e => `${e.kind}:${e.targetId}`)).size, 'API with errors', 'APIs with errors')],
    models: [some(((h.toApprove || []) as any[]).filter(r => r.targetType === 'model' || /scorecard/i.test(r.title || '')).length, 'sign-off due', 'sign-offs due')],
    release: [some(((h.toRelease || []) as any[]).reduce((a, r) => a + r.count, 0), 'change to release', 'changes to release'), some((h.toPromote || []).length, 'release to promote', 'releases to promote')],
  };
  return (parts[app] || []).filter(Boolean).join(' · ') || 'No open items';
}
