// Decision gateway: one common REST API for every product in a project.
//   POST /{tenant}/v1/decisions   (product in the body; published under the name "decisions")
//   API input → Route (a Condition: one branch per product, prefilled; users add their own, e.g. channel + card type)
//   → Check request → Enrich (database lookup, skipped until set up) → Product decision → Write back (skipped until set up)
//   → Decision log → API response; Otherwise → 400 unknown product
// The routing table is data: every topic marked settings.gateway.enabled is a product of the gateway, keyed by the
// slug of its product name (or topic name). A product may add rules before / after its decision
// (settings.gateway.before / after: rule slugs) without copying the flow. The answer is one envelope for every product.
import { publicOrigin } from '../utils/public-url.js';
import Ajv from 'ajv';
import { prisma } from '../config/database.js';
import { NotFoundError } from '../utils/errors.js';
import { generateSlug } from '../utils/slug.js';
import { assertProjectAccess } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';
import * as specs from '../services/apispecs.service.js';
import { invalidateArtifacts } from './runner.js';

export const GATEWAY_OP = '/{product}';
const ajv = new Ajv({ allErrors: true, strict: false });

export const productSlug = (t: { product?: string | null; name: string }) => generateSlug(t.product || t.name) || 'product';

export const ENVELOPE = {
  type: 'object', title: 'Decision',
  properties: {
    product: { type: 'string', description: 'The product that decided' },
    release: { type: 'object', nullable: true, properties: { id: { type: 'string' }, name: { type: 'string' } }, description: "The release that answered (null while it runs drafts)" },
    releaseScope: { type: 'string', enum: ['product', 'environment'], nullable: true, description: 'product: the release pinned for this product; environment: no product pin, the environment-wide release answered' },
    outcome: { description: 'Final decision' },
    reasons: { type: 'array', items: { type: 'string' }, description: 'Every reason code raised, in the order raised' },
    outputs: { type: 'object', additionalProperties: true, description: 'Everything the product answered' },
    traceId: { type: 'string', description: 'Request id, also in the X-Request-Id header' },
  },
  required: ['product', 'outcome', 'reasons', 'outputs', 'traceId'],
};

type Route = { product: string; topicId: string; name: string; requestSchema?: any; before: string[]; after: string[] };
let table: { at: number; projectId: string; map: Map<string, Route> }[] = [];
export function invalidateGateway() { table = []; }

/** The routing table of a project: product slug → topic. */
export async function routes(projectId: string): Promise<Map<string, Route>> {
  const hit = table.find(x => x.projectId === projectId && Date.now() - x.at < 10_000);
  if (hit) return hit.map;
  const ts = await prisma.topic.findMany({ where: { projectId, deletedAt: null }, orderBy: { createdAt: 'asc' } });
  const map = new Map<string, Route>();
  for (const t of ts) {
    const g = (t.settings as any)?.gateway;
    if (!g?.enabled) continue;
    const slug = productSlug(t);
    if (!map.has(slug)) map.set(slug, { product: slug, topicId: t.id, name: t.product || t.name, requestSchema: g.requestSchema, before: g.before || [], after: g.after || [] });
  }
  table = [...table.filter(x => x.projectId !== projectId), { at: Date.now(), projectId, map }];
  return map;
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

const validators = new WeakMap<object, any>();
/** Check the request against the routed product's contract. */
export function check(r: Route | undefined, body: any, branch?: string) {
  if (!r?.requestSchema) return null;
  let v = validators.get(r.requestSchema);
  if (!v) { v = ajv.compile(r.requestSchema); validators.set(r.requestSchema, v); }
  if (v(body ?? {})) return null;
  return bad(400, 'INVALID_REQUEST', `The request was routed to ${r.name}${branch ? ` (${branch})` : ''} and does not have the fields ${r.name} needs`,
    { product: r.product, routedBy: branch ?? null,
      details: (v.errors || []).map((e: any) => ({ field: (e.instancePath || '').replace(/^\//, '').replace(/\//g, '.') || e.params?.missingProperty, message: e.keyword === 'required' ? `${e.params?.missingProperty} is required` : e.message })) });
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
  if (!t) throw new NotFoundError('Topic');
  await assertProjectAccess(t.projectId, user, 'write');
  const { schemasFor } = await import('./topic-api.js');
  const { requestSchema } = await schemasFor(t);
  const prev = (t.settings as any)?.gateway || {};
  await prisma.topic.update({ where: { id: t.id }, data: { settings: { ...((t.settings as any) || {}), gateway: { ...prev, enabled: true, requestSchema, ...(body.before ? { before: body.before } : {}), ...(body.after ? { after: body.after } : {}) } } as any } });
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
  const product = productSlug(t);
  return { gateway: true, spec, operationId: op.id, product, published, publishError, products: [...(await routes(t.projectId)).keys()],
    apiUrl: `${publicOrigin()}${spec.url}`, legacyApiUrl: `${publicOrigin()}${spec.legacyUrl}/${product}`, openapiUrl: `/platform/specs/${op.specId}/openapi.json` };
}

/** Request: per product schemas (OpenAPI shows them as oneOf; the Check request step applies the routed one). */
async function refreshSchemas(projectId: string, opId: string) {
  const map = await routes(projectId);
  const byProduct: any = {};
  for (const r of map.values()) byProduct[r.product] = { ...(r.requestSchema || { type: 'object' }), title: r.name };
  const n = map.size;
  await prisma.apiOperation.update({ where: { id: opId }, data: {
    requestSchema: { type: 'object', additionalProperties: true, 'x-products': byProduct } as any,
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
