// Decision gateway: one common REST API for every product in a project.
//   POST /{tenant}/v1/decisions   (product in the body; published under the name "decisions")
//   API input → Route (a Condition: one branch per product, prefilled; users add their own, e.g. channel + card type)
//   → Check request → Enrich (database lookup, skipped until set up) → Product decision → Write back (skipped until set up)
//   → Decision log → API response; Otherwise → 400 unknown product
// The routing table is data: every topic marked settings.gateway.enabled is a product of the gateway, keyed by the
// slug of its product name (or topic name). A product may add rules before / after its decision
// (settings.gateway.before / after: rule slugs) without copying the flow. The answer is one envelope for every product.
import { publicOrigin } from '../utils/public-url.js';
import { forAjv, fieldErrors } from '../utils/jsonschema.js';
import { validatorFor } from '../utils/ajv.js';
import { prisma } from '../config/database.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { keepChoice } from '../utils/body-shape.js';
import { assertEdit } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';
import * as specs from '../services/apispecs.service.js';
import { invalidateArtifacts } from './runner.js';
import { asApproved, keptOf, type ProductContent } from './product-live.js';

export const GATEWAY_OP = '/{product}';

export const productSlug = (t: { product?: string | null; name: string }) => generateSlug(t.product || t.name) || 'product';

export const ENVELOPE = {
  type: 'object', title: 'Decision',
  properties: {
    product: { type: 'string', description: 'The product that decided' },
    release: { type: 'object', nullable: true, properties: { id: { type: 'string' }, name: { type: 'string' } }, description: "The release that answered (null when no release is live: the latest published version of each rule answered)" },
    releaseScope: { type: 'string', enum: ['product', 'environment'], nullable: true, description: 'product: the release pinned for this product; environment: no product pin, the environment-wide release answered' },
    outcome: { description: 'Final outcome' },
    reasons: { type: 'array', items: { type: 'string' }, description: 'Every reason code raised, in the order raised' },
    outputs: { type: 'object', additionalProperties: true, description: 'Everything the product answered' },
    traceId: { type: 'string', description: 'Request id, also in the X-Request-Id header' },
  },
  required: ['product', 'outcome', 'reasons', 'outputs', 'traceId'],
};

const reviewRequired = async (projectId: string) => (await import('../services/governance.service.js')).reviewRequired(projectId);
type Route = { product: string; topicId: string; name: string; requestSchema?: any; before: string[]; after: string[] };
/** The products by their address. One that was renamed also answers at the addresses it had before: get() finds it there, a list names each
 *  product once. While approval is required an old address stays with its product, whatever another one is called later. */
class Routes extends Map<string, Route> {
  old = new Map<string, Route>();
  constructor(private approval: boolean) { super(); }
  get(key: string) { return this.approval ? this.old.get(key) ?? super.get(key) : super.get(key) ?? this.old.get(key); }
}
let table: { at: number; projectId: string; map: Routes }[] = [];
export function invalidateGateway() { table = []; }

/** The routing table of a project: product slug → topic. */
export async function routes(projectId: string): Promise<Routes> {
  const hit = table.find(x => x.projectId === projectId && Date.now() - x.at < 10_000);
  if (hit) return hit.map;
  const ts = await prisma.topic.findMany({ where: { projectId, deletedAt: null }, orderBy: { createdAt: 'asc' } });
  const approval = await reviewRequired(projectId); const map = new Routes(approval); const waiting: [string, Route][] = [];
  for (const row of ts) {
    const g = (row.settings as any)?.gateway;
    if (!g?.enabled) continue;
    // a new name moves the address when it is approved, not while it waits
    const kept = approval ? keptOf(row) : null; const t = kept ? asApproved(row, kept) : row;
    const slug = productSlug(t); const r: Route = { product: slug, topicId: t.id, name: t.product || t.name, requestSchema: g.requestSchema, before: g.before || [], after: g.after || [] };
    if (!map.has(slug)) map.set(slug, r);
    for (const a of (g.aliases || []) as string[]) if (a !== slug && !map.old.has(a)) map.old.set(a, r);
    // renamed before the approved address was noted: callers may use the new name already, so it answers too, unless another product has it
    if (kept && !(g.aliases || []).includes(slug) && productSlug(row) !== slug) waiting.push([productSlug(row), r]);
  }
  for (const [name, r] of waiting) if (!map.has(name) && !map.old.has(name)) map.old.set(name, r);
  table = [...table.filter(x => x.projectId !== projectId), { at: Date.now(), projectId, map }];
  return map;
}

type Named = { name: string; product?: string | null };
/** The settings of a product that gets another name: the address callers use now (the approved one) is kept with it, so it goes on answering
 *  after the new name is approved. null = nothing to keep (not behind the gateway, not live, the address stays as it is). */
export function keepAddress(settings: any, kept: ProductContent | null, next: Named): any | null {
  const g = settings?.gateway; const now = kept && productSlug(kept);
  if (!g?.enabled || !now || now === productSlug(next) || (g.aliases || []).includes(now)) return null;
  return { ...settings, gateway: { ...g, aliases: [...(g.aliases || []), now] } };
}
/** Just before a new name is approved: the address in use is kept for a product that was renamed before addresses were noted. */
export async function noteAddress(topicId: string) {
  const t = await prisma.topic.findUnique({ where: { id: topicId } }); const settings = t && keepAddress(t.settings, keptOf(t), t);
  if (settings) await prisma.topic.update({ where: { id: topicId }, data: { settings } });
}
/** An address that callers still use for a renamed product is not given to another one. */
export async function assertAddressFree(projectId: string, topicId: string, slug: string) {
  if (!(await reviewRequired(projectId))) return;
  invalidateGateway(); const r = (await routes(projectId)).old.get(slug);
  if (r && r.topicId !== topicId) throw new AppError('IN_USE', `The address "${slug}" of the decision gateway belongs to ${r.name}, which had this name before, and its callers may still use it: pick another name`, 409);
}
/** The branch of the Route step for a product asked for by another of its addresses: after a new name is approved, the branch the gateway
 *  has for the product still names the old one. */
export async function branchFor(projectId: string, branches: any[], input: any): Promise<any | undefined> {
  const map = await routes(projectId); const r = map.get(String(input?.params?.product ?? input?.body?.product ?? ''));
  return r && branches.find(b => b?.auto && b.product && map.get(String(b.product))?.topicId === r.topicId);
}

const bad = (status: number, code: string, message: string, extra: any = {}) => ({ __apiResponse: true, status, body: { error: { code, message, ...extra } } });

/** Route by product: the product comes from the path ({product}) or the body field "product". */
export async function route(projectId: string | undefined, input: any) {
  if (!projectId) throw new Error('Route by product needs a project');
  const asked = String(input?.params?.product ?? input?.body?.product ?? '').trim().toLowerCase();
  const map = await routes(projectId);
  const r = map.get(asked);
  if (!r) return { stop: bad(400, 'UNKNOWN_PRODUCT', asked ? `No product '${asked}' on this gateway` : 'Name the product in the path', { products: [...map.keys()] }) };
  return { route: r };
}

/** Check the request against the routed product's request schema (the product's part of the gateway's API spec). */
export function check(r: Route | undefined, body: any, branch?: string) {
  if (!r?.requestSchema) return null;
  const v = validatorFor(forAjv(r.requestSchema, {}));
  if (v(body ?? {})) return null;
  const details = fieldErrors(v.errors);
  return bad(400, 'INVALID_REQUEST', `The request was routed to ${r.name}${branch ? ` (${branch})` : ''}: ${details.length} field error${details.length === 1 ? '' : 's'}`,
    { product: r.product, routedBy: branch ?? null, details });
}

export function envelope(ctx: any) {
  const d = ctx.decision || {};
  return {
    product: ctx.route?.product ?? null, release: ctx.release ? { id: ctx.release.id, name: ctx.release.name } : null, releaseScope: ctx.release ? ctx.release.scope ?? 'product' : null, outcome: d.outcome ?? null,
    reasons: Array.isArray(d.reasons) ? d.reasons : [], outputs: d, traceId: ctx.input?.headers?.['x-request-id'] ?? null,
  };
}

const productCond = (slug: string) => `input.params.product === ${JSON.stringify(slug)} || input.body.product === ${JSON.stringify(slug)}`;
export const productBranch = (slug: string, name: string) => ({ id: `p-${slug}`, label: `Product is ${name}`, condition: productCond(slug), product: slug, auto: true });

export const gatewayGraph = (name: string, basePath: string) => ({
  nodes: [
    { id: 'in', type: 'apiInput', position: { x: 40, y: 80 }, data: { label: `POST ${GATEWAY_OP}`, api: name, basePath: `/${basePath}` } },
    { id: 'route', type: 'condition', position: { x: 300, y: 80 }, data: { label: 'Route', gateway: true, branches: [] } },
    { id: 'check', type: 'validate', position: { x: 720, y: 80 }, data: { label: 'Check request' } },
    { id: 'enrich', type: 'dblookup', position: { x: 980, y: 80 }, data: { label: 'Enrich', optional: true, outputAs: 'enriched' } },
    { id: 'decide', type: 'topicCall', position: { x: 1240, y: 80 }, data: { label: 'Product decision', routed: true, outputAs: 'decision', merge: 'enriched', subtitle: 'routed product' } },
    { id: 'writeback', type: 'dbwrite', position: { x: 1500, y: 80 }, data: { label: 'Write back', optional: true } },
    { id: 'log', type: 'decisionLog', position: { x: 1760, y: 80 }, data: { label: 'Decision log' } },
    { id: 'out', type: 'apiResponse', position: { x: 2020, y: 80 }, data: { label: 'Decision', status: 200, from: 'envelope', envelope: true } },
    { id: 'unknown', type: 'apiResponse', position: { x: 720, y: 300 }, data: { label: 'Unknown product', status: 400, from: 'unknownProduct' } },
  ],
  edges: [
    ...[['in', 'route'], ['check', 'enrich'], ['enrich', 'decide'], ['decide', 'writeback'], ['writeback', 'log'], ['log', 'out']].map(([s, t]) => ({ id: `${s}-${t}`, source: s, target: t, sourceHandle: 'r', targetHandle: 'l' })),
    { id: 'route-else', source: 'route', target: 'unknown', sourceHandle: 'else', targetHandle: 'l' },
  ],
});

async function findGateway(projectId: string) {
  const ops = await prisma.apiOperation.findMany({ where: { spec: { projectId } }, include: { flow: true, spec: true }, orderBy: { spec: { version: 'desc' } } });
  return ops.find((o: any) => ((o.flow?.graph as any)?.nodes || []).some((n: any) => n.type === 'routeProduct' || (n.type === 'condition' && n.data?.gateway)));
}

/** Add a topic to the project's decision gateway (creating the gateway the first time) and publish it. */
export async function addToGateway(topicId: string, body: { requestSchema?: any; before?: string[]; after?: string[]; publish?: boolean }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } });
  if (!t) throw new NotFoundError('Product');
  await assertEdit(t.projectId, user, 'integration');
  const { schemasFor } = await import('./topic-api.js');
  const { requestSchema } = await schemasFor(t);
  const prev = (t.settings as any)?.gateway || {}; const kept = (await reviewRequired(t.projectId)) ? keptOf(t) : null; const at = productSlug(kept ?? t);
  await assertAddressFree(t.projectId, t.id, at); await assertAddressFree(t.projectId, t.id, productSlug(t));
  const settings = { ...((t.settings as any) || {}), gateway: { ...prev, enabled: true, requestSchema, ...(body.before ? { before: body.before } : {}), ...(body.after ? { after: body.after } : {}) } };
  await prisma.topic.update({ where: { id: t.id }, data: { settings: (keepAddress(settings, kept, t) ?? settings) as any } });
  invalidateGateway();

  let op = await findGateway(t.projectId);
  if (!op) {
    const proj = (await prisma.project.findUnique({ where: { id: t.projectId } }))!; const ws = proj.workspaceId;
    // the address is tenant-wide: the first project gets POST /{tenant}/v1/decisions, the next ones …/decisions/<project>-decide
    const slug = String((proj as any).slug || proj.name || 'project').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'project';
    const taken = async (x: string) => !!(await prisma.apiSpec.findFirst({ where: { basePath: x, version: 1, workspaceId: ws } }));
    let bp = 'decisions'; let n = 1;
    if (await taken(bp)) bp = `${slug}-decide`;
    while (await taken(bp)) bp = `${slug}-decide-${++n}`;
    const s = await specs.create({ projectId: t.projectId, name: 'Decision gateway', basePath: bp, version: 1, description: 'One API for every product: name the product in the body, send its fields, get one decision envelope back.' }, user);
    const o = await specs.addOperation(s.id, { method: 'POST', path: GATEWAY_OP, summary: 'Decide for a product' }, user);
    await prisma.flow.update({ where: { id: o.flowId }, data: { graph: gatewayGraph('Decision gateway', bp) as any, name: 'Decision gateway', kind: 'API' } });
    op = (await findGateway(t.projectId))!;
  }
  await refreshSchemas(t.projectId, op.id);
  invalidateArtifacts();
  let published = op.spec.status === 'PUBLISHED'; let publishError: string | undefined;
  if (!published && body.publish !== false) {
    try { await specs.publish(op.specId, user, 'Decision gateway'); published = true; } catch (e: any) { publishError = e?.message || String(e); }
  }
  const { invalidateRoutes } = await import('../routes/gateway.routes.js');
  invalidateRoutes();
  const spec = await specs.get(op.specId, user);
  const product = at;
  return { gateway: true, spec, operationId: op.id, product, published, publishError, products: [...(await routes(t.projectId)).keys()],
    apiUrl: `${publicOrigin()}${spec.url}`, legacyApiUrl: `${publicOrigin()}${spec.legacyUrl}/${product}`, openapiUrl: `/platform/specs/${op.specId}/openapi.json` };
}

/** Request: per product schemas (OpenAPI shows them as oneOf; the Check request step applies the routed one). */
async function refreshSchemas(projectId: string, opId: string) {
  const map = await routes(projectId);
  const byProduct: any = {};
  for (const r of map.values()) byProduct[r.product] = { ...(r.requestSchema || { type: 'object' }), title: r.name };
  const n = map.size;
  const was = await prisma.apiOperation.findUnique({ where: { id: opId }, select: { requestSchema: true } });
  await prisma.apiOperation.update({ where: { id: opId }, data: {
    requestSchema: keepChoice({ type: 'object', additionalProperties: true, 'x-products': byProduct }, was?.requestSchema) as any,
    responseSchema: ENVELOPE as any,
  } });
  const op = await prisma.apiOperation.findUnique({ where: { id: opId }, include: { flow: true } });
  const g: any = op?.flow?.graph;
  if (g?.nodes) {
    // the Route condition keeps the user's own branches and gets one branch per product that has none yet
    const node = g.nodes.find((x: any) => x.type === 'condition' && x.data?.gateway);
    if (node) {
      const bs: any[] = node.data.branches || [];
      const have = new Set(bs.filter(b => b.auto).map(b => b.product));
      const add = [...map.values()].filter(r => !have.has(r.product)).map(r => productBranch(r.product, r.name));
      node.data = { ...node.data, branches: [...bs, ...add] };
      const target = 'check';
      for (const b of add) g.edges.push({ id: `route-${b.id}`, source: node.id, target, sourceHandle: b.id, targetHandle: 'l' });
    }
    await prisma.flow.update({ where: { id: op!.flowId }, data: { graph: g } });
  }
}
