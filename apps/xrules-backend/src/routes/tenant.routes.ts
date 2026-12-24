// Current tenant (from X-Tenant) — settings and members.
import { Router, type Request, type Response, type NextFunction } from 'express';
import { prisma } from '../config/database.js';
import { authMiddleware } from '../middleware/auth.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { cleanPath, withGates } from '../platform/promotion.js';
import { askedMaxDays } from '../services/apikey-life.js';
import { changeKeep, heldBy, keepFor, keepView, saveKeep } from '../platform/retention.js';
import { cleanZone, forgetZones } from '../platform/decision-day.js';

const r = Router();
const ROLES = ['OWNER', 'ADMIN', 'INTEGRATOR', 'MEMBER', 'VIEWER'] as const;
const h = (fn: (req: Request, res: Response) => Promise<any>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
const isAdmin = (req: Request) => req.tenant!.role === 'OWNER' || req.tenant!.role === 'ADMIN';
function needAdmin(req: Request) { if (!isAdmin(req)) throw new ForbiddenError('Tenant owner or admin only'); }

r.use(authMiddleware);

r.get('/', h(async (req, res) => {
  const t = req.tenant!;
  const w = await prisma.workspace.findUnique({ where: { id: t.id }, include: { _count: { select: { projects: { where: { kind: 'DECISION' } } as any, members: true, apiKeys: true } } } });
  const perms: any = { admin: t.role === 'OWNER' || t.role === 'ADMIN', integrate: ['OWNER', 'ADMIN', 'INTEGRATOR'].includes(t.role), write: t.role !== 'VIEWER', approve: !!t.canApprove || t.role === 'OWNER' || t.role === 'ADMIN', tune: !!t.canTune || t.role === 'OWNER' || t.role === 'ADMIN' };
  // teams and permissions (Organization settings > Teams): when the user is in a team, the team rights decide
  const access: any = await (await import('../services/access.service.js')).mine(t.id, req.user!);
  const bgv = await (await import('../services/breakglass.service.js')).view(t.id, req.user!).catch(() => null);
  access.breakGlass = !!bgv?.me; access.fixSession = bgv?.active || null;
  if (access.teams.length) {
    const has = (a: string, x: string) => (access.rights as any)[a]?.includes(x);
    perms.integrate = has('integration', 'edit'); perms.write = Object.values(access.rights).some((l: any) => l.includes('edit'));
    perms.approve = Object.values(access.rights).some((l: any) => l.includes('approve')); perms.tune = has('live_params', 'propose');
    perms.release = has('release', 'release'); perms.models = has('models', 'edit'); perms.audit = has('audit', 'view');
  } else { perms.release = perms.admin; perms.models = perms.integrate; perms.audit = true; }
  res.json({ success: true, data: { id: w!.id, slug: w!.slug, name: w!.name, description: w!.description, plan: w!.plan.toLowerCase(), role: t.role, perms, access, environment: (process.env.XRULES_ENV || 'UAT').toUpperCase(),
    requireApproval: (w!.settings as any)?.requireApproval !== false, approvalDays: (w!.settings as any)?.approvalDays ?? null, apiKeyMaxDays: (w!.settings as any)?.apiKeyMaxDays ?? null, ...keepView(await keepFor(w!.id)), apps: (w!.settings as any)?.apps || null, locale: (w!.settings as any)?.locale || 'en-GB', currency: (w!.settings as any)?.currency || '', timeZone: (w!.settings as any)?.timeZone || '', promotionPath: (w!.settings as any)?.promotionPath ? withGates((w!.settings as any).promotionPath, w!.settings) : null, promotionPathByProject: Object.fromEntries(Object.entries<any>((w!.settings as any)?.promotionPathByProject || {}).map(([k, v]) => [k, v && withGates(v, w!.settings)])), testing: await (await import('../services/testmode.service.js')).flags(w!.id), actor: (req.user as any)?.actor || null, projectCount: w!._count.projects, memberCount: w!._count.members, apiKeyCount: w!._count.apiKeys, createdAt: w!.createdAt.toISOString() } });
}));

/**
 * Safety switches (approval required, self-approval in testing mode, act-as, teams decide permissions): a change needs
 * `confirm: true` in the body (the screen's typed confirm) and is written to the audit trail with before and after.
 */
async function riskyToggle(req: any, name: string, before: boolean, after: boolean) {
  if (before === after) return;
  if (req.body?.confirm !== true) { const { AppError } = await import('../utils/errors.js'); throw new AppError('CONFIRM_REQUIRED', `Changing "${name}" needs confirmation`, 428); }
  await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: `tenant.safety.${name}`, resource: 'member', resourceId: req.tenant!.id, details: { setting: name, before, after, reason: req.body?.reason ?? null } } }).catch(() => {});
}

r.put('/', h(async (req, res) => {
  needAdmin(req);
  const { name, description, requireApproval, locale, currency } = req.body ?? {};
  // days until a request for approval is due; null = no date
  const days = req.body?.approvalDays === undefined ? undefined : req.body.approvalDays === null || req.body.approvalDays === '' ? null : Number(req.body.approvalDays);
  if (days != null && !(Number.isInteger(days) && days >= 1 && days <= 90)) throw new ValidationError('A request for approval is due after 1 to 90 days, or never');
  const keyDays = askedMaxDays(req.body?.apiKeyMaxDays);
  if (name !== undefined && !String(name).trim()) throw new ValidationError('Name is required');
  const cur = await prisma.workspace.findUnique({ where: { id: req.tenant!.id }, select: { settings: true } });
  const keep = { asked: req.body?.keepDecisionsDays, userId: req.user!.userId, acting: !!(req.user as any).actor, confirm: req.body?.confirm === true, reason: req.body?.reason };
  changeKeep(await keepFor(req.tenant!.id), keep);   // refused before anything is saved
  if (requireApproval !== undefined) await riskyToggle(req, 'requireApproval', (cur?.settings as any)?.requireApproval !== false, !!requireApproval);
  // switched on: steps that ran without approval until now keep running as they are today, as a version
  if (requireApproval && (cur?.settings as any)?.requireApproval === false) {
    const kept = await (await import('../platform/served.js')).keepWhatRuns(req.tenant!.id, req.user!.userId);
    if (kept.rules.length || kept.flows.length) await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: 'tenant.approval_on.kept_live', resource: 'workspace', resourceId: req.tenant!.id, details: kept as any } as any });
  }
  // locale (dates, numbers) and currency (money words in templates) are the organization's own
  if (locale !== undefined) { try { new Intl.DateTimeFormat(String(locale)); } catch { throw new ValidationError(`"${locale}" is not a locale`); } }
  // the day it is for a decision that names none; '' = the zone of the server
  const zone = req.body?.timeZone === undefined ? undefined : cleanZone(req.body.timeZone);
  const touched = zone !== undefined || days !== undefined || keyDays !== undefined || requireApproval !== undefined || locale !== undefined || currency !== undefined;
  const settings = !touched ? undefined : { ...((cur?.settings as any) || {}), ...(requireApproval !== undefined && { requireApproval: !!requireApproval }), ...(days !== undefined && { approvalDays: days }), ...(keyDays !== undefined && { apiKeyMaxDays: keyDays }), ...(zone !== undefined && { timeZone: zone }), ...(locale !== undefined && { locale: String(locale) }), ...(currency !== undefined && { currency: String(currency).trim().toUpperCase().slice(0, 8) }) };
  const save = {  where: { id: req.tenant!.id }, data: { ...(name !== undefined && { name: String(name).trim() }), ...(description !== undefined && { description }), ...(settings && { settings }) } };
  // how long decisions are kept has a row of its own (retention.ts), so no other save of the settings can bring back a period that was cleared
  const [w, kept] = await prisma.$transaction(async tx => [await tx.workspace.update(save), await saveKeep(tx, req.tenant!.id, keep)] as const);
  const was = (cur?.settings as any)?.approvalDays ?? null; if (days !== undefined && days !== was) await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: 'tenant.approval_days', resource: 'member', resourceId: req.tenant!.id, details: { before: was, after: days } } }).catch(() => {});
  const wasKeys = (cur?.settings as any)?.apiKeyMaxDays ?? null; if (keyDays !== undefined && keyDays !== wasKeys) await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: 'tenant.api_key_days', resource: 'member', resourceId: req.tenant!.id, details: { before: wasKeys, after: keyDays } } }).catch(() => {});
  const there = (cur?.settings as any)?.timeZone || ''; if (zone !== undefined) forgetZones();
  if (zone !== undefined && zone !== there) await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: 'tenant.time_zone', resource: 'member', resourceId: req.tenant!.id, details: { before: there, after: zone } } }).catch(() => {});
  res.json({ success: true, data: { id: w.id, slug: w.slug, name: w.name, description: w.description, requireApproval: (w.settings as any)?.requireApproval !== false, approvalDays: (w.settings as any)?.approvalDays ?? null, apiKeyMaxDays: (w.settings as any)?.apiKeyMaxDays ?? null, ...keepView(kept) } });
}));
/** Simulations on past decisions that hold back records the organization would have removed by now (Admin > Safety). */
r.get('/decisions-held', h(async (req, res) => { needAdmin(req); res.json({ success: true, data: await heldBy(req.tenant!.id) }); }));

// ---- Deleted items (Organization settings › Deleted items): every soft-deleted project, product, rule, flow and API, with Restore.
// Admins restore anything; the person who deleted an item may restore it (Undo).
r.get('/deleted', h(async (req, res) => { needAdmin(req); res.json({ success: true, data: await (await import('../services/trash.service.js')).list(req.tenant!.id) }); }));
r.post('/deleted/restore', h(async (req, res) => {
  const ref = String(req.body?.ref || '');
  if (!isAdmin(req)) {
    const [type, id] = ref.split(':');
    const d = type === 'item' ? await prisma.deletedItem.findFirst({ where: { id, workspaceId: req.tenant!.id } }) : null;
    if (!d || d.deletedBy !== ((req.user as any)?.email || req.user!.userId)) throw new ForbiddenError('Only an admin, or the person who deleted it, can restore it');
  }
  res.json({ success: true, data: await (await import('../services/trash.service.js')).restore(req.tenant!.id, ref, req.user!) });
}));

// ---- Promotion path: the stages a release moves through (any number, names, order, rules); per-project override
r.put('/promotion-path', h(async (req, res) => {
  needAdmin(req);
  const stages = Array.isArray(req.body?.stages) ? req.body.stages : null;
  if (!stages) throw new ValidationError('stages must be a list');
  const clean = cleanPath(stages);
  const cur = await prisma.workspace.findUnique({ where: { id: req.tenant!.id }, select: { settings: true } });
  const st: any = { ...((cur?.settings as any) || {}) };
  const projectId = req.body?.projectId ? String(req.body.projectId) : '';
  if (projectId) st.promotionPathByProject = { ...(st.promotionPathByProject || {}), [projectId]: clean.length ? clean : undefined };
  else st.promotionPath = clean;
  await prisma.workspace.update({ where: { id: req.tenant!.id }, data: { settings: st } });
  await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: 'tenant.promotion_path.update', resource: 'member', resourceId: req.tenant!.id, details: { projectId: projectId || null, stages: clean as any } } });
  res.json({ success: true, data: clean });
}));

// ---- Apps (Organization settings › Apps): which apps the launcher offers and the rights each needs (overrides the default mapping)
r.put('/apps', h(async (req, res) => {
  needAdmin(req);
  const body = req.body?.apps ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('apps must be an object keyed by app id');
  const ids = ['studio', 'models', 'approvals', 'integration', 'release', 'monitor', 'audit', 'admin'];
  const clean: any = {};
  for (const [k, v] of Object.entries<any>(body)) {
    if (!ids.includes(k)) throw new ValidationError(`Unknown app "${k}"`);
    clean[k] = { ...(v?.hidden !== undefined && { hidden: !!v.hidden }), ...(Array.isArray(v?.need) && { need: v.need.filter((n: any) => Array.isArray(n) && typeof n[0] === 'string' && Array.isArray(n[1])).map((n: any) => [n[0], n[1].map(String)]) }) };
  }
  const cur = await prisma.workspace.findUnique({ where: { id: req.tenant!.id }, select: { settings: true } });
  await prisma.workspace.update({ where: { id: req.tenant!.id }, data: { settings: { ...((cur?.settings as any) || {}), apps: clean } } });
  await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: 'tenant.apps.update', resource: 'member', resourceId: req.tenant!.id, details: clean } });
  res.json({ success: true, data: clean });
}));

// ---- AI models (Organization settings › AI models): tenant owner/admin or System Administrator; keys never returned
async function needAiAdmin(req: Request) {
  if (isAdmin(req)) return;
  const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { isSystemAdmin: true } });
  if (!me?.isSystemAdmin) throw new ForbiddenError('Organization admin or System Administrator only');
}
r.get('/ai-models', h(async (req, res) => { await needAiAdmin(req); res.json({ success: true, data: await (await import('../services/ai-models.service.js')).get(req.tenant!.id) }); }));
r.put('/ai-models', h(async (req, res) => {
  await needAiAdmin(req);
  if ((req.user as any).actor) throw new ForbiddenError('Return to your own account first');
  res.json({ success: true, data: await (await import('../services/ai-models.service.js')).save(req.tenant!.id, req.user!.userId, String(req.user!.email || req.user!.userId), req.body || {}) });
}));
r.post('/ai-models/test', h(async (req, res) => { await needAiAdmin(req); res.json({ success: true, data: await (await import('../services/ai-models.service.js')).test(req.tenant!.id, req.body || {}) }); }));

// ---- testing aids (non-PROD only; tenant owner or System Administrator sets them)
r.get('/testing', h(async (req, res) => {
  const tm = await import('../services/testmode.service.js');
  res.json({ success: true, data: { available: !tm.isProd(), ...(await tm.flags(req.tenant!.id)) } });
}));
r.put('/testing', h(async (req, res) => {
  const tm = await import('../services/testmode.service.js');
  if (tm.isProd()) throw new ForbiddenError('Testing aids are not available in production');
  if ((req.user as any).actor) throw new ForbiddenError('Return to your own account first');
  const me = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { isSystemAdmin: true } });
  if (req.tenant!.role !== 'OWNER' && !me?.isSystemAdmin) throw new ForbiddenError('Tenant owner only');
  const cur = await prisma.workspace.findUnique({ where: { id: req.tenant!.id }, select: { settings: true } });
  const s: any = { ...((cur?.settings as any) || {}) }; const b = req.body ?? {}; const changed: any = {};
  const was = await tm.flags(req.tenant!.id);
  for (const k of ['testingMode', 'allowActAs', 'actAsApprovalsCount'] as const) if (b[k] !== undefined) { await riskyToggle(req, k, (was as any)[k], !!b[k]); s[k] = !!b[k]; changed[k] = s[k]; }
  await prisma.workspace.update({ where: { id: req.tenant!.id }, data: { settings: s } });
  await prisma.auditLog.create({ data: { workspaceId: req.tenant!.id, userId: req.user!.userId, action: 'tenant.testing.update', resource: 'member', resourceId: req.tenant!.id, details: changed } });
  res.json({ success: true, data: { available: true, ...(await tm.flags(req.tenant!.id)) } });
}));

// ---- teams and permissions (stable: GET /tenant/access/can?area=&action=&projectId=&product=&resourceType=&resourceId=)
const ACC = () => import('../services/access.service.js');
r.get('/access', h(async (req, res) => { const a = await ACC(); const cfg = await a.getConfig(req.tenant!.id); const m = a.describeModel(cfg.model);
  res.json({ success: true, data: { ...cfg, areas: m.areas.map(x => x.key), actions: m.actions.map(x => x.key), modelView: m, warnings: a.submitApproveOverlaps(cfg.teams), defaults: a.defaultTeams(), products: await a.productsIn(req.tenant!.id), resources: await a.resourcesIn(req.tenant!.id, ['OWNER', 'ADMIN'].includes(req.tenant!.role) ? undefined : req.user!) } }); }));
r.get('/access/usage', h(async (req, res) => { const a = await ACC(); const q = req.query as any; res.json({ success: true, data: a.usage(await a.getConfig(req.tenant!.id), q.kind === 'action' ? 'action' : 'area', String(q.key || '')) }); }));
const saveAccess = h(async (req, res) => { needAdmin(req);
  if (req.body?.enabled !== undefined) { const prev = await (await ACC()).getConfig(req.tenant!.id); await riskyToggle(req, 'useTeams', !!(prev as any).enabled, !!req.body.enabled); }
  res.json({ success: true, data: await (await ACC()).saveConfig(req.tenant!.id, req.body, req.user!) }); });
r.put('/access', saveAccess);
r.post('/access', saveAccess);
// what the signed-in user may do (built-in and custom areas/actions, capabilities): for external systems and flows
r.get('/me/permissions', h(async (req, res) => { res.json({ success: true, data: await (await ACC()).mine(req.tenant!.id, req.user!) }); }));
r.get('/access/capable', h(async (req, res) => { const q = req.query as any; res.json({ success: true, data: await (await ACC()).capable(req.user!, q.capability, { workspaceId: req.tenant!.id, area: q.area || undefined, projectId: q.projectId || undefined, product: q.product || undefined, resourceType: q.resourceType || undefined, resourceId: q.resourceId || undefined }) }); }));
r.get('/access/mine', h(async (req, res) => { res.json({ success: true, data: await (await ACC()).mine(req.tenant!.id, req.user!) }); }));
r.get('/access/can', h(async (req, res) => {
  const q = req.query as any; const m = (await ACC()).describeModel((await (await ACC()).getConfig(req.tenant!.id)).model);
  if (!m.areas.some(x => x.key === q.area) || !m.actions.some(x => x.key === q.action)) throw new ValidationError('Name an area and an action, for example area=products&action=approve');
  res.json({ success: true, data: await (await ACC()).can(req.user!, q.area, q.action, { workspaceId: req.tenant!.id, projectId: q.projectId || undefined, product: q.product || undefined, resourceType: q.resourceType || undefined, resourceId: q.resourceId || undefined }) });
}));

// ---- a platform operator inside this tenant (Enter tenant): the banner reads this; End leaves
r.get('/platform-entry', h(async (req, res) => { res.json({ success: true, data: await (await import('../services/platform.service.js')).activeEntry(req.tenant!.id, req.user!.userId) }); }));
r.post('/platform-entry/end', h(async (req, res) => { res.json({ success: true, data: await (await import('../services/platform.service.js')).exit(req.tenant!.id, req.user!.userId, (req.user as any).email || '') }); }));

// ---- System Administrator (break-glass) and fix sessions
const BG = () => import('../services/breakglass.service.js');
r.get('/breakglass', h(async (req, res) => { res.json({ success: true, data: await (await BG()).view(req.tenant!.id, req.user!) }); }));
r.post('/breakglass', h(async (req, res) => { res.json({ success: true, data: await (await BG()).configure(req.tenant!.id, req.body, req.user!) }); }));
r.post('/fix-sessions', h(async (req, res) => { res.status(201).json({ success: true, data: await (await BG()).start(req.tenant!.id, req.body, req.user!) }); }));
r.post('/fix-sessions/emergency-fix', h(async (req, res) => { res.status(201).json({ success: true, data: await (await BG()).emergencyFix(req.body, req.user!) }); }));
r.post('/fix-sessions/emergency-revert', h(async (req, res) => { res.json({ success: true, data: await (await BG()).emergencyRevert(req.body, req.user!) }); }));
r.post('/fix-sessions/:id/confirm', h(async (req, res) => { res.json({ success: true, data: await (await BG()).confirm(req.tenant!.id, req.params.id, req.user!) }); }));
r.post('/fix-sessions/:id/end', h(async (req, res) => { res.json({ success: true, data: await (await BG()).end(req.tenant!.id, req.params.id, req.user!) }); }));

r.get('/members', h(async (req, res) => {
  const ms = await prisma.workspaceMember.findMany({ where: { workspaceId: req.tenant!.id }, include: { user: true }, orderBy: { createdAt: 'asc' } });
  res.json({ success: true, data: ms.map(m => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role, canApprove: m.canApprove || m.role === 'OWNER' || m.role === 'ADMIN', canTune: (m as any).canTune || m.role === 'OWNER' || m.role === 'ADMIN', joinedAt: m.createdAt.toISOString() })) });
}));

async function owners(workspaceId: string) { return prisma.workspaceMember.count({ where: { workspaceId, role: 'OWNER' } }); }

r.post('/members', h(async (req, res) => {
  needAdmin(req);
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  const role = String(req.body?.role ?? 'MEMBER').toUpperCase() as typeof ROLES[number];
  if (!email) throw new ValidationError('Email is required');
  if (!ROLES.includes(role)) throw new ValidationError(`Role must be one of ${ROLES.join(', ')}`);
  if (role === 'OWNER' && req.tenant!.role !== 'OWNER') throw new ForbiddenError('Only an owner can add owners');
  let user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  let tempPassword: string | undefined;
  if (!user) {
    const { tempPassword: gen } = await import('../services/admin.service.js');
    const bcrypt = (await import('bcryptjs')).default;
    tempPassword = gen();
    user = await prisma.user.create({ data: { email, name: email.split('@')[0], password: await bcrypt.hash(tempPassword, 10) } });
  }
  const exists = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: req.tenant!.id, userId: user.id } } });
  if (exists) throw new ValidationError(`${email} is already a member`);
  if (!tempPassword) await (await import('../services/admin.service.js')).assertNoOtherOrg(user.id, email);
  const m = await prisma.workspaceMember.create({ data: { workspaceId: req.tenant!.id, userId: user.id, role } });
  await (await import('../services/governance.service.js')).auditWorkspace(req.tenant!.id, req.user!.userId, 'member.add', user.id, { email: user.email, role });
  res.status(201).json({ success: true, data: { userId: user.id, name: user.name, email: user.email, role: m.role, tempPassword } });
}));

r.put('/members/:userId', h(async (req, res) => {
  needAdmin(req);
  const t = req.tenant!;
  const m = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: t.id, userId: req.params.userId } } });
  if (!m) throw new NotFoundError('Member');
  const data: any = {};
  if (req.body?.role !== undefined) {
    const role = String(req.body.role).toUpperCase() as typeof ROLES[number];
    if (!ROLES.includes(role)) throw new ValidationError(`Role must be one of ${ROLES.join(', ')}`);
    if ((m.role === 'OWNER' || role === 'OWNER') && t.role !== 'OWNER') throw new ForbiddenError('Only an owner can change owners');
    if (m.role === 'OWNER' && role !== 'OWNER' && (await owners(t.id)) <= 1) throw new ValidationError('A tenant needs at least one owner');
    if (role !== 'OWNER' && role !== 'ADMIN') await (await import('../services/breakglass.service.js')).assertNotLast(t.id, m.userId);
    data.role = role;
  }
  if (req.body?.canApprove !== undefined) data.canApprove = !!req.body.canApprove;
  if (req.body?.canTune !== undefined) data.canTune = !!req.body.canTune;
  const u = await prisma.workspaceMember.update({ where: { id: m.id }, data });
  const who = await prisma.user.findUnique({ where: { id: m.userId }, select: { email: true } });
  await (await import('../services/governance.service.js')).auditWorkspace(t.id, req.user!.userId, 'member.update', m.userId, { email: who?.email, from: { role: m.role, canApprove: m.canApprove, canTune: (m as any).canTune }, to: data });
  res.json({ success: true, data: { userId: u.userId, role: u.role, canApprove: u.canApprove, canTune: (u as any).canTune } });
}));

r.delete('/members/:userId', h(async (req, res) => {
  const t = req.tenant!;
  const self = req.params.userId === req.user!.userId;
  if (!self) needAdmin(req);                       // anyone may leave; admins remove others
  const m = await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: t.id, userId: req.params.userId } } });
  if (!m) throw new NotFoundError('Member');
  if (m.role === 'OWNER' && !self && t.role !== 'OWNER') throw new ForbiddenError('Only an owner can remove owners');
  if (m.role === 'OWNER' && (await owners(t.id)) <= 1) throw new ValidationError('A tenant needs at least one owner');
  await (await import('../services/breakglass.service.js')).assertNotLast(t.id, m.userId);
  await (await import('../services/breakglass.service.js')).dropMember(t.id, m.userId);
  const u = await prisma.user.findUnique({ where: { id: m.userId }, select: { email: true, name: true } });
  const access = await prisma.projectMember.findMany({ where: { userId: m.userId, project: { workspaceId: t.id } }, select: { projectId: true, role: true } });
  await prisma.$transaction([
    prisma.memberRemoval.create({ data: { workspaceId: t.id, userId: m.userId, email: u?.email || '', name: u?.name, role: m.role, canApprove: m.canApprove, projectAccess: access as any, removedBy: req.user!.userId } }),
    prisma.projectMember.deleteMany({ where: { userId: m.userId, project: { workspaceId: t.id } } }),
    prisma.workspaceMember.delete({ where: { id: m.id } }),
  ]);
  await (await import('../services/governance.service.js')).auditWorkspace(t.id, req.user!.userId, 'member.remove', m.userId, { email: u?.email, role: m.role });
  res.json({ success: true, data: { removed: m.userId } });
}));

r.get('/members/removed', h(async (req, res) => {
  needAdmin(req);
  const rows = await prisma.memberRemoval.findMany({ where: { workspaceId: req.tenant!.id, restoredAt: null }, orderBy: { removedAt: 'desc' }, take: 200 });
  const by = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map(r => r.removedBy))] } }, select: { id: true, email: true } });
  res.json({ success: true, data: rows.map(r => ({ id: r.id, userId: r.userId, email: r.email, name: r.name, role: r.role, removedAt: r.removedAt, removedBy: by.find(b => b.id === r.removedBy)?.email || null })) });
}));

r.post('/members/removed/:id/restore', h(async (req, res) => {
  needAdmin(req);
  const t = req.tenant!;
  const rec = await prisma.memberRemoval.findFirst({ where: { id: req.params.id, workspaceId: t.id, restoredAt: null } });
  if (!rec) throw new NotFoundError('Removed member');
  if (rec.role === 'OWNER' && t.role !== 'OWNER') throw new ForbiddenError('Only an owner can restore owners');
  await (await import('../services/admin.service.js')).assertNoOtherOrg(rec.userId, rec.email);
  const access = (rec.projectAccess as any[]) || [];
  const live = await prisma.project.findMany({ where: { id: { in: access.map(a => a.projectId) }, workspaceId: t.id }, select: { id: true } });
  await prisma.$transaction([
    prisma.workspaceMember.create({ data: { workspaceId: t.id, userId: rec.userId, role: rec.role as any, canApprove: rec.canApprove } }),
    ...access.filter(a => live.some(p => p.id === a.projectId)).map(a => prisma.projectMember.create({ data: { projectId: a.projectId, userId: rec.userId, role: a.role } })),
    prisma.memberRemoval.update({ where: { id: rec.id }, data: { restoredAt: new Date() } }),
  ]);
  res.json({ success: true, data: { restored: rec.userId } });
}));

export default r;
