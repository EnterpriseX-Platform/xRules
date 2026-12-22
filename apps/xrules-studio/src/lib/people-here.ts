// What each member may do in one project, in words (Project settings, for administrators).
// The decision is lib/perms.ts mayDo, the same one the buttons use: project role first, then the teams.
import { mayDo, type Act, type Area, type Perms, type TeamRights } from './perms';

export interface Member { userId: string; name?: string | null; email?: string | null; role: string; canApprove?: boolean; canTune?: boolean }
export interface ProjectRole { userId: string; effectiveRole?: string | null }
export interface AccessAnswer {
  enabled?: boolean;
  teams?: (TeamRights & { members?: string[]; ssoGroups?: string[] })[];
  model?: { areas?: { key: string; label?: string; base: string; members: Record<string, string[]> }[] };
  modelView?: { areas?: { key: string; label?: string }[] };
  resources?: Partial<Record<'topics' | 'rules' | 'flows', { id: string; projectId: string }[]>>;
}
export interface PersonHere { userId: string; name: string; email: string; role: string | null; teams: string[]; change: string[]; approve: string[]; release: string[] }

const AREAS: [Area, string][] = [['products', 'Products'], ['shared_rules', 'Shared rules'], ['models', 'Models and scorecards'], ['data', 'Data'], ['integration', 'Integration'], ['live_params', 'Live settings'], ['release', 'Releases']];
const LISTED: [string, 'topics' | 'rules' | 'flows'][] = [['topics', 'topics'], ['rules', 'rules'], ['flows', 'flows']];

/** `data` came later than the other areas: a team saved before it changes data when it changes products, shared rules
 *  or integration (services/access.service rightsIn). GET /tenant/access gives what was saved, so it is filled in here. */
export function withDataRights(rights?: Record<string, string[] | undefined> | null): Record<string, string[]> {
  const r = Object.fromEntries(Object.entries(rights || {}).map(([k, v]) => [k, v || []])) as Record<string, string[]>;
  if (rights && Array.isArray(rights.data)) return r;
  const any = (x: string) => ['products', 'shared_rules', 'integration'].some(a => r[a]?.includes(x));
  return { ...r, data: [...(any('view') || any('edit') ? ['view'] : []), ...(any('edit') ? ['edit'] : [])] };
}
/** The rights of one member as GET /tenant would answer them for that person. */
export function permsOf(m: Member, a: AccessAnswer): Perms {
  const admin = m.role === 'OWNER' || m.role === 'ADMIN';
  const teams = a.enabled ? (a.teams || []).filter(t => t.members?.includes(m.userId)).map(t => ({ ...t, rights: withDataRights(t.rights) })) : [];
  return { admin, integrate: admin || m.role === 'INTEGRATOR', write: m.role !== 'VIEWER', approve: admin || !!m.canApprove, tune: admin || !!m.canTune, release: admin, role: m.role,
    teams, customAreas: teams.length ? a.model?.areas || [] : [] };
}

/** One row per member. People who cannot open the project have role null and nothing they may do. */
export function peopleHere(projectId: string, members: Member[], roles: ProjectRole[], a: AccessAnswer): PersonHere[] {
  const label = (key: string, or: string) => a.modelView?.areas?.find(x => x.key === key)?.label || or;
  // areas an admin made that hold something of this project (a whole project is already in the normal areas)
  const custom = (a.model?.areas || []).filter(c => !c.members?.projects?.includes(projectId)
    && LISTED.some(([k, r]) => (c.members?.[k] || []).some(id => a.resources?.[r]?.some(x => x.id === id && x.projectId === projectId))));
  return members.map(m => {
    const role = roles.find(r => r.userId === m.userId)?.effectiveRole ?? null;
    const p = permsOf(m, a);
    const here = (p.teams || []).filter(t => !t.projects?.length || t.projects.includes(projectId));
    const may = (area: Area, act: Act) => !!role && mayDo(p, area, act, { projectId, role });
    // a team limited to some products: say which, unless another of the person's teams covers them all
    const words = (area: Area, act: Act, text: string) => {
      if (area !== 'products' && area !== 'live_params') return text;
      const ts = here.filter(t => t.rights?.[area]?.includes(act));
      return ts.length && ts.every(t => t.products?.length) ? `${text} (${Array.from(new Set(ts.flatMap(t => t.products))).join(', ')})` : text;
    };
    const list = (acts: (area: Area) => Act[]) => [
      ...AREAS.flatMap(([area, text]) => { const act = acts(area).find(x => may(area, x)); return act ? [words(area, act, label(area, text))] : []; }),
      ...custom.flatMap(c => { const ids = Object.fromEntries(LISTED.map(([k]) => [k, c.members?.[k]?.[0]]));
        const at = { projectId, role, ruleId: ids.rules, flowId: ids.flows, topicId: ids.topics };
        return role && p.teams?.length && acts(c.base as Area).some(x => mayDo(p, c.base as Area, x, at)) ? [c.label || c.key] : []; }),
    ];
    return { userId: m.userId, name: m.name || m.email || m.userId, email: m.email || '', role, teams: role ? here.map(t => t.name) : [],
      change: list(area => (area === 'live_params' ? ['propose'] : area === 'release' ? [] : ['edit'])),
      approve: list(() => ['approve']), release: list(area => (area === 'release' ? ['release'] : [])) };
  });
}
