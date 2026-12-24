// Deleted items: every delete is a stamped soft delete that an admin (or Undo) can restore.
// Rules, flows and APIs are snapshotted with their dependent rows, then removed; projects and topics keep their row
// with deletedAt. One list, one Restore.
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertEditItem } from './_access.js';
import { isCard } from './access.service.js';
import type { AuthUser } from '../middleware/auth.js';

const who = (u?: AuthUser) => (u as any)?.email || u?.userId || null;

/** The names a restored rule or flow comes back with: its own, unless somebody else has them now, or a live product calls another one by them. */
async function freeNames(kind: 'rule' | 'flow', x: any) {
  const taken = async (by: 'slug' | 'alias') => !!(await (prisma[kind] as any).findFirst({ where: { projectId: x.projectId, [by]: x[by] } })) || (await import('../platform/live-use.js')).nameInUse(x.projectId, kind, x[by]);
  if (await taken('slug')) x.slug = `${x.slug}-restored-${Date.now().toString(36)}`;
  if (x.alias && await taken('alias')) x.alias = null;
}

/** A flow with its versions: the API runs the published ones. An item deleted before versions were kept gets one from what it was running. */
async function restoreFlow(tx: any, s: any) {
  const { versions, ...flow } = s;
  await tx.flow.create({ data: flow });
  if (versions?.length) await tx.flowVersion.createMany({ data: versions, skipDuplicates: true });
  else if (versions === undefined && flow.status === 'PUBLISHED') await tx.flowVersion.create({ data: { flowId: flow.id, version: flow.version, graph: flow.graph, inputSchema: flow.inputSchema ?? undefined, outputSchema: flow.outputSchema ?? undefined, status: 'PUBLISHED', message: 'Restored' } });
}

export async function snapshotRule(id: string) {
  const rule = await prisma.rule.findUnique({ where: { id }, include: { versions: true, testCases: true, dependsOn: true, dependedBy: true } });
  if (!rule) throw new NotFoundError('Rule');
  return rule;
}

export async function record(workspaceId: string, kind: string, item: { id: string; name: string; projectId?: string | null }, snapshot: any, user?: AuthUser) {
  return prisma.deletedItem.create({ data: { workspaceId, kind, itemId: item.id, name: item.name, projectId: item.projectId ?? null, snapshot: JSON.parse(JSON.stringify(snapshot)), deletedBy: who(user) } });
}

/** Everything deleted in the tenant that can come back, newest first. */
export const KEEP_DAYS = 90;
export async function list(workspaceId: string) {
  // snapshots are kept 90 days (the list shows the date), then purged
  await prisma.deletedItem.deleteMany({ where: { workspaceId, restoredAt: null, deletedAt: { lt: new Date(Date.now() - KEEP_DAYS * 864e5) } } }).catch(() => {});
  const [items, projects] = await Promise.all([
    prisma.deletedItem.findMany({ where: { workspaceId, restoredAt: null }, orderBy: { deletedAt: 'desc' }, take: 500 }),
    prisma.project.findMany({ where: { workspaceId, deletedAt: { not: null } }, select: { id: true, name: true, deletedAt: true, deletedBy: true } }),
  ]);
  const pn = new Map((await prisma.project.findMany({ where: { workspaceId }, select: { id: true, name: true } })).map(p => [p.id, p.name]));
  return [
    ...items.map(i => ({ ref: `item:${i.id}`, kind: i.kind, name: i.name, project: i.projectId ? pn.get(i.projectId) || '' : '', deletedAt: i.deletedAt, deletedBy: i.deletedBy })),
    ...projects.map(p => ({ ref: `project:${p.id}`, kind: 'project', name: p.name, project: '', deletedAt: p.deletedAt, deletedBy: p.deletedBy })),
  ].sort((a, b) => +new Date(b.deletedAt!) - +new Date(a.deletedAt!));
}

/** The edit right where the item belongs, as for deleting it. The item is gone, so its place is read from the snapshot. */
async function assertMayRestore(d: { kind: string; itemId: string; projectId: string | null }, s: any, user: AuthUser) {
  if (d.kind === 'topic') return assertEditItem('topic', d.itemId, user);
  const projectId = s?.projectId || d.projectId; if (!projectId) throw new NotFoundError('Project');
  const at = { tags: s.tags || [], topicId: s.topicId ?? null, resourceId: d.itemId };
  const ofProduct = async () => assertEdit(projectId, user, 'products', { ...at, resourceType: d.kind === 'rule' ? 'rule' : 'decision_flow', product: (await prisma.topic.findUnique({ where: { id: s.topicId }, select: { product: true } }))?.product ?? null });
  if (d.kind === 'rule') return isCard(s) ? assertEdit(projectId, user, 'models', { ...at, resourceType: 'rule' }) : s.topicId ? ofProduct() : assertEdit(projectId, user, 'shared_rules', { ...at, resourceType: 'rule' });
  if (d.kind === 'flow') return s.topicId && s.kind === 'DECISION' ? ofProduct() : assertEdit(projectId, user, 'integration', { ...at, resourceType: 'decision_flow' });
  return assertEdit(projectId, user, 'integration');
}

/** A rule or flow with an approved version comes back into a live product: it waits for that product like one that is moved in. */
async function holdBack(x: any, versions: any[]) {
  if (!x.topicId || !versions.some(v => v.status === 'PUBLISHED')) return;
  const live = await import('../platform/product-live.js'); await live.keepLive(x.projectId, x.topicId); await live.holdIn(x.topicId, x.id);
}

export async function restore(workspaceId: string, ref: string, user: AuthUser) {
  const [type, id] = ref.split(':');
  if (type === 'project') { await (await import('./projects.service.js')).restoreProject(id, { id: workspaceId } as any, user); return { restored: ref }; }   // kept in the audit trail like the project's own address
  if (type !== 'item') throw new ValidationError('Unknown item');
  const d = await prisma.deletedItem.findFirst({ where: { id, workspaceId, restoredAt: null } });
  if (!d) throw new NotFoundError('Deleted item');
  const s: any = d.snapshot;
  await assertMayRestore(d, s, user);
  // back in the project it would be a rule, a product or a decision flow more; an API and its flows are none of those
  const home = s?.projectId || d.projectId; if (home && (['topic', 'rule'].includes(d.kind) || (d.kind === 'flow' && s?.kind === 'DECISION'))) await (await import('./freeze.js')).assertNotFrozen(home, user);
  if (d.kind === 'topic') {
    await prisma.topic.update({ where: { id: d.itemId }, data: { deletedAt: null } });
    if (s.ruleIds?.length) await prisma.rule.updateMany({ where: { id: { in: s.ruleIds }, topicId: null }, data: { topicId: d.itemId } });
    if (s.flowIds?.length) await prisma.flow.updateMany({ where: { id: { in: s.flowIds }, topicId: null }, data: { topicId: d.itemId } });
  } else if (d.kind === 'rule') {
    const { versions = [], testCases = [], dependsOn = [], dependedBy = [], project: _p, folder: _f, ...rule } = s;
    if (rule.folderId && !(await prisma.folder.findUnique({ where: { id: rule.folderId } }))) rule.folderId = null;
    await freeNames('rule', rule);
    await holdBack(rule, versions);
    await prisma.$transaction(async tx => {
      await tx.rule.create({ data: rule });
      if (versions.length) await tx.ruleVersion.createMany({ data: versions, skipDuplicates: true });
      if (testCases.length) await tx.testCase.createMany({ data: testCases, skipDuplicates: true });
      const deps = [...dependsOn, ...dependedBy];
      for (const dep of deps) { const both = await tx.rule.count({ where: { id: { in: [dep.fromId, dep.toId] } } }); if (both === 2) await tx.ruleDependency.createMany({ data: [dep], skipDuplicates: true }); }
    });
  } else if (d.kind === 'flow') {
    await freeNames('flow', s);
    await holdBack(s, s.versions || []);
    await prisma.$transaction(tx => restoreFlow(tx, s));
  } else if (d.kind === 'api_spec') {
    const { operations = [], flows = [], ...spec } = s;
    for (const f of flows) await freeNames('flow', f);
    await prisma.$transaction(async tx => {
      for (const f of flows) await restoreFlow(tx, f);
      await tx.apiSpec.create({ data: spec });
      for (const o of operations) await (tx as any).apiOperation.create({ data: o });
    });
  } else throw new ValidationError(`Cannot restore ${d.kind}`);
  await prisma.deletedItem.update({ where: { id }, data: { restoredAt: new Date() } });
  await prisma.auditLog.create({ data: { workspaceId, userId: user.userId, action: `${d.kind}.restore`, resource: d.kind === 'api_spec' ? 'api_spec' : d.kind, resourceId: d.itemId, details: { name: d.name, projectId: d.projectId } } as any }).catch(() => {});
  return { restored: ref, itemId: d.itemId };
}
