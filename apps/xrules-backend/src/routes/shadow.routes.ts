// A product beside the system it replaces (platform/shadow.ts): the address the old system sends its decisions to, and the pages of the Studio.
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { assertEditItem } from '../services/_access.js';
import { productFor } from './experiments.routes.js';
import * as x from '../platform/shadow.js';

const h = (fn: (req: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { res.status(status).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };

/** POST /api/v1/topics/{productId}/shadow { key, at, input, answer } or { items: [ … ] }, with an API key as for a decision. */
export const shadowPublic = Router();
shadowPublic.post('/topics/:topicId/shadow', async (req: any, res: any, next: any) => { try {
  const { t, user } = await productFor(req, res);
  if (user) await assertEditItem('topic', t.id, user);   // a person who only looks adds nothing; a key is made for calls
  res.json({ success: true, data: await x.record(t.id, req.body || {}, { userId: user?.userId }) });
} catch (e) { next(e); } });

export const shadowRoutes = Router(); const r = shadowRoutes;
r.use(authMiddleware);
r.get('/topics/:id', h(req => x.overview(req.params.id, req.query, req.user)));
r.post('/topics/:id/start', h(req => x.start(req.params.id, req.body || {}, req.user), 201));
r.put('/topics/:id', h(req => x.change(req.params.id, req.body || {}, req.user)));
r.post('/topics/:id/end', h(req => x.end(req.params.id, req.user)));
r.post('/topics/:id/file', h(req => x.readFile(req.params.id, req.body || {}, req.user)));
r.post('/topics/:id/requests', h(req => x.take(req.params.id, req.body || {}, req.user)));
r.post('/topics/:id/again', h(req => x.again(req.params.id, req.body || {}, req.user)));
r.post('/topics/:id/baseline', h(req => x.baseline(req.params.id, req.user)));
r.post('/topics/:id/settle', h(req => x.settle(req.params.id, req.body || {}, req.user)));
r.post('/topics/:id/cases', h(req => x.toCases(req.params.id, req.body || {}, req.user)));
r.get('/topics/:id/rows', h(req => x.rows(req.params.id, req.query, req.user)));
r.get('/topics/:id/rows/:rowId', h(req => x.row(req.params.id, req.params.rowId, req.user)));
r.post('/topics/:id/rows/:rowId/trace', h(req => x.trace(req.params.id, req.params.rowId, req.user)));
r.get('/topics/:id/differences.xlsx', async (req: any, res, next) => { try { const b = await x.workbook(req.params.id, req.query, req.user); res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet').setHeader('Content-Disposition', 'attachment; filename="differences.xlsx"'); res.send(b); } catch (e) { next(e); } });
