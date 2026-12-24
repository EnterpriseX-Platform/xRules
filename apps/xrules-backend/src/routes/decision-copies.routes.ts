// Recorded decisions saved to work with (platform/decision-sets.ts). Under Monitor, which can be used in production: that is where the decisions are, and
// a copy of them changes nothing that decides.
//   POST /platform/explore/decisions/data-set  { topicId, name, from, to, outcomes?, reasons?, rows?, pick?: latest | random, seed? }
//   POST /platform/explore/decisions/cases     { topicId, ids, expect?: all | decision }
import { Router } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import { makeCases, makeSet } from '../platform/decision-sets.js';

const h = (fn: (req: any) => Promise<any>) => async (req: any, res: any, next: any) => { try { res.status(201).json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };

const r = Router();
r.use(authMiddleware);
r.post('/data-set', h(req => makeSet(req.body, req.user)));
r.post('/cases', h(req => makeCases(req.body, req.user)));
export default r;
