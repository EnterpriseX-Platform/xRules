import { Router, Request, Response, NextFunction } from 'express';
import * as rulesService from '../services/rules.service.js';
import { authMiddleware } from '../middleware/auth.js';
import { prisma } from '../config/database.js';
import { wantsNames } from '../services/view.js';
import { tellRule } from '../platform/rule-events.js';

const router = Router();

router.get('/', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const projectId = req.query.project_id as string;
    const status = req.query.status as string | undefined;

    if (!projectId) {
      res.status(400).json({
        success: false,
        error: { code: 'INVALID_INPUT', message: 'Project ID is required' },
      });
      return;
    }

    const { listAcross } = await import('../platform/scope.js');
    const result = await listAcross(projectId, req.user!, id => rulesService.listRules(id, req.user!, status, wantsNames(req.query)));
    // data table: search, filters, sort and paging on the server (one page goes back)
    const LM = await import('../platform/listmem.js');
    if (LM.wantsEnvelope(req.query as any)) { res.json({ success: true, data: LM.pageRows(result as any[], req.query as any, ['name', 'slug', 'tags']) }); return; }
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.get('/:id', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await rulesService.getRule(req.params.id, req.user!);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.post('/', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // accept camelCase (Studio) and snake_case (public API) field names
    const b = req.body ?? {};
    const result = await rulesService.createRule({ ...b, project_id: b.project_id ?? b.projectId, folder_id: b.folder_id ?? b.folderId }, req.user!);
    res.status(201).json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.put('/:id', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result: any = await rulesService.updateRule(req.params.id, req.body, req.user!);
    // who sends only the lines that changed holds the table: it is sent back only where the rule was changed since they read it
    if (req.body?.definition_lines && !result.changedSince) delete result.definition;
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.delete('/:id', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await rulesService.deleteRule(req.params.id, req.user!);
    res.json({ success: true, data: out });
  } catch (err) { next(err); }
});

router.post('/:id/publish', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await rulesService.publishRule(req.params.id, req.user!);
    void tellRule('rule.published', result.id);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.get('/:id/versions', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await rulesService.getRuleVersions(req.params.id, req.user!);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.post('/:id/restore', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { version } = req.body;
    const result = await rulesService.restoreRuleVersion(req.params.id, version, req.user!);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.post('/:id/discard-draft', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try { res.json({ success: true, data: await rulesService.discardDraft(req.params.id, req.user!) }); } catch (err) { next(err); }
});

// Test cases on the older address (/rules/:id/tests, handled in testcases.routes after this router): only who may edit the
// rule adds or removes its cases. A case is checked by what it tests, not by the rule named in the address.
router.post('/:id/tests', authMiddleware, async (req, _res, next) => {
  try { await (await import('../platform/testing.js')).assertCaseEdit({ ruleId: req.params.id }, req.user!); next(); } catch (err) { next(err); }
});
router.delete('/:id/tests/:testId', authMiddleware, async (req, _res, next) => {
  try {
    const c = await prisma.testCase.findUnique({ where: { id: req.params.testId } });
    if (c) { const T = await import('../platform/testing.js'); await T.assertCaseEdit(c, req.user!); await T.logCases([c], req.user!, 'case.remove'); }
    next();
  } catch (err) { next(err); }
});

// Lock / unlock: a locked rule is changed only by the person who locked it; that person or an administrator releases it.
router.patch('/:id/lock', authMiddleware, async (req, res, next) => {
  try {
    const result = await rulesService.setLock(req.params.id, true, req.user!);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.patch('/:id/unlock', authMiddleware, async (req, res, next) => {
  try {
    const result = await rulesService.setLock(req.params.id, false, req.user!);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

// Resolve a rule by alias within the user's tenant project space (cheap shortcut).
router.get('/by-alias/:alias', authMiddleware, async (req, res, next) => {
  try {
    const projectId = req.query.project_id as string;
    if (!projectId) {
      res.status(400).json({ success: false, error: { code: 'INVALID_INPUT', message: 'project_id required' } });
      return;
    }
    const result = await rulesService.findByAlias(projectId, req.params.alias, req.user!);
    res.json({ success: true, data: result });
  } catch (err) { next(err); }
});

router.get('/:id/used-by', authMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try { const { usedBy } = await import('../platform/scope.js'); res.json({ success: true, data: await usedBy('rule', req.params.id, req.user!) }); } catch (err) { next(err); }
});

export default router;
