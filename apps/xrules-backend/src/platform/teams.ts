// The seven teams as the testing gate and scorecards name them, and whether a user acts for a team.
// Rights come from the permission model (services/access.service: teams × areas × actions, can(user, area, action, ctx));
// each team is checked by the right that defines it, so an Admin-configured matrix decides.
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';

export const TEAMS = {
  RISK: 'Risk Modeling', MV: 'Model Validation', CP: 'Credit Policy', APPROVER: 'Policy Approver',
  ARCH: 'Architecture', OPS: 'Ops / Release', AUDIT: 'Audit / Management',
} as const;
export type TeamName = typeof TEAMS[keyof typeof TEAMS];

// the right that makes someone act for the team
const RIGHT: Record<string, [string, string]> = {
  [TEAMS.RISK]: ['models', 'edit'], [TEAMS.MV]: ['models', 'validate'], [TEAMS.CP]: ['products', 'edit'], [TEAMS.APPROVER]: ['products', 'approve'],
  [TEAMS.ARCH]: ['integration', 'edit'], [TEAMS.OPS]: ['release', 'release'], [TEAMS.AUDIT]: ['audit', 'view'],
};

export async function hasTeam(user: AuthUser, projectId: string, team: string, product?: string | null): Promise<boolean> {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
  if (!p) return false;
  try {
    const path = '../services/access.service.js'; const acc: any = await import(path);
    const ws = p.workspaceId;
    const cfg = await acc.getConfig(ws);
    const mine = cfg.enabled ? await acc.teamsOf(ws, user, cfg) : [];
    // a member of named teams acts for those teams only
    const here = mine.filter((t: any) => !t.projects?.length || t.projects.includes(projectId));
    if (here.some((t: any) => t.name === team)) return true;
    // an organization with its own team names: whoever holds the right that defines the role acts for it
    const [ar, ac] = RIGHT[team] || ['products', 'view'];
    if (mine.length && !cfg.teams.some((t: any) => t.name === team) && (await acc.can(user, ar, ac, { workspaceId: ws, projectId, product })).allowed) return true;
    if (mine.length) {   // testing mode: owners/admins act for every team
      const tm = await import('../services/testmode.service.js');
      if (await tm.adminBypass(user, ws)) { tm.noteBypass(`team:${team}`); return true; }
      return false;
    }
    const [area, action] = RIGHT[team] || ['products', 'view'];
    return (await acc.can(user, area, action, { workspaceId: ws, projectId, product })).allowed;
  } catch {
    // before the permission model: owners/admins act for every team, approvers for the approving teams, writers for the rest
    const m = await prisma.workspaceMember.findFirst({ where: { workspaceId: p.workspaceId, userId: user.userId } });
    if (!m) return false;
    if (m.role === 'OWNER' || m.role === 'ADMIN') return true;
    if (team === TEAMS.MV || team === TEAMS.APPROVER) return !!(m as any).canApprove;
    if (team === TEAMS.AUDIT) return true;
    return m.role !== 'VIEWER';
  }
}

/** The teams a user acts for in a project (for buttons on the gate). */
export async function teamsFor(user: AuthUser, projectId: string): Promise<string[]> {
  const out: string[] = [];
  for (const t of Object.values(TEAMS)) if (await hasTeam(user, projectId, t)) out.push(t);
  return out;
}

/** The organization's own team names for the gate's roles: the configured team holding the role's right (Settings › Teams),
 *  else the default name. Nothing on screen depends on the default names being used. */
export async function teamLabels(workspaceId: string): Promise<Record<string, string>> {
  const out: Record<string, string> = Object.fromEntries(Object.values(TEAMS).map(t => [t, t]));
  try {
    const acc: any = await import('../services/access.service.js');
    const cfg = await acc.getConfig(workspaceId);
    if (!cfg.enabled || !cfg.teams?.length) return out;
    for (const role of Object.values(TEAMS)) {
      if (cfg.teams.some((t: any) => t.name === role)) continue;
      const [area, action] = RIGHT[role];
      const t = cfg.teams.find((x: any) => (x.rights?.[area] || []).includes(action));
      if (t) out[role] = t.name;
    }
  } catch {}
  return out;
}
