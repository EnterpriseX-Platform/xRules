import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertProjectAccess } from './_access.js';
import { assertReleaser, assertReleaseMove, pathOf, placeOf } from '../platform/promotion.js';
import type { AuthUser } from '../middleware/auth.js';

const log = async (e: { id: string; projectId: string }, user: AuthUser, action: string, meta: any) =>
  (await import('./governance.service.js')).audit(e.projectId, user, action, 'environment', e.id, meta);

const fmt = (e: any) => ({
  id: e.id, name: e.name, slug: e.slug, description: e.description,
  releaseId: e.releaseId,
  release: e.release ? { id: e.release.id, name: e.release.name, status: e.release.status.toLowerCase() } : null,
  overrides: e.overrides,
  projectId: e.projectId,
  createdAt: e.createdAt.toISOString(), updatedAt: e.updatedAt.toISOString(),
});

export async function list(projectIdOrSlug: string, user: AuthUser) {
  const project = await assertProjectAccess(projectIdOrSlug, user);
  const rows = await prisma.environment.findMany({
    where: { projectId: project.id },
    include: { release: true },
    orderBy: { createdAt: 'asc' },
  });
  return rows.map(fmt);
}

export async function create(
  data: { projectId: string; name: string; slug?: string; description?: string },
  user: AuthUser,
) {
  if (!data.projectId || !data.name) throw new ValidationError('projectId, name required');
  const p = await assertReleaser(data.projectId, user);
  const slug = data.slug || generateSlug(data.name);
  const e = await prisma.environment.create({
    data: { name: data.name, slug, description: data.description, projectId: p.id },
  });
  await log(e, user, 'environment.create', { environment: e.name });
  return fmt(e);
}

export async function pinRelease(id: string, releaseId: string, user: AuthUser) {
  const env = await prisma.environment.findUnique({ where: { id }, include: { release: { select: { name: true } } } });
  if (!env) throw new NotFoundError('Environment');
  await assertReleaser(env.projectId, user);
  const release = await prisma.release.findUnique({ where: { id: releaseId } });
  if (!release || release.projectId !== env.projectId) throw new ValidationError('Release does not belong to project');
  // the same rules as Promote: a stage of the promotion path has an order, promoters, freeze days and checks
  await assertReleaseMove(release, env, user);
  const out = fmt(await prisma.environment.update({
    where: { id }, data: { releaseId }, include: { release: true },
  }));
  await log(env, user, 'environment.pin', { environment: env.name, release: release.name, releaseId, from: env.release?.name ?? null });
  return out;
}

export async function remove(id: string, user: AuthUser) {
  const e = await prisma.environment.findUnique({ where: { id }, include: { release: { select: { name: true } } } });
  if (!e) throw new NotFoundError('Environment');
  await assertReleaser(e.projectId, user);
  // without it the next stage would have nothing to wait for, and what runs here would stop
  if (e.releaseId || Object.values<any>((e.overrides as any)?.units || {}).some(u => u?.releaseId || u?.canary?.releaseId || u?.scheduled?.releaseId)) throw new AppError('CONFLICT', `${e.name} has a release live or planned, so it cannot be deleted`, 409);
  const path = await pathOf(e.projectId);
  if (placeOf(path, e) >= 0) throw new AppError('CONFLICT', `${e.name} is a stage of the promotion path (${path.map(s => s.name).join(' → ')}): an administrator takes it off the path first`, 409);
  await prisma.environment.delete({ where: { id } });
  await log(e, user, 'environment.remove', { environment: e.name, release: e.release?.name ?? null });
}
