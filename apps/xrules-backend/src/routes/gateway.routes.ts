// Public API gateway: /api/{tenant}/{name}/v{version}{operation.path}  (the tenant is checked in publicTenant.routes.ts)
// (old /api/{name}/v{n}/… still resolves when exactly one tenant publishes that name; answers carry Deprecation/Sunset/Link)
// key → spec permission → rate limit → schema → idempotency → run published operation flow.
import { Router, type Request, type Response } from 'express';
import { forAjv, fieldErrors } from '../utils/jsonschema.js';
import { validatorFor } from '../utils/ajv.js';
import { prisma } from '../config/database.js';
import { validateApiKey } from '../services/apikeys.service.js';
import { runArtifact, newRequestId } from '../platform/runner.js';
import { runBatch } from '../platform/bulk.js';
import { callerText, OWN_STATUS, REFUSALS } from '../platform/served.js';
import { servingPin } from '../platform/units.js';
import { fitterOf, notInShape, type Fitter } from '../platform/body-contract.js';
import { allow, overLimit, RATE_LIMITED, tellLimit } from '../middleware/rateLimit.js';

const r = Router();

// ---- spec routing table (refreshed every 30 s or on demand)
type Route = { workspaceId: string; specId: string; projectId: string; opId: string; flowId: string; method: string; re: RegExp; keys: string[]; requestSchema: any; /** set when the API takes the body flat or nested */ fit: Fitter | null; responseSchema: any; rateLimitPerMin: number | null; environment: string | null; releaseId: string | null; deprecated: boolean; sunsetAt: Date | null; publicPath: string | null };
let table = new Map<string, Route[]>(); let loadedAt = 0;
export function invalidateRoutes() { loadedAt = 0; }
async function routes() {
  if (Date.now() - loadedAt < 30_000) return table;
  const specs = await prisma.apiSpec.findMany({ where: { status: 'PUBLISHED' }, include: { operations: true, project: { select: { workspace: { select: { slug: true } } } } } });
  const t = new Map<string, Route[]>(); const legacyCount = new Map<string, number>();
  for (const s of specs) {
    const k = `${s.project.workspace.slug}/${s.basePath}/v${s.version}`;
    const legacy = `*/${s.basePath}/v${s.version}`;
    legacyCount.set(legacy, (legacyCount.get(legacy) ?? 0) + 1);
    // an operation added to a live API (target set, no public path yet) waits for the publish
    const ops = s.operations.filter(o => !((o as any).targetType && !(o as any).publicPath)).map(o => {
      const keys: string[] = [];
      const re = new RegExp('^' + o.path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)\}|:(\w+)/g, (_m, a, b) => { keys.push(a || b); return '([^/]+)'; }) + '/?$');
      const comps = (s as any).components || {};
      return { workspaceId: s.workspaceId, specId: s.id, projectId: s.projectId, opId: o.id, flowId: o.flowId, method: o.method, re, keys,
        requestSchema: o.requestSchema ? forAjv(o.requestSchema, comps) : null, fit: fitterOf(s.projectId, o.requestSchema, comps), responseSchema: o.responseSchema ? forAjv(o.responseSchema, comps) : null,
        rateLimitPerMin: (o as any).rateLimitPerMin ?? null, environment: (o as any).environment ?? null, releaseId: (o as any).releaseId ?? null, deprecated: !!(o as any).deprecated, sunsetAt: (s as any).sunsetAt ?? null, publicPath: (o as any).publicPath ?? null };
    });
    t.set(k, ops); t.set(legacy, ops);
  }
  for (const [k, n] of legacyCount) if (n > 1) t.delete(k);   // ambiguous without a tenant
  table = t; loadedAt = Date.now();
  return t;
}

// ---- idempotency: same key + Idempotency-Key within 24 h returns the stored response
const idem = new Map<string, { at: number; status: number; body: any }>();
setInterval(() => { const cut = Date.now() - 86_400_000; for (const [k, v] of idem) if (v.at < cut) idem.delete(k); }, 600_000).unref();

const err = (res: Response, status: number, code: string, message: string, extra: any = {}) => res.status(status).json({ error: { code, message, ...extra } });

export const handler = async (req: Request, res: Response, next: any) => {
  if (!/^v\d+$/.test(req.params.ver)) return next();
  const tableKey = `${req.params.tenant ?? '*'}/${req.params.base}/${req.params.ver}`;
  const requestId = (req.headers['x-request-id'] as string) || newRequestId();
  res.setHeader('X-Request-Id', requestId);
  try {
    const list = (await routes()).get(tableKey);
    if (!list) return next();
    let path = '/' + (req.params as any)[0];
    // POST …/batch → run the POST operation for each item in { items: [...] } (max 1,000)
    let batch = false;
    if (req.method === 'POST' && path.endsWith('/batch') && !list.some(x => x.re.test(path))) { batch = true; path = path.slice(0, -'/batch'.length) || '/'; }
    // fixed paths before {parameters}: /credit-line-increase is that operation, not the gateway's /{product}
    const candidates = list.filter(x => x.re.test(path)).sort((a, b) => a.keys.length - b.keys.length);
    if (!candidates.length) return err(res, 404, 'NOT_FOUND', `No operation for ${req.method} ${path}`);
    const route = candidates.find(x => x.method === req.method);
    if (!route) return err(res, 405, 'METHOD_NOT_ALLOWED', `Use ${candidates.map(c => c.method).join(', ')}`);

    const raw = req.headers['x-api-key'] as string | undefined;
    if (!raw) return err(res, 401, 'UNAUTHORIZED', 'X-API-Key header is required');
    const key: any = await validateApiKey(raw);
    if (!key) return err(res, 401, 'INVALID_API_KEY', 'Invalid, expired or disabled API key');
    (req as any).apiKeyPrefix = key.prefix; if (!(req as any).apiTenant) (req as any).apiTenant = key.workspaceSlug;
    // a key of another tenant gets 404 (existence is not leaked)
    if (key.workspaceId !== route.workspaceId) return err(res, 404, 'NOT_FOUND', 'Not found');
    // a key names whole APIs (specIds) or single operations (operationIds)
    if (!(key.specIds || []).includes(route.specId) && !(key.operationIds || []).includes(route.opId)) return err(res, 403, 'FORBIDDEN', 'This key may not call this operation');
    if (route.rateLimitPerMin) { const o = tellLimit(res, allow(`${key.keyId}|${route.opId}`, route.rateLimitPerMin)); if (!o.ok) return err(res, 429, 'RATE_LIMITED', `This operation takes ${route.rateLimitPerMin} calls a minute`); }
    if (route.deprecated || route.sunsetAt) { res.setHeader('Deprecation', 'true'); if (route.sunsetAt) res.setHeader('Sunset', new Date(route.sunsetAt).toUTCString()); }
    if (overLimit(req, res, key)) return err(res, 429, RATE_LIMITED.code, RATE_LIMITED.message);

    const m = route.re.exec(path)!;
    const params: any = {}; route.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
    let sent = req.body;
    if (route.fit && req.method !== 'GET' && !batch) {
      const r = await route.fit(sent, params); if ('problems' in r) return res.status(400).json(notInShape(r.problems)); sent = r.body;
    }
    if (route.requestSchema && req.method !== 'GET' && !batch) {
      const v = validatorFor(route.requestSchema);
      if (!v(sent)) { const details = fieldErrors(v.errors); return err(res, 400, 'INVALID_REQUEST', `The request has ${details.length} field error${details.length === 1 ? '' : 's'}`, { details }); }
    }

    if (batch) {
      let items = Array.isArray(req.body?.items) ? req.body.items : null;
      if (!items) return err(res, 400, 'INVALID_REQUEST', 'Body must be { items: [...] }');
      if (items.length > 1000) return err(res, 413, 'TOO_MANY_ITEMS', 'At most 1,000 items per batch; use a Bulk Run for more');
      if (route.fit) {
        const fitted: any[] = [];
        for (const [i, it] of items.entries()) { const r = await route.fit(it, params); if ('problems' in r) return res.status(400).json(notInShape(r.problems, `items[${i}].`)); fitted.push(r.body); }
        items = fitted;
      }
      if (route.requestSchema) {
        const v = validatorFor(route.requestSchema);
        const bad = items.findIndex((it: any) => !v(it));
        if (bad >= 0) return err(res, 400, 'INVALID_REQUEST', `items[${bad}] does not match the schema`, { details: fieldErrors(v.errors).map(d => ({ ...d, field: `items[${bad}].${d.field}` })) });
      }
      // every item is a decision of its own that can be named later; together they are one call
      const { results, ids } = await servingPin.run({ environment: route.environment, releaseId: route.releaseId }, () => runBatch(route.projectId, route.flowId, items, 8,
        { call: newRequestId(), targetType: 'operation', operationId: route.opId, requestId, apiKeyId: key.keyId, ip: req.ip, ua: req.headers['user-agent'] as string }));
      return res.json({ count: results.length, results, executionIds: ids });
    }

    const idemKey = req.headers['idempotency-key'] as string | undefined;
    const ik = idemKey ? `${key.keyId}|${route.opId}|${idemKey}` : null;
    if (ik && idem.has(ik)) { const h = idem.get(ik)!; res.setHeader('Idempotent-Replay', 'true'); return res.status(h.status).json(h.body); }

    const result = await servingPin.run({ environment: route.environment, releaseId: route.releaseId }, () => runArtifact(route.projectId, route.flowId, { params, query: req.query, body: sent ?? {}, headers: { 'x-request-id': requestId } }, {
      record: { targetType: 'operation', operationId: route.opId, requestId, apiKeyId: key.keyId, ip: req.ip, ua: req.headers['user-agent'] as string },
    }));
    res.setHeader('Server-Timing', `app;dur=${result.ms}`);
    let status = 200; let body: any = result.output;
    // no decision: a failed step or a product that is not published says which (details), and is never kept for a replay
    if (result.error) { status = result.failure?.status ?? 500; body = { error: { code: result.failure?.code || 'FLOW_ERROR', message: result.callerText ?? result.error, ...(result.failure?.details && { details: result.failure.details }), requestId } }; }
    else if (result.output?.__apiResponse) { status = result.output.status; body = result.output.body; for (const [h, v] of Object.entries(result.output.headers || {})) res.setHeader(h, String(v)); }
    if (body && typeof body === 'object' && !Array.isArray(body) && result.executionId) res.setHeader('X-Execution-Id', result.executionId);
    // outside production the answer is checked against the response schema too (header X-Response-Check)
    if (route.responseSchema && status === 200 && !/^prod/i.test(process.env.XRULES_ENV || '')) {
      const rv = validatorFor(route.responseSchema);
      if (rv(body)) res.setHeader('X-Response-Check', 'ok');
      else { const d = fieldErrors(rv.errors); res.setHeader('X-Response-Check', `failed: ${d.slice(0, 5).map(x => `${x.field} ${x.message}`).join('; ').replace(/[^\x20-\x7e]/g, '?').slice(0, 400)}`); }
    }
    if (ik && status < 500 && !result.error) idem.set(ik, { at: Date.now(), status, body });
    res.status(status).json(body);
  } catch (e: any) {
    console.error('[Gateway]', requestId, e);
    err(res, OWN_STATUS[e?.code] ?? 500, REFUSALS.has(e?.code) ? e.code : 'INTERNAL_ERROR', callerText(e) || 'Gateway error', { requestId });
  }
};
r.all('/:tenant/:base/:ver/*', handler);
r.all('/:base/:ver/*', handler);

export default r;
