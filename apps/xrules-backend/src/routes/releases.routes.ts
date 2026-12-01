import { Router } from 'express';
import * as svc from '../services/releases.service.js';
import { authMiddleware } from '../middleware/auth.js';

const r = Router();

r.get('/', authMiddleware, async (req, res, next) => {
  try {
    const projectId = req.query.project_id as string;
    if (!projectId) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'project_id required' } }); return; }
    const rows = await svc.list(projectId, req.user!);
    const LM = await import('../platform/listmem.js');
    res.json({ success: true, data: LM.wantsEnvelope(req.query as any) ? LM.pageRows(rows as any[], req.query as any, ['name', 'description']) : rows });
  } catch (e) { next(e); }
});

r.get('/:id', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.get(req.params.id, req.user!) }); } catch (e) { next(e); }
});

r.post('/', authMiddleware, async (req, res, next) => {
  try { res.status(201).json({ success: true, data: await svc.create(req.body, req.user!) }); } catch (e) { next(e); }
});

r.post('/:id/revoke', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.revoke(req.params.id, req.user!) }); } catch (e) { next(e); }
});

r.post('/:id/restore', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.restore(req.params.id, req.user!, req.body?.to) }); } catch (e) { next(e); }
});

export default r;
