// Adaptive models and next-best-offer (see platform/adaptive.ts).
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { NotFoundError } from '../utils/errors.js';
import { assertProjectAccess } from '../services/_access.js';
import { keyReach, keyReaches, keyToRun } from '../services/apikeys.service.js';
import { prisma } from '../config/database.js';

const A = () => import('../platform/adaptive.js');
const h = (fn: (req: any, res: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { res.status(status).json({ success: true, data: await fn(req, res) }); } catch (e) { next(e); } };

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
adaptivePublic.post('/offer-sets/:id/decide', h(async (req, res) => {
  const k = await keyToRun(req, res);
  if (!(await prisma.model.findFirst({ where: { id: req.params.id, ...keyReach(k) }, select: { id: true } }))) throw new NotFoundError('Offer set');
  return (await A()).decide(req.params.id, req.body?.input ?? req.body ?? {});
}));
adaptivePublic.post('/adaptive/outcomes', h(async (req, res) => {
  const k = await keyToRun(req, res);
  const rows = Array.isArray(req.body?.outcomes) ? req.body.outcomes : [req.body];
  const out = [];
  for (const b of rows) out.push(await (await A()).outcome(b, async pid => { if (!(await keyReaches(k, pid))) throw new NotFoundError('Decision'); }));
  return Array.isArray(req.body?.outcomes) ? out : out[0];
}));
