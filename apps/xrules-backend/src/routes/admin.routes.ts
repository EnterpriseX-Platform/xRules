import { Router, Request, Response, NextFunction } from 'express';
import { authMiddleware } from '../middleware/auth.js';
import * as admin from '../services/admin.service.js';
import { ForbiddenError } from '../utils/errors.js';

const router = Router();
router.use(authMiddleware, async (req: Request, _res: Response, next: NextFunction) => {
  if ((req.user as any).actor) { next(new ForbiddenError('Return to your own account first')); return; }
  try { await admin.assertSystemAdmin(req.user!.userId); next(); } catch (e) { next(e); }
});
const h = (fn: (req: Request) => Promise<any>, code = 200) => async (req: Request, res: Response, next: NextFunction) => {
  try { res.status(code).json({ success: true, data: await fn(req) }); } catch (e) { next(e); }
};
/** Saved formulas and conditions written in JavaScript that is not read any more. */
router.get('/expressions', h(async () => (await import('../services/expression-check.js')).unreadable()));
router.get('/orgs', h(() => admin.listOrgs()));
router.post('/orgs', h(req => admin.createOrg(req.body), 201));
router.get('/orgs/:id', h(req => admin.getOrg(req.params.id)));
router.patch('/orgs/:id', h(req => admin.updateOrg(req.params.id, req.body)));
router.get('/users', h(() => admin.listUsers()));
router.get('/users-table', h(() => admin.usersTable()));
router.post('/users/invite', h(async req => { const r = await admin.inviteUser(req.body || {}); await (await P()).audit(who(req).email, 'user.invite', r.email, { workspaceId: req.body?.workspaceId, teamId: req.body?.teamId || null }); return r; }, 201));
router.post('/users/:id/reset-link', h(async req => { const r = await admin.resetLink(req.params.id, req.body?.tenantCode); await (await P()).audit(who(req).email, 'user.reset_link', req.params.id); return r; }));
router.post('/users/:id/remove-from-tenant', h(async req => { const r = await admin.removeFromTenant(req.params.id, String(req.body?.workspaceId)); await (await P()).audit(who(req).email, 'user.remove_from_tenant', req.params.id, { workspaceId: r.workspaceId, role: r.role }); return r; }));
router.post('/users/:id/restore-to-tenant', h(async req => { const r = await admin.restoreToTenant(req.params.id, String(req.body?.workspaceId), String(req.body?.role || 'MEMBER')); await (await P()).audit(who(req).email, 'user.restore_to_tenant', req.params.id, { workspaceId: r.workspaceId }); return r; }));
router.patch('/users/:id', h(req => admin.updateUser(req.params.id, req.body, req.user!.userId)));
router.post('/users/:id/move', h(req => admin.moveUser(req.params.id, req.body)));
router.post('/users/:id/reset-password', h(req => admin.resetPassword(req.params.id)));
router.get('/settings', h(() => admin.getSettings()));
router.put('/settings', h(req => admin.setSettings(req.body || {})));
// ---- platform administration (/admin): tenants, health, operators, audit, Enter tenant
const P = () => import('../services/platform.service.js');
const who = (req: Request) => ({ userId: req.user!.userId, email: (req.user as any).email || '' });
router.get('/overview', h(async () => (await P()).overview()));
router.get('/tenants', h(async () => (await P()).tenants()));
router.post('/tenants', h(async req => { const r = await admin.createOrg(req.body); await (await P()).audit(who(req).email, 'tenant.create', r.slug, { owner: r.ownerEmail }); return r; }, 201));
router.get('/tenants/:code', h(async req => (await P()).tenant(req.params.code)));
router.put('/tenants/:code', h(async req => (await P()).updateTenant(req.params.code, req.body || {}, who(req))));
router.post('/tenants/:code/enter', h(async req => (await P()).enter(req.params.code, req.body || {}, who(req))));
router.post('/tenants/:code/enter/:id/approve', h(async req => (await P()).approve(req.params.code, req.params.id, who(req))));
router.get('/health', h(async () => (await P()).health()));
router.get('/operators', h(async () => (await P()).operators()));
router.post('/operators', h(async req => (await P()).setOperator(String(req.body?.email || ''), req.body?.on !== false, who(req))));
router.post('/operators/invite', h(async req => (await P()).inviteOperator(req.body || {}, who(req)), 201));
router.get('/audit', h(async () => (await P()).auditList()));

export default router;
