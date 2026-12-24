import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertEdit, assertEditItem, assertView } from './_access.js';
import { assertNotFrozen } from './freeze.js';
import type { AuthUser } from '../middleware/auth.js';

function formatModel(model: any) {
  return {
    id: model.id,
    name: model.name,
    slug: model.slug,
    type: model.type.toLowerCase(),
    version: model.version,
    config: model.config,
    status: model.status.toLowerCase(),
    metadata: model.metadata,
    artifactUri: model.artifactUri,
    projectId: model.projectId,
    createdBy: model.createdBy ? {
      id: model.createdBy.id,
      name: model.createdBy.name,
      email: model.createdBy.email,
    } : undefined,
    createdAt: model.createdAt.toISOString(),
    updatedAt: model.updatedAt.toISOString(),
  };
}

const log = async (m: { id: string; projectId: string; name: string }, user: AuthUser, action: string, meta: any = {}) =>
  (await import('./governance.service.js')).audit(m.projectId, user, action, 'model', m.id, { name: m.name, ...meta });

export async function listModels(projectIdOrSlug: string, user: AuthUser) {
  const project = await assertView(projectIdOrSlug, user, 'models');
  const models = await prisma.model.findMany({
    where: { projectId: project.id },
    orderBy: { updatedAt: 'desc' },
    include: { createdBy: true, versions: { orderBy: { version: 'desc' }, take: 5, select: { version: true, status: true, report: true } } },
  });
  // the live version's evaluation and the one before it, for the health light
  return models.map((m: any) => {
    const vs = m.versions || []; const live = vs.find((v: any) => v.status === 'PUBLISHED') || vs.find((v: any) => v.status === 'READY');
    const prev = live ? vs.find((v: any) => v.version < live.version && v.report) : null;
    return { ...formatModel(m), health: live?.report ? { version: live.version, live: live.status === 'PUBLISHED', task: live.report.task, metrics: live.report.metrics, previous: prev?.report?.metrics || null } : null };
  });
}

export async function getModel(id: string, user: AuthUser) {
  const model = await prisma.model.findUnique({
    where: { id },
    include: { project: { include: { workspace: true } }, createdBy: true },
  });
  if (!model) throw new NotFoundError('Model');
  await assertView(model.projectId, user, 'models');
  return formatModel(model);
}

export async function createModel(
  data: {
    name: string;
    type: string;
    projectId: string;
    version?: string;
    config?: object;
    metadata?: object;
    artifactUri?: string;
  },
  user: AuthUser,
) {
  if (!data.name || !data.type || !data.projectId) {
    throw new ValidationError('name, type, projectId are required');
  }
  const p = await assertEdit(data.projectId, user, 'models'); data = { ...data, projectId: p.id };

  const baseSlug = generateSlug(data.name);
  let slug = baseSlug;
  let counter = 1;
  while (await prisma.model.findUnique({ where: { projectId_slug: { projectId: data.projectId, slug } } })) {
    slug = `${baseSlug}-${counter}`;
    counter++;
  }

  const model = await prisma.model.create({
    data: {
      name: data.name,
      slug,
      type: data.type.toUpperCase() as any,
      version: data.version || '1.0.0',
      config: data.config || {},
      metadata: data.metadata || {},
      artifactUri: data.artifactUri,
      projectId: data.projectId,
      createdById: user.userId,
    },
    include: { createdBy: true },
  });
  await log(model, user, 'model.create', { type: model.type });
  return formatModel(model);
}

export async function updateModel(
  id: string,
  data: { name?: string; config?: object; metadata?: object; status?: string; version?: string; artifactUri?: string },
  user: AuthUser,
) {
  const model = await prisma.model.findUnique({ where: { id } });
  if (!model) throw new NotFoundError('Model');
  await assertEditItem('model', id, user);
  if (data.config || data.status || data.version || data.artifactUri !== undefined) await assertNotFrozen(model.projectId, user);   // a name and notes answer nobody

  const updateData: any = {};
  if (data.name) updateData.name = data.name;
  // what an adaptive model learnt comes from outcomes only
  if (data.metadata) updateData.metadata = (model.config as any)?.kind === 'adaptive' ? { ...data.metadata, state: (model.metadata as any)?.state } : data.metadata;
  if (data.status) updateData.status = data.status.toUpperCase();
  if (data.version) updateData.version = data.version;
  // a trained model goes live by publishing one of its versions, with its checks; not by writing the state here
  if ((updateData.status === 'ACTIVE' && model.status !== 'ACTIVE') || (updateData.version && updateData.version !== model.version)) {
    if (await prisma.modelVersion.count({ where: { modelId: id } })) throw new ValidationError('Publish a version to put this model live');
  }
  if (data.artifactUri !== undefined) updateData.artifactUri = data.artifactUri;
  // last, when nothing else refuses: settings that callers get change with an approval
  const changes = await import('../platform/model-changes.js'); const held = data.config ? await changes.holdConfig(model, data.config, user) : null;
  if (held) updateData.config = held.config;

  const updated = await prisma.model.update({
    where: { id },
    data: updateData,
    include: { createdBy: true },
  });
  const gate = (x: any) => JSON.stringify(x?.gate ?? null);
  const changed = Object.keys(updateData).filter(k => JSON.stringify(updateData[k] ?? null) !== JSON.stringify((model as any)[k] ?? null));
  if (changed.length) await log(updated, user, 'model.update', { changed, ...(gate(model.config) !== gate(updated.config) ? { gate: { from: (model.config as any)?.gate ?? null, to: (updated.config as any)?.gate ?? null } } : {}) });
  const waiting = held?.waits ? await changes.waitingChange(id) : null;
  return { ...formatModel(updated), ...(waiting && { waiting: { reviewId: waiting.id, by: waiting.submittedBy, at: waiting.createdAt, change: (waiting.snapshot as any)?.after } }) };
}

export async function deleteModel(id: string, user: AuthUser) {
  const model = await prisma.model.findUnique({ where: { id } });
  if (!model) throw new NotFoundError('Model');
  await assertEditItem('model', id, user); await assertNotFrozen(model.projectId, user);
  await (await import('../platform/model-changes.js')).assertNotUsed(model);
  const versions = (await prisma.modelVersion.findMany({ where: { modelId: id }, select: { id: true } })).map(v => v.id);
  await prisma.model.delete({ where: { id } });
  // nobody can decide on what is gone
  await prisma.reviewRequest.updateMany({ where: { OR: [{ targetType: { in: ['model_version', 'adaptive_snapshot'] }, targetId: { in: versions } }, { targetType: 'model_change', targetId: id }], status: 'PENDING' }, data: { status: 'WITHDRAWN', reviewedBy: user.email || user.userId, decisionNote: 'The model was deleted', decidedAt: new Date() } });
  await log(model, user, 'model.delete', { version: model.version });
}
