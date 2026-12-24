import { Router } from 'express';
import * as svc from '../services/webhooks.service.js';
import { authMiddleware } from '../middleware/auth.js';
import { prisma } from '../config/database.js';

const r = Router();

// the tenant of this request (never "the first tenant the user belongs to", which showed another tenant's webhooks)
async function workspaceForUser(req: any): Promise<string | null> {
  if (req.tenant?.id) return req.tenant.id;
  const m = await prisma.workspaceMember.findMany({ where: { userId: req.user.userId }, take: 2 });
  return m.length === 1 ? m[0].workspaceId : null;
}

r.get('/', authMiddleware, async (req, res, next) => {
  try {
    const wsId = (req.query.workspaceId as string) || (await workspaceForUser(req));
    if (!wsId) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'workspaceId required' } }); return; }
    res.json({ success: true, data: await svc.list(wsId, req.user!, req.query.project_id as string | undefined, req.query as any) });
  } catch (e) { next(e); }
});

r.post('/', authMiddleware, async (req, res, next) => {
  try {
    const wsId = req.body.workspaceId || (await workspaceForUser(req));
    if (!wsId) { res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'workspaceId required' } }); return; }
    const created = await svc.create({ ...req.body, workspaceId: wsId }, req.user!);
    res.status(201).json({ success: true, data: created, secret: (created as any).secret });
  } catch (e) { next(e); }
});

r.put('/:id', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.update(req.params.id, req.body, req.user!) }); } catch (e) { next(e); }
});

r.delete('/:id', authMiddleware, async (req, res, next) => {
  try { await svc.remove(req.params.id, req.user!); res.json({ success: true }); } catch (e) { next(e); }
});

// what was sent to it: who may change the webhook sees this, never the message itself
r.get('/:id/deliveries', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.deliveryLog(req.params.id, req.user!, req.query.before) }); } catch (e) { next(e); }
});
r.post('/:id/test', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.test(req.params.id, req.user!) }); } catch (e) { next(e); }
});
r.post('/:id/deliveries/:deliveryId/retry', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.resend(req.params.id, req.params.deliveryId, req.user!) }); } catch (e) { next(e); }
});

export default r;
