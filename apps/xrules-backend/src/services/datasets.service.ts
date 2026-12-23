import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertEdit, assertProjectAccess } from './_access.js';
import { assertViewItem, isLimited, namesOnly, onlySeen } from './view.js';
import type { AuthUser } from '../middleware/auth.js';

const log = async (d: any, user: AuthUser, action: string, meta: any = {}) => (await import('./governance.service.js')).audit(d.projectId, user, action, 'dataset', d.id, { name: d.name, ...meta });

function format(d: any) {
  return {
    id: d.id, name: d.name, slug: d.slug, format: d.format,
    rowCount: d.rowCount, schema: d.schema,
    inline: d.inline, uri: d.uri,
    projectId: d.projectId,
    createdAt: d.createdAt.toISOString(), updatedAt: d.updatedAt.toISOString(),
  };
}

/** The data sets this person may see, without their rows for people a team limits (one of them holds its rows); `names` = the names-only form for a picker (services/view.ts). */
export async function list(projectIdOrSlug: string, user: AuthUser, names = false): Promise<any[]> {
  const project = await assertProjectAccess(projectIdOrSlug, user);
  const rows = await prisma.dataset.findMany({ where: { projectId: project.id }, orderBy: { updatedAt: 'desc' } });
  if (names) return namesOnly('dataset', project.id, rows, user);
  if (!(await isLimited(project.id, user))) return rows.map(format);
  return (await onlySeen('dataset', rows, user)).map(format).map(({ inline: _rows, ...d }) => d);
}

export async function get(id: string, user: AuthUser) {
  const d = await prisma.dataset.findUnique({ where: { id } });
  if (!d) throw new NotFoundError('Dataset');
  await assertProjectAccess(d.projectId, user); await assertViewItem('dataset', d.id, user);
  return format(d);
}

export async function create(
  data: { name: string; projectId: string; format?: string; inline?: any; uri?: string; schema?: any },
  user: AuthUser,
) {
  if (!data.name || !data.projectId) throw new ValidationError('name, projectId required');
  const p = await assertEdit(data.projectId, user, 'data');
  data = { ...data, projectId: p.id };
  const baseSlug = generateSlug(data.name);
  let slug = baseSlug, counter = 1;
  while (await prisma.dataset.findUnique({ where: { projectId_slug: { projectId: data.projectId, slug } } })) {
    slug = `${baseSlug}-${counter}`; counter++;
  }
  const rowCount = Array.isArray(data.inline) ? data.inline.length : 0;
  const d = await prisma.dataset.create({
    data: {
      name: data.name, slug, format: data.format || 'jsonl',
      inline: data.inline, uri: data.uri, schema: data.schema, rowCount,
      projectId: data.projectId,
    },
  });
  await log(d, user, 'dataset.create', { rows: rowCount });
  return format(d);
}

export async function update(id: string, data: any, user: AuthUser) {
  const d = await prisma.dataset.findUnique({ where: { id } });
  if (!d) throw new NotFoundError('Dataset');
  await assertEdit(d.projectId, user, 'data');
  const update: any = {};
  for (const k of ['name', 'format', 'inline', 'uri', 'schema']) if (data[k] !== undefined) update[k] = data[k];
  if (data.inline) update.rowCount = Array.isArray(data.inline) ? data.inline.length : 0;
  const fields = Object.keys(update).filter(k => k !== 'rowCount' && JSON.stringify((d as any)[k] ?? null) !== JSON.stringify(update[k] ?? null));
  const now = await prisma.dataset.update({ where: { id }, data: update });
  if (fields.length) await log(now, user, 'dataset.update', { fields, rows: now.rowCount });   // which fields, never the rows themselves
  return format(now);
}

export async function remove(id: string, user: AuthUser) {
  const d = await prisma.dataset.findUnique({ where: { id } });
  if (!d) throw new NotFoundError('Dataset');
  await assertEdit(d.projectId, user, 'data');
  await prisma.dataset.delete({ where: { id } });
  await log(d, user, 'dataset.delete', { rows: d.rowCount });
}
