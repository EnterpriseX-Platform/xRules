// The way of one product from its data to live: what is done, what is missing and who it waits for.
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { journey, journeys, waitsOn } from '../platform/journey.js';
import { sentAgain } from '../platform/sent-again.js';

const r = Router();
r.get('/journey/:topicId', authMiddleware, async (req: any, res: any, next: any) => { try { res.json({ success: true, data: await journey(req.params.topicId, req.user) }); } catch (e) { next(e); } });
r.get('/journeys', authMiddleware, async (req: any, res: any, next: any) => { try { res.json({ success: true, data: await journeys(String(req.query.project_id), req.user) }); } catch (e) { next(e); } });
r.get('/waiting/:type/:id', authMiddleware, async (req: any, res: any, next: any) => { try { res.json({ success: true, data: await waitsOn(req.params.type, req.params.id, req.user) }); } catch (e) { next(e); } });
r.post('/sent-again', authMiddleware, async (req: any, res: any, next: any) => { try { res.json({ success: true, data: await sentAgain(req.body || {}, req.user) }); } catch (e) { next(e); } });
export default r;
