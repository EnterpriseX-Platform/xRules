import { Router } from 'express';
import * as svc from '../services/assistant.service.js';
import { authMiddleware } from '../middleware/auth.js';

const r = Router();

r.post('/chat', authMiddleware, async (req, res, next) => {
  try {
    const { projectId, messages, provider, model, topicId } = req.body || {};
    const out = await svc.chat(projectId, messages, req.user!, { provider, model, topicId });
    res.json({ success: true, data: out });
  } catch (e) { next(e); }
});

r.post('/task', authMiddleware, async (req, res, next) => {
  try { res.json({ success: true, data: await svc.task(req.body || {}, req.user!) }); } catch (e) { next(e); }
});

r.get('/status', authMiddleware, async (req, res, next) => {
  try {
    const c = await (await import('../services/ai-models.service.js')).resolve((req as any).tenant?.id, 'assistant');
    res.json({ success: true, data: { configured: !!c, source: c?.source || null, connection: c?.name || null, provider: c?.provider || null, model: c?.model || null } });
  } catch (e) { next(e); }
});

export default r;
