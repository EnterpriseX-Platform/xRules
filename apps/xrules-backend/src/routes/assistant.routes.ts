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

r.get('/status', authMiddleware, (_req, res) => {
  const p = svc.llmProvider();
  res.json({ success: true, data: { configured: !!p, provider: p, model: p === 'local' ? process.env.LLM_MODEL || null : null } });
});

export default r;
