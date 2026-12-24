import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertProjectAccess } from './_access.js';
import { assertReleaser, assertReleaseMove, isNamed, pathOf, placeOf } from '../platform/promotion.js';
import { noteOf, said } from '../platform/move-notes.js';
import { currentEnvironment } from '../modules/index.js';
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
  // on the promotion path one environment stands for one stage: the order of the stages rests on it
  const path = await pathOf(p.id); const at = placeOf(path, { name: data.name, slug });
  if (at >= 0) {
    const two = path.filter(s => isNamed({ name: data.name, slug }, s.name)); if (two.length > 1) throw new ValidationError(`The name ${data.name} and the short name ${slug} are two stages of the promotion path (${two.map(s => s.name).join(' and ')}): use the same stage for both`);
    const has = (await prisma.environment.findMany({ where: { projectId: p.id } })).find(e => placeOf(path, e) === at); if (has) throw new AppError('CONFLICT', `The stage ${path[at].name} has an environment already: ${has.name}`, 409);
  }
  const e = await prisma.environment.create({
    data: { name: data.name, slug, description: data.description, projectId: p.id },
  });
  await log(e, user, 'environment.create', { environment: e.name });
  return fmt(e);
}

export async function pinRelease(id: string, releaseId: string, user: AuthUser, note?: string) {
  const env = await prisma.environment.findUnique({ where: { id }, include: { release: { select: { name: true } } } });
  if (!env) throw new NotFoundError('Environment');
  await assertReleaser(env.projectId, user);
  const release = await prisma.release.findUnique({ where: { id: releaseId } });
  if (!release || release.projectId !== env.projectId) throw new ValidationError('Release does not belong to project');
  // the same rules as Promote: a stage of the promotion path has an order, promoters, freeze days and checks
  const { checks } = await assertReleaseMove(release, env, user);
  const out = fmt(await prisma.environment.update({
    where: { id }, data: { releaseId }, include: { release: true },
  }));
  await log(env, user, 'environment.pin', { environment: env.name, release: release.name, releaseId, from: env.release?.name ?? null, ...said({ note: noteOf(note), checks }) });
  return out;
}

/** Do calls run what is live here: the environment of this server, or one that an API operation is set to. */
async function answersCallers(workspaceId: string, e: { name: string; slug: string }) {
  if (isNamed(e, currentEnvironment())) return true;
  const specs = await prisma.apiSpec.findMany({ where: { workspaceId }, select: { id: true } });
  return !!(await prisma.apiOperation.findFirst({ where: { specId: { in: specs.map(s => s.id) }, OR: [e.name, e.slug].map(x => ({ environment: { equals: x, mode: 'insensitive' as const } })) }, select: { id: true } }));
}

export async function remove(id: string, user: AuthUser) {
  const e = await prisma.environment.findUnique({ where: { id }, include: { release: { select: { name: true } } } });
  if (!e) throw new NotFoundError('Environment');
  const p = await assertReleaser(e.projectId, user);
  // without it callers would get something else than the release that is live here, and the next stage would have nothing to wait for
  if ((e.releaseId || Object.values<any>((e.overrides as any)?.units || {}).some(u => u?.releaseId || u?.canary?.releaseId || u?.scheduled?.releaseId)) && await answersCallers(p.workspaceId, e)) throw new AppError('CONFLICT', `${e.name} has a release live or planned that answers callers, so it cannot be deleted`, 409);
  const path = await pathOf(e.projectId);
  if (placeOf(path, e) >= 0) throw new AppError('CONFLICT', `${e.name} is a stage of the promotion path (${path.map(s => s.name).join(' → ')}): an administrator takes it off the path first`, 409);
  await prisma.environment.delete({ where: { id } });
  await log(e, user, 'environment.remove', { environment: e.name, release: e.release?.name ?? null });
}
