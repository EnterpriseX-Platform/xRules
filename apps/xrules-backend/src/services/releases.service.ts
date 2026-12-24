import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertView } from './_access.js';
import { assertProjectReleaser, assertReleaser } from '../platform/promotion.js';
import { movesOf } from '../platform/move-notes.js';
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
  const project = await assertView(projectIdOrSlug, user, 'release');
  const rows = await prisma.release.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'desc' } });
  // unit releases have their own page (Release units)
  return rows.filter(r => (r.manifest as any)?.format !== 'xrules-unit-release').map(fmt);
}

export async function get(id: string, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id }, include: { pinnedIn: true } });
  if (!r) throw new NotFoundError('Release');
  await assertView(r.projectId, user, 'release');
  return { ...fmt(r), pinnedIn: r.pinnedIn.map(e => ({ id: e.id, slug: e.slug, name: e.name })), moves: await movesOf(r) };
}

export async function create(
  data: { projectId: string; name: string; description?: string; ruleSlugs?: string[]; rolledBackFrom?: string },
  user: AuthUser,
  opts: { skipAccess?: boolean } = {},
) {
  if (!data.projectId || !data.name) throw new ValidationError('projectId, name required');
  // `skipAccess`: the release a rollback or an emergency revert leaves behind, approved already
  if (!opts.skipAccess) data = { ...data, projectId: (await assertProjectReleaser(data.projectId, user)).id };

  // Snapshot rules: pick named or all PUBLISHED
  const ruleWhere: any = { projectId: data.projectId };
  if (data.ruleSlugs?.length) ruleWhere.slug = { in: data.ruleSlugs };
  const rules = await prisma.rule.findMany({ where: ruleWhere });
  const flows = await prisma.flow.findMany({ where: { projectId: data.projectId, status: 'PUBLISHED' } });
  const models = await prisma.model.findMany({ where: { projectId: data.projectId, status: 'ACTIVE' } });

  // the approved configuration as it is now: serve, compare, export and roll back from this; a release is never edited
  const bundle: any = await (await import('../platform/ops.js')).snapshotFor(data.projectId, data.name);
  const held = (list: any[] | undefined, slug: string) => (list || []).find(x => x.key === slug)?.version;
  const manifest = {
    rules: rules.flatMap(r => { const version = held(bundle.parts.rules, r.slug); return version === undefined ? [] : [{ ruleId: r.id, slug: r.slug, version }]; }),
    flows: flows.flatMap(f => { const version = held(bundle.parts.flows, f.slug); return version === undefined ? [] : [{ flowId: f.id, slug: f.slug, version }]; }),
    models: models.map(m => ({ modelId: m.id, slug: m.slug, version: m.version })),
    bundle,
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

/** The release right on what the release holds: one unit, or the whole project. */
const assertMine = (r: { projectId: string; manifest: any }, user: AuthUser) => (r.manifest?.format === 'xrules-unit-release'
  ? assertReleaser(r.projectId, user, r.manifest.kind === 'product' ? r.manifest.key : null) : assertProjectReleaser(r.projectId, user, r.manifest));

export async function revoke(id: string, user: AuthUser) {
  const r = await prisma.release.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Release');
  await assertMine(r, user);
  // A release that an environment runs cannot be revoked: pin another release there first.
  const live = (await prisma.environment.findMany({ where: { projectId: r.projectId } }))
    .filter(e => e.releaseId === id || Object.values<any>((e.overrides as any)?.units || {}).some(u => u?.releaseId === id || u?.canary?.releaseId === id));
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
  await assertMine(r, user);
  if (r.status !== 'REVOKED') return fmt(r);
  // the release of a unit that was sent back is revoked too: only one that was approved comes back
  // (an imported one that was approved where it was made has no request here)
  if ((r.manifest as any)?.format === 'xrules-unit-release') { const asked = await prisma.reviewRequest.findMany({ where: { targetType: 'unit_release', targetId: id }, select: { status: true } });
    if (!asked.some(q => q.status === 'APPROVED') && (asked.length || !(r.manifest as any).imported)) throw new ValidationError(`${r.name} was never approved: make a new release and ask for approval`); }
  const status = to === 'DRAFT' ? 'DRAFT' : 'PUBLISHED';
  const out = fmt(await prisma.release.update({ where: { id }, data: { status } }));
  await (await import('./governance.service.js')).audit(r.projectId, user, 'release.restore', 'release', id, { name: r.name, to: status });
  return out;
}
