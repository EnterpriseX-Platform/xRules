// Segments of a project (platform/segments.ts), and samples of data sets by them (platform/set-samples.ts).
//   GET    /platform/segments?project_id=
//   POST   /platform/segments              { projectId, name, rules: [{ field, op, value }] }
//   PATCH  /platform/segments/:id          { name?, rules? }
//   DELETE /platform/segments/:id
//   POST   /platform/segments/sample       { projectId, name, dataset | fileId, segment?, rows?, pick?: first | random, seed? }
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';

const r = Router();
const S = () => import('../platform/segments.js');
const h = (fn: (req: any) => Promise<any>, code = 200) => async (req: any, res: any, next: any) => { try { res.status(code).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };

r.get('/', authMiddleware, h(async req => (await S()).list(String(req.query.project_id || ''), req.user)));
r.post('/', authMiddleware, h(async req => (await S()).create(req.body || {}, req.user), 201));
r.post('/sample', authMiddleware, h(async req => (await import('../platform/set-samples.js')).sampleSet(req.body || {}, req.user), 201));
r.patch('/:id', authMiddleware, h(async req => (await S()).update(req.params.id, req.body || {}, req.user)));
r.delete('/:id', authMiddleware, h(async req => (await S()).remove(req.params.id, req.user)));

export default r;
