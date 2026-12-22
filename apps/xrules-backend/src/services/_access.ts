// Shared access-control helpers
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { projectRoleFor } from '../middleware/tenant.js';
import type { Action, Area, Ctx } from './access.service.js';

export type Permission = 'read' | 'write' | 'admin';

const READ_ROLES = ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER', 'VIEWER', 'EDITOR'];
const WRITE_ROLES = ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER', 'EDITOR'];
const ADMIN_ROLES = ['OWNER', 'ADMIN'];

function rolesFor(perm: Permission): string[] {
  switch (perm) {
    case 'read':  return READ_ROLES;
    case 'write': return WRITE_ROLES;
    case 'admin': return ADMIN_ROLES;
  }
}

export async function assertWorkspaceAccess(workspaceId: string, user: AuthUser, perm: Permission = 'read') {
  if (!workspaceId) throw new ForbiddenError('Tenant is required');
  const m = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId: user.userId },
  });
  if (!m) throw new ForbiddenError('Access denied');
  if (!rolesFor(perm).includes(m.role)) throw new ForbiddenError('Insufficient permissions');
  return m;
}

export async function assertProjectAccess(idOrSlug: string, user: AuthUser, perm: Permission = 'read') {
  // id, or slug inside a tenant the user belongs to (slugs are only unique per tenant)
  // the id of an existing project means that project only, never one whose slug happens to be the same text
  const byId = await prisma.project.findUnique({ where: { id: idOrSlug }, select: { id: true } });
  const candidates = await prisma.project.findMany({
    where: { ...(byId ? { id: idOrSlug } : { slug: idOrSlug }), workspace: { members: { some: { userId: user.userId } } } },
  });
  const project = candidates[0];
  if (!project) throw new NotFoundError('Project');
  const m = await assertWorkspaceAccess(project.workspaceId, user, 'read');
  const role = await projectRoleFor(user.userId, project, m.role as any);
  if (!role) throw new NotFoundError('Project');
  const need = perm === 'admin' ? 3 : perm === 'write' ? 2 : 1;
  if (({ VIEWER: 1, EDITOR: 2, ADMIN: 3 } as const)[role] < need) throw new ForbiddenError(`Your role in this project (${role.toLowerCase()}) cannot do this`);
  return project;
}

/**
 * The one check for a change inside a project: the project role, then the team's right in the area.
 *   assertEdit(projectId, user, 'products', { product })            edit (default)
 *   assertEdit(projectId, user, 'models', { action: 'approve' })    another action
 * People in no team are decided by the project role alone.
 */
export async function assertEdit(idOrSlug: string, user: AuthUser, area: Area, o: Omit<Ctx, 'projectId' | 'workspaceId'> & { action?: Action; perm?: Permission } = {}) {
  const { action = 'edit', perm = 'write', ...ctx } = o;
  const p = await assertProjectAccess(idOrSlug, user, perm);
  await (await import('./access.service.js')).assertTeam(user, area, action, { ...ctx, projectId: p.id, workspaceId: p.workspaceId });
  return p;
}
/** May this person look at an area of a project? Who can open the project, and for people in teams the View right of one of them. */
export async function assertView(idOrSlug: string, user: AuthUser, area: Area, ctx: Omit<Ctx, 'projectId' | 'workspaceId'> = {}) { return assertEdit(idOrSlug, user, area, { ...ctx, action: 'view', perm: 'read' }); }
/** assertEdit for a rule, flow, topic, model or API: area, product and custom area are looked up from the item. */
export async function assertEditItem(targetType: string, targetId: string, user: AuthUser, o: { action?: Action; perm?: Permission } = {}) {
  const { area, projectId, ...ctx } = await (await import('./access.service.js')).areaOf(targetType, targetId);
  if (!projectId) throw new NotFoundError('Item');
  return assertEdit(projectId, user, area, { ...ctx, ...o });
}

/**
 * A product that waits for approval stays as it was sent, so the approver decides on what goes live. `topicIds` = these products;
 * `products` = the ones of the project whose settings are kept under these names.
 */
export async function assertNotWaiting(of: { topicIds?: (string | null | undefined)[]; projectId?: string; products?: string[] }) {
  const ids = (of.topicIds || []).filter(Boolean) as string[];
  if (of.projectId && of.products?.length) ids.push(...(await prisma.topic.findMany({ where: { projectId: of.projectId, deletedAt: null, product: { in: of.products } }, select: { id: true } })).map(t => t.id));
  const r = ids.length ? await prisma.reviewRequest.findFirst({ where: { targetType: 'topic', targetId: { in: ids }, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, select: { targetId: true, submittedBy: true } }) : null; if (!r) return;
  const name = (await prisma.topic.findUnique({ where: { id: r.targetId }, select: { name: true } }))?.name;
  throw new AppError('LOCKED_PENDING_APPROVAL', `${name} is waiting for approval and cannot be changed: ${r.submittedBy} asked for it. To change it, ${r.submittedBy} or an administrator withdraws the request in Approvals first`, 409);
}

// Resolve to canonical project id. Returns null if not found / no access.
export async function resolveProjectId(idOrSlug: string, user: AuthUser): Promise<string | null> {
  try {
    const p = await assertProjectAccess(idOrSlug, user);
    return p.id;
  } catch {
    return null;
  }
}
