// Adaptive models and next-best-offer (see platform/adaptive.ts).
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { UnauthorizedError, ForbiddenError, NotFoundError } from '../utils/errors.js';
import { assertProjectAccess } from '../services/_access.js';
import { prisma } from '../config/database.js';

const A = () => import('../platform/adaptive.js');
const h = (fn: (req: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { res.status(status).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };

/** Signed-in routes, mounted at /adaptive. */
export const adaptiveRoutes = Router();
const r = adaptiveRoutes;
r.get('/models', authMiddleware, h(async req => (await A()).list(String(req.query.project_id), req.user)));
r.post('/models', authMiddleware, h(async req => (await A()).create(req.body, req.user), 201));
r.get('/models/:id', authMiddleware, h(async req => (await A()).get(req.params.id, req.user)));
r.post('/models/:id/learn', authMiddleware, h(async req => (await A()).learnFromApi(req.params.id, req.body?.rows, req.user)));
r.post('/models/:id/snapshots', authMiddleware, h(async req => (await A()).snapshot(req.params.id, req.body || {}, req.user), 201));
r.post('/models/:id/snapshots/:v/decide', authMiddleware, h(async req => (await A()).decideSnapshot(req.params.id, Number(req.params.v), req.body || {}, req.user)));
r.get('/offer-sets', authMiddleware, h(async req => (await A()).listSets(String(req.query.project_id), req.user)));
r.post('/offer-sets', authMiddleware, h(async req => (await A()).createSet(req.body, req.user), 201));
r.get('/offer-sets/:id', authMiddleware, h(async req => (await A()).getSet(req.params.id, req.user)));
r.put('/offer-sets/:id', authMiddleware, h(async req => (await A()).updateSet(req.params.id, req.body || {}, req.user)));
r.post('/offer-sets/:id/decide', authMiddleware, h(async req => (await A()).decide(req.params.id, req.body?.input ?? {}, { record: req.body?.record !== false, user: req.user })));
r.post('/outcomes', authMiddleware, h(async req => (await A()).outcome(req.body || {}, async pid => { await assertProjectAccess(pid, req.user, 'write'); })));

/** API-key routes, mounted at /api/v1: POST /offer-sets/:id/decide { input } and POST /adaptive/outcomes. */
export const adaptivePublic = Router();
async function keyWorkspace(req: any): Promise<string> {
  const k = req.headers['x-api-key'];
  if (!k) throw new UnauthorizedError('X-API-Key is required');
  const { validateApiKey } = await import('../services/apikeys.service.js');
  const key: any = await validateApiKey(String(k));
  if (!key) throw new UnauthorizedError('Invalid or expired API key');
  return key.workspaceId;
}
const sameTenant = async (ws: string, projectId: string) => {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
  if (!p || p.workspaceId !== ws) throw new ForbiddenError('This key belongs to another tenant');
};
adaptivePublic.post('/offer-sets/:id/decide', h(async req => {
  const ws = await keyWorkspace(req);
  const m = await prisma.model.findUnique({ where: { id: req.params.id }, select: { projectId: true } });
  const p = m && await prisma.project.findUnique({ where: { id: m.projectId }, select: { workspaceId: true } });
  if (!p || p.workspaceId !== ws) throw new NotFoundError('Offer set');
  return (await A()).decide(req.params.id, req.body?.input ?? req.body ?? {});
}));
adaptivePublic.post('/adaptive/outcomes', h(async req => {
  const ws = await keyWorkspace(req);
  const rows = Array.isArray(req.body?.outcomes) ? req.body.outcomes : [req.body];
  const out = [];
  for (const b of rows) out.push(await (await A()).outcome(b, pid => sameTenant(ws, pid)));
  return Array.isArray(req.body?.outcomes) ? out : out[0];
}));
