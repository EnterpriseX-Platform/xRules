import { Router, Request, Response, NextFunction } from 'express';
import * as executionsService from '../services/executions.service.js';
import { authMiddleware } from '../middleware/auth.js';

const router = Router();

router.get('/', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await executionsService.listExecutions(
      req.query as any,
      req.user!,
      req.tenant!,
    );
    // the data table asks for one page and the total of all matching rows
    if (req.query.with_total) return void res.json({ success: true, data: { rows: result.data, total: result.meta.total } });
    res.json({ success: true, ...result });
  } catch (err) { next(err); }
});

export default router;
