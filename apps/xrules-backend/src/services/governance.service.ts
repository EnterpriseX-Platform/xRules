// Reviews / approvals. Publishing is blocked until an approved review exists when the project
// requires review (project setting via env XRULES_REQUIRE_REVIEW=1 for now, per environment).
import { contentOf } from './live-version.js';
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess } from './_access.js';
import type { AuthUser } from '../middleware/auth.js';

// Approval before going live is on unless the organization turns it off (Organization settings › General).
export async function reviewRequired(projectId: string) {
  if (process.env.XRULES_REQUIRE_REVIEW === '0') return false;
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspace: { select: { settings: true } } } });
  return (p?.workspace?.settings as any)?.requireApproval !== false;
}

// what an approval covers: the content only (a review-state flag changing is not an edit)
// keys in a stable order: a stored snapshot comes back from jsonb with its keys reordered, so a snapshot built
// here ({ method, path, graph }) never equalled the stored one and an approved API could not go live
const stable = (v: any): any => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' && !(v instanceof Date) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v;
function content(snap: any) { return JSON.stringify(stable(snap?.definition ?? snap?.graph ?? snap?.operations ?? null)); }
// a rule goes live with its variables and schemas too: an approval covers them. A request from before they were kept with
// it covers them only while they are what is live already.
const extras = (x: any) => { const { definition: _d, ...rest } = contentOf(x); return JSON.stringify(stable(rest)); };
function covers(approved: any, now: any) {
  if (content(approved) !== content(now)) return false;
  if (!now || !('ruleVariables' in now)) return true;                                       // a flow or an API: all of it is in content()
  if (approved && 'ruleVariables' in approved) return extras(approved) === extras(now);
  return !now.liveExtras || extras(now.liveExtras) === extras(now);
}

export async function assertPublishable(projectId: string, targetType: string, targetId: string, _user: AuthUser) {
  const { assertTestsPass } = await import('../platform/testing.js');
  await assertTestsPass(targetType, targetId);
  if (!(await reviewRequired(projectId))) return;
  // in a fix session a System Administrator may put a fix live without a separate approval when the owner allows self-approval
  { const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }); const bg = await import('./breakglass.service.js');
    if (p && await bg.activeSession(p.workspaceId, _user.userId) && ((_user as any).emergencyFix || await bg.allowSelfApprove(p.workspaceId))) return; }
  // an approval counts only for what was approved: any edit after it needs a new one
  const ok = await prisma.reviewRequest.findFirst({ where: { projectId, targetType, targetId, status: 'APPROVED' }, orderBy: { decidedAt: 'desc' } });
  const now = await snapshotOf(targetType, targetId).catch(() => null);
  if (!ok || !now || !covers(ok.snapshot, now.snapshot)) throw new ForbiddenError('Request approval first: someone else must approve this change before it goes live');
}

async function setState(targetType: string, targetId: string, state: string) {
  if (targetType === 'rule') await prisma.rule.update({ where: { id: targetId }, data: { reviewState: state } }).catch(() => {});
  if (targetType === 'decision_flow') await prisma.flow.update({ where: { id: targetId }, data: { reviewState: state } }).catch(() => {});
  if (targetType === 'api_spec') await prisma.apiSpec.update({ where: { id: targetId }, data: { reviewState: state } }).catch(() => {});
}

async function snapshotOf(targetType: string, targetId: string): Promise<{ projectId: string; title: string; snapshot: any }> {
  if (targetType === 'rule') { const r = await prisma.rule.findUnique({ where: { id: targetId } }); if (!r) throw new NotFoundError('Rule');
    const live = await prisma.ruleVersion.findFirst({ where: { ruleId: r.id, status: 'PUBLISHED' } as any, orderBy: { version: 'desc' } }).catch(() => null);
    return { projectId: r.projectId, title: r.name, snapshot: { type: r.type, definition: r.definition, ruleVariables: r.ruleVariables ?? null, inputSchema: r.inputSchema ?? null, outputSchema: r.outputSchema ?? null, version: r.version,
      liveExtras: live ? { ruleVariables: live.ruleVariables ?? null, inputSchema: live.inputSchema ?? null, outputSchema: live.outputSchema ?? null } : null, live: (live as any)?.definition ?? null, liveVersion: (live as any)?.version ?? null } }; }
  if (targetType === 'decision_flow') { const f = await prisma.flow.findUnique({ where: { id: targetId } }); if (!f) throw new NotFoundError('Flow'); return { projectId: f.projectId, title: f.name, snapshot: { graph: f.graph, version: f.version } }; }
  if (targetType === 'api_spec') { const s = await prisma.apiSpec.findUnique({ where: { id: targetId }, include: { operations: { include: { flow: true } } } }); if (!s) throw new NotFoundError('API Spec');
    return { projectId: s.projectId, title: s.name, snapshot: { operations: s.operations.map(o => {
      // where it is pinned decides which rules answer: part of what is approved (the draft's own choice, not yet applied)
      const pin: any = { environment: (o as any).environment, releaseId: (o as any).releaseId, ...((s.draft as any)?.ops?.[o.id]?.meta || {}) };
      return { method: o.method, path: o.path, graph: o.flow.graph, ...(pin.environment && { environment: pin.environment }), ...(pin.releaseId && { releaseId: pin.releaseId }) }; }) } }; }
  throw new ValidationError(`unknown targetType ${targetType}`);
}

export async function submit(data: { targetType: string; targetId: string; note?: string; evidence?: any }, user: AuthUser) {
  const t = await snapshotOf(data.targetType, data.targetId);
  await assertProjectAccess(t.projectId, user, 'write');
  const { areaOf, assertCan } = await import('./access.service.js');
  const ar = await areaOf(data.targetType, data.targetId);
  await assertCan(user, ar.area, 'submit', { ...ar, projectId: t.projectId });
  await prisma.reviewRequest.updateMany({ where: { targetType: data.targetType, targetId: data.targetId, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  const r = await prisma.reviewRequest.create({ data: { projectId: t.projectId, targetType: data.targetType, targetId: data.targetId, title: t.title, submittedBy: user.email || user.userId, note: data.note, evidence: data.evidence, snapshot: t.snapshot } });
  await setState(data.targetType, data.targetId, 'PENDING');
  await audit(t.projectId, user, 'review.submit', data.targetType, data.targetId);
  return r;
}

/** Comment thread on an approval: anyone who can see the project; kept in the audit log (never edited). */
export async function comment(id: string, text: string, user: AuthUser) {
  const r = await prisma.reviewRequest.findUnique({ where: { id } }); if (!r) throw new NotFoundError('Review');
  await assertProjectAccess(r.projectId, user, 'read');
  const t = String(text || '').trim(); if (!t) throw new ValidationError('Write a comment');
  await audit(r.projectId, user, 'review.comment', r.targetType, r.targetId, { reviewId: id, text: t.slice(0, 2000) });
  return comments(id, user);
}
export async function comments(id: string, user: AuthUser) {
  const r = await prisma.reviewRequest.findUnique({ where: { id } }); if (!r) throw new NotFoundError('Review');
  await assertProjectAccess(r.projectId, user, 'read');
  const rows = await prisma.auditLog.findMany({ where: { action: 'review.comment', details: { path: ['reviewId'], equals: id } }, orderBy: { createdAt: 'asc' }, include: { user: { select: { email: true } } } });
  return rows.map(a => ({ id: a.id, at: a.createdAt, by: a.user?.email || null, text: (a.details as any)?.text || '' }));
}

/** The submitter (or a tenant admin) pulls back a pending change. Audited; the item goes back to its draft state. */
export async function withdraw(id: string, note: string | undefined, user: AuthUser) {
  const r = await prisma.reviewRequest.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Review');
  await assertProjectAccess(r.projectId, user, 'read');
  if (r.status !== 'PENDING') throw new ValidationError(`review is ${r.status.toLowerCase()}`);
  const p = await prisma.project.findUnique({ where: { id: r.projectId }, select: { workspaceId: true } });
  const m = await prisma.workspaceMember.findFirst({ where: { workspaceId: p!.workspaceId, userId: user.userId }, select: { role: true } });
  const own = r.submittedBy === (user.email || user.userId);
  if (!own && !['OWNER', 'ADMIN'].includes(String(m?.role))) throw new ForbiddenError('Only the person who submitted it, or an admin, can withdraw it');
  const out = await prisma.reviewRequest.update({ where: { id }, data: { status: 'WITHDRAWN', reviewedBy: user.email || user.userId, decisionNote: note ?? 'Withdrawn', decidedAt: new Date() } });
  await setState(r.targetType, r.targetId, 'NONE');
  await audit(r.projectId, user, 'review.withdraw', r.targetType, r.targetId, { reviewId: id, note: note ?? null, own });
  return out;
}

/** Validation's sign-off on the evidence of a pending change. Not an approval: the approver still decides. */
export async function signOff(id: string, note: string | undefined, user: AuthUser) {
  const r = await prisma.reviewRequest.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Review');
  await assertProjectAccess(r.projectId, user, 'read');
  if (r.status !== 'PENDING') throw new ValidationError(`review is ${r.status.toLowerCase()}`);
  if (r.signedOffAt) throw new ValidationError(`already signed off by ${r.signedOffBy}`);
  const p = await prisma.project.findUnique({ where: { id: r.projectId }, select: { workspaceId: true } });
  const { areaOf, can } = await import('./access.service.js');
  const ar = await areaOf(r.targetType, r.targetId, r.snapshot);
  const ok = await can(user, ar.area, 'validate', { ...ar, workspaceId: p!.workspaceId, projectId: r.projectId });
  if (!ok.allowed) throw new ForbiddenError(`You cannot sign off here: ${ok.reason}`);
  if (r.submittedBy === (user.email || user.userId)) throw new ForbiddenError('You cannot sign off your own submission');
  const out = await prisma.reviewRequest.update({ where: { id }, data: { signedOffBy: user.email || user.userId, signedOffAt: new Date(), signOffNote: note ?? null } });
  await audit(r.projectId, user, 'review.signoff', r.targetType, r.targetId);
  return out;
}

export async function decide(id: string, decision: 'APPROVED' | 'REJECTED', note: string | undefined, user: AuthUser) {
  const r = await prisma.reviewRequest.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Review');
  // approvers: tenant owners/admins, or members marked "can approve" who can see the project
  await assertProjectAccess(r.projectId, user, 'read');
  const p = await prisma.project.findUnique({ where: { id: r.projectId }, select: { workspaceId: true } });
  // who may approve comes from the organization's teams and permissions (or the tenant role when none are set)
  const { areaOf } = await import('./access.service.js');
  const ar = await areaOf(r.targetType, r.targetId, r.snapshot);
  const ok = await mayApprove(r, ar, user, p!.workspaceId);
  if (!ok.allowed) throw new ForbiddenError(`You are not an approver here: ${ok.reason}`);
  if (r.status !== 'PENDING') throw new ValidationError(`review is ${r.status.toLowerCase()}`);
  await (await import('./testmode.service.js')).assertActAsApprovalAllowed(user, p!.workspaceId);
  // approving is gated on the server: tests green, Validation's sign-off, not your own request, the draft unchanged since submit
  if (decision === 'APPROVED') {
    const g = await approvalGate(r, user, p!.workspaceId, ar, true);
    if (g.blocks.length) throw new AppError('APPROVAL_BLOCKED', `Cannot approve: ${g.blocks.join('; ')}`, 409);
  } else {
    // sending back your own request is a withdraw, not a decision
    const own = r.submittedBy === (user.email || user.userId);
    if (own && !(await (await import('./testmode.service.js')).sodBypass(user, p!.workspaceId, 'own submission'))) throw new ForbiddenError('You cannot decide your own submission; withdraw it instead');
  }
  const out = await prisma.reviewRequest.update({ where: { id }, data: { status: decision, reviewedBy: user.email || user.userId, decisionNote: note, decidedAt: new Date() } });
  await setState(r.targetType, r.targetId, decision);
  await audit(r.projectId, user, `review.${decision.toLowerCase()}`, r.targetType, r.targetId);
  // champion / challenger: split, promotion and rollback apply when approved
  // release units: approving a unit release, putting it live in an environment, rolling one unit back
  if (['unit_release', 'unit_activate', 'unit_rollback'].includes(r.targetType)) { try { return { ...out, unit: await (await import('../platform/units.js')).onDecision(r, decision === 'APPROVED', user) }; } catch (e: any) { return { ...out, publishError: e?.message || String(e) }; } }
  if (r.targetType === 'experiment' || r.targetType === 'split_change') { try { return { ...out, experiment: await (await import('../platform/experiments.js')).onDecision(r, decision === 'APPROVED', user) }; } catch (e: any) { return { ...out, publishError: e?.message || String(e) }; } }
  // approving puts the change live. The approval is the authority: publish on behalf of the submitter, whose
  // edit rights cover the object (an approver may be read-only everywhere else); the audit names the approver.
  if (decision === 'APPROVED') {
    const sub = await prisma.user.findFirst({ where: { OR: [{ email: r.submittedBy }, { id: r.submittedBy }] }, select: { id: true, email: true } });
    const actor: AuthUser = sub ? { userId: sub.id, email: sub.email } : user;
    try {
      if (r.targetType === 'rule') await (await import('./rules.service.js')).publishRule(r.targetId, actor);
      if (r.targetType === 'decision_flow') await (await import('./flows.service.js')).publishFlow(r.targetId, `Approved by ${user.email || user.userId}`, actor);
      if (r.targetType === 'api_spec') await (await import('./apispecs.service.js')).publish(r.targetId, actor, `Approved by ${user.email || user.userId}`);
      if (r.targetType === 'rollback') return { ...out, rollback: await (await import('../platform/ops.js')).performRollback(r.targetId, actor) };
      if (r.targetType === 'param_change') return { ...out, applied: await (await import('../platform/ops.js')).applyDueChanges(r.id) };
    } catch (e: any) { return { ...out, publishError: e?.message || String(e) }; }
  }
  return out;
}

/** The approve right on what the request changes; a change of live values for several products needs it for each of them. */
async function mayApprove(r: any, ar: any, user: AuthUser, workspaceId: string) {
  const { can } = await import('./access.service.js');
  const of = r.targetType === 'param_change' ? Array.from(new Set((((r.snapshot as any)?.changes || []) as any[]).map(c => String(c?.product || '')).filter(Boolean))) : [];
  for (const product of of.length ? of : [ar.product]) { const ok = await can(user, ar.area, 'approve', { ...ar, workspaceId, projectId: r.projectId, product }); if (!ok.allowed) return ok; }
  return { allowed: true, reason: undefined as string | undefined };
}

const TESTED = new Set(['rule', 'decision_flow']);

/**
 * Why this person cannot approve this request now (empty = may approve). The one rule for the button and the server.
 * Self-approval: never in PROD; elsewhere only a tenant admin while the tenant's Testing mode is on, and then audited
 * ("self-approved in testing mode") when `apply` is set.
 */
export async function approvalGate(r: any, user: AuthUser, workspaceId: string, ar?: any, apply = false) {
  const blocks: string[] = [];
  const tm = await import('./testmode.service.js');
  const { areaOf, needsSignOff } = await import('./access.service.js');
  ar ||= await areaOf(r.targetType, r.targetId, r.snapshot);
  if (r.status !== 'PENDING') return { blocks: [`it is ${String(r.status).toLowerCase()}`], tests: null };
  const ok = await mayApprove(r, ar!, user, workspaceId);
  if (!ok.allowed) blocks.push('you are not an approver here');
  const me = user.email || user.userId;
  const creator = r.targetType === 'rule' ? (await prisma.rule.findUnique({ where: { id: r.targetId }, select: { createdById: true } }))?.createdById : undefined;
  const own = r.submittedBy === me, made = !!creator && creator === user.userId;
  if (own || made) {
    // break-glass self-approval only outside PROD
    const bgs = await import('./breakglass.service.js');
    const fixOk = !tm.isProd() && !!(await bgs.activeSession(workspaceId, user.userId)) && await bgs.allowSelfApprove(workspaceId);
    const bypass = fixOk || (apply ? await tm.sodBypass(user, workspaceId, own ? 'own submission' : 'own creation') : await tm.adminBypass(user, workspaceId));
    if (!bypass) blocks.push(own ? 'you requested this change (self-approval is off)' : 'you created this, so someone else approves it');
  }
  if (!r.signedOffAt && await needsSignOff(workspaceId, ar!.area)) blocks.push('Validation has not signed off');
  let tests: { total: number; passed: number } | null = null;
  if (TESTED.has(r.targetType)) {
    if (process.env.XRULES_TEST_GATE !== 'off') {
      const cs = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: r.targetType, targetId: r.targetId }, select: { lastStatus: true } });
      tests = { total: cs.length, passed: cs.filter(c => c.lastStatus === 'PASS').length };
      if (!tests.total) blocks.push('no test cases');
      else if (tests.passed < tests.total) blocks.push(`${tests.total - tests.passed} of ${tests.total} test cases fail`);
    }
  }
  // what is approved is the snapshot taken at submit: an item that changed since is not what was submitted
  if (['rule', 'decision_flow', 'api_spec'].includes(r.targetType)) {
    const now = await snapshotOf(r.targetType, r.targetId).catch(() => null);
    if (!now || !covers(r.snapshot, now.snapshot)) blocks.push('it changed after it was submitted; withdraw and submit again');
  }
  return { blocks, tests };
}

/** For the Approve button: the same reasons the server applies. */
export async function gate(id: string, user: AuthUser) {
  const r = await prisma.reviewRequest.findUnique({ where: { id } });
  if (!r) throw new NotFoundError('Review');
  await assertProjectAccess(r.projectId, user, 'read');
  const p = await prisma.project.findUnique({ where: { id: r.projectId }, select: { workspaceId: true } });
  const g = await approvalGate(r, user, p!.workspaceId);
  return { canApprove: !g.blocks.length, blocks: g.blocks, tests: g.tests };
}

/**
 * The one count of approvals waiting (launcher, sidebar, home, inbox): pending requests, one per item (the newest),
 * in the projects this person can see. `forMe` / `toDecide` are the ones this person may approve and did not request.
 */
export async function pending(projectIdOrSlug: string, user: AuthUser) {
  const { projectScope } = await import('../platform/scope.js');
  const ids = await projectScope(projectIdOrSlug, user);
  const rows = await prisma.reviewRequest.findMany({ where: { projectId: { in: ids }, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });
  const seen = new Set<string>(); const one = rows.filter(r => { const k = `${r.targetType}:${r.targetId}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const me = user.email || user.userId;
  const ws = new Map((await prisma.project.findMany({ where: { id: { in: Array.from(new Set(one.map(r => r.projectId))) } }, select: { id: true, workspaceId: true } })).map(p => [p.id, p.workspaceId]));
  const { areaOf } = await import('./access.service.js'); const known = new Map<string, Promise<boolean>>(); const toDecide: typeof one = [];
  for (const r of one) {
    if (r.submittedBy === me) continue;
    const ar = await areaOf(r.targetType, r.targetId, r.snapshot).catch(() => null); if (!ar) continue;
    const k = r.targetType === 'param_change' ? r.id : JSON.stringify([r.projectId, ar]);
    if (!known.has(k)) known.set(k, mayApprove(r, ar, user, ws.get(r.projectId)!).then(x => x.allowed, () => false));
    if (await known.get(k)) toDecide.push(r);
  }
  return { rows: one, toDecide, waiting: one.length, forMe: toDecide.length, mine: one.filter(r => r.submittedBy === me).length };
}
export async function counts(projectIdOrSlug: string, user: AuthUser) { const { waiting, forMe, mine } = await pending(projectIdOrSlug, user); return { waiting, forMe, mine }; }

export async function list(projectIdOrSlug: string, user: AuthUser, status?: string) {
  const { projectScope } = await import('../platform/scope.js');
  const ids = await projectScope(projectIdOrSlug, user);
  return prisma.reviewRequest.findMany({ where: { projectId: { in: ids }, ...(status ? { status } : {}) }, orderBy: { createdAt: 'desc' }, take: 200 });
}

export async function audit(projectId: string, user: AuthUser, action: string, entityType: string, entityId: string, meta?: any) {
  const p = await prisma.project.findUnique({ where: { id: projectId } });
  if (!p) return;
  // audit_logs columns are resource / resourceId / details, and a user is required
  if (!user.userId || user.userId === '__system__') return;
  const teams = await (await import('./access.service.js')).teamNames(p.workspaceId, user).catch(() => []);
  const fix = await (await import('./breakglass.service.js')).activeSession(p.workspaceId, user.userId).catch(() => null);
  if (fix) meta = { ...(meta ?? {}), fixSession: fix.id, reason: fix.reason, ticket: fix.ticket || null };
  await prisma.auditLog.create({ data: { workspaceId: p.workspaceId, userId: user.userId, action, resource: entityType, resourceId: entityId, details: { projectId, ...(teams.length ? { teams } : {}), ...(meta ?? {}) } } }).catch(() => {});
}

/** Who did what in a project: approvals, edits, releases, promotions, live parameters, rollbacks, member changes. Any member who can see the project may read it. */
export async function trail(projectIdOrSlug: string, user: AuthUser, q: { take?: number; before?: string; list?: Record<string, any> } = {}) {
  const p = await assertProjectAccess(projectIdOrSlug, user, 'read');
  await (await import('./access.service.js')).assertCapable(user, 'view_audit', { area: 'audit', workspaceId: p.workspaceId, projectId: p.id });
  const fmtA = (a: any) => ({ id: a.id, at: a.createdAt, by: a.user?.email || a.user?.name || null, action: a.action, resource: a.resource, resourceId: a.resourceId, details: a.details ?? null });
  const LQ = await import('../platform/listquery.js');
  if (q.list && LQ.wantsEnvelope(q.list)) {
    const base = { workspaceId: p.workspaceId, OR: [{ details: { path: ['projectId'], equals: p.id } }, { resourceId: p.id }, { resource: 'member' }] };
    const r = await LQ.runList<any>(prisma.auditLog, LQ.parseList(LQ.SPECS.audit, q.list, base), { include: { user: { select: { email: true, name: true } } } });
    return { ...r, items: r.items.map(fmtA) };
  }
  const take = Math.min(Math.max(Number(q.take) || 100, 1), 500);
  const rows = await prisma.auditLog.findMany({
    where: { workspaceId: p.workspaceId, ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}),
      OR: [{ details: { path: ['projectId'], equals: p.id } }, { resourceId: p.id }, { resource: 'member' }] },
    orderBy: { createdAt: 'desc' }, take, include: { user: { select: { email: true, name: true } } },
  });
  return rows.map(a => ({ id: a.id, at: a.createdAt, by: a.user?.email || a.user?.name || null, action: a.action, resource: a.resource, resourceId: a.resourceId, details: a.details ?? null }));
}

/** Organization-level entries (member and role changes). */
export async function auditWorkspace(workspaceId: string, userId: string, action: string, resourceId: string, meta?: any) {
  if (!userId || userId === '__system__') return;
  await prisma.auditLog.create({ data: { workspaceId, userId, action, resource: 'member', resourceId, details: meta ?? {} } }).catch(() => {});
}
