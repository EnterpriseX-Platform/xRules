import { Router, Request, Response, NextFunction } from 'express';
import * as apikeysService from '../services/apikeys.service.js';
import { rotateApiKey } from '../services/apikey-life.js';
import { authMiddleware } from '../middleware/auth.js';

const router = Router();

router.get('/', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const workspace = (req.query.workspace as string) || req.user!.tenantId || '';
    const result = await apikeysService.listApiKeys(workspace, req.user!, req.query.project_id as string | undefined, req.query as any);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.post('/', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await apikeysService.createApiKey(req.body, req.user!);
    res.status(201).json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.put('/:id', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try { res.json({ success: true, data: await apikeysService.updateApiKey(req.params.id, req.body, req.user!, req.tenant?.id) }); } catch (err) { next(err); }
});

// a new key with the limits of this one, which goes on working for the days asked for
router.post('/:id/rotate', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try { res.status(201).json({ success: true, data: await rotateApiKey(req.params.id, req.body ?? {}, req.user!, req.tenant?.id) }); } catch (err) { next(err); }
});

router.delete('/:id', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    await apikeysService.deleteApiKey(req.params.id, req.user!, req.tenant?.id);
    res.json({ success: true });
  } catch (err) { next(err); }
});

export default router;
