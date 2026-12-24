// Champion / challenger on topics (see platform/experiments.ts).
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { authMiddleware } from '../middleware/auth.js';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { NotFoundError, UnauthorizedError } from '../utils/errors.js';
import { assertProjectAccess } from '../services/_access.js';
import { inTenantOf } from '../middleware/tenant.js';
import { keyReaches, keyToRun } from '../services/apikeys.service.js';
import * as x from '../platform/experiments.js';
import { keepDecision } from '../platform/decision-record.js';
import { newRequestId } from '../platform/runner.js';

const ok = (res: any, data: any, status = 200) => res.status(status).json({ success: true, data });
const h = (fn: (req: any, res: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { ok(res, await fn(req, res), status); } catch (e) { next(e); } };

/** Signed-in routes, mounted at /experiments. */
export const experimentsRoutes = Router();
const r = experimentsRoutes;
r.get('/', authMiddleware, h(req => x.list(String(req.query.topic_id), req.user)));
r.post('/', authMiddleware, h(req => x.create(req.body || {}, req.user), 201));
r.get('/:id', authMiddleware, h(req => x.get(req.params.id, req.user)));
r.post('/:id/change', authMiddleware, h(req => x.change(req.params.id, req.body || {}, req.user)));
r.post('/:id/backtest', authMiddleware, h(req => x.backtest(req.params.id, req.body || {}, req.user)));
r.get('/:id/results', authMiddleware, h(req => x.results(req.params.id, req.user, req.query.by === 'day' ? 'day' : 'hour',
  req.query.dataset ? { dataset: String(req.query.dataset), key: String(req.query.key || ''), bad: String(req.query.bad || '') } : undefined)));
r.post('/:id/request', authMiddleware, h(req => x.request(req.params.id, req.body || {}, req.user), 201));
r.post('/reviews/:reviewId/decide', authMiddleware, h(req => x.approve(req.params.reviewId, req.body?.decision === 'REJECTED' ? 'REJECTED' : 'APPROVED', req.body?.note, req.user)));
r.post('/:id/remove', authMiddleware, h(req => x.remove(req.params.id, req.user)));

/** Who calls, by API key or sign-in, and the product they name. */
export async function productFor(req: any, res: any) {
  // who calls comes first, and a product out of their reach is not found: the answer never tells that an id exists
  let apiKeyId: string | undefined; let user: any; let reaches: (projectId: string) => Promise<boolean>;
  if (req.headers['x-api-key']) { const k = await keyToRun(req, res); apiKeyId = k.keyId; reaches = pid => keyReaches(k, pid); }
  else {
    const a = String(req.headers.authorization || '');
    if (!a.startsWith('Bearer ')) throw new UnauthorizedError('X-API-Key header is required');
    let u: any; try { u = jwt.verify(a.slice(7), env.jwtSecret); } catch { throw new UnauthorizedError('Invalid or expired token'); }
    user = u;
    reaches = async pid => (await inTenantOf(u, pid)) && assertProjectAccess(pid, u).then(() => true, e => { if (e?.statusCode) return false; throw e; });
  }
  const t = await prisma.topic.findFirst({ where: { id: req.params.topicId, deletedAt: null } });
  if (!t || !(await reaches(t.projectId))) throw new NotFoundError('Product');
  return { t, apiKeyId, user };
}

/** Decide API, mounted at /api/v1: POST /topics/:topicId/decide { input, key? } with X-API-Key or a sign-in token.
 *  Answers with the topic's output and which side (champion / challenger) answered. The decision is known by execution_id beside the
 *  answer and by X-Execution-Id, which a refused call has too, as on a published API. */
export const decideRoutes = Router();
decideRoutes.post('/topics/:topicId/decide', async (req: any, res: any, next: any) => { try {
  const { t, apiKeyId } = await productFor(req, res);
  const b = req.body || {};
  const input = b.input && typeof b.input === 'object' ? b.input : b;
  const requestId = String(req.headers['x-request-id'] || '') || newRequestId(); res.setHeader('X-Request-Id', requestId);
  const { answer, executionId } = await keepDecision({ topicId: t.id, projectId: t.projectId, input, caller: { apiKeyId, requestId, ip: req.ip, ua: req.headers['user-agent'] } },
    () => x.decide(t.id, input, { key: b.key ? String(b.key) : undefined }), id => res.setHeader('X-Execution-Id', id));
  res.json({ success: true, data: { ...answer.output, _experiment: answer.experiment }, ...(executionId && { execution_id: executionId }) });
} catch (e) { next(e); } });
