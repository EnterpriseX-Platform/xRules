// Tags, collections and saved views: grouping for the lists. An organization can define an area by tag (Settings › Access
// model), so tags can decide who may change an item: changing them needs the right before and after the change.
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertEdit, assertEditItem } from '../services/_access.js';

const LISTS = ['rules', 'flows', 'apis', 'scorecards', 'products', 'tests', 'approvals', 'releases'];
const ws = (u: AuthUser) => (u as any).tenant?.id as string;
const clean = (tags: any) => Array.from(new Set((Array.isArray(tags) ? tags : []).map((t: any) => String(t).trim()).filter(Boolean))).slice(0, 50) as string[];

const TYPE: Record<string, string> = { rule: 'rule', flow: 'decision_flow', api: 'api_spec', product: 'topic' };
/** Refused when the new tags would put the item in an area where this person cannot edit. */
export async function assertTags(kind: 'rule' | 'flow', id: string, tags: any, user: AuthUser) {
  const { area, projectId, ...ctx } = await (await import('../services/access.service.js')).areaOf(TYPE[kind], id);
  if (!projectId) throw new NotFoundError('Item');
  await assertEdit(projectId, user, area, { ...ctx, tags: clean(tags) });
}

/** Set an item's tags (rule, flow, API, product): only who may edit the item. */
export async function setTags(kind: string, id: string, tags: any, user: AuthUser) {
  const t = clean(tags);
  const model: any = { rule: prisma.rule, flow: prisma.flow, api: prisma.apiSpec, product: prisma.topic }[kind];
  if (!model) throw new ValidationError('kind must be rule, flow, api or product');
  const row = await model.findUnique({ where: { id }, select: { projectId: true } });
  if (!row) throw new NotFoundError('Item');
  await assertEditItem(TYPE[kind], id, user);
  if (kind === 'rule' || kind === 'flow') await assertTags(kind, id, t, user);   // areas by tag hold rules and flows
  await model.update({ where: { id }, data: { tags: t } });
  return { id, tags: t };
}

/** Every tag used in the tenant (for pickers). */
export async function allTags(user: AuthUser) {
  const w = ws(user);
  const [r, f, a, p] = await Promise.all([
    prisma.rule.findMany({ where: { project: { workspaceId: w } }, select: { tags: true } }),
    prisma.flow.findMany({ where: { project: { workspaceId: w } }, select: { tags: true } }),
    prisma.apiSpec.findMany({ where: { project: { workspaceId: w } }, select: { tags: true } }),
    prisma.project.findMany({ where: { workspaceId: w }, select: { id: true } }).then(ps => prisma.topic.findMany({ where: { projectId: { in: ps.map(p => p.id) }, deletedAt: null }, select: { tags: true } })),
  ]);
  return Array.from(new Set([...r, ...f, ...a, ...p].flatMap(x => x.tags || []))).sort();
}

export async function list(listKey: string, user: AuthUser) {
  return prisma.listView.findMany({ where: { workspaceId: ws(user), list: listKey, OR: [{ ownerId: user.userId }, { shared: true }] }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
}

export async function create(body: any, user: AuthUser) {
  if (!LISTS.includes(body?.list)) throw new ValidationError(`list must be one of ${LISTS.join(', ')}`);
  if (!['collection', 'view'].includes(body?.kind)) throw new ValidationError('kind must be collection or view');
  if (!String(body?.name || '').trim()) throw new ValidationError('Name is required');
  return prisma.listView.create({ data: { workspaceId: ws(user), ownerId: user.userId, kind: body.kind, list: body.list, name: String(body.name).trim(), shared: !!body.shared, pinned: !!body.pinned, items: clean(body.items), config: body.config || {} } });
}

async function own(id: string, user: AuthUser) {
  const v = await prisma.listView.findFirst({ where: { id, workspaceId: ws(user) } });
  if (!v) throw new NotFoundError('View');
  if (v.ownerId !== user.userId) throw new ForbiddenError('Only its owner changes it');
  return v;
}

export async function update(id: string, body: any, user: AuthUser) {
  const v = await own(id, user);
  const items = body.add || body.remove ? clean([...v.items.filter(i => !(body.remove || []).includes(i)), ...(body.add || [])]) : body.items !== undefined ? clean(body.items) : undefined;
  return prisma.listView.update({ where: { id }, data: { ...(body.name !== undefined && { name: String(body.name).trim() }), ...(body.shared !== undefined && { shared: !!body.shared }), ...(body.pinned !== undefined && { pinned: !!body.pinned }), ...(body.config !== undefined && { config: body.config }), ...(items && { items }) } });
}

export async function remove(id: string, user: AuthUser) { await own(id, user); await prisma.listView.delete({ where: { id } }); return { id }; }

/** Pinned views for the side nav (own and shared). */
export async function pinned(user: AuthUser) {
  return prisma.listView.findMany({ where: { workspaceId: ws(user), kind: 'view', pinned: true, OR: [{ ownerId: user.userId }, { shared: true }] }, select: { id: true, name: true, list: true } });
}
