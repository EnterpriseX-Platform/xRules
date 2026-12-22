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

// ---- secrets inside a configuration: shown as a mask, kept when they come back blank or as the mask
export const MASK = '••••••••';
const SECRET = /pass(word|phrase|wd)|secret|token|credential|authorization|cookie|subscription[-_]?key|(api|private|encryption|sas)[-_]?key/i;
const NOT_SECRET = /env$|^tokenUrl$/i;                                     // passwordEnv holds the name of a variable, not the password
const isSecret = (k: string) => SECRET.test(k) && !NOT_SECRET.test(k);
const isMask = (v: any) => typeof v === 'string' && /^[•*]{3,}$/.test(v.trim());
const URL_PASS = /(\/\/[^/@:\s]*:)([^@/\s]+)(@)/;                          // postgres://user:password@host
const isObj = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The configuration as a form may show it: every value except the secrets. */
export function masked(cfg: any): any {
  if (typeof cfg === 'string') return cfg.replace(URL_PASS, `$1${MASK}$3`);
  if (!isObj(cfg)) return cfg;
  return Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, isSecret(k) && !isObj(v) ? (v === '' || v == null ? v : MASK) : masked(v)]));
}
/** Which secrets are stored, by place: "UAT.password". Never the value. */
export function secretsSet(cfg: any, at: string[] = []): string[] {
  if (typeof cfg === 'string') return URL_PASS.test(cfg) ? [at.join('.')] : [];
  if (!isObj(cfg)) return [];
  return Object.entries(cfg).flatMap(([k, v]) => { const p = k === 'envs' && !at.length ? at : [...at, k]; return isSecret(k) && !isObj(v) ? (v === '' || v == null ? [] : [p.join('.')]) : secretsSet(v, p); });
}
/** The new configuration with the stored secrets put back where the form sent none, a blank or the mask. null takes a secret away. */
export function keepSecrets(next: any, prev: any): any {
  if (typeof next === 'string') { const was = typeof prev === 'string' ? URL_PASS.exec(prev)?.[2] : undefined; return next.replace(URL_PASS, (all, a, p, z) => (isMask(p) ? (was ? `${a}${was}${z}` : `${a.slice(0, -1)}${z}`) : all)); }
  if (!isObj(next)) return next;
  const old = isObj(prev) ? prev : {}; const out: any = {};
  for (const [k, v] of Object.entries(next)) {
    if (!isSecret(k) || isObj(v)) { out[k] = keepSecrets(v, old[k]); continue; }
    if (v === null) continue;
    if (v === undefined || isMask(v) || String(v).trim() === '') { if (old[k] !== undefined && !isObj(old[k])) out[k] = old[k]; continue; }
    out[k] = v;
  }
  for (const [k, v] of Object.entries(old)) if (!(k in next) && isSecret(k) && !isObj(v)) out[k] = v;
  return out;
}
const configOf = (c: any) => { try { return JSON.parse(decrypt(c.configEnc)); } catch { return null; } };   // another key on this server: nothing to show

/** Who may change a connection: people in teams with the integration edit right, else an administrator of the project. */
async function assertManage(projectId: string, user: AuthUser) {
  const p = await (await import('../platform/teams.js')).assertRight(projectId, user, 'integration', 'edit');
  await (await import('./access.service.js')).assertCapable(user, 'manage_connections', { area: 'integration', projectId: p.id });
  return p;
}
const log = async (c: any, user: AuthUser, action: string, meta: any = {}) =>
  (await import('./governance.service.js')).audit(c.projectId, user, action, 'connection', c.id, { name: c.name, type: String(c.type).toLowerCase(), ...meta });   // names of secrets at most, never a value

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
  // the stored passwords themselves: an administrator of the project who may also change connections
  if (includeSecret) { await assertManage(c.projectId, user); await log(c, user, 'connection.reveal'); return { ...fmt(c, true), secretsSet: secretsSet(configOf(c)) }; }
  // the settings (host, user, never a secret) for whoever may change them; the others learn only which secrets are set
  const cfg = configOf(c); const may = await assertManage(c.projectId, user).then(() => true, () => false);
  return { ...fmt(c), secretsSet: secretsSet(cfg), ...(may ? { settings: masked(cfg) } : {}) };
}

export async function create(
  data: { name: string; projectId: string; type: string; config: any; meta?: any },
  user: AuthUser,
) {
  if (!data.name || !data.projectId || !data.type || !data.config) throw new ValidationError('name, projectId, type, config required');
  data = { ...data, projectId: (await assertManage(data.projectId, user)).id, config: keepSecrets(data.config, {}) };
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
  await log(c, user, 'connection.create', { secretsSet: secretsSet(data.config) });
  return { ...fmt(c), secretsSet: secretsSet(data.config) };
}

export async function update(id: string, data: any, user: AuthUser) {
  const c = await prisma.connection.findUnique({ where: { id } });
  if (!c) throw new NotFoundError('Connection');
  await assertManage(c.projectId, user);
  const u: any = {}; const before = JSON.parse(decrypt(c.configEnc)); let after = before;
  if (data.name) u.name = data.name;
  if (data.meta !== undefined) u.meta = data.meta;
  if (data.config) { after = keepSecrets(data.config, before); u.configEnc = encrypt(JSON.stringify(after)); }
  const out = await prisma.connection.update({ where: { id }, data: u });
  const flat = (x: any, at = ''): Record<string, string> => (isObj(x) ? Object.assign({}, ...Object.entries(x).map(([k, v]) => flat(v, at ? `${at}.${k}` : k))) : { [at]: JSON.stringify(x ?? null) });
  const a = flat(before), b = flat(after); const changed = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(k => a[k] !== b[k]);
  await log(out, user, 'connection.update', { ...(out.name !== c.name ? { was: c.name } : {}), changed });
  return { ...fmt(out), secretsSet: secretsSet(after), settings: masked(after) };
}

export async function remove(id: string, user: AuthUser) {
  const c = await prisma.connection.findUnique({ where: { id } });
  if (!c) throw new NotFoundError('Connection');
  await assertManage(c.projectId, user);
  await prisma.connection.delete({ where: { id } });
  await log(c, user, 'connection.delete');
}

// ---- Data Layer helpers (no user check: callers run inside an already-authorized flow)
import { resolveConfig, test as testConnector, type ResolvedConfig } from '../data/connectors.js';

export async function resolveBySlug(projectId: string, slug: string): Promise<ResolvedConfig> {
  const c = await prisma.connection.findUnique({ where: { projectId_slug: { projectId, slug } } });
  if (!c) throw new Error(`Connection '${slug}' not found`);
  return resolveConfig(c.type, JSON.parse(decrypt(c.configEnc)));
}

/** Resolve by id for a caller that may work in the connection's project (Data Sets › From SQL; the caller checks the right on data). */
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
  await assertManage(c.projectId, user);
  const rc = resolveConfig(c.type, JSON.parse(decrypt(c.configEnc)), env);
  const result = await testConnector(rc);
  const meta: any = { ...(c.meta as any || {}) };
  meta.lastTest = { at: new Date().toISOString(), env: rc.env, ok: result.ok, ms: result.ms, error: result.error, readOnly: result.readOnly };
  if (result.ok && result.readOnly?.verified) meta.readOnlyVerifiedAt = { ...(meta.readOnlyVerifiedAt || {}), [rc.env]: new Date().toISOString() };
  await prisma.connection.update({ where: { id }, data: { meta } });
  return result;
}
