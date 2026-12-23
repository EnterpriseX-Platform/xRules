// Tenant scope helpers.
//
// A tenant has many DECISION projects (rules + decision flows) and one INTEGRATION project — the shared
// hub with connections, data sets, REST APIs and triggers. Anything inside a tenant may reference a
// decision flow, rule or data set from another project of the same tenant:
//   "neb-prescreen"                    → same project first, then the only match in the tenant
//   "neb-pre-screening/neb-prescreen"  → explicit <project-slug>/<slug>
// References never cross tenants.
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess } from '../services/_access.js';
import { visibleProjectIds, type TenantCtx } from '../middleware/tenant.js';
import { assertViewItem, onlySeen } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';

export const INTEGRATION_SLUG = '_integration';
export const ALL_PROJECTS = '_all';

/** The tenant's integration hub, created on first use. */
export async function integrationProject(workspaceId: string) {
  const hit = await prisma.project.findFirst({ where: { workspaceId, kind: 'INTEGRATION' } });
  if (hit) return hit;
  try {
    return await prisma.project.create({ data: { workspaceId, kind: 'INTEGRATION', slug: INTEGRATION_SLUG, name: 'Integration',
      description: 'Shared connections, data sets, REST APIs and triggers for this tenant' } });
  } catch {
    return prisma.project.findFirstOrThrow({ where: { workspaceId, kind: 'INTEGRATION' } });  // created concurrently
  }
}

async function tenantOf(projectId: string) {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
  if (!p) throw new NotFoundError('Project');
  return p.workspaceId;
}

type Kind = 'flow' | 'rule' | 'dataset';
const delegate = (k: Kind) => (k === 'flow' ? prisma.flow : k === 'rule' ? prisma.rule : prisma.dataset) as any;

/**
 * Resolve a flow / rule / data set reference seen from `projectId`.
 * Returns the row (with id + projectId) or null.
 */
export async function resolveRef<T = any>(kind: Kind, projectId: string, ref: string, extraWhere: any = {}): Promise<T | null> {
  if (!projectId) throw new NotFoundError('Project');   // an empty project would match every organization's
  const d = delegate(kind);
  const byKey = (k: string) => (kind === 'dataset' ? [{ slug: k }] : [{ id: k }, { slug: k }, { alias: k }]);
  // explicit "<project>/<slug>"
  if (ref.includes('/')) {
    const [proj, key] = ref.split('/', 2);
    const ws = await tenantOf(projectId);
    const p = await prisma.project.findFirst({ where: { workspaceId: ws, slug: proj } });
    if (!p) return null;
    return d.findFirst({ where: { projectId: p.id, OR: byKey(key), ...extraWhere } });
  }
  const local = await d.findFirst({ where: { projectId, OR: byKey(ref), ...extraWhere } });
  if (local) return local;
  // anywhere in the tenant — must be unambiguous
  const ws = await tenantOf(projectId);
  const hits = await d.findMany({ where: { project: { workspaceId: ws }, OR: byKey(ref), ...extraWhere }, take: 2 });
  if (hits.length > 1) throw new ValidationError(`'${ref}' exists in more than one project — use <project>/${ref}`);
  return hits[0] ?? null;
}

/** Project ids a tenant-level list covers: one project, or every project the user can see ("_all"). */
export async function projectScope(idOrSlug: string | undefined, user: AuthUser): Promise<string[]> {
  if (!idOrSlug || idOrSlug === ALL_PROJECTS || idOrSlug === 'undefined') {
    const t: TenantCtx | undefined = (user as any).tenant;
    if (!t) throw new ValidationError('Tenant is required');
    return visibleProjectIds(user.userId, t);
  }
  const p = await assertProjectAccess(idOrSlug, user);
  return [p.id];
}

/** Are both projects in one organization? Anything named by id across projects is used only then. */
export async function sameOrganization(a: string | null | undefined, b: string | null | undefined): Promise<boolean> {
  if (!a || !b) return false;
  if (a === b) return true;
  const ps = await prisma.project.findMany({ where: { id: { in: [a, b] } }, select: { workspaceId: true } });
  return ps.length === 2 && ps[0].workspaceId === ps[1].workspaceId;
}

// ---------------------------------------------------------------- what a run may reach
/** Who a run works for: what it names is looked up from this project, and only what this person may open runs
 *  (no person: the server itself, for a request that was checked where it came in). */
export interface Run { projectId?: string | null; userId?: string | null; depth?: number }

const MAX_DEPTH = 60;   // call-chain.ts stops at 20 links, by name; this holds where the chain of a request does not reach
const TOO_DEEP = `Rules and flows call each other in a circle, or more than ${MAX_DEPTH} deep`;
/** One call further down; a circle ends here. */
export function deeper<T extends Run>(run: T): T {
  const depth = (Number(run.depth) || 0) + 1;
  if (depth >= MAX_DEPTH) throw new ValidationError(TOO_DEEP);
  return { ...run, depth };
}
/** Read from the text: the error may have come back through a script or a nested flow. No step tries again after it. */
export const tooDeep = (e: any) => { const m = String(e?.message ?? e); return ['CALL_LOOP', 'CALL_TOO_DEEP'].includes(e?.code) || / ends up calling itself: |rules and flows call one another in a row: /.test(m) || m.includes(TOO_DEEP) || m.includes('rules call each other too deep'); };   // the second: scripts (sandbox-pool.ts)

export async function canOpen(projectId: string, userId: string | null | undefined): Promise<boolean> {
  if (userId === undefined || userId === null) return true;
  const p = await assertProjectAccess(projectId, { userId } as AuthUser).catch((e: any) => { if ([403, 404].includes(e?.statusCode)) return null; throw e; });
  return p?.id === projectId;   // assertProjectAccess also takes a slug; here only the project itself counts
}

/** Something a run names by id: of its own organization, and open to the person it runs for; else it does not exist. */
export async function assertReach(itemProjectId: string | null | undefined, run: Run, what: string) {
  if (!(await sameOrganization(itemProjectId, run.projectId)) || !(await canOpen(itemProjectId!, run.userId))) throw new NotFoundError(what);
}

/** The rule a script or a flow names (id, slug or alias): the run's own project first, then its organization (the oldest first). */
export async function ruleInReach(run: Run, ref: string): Promise<{ id: string; projectId: string } | null> {
  if (!run.projectId || !ref) return null;
  const where = { OR: [{ id: ref }, { slug: ref }, { alias: ref }] }; const select = { id: true, projectId: true };
  const own = await prisma.rule.findFirst({ where: { projectId: run.projectId, ...where }, select });
  const found = own ? [own] : await prisma.rule.findMany({ where: { ...where, project: { workspaceId: await tenantOf(run.projectId) } }, select, orderBy: { createdAt: 'asc' } });
  for (const r of found) if (await canOpen(r.projectId, run.userId)) return r;
  return null;
}

/** A model is looked up in the run's project, then its organization (platform/ml.ts); a person's run stops at a project closed to them. */
export async function assertModelReach(run: Run, ref: string) {
  if (!run.projectId) throw new NotFoundError(`Model ${ref}`);
  if (run.userId === undefined || run.userId === null) return;
  const where = { OR: [{ id: ref }, { slug: ref }] }; const select = { projectId: true };
  const m = await prisma.model.findFirst({ where: { projectId: run.projectId, ...where }, select })
    ?? await prisma.model.findFirst({ where: { ...where, project: { workspace: { projects: { some: { id: run.projectId } } } } }, select });
  if (m) await assertReach(m.projectId, run, `Model ${ref}`);
}

/** A single item fetched by id must belong to the project the caller is looking at: otherwise it does not exist for them (404). */
export async function assertInScope(itemProjectId: string | null | undefined, requested: string | undefined, user: AuthUser, what = 'Item') {
  if (!itemProjectId) throw new NotFoundError(what);
  const ids = await projectScope(requested, user).catch(() => [] as string[]);
  if (!ids.includes(itemProjectId)) throw new NotFoundError(what);
}

/** Project a new item should belong to when it is created from a tenant-level screen. */
export async function projectForCreate(idOrSlug: string | undefined, user: AuthUser, fallbackFrom?: { flowId?: string; ruleId?: string }) {
  if (idOrSlug && idOrSlug !== ALL_PROJECTS) return assertProjectAccess(idOrSlug, user, 'write');
  const owner = fallbackFrom?.flowId ? await prisma.flow.findUnique({ where: { id: fallbackFrom.flowId }, select: { projectId: true } })
    : fallbackFrom?.ruleId ? await prisma.rule.findUnique({ where: { id: fallbackFrom.ruleId }, select: { projectId: true } }) : null;
  if (!owner) throw new ValidationError('Choose a project');
  return assertProjectAccess(owner.projectId, user, 'write');
}

/** Run a per-project list for one project, or for every visible project when given "_all"; results tagged with their project. */
export async function listAcross<T>(idOrSlug: string, user: AuthUser, list: (projectId: string) => Promise<T[] | { items: T[] }>): Promise<T[]> {
  if (idOrSlug !== ALL_PROJECTS) { const r: any = await list(idOrSlug); return Array.isArray(r) ? r : r.items; }
  const ids = await projectScope(ALL_PROJECTS, user);
  const projects = await prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, slug: true, name: true, kind: true } });
  const parts = await Promise.all(projects.map(async p => {
    const r: any = await list(p.id);
    return (Array.isArray(r) ? r : r.items).map((x: any) => ({ ...x, project: { slug: p.slug, name: p.kind === 'INTEGRATION' ? 'Integration' : p.name } }));
  }));
  return parts.flat();
}

// ---------------------------------------------------------------- references between rules, flows and APIs
type Ref = { kind: 'rule' | 'flow'; ref: string };
const RULE_NODES = new Set(['rulecall', 'rule']);
const FLOW_NODES = new Set(['calldecisionflow', 'subflow']);

/** Rule / flow references written in a flow graph (node types are matched case-insensitively). */
export function refsInGraph(graph: any): Ref[] {
  const out: Ref[] = [];
  for (const n of graph?.nodes ?? []) {
    const t = String(n.type ?? n.data?.kind ?? '').toLowerCase().replace(/[^a-z]/g, '');
    const d = n.data ?? {};
    if (RULE_NODES.has(t)) { const r = d.ruleSlug || d.rule || d.slug || d.ruleId; if (r) out.push({ kind: 'rule', ref: String(r) }); }
    if (FLOW_NODES.has(t)) { const f = d.flow || d.flowSlug; if (f) out.push({ kind: 'flow', ref: String(f) }); }
  }
  return out;
}

const brief = async (kind: 'rule' | 'flow', row: any) => {
  const p = await prisma.project.findUnique({ where: { id: row.projectId }, select: { slug: true, name: true, kind: true } });
  return { kind, id: row.id, slug: row.slug, name: row.name, status: String(row.status ?? '').toLowerCase(), flowKind: row.kind,
    project: { slug: p?.slug, name: p?.kind === 'INTEGRATION' ? 'Integration' : p?.name } };
};

/** What a flow calls: rules and decision flows, resolved from the flow's own project. Who may see the flow learns the names of its steps. */
export async function flowUses(flowId: string, user?: AuthUser) {
  const f = await prisma.flow.findUnique({ where: { id: flowId } });
  if (!f || !(await canOpen(f.projectId, user?.userId))) throw new NotFoundError('Flow');
  await assertViewItem('flow', f.id, user);
  const seen = new Set<string>(); const items: any[] = []; const missing: string[] = [];
  for (const r of refsInGraph(f.graph)) {
    const key = `${r.kind}:${r.ref}`; if (seen.has(key)) continue; seen.add(key);
    const row = await resolveRef<any>(r.kind, f.projectId, r.ref).catch(() => null);
    if (row) items.push(await brief(r.kind, row)); else missing.push(r.ref);
  }
  return { items, missing };
}

/** Who calls a rule or flow: flows anywhere in the tenant (draft graph), plus REST API operations running those flows.
 *  `hidden` = callers this person may not see: counted, so that nobody takes the item for unused. */
export async function usedBy(kind: 'rule' | 'flow', id: string, user?: AuthUser) {
  const target = kind === 'rule' ? await prisma.rule.findUnique({ where: { id } }) : await prisma.flow.findUnique({ where: { id } });
  if (!target || !(await canOpen(target.projectId, user?.userId))) throw new NotFoundError(kind === 'rule' ? 'Rule' : 'Flow');
  await assertViewItem(kind, target.id, user);
  const home = await prisma.project.findUnique({ where: { id: target.projectId }, select: { workspaceId: true, slug: true } });
  const flows = await prisma.flow.findMany({ where: { project: { workspaceId: home!.workspaceId }, id: { not: kind === 'flow' ? id : undefined } },
    select: { id: true, slug: true, name: true, status: true, kind: true, projectId: true, graph: true } });
  const names = new Set([target.id, target.slug, (target as any).alias, `${home!.slug}/${target.slug}`].filter(Boolean));
  const callers: any[] = [];
  for (const f of flows) {
    const hit = refsInGraph(f.graph).some(r => r.kind === kind && names.has(r.ref));
    if (!hit) continue;
    // a bare slug resolves to the caller's own project first — make sure it really points at this target
    const resolved = await resolveRef<any>(kind, f.projectId, refsInGraph(f.graph).find(r => r.kind === kind && names.has(r.ref))!.ref).catch(() => null);
    if (resolved?.id === target.id) callers.push(f);
  }
  const seen = await onlySeen('flow', callers, user);
  const items = await Promise.all(seen.map(f => brief('flow', f)));
  const ops = await prisma.apiOperation.findMany({ where: { flowId: { in: [...seen.map(f => f.id), ...(kind === 'flow' ? [target.id] : [])] } },   // the address of a hidden flow says what it is
    include: { spec: { select: { id: true, name: true, basePath: true, version: true } } } });
  return { flows: items, operations: ops.map(o => ({ id: o.id, method: o.method, path: o.path, spec: o.spec, flowId: o.flowId })), hidden: callers.length - seen.length };
}
