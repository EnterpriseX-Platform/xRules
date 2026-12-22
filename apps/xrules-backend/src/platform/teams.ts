// The seven teams as the testing gate and scorecards name them, and whether a user acts for a team.
// Rights come from the permission model (services/access.service: teams × areas × actions, can(user, area, action, ctx));
// each team is checked by the right that defines it, so an Admin-configured matrix decides.
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import type { Action, Area, Ctx } from '../services/access.service.js';
import { assertEdit, assertEditItem, assertProjectAccess, type Permission } from '../services/_access.js';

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
    // a role is the right that defines it, whatever the team that holds it is called: a team of some products acts for those
    const [area, action] = RIGHT[team] || ['models', 'edit'];
    if (RIGHT[team] || !cfg.teams.some((t: any) => t.name === team)) return (await acc.can(user, area, action, { workspaceId: ws, projectId, product })).allowed && (!product || await ofProduct(acc, cfg, user, ws, projectId, product, area as Area, action as Action));
    // a scorecard can name another team of the organization as its owner: its members, and nobody else while that team exists
    const mine = await acc.teamsOf(ws, user, cfg);
    if (mine.some((t: any) => t.name === team && (!t.projects?.length || t.projects.includes(projectId)))) return true;
    if (!mine.length || await (await import('../services/breakglass.service.js')).activeSession(ws, user.userId).catch(() => null)) return (await acc.can(user, area, action, { workspaceId: ws, projectId, product })).allowed;
    const tm = await import('../services/testmode.service.js'); if (!(await tm.adminBypass(user, ws))) return false;
    tm.noteBypass(`team:${team}`); return true;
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

/**
 * can() keeps a team to its products only in products and live settings. Work on the gate of one product (a load test, a drill,
 * a threshold) is work on that product in every area, so there the products of the team count too.
 */
async function ofProduct(acc: any, cfg: any, user: AuthUser, ws: string, projectId: string, product: string, area: Area, action: Action): Promise<boolean> {
  const mine: any[] = await acc.teamsOf(ws, user, cfg); const fit = mine.filter(t => !t.products?.length || t.products.includes(product));
  if (fit.length === mine.length) return true;
  const m = await prisma.workspaceMember.findFirst({ where: { workspaceId: ws, userId: user.userId } });
  if (m && fit.length && acc.decide(m, fit, cfg.model, area, action, { projectId, product }).allowed) return true;
  // a fix session or testing mode is not limited by teams
  if (await (await import('../services/breakglass.service.js')).activeSession(ws, user.userId).catch(() => null)) return true;
  const tm = await import('../services/testmode.service.js'); if (!(await tm.adminBypass(user, ws))) return false;
  tm.noteBypass(`${area}:${action}`); return true;
}

/**
 * A change that only a project administrator may make as long as nobody is in a team (connections, environments, releases):
 * people in teams need their team's right instead, people in no team stay administrators of the project.
 */
export async function assertRight(projectId: string, user: AuthUser, area: Area, action: Action, o: Omit<Ctx, 'projectId' | 'workspaceId'> & { alone?: Permission } = {}) {
  const { alone = 'admin', ...ctx } = o;
  const p = await assertProjectAccess(projectId, user);
  const { teamsOf } = await import('../services/access.service.js');
  // a System Administrator in a fix session works everywhere, also without a team
  const write = (await teamsOf(p.workspaceId, user)).length || await (await import('../services/breakglass.service.js')).activeSession(p.workspaceId, user.userId).catch(() => null);
  return assertEdit(p.id, user, area, { ...ctx, action, perm: write ? 'write' : alone });
}

const RANK = { VIEWER: 1, EDITOR: 2, ADMIN: 3 } as const; const NEEDS = { read: 1, write: 2, admin: 3 } as const;
/**
 * can(), assertEdit and assertReleaser for many projects at once: who the person is in each organization and project is read once
 * (a fixed number of queries), the rest is decided in memory. For counts and feeds; a change itself still asks its own check.
 */
export async function rightsFor(projects: { id: string; workspaceId: string; visibility: string; kind: string }[], user: AuthUser) {
  const acc = await import('../services/access.service.js'); const tm = await import('../services/testmode.service.js'); const bg = await import('../services/breakglass.service.js');
  const at = new Map(projects.map(p => [p.id, p]));
  const roles = new Map((projects.length ? await prisma.projectMember.findMany({ where: { userId: user.userId, projectId: { in: [...at.keys()] } }, select: { projectId: true, role: true } }) : []).map(m => [m.projectId, m.role as keyof typeof RANK]));
  const orgs = new Map(await Promise.all(Array.from(new Set(projects.map(p => p.workspaceId))).map(async id => {
    const [m, cfg, fix, testing] = await Promise.all([prisma.workspaceMember.findFirst({ where: { workspaceId: id, userId: user.userId } }), acc.getConfig(id), bg.activeSession(id, user.userId).catch(() => null), tm.adminBypass(user, id)]);
    return [id, { m, model: cfg.model, teams: await acc.teamsOf(id, user, cfg), fix: !!fix, free: !!fix || testing }] as const;
  })));
  const orgOf = (projectId: string) => orgs.get(at.get(projectId)?.workspaceId || '');
  const roleIn = (projectId: string): keyof typeof RANK | null => {                                 // as projectRoleFor (middleware/tenant)
    const p = at.get(projectId), m = orgOf(projectId)?.m; if (!p || !m) return null;
    if (m.role === 'OWNER' || m.role === 'ADMIN') return 'ADMIN';
    if (p.kind === 'INTEGRATION') return String(m.role) === 'INTEGRATOR' ? 'EDITOR' : roles.get(p.id) ?? 'VIEWER';
    return roles.get(p.id) ?? (p.visibility === 'PRIVATE' ? null : m.role === 'VIEWER' ? 'VIEWER' : 'EDITOR');
  };
  const may = (projectId: string, area: Area, action: Action, ctx: Ctx = {}) => { const o = orgOf(projectId); return !!o?.m && (o.free || acc.decide(o.m as any, o.teams, o.model, area, action, { ...ctx, projectId }).allowed); };
  const edit = (projectId: string, area: Area, o: Ctx & { action?: Action; perm?: Permission } = {}) => {
    const { action = 'edit', perm = 'write', ...ctx } = o; const role = roleIn(projectId);
    return !!role && RANK[role] >= NEEDS[perm] && (!orgOf(projectId)!.teams.length || may(projectId, area, action, ctx));
  };
  /** `of` = the products the release holds: a team that works for some products releases only those. */
  const release = (projectId: string, of: string[] = []) => {
    const o = orgOf(projectId); if (!o || !edit(projectId, 'release', { action: 'release', perm: o.teams.length || o.fix ? 'write' : 'admin' })) return false;
    const mine = o.teams.filter(t => acc.rightsIn(t, 'release').includes('release') && (!t.projects?.length || t.projects.includes(projectId)));
    return o.free || !o.teams.length || of.every(x => mine.some(t => !t.products.length || t.products.includes(x)));
  };
  /** Is the person one of these promoters of a stage (team names or e-mail addresses; nobody named = everyone who releases)? */
  const named = (projectId: string, names: string[]) => { const o = orgOf(projectId); const low = names.map(n => n.toLowerCase());
    return !low.length || !!o && (o.free || low.includes(String(user.email || '').toLowerCase()) || o.teams.some(t => (!t.projects?.length || t.projects.includes(projectId)) && low.includes(t.name.toLowerCase()))); };
  return { can: may, edit, release, named };
}

/**
 * Who may put a rule, a flow or an API live: whoever may submit or edit it. An approved request is the authority by itself: it goes live
 * on behalf of the person who submitted it, also when their team changed while it waited (assertPublishable checks what was approved).
 */
export async function assertPublisher(targetType: 'rule' | 'decision_flow' | 'api_spec', targetId: string, projectId: string, user: AuthUser) {
  const { askedBy, reviewRequired } = await import('../services/governance.service.js');
  if (await reviewRequired(projectId)) {
    const ok = await prisma.reviewRequest.findFirst({ where: { projectId, targetType, targetId, status: 'APPROVED' }, orderBy: { decidedAt: 'desc' }, select: { submittedBy: true, submittedById: true } });
    if (ok && askedBy(ok, user)) { await assertProjectAccess(projectId, user, 'write'); return; }
  }
  await assertEditItem(targetType, targetId, user, { action: 'submit' }).catch(() => assertEditItem(targetType, targetId, user));
}

/** The teams a user acts for in a project, for one product of it (for buttons on the gate). */
export async function teamsFor(user: AuthUser, projectId: string, product?: string | null): Promise<string[]> {
  const out: string[] = [];
  for (const t of Object.values(TEAMS)) if (await hasTeam(user, projectId, t, product)) out.push(t);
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
