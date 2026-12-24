import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertEdit, assertEditItem, assertNotWaiting, assertProjectAccess } from './_access.js';
import { assertNotLive, keepLive, moved } from '../platform/product-live.js';
import { assertNotCalled, nameInUse } from '../platform/live-use.js';
import { assertOwnPlace, productNames } from './rules.service.js';
import { assertViewItem, namesOnly, onlySeen } from './view.js';
import { assertNotFrozen, onlyLooks } from './freeze.js';
import type { AuthUser } from '../middleware/auth.js';

const log = async (flow: { id: string; projectId: string; name: string; kind?: any }, user: AuthUser, action: string, meta: any = {}) =>
  (await import('./governance.service.js')).audit(flow.projectId, user, action, 'decision_flow', flow.id, { name: flow.name, kind: String(flow.kind || 'DECISION').toLowerCase(), ...meta });

/** In a freeze the decision flows stay as they are. What brings data in, sends it out or answers an address goes on being worked on. */
const notFrozen = async (flow: { projectId: string; kind?: unknown }, user: AuthUser) => { if (String(flow.kind || 'DECISION') === 'DECISION') await assertNotFrozen(flow.projectId, user); };

/** The product a decision flow is a step of must be in the flow's own project. */
async function assertInProduct(topicId: string, projectId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, projectId, deletedAt: null }, select: { id: true } });
  if (!t) throw new NotFoundError('Product');
  await assertEditItem('topic', topicId, user);
}

/** The product an archived flow was a step of. Archiving takes the flow out of it, so it is read from the entry the archive left
 *  in the audit trail: what the caller says it was is not proof. */
async function archivedFrom(flow: { id: string; topicId: string | null }) {
  const entry = flow.topicId ? null : await prisma.auditLog.findFirst({ where: { action: 'flow.archive', resource: 'decision_flow', resourceId: flow.id }, orderBy: { createdAt: 'desc' }, select: { details: true } });
  const id = flow.topicId ?? (entry?.details as any)?.topicId;
  return id ? prisma.topic.findUnique({ where: { id: String(id) }, select: { id: true, deletedAt: true } }) : null;
}
/** An archived flow comes back into somebody's hands: the right is asked where it was and where it goes (a product, else integration). */
async function assertComesBack(flow: any, was: string | null, to: string | null, user: AuthUser) {
  if (to) await assertInProduct(to, flow.projectId, user);
  const { areaOf } = await import('./access.service.js');
  for (const topicId of new Set([was, to])) {
    const { area, projectId: _p, ...ref } = topicId && flow.kind === 'DECISION' ? await areaOf('topic', topicId) : { area: 'integration' as const, projectId: null, topicId: null };
    await assertEdit(flow.projectId, user, area, { ...ref, tags: flow.tags, resourceType: 'decision_flow', resourceId: flow.id });
  }
}

function format(flow: any) {
  return {
    id: flow.id,
    name: flow.name,
    slug: flow.slug,
    topicId: flow.topicId ?? null,
    alias: flow.alias,
    description: flow.description,
    reviewState: flow.reviewState,
    kind: (flow.kind || 'DECISION').toLowerCase(),
    schedule: flow.schedule ?? null,
    lastRunAt: flow.lastRunAt ? flow.lastRunAt.toISOString() : null,
    locked: flow.locked || false,
    folderId: flow.folderId,
    graph: flow.graph,
    inputSchema: flow.inputSchema,
    outputSchema: flow.outputSchema,
    tags: flow.tags || [],
    status: flow.status.toLowerCase(),
    version: flow.version,
    projectId: flow.projectId,
    createdAt: flow.createdAt.toISOString(),
    updatedAt: flow.updatedAt.toISOString(),
  };
}

/** The flows of a project this person may see; `names` = the names-only form for a picker (services/view.ts). */
export async function listFlows(projectIdOrSlug: string, user: AuthUser, status?: string, kind?: string, names = false): Promise<any[]> {
  const project = await assertProjectAccess(projectIdOrSlug, user);
  const where: any = { projectId: project.id };
  if (status) where.status = status.toUpperCase(); else where.status = { not: 'ARCHIVED' };
  if (kind) where.kind = kind.toUpperCase();
  const flows = await prisma.flow.findMany({ where, orderBy: { updatedAt: 'desc' } });
  if (names) return namesOnly('flow', project.id, flows, user);
  return (await onlySeen('flow', flows, user)).map(format);
}

export async function getFlow(id: string, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertProjectAccess(flow.projectId, user);
  await assertViewItem('flow', flow.id, user);
  return { ...format(flow), ...(await productNames(flow.topicId)) };
}

export async function createFlow(
  data: { name: string; projectId: string; description?: string; graph?: any; inputSchema?: any; outputSchema?: any; tags?: string[] },
  user: AuthUser,
) {
  if (!data.name || !data.projectId) throw new ValidationError('name, projectId required');
  const kind = ((data as any).kind || 'DECISION').toUpperCase() as any; const topicId = (data as any).topicId as string | undefined;
  const p = await assertProjectAccess(data.projectId, user, 'write'); data = { ...data, projectId: p.id };
  // a decision flow made as a step of a product belongs to the product; every other flow is integration
  if (topicId) await assertInProduct(topicId, p.id, user);
  if (!topicId || kind !== 'DECISION') await assertEdit(p.id, user, 'integration', { tags: data.tags });
  await notFrozen({ projectId: p.id, kind }, user);
  await assertOwnPlace(p.id, { topicId, folderId: (data as any).folderId }); await assertNotWaiting({ topicIds: [topicId] });
  const baseSlug = generateSlug(data.name);
  let slug = baseSlug;
  let counter = 1;
  // a name by which a live product calls a flow of another project is taken too
  while (await prisma.flow.findUnique({ where: { projectId_slug: { projectId: data.projectId, slug } } }) || await nameInUse(data.projectId, 'flow', slug)) {
    slug = `${baseSlug}-${counter}`; counter++;
  }
  let alias = baseSlug;
  let aliasCounter = 1;
  while (await prisma.flow.findUnique({ where: { projectId_alias: { projectId: data.projectId, alias } } }) || (alias !== slug && await nameInUse(data.projectId, 'flow', alias))) {
    alias = `${baseSlug}-${aliasCounter}`; aliasCounter++;
  }
  const flow = await prisma.flow.create({
    data: {
      name: data.name,
      slug, alias, kind,
      description: data.description,
      graph: data.graph || { nodes: [], edges: [] },
      inputSchema: data.inputSchema,
      outputSchema: data.outputSchema,
      tags: data.tags || [],
      schedule: (data as any).schedule,
      ...(topicId ? { topicId } : {}),
      projectId: data.projectId,
      folderId: (data as any).folderId,
    },
  });
  await log(flow, user, 'flow.create');
  return format(flow);
}

export async function updateFlow(id: string, data: any, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertEditItem('decision_flow', id, user);
  // a tag can put the flow in another area: the person needs the right there too
  if (data.tags !== undefined && JSON.stringify(data.tags) !== JSON.stringify(flow.tags)) {
    const { areaOf } = await import('./access.service.js'); const { area, projectId, ...ref } = await areaOf('decision_flow', id);
    await assertEdit(flow.projectId, user, area, { ...ref, tags: data.tags || [] });
  }
  (await import('./lock.js')).assertEditable(flow as any, 'This decision flow', data);
  if (!onlyLooks(data)) await notFrozen(flow, user);
  const update: any = {};
  for (const key of ['name', 'description', 'graph', 'inputSchema', 'outputSchema', 'tags', 'schedule']) {
    if (data[key] !== undefined) update[key] = data[key];
  }
  if (data.status) {
    update.status = data.status.toUpperCase();
    // only publishing (after approval) makes a flow live
    if (update.status === 'PUBLISHED' && flow.status !== 'PUBLISHED') throw new ValidationError('Publish the flow to put it live');
    if (String(flow.status) === 'ARCHIVED' && update.status !== 'ARCHIVED') await assertComesBack(flow, (await archivedFrom(flow))?.id ?? null, flow.topicId, user);
  }
  if (update.status === 'ARCHIVED' && String(flow.status) !== 'ARCHIVED') await assertNotCalled(flow.projectId, 'flow', id, 'archive');
  // to or from the archive: a live product keeps what callers get now until it is approved again
  if (flow.topicId && update.status && update.status !== String(flow.status) && [update.status, String(flow.status)].includes('ARCHIVED')) await keepLive(flow.projectId, flow.topicId);
  const updated = await prisma.flow.update({ where: { id }, data: update });
  const { invalidateArtifacts } = await import('../platform/runner.js');
  invalidateArtifacts();
  const changed = Object.keys(update).filter(k => JSON.stringify(update[k] ?? null) !== JSON.stringify((flow as any)[k] ?? null));
  if (changed.length) await log(updated, user, 'flow.update', { changed });
  if (update.status === 'ARCHIVED' && changed.includes('status')) await log(updated, user, 'flow.archive', { topicId: flow.topicId });
  return format(updated);
}

export async function deleteFlow(id: string, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id }, include: { versions: true } });
  if (!flow) throw new NotFoundError('Flow');
  await assertEditItem('decision_flow', id, user);
  (await import('./lock.js')).assertEditable(flow as any, 'This decision flow'); await notFrozen(flow, user);
  await assertNotLive(flow.projectId, id, flow.topicId);
  const ws = (await prisma.project.findUnique({ where: { id: flow.projectId }, select: { workspaceId: true } }))!.workspaceId;
  const del = await (await import('./trash.service.js')).record(ws, 'flow', { id, name: flow.name, projectId: flow.projectId }, flow, user);
  const decisionsRemoved = await (await import('../platform/decision-record.js')).deleteWithRecords({ flowId: [id] }, prisma.flow.delete({ where: { id } }));
  await log(flow, user, 'flow.delete', { decisionsRemoved });
  return { deletedItem: `item:${del.id}` };
}

/** Archive: stamped, not erased — the flow leaves its topic and lists, history stays. */
export async function archiveFlow(id: string, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertEditItem('decision_flow', id, user);
  (await import('./lock.js')).assertEditable(flow as any, 'This decision flow'); await notFrozen(flow, user);
  await assertNotCalled(flow.projectId, 'flow', id, 'archive');
  if (flow.topicId) await keepLive(flow.projectId, flow.topicId);
  await prisma.flow.update({ where: { id }, data: { status: 'ARCHIVED' as any, topicId: null } });
  await moved({ kind: 'flow', id }, flow.topicId, null);                       // a live product goes on with it until it is approved without it
  await log(flow, user, 'flow.archive', { topicId: flow.topicId });
  return { archived: id, was: { status: flow.status, topicId: flow.topicId } };
}

/** Undo an archive: the flow comes back as it was (status and topic). */
export async function restoreFlow(id: string, was: { status?: string; topicId?: string | null }, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  if (String(flow.status) !== 'ARCHIVED') { await assertEditItem('decision_flow', id, user); return { restored: id }; }
  // no place named: back where it was, when that product is still there
  const from = await archivedFrom(flow); const topicId = was?.topicId === undefined ? (from && !from.deletedAt ? from.id : null) : was.topicId ? String(was.topicId) : null;
  await assertComesBack(flow, from?.id ?? null, topicId, user); await notFrozen(flow, user);
  await assertOwnPlace(flow.projectId, { topicId });
  // live again only when a published version is there; the status asked for by the caller is not an approval
  const live = was?.status === 'PUBLISHED' && !!(await prisma.flowVersion.findFirst({ where: { flowId: id, status: 'PUBLISHED' }, select: { id: true } }));
  const status = live ? 'PUBLISHED' : was?.status && !['ARCHIVED', 'PUBLISHED'].includes(String(was.status).toUpperCase()) ? String(was.status) : 'DRAFT';
  // back in a live product, it waits for that product like a flow that is moved in
  if (topicId) { await keepLive(flow.projectId, topicId); await moved({ kind: 'flow', id }, flow.topicId, topicId); }
  await prisma.flow.update({ where: { id }, data: { status: status as any, topicId } });
  await log(flow, user, 'flow.restore', { status: String(status).toLowerCase() });
  return { restored: id };
}

/** approved: carried out for a request that somebody just approved, so the rights of whoever it is done for are not asked again. */
export async function publishFlow(id: string, message: string | undefined, user: AuthUser, o: { approved?: boolean } = {}) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  if (!o.approved) { await (await import('../platform/teams.js')).assertPublisher('decision_flow', id, flow.projectId, user); await notFrozen(flow, user); }
  if (String(flow.status) === 'ARCHIVED') throw new ValidationError(`"${flow.name}" is archived: restore it first`);
  // decision, trigger and API flows go live only through approval, as rules do
  if (flow.kind === 'DECISION' || flow.kind === 'TRIGGER' || flow.kind === 'API') {
    const { assertPublishable } = await import('./governance.service.js');
    await assertPublishable(flow.projectId, 'decision_flow', flow.id, user, o.approved);
  }
  const nextVersion = flow.version + 1;
  const [, updated] = await prisma.$transaction([
    prisma.flowVersion.create({
      data: {
        flowId: id,
        version: nextVersion,
        graph: flow.graph as any,
        inputSchema: flow.inputSchema as any,
        outputSchema: flow.outputSchema as any,
        status: 'PUBLISHED',
        message,
      },
    }),
    prisma.flow.update({
      where: { id },
      data: { status: 'PUBLISHED', version: nextVersion },
    }),
  ]);
  const { invalidateArtifacts } = await import('../platform/runner.js');
  invalidateArtifacts();
  await log(updated, user, 'flow.publish', { version: nextVersion, ...(message ? { message } : {}) });
  return format(updated);
}
