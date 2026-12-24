import { Router, type Request, type Response, type NextFunction } from 'express';
import * as projectsService from '../services/projects.service.js';
import { endFreeze, getFreeze, setFreeze } from '../services/freeze.js';
import { authMiddleware } from '../middleware/auth.js';

// Tenant + project role are already checked by tenantGuard (req.tenant / req.projectRole).
const router = Router();
const h = (fn: (req: Request, res: Response) => Promise<any>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
router.use(authMiddleware);

router.get('/', h(async (req, res) => { res.json({ success: true, data: await projectsService.listProjects(req.user!.userId, req.tenant!) }); }));
router.get('/_deleted', h(async (req, res) => { if (!['OWNER', 'ADMIN'].includes(String(req.tenant!.role))) return res.status(403).json({ success: false, error: 'Admins only' }); res.json({ success: true, data: await projectsService.listDeletedProjects(req.tenant!) }); }));
router.post('/:id/restore', h(async (req, res) => { if (!['OWNER', 'ADMIN'].includes(String(req.tenant!.role))) return res.status(403).json({ success: false, error: 'Admins only' }); await projectsService.restoreProject(req.params.id, req.tenant!, req.user!); res.json({ success: true }); }));
router.get('/:id', h(async (req, res) => { res.json({ success: true, data: await projectsService.getProject(req.params.id, req.user!.userId, req.tenant!) }); }));
router.post('/', h(async (req, res) => { res.status(201).json({ success: true, data: await projectsService.createProject(req.body ?? {}, req.user!, req.tenant!) }); }));
router.put('/:id', h(async (req, res) => { res.json({ success: true, data: await projectsService.updateProject(req.params.id, req.body ?? {}, req.user!, req.tenant!) }); }));
router.delete('/:id', h(async (req, res) => { await projectsService.deleteProject(req.params.id, req.tenant!, req.user!); res.json({ success: true }); }));

router.get('/:id/members', h(async (req, res) => { res.json({ success: true, data: await projectsService.listProjectMembers(req.params.id, req.tenant!) }); }));
router.put('/:id/members/:userId', h(async (req, res) => {
  res.json({ success: true, data: await projectsService.setProjectMember(req.params.id, req.params.userId, req.body?.role ?? null, req.tenant!, req.user!) });
}));
router.delete('/:id/members/:userId', h(async (req, res) => {
  res.json({ success: true, data: await projectsService.setProjectMember(req.params.id, req.params.userId, null, req.tenant!, req.user!) });
}));

// from one day to another the rules stay as they are (services/freeze.ts); setting and ending one is for administrators of the project
router.get('/:id/freeze', h(async (req, res) => { res.json({ success: true, data: await getFreeze(req.params.id, req.user!) }); }));
router.put('/:id/freeze', h(async (req, res) => { res.json({ success: true, data: await setFreeze(req.params.id, req.body ?? {}, req.user!) }); }));
router.delete('/:id/freeze', h(async (req, res) => { res.json({ success: true, data: await endFreeze(req.params.id, req.user!) }); }));

export default router;
