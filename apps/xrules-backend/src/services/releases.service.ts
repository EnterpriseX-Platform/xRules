import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess } from './_access.js';
import type { AuthUser } from '../middleware/auth.js';

const fmt = (r: any) => ({
  id: r.id, name: r.name, description: r.description,
  // the list carries counts, not the full snapshot (GET /releases/:id/bundle or the export for that)
  manifest: { rules: r.manifest?.rules || [], flows: r.manifest?.flows || [], models: r.manifest?.models || [], full: !!r.manifest?.bundle, rolledBackFrom: r.manifest?.rolledBackFrom || null,
    counts: r.manifest?.bundle ? Object.fromEntries(Object.entries(r.manifest.bundle.parts || {}).map(([k, v]: any) => [k, v.length])) : null },
  status: r.status.toLowerCase(),
  projectId: r.projectId,
  createdById: r.createdById,
  createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

export async function list(projectIdOrSlug: string, user: AuthUser) {
  const project = await assertProjectAccess(projectIdOrSlug, user);
  const rows = await prisma.release.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' } });
  // unit releases have their own page (Release units)
  return rows.filter(r => (r.manifest as any)?.format !== 'xrules-unit-release').map(fmt);
}

export async function get(id: string, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id }, include: { pinnedIn: true } });
  if (!r) throw new NotFoundError('Release');
  await assertProjectAccess(r.projectId, user);
  return { ...fmt(r), pinnedIn: r.pinnedIn.map(e => ({ id: e.id, slug: e.slug, name: e.name })) };
}

export async function create(
  data: { projectId: string; name: string; description?: string; ruleSlugs?: string[]; rolledBackFrom?: string },
  user: AuthUser,
  opts: { skipAccess?: boolean } = {},
) {
  if (!data.projectId || !data.name) throw new ValidationError('projectId, name required');
  if (!opts.skipAccess) { await assertProjectAccess(data.projectId, user, 'read'); await (await import('./access.service.js')).assertCan(user, 'release', 'release', { projectId: data.projectId }); }

  // Snapshot rules: pick named or all PUBLISHED
  const ruleWhere: any = { projectId: data.projectId };
  if (data.ruleSlugs?.length) ruleWhere.slug = { in: data.ruleSlugs };
  const rules = await prisma.rule.findMany({ where: ruleWhere });
  const flows = await prisma.flow.findMany({ where: { projectId: data.projectId, status: 'PUBLISHED' } });
  const models = await prisma.model.findMany({ where: { projectId: data.projectId, status: 'ACTIVE' } });

  const manifest = {
    rules: rules.map(r => ({ ruleId: r.id, slug: r.slug, version: r.version })),
    flows: flows.map(f => ({ flowId: f.id, slug: f.slug, version: f.version })),
    models: models.map(m => ({ modelId: m.id, slug: m.slug, version: m.version })),
    // the whole configuration as it is now: compare, export and roll back from this; a release is never edited
    bundle: await (await import('../platform/ops.js')).snapshotFor(data.projectId, data.name),
    rolledBackFrom: data.rolledBackFrom || null,
  };

  const r = await prisma.release.create({
    data: {
      name: data.name, description: data.description, manifest: manifest as any,
      status: 'PUBLISHED',
      projectId: data.projectId, createdById: user.userId,
    },
  });
  await (await import('./governance.service.js')).audit(data.projectId, user, data.rolledBackFrom ? 'release.rollback' : 'release.create', 'release', r.id, { name: r.name, rolledBackFrom: data.rolledBackFrom || null });
  return fmt(r);
}

export async function revoke(id: string, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Release');
  await assertProjectAccess(r.projectId, user, 'admin');
  // A release that an environment runs cannot be revoked: pin another release there first.
  const live = await prisma.environment.findMany({ where: { releaseId: id }, select: { name: true } });
  if (live.length) throw new ValidationError(`${r.name} is live in ${live.map(e => e.name).join(', ')}: put another release there first`);
  if (r.status === 'REVOKED') return fmt(r);
  const out = fmt(await prisma.release.update({ where: { id }, data: { status: 'REVOKED' } }));
  await (await import('./governance.service.js')).audit(r.projectId, user, 'release.revoke', 'release', id, { name: r.name, from: r.status });
  return { ...out, revokedFrom: r.status };
}

/** Undo a revoke: the release goes back to the state it had (default published). */
export async function restore(id: string, user: AuthUser, to?: string) {
  const r = await prisma.release.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Release');
  await assertProjectAccess(r.projectId, user, 'admin');
  if (r.status !== 'REVOKED') return fmt(r);
  const status = to === 'DRAFT' ? 'DRAFT' : 'PUBLISHED';
  const out = fmt(await prisma.release.update({ where: { id }, data: { status } }));
  await (await import('./governance.service.js')).audit(r.projectId, user, 'release.restore', 'release', id, { name: r.name, to: status });
  return out;
}
