// APIs as groups of operations, with a field-level spec per operation.
// An API (api_specs) is named and versioned, owned by a team, with shared schemas (components). Each operation has a
// public resource path under /{tenant}/v{n} (POST /decisions/new-acquisition, POST /scores/application-score), a target
// (product, flow, scorecard or rule), request/response schemas, examples, errors, a rate limit and a deprecated flag.
// Schema and address changes are a draft (api_specs.draft) until the API is published after approval; a breaking change
// to a live API is refused and needs a new version. Published snapshots are kept (api_specs.history) for the diff.
import YAML from 'yaml';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEditItem, assertProjectAccess } from './_access.js';
import type { AuthUser } from '../middleware/auth.js';
import { publicOrigin, isCuid } from '../utils/public-url.js';
import { diff, flatten, forAjv, to31, type Change } from '../utils/jsonschema.js';
import { apiAjv } from '../utils/ajv.js';
import { BOTH_SAID, takesBoth } from '../utils/body-shape.js';
import { invalidateArtifacts } from '../platform/runner.js';

type OpDraft = { requestSchema?: any; responseSchema?: any; meta?: { publicPath?: string; summary?: string; rateLimitPerMin?: number | null; deprecated?: boolean; examples?: any; errors?: any; environment?: string | null; releaseId?: string | null } };
type Draft = { components?: any; ops?: Record<string, OpDraft>; products?: Record<string, any>; savedAt?: string; savedBy?: string };

const META = ['publicPath', 'summary', 'rateLimitPerMin', 'deprecated', 'examples', 'errors', 'environment', 'releaseId'] as const;
const PUB_SEG = /^(?:[a-z0-9]+(?:-[a-z0-9]+)*|\{[a-zA-Z_][a-zA-Z0-9_]*\})$/;
const RESERVED_TOP = new Set(['openapi.json', 'openapi.yaml', 'apis']);

export function checkPublicPath(p: string) {
  const x = ('/' + String(p || '').trim()).replace(/\/+/g, '/').replace(/\/$/, '');
  const segs = x.slice(1).split('/');
  if (!x || x === '/' || !segs.every(s => PUB_SEG.test(s))) throw new ValidationError(`Path '${x}' may use only lowercase words with dashes and {parameters}, e.g. /decisions/new-acquisition`);
  if (RESERVED_TOP.has(segs[0])) throw new ValidationError(`Path '${x}' is reserved`);
  if (segs.some(s => isCuid(s))) throw new ValidationError('A path word may not look like a decision id');
  return x;
}

async function load(specId: string) {
  const s = await prisma.apiSpec.findUnique({ where: { id: specId }, include: { project: { select: { workspace: { select: { slug: true } } } }, operations: { include: { flow: true }, orderBy: { createdAt: 'asc' } } } });
  if (!s) throw new NotFoundError('API');
  return s;
}

async function productsOf(projectId: string) {
  const { routes } = await import('../platform/gateway-flow.js');
  const out: Record<string, { name: string; topicId: string; schema: any }> = {};
  for (const r of (await routes(projectId)).values()) out[r.product] = { name: r.name, topicId: r.topicId, schema: r.requestSchema || { type: 'object' } };
  return out;
}
const isGateway = (o: any) => ((o.flow?.graph as any)?.nodes || []).some((n: any) => n.type === 'condition' && n.data?.gateway);
const targetOf = (o: any) => {
  if (o.targetType) return { type: o.targetType, id: o.targetId };
  const nodes: any[] = (o.flow?.graph as any)?.nodes || [];
  if (isGateway(o)) return { type: 'gateway', id: null };
  const tc = nodes.find(n => n.type === 'topicCall' && n.data?.topicId); if (tc) return { type: 'product', id: tc.data.topicId };
  return { type: 'flow', id: o.flowId };
};

/** The API with its operations, live and draft schemas, the diff and whether it is breaking. */
export async function view(specId: string, user: AuthUser) {
  const s = await load(specId);
  await assertProjectAccess(s.projectId, user);
  const draft = (s.draft as Draft) || null;
  const gw = s.operations.some(isGateway);
  const products = gw ? await productsOf(s.projectId) : {};
  const topics = await prisma.topic.findMany({ where: { id: { in: s.operations.map(o => targetOf(o).id).filter(Boolean) as string[] } }, select: { id: true, name: true, product: true } });
  const ruleNames = new Map((await prisma.rule.findMany({ where: { id: { in: s.operations.filter(o => ['rule', 'scorecard'].includes(String((o as any).targetType))).map(o => String((o as any).targetId)) } }, select: { id: true, name: true } })).map(r => [r.id, r.name]));
  const ops = s.operations.map(o => {
    const d = draft?.ops?.[o.id];
    const t = targetOf(o); const tp = topics.find(x => x.id === t.id);
    return { id: o.id, method: o.method, path: o.path, publicPath: o.publicPath, summary: o.summary, flowId: o.flowId, flowStatus: o.flow?.status?.toLowerCase(),
      target: { ...t, name: t.type === 'gateway' ? 'Decision gateway (product in the body)' : tp ? (tp.product || tp.name) : ruleNames.get(String(t.id)) || o.flow?.name },
      rateLimitPerMin: o.rateLimitPerMin, deprecated: o.deprecated, examples: o.examples, errors: o.errors, environment: (o as any).environment ?? null, releaseId: (o as any).releaseId ?? null,
      live: { requestSchema: o.requestSchema, responseSchema: o.responseSchema },
      draft: d ? { requestSchema: d.requestSchema ?? o.requestSchema, responseSchema: d.responseSchema ?? o.responseSchema, meta: d.meta || {} } : null };
  });
  const changes = draft ? changesOf(s, draft, products) : [];
  const older = await prisma.apiSpec.findMany({ where: { workspaceId: s.workspaceId, basePath: s.basePath, NOT: { id: s.id } }, select: { id: true, version: true, status: true, sunsetAt: true, projectId: true }, orderBy: { version: 'asc' } });
  return { id: s.id, projectId: s.projectId, name: s.name, description: s.description, ownerTeam: s.ownerTeam, version: s.version, basePath: s.basePath, status: s.status.toLowerCase(), revision: s.revision,
    reviewState: s.reviewState, sunsetAt: s.sunsetAt, tenant: s.project.workspace.slug, components: s.components || {}, draftComponents: draft?.components ?? null,
    products: Object.fromEntries(Object.entries(products).map(([k, v]) => [k, { ...v, draft: draft?.products?.[k] ?? null }])),
    operations: ops, draft: draft ? { savedAt: draft.savedAt, savedBy: draft.savedBy } : null, changes, breaking: changes.some(c => c.breaking),
    otherVersions: older, history: ((s.history as any[]) || []).map(h => ({ revision: h.revision, at: h.at, by: h.by, changes: h.changes || [] })).reverse() };
}

function changesOf(s: any, draft: Draft, products: Record<string, any>): Change[] {
  const out: Change[] = [];
  const comps0 = s.components || {}; const comps1 = draft.components ?? comps0;
  for (const o of s.operations) {
    const d = draft.ops?.[o.id]; if (!d) continue;
    out.push(...diff(`${o.method} ${o.publicPath || o.path}`, { request: o.requestSchema, response: o.responseSchema, components: comps0 },
      { request: d.requestSchema ?? o.requestSchema, response: d.responseSchema ?? o.responseSchema, components: comps1 }));
    if (d.meta?.publicPath && !o.publicPath) out.push({ side: 'request', op: `${o.method} ${d.meta.publicPath}`, path: '(operation)', change: 'new operation', breaking: false });
    if (d.meta?.publicPath && d.meta.publicPath !== o.publicPath && o.publicPath) out.push({ side: 'request', op: `${o.method} ${o.publicPath}`, path: '(address)', change: `address → ${d.meta.publicPath}`, breaking: true });
  }
  for (const [k, v] of Object.entries(draft.products || {})) out.push(...diff(`product ${k}`, { request: products[k]?.schema, components: comps0 }, { request: v, components: comps1 }));
  return out;
}

function compiles(schema: any, components: any, where: string) {
  try { apiAjv.compile(forAjv(schema, components)); } catch (e: any) { throw new ValidationError(`${where}: ${e?.message || 'not a valid JSON Schema'}`); }
}

const log = async (s: { id: string; projectId: string; name: string }, user: AuthUser, action: string, meta: any = {}) =>
  (await import('./governance.service.js')).audit(s.projectId, user, action, 'api_spec', s.id, { name: s.name, ...meta });

/** Save the draft (schemas, components, operation details, gateway product contracts). */
export async function saveDraft(specId: string, body: Draft, user: AuthUser) {
  const s = await load(specId);
  await assertEditItem('api_spec', specId, user); (await import('./lock.js')).assertEditable(s as any, 'This API');
  const prev: Draft = (s.draft as Draft) || {};
  const next: Draft = { components: body.components ?? prev.components, ops: { ...(prev.ops || {}) }, products: { ...(prev.products || {}), ...(body.products || {}) } };
  const comps = next.components ?? s.components ?? {};
  for (const [name, sc] of Object.entries(comps || {})) compiles(sc, comps, `Shared schema ${name}`);
  for (const [opId, d] of Object.entries(body.ops || {})) {
    const o = s.operations.find(x => x.id === opId); if (!o) throw new ValidationError('Unknown operation');
    const m: any = { ...(prev.ops?.[opId]?.meta || {}), ...(d.meta || {}) };
    if (m.publicPath !== undefined && m.publicPath !== null) {
      m.publicPath = checkPublicPath(m.publicPath);
      const clash = await prisma.apiOperation.findFirst({ where: { publicPath: m.publicPath, method: o.method, NOT: { id: o.id }, spec: { workspaceId: s.workspaceId, version: s.version } } });
      if (clash) throw new ValidationError(`${o.method} /v${s.version}${m.publicPath} is already used by another operation`);
    }
    if (m.environment) {
      const w = await prisma.workspace.findUnique({ where: { id: s.workspaceId }, select: { settings: true } });
      const st: any = w?.settings || {}; const path: any[] = st.promotionPathByProject?.[s.projectId] || st.promotionPath || [];
      const envs = await prisma.environment.findMany({ where: { projectId: s.projectId }, select: { name: true, slug: true } });
      const ok = [...path.map((x: any) => String(x.name || x)), ...envs.flatMap(e => [e.name, e.slug])].some(n => n.toLowerCase() === String(m.environment).toLowerCase());
      if (!ok) throw new ValidationError(`Environment '${m.environment}' is not a stage of the promotion path`);
    }
    if (m.releaseId && !(await prisma.release.findFirst({ where: { id: m.releaseId, projectId: s.projectId, status: 'PUBLISHED' } }))) throw new ValidationError('Pick an approved release of this project');
    if (m.rateLimitPerMin !== undefined && m.rateLimitPerMin !== null && !(Number.isInteger(m.rateLimitPerMin) && m.rateLimitPerMin > 0)) throw new ValidationError('Rate limit: a whole number of calls a minute');
    if (d.requestSchema) compiles(d.requestSchema, comps, `${o.method} request`);
    if (d.responseSchema) compiles(d.responseSchema, comps, `${o.method} response`);
    next.ops![opId] = { ...(prev.ops?.[opId] || {}), ...(d.requestSchema !== undefined ? { requestSchema: d.requestSchema } : {}), ...(d.responseSchema !== undefined ? { responseSchema: d.responseSchema } : {}), meta: m };
  }
  for (const [k, sc] of Object.entries(body.products || {})) compiles(sc, comps, `Product ${k}`);
  next.savedAt = new Date().toISOString(); next.savedBy = user.email || user.userId;
  await prisma.apiSpec.update({ where: { id: specId }, data: { draft: next as any, ...(s.reviewState === 'APPROVED' ? { reviewState: 'NONE' } : {}) } });
  await log(s, user, 'api.draft', { operations: Object.keys(body.ops || {}).map(k => { const o = s.operations.find(x => x.id === k)!; return `${o.method} ${o.publicPath || o.path}`; }) });
  return view(specId, user);
}

export async function discardDraft(specId: string, user: AuthUser) {
  const s = await load(specId); await assertEditItem('api_spec', specId, user); (await import('./lock.js')).assertEditable(s as any, 'This API');
  await prisma.apiSpec.update({ where: { id: specId }, data: { draft: null as any } });
  await log(s, user, 'api.draft_discard');
  return view(specId, user);
}

/** API details (not part of the approved spec): owner team, description. */
export async function saveDetails(specId: string, body: any, user: AuthUser) {
  const s = await load(specId); await assertEditItem('api_spec', specId, user);
  await prisma.apiSpec.update({ where: { id: specId }, data: { ...(body.ownerTeam !== undefined ? { ownerTeam: String(body.ownerTeam || '') || null } : {}), ...(body.description !== undefined ? { description: String(body.description || '') } : {}) } });
  await log(s, user, 'api.update', { changed: ['ownerTeam', 'description'].filter(k => body[k] !== undefined) });
  return view(specId, user);
}

/** Called by publish (after approval): apply the draft; refuse a breaking change to a live API. */
export async function applyDraft(specId: string, user: AuthUser) {
  const s = await load(specId);
  const draft = s.draft as Draft | null;
  const wasLive = s.status === 'PUBLISHED' || s.revision > 1;
  const products = draft?.products && Object.keys(draft.products).length ? await productsOf(s.projectId) : {};
  const changes = draft ? changesOf(s, draft, products) : [];
  const breaking = changes.filter(c => c.breaking);
  if (wasLive && breaking.length) throw new ValidationError(`Breaking change for callers of v${s.version}: ${breaking.slice(0, 5).map(c => `${c.op} ${c.path} ${c.change}`).join('; ')}${breaking.length > 5 ? ` and ${breaking.length - 5} more` : ''}. Make a new version (v${s.version + 1}) for it.`);
  if (draft) {
    for (const [opId, d] of Object.entries(draft.ops || {})) {
      const data: any = {};
      if (d.requestSchema !== undefined) data.requestSchema = d.requestSchema;
      if (d.responseSchema !== undefined) data.responseSchema = d.responseSchema;
      for (const k of META) if (d.meta && k in d.meta) data[k] = (d.meta as any)[k];
      if (Object.keys(data).length) await prisma.apiOperation.update({ where: { id: opId }, data });
    }
    for (const [k, sc] of Object.entries(draft.products || {})) {
      const p = products[k]; if (!p) continue;
      const t = await prisma.topic.findUnique({ where: { id: p.topicId }, select: { settings: true } });
      const st: any = t?.settings || {};
      await prisma.topic.update({ where: { id: p.topicId }, data: { settings: { ...st, gateway: { ...(st.gateway || {}), requestSchema: sc } } as any } });
    }
    if (Object.keys(draft.products || {}).length) (await import('../platform/gateway-flow.js')).invalidateGateway();
  }
  const fresh = await load(specId);
  const comps = draft?.components ?? s.components ?? null;
  const snap = { revision: s.revision, at: new Date().toISOString(), by: user.email || user.userId, components: comps, changes,
    ops: Object.fromEntries(fresh.operations.map(o => [o.id, { method: o.method, publicPath: o.publicPath, requestSchema: o.requestSchema, responseSchema: o.responseSchema }])) };
  await prisma.apiSpec.update({ where: { id: specId }, data: { components: comps as any, draft: null as any, history: [...(((s.history as any[]) || []).slice(-29)), snap] as any } });
  // a new version going live: older live versions of the same API run on for 90 days, marked deprecated
  if (s.version > 1) await prisma.apiSpec.updateMany({ where: { workspaceId: s.workspaceId, basePath: s.basePath, version: { lt: s.version }, sunsetAt: null }, data: { sunsetAt: new Date(Date.now() + 90 * 86_400_000) } });
  invalidateArtifacts();
}

/** First draft of an operation's schemas from its target: the product's test cases and answers, words from the vocabulary. */
export async function generate(specId: string, opId: string, user: AuthUser) {
  const s = await load(specId); await assertEditItem('api_spec', specId, user);
  const o = s.operations.find(x => x.id === opId); if (!o) throw new NotFoundError('Operation');
  const t = targetOf(o);
  const { schemasFor } = await import('../platform/topic-api.js');
  const describe = async (schema: any) => {
    const terms = await prisma.vocabularyTerm.findMany({ where: { projectId: s.projectId }, select: { name: true, description: true } as any }).catch(() => [] as any[]);
    const byName = new Map((terms as any[]).map(x => [String(x.name).toLowerCase(), x.description]));
    const walk = (n: any) => { if (!n || typeof n !== 'object') return; for (const [k, v] of Object.entries<any>(n.properties || {})) { const d = byName.get(k.toLowerCase()) || byName.get(k.split('.').pop()!.toLowerCase()); if (d && !v.description) v.description = d; walk(v); } if (n.items) walk(n.items); };
    walk(schema); return schema;
  };
  if (t.type === 'gateway') {
    const products = await productsOf(s.projectId); const out: Record<string, any> = {};
    for (const [k, p] of Object.entries(products)) { const tp = await prisma.topic.findUnique({ where: { id: p.topicId } }); if (tp) out[k] = await describe(clean((await schemasFor(tp)).requestSchema)); }
    return { products: out };
  }
  if (t.type !== 'product' || !t.id) throw new ValidationError('A draft can be made from a product; edit this one by hand');
  const tp = await prisma.topic.findUnique({ where: { id: t.id } }); if (!tp) throw new NotFoundError('Product');
  const sc = await schemasFor(tp);
  return { requestSchema: await describe(clean(sc.requestSchema)), responseSchema: await describe(clean(sc.responseSchema)) };
}
/** Sample-based hints become real constraints: x-range → minimum/maximum, x-values (few) → enum. */
function clean(s: any): any {
  if (Array.isArray(s)) return s.map(clean);
  if (!s || typeof s !== 'object') return s;
  const o: any = {};
  for (const [k, v] of Object.entries(s)) { if (k === 'x-range' || k === 'x-values') continue; o[k] = clean(v); }
  if (Array.isArray(s['x-values']) && s['x-values'].length <= 12 && s.type === 'string') o.enum = s['x-values'];
  return o;
}

/** Import an OpenAPI document (JSON or YAML) or a JSON Schema: returns schemas to put in the draft. */
export function importDoc(text: string, opPath?: string) {
  let doc: any;
  try { doc = JSON.parse(text); } catch { try { doc = YAML.parse(text); } catch { throw new ValidationError('Not JSON or YAML'); } }
  if (!doc || typeof doc !== 'object') throw new ValidationError('Empty document');
  if (doc.openapi || doc.swagger) {
    const components = doc.components?.schemas || doc.definitions || {};
    const paths = Object.entries<any>(doc.paths || {});
    const pick = paths.find(([p]) => opPath && p.endsWith(opPath)) || paths.find(([, v]) => v.post) || paths[0];
    if (!pick) throw new ValidationError('The document has no paths');
    const op = pick[1].post || pick[1].get || Object.values(pick[1])[0];
    const reqSchema = op?.requestBody?.content?.['application/json']?.schema || (op?.parameters || []).find((x: any) => x.in === 'body')?.schema;
    const ok = op?.responses?.['200'] || op?.responses?.['201'] || op?.responses?.default;
    const resSchema = ok?.content?.['application/json']?.schema || ok?.schema;
    const fix = (x: any) => JSON.parse(JSON.stringify(x ?? null).replace(/#\/definitions\//g, '#/components/schemas/'));
    return { from: `${String(Object.keys(pick[1])[0]).toUpperCase()} ${pick[0]}`, components: fix(components), requestSchema: fix(reqSchema), responseSchema: fix(resSchema) };
  }
  if (doc.type || doc.properties || doc.$schema) return { from: 'JSON Schema', requestSchema: doc, components: doc.$defs ? doc.$defs : undefined };
  throw new ValidationError('Not an OpenAPI document or a JSON Schema');
}

/** Add an operation whose target is a product (its decision) or an existing flow. */
export async function addTargetOperation(specId: string, body: { targetType: string; targetId: string; publicPath: string; method?: string; summary?: string }, user: AuthUser) {
  const s = await load(specId); await assertEditItem('api_spec', specId, user); (await import('./lock.js')).assertEditable(s as any, 'This API');
  const publicPath = checkPublicPath(body.publicPath);
  const method = String(body.method || 'POST').toUpperCase();
  if (await prisma.apiOperation.findFirst({ where: { publicPath, method, spec: { workspaceId: s.workspaceId, version: s.version } } })) throw new ValidationError(`${method} /v${s.version}${publicPath} is already used`);
  const specs = await import('./apispecs.service.js');
  let newOpId = '';
  const internal = `/${publicPath.split('/').filter(x => !x.startsWith('{')).slice(-1)[0] || 'op'}-${Date.now().toString(36)}`;
  if (body.targetType === 'product') {
    const t = await prisma.topic.findFirst({ where: { id: body.targetId, projectId: s.projectId, deletedAt: null } });
    if (!t) throw new ValidationError('Pick a product of this project');
    const { schemasFor } = await import('../platform/topic-api.js');
    const sc = await schemasFor(t);
    const op = await specs.addOperation(specId, { method, path: internal, summary: body.summary || `Decide ${t.product || t.name}`, requestSchema: clean(sc.requestSchema), responseSchema: clean(sc.responseSchema) }, user);
    const graph = { nodes: [
      { id: 'in', type: 'apiInput', position: { x: 40, y: 80 }, data: { label: `${method} ${publicPath}`, api: s.name } },
      { id: 'topic', type: 'topicCall', position: { x: 300, y: 80 }, data: { label: t.product || t.name, topicId: t.id, outputAs: 'decision' } },
      { id: 'out', type: 'apiResponse', position: { x: 560, y: 80 }, data: { label: 'Decision', status: 200, from: 'decision' } }],
      edges: [{ id: 'e1', source: 'in', target: 'topic', sourceHandle: 'r', targetHandle: 'l' }, { id: 'e2', source: 'topic', target: 'out', sourceHandle: 'r', targetHandle: 'l' }] };
    await prisma.flow.update({ where: { id: op.flowId }, data: { graph: graph as any, name: `${t.name} API`, kind: 'API' } });
    await prisma.apiOperation.update({ where: { id: op.id }, data: { targetType: 'product', targetId: t.id } });
    newOpId = op.id;
  } else if (body.targetType === 'flow') {
    const f = await prisma.flow.findFirst({ where: { id: body.targetId, projectId: s.projectId } });
    if (!f) throw new ValidationError('Pick a flow of this project');
    const op = await specs.addOperation(specId, { method, path: internal, summary: body.summary || f.name }, user);
    await prisma.flow.update({ where: { id: op.flowId }, data: { graph: f.graph as any } });
    await prisma.apiOperation.update({ where: { id: op.id }, data: { targetType: 'flow', targetId: f.id } });
    newOpId = op.id;
  } else if (body.targetType === 'rule' || body.targetType === 'scorecard') {
    const r = await prisma.rule.findFirst({ where: { id: body.targetId, projectId: s.projectId } });
    if (!r) throw new ValidationError(`Pick a ${body.targetType} of this project`);
    const ins: any = r.inputSchema && typeof r.inputSchema === 'object' && (r.inputSchema as any).properties ? r.inputSchema : { type: 'object', additionalProperties: true };
    const outs: any = r.outputSchema && typeof r.outputSchema === 'object' && (r.outputSchema as any).properties ? r.outputSchema : { type: 'object' };
    const op = await specs.addOperation(specId, { method, path: internal, summary: body.summary || (body.targetType === 'scorecard' ? `Score ${r.name}` : `Decide ${r.name}`), requestSchema: ins, responseSchema: outs }, user);
    const step = body.targetType === 'scorecard'
      ? { id: 'run', type: 'scorecard', position: { x: 300, y: 80 }, data: { label: r.name, rule: r.slug, outputAs: 'result' } }
      : { id: 'run', type: 'ruleCall', position: { x: 300, y: 80 }, data: { label: r.name, ruleSlug: r.slug, outputAs: 'result' } };
    const graph = { nodes: [
      { id: 'in', type: 'apiInput', position: { x: 40, y: 80 }, data: { label: `${method} ${publicPath}`, api: s.name } }, step,
      { id: 'out', type: 'apiResponse', position: { x: 560, y: 80 }, data: { label: 'Answer', status: 200, from: 'result' } }],
      edges: [{ id: 'e1', source: 'in', target: 'run', sourceHandle: 'r', targetHandle: 'l' }, { id: 'e2', source: 'run', target: 'out', sourceHandle: 'r', targetHandle: 'l' }] };
    await prisma.flow.update({ where: { id: op.flowId }, data: { graph: graph as any, name: `${r.name} API`, kind: 'API' } });
    await prisma.apiOperation.update({ where: { id: op.id }, data: { targetType: body.targetType, targetId: r.id } });
    newOpId = op.id;
  } else throw new ValidationError('Target: a product, flow, rule or scorecard');
  // a new operation is part of the draft: its address answers once the API is published after approval
  const d: Draft = (s.draft as Draft) || {};
  await prisma.apiSpec.update({ where: { id: specId }, data: { status: s.status, draft: { ...d, ops: { ...(d.ops || {}), [newOpId]: { meta: { publicPath } } } } as any } });
  invalidateArtifacts();
  return view(specId, user);
}

/** Move an operation into another API of the same tenant and version (its public address does not change). */
export async function moveOperation(opId: string, toSpecId: string, user: AuthUser) {
  const o = await prisma.apiOperation.findUnique({ where: { id: opId }, include: { spec: true } }); if (!o) throw new NotFoundError('Operation');
  const to = await load(toSpecId);
  await assertEditItem('api_spec', o.specId, user); await assertEditItem('api_spec', toSpecId, user);
  { const { assertEditable } = await import('./lock.js'); assertEditable(o.spec as any, 'This API'); assertEditable(to as any, 'This API'); }
  if (to.workspaceId !== o.spec.workspaceId || to.version !== o.spec.version) throw new ValidationError('Operations move only between APIs of the same version');
  if (to.projectId !== o.spec.projectId) throw new ValidationError('Operations move only within a project');
  let path = o.path; if (to.operations.some(x => x.method === o.method && x.path === path)) path = `${path}-${Date.now().toString(36)}`;
  const publicPath = o.publicPath || (o.spec.basePath === 'decisions' ? '/decisions' : `/decisions/${o.spec.basePath}`);
  await prisma.apiOperation.update({ where: { id: opId }, data: { specId: toSpecId, path, publicPath } });
  // keys that could call the old API keep this operation (a key may name whole APIs or single operations)
  const keys = await prisma.apiKey.findMany({ where: { workspaceId: to.workspaceId, specIds: { has: o.specId } } });
  for (const k of keys) if (!k.specIds.includes(toSpecId)) await prisma.apiKey.update({ where: { id: k.id }, data: { operationIds: [...new Set([...(((k as any).operationIds as string[]) || []), opId])] } as any });
  invalidateArtifacts();
  await log(to, user, 'operation.move', { operation: `${o.method} ${publicPath}`, operationId: opId, from: o.spec.name, to: to.name });
  return view(toSpecId, user);
}

// ---- OpenAPI 3.1
const ERR = { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message'], properties: {
  code: { type: 'string', examples: ['INVALID_REQUEST', 'STEP_FAILED', 'NOT_PUBLISHED'] }, message: { type: 'string' }, requestId: { type: 'string' },
  details: { type: 'array', description: 'What was wrong: the fields of the request, or the steps of the decision', items: { type: 'object', properties: { field: { type: 'string', examples: ['Application.AgeInYear'] }, step: { type: 'string', description: 'STEP_FAILED, NOT_PUBLISHED: the step of the decision', examples: ['Affordability'] }, message: { type: 'string', examples: ['must be number'] } } } } } } } };
const DECISION_READ = { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string', enum: ['SUCCESS', 'FAILED', 'PENDING', 'RUNNING'] }, output: {}, error: { type: 'string' }, durationMs: { type: 'integer' }, requestId: { type: 'string' }, createTime: { type: 'string', format: 'date-time' } } };
/** Fail closed: what a caller gets instead of a decision. */
export const NO_DECISION = 'No decision. STEP_FAILED: a step could not be worked out (details names it); NOT_PUBLISHED: the product has rules nobody published yet; FLOW_ERROR: another part of the API failed. Not kept for Idempotency-Key: the same key may be sent again';
export const NO_DAY = 'No decision. NO_DECISION_DATE: the field the decision date is read from is missing or no date';
export const OUT_OF_DAYS = 'No decision. NOT_IN_FORCE: a rule that was called has not started or has ended';
const errResp = (d: string) => ({ description: d, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });

/** OpenAPI 3.1 for one API, or for every published API of a tenant and version (specIds undefined). */
export async function openapi31(opts: { tenant: string; version: number; specIds?: string[]; onlyPublished?: boolean; origin?: string; title?: string }) {
  const specs = await prisma.apiSpec.findMany({ where: { project: { workspace: { slug: opts.tenant } }, version: opts.version, ...(opts.specIds ? { id: { in: opts.specIds } } : {}), ...(opts.onlyPublished ? { status: 'PUBLISHED' } : {}) },
    include: { operations: { include: { flow: true }, orderBy: { createdAt: 'asc' } } }, orderBy: { name: 'asc' } });
  const origin = publicOrigin(opts.origin || '');
  const schemas: any = { Error: ERR, Decision: DECISION_READ };
  const paths: any = {}; const tags: any[] = [];
  for (const s of specs) {
    tags.push({ name: s.name, description: [s.description || `${s.name} v${s.version}`, s.ownerTeam ? `Owner: ${s.ownerTeam}` : '', s.sunsetAt ? `Deprecated: sunset ${s.sunsetAt.toISOString().slice(0, 10)}` : ''].filter(Boolean).join(' · ') });
    for (const [k, v] of Object.entries<any>((s.components as any) || {})) schemas[k] = to31(v);
    const gw = s.operations.some(isGateway); const products = gw ? await productsOf(s.projectId) : {};
    for (const o of s.operations) {
      if (!o.publicPath) continue;
      const params = [...o.publicPath.matchAll(/\{(\w+)\}/g)].map(m => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
      let req: any = o.requestSchema ? to31(o.requestSchema) : { type: 'object' };
      if (isGateway(o) && Object.keys(products).length) {
        for (const [k, p] of Object.entries(products)) schemas[`Product_${k.replace(/[^A-Za-z0-9_]/g, '_')}`] = { ...to31(p.schema), title: p.name, properties: { product: { type: 'string', const: k }, ...(to31(p.schema).properties || {}) }, required: [...new Set(['product', ...((p.schema as any).required || [])])] };
        req = { oneOf: Object.keys(products).map(k => ({ $ref: `#/components/schemas/Product_${k.replace(/[^A-Za-z0-9_]/g, '_')}` })), discriminator: { propertyName: 'product' } };
      }
      const ex: any = o.examples || {};
      const errs = Object.fromEntries(Object.entries<any>((o.errors as any) || {}).map(([code, d]) => [code, errResp(String(d))]));
      paths[o.publicPath] = { ...(paths[o.publicPath] || {}), [o.method.toLowerCase()]: {
        tags: [s.name], operationId: o.id, summary: o.summary || `${o.method} ${o.publicPath}`, ...(o.deprecated || s.sunsetAt ? { deprecated: true } : {}),
        ...(params.length ? { parameters: params } : {}),
        ...(o.method !== 'GET' ? { requestBody: { required: true, ...(takesBoth(o.requestSchema) && { description: BOTH_SAID }), content: { 'application/json': { schema: req, ...(ex.request !== undefined ? { examples: { default: { value: ex.request } } } : {}) } } } } : {}),
        responses: {
          200: { description: 'The decision', content: { 'application/json': { schema: o.responseSchema ? to31(o.responseSchema) : { type: 'object' }, ...(ex.response !== undefined ? { examples: { default: { value: ex.response } } } : {}) } } },
          400: errResp('The request does not match the schema; details lists each field'), 401: errResp('Missing or invalid API key'), 404: errResp('Not found (or not this key’s tenant)'), 409: errResp(OUT_OF_DAYS), 422: errResp(NO_DAY),
          429: errResp(`Too many requests${o.rateLimitPerMin ? ` (${o.rateLimitPerMin} a minute)` : ''}`), 500: errResp(NO_DECISION), ...errs,
        },
        ...(o.rateLimitPerMin ? { 'x-rate-limit-per-minute': o.rateLimitPerMin } : {}),
      } };
    }
  }
  paths['/decisions/{decisionId}'] = { get: { tags: ['Decisions'], operationId: 'getDecision', summary: 'One past decision', parameters: [{ name: 'decisionId', in: 'path', required: true, schema: { type: 'string' } }],
    responses: { 200: { description: 'The decision', content: { 'application/json': { schema: { $ref: '#/components/schemas/Decision' } } } }, 401: errResp('Missing or invalid API key'), 404: errResp('Not found') } } };
  return { openapi: '3.1.0', info: { title: opts.title || `${opts.tenant} APIs`, version: `v${opts.version}`, license: { name: process.env.XRULES_API_LICENSE || 'Proprietary', identifier: process.env.XRULES_API_LICENSE_ID || 'LicenseRef-Proprietary' } },
    servers: [{ url: `${origin}/${opts.tenant}/v${opts.version}` }], tags: [...tags, { name: 'Decisions', description: 'Past decisions, read back by id' }],
    components: { schemas, securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' } } }, security: [{ apiKey: [] }], paths };
}

export async function specOpenapi(specId: string, user: AuthUser, origin?: string) {
  const s = await load(specId); await assertProjectAccess(s.projectId, user);
  return openapi31({ tenant: s.project.workspace.slug, version: s.version, specIds: [s.id], origin, title: s.name });
}
export const toYaml = (doc: any) => YAML.stringify(doc);
export { flatten };
