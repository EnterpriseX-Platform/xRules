// Tenant guard — one choke point for every internal (Studio/admin) request.
//
// 1. Active tenant = X-Tenant header (slug or id) → ?workspace= → token tenantId → first membership.
//    The caller must be a member, otherwise 403. Result goes on req.tenant.
// 2. The project a request touches is resolved from ?projectId / ?project_id / body.projectId,
//    /projects/:id, or the entity id in the path (rule, flow, spec, bulk run, …).
//    A project in another tenant answers 404 (existence is not leaked), and so does an id or slug that is
//    not found: a path the guard knows never goes on without a project.
//    Paths are read the way the router reads them: any letter case, repeated and trailing slashes.
// 3. Effective project role: tenant OWNER/ADMIN → ADMIN; explicit project member → that role;
//    WORKSPACE-visible project → MEMBER=EDITOR, VIEWER=VIEWER; PRIVATE project → no access.
//    GET/HEAD need VIEWER, other methods need EDITOR, project settings/members need ADMIN.
import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import type { AuthUser } from './auth.js';

export type TenantRole = 'OWNER' | 'ADMIN' | 'INTEGRATOR' | 'MEMBER' | 'VIEWER';
export type ProjectRole = 'ADMIN' | 'EDITOR' | 'VIEWER';
export interface TenantCtx { id: string; slug: string; name: string; role: TenantRole; canApprove?: boolean; canTune?: boolean }

declare global {
  namespace Express {
    interface Request { tenant?: TenantCtx; projectRole?: ProjectRole; projectId?: string }
  }
}

const RANK: Record<ProjectRole, number> = { VIEWER: 1, EDITOR: 2, ADMIN: 3 };

/** Paths that are not tenant-scoped (public, health, tenant management itself). */
const EXEMPT = [/^\/auth\//i, /^\/api\//i, /^\/hooks\//i, /^\/ready$/i, /^\/metrics$/i, /^\/health$/i, /^\/workspaces(\/|$)/i];

// path pattern → how to find the owning project.  `m` = prisma delegate, `via` = parent hop.
// `slug` = Studio URLs may carry the slug (or alias): it is resolved inside the tenant.
type Hop = { m: string; via?: (row: any) => Promise<string | null>; sel?: Record<string, true>; slug?: Array<'slug' | 'alias'> };
const flowOf = (id: string | null) => id ? prisma.flow.findUnique({ where: { id }, select: { projectId: true } }).then(r => r?.projectId ?? null) : Promise.resolve(null);
const ruleOf = (id: string | null) => id ? prisma.rule.findUnique({ where: { id }, select: { projectId: true } }).then(r => r?.projectId ?? null) : Promise.resolve(null);
const H = {
  rule: { m: 'rule', slug: ['slug', 'alias'] }, flow: { m: 'flow', slug: ['slug', 'alias'] }, folder: { m: 'folder' }, testSuite: { m: 'testSuite', slug: ['slug'] },
  dataset: { m: 'dataset', slug: ['slug'] }, scenario: { m: 'scenario', slug: ['slug'] }, connection: { m: 'connection', slug: ['slug'] }, model: { m: 'model', slug: ['slug'] },
  release: { m: 'release' }, environment: { m: 'environment', slug: ['slug'] }, simulation: { m: 'simulation' }, job: { m: 'job' }, spec: { m: 'apiSpec', slug: ['slug'] },
  review: { m: 'reviewRequest' }, bulk: { m: 'bulkRun' }, term: { m: 'vocabularyTerm' }, topic: { m: 'topic' }, dashboard: { m: 'dashboard' },
  alert: { m: 'alertRule' }, fileTemplate: { m: 'fileTemplate' },
  testCase: { m: 'testCase', sel: { projectId: true, ruleId: true }, via: async (r: any) => r.projectId ?? ruleOf(r.ruleId) },
  modelVersion: { m: 'modelVersion', sel: { modelId: true }, via: (r: any) => prisma.model.findUnique({ where: { id: r.modelId }, select: { projectId: true } }).then(x => x?.projectId ?? null) },
  op: { m: 'apiOperation', sel: { specId: true }, via: (r: any) => prisma.apiSpec.findUnique({ where: { id: r.specId }, select: { projectId: true } }).then(s => s?.projectId ?? null) },
  execution: { m: 'execution', sel: { ruleId: true, flowId: true, projectId: true }, via: async (r: any) => (await ruleOf(r.ruleId)) ?? (await flowOf(r.flowId)) ?? r.projectId ?? null },
  alertEvent: { m: 'alertEvent', sel: { ruleId: true }, via: (r: any) => prisma.alertRule.findUnique({ where: { id: r.ruleId }, select: { projectId: true } }).then(a => a?.projectId ?? null) },
} satisfies Record<string, Hop>;

// Names of the routes themselves (not ids) are left out one whole segment at a time.
// `own` = the service decides who may change it; the guard asks only that the project can be seen.
const PATTERNS: Array<[RegExp, Hop, 'own'?]> = [
  [/^\/rules\/(?!(?:compare|by-alias)(?:\/|$))([^/]+)/i, H.rule],
  [/^\/flows\/([^/]+)/i, H.flow],
  [/^\/folders\/(?!move-item$)([^/]+)/i, H.folder],
  [/^\/test-suites\/([^/]+)/i, H.testSuite],
  [/^\/datasets\/([^/]+)/i, H.dataset],
  [/^\/scenarios\/([^/]+)/i, H.scenario],
  [/^\/connections\/([^/]+)/i, H.connection],
  [/^\/models\/versions\/([^/]+)/i, H.modelVersion, 'own'],
  [/^\/models\/(?!(?:ml|versions)(?:\/|$))([^/]+)/i, H.model],
  [/^\/releases\/([^/]+)/i, H.release],
  [/^\/environments\/([^/]+)/i, H.environment],
  [/^\/simulations\/(?!(?:diff|replay|sweep)$)([^/]+)/i, H.simulation],
  [/^\/executions\/([^/]+)/i, H.execution],
  [/^\/jobs\/(?:start|cancelAll\/rule)\/([^/]+)/i, H.flow],
  [/^\/jobs\/cancel\/([^/]+)/i, H.job],
  [/^\/jobs\/(?!(?:start|cancel|cancelAll)(?:\/|$))([^/]+)/i, H.job],
  [/^\/tools\/(?:duplicates|dependencies)\/([^/]+)/i, H.rule],
  [/^\/platform\/specs\/([^/]+)/i, H.spec],
  [/^\/platform\/operations\/([^/]+)/i, H.op],
  [/^\/platform\/reviews\/(?!counts$)([^/]+)/i, H.review],
  [/^\/platform\/executions\/([^/]+)/i, H.execution],
  [/^\/platform\/bulk\/([^/]+)/i, H.bulk],
  [/^\/platform\/flows\/([^/]+)/i, H.flow],
  [/^\/platform\/topics\/(?!(?:templates|start|assign)$)([^/]+)/i, H.topic, 'own'],
  [/^\/platform\/monitor\/live\/([^/]+)\/(?:settings|expected|outcomes)$/i, H.topic, 'own'],
  [/^\/migrate\/topics\/([^/]+)/i, H.topic, 'own'],
  [/^\/shadow\/topics\/([^/]+)/i, H.topic, 'own'],
  [/^\/platform\/dashboards\/(?!(?:templates|home|pinned|pref|fields|query|values|marks|export)$|starter(?::|%3a))([^/]+)/i, H.dashboard, 'own'],
  [/^\/platform\/tests\/target\/rule\/([^/]+)/i, H.rule],
  [/^\/platform\/tests\/target\/(?:flow|decision_flow)\/([^/]+)/i, H.flow],
  [/^\/platform\/tests\/target\/topic\/([^/]+)/i, H.topic],
  [/^\/platform\/tests\/target\/api_spec\/([^/]+)/i, H.spec],
  [/^\/platform\/tests\/target\/operation\/([^/]+)/i, H.op],
  [/^\/platform\/tests\/(?!target\/|(?:remove|restore|import|sheet)$)([^/]+)/i, H.testCase],
  [/^\/platform\/suites\/([^/]+)/i, H.testSuite],
  [/^\/platform\/vocabulary\/(?!(?:suggest|check|rules|bulk|ensure|add-value)$)([^/]+)/i, H.term],
  [/^\/platform\/alerts\/events\/([^/]+)/i, H.alertEvent],
  [/^\/platform\/alerts\/(?!(?:events|evaluate|decision)$)([^/]+)/i, H.alert],
  [/^\/platform\/triggers\/([^/]+)/i, H.flow],
  [/^\/data\/connections\/([^/]+)/i, H.connection],
  [/^\/data\/datasets\/(?!(?:upload|query)$)([^/]+)/i, H.dataset],
  [/^\/data\/executions\/([^/]+)/i, H.execution],
  [/^\/data\/flows\/([^/]+)/i, H.flow],
  [/^\/data\/file-templates\/([^/]+)/i, H.fileTemplate],
];
// second entity in the same path (e.g. bulk compare) must live in the same tenant too
const SECOND: typeof PATTERNS = [[/^\/platform\/bulk\/[^/]+\/compare\/([^/]+)/i, H.bulk]];
const PROJECT_PATH = /^\/(?:projects(?!\/_deleted$)|migrate\/projects|tools\/drd|jobs\/cancelAll\/space|platform\/tests\/target\/project)\/([^/]+)/i;
const PROJECT_PATH_OWN = /^\/platform\/tests\/target\//i;

/** The path as the router reads it: repeated slashes count once, a slash at the end does not count. */
export const cleanPath = (p: string) => p.replace(/\/{2,}/g, '/').replace(/(.)\/$/, '$1');

async function projectOfEntity(hop: Hop, id: string): Promise<string | null | undefined> {
  const d = (prisma as any)[hop.m];
  const row = await d.findUnique({ where: { id }, select: hop.sel ?? { projectId: true } });
  if (!row) return undefined;
  return hop.via ? hop.via(row) : row.projectId;
}

function deny(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ success: false, error: { code, message } });
}

/** An id from the path as the route will see it; null when it cannot be one. */
function decoded(s: string): string | null {
  try { const v = decodeURIComponent(s); return v.includes('\0') ? null : v; } catch { return null; }
}

function readUser(req: Request): AuthUser | null {
  if (req.user) return req.user;
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return null;
  try { return (req.user = jwt.verify(h.slice(7), env.jwtSecret) as AuthUser); } catch { return null; }
}

/** Effective project role for a user, or null when they cannot see the project. */
export async function projectRoleFor(userId: string, project: { id: string; visibility: string; kind?: string }, tenantRole: TenantRole): Promise<ProjectRole | null> {
  if (tenantRole === 'OWNER' || tenantRole === 'ADMIN') return 'ADMIN';
  if (project.kind === 'INTEGRATION') {                          // the shared hub: integrators change it, everyone else reads it
    if (tenantRole === 'INTEGRATOR') return 'EDITOR';
    const pm = await prisma.projectMember.findUnique({ where: { projectId_userId: { projectId: project.id, userId } } });
    return (pm?.role as ProjectRole) ?? 'VIEWER';
  }
  const pm = await prisma.projectMember.findUnique({ where: { projectId_userId: { projectId: project.id, userId } } });
  if (pm) return pm.role as ProjectRole;
  if (project.visibility === 'PRIVATE') return null;
  return tenantRole === 'VIEWER' ? 'VIEWER' : 'EDITOR';
}

/** Ids of projects in the tenant that the user can see (for list endpoints). */
export async function visibleProjectIds(userId: string, t: TenantCtx): Promise<string[]> {
  const projects = await prisma.project.findMany({ where: { workspaceId: t.id }, select: { id: true, visibility: true } });
  if (t.role === 'OWNER' || t.role === 'ADMIN') return projects.map(p => p.id);
  const mine = new Set((await prisma.projectMember.findMany({ where: { userId, projectId: { in: projects.map(p => p.id) } }, select: { projectId: true } })).map(m => m.projectId));
  return projects.filter(p => p.visibility !== 'PRIVATE' || mine.has(p.id)).map(p => p.id);
}

export async function resolveTenant(user: AuthUser, wanted?: string): Promise<TenantCtx | null> {
  const all = await prisma.workspaceMember.findMany({ where: { userId: user.userId }, include: { workspace: true, user: { select: { disabled: true } } }, orderBy: { createdAt: 'asc' } });
  // a disabled account or a suspended organization gets no tenant (requests are refused)
  const ms = all.filter(m => !m.workspace.suspended && !m.user.disabled);
  if (!ms.length) return null;
  const pick = wanted ? ms.find(m => m.workspace.slug === wanted || m.workspace.id === wanted) : (ms.find(m => m.workspace.slug === user.tenantId) ?? ms[0]);
  if (!pick) return null;
  return { id: pick.workspace.id, slug: pick.workspace.slug, name: pick.workspace.name, role: pick.role as TenantRole, canApprove: pick.canApprove || pick.role === 'OWNER' || pick.role === 'ADMIN', canTune: (pick as any).canTune || pick.role === 'OWNER' || pick.role === 'ADMIN' };
}

/** Did a platform operator's time in this organization run out? Then the temporary membership goes, and the person has no place here. */
async function entryOver(user: AuthUser, workspaceId: string): Promise<boolean> {
  if ((user as any).isSystemAdmin === false) return false;
  const { activeEntry } = await import('../services/platform.service.js');
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  return ((w?.settings as any)?.platformEntries || []).some((e: any) => e.userId === user.userId && e.status === 'ACTIVE') && !(await activeEntry(workspaceId, user.userId));
}
/** The check of the guard for an address outside it (/api): the account works, the organization of this project is open, and the person belongs to it now. */
export async function inTenantOf(user: AuthUser, projectId: string): Promise<boolean> {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }); if (!p) return false;
  return (await resolveTenant(user, p.workspaceId))?.id === p.workspaceId && !(await entryOver(user, p.workspaceId));
}

/** Running tests changes nothing a reader may not change, unless what is tested writes to another system or sends something (the route asks again). */
async function readerRunsTests(path: string, body: any): Promise<boolean> {
  const m = /^\/platform\/tests\/(?:target\/([^/]+)\/([^/]+)|([^/]+))\/run$/i.exec(path);
  if (!m) return false;
  if (m[1] && (body?.unasked === true || body?.request === true)) return true;   // what this one runs, or that it runs nothing, is known there only
  const c = m[3] ? await prisma.testCase.findUnique({ where: { id: decodeURIComponent(m[3]) }, select: { targetType: true, targetId: true } }) : { targetType: decodeURIComponent(m[1]), targetId: decodeURIComponent(m[2]) };
  return !(await (await import('../platform/testing.js')).testsReachOut(c?.targetType || 'rule', c?.targetId || ''));
}

export async function tenantGuard(req: Request, res: Response, next: NextFunction) {
  const path = cleanPath(req.path);
  if (req.method === 'OPTIONS' || EXEMPT.some(re => re.test(path))) return next();
  const user = readUser(req);
  if (!user) return next();                                   // the route's own authMiddleware answers 401
  try {
    const wanted = (req.headers['x-tenant'] as string) || (req.query.workspace as string) || undefined;
    const tenant = await resolveTenant(user, wanted);
    // another tenant (from the URL) answers 404 like a tenant that does not exist (nothing leaks)
    if (!tenant) return wanted ? deny(res, 404, 'NOT_FOUND', 'Not found') : deny(res, 403, 'TENANT_FORBIDDEN', 'No tenant membership');
    if (await entryOver(user, tenant.id)) return deny(res, 404, 'NOT_FOUND', 'Not found');
    req.tenant = tenant;
    (user as any).tenant = tenant;                             // services resolve tenant-wide scopes from the user

    // which project(s) does this request touch?
    const notFound = () => deny(res, 404, 'NOT_FOUND', 'Not found');
    const query = /\?.*$/s.exec(req.url)?.[0] ?? '';
    if (path !== req.path) req.url = path + query;             // what follows reads the same path
    const need: ProjectRole = /^\/projects\/[^/]+(\/members|\/?$)/i.test(path) && !['GET', 'HEAD'].includes(req.method) ? 'ADMIN'
      : ['GET', 'HEAD'].includes(req.method) || /^\/platform\/reviews\/[^/]+\/(approve|reject|signoff|withdraw|comments)$/i.test(path)
        // teams are checked in the gate and scorecard services (Policy Approver signs off, Model Validation approves, any team runs checks)
        || /^\/platform\/(gate\/(run|record)|scorecards\/[^/]+\/(versions\/\d+\/decide|impact|score))$/i.test(path)
        // Explore reads by POST (filters in the body); products-area rights are checked in the explore service
        || /^\/platform\/explore\/(query|labels)$/i.test(path)
        // a simulation is open to readers: the fields of its data and the file it runs on belong to it. A query typed here reads another system
        || (/^\/platform\/sim-runs\/(fields|files(\/[^/]+\/(part|done))?)$/i.test(path) && req.body?.source?.kind !== 'sql')
        || await readerRunsTests(path, req.body) ? 'VIEWER'   // approvers are checked in the review service
      : 'EDITOR';
    const ids = new Map<string, ProjectRole>(); const named = new Set<string>();    // named = by the path: it must exist
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    for (const v of [req.query.projectId, req.query.project_id, body.projectId, body.project_id]) {
      if (!v) continue;
      if (typeof v !== 'string') return deny(res, 400, 'INVALID_INPUT', 'projectId must be one id');
      ids.set(v, need);
    }
    const pp = PROJECT_PATH.exec(path);
    if (pp) {
      const id = decoded(pp[1]); if (id === null) return notFound();
      named.add(id); if (!ids.has(id)) ids.set(id, PROJECT_PATH_OWN.test(path) ? 'VIEWER' : need);
    }
    for (const list of [PATTERNS, SECOND]) {
      for (const [re, hop, own] of list) {
        const m = re.exec(path);
        if (!m) continue;
        const key = decoded(m[1]); if (key === null) return notFound();
        let pid = await projectOfEntity(hop, key);
        if (pid === undefined && hop.slug) {
          // Studio URLs carry slugs: resolve slug/alias inside this tenant and rewrite the path to the id
          const hit = await (prisma as any)[hop.m].findFirst({ where: { OR: hop.slug.map(k => ({ [k]: key })), project: { workspaceId: tenant.id } }, select: { id: true, projectId: true } });
          if (hit) { const at = m[0].lastIndexOf(m[1]); req.url = path.slice(0, at) + hit.id + path.slice(at + m[1].length) + query; pid = hit.projectId; }
        }
        if (!pid) return notFound();
        named.add(pid); if (!own) ids.set(pid, need); else if (!ids.has(pid)) ids.set(pid, 'VIEWER');
        break;
      }
    }
    if (!ids.size) return next();                             // tenant-level endpoint; services scope by req.tenant

    let role: ProjectRole | null = null;
    for (const [id, need] of ids) {
      if (id === '_all') continue;                               // tenant-wide list: services scope via projectScope()
      if (id === '_integration') {                               // the tenant's shared hub, created on first use
        const { integrationProject } = await import('../platform/scope.js');
        await integrationProject(tenant.id);
      }
      const select = { id: true, workspaceId: true, visibility: true, kind: true } as const;   // by id first: a slug that reads like another project's id must not stand in for it
      const project = await prisma.project.findUnique({ where: { id }, select }) ?? await prisma.project.findFirst({ where: { slug: id, workspaceId: tenant.id }, select });
      if (!project) { if (named.has(id)) return notFound(); continue; }        // sent beside the path: the route answers 404 / validation
      if (project.workspaceId !== tenant.id) return deny(res, 404, 'NOT_FOUND', 'Not found');
      const r = await projectRoleFor(user.userId, project, tenant.role);
      if (!r) return deny(res, 404, 'NOT_FOUND', 'Not found');
      if (RANK[r] < RANK[need]) return deny(res, 403, 'FORBIDDEN', `Requires project role ${need} (you are ${r})`);
      role = role && RANK[role] < RANK[r] ? role : r;
      req.projectId = project.id;
      if (id !== project.id) {                                  // a slug was sent: hand routes the real id
        for (const k of ['projectId', 'project_id'] as const) {
          if (req.query[k] === id) (req.query as any)[k] = project.id;
          if (req.body && typeof req.body === 'object' && req.body[k] === id) req.body[k] = project.id;
        }
      }
    }
    if (role) req.projectRole = role;
    next();
  } catch (e) { next(e); }
}
