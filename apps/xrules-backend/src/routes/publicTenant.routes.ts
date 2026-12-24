// Public API — tenant and version first, nouns only (Google API Design Guide / AIP):
//   POST /{tenant}/v{n}/decisions              the tenant's gateway (the API published with no name; product in the body)
//   POST /{tenant}/v{n}/decisions/{name}       an API the user published under that name and version, else a published rule with that name
//   GET  /{tenant}/v{n}/decisions/{decisionId} one past decision (CUID from the execution record)
//   POST /{tenant}/v{n}/scores/{name}          a scorecard
//   POST /{tenant}/v{n}/predictions/{model}    a published model: { rows: [...] } (?v=N = version N)
//   POST /{tenant}/v{n}/outcomes               outcomes of past decisions (good / bad, date) for monitoring
//   GET  /{tenant}/v{n}/openapi.json           OpenAPI of the APIs the key may call
// The ingress sends /{tenant}/v{n}/... here as /api/{tenant}/v{n}/... (see deploy/qa/k8s.yaml).
// An unknown tenant, a key of another tenant, or an X-Tenant header that differs from the URL all answer 404.
import { Router, type Request, type Response, type NextFunction } from 'express';
import { prisma } from '../config/database.js';
import { keyReach, keyReaches, keyRefusal, validateApiKey } from '../services/apikeys.service.js';
import { isReservedTenant, publicOrigin, GATEWAY_NAME, isCuid } from '../utils/public-url.js';
import { tookPlaceOf } from '../services/apikey-life.js';
import { callerText } from '../platform/served.js';
import { handler as gateway } from './gateway.routes.js';

const r = Router();
const notFound = (res: Response) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
const VER = /^v\d+$/;

const tenants = new Map<string, { at: number; id: string | null }>();
async function tenantId(slug: string) {
  const hit = tenants.get(slug);
  if (hit && Date.now() - hit.at < 60_000) return hit.id;
  const w = await prisma.workspace.findUnique({ where: { slug }, select: { id: true, suspended: true } }).catch(() => null);
  const id = w && !w.suspended ? w.id : null;
  tenants.set(slug, { at: Date.now(), id });
  return id;
}

async function urlTenant(req: Request, res: Response, next: NextFunction) {
  const slug = req.params.tenant;
  if (!VER.test(req.params.ver) || isReservedTenant(slug)) return next('route');
  const id = await tenantId(slug);
  if (!id) return notFound(res);
  const h = req.headers['x-tenant'] as string | undefined;
  if (h && h !== slug && h !== id) return notFound(res);
  (req as any).apiTenant = slug; (req as any).apiTenantId = id;
  next();
}

async function keyOf(req: Request, res: Response) {
  const raw = req.headers['x-api-key'] as string | undefined;
  if (!raw) { res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'X-API-Key header is required' } }); return null; }
  const k: any = await validateApiKey(raw);
  if (!k) { res.status(401).json({ error: { code: 'INVALID_API_KEY', message: 'Invalid, expired or disabled API key' } }); return null; }
  (req as any).apiKeyPrefix = k.prefix;
  if (k.workspaceId !== (req as any).apiTenantId) { notFound(res); return null; }
  return k;
}

/** The key of a call that runs something: Execute scope, not limited to chosen REST APIs, and inside its calls a minute. */
async function keyToRun(req: Request, res: Response, o?: Parameters<typeof keyRefusal>[3]) {
  const k = await keyOf(req, res); if (!k) return null;
  const no = keyRefusal(req, res, k, o);
  if (no) { res.status(no.status).json({ error: { code: no.code, message: no.message } }); return null; }
  return k;
}
/** The APIs a key limited to some may call; undefined = not limited. */
async function specsOf(k: any): Promise<string[] | undefined> {
  if (!k.specIds?.length && !k.operationIds?.length) return undefined;
  const byOp = k.operationIds?.length ? await prisma.apiOperation.findMany({ where: { id: { in: k.operationIds } }, select: { specId: true } }) : [];
  return [...new Set<string>([...(k.specIds || []), ...byOp.map(o => o.specId)])];
}

const origin = (req: Request) => publicOrigin(`${req.protocol}://${req.get('host')}`);

// OpenAPI 3.1 of every published API of the tenant and version (JSON or YAML), or of one API (…/apis/{api}/openapi.json)
async function docs(req: Request, res: Response, next: NextFunction, apiKey?: string) {
  try {
    const k = await keyOf(req, res); if (!k) return;
    const A = await import('../services/apiops.service.js');
    let specIds = await specsOf(k); let title: string | undefined;
    if (apiKey) {
      const sp = await prisma.apiSpec.findFirst({ where: { workspaceId: k.workspaceId, version: Number(req.params.ver.slice(1)), status: 'PUBLISHED', OR: [{ slug: apiKey }, { basePath: apiKey }, { id: apiKey }] }, select: { id: true, name: true } });
      if (!sp || (specIds && !specIds.includes(sp.id))) return notFound(res);
      specIds = [sp.id]; title = `${sp.name} v${req.params.ver.slice(1)}`;
    }
    const doc = await A.openapi31({ tenant: req.params.tenant, version: Number(req.params.ver.slice(1)), specIds, onlyPublished: true, origin: origin(req), title });
    if (/\.yaml$/.test(req.path)) { res.type('application/yaml').send(A.toYaml(doc)); return; }
    res.json(doc);
  } catch (e) { next(e); }
}
r.get('/:tenant/:ver/openapi.:ext(json|yaml)', urlTenant, (req, res, next) => docs(req, res, next));
r.get('/:tenant/:ver/apis/:api/openapi.:ext(json|yaml)', urlTenant, (req, res, next) => docs(req, res, next, req.params.api));

// which operation of a published API answers POST …/decisions[/{name}]
const ops = new Map<string, { at: number; path: string | null }>();
async function opPath(tenant: string, name: string, version: number) {
  const k = `${tenant}/${name}/${version}`;
  const hit = ops.get(k);
  if (hit && Date.now() - hit.at < 30_000) return hit.path;
  const s = await prisma.apiSpec.findFirst({ where: { status: 'PUBLISHED', basePath: name, version, project: { workspace: { slug: tenant } } }, include: { operations: true } });
  const op = s?.operations.find(o => o.method === 'POST');
  ops.set(k, { at: Date.now(), path: op?.path ?? null });
  return op?.path ?? null;
}

async function decide(req: Request, res: Response, next: NextFunction, name: string) {
  try {
    const p = await opPath(req.params.tenant, name, Number(req.params.ver.slice(1)));
    if (p == null) {
      // no API under that name: a published rule with that name (slug or alias) answers, as /api/v1/rules/{id}/execute did
      if (name === GATEWAY_NAME) return notFound(res);
      // the key first: without one the answer does not tell which names exist
      const k = await keyToRun(req, res); if (!k) return;
      const rule = await prisma.rule.findFirst({ where: { status: { not: 'ARCHIVED' }, versions: { some: { status: 'PUBLISHED' } }, OR: [{ slug: name }, { alias: name }], ...keyReach(k) } as any, select: { id: true } });
      if (!rule) return notFound(res);
      req.url = `/v1/rules/${rule.id}/execute`;                  // handed on to publicExecute.routes (mounted at /api/v1)
      return next();
    }
    // a path parameter in the operation ({product}) is filled from the body
    const filled = p.replace(/\{(\w+)\}|:(\w+)/g, (_m, a, b) => encodeURIComponent(String(req.body?.[a || b] ?? req.body?.input?.[a || b] ?? '')));
    req.params = { tenant: req.params.tenant, base: name, ver: req.params.ver, 0: filled.replace(/^\//, '') } as any;
    return gateway(req, res, next);
  } catch (e) { next(e); }
}

// ---- operations by their public path (POST /decisions/new-acquisition, POST /scores/application-score, …)
type PubOp = { re: RegExp; keys: string[]; method: string; basePath: string; internal: string };
const pubCache = new Map<string, { at: number; ops: PubOp[] }>();
export function invalidatePublic() { pubCache.clear(); }
async function pubOps(tenant: string, version: number) {
  const k = `${tenant}/${version}`; const hit = pubCache.get(k);
  if (hit && Date.now() - hit.at < 15_000) return hit.ops;
  const rows = await prisma.apiOperation.findMany({ where: { publicPath: { not: null }, spec: { status: 'PUBLISHED', version, project: { workspace: { slug: tenant } } } }, select: { method: true, path: true, publicPath: true, spec: { select: { basePath: true } } } });
  const ops = rows.map(o => { const keys: string[] = []; const re = new RegExp('^' + String(o.publicPath).replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}/g, (_m, a) => { keys.push(a); return '([^/]+)'; }) + '/?$'); return { re, keys, method: o.method, basePath: o.spec.basePath, internal: o.path }; })
    // fixed words before {parameters}
    .sort((a, b) => a.keys.length - b.keys.length);
  pubCache.set(k, { at: Date.now(), ops });
  return ops;
}
r.all('/:tenant/:ver/*', urlTenant, async (req, res, next) => {
  try {
    const path = '/' + (req.params as any)[0];
    if (req.method === 'GET' && /^\/decisions\/c[a-z0-9]{24}$/.test(path)) return next();
    const ops = await pubOps(req.params.tenant, Number(req.params.ver.slice(1)));
    const hit = ops.map(o => ({ o, m: o.re.exec(path) })).filter(x => x.m);
    if (!hit.length) return next();
    const x = hit.find(h => h.o.method === req.method);
    if (!x) { res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED', message: `Use ${[...new Set(hit.map(h => h.o.method))].join(', ')}` } }); return; }
    const pp: any = {}; x.o.keys.forEach((k, i) => (pp[k] = decodeURIComponent(x.m![i + 1])));
    // the operation's own path inside its API: parameters from the public path, else from the body ({product} on the gateway)
    const filled = x.o.internal.replace(/\{(\w+)\}|:(\w+)/g, (_m, a, b) => encodeURIComponent(String(pp[a || b] ?? req.body?.[a || b] ?? req.body?.input?.[a || b] ?? '')));
    req.params = { tenant: req.params.tenant, base: x.o.basePath, ver: req.params.ver, 0: filled.replace(/^\//, '') } as any;
    return gateway(req, res, next);
  } catch (e) { next(e); }
});

r.post('/:tenant/:ver/decisions', urlTenant, (req, res, next) => decide(req, res, next, GATEWAY_NAME));
r.post('/:tenant/:ver/decisions/:name', urlTenant, (req, res, next) => isCuid(req.params.name) ? notFound(res) : decide(req, res, next, req.params.name));

r.get('/:tenant/:ver/decisions/:id', urlTenant, async (req, res, next) => {
  try {
    const k = await keyOf(req, res); if (!k) return;
    if (!isCuid(req.params.id)) return notFound(res);
    const e: any = await prisma.execution.findUnique({ where: { id: req.params.id }, select: { id: true, status: true, output: true, error: true, lineage: true, projectId: true, duration: true, createdAt: true, requestId: true, apiKeyId: true, operationId: true, ruleId: true, flowId: true } });
    if (!e) return notFound(res);
    const pid = e.projectId ? e.projectId : e.ruleId ? (await prisma.rule.findUnique({ where: { id: e.ruleId }, select: { projectId: true } }))?.projectId
      : e.flowId ? (await prisma.flow.findUnique({ where: { id: e.flowId }, select: { projectId: true } }))?.projectId : null;
    if (!(await keyReaches({ workspaceId: k.workspaceId }, pid))) return notFound(res);
    // the key that made the decision may read it back, and so may the one that replaced it; other keys need the read scope, and stay inside their projects and APIs
    if (e.apiKeyId !== k.keyId && !(await tookPlaceOf(e.apiKeyId, k))) {
      if (!k.scopes?.includes('read') || !(await keyReaches(k, pid))) return notFound(res);
      if ((k.specIds?.length || k.operationIds?.length) && !k.operationIds?.includes(e.operationId)
        && !(e.operationId && k.specIds?.includes((await prisma.apiOperation.findUnique({ where: { id: e.operationId }, select: { specId: true } }))?.specId))) return notFound(res);
    }
    res.json({ id: e.id, status: e.status, output: e.output, error: e.error ? (e.lineage as any)?.callerText || callerText(new Error(e.error)) : undefined, durationMs: e.duration, requestId: e.requestId, createTime: e.createdAt });
  } catch (err) { next(err); }
});

// What happened after decisions (repaid, defaulted, …) for monitoring bad rate against expected.
// One { decisionId, outcome, date } or { outcomes: [...] }; decisionId is the X-Execution-Id of the decision (or its request id).
r.post('/:tenant/:ver/outcomes', urlTenant, async (req, res, next) => {
  try {
    const k = await keyToRun(req, res, { apis: true }); if (!k) return;   // a key of chosen APIs reports on what those decided
    const items = Array.isArray(req.body?.outcomes) ? req.body.outcomes : Array.isArray(req.body) ? req.body : [req.body];
    const { recordOutcomes } = await import('../platform/decision-monitor.js');
    res.json(await recordOutcomes(k.workspaceId, items, k));
  } catch (e: any) {
    if (e?.status === 400 || e?.statusCode === 400) { res.status(400).json({ error: { code: 'INVALID_REQUEST', message: e.message } }); return; }
    next(e);
  }
});

r.post('/:tenant/:ver/scores/:name', urlTenant, async (req, res, next) => {
  try {
    const k = await keyToRun(req, res); if (!k) return;
    const S = await import('../platform/scorecards.js');
    const body = req.body?.input ?? req.body?.data ?? req.body;
    res.json(await S.score(req.params.name, req.query.v as string, body, { workspaceId: k.workspaceId, projectIds: k.projectIds }));
  } catch (e) { next(e); }
});

const MAX_PREDICT_ROWS = 10_000;
r.post('/:tenant/:ver/predictions/:name', urlTenant, async (req, res, next) => {
  const fail = (status: number, code: string, message: string, details?: any) => { res.status(status).json({ error: { code, message, ...(details?.length && { details }) } }); };
  try {
    const k = await keyToRun(req, res); if (!k) return;
    const rows = req.body?.rows;
    if (!Array.isArray(rows) || !rows.length) return fail(400, 'INVALID_REQUEST', 'Body must be { "rows": [ { field: value } ] }');
    if (rows.length > MAX_PREDICT_ROWS) return fail(413, 'TOO_MANY_ITEMS', `At most ${MAX_PREDICT_ROWS.toLocaleString('en-US')} rows per call`);
    const { publicPredict } = await import('../platform/ml.js');
    res.json(await publicPredict(k.workspaceId, req.params.name, req.query.v as string | undefined, rows, k.projectIds));
  } catch (e: any) {
    if (e?.statusCode) return fail(e.statusCode, e.code, e.message, e.details);
    next(e);
  }
});

export default r;
