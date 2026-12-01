import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertProjectAccess } from './_access.js';
import type { AuthUser } from '../middleware/auth.js';

// AES-256-GCM with key from env. In production use KMS; here we use a single key for simplicity.
const KEY = crypto.createHash('sha256').update(process.env.CONNECTION_ENC_KEY || 'dev-only-key-replace-in-production').digest();

export function encrypt(plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString('base64');
}

export function decrypt(payload: string): string {
  const buf = Buffer.from(payload, 'base64');
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const enc = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

const fmt = (c: any, includeSecret = false) => ({
  id: c.id, name: c.name, slug: c.slug,
  type: c.type.toLowerCase(),
  meta: c.meta,
  config: includeSecret ? JSON.parse(decrypt(c.configEnc)) : undefined,
  projectId: c.projectId,
  createdAt: c.createdAt.toISOString(), updatedAt: c.updatedAt.toISOString(),
});

export async function list(projectIdOrSlug: string, user: AuthUser, q: Record<string, any> = {}) {
  const project = await assertProjectAccess(projectIdOrSlug, user);
  const { wantsEnvelope, parseList, runList, SPECS } = await import('../platform/listquery.js');
  if (wantsEnvelope(q)) { const r = await runList<any>(prisma.connection, parseList(SPECS.connections, q, { projectId: project.id })); return { ...r, items: r.items.map(c => fmt(c)) }; }
  const rows = await prisma.connection.findMany({ where: { projectId: project.id }, orderBy: { updatedAt: 'desc' } });
  return rows.map(c => fmt(c));
}

export async function get(id: string, user: AuthUser, includeSecret = false) {
  const c = await prisma.connection.findUnique({ where: { id } });
  if (!c) throw new NotFoundError('Connection');
  await assertProjectAccess(c.projectId, user, includeSecret ? 'admin' : 'read');
  if (includeSecret) await (await import('./access.service.js')).assertCapable(user, 'manage_connections', { area: 'integration', projectId: c.projectId });
  return fmt(c, includeSecret);
}

export async function create(
  data: { name: string; projectId: string; type: string; config: any; meta?: any },
  user: AuthUser,
) {
  if (!data.name || !data.projectId || !data.type || !data.config) throw new ValidationError('name, projectId, type, config required');
  await assertProjectAccess(data.projectId, user, 'admin');
  await (await import('./access.service.js')).assertCapable(user, 'manage_connections', { area: 'integration', projectId: data.projectId });
  const baseSlug = generateSlug(data.name);
  let slug = baseSlug, counter = 1;
  while (await prisma.connection.findUnique({ where: { projectId_slug: { projectId: data.projectId, slug } } })) {
    slug = `${baseSlug}-${counter}`; counter++;
  }
  const c = await prisma.connection.create({
    data: {
      name: data.name, slug,
      type: data.type.toUpperCase() as any,
      configEnc: encrypt(JSON.stringify(data.config)),
      meta: data.meta || {},
      projectId: data.projectId,
    },
  });
  return fmt(c);
}

export async function update(id: string, data: any, user: AuthUser) {
  const c = await prisma.connection.findUnique({ where: { id } });
  if (!c) throw new NotFoundError('Connection');
  await assertProjectAccess(c.projectId, user, 'admin');
  await (await import('./access.service.js')).assertCapable(user, 'manage_connections', { area: 'integration', projectId: c.projectId });
  const u: any = {};
  if (data.name) u.name = data.name;
  if (data.meta !== undefined) u.meta = data.meta;
  if (data.config) u.configEnc = encrypt(JSON.stringify(data.config));
  return fmt(await prisma.connection.update({ where: { id }, data: u }));
}

export async function remove(id: string, user: AuthUser) {
  const c = await prisma.connection.findUnique({ where: { id } });
  if (!c) throw new NotFoundError('Connection');
  await assertProjectAccess(c.projectId, user, 'admin');
  await (await import('./access.service.js')).assertCapable(user, 'manage_connections', { area: 'integration', projectId: c.projectId });
  await prisma.connection.delete({ where: { id } });
}

// ---- Data Layer helpers (no user check: callers run inside an already-authorized flow)
import { resolveConfig, test as testConnector, type ResolvedConfig } from '../data/connectors.js';

export async function resolveBySlug(projectId: string, slug: string): Promise<ResolvedConfig> {
  const c = await prisma.connection.findUnique({ where: { projectId_slug: { projectId, slug } } });
  if (!c) throw new Error(`Connection '${slug}' not found`);
  return resolveConfig(c.type, JSON.parse(decrypt(c.configEnc)));
}

/** Resolve by id for a caller that may read the connection's project (used by Data Sets › From SQL). */
export async function resolveForUser(id: string, user: AuthUser, perm: 'read' | 'write' = 'write') {
  const c = await prisma.connection.findFirst({ where: { OR: [{ id }, { slug: id }] } });
  if (!c) throw new NotFoundError('Connection');
  await assertProjectAccess(c.projectId, user, perm);
  return { connection: c, rc: resolveConfig(c.type, JSON.parse(decrypt(c.configEnc))) };
}

/** Test the connection and record whether the account was verified read-only. */
export async function testConnection(id: string, user: AuthUser, env?: string) {
  const c = await prisma.connection.findUnique({ where: { id } });
  if (!c) throw new NotFoundError('Connection');
  await assertProjectAccess(c.projectId, user, 'admin');
  await (await import('./access.service.js')).assertCapable(user, 'manage_connections', { area: 'integration', projectId: c.projectId });
  const rc = resolveConfig(c.type, JSON.parse(decrypt(c.configEnc)), env);
  const result = await testConnector(rc);
  const meta: any = { ...(c.meta as any || {}) };
  meta.lastTest = { at: new Date().toISOString(), env: rc.env, ok: result.ok, ms: result.ms, error: result.error, readOnly: result.readOnly };
  if (result.ok && result.readOnly?.verified) meta.readOnlyVerifiedAt = { ...(meta.readOnlyVerifiedAt || {}), [rc.env]: new Date().toISOString() };
  await prisma.connection.update({ where: { id }, data: { meta } });
  return result;
}
