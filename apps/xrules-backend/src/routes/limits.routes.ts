// Limits that hold for every decision of a product or of a whole project (platform/limits.ts).
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';

const r = Router();
const L = () => import('../platform/limits.js');
const h = (fn: (req: any) => Promise<any>, code = 200) => async (req: any, res: any, next: any) => { try { res.status(code).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };

r.get('/', authMiddleware, h(async req => (await L()).list(String(req.query.project_id || ''), req.query.topic ? String(req.query.topic) : undefined, req.user)));
r.post('/', authMiddleware, h(async req => (await L()).create(req.body || {}, req.user), 201));
r.post('/try', authMiddleware, h(async req => (await L()).tryLimit(req.body || {}, req.user)));
r.patch('/:id', authMiddleware, h(async req => (await L()).update(req.params.id, req.body || {}, req.user)));
r.delete('/:id', authMiddleware, h(async req => (await L()).remove(req.params.id, req.user)));
r.post('/:id/submit', authMiddleware, h(async req => (await L()).submit(req.params.id, req.body?.note, req.user)));
r.post('/:id/discard', authMiddleware, h(async req => (await L()).discard(req.params.id, req.user)));

export default r;
