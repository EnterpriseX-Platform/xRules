import { Router } from 'express';
import * as svc from '../services/connections.service.js';
import { authMiddleware } from '../middleware/auth.js';

const r = Router();

r.get('/', authMiddleware, async (req, res, next) => {
  try {
    const projectId = req.query.project_id as string;
    if (!projectId) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'project_id required' } }); return; }
    res.json({ success: true, data: await svc.list(projectId, req.user!, req.query as any) });
  } catch (e) { next(e); }
});

r.get('/:id', authMiddleware, async (req, res, next) => {
  try {
    const reveal = req.query.reveal === 'true';
    const c = await svc.get(req.params.id, req.user!, reveal);
    // seen from a project, another project's connection does not exist (the integration hub's connections are shared)
    if (req.query.project_id) {
      const { assertInScope, integrationProject } = await import('../platform/scope.js');
      const hub = req.tenant ? await integrationProject(req.tenant.id) : null;
      if ((c as any).projectId !== hub?.id) await assertInScope((c as any).projectId, req.query.project_id as string, req.user!, 'Connection');
    }
    res.json({ success: true, data: c });
  } catch (e) { next(e); }
});

r.post('/', authMiddleware, async (req, res, next) => {
  try { res.status(201).json({ success: true, data: await svc.create(req.body, req.user!) }); } catch (e) { next(e); }
});

r.put('/:id', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.update(req.params.id, req.body, req.user!) }); } catch (e) { next(e); }
});

r.delete('/:id', authMiddleware, async (req, res, next) => {
  try { await svc.remove(req.params.id, req.user!); res.json({ success: true }); } catch (e) { next(e); }
});

export default r;
