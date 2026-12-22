// The way of one product from its data to live: what is done, what is missing and who it waits for.
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { journey } from '../platform/journey.js';

const r = Router();
r.get('/journey/:topicId', authMiddleware, async (req: any, res: any, next: any) => { try { res.json({ success: true, data: await journey(req.params.topicId, req.user) }); } catch (e) { next(e); } });
export default r;
