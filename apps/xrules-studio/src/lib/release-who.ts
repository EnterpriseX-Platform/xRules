// Who may move a release to a stage, asked as the server does (platform/promotion assertStageOpen), so that the page says
// who it waits for before the press and not after it.
import type { Perms } from './perms';

/** The people a stage waits for, "Head of Release or lead@x"; empty when this person may promote there. */
export function waitingOn(promoters: string | undefined, me: string | undefined, p: Pick<Perms, 'teams' | 'everything'>, projectId?: string): string {
  const names = String(promoters || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
  if (!names.length || p.everything) return '';
  const mine = (p.teams || []).filter(t => !t.projects?.length || (!!projectId && t.projects.includes(projectId))).map(t => t.name.toLowerCase());
  return names.some(n => n.toLowerCase() === (me || '').toLowerCase() || mine.includes(n.toLowerCase())) ? '' : names.join(' or ');
}
/** Why there is no button for the open move, in one line; empty when there is one. */
export function noMoveHere(q: { mayRelease: boolean; production: boolean; stage: string; waitingOn: string }): string {
  if (!q.mayRelease) return 'You may not promote releases in this project';
  if (q.production) return 'Production is read-only here, promote from the server before it';
  return q.waitingOn ? `Waiting on ${q.waitingOn} to promote to ${q.stage}` : '';
}
