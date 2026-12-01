// Teams and permissions, configured by an admin per organization (workspace.settings.access), no names in code paths.
//
// Stable check API (other modules call these):
//   can(user, area, action, ctx?)        -> Promise<{ allowed: boolean; reason?: string; teams: string[] }>
//   assertCan(user, area, action, ctx?)  -> throws ForbiddenError when not allowed
//   areaOf(targetType, targetId)         -> { area, projectId, product } for a rule / flow / api_spec / model / release / param_change / rollback
//   HTTP: GET /access/can?area=&action=&projectId=&resourceType=&resourceId=  -> { allowed, reason, teams }
//
// Areas: models · shared_rules · products · integration · release · live_params · audit
// Actions: view · use · edit · submit · approve · release · propose
// When the organization has no teams configured, or the user belongs to no team, the tenant role decides
// (OWNER/ADMIN everything; INTEGRATOR integration; MEMBER products/shared rules; VIEWER view; canApprove/canTune flags).
import { prisma } from '../config/database.js';
import { ForbiddenError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';

export const AREAS = ['models', 'shared_rules', 'products', 'integration', 'release', 'live_params', 'audit'] as const;
export const ACTIONS = ['view', 'use', 'edit', 'submit', 'approve', 'release', 'propose'] as const;
export type Area = typeof AREAS[number];
export type Action = typeof ACTIONS[number];

export interface Team {
  id: string; name: string;
  description?: string;           // what the team is for (shown on the Teams page)
  ssoGroups: string[];            // directory / SSO group names that put a user in this team
  members: string[];              // user ids assigned by an admin
  products: string[];             // empty = all products; otherwise only these (products area, live params)
  rights: Partial<Record<Area, Action[]>>;
}
export interface AccessConfig { enabled: boolean; teams: Team[] }

const V: Action[] = ['view'];
/** The starting matrix an admin can load and then change. */
export function defaultTeams(): Team[] {
  const t = (id: string, name: string, rights: Team['rights']): Team => ({ id, name, ssoGroups: [], members: [], products: [], rights: { audit: [], ...rights } });
  return [
    t('risk-modeling', 'Risk Modeling', { models: ['view', 'edit', 'submit'], shared_rules: V, products: V, integration: V, release: V, live_params: V }),
    t('model-validation', 'Model Validation', { models: ['view', 'approve'], shared_rules: V, products: V, integration: V, release: V, live_params: V }),
    t('credit-policy', 'Credit Policy', { models: ['view', 'use'], shared_rules: ['view', 'edit', 'submit'], products: ['view', 'edit', 'submit'], integration: V, release: V, live_params: ['view', 'propose'] }),
    // rollbacks are requested by Ops / Release and signed off by the policy approver (someone other than the requester)
    t('policy-approver', 'Policy Approver', { models: V, shared_rules: ['view', 'approve'], products: ['view', 'approve'], integration: V, release: ['view', 'approve'], live_params: ['view', 'approve'] }),
    t('architecture', 'Architecture', { models: V, shared_rules: V, products: V, integration: ['view', 'edit', 'submit', 'approve'], release: V, live_params: V }),
    t('ops-release', 'Ops / Release', { models: V, shared_rules: V, products: V, integration: ['view', 'approve'], release: ['view', 'release'], live_params: V }),
    t('audit-management', 'Audit / Management', { models: V, shared_rules: V, products: V, integration: V, release: V, live_params: V, audit: V }),
  ];
}

export async function getConfig(workspaceId: string): Promise<AccessConfig> {
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const a = (w?.settings as any)?.access;
  return { enabled: !!a?.enabled, teams: Array.isArray(a?.teams) ? a.teams : [] };
}

function clean(t: any): Team {
  const id = String(t.id || t.name || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id || !String(t.name || '').trim()) throw new ValidationError('Every team needs a name');
  const rights: Team['rights'] = {};
  for (const a of AREAS) rights[a] = (Array.isArray(t.rights?.[a]) ? t.rights[a] : []).filter((x: any) => (ACTIONS as readonly string[]).includes(x));
  const list = (v: any) => (Array.isArray(v) ? v : []).map((x: any) => String(x).trim()).filter(Boolean);
  return { id, name: String(t.name).trim(), description: String(t.description || '').trim().slice(0, 300), ssoGroups: list(t.ssoGroups), members: list(t.members), products: list(t.products), rights };
}

/** Products in the organization (from topics), each with its topics: what a team's product scope can name. */
export async function productsIn(workspaceId: string) {
  const projectIds = (await prisma.project.findMany({ where: { workspaceId }, select: { id: true } })).map(p => p.id);
  const topics = await prisma.topic.findMany({ where: { projectId: { in: projectIds }, deletedAt: null, product: { not: null } }, select: { name: true, product: true }, orderBy: { name: 'asc' } });
  const m = new Map<string, string[]>();
  for (const t of topics) { const k = String(t.product).trim(); if (!k) continue; m.set(k, [...(m.get(k) || []), t.name]); }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, topics]) => ({ name, topics }));
}

export async function saveConfig(workspaceId: string, body: any, user: AuthUser): Promise<AccessConfig> {
  const teams = (Array.isArray(body?.teams) ? body.teams : []).map(clean);
  const known = (await productsIn(workspaceId)).map(p => p.name);
  for (const t of teams as Team[]) {
    const bad = t.products.filter(p => !known.includes(p));
    if (bad.length) throw new ValidationError(`${t.name}: ${bad.join(', ')} ${bad.length > 1 ? 'are not products' : 'is not a product'}. Products: ${known.join(', ')}`);
  }
  if (new Set(teams.map((t: Team) => t.id)).size !== teams.length) throw new ValidationError('Team names must be different');
  const cur = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const before = (cur?.settings as any)?.access;
  const access = { enabled: !!body?.enabled, teams };
  await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: { ...((cur?.settings as any) || {}), access } as any } });
  await prisma.auditLog.create({ data: { workspaceId, userId: user.userId, action: 'access.update', resource: 'member', resourceId: workspaceId,
    details: { enabled: access.enabled, teams: teams.map((t: Team) => ({ name: t.name, members: t.members.length, products: t.products, ssoGroups: t.ssoGroups })), wasEnabled: !!before?.enabled } } }).catch(() => {});
  return access;
}

/** The teams a user is in: assigned by an admin, or through a directory group carried on the login (user.groups). */
export async function teamsOf(workspaceId: string, user: AuthUser, cfg?: AccessConfig): Promise<Team[]> {
  const c = cfg || await getConfig(workspaceId);
  if (!c.enabled) return [];
  const groups: string[] = ((user as any).groups || []).map((g: string) => g.toLowerCase());
  return c.teams.filter(t => t.members.includes(user.userId) || t.ssoGroups.some(g => groups.includes(g.toLowerCase())));
}

export interface Ctx { workspaceId?: string; projectId?: string; product?: string | null; resourceType?: string; resourceId?: string }

/** Which area a governed object belongs to, and its product. */
export async function areaOf(targetType: string, targetId: string): Promise<{ area: Area; projectId?: string; product?: string | null }> {
  if (targetType === 'rule') {
    const r = await prisma.rule.findUnique({ where: { id: targetId }, select: { projectId: true, topicId: true, type: true } });
    if (!r) return { area: 'products' };
    if (String(r.type).toUpperCase().includes('SCORECARD')) return { area: 'models', projectId: r.projectId };
    if (!r.topicId) return { area: 'shared_rules', projectId: r.projectId };
    const t = await prisma.topic.findUnique({ where: { id: r.topicId }, select: { product: true } });
    return { area: 'products', projectId: r.projectId, product: t?.product ?? null };
  }
  if (targetType === 'topic') { const t = await prisma.topic.findUnique({ where: { id: targetId }, select: { projectId: true, product: true } }); return { area: 'products', projectId: t?.projectId, product: t?.product ?? null }; }
  if (targetType === 'model') { const m = await prisma.model.findUnique({ where: { id: targetId }, select: { projectId: true } }); return { area: 'models', projectId: m?.projectId }; }
  if (targetType === 'decision_flow') { const f = await prisma.flow.findUnique({ where: { id: targetId }, select: { projectId: true } }); return { area: 'integration', projectId: f?.projectId }; }
  if (targetType === 'api_spec') { const s = await prisma.apiSpec.findUnique({ where: { id: targetId }, select: { projectId: true } }); return { area: 'integration', projectId: s?.projectId }; }
  if (targetType === 'param_change') return { area: 'live_params', projectId: targetId };
  if (targetType === 'rollback' || targetType === 'release') { const r = await prisma.release.findUnique({ where: { id: targetId }, select: { projectId: true } }); return { area: 'release', projectId: r?.projectId }; }
  return { area: 'products' };
}

async function workspaceOf(ctx: Ctx): Promise<string | undefined> {
  if (ctx.workspaceId) return ctx.workspaceId;
  if (ctx.projectId) return (await prisma.project.findUnique({ where: { id: ctx.projectId }, select: { workspaceId: true } }))?.workspaceId;
  return undefined;
}

function byRole(role: string, m: { canApprove?: boolean; canTune?: boolean }, area: Area, action: Action): boolean {
  if (role === 'OWNER' || role === 'ADMIN') return true;
  if (action === 'view' || action === 'use') return true;
  if (action === 'approve') return !!m.canApprove;
  if (area === 'live_params') return action === 'propose' && !!m.canTune;
  if (area === 'release') return false;
  if (area === 'integration') return role === 'INTEGRATOR' && (action === 'edit' || action === 'submit');
  if (area === 'audit') return false;
  return (role === 'MEMBER' || role === 'EDITOR' || role === 'INTEGRATOR') && (action === 'edit' || action === 'submit');
}

export async function can(user: AuthUser, area: Area, action: Action, ctx: Ctx = {}): Promise<{ allowed: boolean; reason?: string; teams: string[] }> {
  const r = await canNormally(user, area, action, ctx);
  if (r.allowed) return r;
  // Testing mode (non-PROD, tenant owner turns it on): owners/admins and System Administrators may do everything
  const tm = await import('./testmode.service.js');
  const ws = await workspaceOf(ctx) || (user as any).tenant?.id || (await prisma.workspace.findUnique({ where: { slug: (user as any).tenantId || '' }, select: { id: true } }).catch(() => null))?.id;
  if (await tm.adminBypass(user, ws)) { tm.noteBypass(`${area}:${action}`); return { allowed: true, reason: 'Testing mode', teams: [...r.teams, 'Admin (testing mode)'] }; }
  return r;
}

async function canNormally(user: AuthUser, area: Area, action: Action, ctx: Ctx = {}): Promise<{ allowed: boolean; reason?: string; teams: string[] }> {
  if (ctx.resourceType && ctx.resourceId && !ctx.projectId) {
    const a = await areaOf(ctx.resourceType, ctx.resourceId); ctx = { ...ctx, projectId: a.projectId, product: ctx.product ?? a.product };
  }
  const ws = await workspaceOf(ctx) || (user as any).tenantId || (user as any).tenant?.id;
  if (!ws) return { allowed: false, reason: 'No organization', teams: [] };
  const m = await prisma.workspaceMember.findFirst({ where: { workspaceId: ws, userId: user.userId } });
  if (!m) return { allowed: false, reason: 'Not a member of this organization', teams: [] };
  // System Administrator (break-glass) in an active fix session may do everything
  const fix = await (await import('./breakglass.service.js')).activeSession(ws, user.userId).catch(() => null);
  if (fix) return { allowed: true, reason: `Fix session: ${fix.reason}`, teams: ['System Administrator (fix session)'] };
  const cfg = await getConfig(ws);
  const teams = await teamsOf(ws, user, cfg);
  if (!teams.length) {
    const ok = byRole(m.role, m as any, area, action);
    return { allowed: ok, reason: ok ? undefined : `Your role (${m.role.toLowerCase()}) cannot ${action} in ${area.replace('_', ' ')}`, teams: [] };
  }
  const names = teams.map(t => t.name);
  // product scoping: a team limited to some products acts only on those
  const scoped = teams.filter(t => (t.rights[area] || []).includes(action) && (!(area === 'products' || area === 'live_params') || !ctx.product || !t.products.length || t.products.includes(ctx.product)));
  if (scoped.length) return { allowed: true, teams: names };
  return { allowed: false, reason: `${names.join(', ')} cannot ${action} in ${area.replace('_', ' ')}${ctx.product ? ` for ${ctx.product}` : ''}`, teams: names };
}

export async function assertCan(user: AuthUser, area: Area, action: Action, ctx: Ctx = {}) {
  const r = await can(user, area, action, ctx);
  if (!r.allowed) throw new ForbiddenError(r.reason || 'Not allowed');
  return r;
}

/** What the signed-in user may do, area by area (for menus and buttons). */
export async function mine(workspaceId: string, user: AuthUser) {
  const out: Record<string, Action[]> = {};
  for (const a of AREAS) { out[a] = []; for (const x of ACTIONS) if ((await can(user, a, x, { workspaceId })).allowed) out[a].push(x); }
  const cfg = await getConfig(workspaceId);
  const teams = await teamsOf(workspaceId, user, cfg);
  return { enabled: cfg.enabled, teams: teams.map(t => ({ id: t.id, name: t.name, products: t.products })), rights: out };
}

/** Team names of a user for audit entries. */
export async function teamNames(workspaceId: string, user: AuthUser): Promise<string[]> {
  return (await teamsOf(workspaceId, user).catch(() => [])).map(t => t.name);
}
