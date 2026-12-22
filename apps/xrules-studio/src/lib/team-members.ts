// Which teams a person is in. The teams are saved all together (POST /tenant/access), so a change takes the teams as they
// are saved now and touches nothing but the member lists.
import { api } from './api';

export interface TeamRow { id: string; name: string; members?: string[]; [k: string]: unknown }
export const teamsOf = (teams: TeamRow[], userId: string): TeamRow[] => teams.filter(t => t.members?.includes(userId));
/** The teams with this person in exactly the ones named; null when that is so already. */
export function withMember(teams: TeamRow[], userId: string, teamIds: string[]): TeamRow[] | null {
  let changed = false;
  const next = teams.map(t => {
    const is = !!t.members?.includes(userId), want = teamIds.includes(t.id);
    if (is === want) return t;
    changed = true; return { ...t, members: want ? [...(t.members || []), userId] : (t.members || []).filter(x => x !== userId) };
  });
  return changed ? next : null;
}
/** Reads the saved teams first, so a team somebody else changed meanwhile keeps that change. `enabled` goes back as it was. */
export async function saveTeamsOf(userId: string, teamIds: string[]): Promise<void> {
  const cfg = await api.get<{ enabled?: boolean; teams?: TeamRow[] }>('/tenant/access');
  const gone = teamIds.filter(id => !(cfg.teams || []).some(t => t.id === id));
  if (gone.length) throw new Error('One of these teams was removed meanwhile. Reload the page.');
  const teams = withMember(cfg.teams || [], userId, teamIds);
  if (teams) await api.post('/tenant/access', { enabled: !!cfg.enabled, teams });
}
