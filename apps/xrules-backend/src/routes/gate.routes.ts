// "Ready to go live?" gate and scorecard contracts (studio), and the standalone scorecard API (API key).
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { apiKeyAuthMiddleware } from '../middleware/apiKeyAuth.js';
import { keyRefusal } from '../services/apikeys.service.js';

const ok = (res: any, data: any, status = 200) => res.status(status).json({ success: true, data });
const h = (fn: (req: any) => Promise<any>, status = 200) => async (req: any, res: any, next: any) => { try { ok(res, await fn(req), status); } catch (e) { next(e); } };
const G = () => import('../platform/gate.js'); const S = () => import('../platform/scorecards.js');

export const studio = Router();
studio.get('/gate', authMiddleware, h(async req => (await G()).gate(String(req.query.project_id), String(req.query.product), req.user)));
studio.get('/gate/suites', authMiddleware, h(async () => (await G()).SUITE_LIST));
studio.post('/gate/run', authMiddleware, h(async req => (await G()).run(req.body, req.user)));
studio.post('/gate/record', authMiddleware, h(async req => (await G()).record(req.body, req.user), 201));
studio.post('/gate/submit', authMiddleware, h(async req => (await G()).submit(req.body, req.user)));
studio.get('/gate/evidence', authMiddleware, async (req: any, res: any, next: any) => {
  try {
    const e = await (await G()).evidence(String(req.query.project_id), String(req.query.product), req.user);
    if (req.query.download === '1') res.setHeader('Content-Disposition', `attachment; filename="evidence-${String(req.query.product).replace(/[^A-Za-z0-9._-]+/g, '-')}.json"`);
    ok(res, e);
  } catch (e) { next(e); }
});
studio.get('/scorecards', authMiddleware, h(async req => (await S()).list(String(req.query.project_id), req.user)));
studio.post('/scorecards', authMiddleware, h(async req => (await S()).create(req.body, req.user), 201));
studio.get('/scorecards/:id', authMiddleware, h(async req => (await S()).get(req.params.id, req.user)));
studio.put('/scorecards/:id', authMiddleware, h(async req => (await S()).update(req.params.id, req.body, req.user)));
studio.post('/scorecards/:id/versions', authMiddleware, h(async req => (await S()).newVersion(req.params.id, req.body || {}, req.user), 201));
studio.post('/scorecards/:id/versions/:v/decide', authMiddleware, h(async req => (await S()).decide(req.params.id, Number(req.params.v), req.body, req.user)));
studio.post('/scorecards/:id/impact', authMiddleware, h(async req => (await S()).impact(req.params.id, req.body, req.user)));
studio.post('/scorecards/:id/adopt', authMiddleware, h(async req => (await S()).adopt(req.params.id, req.body, req.user)));
studio.post('/scorecards/:id/score', authMiddleware, h(async req => (await S()).score(req.params.id, req.query.v as string, req.body?.input ?? req.body, { user: req.user })));

/** POST /api/v1/score/<scorecard>?v=<version> — body: one input or a list (Risk backtesting / validation). */
export const pub = Router();
pub.post('/score/:scorecard', apiKeyAuthMiddleware, async (req: any, res: any, next: any) => {
  try {
    const no = keyRefusal(req, res, req.apiKey);
    if (no) { res.status(no.status).json({ success: false, error: { code: no.code, message: no.message } }); return; }
    const body = req.body?.input ?? req.body?.data ?? req.body;
    ok(res, await (await S()).score(req.params.scorecard, req.query.v as string, body, { workspaceId: req.apiKey.workspaceId, projectIds: req.apiKey.projectIds }));
  } catch (e) { next(e); }
});
