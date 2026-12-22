import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertProjectAccess } from './_access.js';
import { assertOwnPlace } from './rules.service.js';
import type { AuthUser } from '../middleware/auth.js';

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

export async function listFlows(projectIdOrSlug: string, user: AuthUser, status?: string, kind?: string) {
  const project = await assertProjectAccess(projectIdOrSlug, user);
  const where: any = { projectId: project.id };
  if (status) where.status = status.toUpperCase(); else where.status = { not: 'ARCHIVED' };
  if (kind) where.kind = kind.toUpperCase();
  const flows = await prisma.flow.findMany({ where, orderBy: { updatedAt: 'desc' } });
  return flows.map(format);
}

export async function getFlow(id: string, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertProjectAccess(flow.projectId, user);
  return format(flow);
}

export async function createFlow(
  data: { name: string; projectId: string; description?: string; graph?: any; inputSchema?: any; outputSchema?: any; tags?: string[] },
  user: AuthUser,
) {
  if (!data.name || !data.projectId) throw new ValidationError('name, projectId required');
  const project = await assertProjectAccess(data.projectId, user, 'write');
  data = { ...data, projectId: project.id };
  await assertOwnPlace(project.id, { topicId: (data as any).topicId, folderId: (data as any).folderId });
  const baseSlug = generateSlug(data.name);
  let slug = baseSlug;
  let counter = 1;
  while (await prisma.flow.findUnique({ where: { projectId_slug: { projectId: data.projectId, slug } } })) {
    slug = `${baseSlug}-${counter}`; counter++;
  }
  let alias = baseSlug;
  let aliasCounter = 1;
  while (await prisma.flow.findUnique({ where: { projectId_alias: { projectId: data.projectId, alias } } })) {
    alias = `${baseSlug}-${aliasCounter}`; aliasCounter++;
  }
  const kind = ((data as any).kind || 'DECISION').toUpperCase() as any;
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
      ...((data as any).topicId ? { topicId: (data as any).topicId } : {}),
      projectId: data.projectId,
      folderId: (data as any).folderId,
    },
  });
  return format(flow);
}

export async function updateFlow(id: string, data: any, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertProjectAccess(flow.projectId, user, 'write');
  (await import('./lock.js')).assertEditable(flow as any, 'This decision flow', data);
  const update: any = {};
  for (const key of ['name', 'description', 'graph', 'inputSchema', 'outputSchema', 'tags', 'schedule']) {
    if (data[key] !== undefined) update[key] = data[key];
  }
  if (data.status) update.status = data.status.toUpperCase();
  const updated = await prisma.flow.update({ where: { id }, data: update });
  const { invalidateArtifacts } = await import('../platform/runner.js');
  invalidateArtifacts();
  return format(updated);
}

export async function deleteFlow(id: string, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertProjectAccess(flow.projectId, user, 'write');
  (await import('./lock.js')).assertEditable(flow as any, 'This decision flow');
  const ws = (await prisma.project.findUnique({ where: { id: flow.projectId }, select: { workspaceId: true } }))!.workspaceId;
  const del = await (await import('./trash.service.js')).record(ws, 'flow', { id, name: flow.name, projectId: flow.projectId }, flow, user);
  await prisma.flow.delete({ where: { id } });
  return { deletedItem: `item:${del.id}` };
}

/** Archive: stamped, not erased — the flow leaves its topic and lists, history stays. */
export async function archiveFlow(id: string, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertProjectAccess(flow.projectId, user, 'write');
  await prisma.flow.update({ where: { id }, data: { status: 'ARCHIVED' as any, topicId: null } });
  return { archived: id, was: { status: flow.status, topicId: flow.topicId } };
}

/** Undo an archive: the flow comes back as it was (status and topic). */
export async function restoreFlow(id: string, was: { status?: string; topicId?: string | null }, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertProjectAccess(flow.projectId, user, 'write');
  if (String(flow.status) !== 'ARCHIVED') return { restored: id };
  await assertOwnPlace(flow.projectId, { topicId: was?.topicId });
  const status = was?.status && was.status !== 'ARCHIVED' ? was.status : 'DRAFT';
  await prisma.flow.update({ where: { id }, data: { status: status as any, topicId: was?.topicId ?? null } });
  return { restored: id };
}

export async function publishFlow(id: string, message: string | undefined, user: AuthUser) {
  const flow = await prisma.flow.findUnique({ where: { id } });
  if (!flow) throw new NotFoundError('Flow');
  await assertProjectAccess(flow.projectId, user, 'write');
  // decision, trigger and API flows go live only through approval, as rules do
  if (flow.kind === 'DECISION' || flow.kind === 'TRIGGER' || flow.kind === 'API') {
    const { assertPublishable } = await import('./governance.service.js');
    await assertPublishable(flow.projectId, 'decision_flow', flow.id, user);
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
  return format(updated);
}
