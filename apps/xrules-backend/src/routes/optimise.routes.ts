// Strategy optimisation: numbers a product's rules may vary, runs, one candidate against Live, draft from a candidate.
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { ValidationError } from '../utils/errors.js';

const r = Router();
const O = () => import('../platform/optimise.js');
const h = (fn: (req: any) => Promise<any>, code = 200) => async (req: any, res: any, next: any) => { try { res.status(code).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };
const idx = (v: any) => { const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new ValidationError('Pick a candidate'); return n; };

r.get('/numbers', authMiddleware, h(async req => (await O()).numbers(String(req.query.topic_id || ''), req.user)));
r.get('/', authMiddleware, h(async req => (await O()).list(String(req.query.project_id || ''), req.user)));
r.get('/:id', authMiddleware, h(async req => (await O()).get(req.params.id, req.user)));
r.post('/', authMiddleware, h(async req => { const { projectId, name, ...config } = req.body || {}; return (await O()).start(projectId, name, config, req.user); }, 201));
r.get('/:id/candidates/:i', authMiddleware, h(async req => (await O()).compare(req.params.id, idx(req.params.i), req.user)));
r.post('/:id/candidates/:i/draft', authMiddleware, h(async req => (await O()).createDraft(req.params.id, idx(req.params.i), req.user), 201));

export default r;
