// Champion / challenger on topics (see platform/experiments.ts).
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { authMiddleware } from '../middleware/auth.js';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { NotFoundError, UnauthorizedError, ForbiddenError } from '../utils/errors.js';
import { assertProjectAccess } from '../services/_access.js';
import * as x from '../platform/experiments.js';

const ok = (res: any, data: any, status = 200) => res.status(status).json({ success: true, data });
const h = (fn: (req: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { ok(res, await fn(req), status); } catch (e) { next(e); } };

/** Signed-in routes, mounted at /experiments. */
export const experimentsRoutes = Router();
const r = experimentsRoutes;
r.get('/', authMiddleware, h(req => x.list(String(req.query.topic_id), req.user)));
r.post('/', authMiddleware, h(req => x.create(req.body || {}, req.user), 201));
r.get('/:id', authMiddleware, h(req => x.get(req.params.id, req.user)));
r.post('/:id/change', authMiddleware, h(req => x.change(req.params.id, req.body || {}, req.user)));
r.post('/:id/backtest', authMiddleware, h(req => x.backtest(req.params.id, req.body || {}, req.user)));
r.get('/:id/results', authMiddleware, h(req => x.results(req.params.id, req.user, req.query.by === 'day' ? 'day' : 'hour')));
r.post('/:id/request', authMiddleware, h(req => x.request(req.params.id, req.body || {}, req.user), 201));
r.post('/reviews/:reviewId/decide', authMiddleware, h(req => x.approve(req.params.reviewId, req.body?.decision === 'REJECTED' ? 'REJECTED' : 'APPROVED', req.body?.note, req.user)));
r.post('/:id/remove', authMiddleware, h(req => x.remove(req.params.id, req.user)));

/** Decide API, mounted at /api/v1: POST /topics/:topicId/decide { input, key? } with X-API-Key or a sign-in token.
 *  Answers with the topic's output and which side (champion / challenger) answered. */
export const decideRoutes = Router();
decideRoutes.post('/topics/:topicId/decide', h(async req => {
  const t: any = await prisma.topic.findFirst({ where: { id: req.params.topicId, deletedAt: null } });
  if (!t) throw new NotFoundError('Topic');
  t.project = await prisma.project.findUnique({ where: { id: t.projectId }, select: { workspaceId: true } });
  const key = req.headers['x-api-key']; let apiKeyId: string | undefined;
  if (key) {
    const { validateApiKey } = await import('../services/apikeys.service.js');
    const k: any = await validateApiKey(String(key));
    if (!k) throw new UnauthorizedError('Invalid or expired API key');
    if (k.workspaceId !== t.project.workspaceId) throw new ForbiddenError('This key belongs to another tenant');
    apiKeyId = k.keyId;
  } else {
    const a = String(req.headers.authorization || '');
    if (!a.startsWith('Bearer ')) throw new UnauthorizedError('X-API-Key header is required');
    let u: any; try { u = jwt.verify(a.slice(7), env.jwtSecret); } catch { throw new UnauthorizedError('Invalid or expired token'); }
    await assertProjectAccess(t.projectId, u);
  }
  const b = req.body || {};
  const input = b.input && typeof b.input === 'object' ? b.input : b;
  const t0 = Date.now();
  const res = await x.decide(t.id, input, { key: b.key ? String(b.key) : undefined }).catch(async e => { await (await import('../platform/served.js')).recordRefusal(e, { topicId: t.id, input, ms: Date.now() - t0, apiKeyId }); throw e; });
  return { ...res.output, _experiment: res.experiment };
}));
