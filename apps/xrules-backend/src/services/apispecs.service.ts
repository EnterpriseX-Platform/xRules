// API Specs: an API has operations (method + path); each operation owns one flow (kind API).
import { NO_DAY, NO_DECISION, OUT_OF_DAYS } from './apiops.service.js';
import { publicOrigin, apiPath } from '../utils/public-url.js';
import { BOTH_SAID, takesBoth } from '../utils/body-shape.js';
import { fitterOf, notInShape } from '../platform/body-contract.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertEdit, assertEditItem, assertProjectAccess } from './_access.js';
import type { AuthUser } from '../middleware/auth.js';
import { invalidateArtifacts, runArtifact } from '../platform/runner.js';
import { assertNotCalled, nameInUse } from '../platform/live-use.js';
import { deleteWithRecords } from '../platform/decision-record.js';

const log = async (s: { id: string; projectId: string; name: string; version?: number }, user: AuthUser, action: string, meta: any = {}) =>
  (await import('./governance.service.js')).audit(s.projectId, user, action, 'api_spec', s.id, { name: s.name, version: s.version, ...meta });
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
// names that would meet a fixed public path or a decision id (GET /{tenant}/v{n}/decisions/{cuid})
const RESERVED = /^v\d+$|^(rules|flows|data|auth|health|metrics|scores|openapi\.json|docs)$|^c[a-z0-9]{24}$/;

const fmtOp = (o: any) => ({ id: o.id, specId: o.specId, method: o.method, path: o.path, publicPath: o.publicPath ?? null, deprecated: !!o.deprecated, rateLimitPerMin: o.rateLimitPerMin ?? null, targetType: o.targetType ?? null, summary: o.summary, requestSchema: o.requestSchema, responseSchema: o.responseSchema, flowId: o.flowId,
  flow: o.flow ? { id: o.flow.id, slug: o.flow.slug, status: o.flow.status.toLowerCase(), version: o.flow.version, nodes: (o.flow.graph?.nodes || []).length } : undefined });
const fmt = (s: any) => ({ id: s.id, name: s.name, slug: s.slug, basePath: s.basePath, version: s.version, description: s.description, status: s.status.toLowerCase(), revision: s.revision, reviewState: s.reviewState,
  ownerTeam: s.ownerTeam ?? null, sunsetAt: s.sunsetAt ?? null, hasDraft: !!s.draft, projectId: s.projectId, // public address /{tenant}/v{n}/decisions[/{name}]; the old /api/{tenant}/{name}/v{n}/… still answers (deprecated)
  url: apiPath(s.project?.workspace?.slug || '', s.basePath, s.version), legacyUrl: `/api/${s.project?.workspace?.slug ? s.project.workspace.slug + '/' : ''}${s.basePath}/v${s.version}`, operations: s.operations?.map(fmtOp), createdAt: s.createdAt.toISOString(), updatedAt: s.updatedAt.toISOString() });

export async function list(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const rows = await prisma.apiSpec.findMany({ where: { projectId: p.id }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: { include: { flow: true } } }, orderBy: { name: 'asc' } });
  return rows.map(fmt);
}

export async function get(id: string, user: AuthUser) {
  const s = await prisma.apiSpec.findUnique({ where: { id }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: { include: { flow: true }, orderBy: { path: 'asc' } } } });
  if (!s) throw new NotFoundError('API Spec');
  await assertProjectAccess(s.projectId, user);
  return fmt(s);
}

export async function create(data: { projectId: string; name: string; basePath?: string; version?: number; description?: string }, user: AuthUser) {
  if (!data.projectId || !data.name) throw new ValidationError('projectId and name required');
  const p = await assertEdit(data.projectId, user, 'integration');
  const basePath = data.basePath ? checkBasePath(String(data.basePath).trim()) : generateSlug(data.name);
  if (!basePath || RESERVED.test(basePath)) throw new ValidationError(`basePath '${basePath}' is reserved or empty`);
  const version = Number(data.version || 1);
  if (!Number.isInteger(version) || version < 1) throw new ValidationError('Version must be a whole number from 1');
  await assertFree(p.workspaceId, basePath, version);
  let slug = generateSlug(data.name), n = 1;
  while (await prisma.apiSpec.findUnique({ where: { projectId_slug: { projectId: p.id, slug } } })) slug = `${generateSlug(data.name)}-${++n}`;
  const s = await prisma.apiSpec.create({ data: { projectId: p.id, workspaceId: p.workspaceId, name: data.name, slug, basePath, version, description: data.description }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: true } });
  await log(s, user, 'api.create', { address: `/${basePath}/v${version}` });
  return fmt(s);
}

export async function update(id: string, data: any, user: AuthUser) {
  const s = await prisma.apiSpec.findUnique({ where: { id } });
  if (!s) throw new NotFoundError('API Spec');
  await assertEditItem('api_spec', id, user);
  (await import('./lock.js')).assertEditable(s as any, 'This API', data);
  const u: any = {};
  for (const k of ['name', 'description']) if (data[k] !== undefined) u[k] = data[k];
  const basePath = data.basePath !== undefined ? checkBasePath(String(data.basePath).trim()) : s.basePath;
  const version = data.version !== undefined ? Number(data.version) : s.version;
  if (!Number.isInteger(version) || version < 1) throw new ValidationError('Version must be a whole number from 1');
  const ops = await prisma.apiOperation.findMany({ where: { specId: id }, include: { flow: true }, orderBy: { createdAt: 'asc' } });
  // operationPath renames the API's only operation (or the one named by operationId)
  const target = data.operationPath !== undefined ? (data.operationId ? ops.find(o => o.id === data.operationId) : ops.length === 1 ? ops[0] : null) : null;
  if (data.operationPath !== undefined && !target) throw new ValidationError('Say which operation to rename (operationId)');
  const opPath = target ? checkOpPath(String(data.operationPath)) : null;
  const moved = basePath !== s.basePath || version !== s.version || (target && opPath !== target.path);
  if (moved) {
    await assertFree(s.workspaceId, basePath, version, wasPublished(s) ? undefined : id);
    if (wasPublished(s)) {
      // callers already use the live address: a new version as a draft beside it; publishing it goes through approval
      if (basePath === s.basePath && version === s.version) throw new ValidationError(`The live API keeps /${s.basePath}/v${s.version}: give the changed address a new version or base path`);
      const n = await create({ projectId: s.projectId, name: u.name ?? s.name, basePath, version, description: u.description ?? s.description ?? undefined }, user);
      for (const o of ops) {
        const op = await addOperation(n.id, { method: o.method, path: target && o.id === target.id ? opPath! : o.path, summary: o.summary ?? undefined, requestSchema: o.requestSchema ?? undefined, responseSchema: o.responseSchema ?? undefined }, user);
        await prisma.flow.update({ where: { id: op.flowId }, data: { graph: (o.flow?.graph ?? undefined) as any } });
      }
      return { ...(await get(n.id, user)), newVersionOf: id };
    }
    if (target && opPath !== target.path) {
      if (await prisma.apiOperation.findFirst({ where: { specId: id, method: target.method, path: opPath!, NOT: { id: target.id } } })) throw new ValidationError(`${target.method} ${opPath} already exists`);
      await prisma.apiOperation.update({ where: { id: target.id }, data: { path: opPath! } });
    }
    u.basePath = basePath; u.version = version; u.status = 'DRAFT';
  }
  const changed = Object.keys(u).filter(k => k !== 'status' && u[k] !== (s as any)[k]); if (target && opPath !== target.path) changed.push('operationPath');
  if (changed.length) await log(s, user, 'api.update', { changed });
  // a name or summary is not part of the address: a live API stays live
  return fmt(await prisma.apiSpec.update({ where: { id }, data: { ...u, ...(wasPublished(s) ? {} : { status: 'DRAFT' }) }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: { include: { flow: true } } } }));
}

export async function remove(id: string, user: AuthUser) {
  const s = await prisma.apiSpec.findUnique({ where: { id }, include: { operations: true } });
  if (!s) throw new NotFoundError('API Spec');
  await assertEditItem('api_spec', id, user);
  (await import('./lock.js')).assertEditable(s as any, 'This API');
  for (const o of s.operations) await assertNotCalled(s.projectId, 'flow', o.flowId, 'delete');   // a live product may call the flow behind an operation
  const flows = await prisma.flow.findMany({ where: { id: { in: s.operations.map(o => o.flowId) } }, include: { versions: true } });
  const { operations, ...spec } = s as any;
  const ws = (await prisma.project.findUnique({ where: { id: s.projectId }, select: { workspaceId: true } }))!.workspaceId;
  const del = await (await import('./trash.service.js')).record(ws, 'api_spec', { id, name: s.name, projectId: s.projectId }, { ...spec, operations, flows }, user);
  const flowIds = s.operations.map(o => o.flowId);
  const decisionsRemoved = await deleteWithRecords({ flowId: flowIds }, prisma.apiSpec.delete({ where: { id } }), prisma.flow.deleteMany({ where: { id: { in: flowIds } } }));
  invalidateArtifacts();
  await log(s, user, 'api.delete', { operations: s.operations.length, decisionsRemoved });
  return { deletedItem: `item:${del.id}` };
}

// URLs are always lowercase: base path a-z 0-9 and single dashes; operation path the same per segment, {param} allowed
export const BASE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SEG_RE = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{[a-zA-Z_][a-zA-Z0-9_]*\})$/;
export function checkBasePath(bp: string) {
  if (!BASE_RE.test(bp)) throw new ValidationError(`Base path '${bp}' may use only lowercase letters, digits and single dashes`);
  if (RESERVED.test(bp)) throw new ValidationError(`Base path '${bp}' is reserved`);
  return bp;
}
export function checkOpPath(p: string) {
  const x = normPath(p);
  if (x !== '/' && !x.slice(1).split('/').every(seg => SEG_RE.test(seg))) throw new ValidationError(`Operation path '${x}' may use only lowercase letters, digits, dashes and {parameters}`);
  return x;
}
async function assertFree(workspaceId: string, basePath: string, version: number, exceptId?: string) {
  const o = await prisma.apiSpec.findUnique({ where: { workspaceId_basePath_version: { workspaceId, basePath, version } } });
  if (o && o.id !== exceptId) throw new ValidationError(`/${basePath}/v${version} is already used by the API "${o.name}"`);
}
const wasPublished = (s: any) => s.status === 'PUBLISHED' || s.revision > 1;

function normPath(p: string) { const x = ('/' + String(p || '').trim()).replace(/\/+/g, '/').replace(/\/$/, ''); return x || '/'; }

export async function addOperation(specId: string, data: { method: string; path: string; summary?: string; requestSchema?: any; responseSchema?: any }, user: AuthUser) {
  const s = await prisma.apiSpec.findUnique({ where: { id: specId } });
  if (!s) throw new NotFoundError('API Spec');
  await assertEditItem('api_spec', specId, user);
  (await import('./lock.js')).assertEditable(s as any, 'This API');
  const method = String(data.method || 'POST').toUpperCase();
  if (!METHODS.includes(method)) throw new ValidationError(`method must be one of ${METHODS.join(', ')}`);
  const path = checkOpPath(data.path);
  if (await prisma.apiOperation.findUnique({ where: { specId_method_path: { specId, method, path } } })) throw new ValidationError(`${method} ${path} already exists`);
  const slugBase = generateSlug(`${s.slug}-${method}-${path}`) || `${s.slug}-op`;
  let slug = slugBase, n = 1;
  while (await prisma.flow.findUnique({ where: { projectId_slug: { projectId: s.projectId, slug } } }) || await nameInUse(s.projectId, 'flow', slug)) slug = `${slugBase}-${++n}`;
  const flow = await prisma.flow.create({ data: {
    projectId: s.projectId, name: `${method} ${path}`, slug, kind: 'API',
    graph: { nodes: [
      { id: 'in', type: 'apiInput', position: { x: 40, y: 60 }, data: { label: `${method} ${path}` } },
      { id: 'out', type: 'apiResponse', position: { x: 640, y: 60 }, data: { label: 'API Response', status: 200 } }],
      edges: [{ id: 'e1', source: 'in', target: 'out' }] },
  } });
  const op = await prisma.apiOperation.create({ data: { specId, method, path, summary: data.summary, requestSchema: data.requestSchema, responseSchema: data.responseSchema, flowId: flow.id }, include: { flow: true } });
  await prisma.apiSpec.update({ where: { id: specId }, data: { status: 'DRAFT' } });
  await log(s, user, 'operation.create', { operation: `${method} ${path}`, operationId: op.id });
  return fmtOp(op);
}

export async function updateOperation(opId: string, data: any, user: AuthUser) {
  const op = await prisma.apiOperation.findUnique({ where: { id: opId }, include: { spec: true } });
  if (!op) throw new NotFoundError('Operation');
  await assertEditItem('api_spec', op.specId, user);
  (await import('./lock.js')).assertEditable(op.spec as any, 'This API');
  const u: any = {};
  if (data.method) u.method = String(data.method).toUpperCase();
  if (data.path) u.path = checkOpPath(data.path);
  for (const k of ['summary', 'requestSchema', 'responseSchema']) if (data[k] !== undefined) u[k] = data[k];
  const r = await prisma.apiOperation.update({ where: { id: opId }, data: u, include: { flow: true } });
  await prisma.apiSpec.update({ where: { id: op.specId }, data: { status: 'DRAFT' } });
  await log(op.spec, user, 'operation.update', { operation: `${r.method} ${r.path}`, operationId: opId, changed: Object.keys(u) });
  return fmtOp(r);
}

export async function removeOperation(opId: string, user: AuthUser) {
  const op = await prisma.apiOperation.findUnique({ where: { id: opId }, include: { spec: true } });
  if (!op) throw new NotFoundError('Operation');
  await assertEditItem('api_spec', op.specId, user);
  (await import('./lock.js')).assertEditable(op.spec as any, 'This API');
  await assertNotCalled(op.spec.projectId, 'flow', op.flowId, 'delete');
  const decisionsRemoved = await deleteWithRecords({ flowId: [op.flowId] }, prisma.flow.delete({ where: { id: op.flowId } }));
  invalidateArtifacts();
  await log(op.spec, user, 'operation.delete', { operation: `${op.method} ${op.path}`, operationId: opId, decisionsRemoved });
}

/** Publish: every operation flow gets a published version; the spec becomes live. */
/** approved: carried out for a request that somebody just approved, so the rights of whoever it is done for are not asked again. */
export async function publish(specId: string, user: AuthUser, message?: string, o: { approved?: boolean } = {}) {
  const s = await prisma.apiSpec.findUnique({ where: { id: specId }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: { include: { flow: true } } } });
  if (!s) throw new NotFoundError('API Spec');
  if (!o.approved) await (await import('../platform/teams.js')).assertPublisher('api_spec', specId, s.projectId, user);
  if (!s.operations.length) throw new ValidationError('Add at least one operation before publishing');
  const { assertPublishable } = await import('./governance.service.js');
  await assertPublishable(s.projectId, 'api_spec', s.id, user);
  // the approved spec changes (schemas, addresses, limits) go live now; a breaking change to a live version is refused
  await (await import('./apiops.service.js')).applyDraft(specId, user);
  for (const op of s.operations) {
    const f = op.flow;
    const last = await prisma.flowVersion.findFirst({ where: { flowId: f.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });
    if (last && JSON.stringify(last.graph) === JSON.stringify(f.graph)) continue;
    const v = f.version + 1;
    await prisma.$transaction([
      prisma.flowVersion.create({ data: { flowId: f.id, version: v, graph: f.graph as any, status: 'PUBLISHED', message } }),
      prisma.flow.update({ where: { id: f.id }, data: { version: v, status: 'PUBLISHED' } }),
    ]);
  }
  invalidateArtifacts();
  await log(s, user, 'api.publish', { revision: s.revision + 1, ...(message ? { message } : {}) });
  return fmt(await prisma.apiSpec.update({ where: { id: specId }, data: { status: 'PUBLISHED', revision: s.revision + 1, reviewState: 'NONE' }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: { include: { flow: true } } } }));
}

/** Try an operation against its draft flow — used by the Studio "Try it" panel. Who may not view the flow gets what a caller gets:
 *  the answer of the published version (of the draft while there is none), without the steps. */
export async function tryOperation(opId: string, req: { params?: any; query?: any; body?: any; headers?: any }, user: AuthUser) {
  const op = await prisma.apiOperation.findUnique({ where: { id: opId }, include: { spec: true } });
  if (!op) throw new NotFoundError('Operation');
  const sees = (await (await import('./view.js')).mayViewIds('flow', [op.flowId], user))(op.flowId);
  // the body as a caller's would arrive
  const fit = fitterOf(op.spec.projectId, op.requestSchema, (op.spec as any).components); const fitted = fit && await fit(req.body, req.params || {});
  if (fitted && 'problems' in fitted) return { status: 400, body: notInShape(fitted.problems), ms: 0 };
  const published = !sees && !!(await prisma.flowVersion.findFirst({ where: { flowId: op.flowId, status: 'PUBLISHED' }, select: { id: true } }));
  await (await import('../platform/reach-out.js')).mayRunTests('operation', op.id, op.spec.projectId, user, published);
  const r = await runArtifact(op.spec.projectId, op.flowId, { params: req.params || {}, query: req.query || {}, body: (fitted ? fitted.body : req.body) ?? {}, headers: req.headers || {} },
    { draft: !published, userId: user.userId, record: { targetType: 'test', operationId: op.id, forceTrace: true } });
  const error = sees ? r.error : r.callerText ?? r.error;
  const resp = r.output?.__apiResponse ? r.output : { status: error ? 500 : 200, body: error ? { error } : r.output };
  return { status: resp.status, body: resp.body, ms: r.ms, ...(sees ? { trace: r.trace } : { published }), executionId: r.executionId, error };
}

// a gateway operation keeps one schema per product: OpenAPI shows them as oneOf, one per product
const byProduct = (s: any) => s?.['x-products'] ? { oneOf: Object.entries(s['x-products']).map(([k, v]: any) => ({ ...v, 'x-product': k })), description: 'The fields of the product named in the path' } : s;

export async function openapi(specId: string, origin?: string, user?: AuthUser) {
  const s = await prisma.apiSpec.findUnique({ where: { id: specId }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: true } });
  if (!s) throw new NotFoundError('API Spec');
  if (user) await assertProjectAccess(s.projectId, user);
  const paths: any = {};
  for (const op of s.operations) {
    const p = op.path.replace(/:(\w+)/g, '{$1}');
    const params = [...p.matchAll(/\{(\w+)\}/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    paths[p] = paths[p] || {};
    paths[p][op.method.toLowerCase()] = {
      summary: op.summary || `${op.method} ${op.path}`, operationId: op.id, parameters: params,
      ...(op.requestSchema && op.method !== 'GET' ? { requestBody: { required: true, ...(takesBoth(op.requestSchema) && { description: BOTH_SAID }), content: { 'application/json': { schema: byProduct(op.requestSchema) } } } } : {}),
      responses: { 200: { description: 'OK', content: { 'application/json': { schema: op.responseSchema || { type: 'object' } } } }, 400: { description: 'Invalid request' }, 401: { description: 'Missing or invalid API key' }, 403: { description: 'Key may not call this API' }, 409: { description: OUT_OF_DAYS }, 422: { description: NO_DAY }, 429: { description: 'Too many requests' }, 500: { description: NO_DECISION } },
    };
  }
  const post = s.operations.find(o => o.method === 'POST');
  const pub = post ? { [apiPath('', s.basePath, s.version).replace(/^\/\/v\d+/, '')]: { post: { ...paths[post.path.replace(/:(\w+)/g, '{$1}')]?.post, parameters: [] } } } : {};
  return { openapi: '3.0.3', info: { title: s.name, version: `v${s.version}.${s.revision}`, description: s.description || '' },
    servers: [{ url: `${publicOrigin(origin)}/${s.project?.workspace?.slug}/v${s.version}` }], components: { securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' } } }, security: [{ apiKey: [] }], paths: pub };
}
