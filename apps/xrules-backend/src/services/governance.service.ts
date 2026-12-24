// Reviews / approvals. Publishing is blocked until an approved review exists when the project
// requires review (project setting via env XRULES_REQUIRE_REVIEW=1 for now, per environment).
import { Prisma } from '@prisma/client';
import { contentOf } from './live-version.js';
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertProjectAccess, assertView } from './_access.js';
import type { Area, AreaRef } from './access.service.js';
import { isVersion } from '../platform/version-requests.js';
import { servingEnvironment } from '../platform/serving-env.js';
import type { AuthUser } from '../middleware/auth.js';
import { frozenApproval } from './freeze.js';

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

/** Why an archived rule or flow cannot be sent or go live: its test cases say nothing about callers, who do not get it. */
async function archived(targetType: string, targetId: string): Promise<string | null> {
  const at = { where: { id: targetId }, select: { name: true, status: true } };
  const x = targetType === 'rule' ? await prisma.rule.findUnique(at) : targetType === 'decision_flow' ? await prisma.flow.findUnique(at) : null;
  return x && String(x.status) === 'ARCHIVED' ? `"${x.name}" is archived: restore it first` : null;
}
/** judged: an approver just approved it, and its test cases counted there on what goes live with it (approvalGate). They are not run again here, on a
 *  working copy that holds the drafts of others, and nothing is sent once more. */
export async function assertPublishable(projectId: string, targetType: string, targetId: string, _user: AuthUser, judged = false) {
  const gone = await archived(targetType, targetId); if (gone) throw new ValidationError(gone);
  if (!judged) await (await import('../platform/testing.js')).assertTestsPass(targetType, targetId);
  if (!(await reviewRequired(projectId))) return;
  // in a fix session a System Administrator may put a fix live without a separate approval when the owner allows self-approval
  { const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }); const bg = await import('./breakglass.service.js');
    if (p && await bg.activeSession(p.workspaceId, _user.userId) && ((_user as any).emergencyFix || await bg.allowSelfApprove(p.workspaceId))) return; }
  // an approval counts only for what was approved: any edit after it needs a new one
  const ok = await prisma.reviewRequest.findFirst({ where: { projectId, targetType, targetId, status: 'APPROVED' }, orderBy: { decidedAt: 'desc' } });
  const now = await snapshotOf(targetType, targetId).catch(() => null);
  if (!ok || !now || !covers(ok.snapshot, now.snapshot)) throw new ForbiddenError('Request approval first: someone else must approve this change before it goes live');
}

/** Is this the person who asked for a request, or who signed it off? Known by who they are: an e-mail address can change, or go to somebody
 *  else, while the request waits. A request from before the person was kept with it has the address only. */
const isPerson = (id: string | null | undefined, name: string | null | undefined, user: AuthUser) => (id ? id === user.userId : name === (user.email || user.userId));
export const askedBy = (r: { submittedBy: string; submittedById?: string | null }, user: AuthUser) => isPerson(r.submittedById, r.submittedBy, user);
/** The account of who asked for a request, if there still is one. */
export const askerOf = (r: { submittedBy: string; submittedById?: string | null }) => prisma.user.findFirst({ where: r.submittedById ? { id: r.submittedById } : { OR: [{ email: r.submittedBy }, { id: r.submittedBy }] }, select: { id: true, email: true } });

async function setState(targetType: string, targetId: string, state: string) {
  if (targetType === 'rule') await prisma.rule.update({ where: { id: targetId }, data: { reviewState: state } }).catch(() => {});
  if (targetType === 'decision_flow') await prisma.flow.update({ where: { id: targetId }, data: { reviewState: state } }).catch(() => {});
  if (targetType === 'api_spec') await prisma.apiSpec.update({ where: { id: targetId }, data: { reviewState: state } }).catch(() => {});
}

export async function snapshotOf(targetType: string, targetId: string): Promise<{ projectId: string; title: string; snapshot: any }> {
  if (targetType === 'rule') { const r = await prisma.rule.findUnique({ where: { id: targetId } }); if (!r) throw new NotFoundError('Rule');
    const live = await prisma.ruleVersion.findFirst({ where: { ruleId: r.id, status: 'PUBLISHED' } as any, orderBy: { version: 'desc' } }).catch(() => null);
    return { projectId: r.projectId, title: r.name, snapshot: { type: r.type, definition: r.definition, ruleVariables: r.ruleVariables ?? null, inputSchema: r.inputSchema ?? null, outputSchema: r.outputSchema ?? null, version: r.version,
      liveExtras: live ? { ruleVariables: live.ruleVariables ?? null, inputSchema: live.inputSchema ?? null, outputSchema: live.outputSchema ?? null } : null, live: (live as any)?.definition ?? null, liveVersion: (live as any)?.version ?? null } }; }
  if (targetType === 'decision_flow') { const f = await prisma.flow.findUnique({ where: { id: targetId } }); if (!f) throw new NotFoundError('Flow');
    const live = await prisma.flowVersion.findFirst({ where: { flowId: f.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { graph: true, version: true } });
    return { projectId: f.projectId, title: f.name, snapshot: { graph: f.graph, version: f.version, live: live?.graph ?? null, liveVersion: live?.version ?? null } }; }
  if (targetType === 'topic') { const t = await prisma.topic.findFirst({ where: { id: targetId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
    return { projectId: t.projectId, title: t.name, snapshot: await (await import('../platform/product-live.js')).snapshotOfProduct(t.id) }; }
  if (targetType === 'api_spec') { const s = await prisma.apiSpec.findUnique({ where: { id: targetId }, include: { operations: { include: { flow: true } } } }); if (!s) throw new NotFoundError('API Spec');
    return { projectId: s.projectId, title: s.name, snapshot: { operations: s.operations.map(o => {
      // where it is pinned decides which rules answer: part of what is approved (the draft's own choice, not yet applied)
      const pin: any = { environment: (o as any).environment, releaseId: (o as any).releaseId, ...((s.draft as any)?.ops?.[o.id]?.meta || {}) };
      return { method: o.method, path: o.path, graph: o.flow.graph, ...(pin.environment && { environment: pin.environment }), ...(pin.releaseId && { releaseId: pin.releaseId }) }; }) } }; }
  if (isVersion(targetType)) { const v = await versions().then(x => x.versionOf(targetType, targetId)); return { projectId: v.projectId, title: v.title, snapshot: v.snapshot }; }
  if (targetType === 'limit') return (await limits()).snapshotOfLimit(targetId);
  throw new ValidationError(`unknown targetType ${targetType}`);
}
const versions = () => import('../platform/version-requests.js');
const limits = () => import('../platform/limits.js');
/** Where a right on a request is asked: a limit of a whole project is about each of its products, those of now and those it was sent with. */
async function placesOf(r: { targetType: string; targetId: string; snapshot?: any }, ar: AreaRef): Promise<AreaRef[]> {
  if (r.targetType !== 'limit') return [ar];
  const now = await (await limits()).reachedBy(r.targetId); const { topicArea } = await import('./access.service.js');
  return [...now, ...((r.snapshot?.products || []) as { id: string; product: string | null }[]).filter(p => !now.some(n => n.topicId === p.id)).map(topicArea)];
}

/** together: one of the requests of one submission; whoever makes them starts the runs of their test cases when all of them are there. */
export async function submit(data: { targetType: string; targetId: string; note?: string; evidence?: any; to?: string }, user: AuthUser, together?: string) {
  // without an id a lookup fails inside the database client, or finds the first product there is
  if (typeof data?.targetId !== 'string' || !data.targetId.trim()) throw new ValidationError('targetId is missing: say what is sent for approval');
  // a release into a stage ticked Approval: asked by whoever may release, decided by somebody else
  const moving = data.targetType === 'release_promote' ? await (await import('../platform/promotion.js')).askToMove(data.targetId, String(data.to || ''), user) : null;
  const t = moving ?? await snapshotOf(data.targetType, data.targetId);
  await assertProjectAccess(t.projectId, user, 'write');
  const { areaOf, assertCan } = await import('./access.service.js');
  const ar = await areaOf(data.targetType, data.targetId);
  if (moving) data = { ...data, evidence: moving.evidence }; else for (const at of await placesOf(data, ar)) await assertCan(user, at.area, 'submit', { ...at, projectId: t.projectId });
  if (data.targetType === 'limit') data = { ...data, evidence: await (await limits()).evidenceOf(data.targetId, user) };   // counted here, never taken from the caller
  const gone = await archived(data.targetType, data.targetId); if (gone) throw new ValidationError(gone);
  if (data.targetType === 'topic' && !(await (await import('../platform/product-live.js')).productChanged(data.targetId)).changed) throw new ValidationError('Nothing to approve: callers already get this product as it is here');
  if (isVersion(data.targetType)) {
    const { askFor, usesRequests } = await versions();
    if (!(await usesRequests(t.projectId))) throw new ValidationError('This organization does not use teams and approvals here: decide on the version on the page of the model or the scorecard');
    return askFor(data.targetType, data.targetId, user, data.note);
  }
  await prisma.reviewRequest.updateMany({ where: { targetType: data.targetType, targetId: data.targetId, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  // approving a rule takes along what changed in the lists, reasons and settings it reads: the approver sees it, and approves no other
  const reads = data.targetType === 'rule' ? await (await import('../platform/product-live.js')).readsOfRequest(data.targetId) : null;
  const { submission: _said, counted: _counted, ...given } = (data.evidence && typeof data.evidence === 'object' ? data.evidence : {}) as any;   // which requests were made together, and what the cases said, is the server's to say
  const more = { ...(reads?.changes.length && { readsChanged: reads.changes }), ...(together && { submission: together }) }; const evidence = data.evidence || Object.keys(more).length ? { ...given, ...more } : undefined;
  const r = await prisma.reviewRequest.create({ data: { projectId: t.projectId, targetType: data.targetType, targetId: data.targetId, title: t.title, submittedBy: user.email || user.userId, submittedById: user.userId, note: data.note, evidence, snapshot: { ...t.snapshot, ...(reads && { readsMark: reads.mark }) } } });
  await setState(data.targetType, data.targetId, 'PENDING');
  await audit(t.projectId, user, 'review.submit', data.targetType, data.targetId);
  if (!together) await runSent([r], user);
  return r;
}

/** The test cases of what was just sent run once on what goes live with it, where they did not. Sent all the same when that fails: the request says what is still to run. */
export async function runSent(rs: any[], user: AuthUser) {
  const tested = rs.filter(r => r.targetType === 'topic' || TESTED.has(r.targetType)); if (!tested.length || process.env.XRULES_TEST_GATE === 'off') return;
  await (await import('../platform/testing.js')).runOnAsking(tested, user).catch(e => console.error('[approval] the test cases of a request did not run', tested.map(r => r.id).join(), e?.message || e));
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
  const own = askedBy(r, user);
  if (!own && !['OWNER', 'ADMIN'].includes(String(m?.role))) throw new ForbiddenError('Only the person who submitted it, or an admin, can withdraw it');
  if (isVersion(r.targetType)) await (await versions()).decided(r, false, note || 'Withdrawn', user);   // first: a request never counts as withdrawn while its version still waits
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
  for (const at of await placesOf(r, ar)) { const ok = await can(user, at.area, 'validate', { ...at, workspaceId: p!.workspaceId, projectId: r.projectId }); if (!ok.allowed) throw new ForbiddenError(`You cannot sign off here: ${ok.reason}`); }
  if (isVersion(r.targetType)) {
    const { versionOf, workedOn } = await versions(); const own = await workedOn(await versionOf(r.targetType, r.targetId), user, p!.workspaceId);
    if (own && !(await (await import('./testmode.service.js')).sodBypass(user, p!.workspaceId, 'own version'))) throw new ForbiddenError(`You ${own} this version, so someone else signs it off`);
  } else if (askedBy(r, user)) throw new ForbiddenError('You cannot sign off your own submission');
  const out = await prisma.reviewRequest.update({ where: { id }, data: { signedOffBy: user.email || user.userId, signedOffById: user.userId, signedOffAt: new Date(), signOffNote: note ?? null } });
  if (isVersion(r.targetType)) await (await versions()).signedOff(r, note, user);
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
  // a version that Validation did not sign off is sent back by Validation too
  const returns = !ok.allowed && decision === 'REJECTED' && isVersion(r.targetType) && !r.signedOffAt && (await (await import('./access.service.js')).can(user, ar.area, 'validate', { ...ar, workspaceId: p!.workspaceId, projectId: r.projectId })).allowed;
  if (!ok.allowed && !returns) throw new ForbiddenError(`You are not an approver here: ${ok.reason}`);
  if (r.status !== 'PENDING') throw new ValidationError(`review is ${r.status.toLowerCase()}`);
  await (await import('./testmode.service.js')).assertActAsApprovalAllowed(user, p!.workspaceId);
  // approving is gated on the server: tests green, Validation's sign-off, not your own request, the draft unchanged since submit
  let counted: any = null;
  if (decision === 'APPROVED') {
    const g = await approvalGate(r, user, p!.workspaceId, ar, true);
    if (g.blocks.length) throw new AppError('APPROVAL_BLOCKED', `Cannot approve: ${g.blocks.join('; ')}`, 409);
    counted = g.tests;   // kept with the request: the cases may come out in another way later
  } else {
    // sending back your own request is a withdraw, not a decision
    const own = askedBy(r, user);
    if (own && !(await (await import('./testmode.service.js')).sodBypass(user, p!.workspaceId, 'own submission'))) throw new ForbiddenError('You cannot decide your own submission; withdraw it instead');
  }
  const undo = await keepState(r, decision === 'APPROVED');
  // a product goes live before its request counts as approved
  if (decision === 'APPROVED' && r.targetType === 'topic') await (await import('../platform/product-live.js')).approveProduct(r.targetId, id, user).catch((e: any) => { throw said(e); });
  // read again: a simulation may have been attached meanwhile
  const given = counted && ((await prisma.reviewRequest.findUnique({ where: { id }, select: { evidence: true } }))?.evidence as any);
  const { count } = await prisma.reviewRequest.updateMany({ where: { id, status: 'PENDING' }, data: { status: decision, reviewedBy: user.email || user.userId, decisionNote: note, decidedAt: new Date(), ...(counted && { evidence: { ...(given || {}), counted: { total: counted.total, passed: counted.passed, ...(counted.of && { of: counted.of }) } } }) } });
  if (!count) {
    if (r.targetType === 'topic' && (await prisma.reviewRequest.findUnique({ where: { id }, select: { status: true } }))?.status !== 'APPROVED') await undo();
    throw new AppError('CONFLICT', 'Somebody else decided this request at the same moment', 409);
  }
  await setState(r.targetType, r.targetId, decision);
  let done: any = {};
  try { done = await carryOut(r, decision === 'APPROVED', user, note); }
  catch (e: any) {
    // sending back what is gone by now still sends it back; anything else waits again as it did, with nothing half done left behind
    if (decision === 'APPROVED' || Number(e?.statusCode) !== 404) {
      const left = await undo().then(() => null, x => { console.error('[approval] could not be put back', id, x); return String(x?.message || x); });
      await prisma.reviewRequest.update({ where: { id }, data: { status: 'PENDING', reviewedBy: r.reviewedBy, decisionNote: r.decisionNote, decidedAt: r.decidedAt, ...(r.snapshot && { snapshot: r.snapshot as any }) } });
      await setState(r.targetType, r.targetId, 'PENDING');
      await audit(r.projectId, user, 'review.not_done', r.targetType, r.targetId, { reviewId: id, decision, reason: e?.message || String(e), ...(left && { left }) });
      throw said(e);
    }
  }
  await audit(r.projectId, user, `review.${decision.toLowerCase()}`, r.targetType, r.targetId, { reviewId: id, requestedBy: r.submittedBy });
  if (decision === 'APPROVED' && r.targetType === 'rule') void (await import('../platform/rule-events.js')).tellRule('rule.published', r.targetId);
  return { ...(await prisma.reviewRequest.findUnique({ where: { id } }))!, ...done };
}

/** Why it was not decided, for the person who clicked: the reason of the check that refused it, never the inside of a crash. */
function said(e: any): AppError {
  const known = Number(e?.statusCode) >= 400 && Number(e?.statusCode) < 500;
  if (!known) console.error('[approval]', e);
  return known ? new AppError(e.code || 'NOT_DONE', `${String(e.message).replace(/\.$/, '')}. The request still waits for a decision`, e.statusCode, e.details) : new AppError('NOT_DONE', 'It could not be carried out, so nothing changed and the request still waits for a decision', 409);
}

/** What the decision does. Approving puts the change live; the answer says what happened. */
async function carryOut(r: any, approved: boolean, user: AuthUser, note?: string): Promise<any> {
  // release units: approving a unit release, putting it live in an environment, rolling one unit back
  if (r.targetType.startsWith('unit_')) return { unit: await (await import('../platform/units.js')).onDecision(r, approved, user) };
  // champion / challenger: split, promotion and rollback apply when approved
  if (r.targetType === 'experiment' || r.targetType === 'split_change') return { experiment: await (await import('../platform/experiments.js')).onDecision(r, approved, user) };
  if (isVersion(r.targetType)) { await (await versions()).decided(r, approved, note, user); return {}; }
  if (!approved) return {};
  if (r.targetType === 'model_change') { await (await import('../platform/model-changes.js')).applyChange(r, user); return {}; }
  // The approval is the authority: publish on behalf of the submitter, or of the approver when the submitter may not change anything
  // here any more (left, or only looks now). Neither is asked for the right to edit again; the audit names both.
  const sub = await askerOf(r); const asker: AuthUser | null = sub && { userId: sub.id, email: sub.email };
  const actor: AuthUser = asker && await assertProjectAccess(r.projectId, asker, 'write').then(() => true, () => false) ? asker : user; const by = `Approved by ${user.email || user.userId}`; const approvedNow = { approved: true };
  if (r.targetType === 'rule') {
    const live = await import('../platform/product-live.js'); await live.assertReadsAsAsked(r.targetId, r.title, r.snapshot);
    await (await import('./rules.service.js')).publishRule(r.targetId, actor, approvedNow);
    await live.readAgain(r.targetId);                                          // no new version is made when only its lists changed
  }
  if (r.targetType === 'decision_flow') await (await import('./flows.service.js')).publishFlow(r.targetId, by, actor, approvedNow);
  if (r.targetType === 'api_spec') await (await import('./apispecs.service.js')).publish(r.targetId, actor, by, approvedNow);
  if (r.targetType === 'rollback') return { rollback: await (await import('../platform/ops.js')).performRollback(r.targetId, actor, { note: r.note, requestedBy: r.submittedBy, approvedBy: user.email || user.userId }) };
  if (r.targetType === 'release_promote') return { promoted: await (await import('../platform/promotion.js')).move(r, user) };
  if (r.targetType === 'param_change') return { applied: await (await import('../platform/ops.js')).applyDueChanges(r.id, user) };
  if (r.targetType === 'limit') await (await limits()).putLive(r.targetId, r.snapshot?.definition, user);
  return {};
}

// ---------------------------------------------------------------------------------------------- nothing half done
type Part = [table: string, where: any, select?: any];
const db: any = prisma;
/** The rows that carrying out this request may write (select = the columns it can change, so contents that never change are not read). */
async function writtenBy(r: any): Promise<Part[]> {
  const s: any = r.snapshot || {}; const id = r.targetId; const projectId = r.projectId;
  const rules = (ids: string[]): Part[] => [['rule', { id: { in: ids } }], ['ruleVersion', { ruleId: { in: ids } }, { id: true, changeStats: true }]];
  const flows = (ids: string[]): Part[] => [['flow', { id: { in: ids } }], ['flowVersion', { flowId: { in: ids } }, { id: true }]];
  const idsOf = async (table: string, where: any) => ((await db[table].findMany({ where, select: { id: true } })) as { id: string }[]).map(x => x.id);
  if (r.targetType === 'rule') return rules([id, ...(await idsOf('rule', { libraryRef: { path: ['itemId'], equals: id } }))]);   // a library item goes live in the rules that use it
  if (r.targetType === 'split_change') return rules([id]);
  if (r.targetType === 'scorecard_version') return [['ruleVersion', { id }, { id: true, status: true, changeStats: true }]];
  if (isVersion(r.targetType)) {
    const live = await idsOf('modelVersion', { modelId: s.modelId, status: 'PUBLISHED' });      // what an adaptive model learnt meanwhile stays
    return [['modelVersion', { id: { in: [id, ...live] } }, { id: true, status: true, publishedAt: true, report: true, error: true }], ['model', { id: s.modelId }, { id: true, status: true, version: true }]];
  }
  if (r.targetType === 'decision_flow') return flows([id]);
  if (r.targetType === 'model_change') return [['model', { id }, { id: true, config: true }]];
  if (r.targetType === 'topic') return [['topic', { projectId }]];   // the copies of products that share a setting are written too
  if (r.targetType === 'param_change') return [['productSetting', { id: { in: (s.changes || []).map((c: any) => String(c.settingId)) } }]];
  if (r.targetType === 'release_promote') return [['environment', { projectId }]];
  if (r.targetType === 'limit') return [['decisionLimit', { id }]];
  if (r.targetType.startsWith('unit_')) return [['release', { id }, { id: true, status: true }], ...(s.env ? [['environment', { id: s.env }] as Part] : [])];
  if (r.targetType === 'experiment') {
    const e: any = await prisma.experiment.findUnique({ where: { id } }); if (!e) return [];
    const ids = Object.keys({ ...(s.changes || {}), ...(e.changes || {}), ...(e.before || {}) });
    return [['experiment', { topicId: e.topicId }], ...rules(ids), ['reviewRequest', { targetType: 'split_change', targetId: { in: ids } }, { id: true, status: true, decidedAt: true }]];
  }
  if (r.targetType === 'api_spec') {
    const spec: any = await prisma.apiSpec.findUnique({ where: { id } }); if (!spec) return [];
    const ops = await prisma.apiOperation.findMany({ where: { specId: id }, select: { flowId: true } });
    return [['apiSpec', { workspaceId: spec.workspaceId, basePath: spec.basePath }], ['apiOperation', { specId: id }], ...flows(ops.map(o => o.flowId)), ...(Object.keys(spec.draft?.products || {}).length ? [['topic', { projectId }, { id: true, settings: true }] as Part] : [])];
  }
  if (r.targetType === 'rollback') {
    const parts: any = ((await prisma.release.findUnique({ where: { id }, select: { manifest: true } }))?.manifest as any)?.bundle?.parts || {};
    const keys = (k: string, f = 'key') => ((parts[k] || []) as any[]).map(x => String(x[f])); const named = (k: string, col: string, f?: string) => ({ projectId, [col]: { in: keys(k, f) } });
    const [ruleIds, flowIds, specIds] = await Promise.all([idsOf('rule', named('rules', 'slug')), idsOf('flow', named('flows', 'slug')), idsOf('apiSpec', named('apis', 'slug'))]);
    return [['valueSet', named('valueSets', 'name')], ['vocabularyTerm', named('words', 'term')], ['reasonCode', named('reasonCodes', 'code')], ['productSetting', { projectId }], ['topic', { projectId }],
      ['rule', named('rules', 'slug')], rules(ruleIds)[1], ['flow', named('flows', 'slug')], flows(flowIds)[1], ['apiSpec', named('apis', 'slug')], ['apiOperation', { specId: { in: specIds } }], ['testCase', named('testCases', 'name', 'name')],
      ['release', { projectId }, { id: true }], ['environment', { projectId }]];
  }
  return [];
}
/** Remember those rows; the answer puts them back: what changed gets its old values, what was made is removed. */
async function keepState(r: any, approved: boolean): Promise<() => Promise<void>> {
  if (!approved) return async () => {};
  const parts = await writtenBy(r); const read = () => Promise.all(parts.map(([t, where, select]) => db[t].findMany({ where, ...(select && { select }) }) as Promise<any[]>));
  const before = await read();
  return async () => {
    const now = await read(); const text = (v: any) => JSON.stringify(v ?? null);
    for (const [i, [t]] of parts.entries()) {
      const json = new Set(Prisma.dmmf.datamodel.models.find(m => m.name.toLowerCase() === t.toLowerCase())!.fields.filter(f => f.type === 'Json').map(f => f.name));
      for (const was of before[i]) {
        const is = now[i].find(x => x.id === was.id); const changed = Object.keys(was).filter(k => text(was[k]) !== text(is?.[k]));
        if (is && changed.length) await db[t].updateMany({ where: { id: was.id }, data: Object.fromEntries(changed.map(k => [k, was[k] === null && json.has(k) ? Prisma.DbNull : was[k]])) });
      }
    }
    for (const [i, [t]] of [...parts.entries()].reverse()) { const made = now[i].filter(x => !before[i].some(b => b.id === x.id)).map(x => x.id); if (made.length) await db[t].deleteMany({ where: { id: { in: made } } }); }
    (await import('../platform/runner.js')).invalidateArtifacts(); (await import('../platform/experiments.js')).forget(); (await import('../platform/gateway-flow.js')).invalidateGateway();
  };
}

const productsOf = (r: any, ar: { product?: string | null }): (string | null | undefined)[] => {
  const of = r.targetType === 'param_change' ? Array.from(new Set((((r.snapshot as any)?.changes || []) as any[]).map(c => String(c?.product || '')).filter(Boolean))) : r.targetType === 'limit' ? (((r.snapshot as any)?.products || []) as any[]).map(p => p?.product ?? null) : [];
  return of.length ? of : [ar.product];
};
/** The approve right on what the request changes; a change of live values for several products needs it for each of them. */
async function mayApprove(r: any, ar: any, user: AuthUser, workspaceId: string) {
  const { can } = await import('./access.service.js');
  if (r.targetType === 'limit') { for (const at of await placesOf(r, ar)) { const ok = await can(user, at.area, 'approve', { ...at, workspaceId, projectId: r.projectId }); if (!ok.allowed) return ok; } return { allowed: true, reason: undefined as string | undefined }; }
  for (const product of productsOf(r, ar)) { const ok = await can(user, ar.area, 'approve', { ...ar, workspaceId, projectId: r.projectId, product }); if (!ok.allowed) return ok; }
  return { allowed: true, reason: undefined as string | undefined };
}

const TESTED = new Set(['rule', 'decision_flow']);

const versionIn = async (r: any) => (isVersion(r.targetType) ? versions().then(x => x.versionOf(r.targetType, r.targetId)).catch(() => null) : null);
type VersionOf = Awaited<ReturnType<typeof versionIn>>;
/** Test mode of an administrator, or a time-limited fix outside production, lets a person decide their own work. */
async function mayDecideOwn(user: AuthUser, workspaceId: string): Promise<boolean> {
  const tm = await import('./testmode.service.js'); const bgs = await import('./breakglass.service.js');
  return (!tm.isProd() && !!(await bgs.activeSession(workspaceId, user.userId)) && await bgs.allowSelfApprove(workspaceId)) || !!(await tm.adminBypass(user, workspaceId));
}
/** Somebody else approves what a person asked for, made or changed: which of the three it is, or null. `apply`: they decide now, so a bypass is noted. */
async function ownWork(r: any, v: VersionOf, user: AuthUser, workspaceId: string, apply = false): Promise<string | null> {
  const tm = await import('./testmode.service.js');
  const creator = r.targetType === 'rule' ? (await prisma.rule.findUnique({ where: { id: r.targetId }, select: { createdById: true } }))?.createdById : undefined;
  const worked = v && await (await versions()).workedOn(v, user, workspaceId);
  const own = askedBy(r, user), made = (!!creator && creator === user.userId) || worked === 'made', edited = !own && !made && (worked === 'changed' || await editedBy(r, user, workspaceId));
  if (!own && !made && !edited) return null;
  // break-glass self-approval only outside PROD
  const bgs = await import('./breakglass.service.js');
  const fixOk = !tm.isProd() && !!(await bgs.activeSession(workspaceId, user.userId)) && await bgs.allowSelfApprove(workspaceId);
  if (fixOk || (apply ? await tm.sodBypass(user, workspaceId, own ? 'own submission' : made ? 'own creation' : 'own change') : await tm.adminBypass(user, workspaceId))) return null;
  return own ? 'you requested this change (self-approval is off)' : made ? 'you created this, so someone else approves it' : 'you changed this since it was last approved, so someone else approves it';
}
/** The two steps of a version are two people. */
async function ownSignOff(r: any, v: VersionOf, user: AuthUser, workspaceId: string, apply = false): Promise<string | null> {
  if (!v || !r.signedOffAt || !isPerson(r.signedOffById, r.signedOffBy, user)) return null; const tm = await import('./testmode.service.js');
  return (apply ? await tm.sodBypass(user, workspaceId, 'own sign-off') : await tm.adminBypass(user, workspaceId)) ? null : 'you signed it off, so someone else approves it';
}
/** Does the request have to be signed off or approved by somebody other than this person, whatever their teams may do? As signOff() and the approval refuse it. */
export async function leftToOthers(r: any, act: 'validate' | 'approve', user: AuthUser, workspaceId: string): Promise<boolean> {
  const v = await versionIn(r); if (act === 'approve') return !!(await ownWork(r, v, user, workspaceId) || await ownSignOff(r, v, user, workspaceId));
  return v ? !!(await (await versions()).workedOn(v, user, workspaceId)) && !(await (await import('./testmode.service.js')).adminBypass(user, workspaceId)) : askedBy(r, user);
}
/** What is approved is the snapshot taken at submit: is the item still what was sent? */
export async function asSent(r: any): Promise<boolean> {
  if (!['rule', 'decision_flow', 'api_spec', 'topic', 'limit'].includes(r.targetType)) return true;
  const same = r.targetType === 'topic' ? (await import('../platform/product-live.js')).productAsAsked(r.targetId, r.snapshot) : snapshotOf(r.targetType, r.targetId).then(now => covers(r.snapshot, now.snapshot));
  return same.catch(() => false);
}

/**
 * Why this person cannot approve this request now (empty = may approve). The one rule for the button and the server.
 * Self-approval: never in PROD; elsewhere only a tenant admin while the tenant's Testing mode is on, and then audited
 * ("self-approved in testing mode") when `apply` is set.
 */
export async function approvalGate(r: any, user: AuthUser, workspaceId: string, ar?: any, apply = false) {
  const blocks: string[] = [];
  const { areaOf, needsSignOff } = await import('./access.service.js');
  ar ||= await areaOf(r.targetType, r.targetId, r.snapshot);
  if (r.status !== 'PENDING') return { blocks: [`it is ${String(r.status).toLowerCase()}`], tests: null };
  const ok = await mayApprove(r, ar!, user, workspaceId);
  if (!ok.allowed) blocks.push('you are not an approver here');
  const v = await versionIn(r); const theirs = await ownWork(r, v, user, workspaceId, apply); if (theirs) blocks.push(theirs);
  if (!r.signedOffAt && await needsSignOff(workspaceId, ar!.area)) blocks.push('Validation has not signed off');
  const signed = await ownSignOff(r, v, user, workspaceId, apply); if (signed) blocks.push(signed);
  if (isVersion(r.targetType) && !v?.waits) blocks.push(v ? `the version is ${v.is} by now` : 'the version was removed');
  if (v?.below) blocks.push(v.below);
  // of: the product whose cases stand in for the ones of the item; old: how many cases have to run again first
  // running: they run right now, for whoever sent the request
  // fails: the cases that failed, where they ran on something else than the working copy
  let tests: { total: number; passed: number; of?: { type: 'topic'; id: string }; old?: number; running?: true; fails?: string[] } | null = null;
  if ((TESTED.has(r.targetType) || r.targetType === 'topic') && process.env.XRULES_TEST_GATE !== 'off') {
    // the cases count as they come out on what goes live with the request: somebody else's draft is no part of it
    const { requestCases, requestRuns, testsReachOut } = await import('../platform/testing.js'); const { approvedFirst, firstWords, withoutWords } = await import('../platform/goes-live.js');
    const { total, passed, old, unrun, live, of, idle, fails } = await requestCases(r), running = !!requestRuns(live), todo = old + unrun, itself = TESTED.has(r.targetType);
    // of: the product whose cases stand in for the ones of the item. A product without cases is asked for them when it is sent
    if (total || itself) tests = { total, passed, ...(of && total && { of: { type: 'topic' as const, id: of } }), old, ...(fails && { fails }), ...(running && { running: true as const }) };
    const but = live && (idle || passed < total) ? `${await withoutWords(live.without, user)}, ` : '';
    if (!total) { if (itself) blocks.push(idle ? `no test cases: ${but}no step of its product runs it, so it needs its own` : 'no test cases'); }
    else if (old && (live || of)) blocks.push(`${but}${old} of ${total} test cases ${of ? 'of the product ' : ''}were not run on this change yet`);
    else if (unrun) blocks.push(`${unrun} of ${total} test cases were not run yet`);
    // a result kept without what it ran on (from before that was kept) counts as old too: running the case is enough
    else if (old) blocks.push(`${old} of ${total} test cases have to be run once more: their results may be from before the last change`);
    else if (passed < total) blocks.push(`${but}${total - passed} of ${total} test cases fail`);
    // a person who may only read starts no run that writes or sends: then the words say who does
    if (todo && running) blocks.push('they are running now');
    else if (todo && await (live ? live.sends() : of ? testsReachOut('topic', of) : testsReachOut(r.targetType, r.targetId)) && !(await assertProjectAccess(r.projectId, user, 'write').then(() => true, e => { if (e?.statusCode === 403) return false; throw e; }))) blocks.push(`${r.submittedBy} or another editor of the project has to run them, since they write to or call another system`);
    const before = itself ? await firstWords(await approvedFirst(r), user) : ''; if (before) blocks.push(before);
  }
  if (!(await asSent(r))) blocks.push('it changed after it was submitted; withdraw and submit again');
  const gone = await archived(r.targetType, r.targetId); if (gone) blocks.push(gone);
  const frozen = await frozenApproval(r, user); if (frozen) blocks.push(frozen);
  if (r.targetType === 'experiment') {
    const s: any = r.snapshot || {}; const e = await prisma.experiment.findUnique({ where: { id: r.targetId }, select: { changes: true, settings: true, deletedAt: true } });
    if (!e || e.deletedAt) blocks.push('the challenger was removed');
    else if ((await import('../platform/experiments.js')).splitChanged(s, e)) blocks.push('the challenger changed after the split was asked for; ask again');
  }
  if (r.targetType === 'release_promote' && ok.allowed) await (await import('../platform/promotion.js')).assertMoveOpen(r, user).catch((e: any) => { if (!(Number(e?.statusCode) < 500)) throw e; blocks.push(e.message); });
  // a release unit: the order of the path, freeze days, what it needs in the environment (not said twice to somebody who may not approve)
  if (r.targetType.startsWith('unit_') && ok.allowed) {
    if ((await prisma.release.findUnique({ where: { id: r.targetId }, select: { status: true } }))?.status === 'REVOKED') blocks.push('the release is revoked');
    await (await import('../platform/units.js')).assertDecidable(r, user).catch((e: any) => { if (!(Number(e?.statusCode) < 500)) throw e; blocks.push(e.message); });
  }
  return { blocks, tests };
}

// the changes to what a request holds, as the audit trail names them
const EDITS: Record<string, string[]> = {
  rule: ['rule.create', 'rule.update', 'rule.restore_version', 'library.use', 'library.link', 'library.line', 'library.take'],
  decision_flow: ['flow.create', 'flow.update'],
  api_spec: ['api.create', 'api.update', 'api.draft', 'operation.create', 'operation.update', 'operation.delete', 'operation.move'],
  topic: ['product.create', 'product.steps', 'product.update', 'product.assign'],
  experiment: ['experiment.create', 'experiment.change'],
  limit: ['limit.create', 'limit.update', 'limit.remove'],
};
// an edit that names its fields counts when one of them is part of what is approved (a new name or tag is not)
const HELD = new Set(['definition', 'inputSchema', 'outputSchema', 'engine', 'ruleVariables', 'strategy', 'graph', 'basePath', 'version', 'operationPath']);
// the reasons, words, lists and settings a product uses belong to the project: an edit counts when the request lists what it changed
const SHARED: Record<string, string> = { reason: 'Reason', word: 'Data field', value_set: 'List', setting: 'Setting' };
const inRequest = (kind: string, d: any, lines: string[]) => {
  const changes = lines.map(c => c.replace(/^Word /, 'Data field '));   // requests sent before the name changed say Word
  const names = [d.name, d.renamedFrom, ...(d.words || []), ...(d.changes || []).map((c: any) => c?.code)].filter(Boolean).map(String); const products = kind === 'Setting' ? (d.changes || []).map((c: any) => c?.product).filter(Boolean) : [];
  return names.some(n => changes.some(c => c.startsWith(`${kind} ${n}`) && /^( |:|$)/.test(c.slice(kind.length + 1 + n.length)) && (!products.length || !c.startsWith(`Setting ${n} for `) || c.startsWith(`Setting ${n} for this product`) || products.some((p: string) => c.startsWith(`Setting ${n} for ${p}:`))))) || (!!d.created && changes.some(c => /^Reason .* added/.test(c)));
};
// what takes a rule or a flow out of a product, or brings it back; an update counts when it set the status and did not just open a new draft
const PLACED = ['rule.update', 'rule.delete', 'rule.restore', 'rule.discard_draft', 'rule.restore_version', 'flow.update', 'flow.archive', 'flow.restore', 'flow.delete'];
const setStatus = (d: any) => { const f = d.fields || d.changed; return !Array.isArray(f) || (f.includes('status') && !f.includes('version')); };
/** The rules and flows a request on a product puts in or takes out. */
const movedIn = (s: any): any[] => { const a: any[] = s?.approved?.items || [], b: any[] = s?.working?.items || []; const not = (xs: any[], ys: any[]) => xs.filter(x => !ys.some(y => y.id === x.id)); return [...not(a, b), ...not(b, a)]; };

const PARTS: Record<string, string> = { reasonCodes: 'Reason', words: 'Data field', valueSets: 'List', productSettings: 'Setting' };
/** Did an import write the product `keys` stand for, or a reason, word, list or setting the request lists? */
const imported = (items: any[], keys: string[], changes: string[]) => (items || []).map(String).some(i => { const at = i.indexOf(':'), part = i.slice(0, at), key = i.slice(at + 1); return keys.some(k => i === k || (k.startsWith('topics:') && i.startsWith(`${k} · `))) || (!!PARTS[part] && inRequest(PARTS[part], { name: key }, changes)); });

/** Did this person change what the request holds since it was last approved? Whoever wrote it does not approve it, whoever pressed Submit. */
async function editedBy(r: any, user: AuthUser, workspaceId: string): Promise<boolean> { return r.targetType === 'unit_release' ? wroteUnit(r, user, workspaceId) : !!(await lastEdit(r, user, workspaceId)); }
/** The same for a version of a scorecard, which has no request: edits after it was made (`until`) belong to the next one. */
export const wroteRule = async (ruleId: string, projectId: string, user: AuthUser, workspaceId: string, until: Date) => !!(await lastEdit({ targetType: 'rule', targetId: ruleId, projectId }, user, workspaceId, until));

/**
 * A release of one unit holds the working rules, flows, steps and settings as they were when it was made. Whoever changed one of them
 * does not approve it, unless the change was approved before: on its own, or with an earlier release of the unit.
 */
async function wroteUnit(r: any, user: AuthUser, workspaceId: string): Promise<boolean> {
  const rel = await prisma.release.findUnique({ where: { id: r.targetId }, select: { createdAt: true, manifest: true } }); const m: any = rel?.manifest, c = m?.content; if (!rel || !c) return false;
  if (m.imported) return m.createdBy === (user.email || user.userId);                             // written in another installation
  const until = rel.createdAt, projectId = r.projectId as string; const slugs = (c.apis || []).map((x: any) => x.key);
  const specs = slugs.length ? await prisma.apiSpec.findMany({ where: { projectId, slug: { in: slugs } }, select: { id: true } }) : [];
  const topics = c.kind === 'product' && c.topics?.length ? await prisma.topic.findMany({ where: { id: { in: c.topics.map((t: any) => t.id) } }, select: { id: true, approved: true } }) : [];
  const items = [...(c.rules || []), ...(c.flows || [])].map((x: any) => ({ id: x.id, name: x.name }));
  const { notApprovedYet } = await import('../platform/units.js');
  const parts: any[] = [...(c.rules || []).map((x: any) => ({ targetType: 'rule', targetId: x.id })), ...(c.flows || []).map((x: any) => ({ targetType: 'decision_flow', targetId: x.id })), ...specs.map(x => ({ targetType: 'api_spec', targetId: x.id })),
    ...await Promise.all(topics.map(async t => { const was = (t.approved as any)?.items; return { targetType: 'topic', targetId: t.id, snapshot: { approved: was && { items: was }, working: was && { items },
      // nothing approved yet: every value in it is new
      changes: was ? r.snapshot?.changes ?? await notApprovedYet(t.id, c.key) : (c.settings || []).filter((s: any) => !s.tunable).map((s: any) => `Setting ${s.name} for ${c.key}: new`) } }; }))];
  let last = 0; for (const x of parts) last = Math.max(last, await lastEdit({ ...x, projectId }, user, workspaceId, until)); if (!last) return false;
  const before = (await prisma.release.findMany({ where: { projectId, status: 'PUBLISHED', createdAt: { lt: until }, manifest: { path: ['unit'], equals: m.unit } }, orderBy: { createdAt: 'desc' }, take: 5, select: { createdAt: true, manifest: true } })).find(x => !(x.manifest as any)?.imported);
  return last > +(before?.createdAt ?? 0);
}

/** When this person last changed what the request holds, as far as nobody approved it since; 0 = not at all. `until`: what came later does not count. */
async function lastEdit(r: any, user: AuthUser, workspaceId: string, until?: Date): Promise<number> {
  const actions = EDITS[r.targetType]; if (!actions) return 0;
  const rule = r.targetType === 'rule', flow = r.targetType === 'decision_flow', topic = r.targetType === 'topic'; const where = { id: r.targetId as string }, select = { slug: true } as const; const upTo = until ? { lte: until } : undefined; const moved = topic ? movedIn(r.snapshot) : [];
  const slug = rule ? (await prisma.rule.findUnique({ where, select }))?.slug : flow ? (await prisma.flow.findUnique({ where, select }))?.slug : r.targetType === 'api_spec' ? (await prisma.apiSpec.findUnique({ where, select }))?.slug : undefined;
  // what an import calls this product and what is moved in it
  const keys = !topic ? [] : [`topics:${(await prisma.topic.findUnique({ where, select: { name: true } }))?.name}`, ...(moved.length ? await Promise.all([prisma.rule.findMany({ where: { id: { in: moved.map(x => String(x.id)) } }, select }), prisma.flow.findMany({ where: { id: { in: moved.map(x => String(x.id)) } }, select })]).then(([a, b]) => [...a.map(x => `rules:${x.slug}`), ...b.map(x => `flows:${x.slug}`)]) : [])];
  const ops = r.targetType === 'api_spec' ? await prisma.apiOperation.findMany({ where: { specId: r.targetId }, select: { flowId: true } }) : [];
  const mine = (await prisma.auditLog.findMany({ where: { workspaceId, userId: user.userId, createdAt: upTo, OR: [{ resourceId: r.targetId, action: { in: actions } }, ...(moved.length ? [{ resourceId: { in: moved.map(x => String(x.id)) }, action: { in: PLACED } }, { action: 'product.assign' }] : []), ...(ops.length ? [{ resourceId: { in: ops.map(o => o.flowId) }, action: 'flow.update' }] : []), ...(topic ? [{ resource: { in: Object.keys(SHARED) } }] : []), ...(slug || topic ? [{ resourceId: r.projectId as string, action: 'bundle.import' }] : [])] }, select: { action: true, resource: true, resourceId: true, details: true, createdAt: true } })).filter(a => {
    const d: any = a.details || {}; if (topic && a.resourceId !== r.targetId && PLACED.includes(a.action)) return setStatus(d);
    if (a.action === 'product.assign') return a.resourceId === r.targetId || (d.projectId === r.projectId && moved.some(x => x.name === d.name));   // logged on the product it went to
    if (SHARED[a.resource]) return d.projectId === r.projectId && inRequest(SHARED[a.resource], d, r.snapshot?.changes || []); if (a.action === 'bundle.import') return d.published ? false : topic ? imported(d.items, keys, r.snapshot?.changes || []) : (d.items || []).includes(`${rule ? 'rules' : flow ? 'flows' : 'apis'}:${slug}`);
    const named = d.fields || (topic ? null : d.changed); return !Array.isArray(named) || named.some((x: string) => HELD.has(x)); });
  if (!mine.length) return 0;
  const [approved, versions, other, copy] = await Promise.all([
    prisma.reviewRequest.findFirst({ where: { targetType: r.targetType, targetId: r.targetId, status: 'APPROVED', decidedAt: upTo }, orderBy: { decidedAt: 'desc' }, select: { decidedAt: true } }),
    rule ? prisma.ruleVersion.findMany({ where: { ruleId: r.targetId, status: 'PUBLISHED', createdAt: upTo }, orderBy: { version: 'desc' }, select: { createdAt: true, message: true } }) : flow ? prisma.flowVersion.findMany({ where: { flowId: r.targetId, status: 'PUBLISHED', createdAt: upTo }, orderBy: { version: 'desc' }, take: 1, select: { createdAt: true, message: true } }) : [],
    prisma.auditLog.findFirst({ where: { workspaceId, resourceId: r.targetId, action: { in: ['rule.discard_draft', 'api.publish'] }, createdAt: upTo }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    topic ? (await import('../platform/product-live.js')).productChanged(r.targetId).then(c => (c.approvedAt && (!until || new Date(c.approvedAt) <= until) ? new Date(c.approvedAt) : null)) : null]);
  // a version the library or a split put live left the open draft as it was: it approved nothing of that draft
  const version = versions.find(v => !/^(Library |Split approved)/.test(v.message || ''));
  const since = Math.max(0, ...[approved?.decidedAt, version?.createdAt, other?.createdAt, copy].map(d => (d ? +d : 0)));
  return Math.max(0, ...mine.map(a => +a.createdAt).filter(at => at > since));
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
 * in the projects this person can see. `forMe` / `toDecide` are the ones this person did not request and may approve, or has to
 * sign off first (Validation, where a team has that right).
 */
export async function pending(projectIdOrSlug: string, user: AuthUser) {
  const { projectScope } = await import('../platform/scope.js');
  const ids = await projectScope(projectIdOrSlug, user);
  const open = { projectId: { in: ids }, status: 'PENDING' };
  // the snapshots are large and only a few kinds of request are placed by theirs
  const [rows, held] = await Promise.all([prisma.reviewRequest.findMany({ where: open, orderBy: { createdAt: 'desc' }, select: { id: true, targetType: true, targetId: true, title: true, status: true, submittedBy: true, submittedById: true, projectId: true, createdAt: true, signedOffAt: true } }),
    prisma.reviewRequest.findMany({ where: { ...open, OR: [{ targetType: { startsWith: 'unit_' } }, { targetType: { in: ['param_change', 'limit'] } }] }, select: { id: true, snapshot: true } }).then(xs => new Map(xs.map(x => [x.id, x.snapshot])))]);
  const seen = new Set<string>(); const one = rows.filter(r => { const k = `${r.targetType}:${r.targetId}`; if (seen.has(k)) return false; seen.add(k); return true; });
  const others = one.filter(r => !askedBy(r, user)).map(r => ({ ...r, snapshot: held.get(r.id) }));
  const { rightsFor } = await import('../platform/teams.js');
  const projects = others.length ? await prisma.project.findMany({ where: { id: { in: Array.from(new Set(others.map(r => r.projectId))) } }, select: { id: true, workspaceId: true, visibility: true, kind: true } }) : [];
  const may = await rightsFor(projects, user); const org = new Map(projects.map(p => [p.id, p.workspaceId]));
  const areas = await areasOf(others);
  // Validation signs off before an approver can approve: the teams are read once per organization
  const { getConfig, needsSignOff } = await import('./access.service.js'); const teams = new Map(await Promise.all(Array.from(new Set(org.values())).map(async ws => [ws, await getConfig(ws)] as const)));
  const needs = (projectId: string, area: Area) => { const ws = org.get(projectId); return !!ws && needsSignOff(ws, area, teams.get(ws)); };
  const signs = await Promise.all(others.map(async (r, i) => !r.signedOffAt && (r.targetType === 'limit' ? productsOf(r, areas[i]) : [areas[i].product]).every(product => may.can(r.projectId, areas[i].area, 'validate', { ...areas[i], product })) && await needs(r.projectId, areas[i].area)));
  const mine = new Set(others.filter((r, i) => signs[i] || productsOf(r, areas[i]).every(product => may.can(r.projectId, areas[i].area, 'approve', { ...areas[i], product }))).map(r => r.id));
  // a rule is not approved by who made it (ownWork): it is not in their queue either, unless that is switched off for them now
  const asked = others.filter(r => mine.has(r.id) && r.targetType === 'rule');
  const made = asked.length ? new Set((await prisma.rule.findMany({ where: { id: { in: asked.map(r => r.targetId) }, createdById: user.userId }, select: { id: true } })).map(x => x.id)) : new Set<string>();
  const signing = new Set(others.filter((_, i) => signs[i]).map(r => r.id)); const free = new Map<string, boolean>();
  for (const r of asked) if (made.has(r.targetId) && !signing.has(r.id)) { const ws = org.get(r.projectId)!; if (!free.has(ws)) free.set(ws, await mayDecideOwn(user, ws)); if (!free.get(ws)) mine.delete(r.id); }
  const toDecide = one.filter(r => mine.has(r.id));
  return { rows: one, toDecide, waiting: one.length, forMe: toDecide.length, mine: one.filter(r => askedBy(r, user)).length };
}
const OF_PROJECT: Record<string, Area> = { api_spec: 'integration', model: 'models', adaptive_snapshot: 'models', model_version: 'models', model_change: 'models', release: 'release', release_promote: 'release', rollback: 'release' };
/** areaOf() (access.service) for many requests: the same answers from a fixed number of queries. */
export async function areasOf(rows: { targetType: string; targetId: string; projectId: string; snapshot?: any }[]): Promise<AreaRef[]> {
  const { areaOf, AREAS, isCard } = await import('./access.service.js');
  const get = async (types: string[], find: (where: { id: { in: string[] } }) => Promise<any[]>, more: string[] = []) => { const ids = Array.from(new Set([...rows.filter(r => types.includes(r.targetType)).map(r => r.targetId), ...more].filter(Boolean))); return new Map<string, any>(ids.length ? (await find({ id: { in: ids } })).map(x => [x.id, x]) : []); };
  const cards = await get(['scorecard_version'], where => prisma.ruleVersion.findMany({ where, select: { id: true, ruleId: true } }));
  const [rules, flows, tests] = await Promise.all([
    get(['rule', 'split_change'], where => prisma.rule.findMany({ where, select: { id: true, topicId: true, type: true, tags: true, library: true, outputSchema: true } }), [...cards.values()].map(x => x.ruleId)),
    get(['decision_flow'], where => prisma.flow.findMany({ where, select: { id: true, topicId: true, kind: true, tags: true } })),
    get(['experiment'], where => prisma.experiment.findMany({ where, select: { id: true, topicId: true } })),
  ]);
  const topics = await get(['topic'], where => prisma.topic.findMany({ where, select: { id: true, product: true } }), [...rules.values(), ...flows.values(), ...tests.values()].map(x => x.topicId));
  const inProduct = (topicId: string): AreaRef => ({ area: 'products', product: topics.get(topicId)?.product ?? null, topicId, resourceType: 'topic', resourceId: topicId });
  return Promise.all(rows.map(async (r): Promise<AreaRef> => {
    const { projectId } = r; const id = cards.get(r.targetId)?.ruleId ?? r.targetId;
    if (r.targetType === 'rule' || r.targetType === 'split_change' || r.targetType === 'scorecard_version') {
      const x = rules.get(id); if (!x) return { area: 'products' }; const ref = { projectId, tags: x.tags, resourceType: 'rule', resourceId: id };
      return isCard(x) ? { area: 'models', ...ref } : x.topicId ? { ...inProduct(x.topicId), ...ref } : { area: 'shared_rules', ...ref };
    }
    if (r.targetType === 'decision_flow') { const x = flows.get(id); const ref = { projectId, tags: x?.tags, resourceType: 'decision_flow', resourceId: id }; return x?.topicId && x.kind === 'DECISION' ? { ...inProduct(x.topicId), ...ref } : { area: 'integration', ...ref }; }
    if (r.targetType === 'topic') return { ...inProduct(id), projectId };
    if (r.targetType === 'experiment') { const x = tests.get(id); return x ? { ...inProduct(x.topicId), projectId } : { area: 'products' }; }
    if (OF_PROJECT[r.targetType]) return { area: OF_PROJECT[r.targetType], projectId };
    // a release unit or live values: placed by the snapshot of the request; only a unit request without one is looked up
    if (r.targetType.startsWith('unit_') && r.snapshot?.unit) { const unit = String(r.snapshot.unit); if (AREAS.includes(r.snapshot.area)) return { area: r.snapshot.area, projectId, product: unit.startsWith('product:') ? unit.slice(8) : null }; }
    return areaOf(r.targetType, id, r.snapshot);
  }));
}
export async function counts(projectIdOrSlug: string, user: AuthUser) { const { waiting, forMe, mine } = await pending(projectIdOrSlug, user); return { waiting, forMe, mine }; }

/** The requests, newest first. `due` = asked for plus the days of the organization (Safety settings; none = no date), while it waits. */
export async function list(projectIdOrSlug: string, user: AuthUser, status?: string) {
  const { projectScope } = await import('../platform/scope.js');
  const ids = await projectScope(projectIdOrSlug, user);
  const rows = await prisma.reviewRequest.findMany({ where: { projectId: { in: ids }, ...(status ? { status } : {}) }, orderBy: { createdAt: 'desc' }, take: 200 });
  const projects = await prisma.project.findMany({ where: { id: { in: Array.from(new Set(rows.map(r => r.projectId))) } }, select: { id: true, workspace: { select: { settings: true } } } });
  const days = new Map(projects.map(p => [p.id, Number((p.workspace?.settings as any)?.approvalDays) || 0]));
  const timed = <T extends typeof rows[number]>(r: T) => { const n = days.get(r.projectId), due = n && r.status === 'PENDING' ? new Date(+r.createdAt + n * 864e5) : null; return { ...r, due, overdue: !!due && +due < Date.now(), hasEvidence: Object.entries((r.evidence as any) || {}).some(([k, v]) => !['product', 'checks'].includes(k) && v != null) }; };
  // a rollback that was asked for without its list of changes gets it here, for as long as it waits
  return Promise.all(rows.map(async r => { const s: any = r.snapshot || {}; if (r.status !== 'PENDING' || s.changes || !['rollback', 'unit_rollback'].includes(r.targetType)) return timed(r);
    const changes = await rollbackChanges(r).catch(() => null); return timed(changes ? { ...r, snapshot: { ...s, changes } as any } : r); }));
}

/**
 * What a rollback changes, for the approver: the release that runs there now against the one asked for. Rules and flows with their
 * versions, settings with their values per product. "removed" = the release asked for does not hold it.
 */
export async function rollbackChanges(r: { targetType: string; targetId: string; projectId: string; snapshot?: any }) {
  const s = r.snapshot || {}; const unit = r.targetType === 'unit_rollback';
  const runs = unit ? s.from : (await servingEnvironment(r.projectId, String(s.environment || (await import('../modules/index.js')).currentEnvironment())))?.releaseId;
  const find = (id: string) => prisma.release.findUnique({ where: { id }, select: { id: true, name: true, manifest: true } });
  const [now, to] = await Promise.all([runs ? find(runs) : null, find(r.targetId)]); if (!to) return null;
  // no release is pinned there: what runs is what is approved now
  const from = now ? { id: now.id as string | null, name: now.name, manifest: now.manifest as any } : { id: null, name: 'What is approved now', manifest: { bundle: await (await import('../platform/ops.js')).snapshotFor(r.projectId, '') } as any };
  type Row = { key: string; name: string; version: number | null; held: string; id?: string; values?: Record<string, any> };
  const rowsOf = (m: any, kind: 'rules' | 'flows' | 'settings'): Map<string, Row> => {
    const parts = m?.content || m?.bundle?.parts; const listed: any[] = (kind !== 'settings' && m?.[kind]) || [];
    const all: any[] = (kind === 'settings' && !m?.content ? parts?.productSettings : parts?.[kind]) || (parts ? [] : listed);
    return new Map(all.map(x => { const key = String(x.key ?? x.slug ?? x.name); const values = kind === 'settings' ? (x.values ?? { [String(m.key ?? '')]: x.value }) : undefined; const version = x.version ?? listed.find(l => l.slug === key)?.version ?? null;
      const { definition, inputSchema, outputSchema, ruleVariables } = contentOf(x);
      return [key, { key, name: x.name || key, version, id: x.id, values, held: JSON.stringify(stable(values ? { values, tunable: !!x.tunable } : !parts ? version : [kind === 'rules' ? definition : x.graph, inputSchema, outputSchema, ruleVariables])) }]; }));
  };
  const compare = async (kind: 'rules' | 'flows' | 'settings') => {
    const a = rowsOf(from.manifest, kind), b = rowsOf(to.manifest, kind); const both = [...b.values()].filter(x => a.has(x.key) && a.get(x.key)!.held !== x.held).map(x => [a.get(x.key)!, x] as const);
    const one = (x: Row) => ({ key: x.key, name: x.name, ...(kind !== 'settings' && { version: x.version }) });
    // the release of one unit keeps contents and no version numbers: the approved version with that content says which it was
    const ids = unit && kind === 'rules' ? both.flatMap(([x]) => x.id || []) : [];
    const versions = ids.length ? await prisma.ruleVersion.findMany({ where: { ruleId: { in: ids }, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { ruleId: true, version: true, definition: true } }) : [];
    const nth = (x: Row) => x.version ?? versions.find(v => v.ruleId === x.id && JSON.stringify(stable(v.definition)) === JSON.stringify(JSON.parse(x.held)[0]))?.version ?? null;
    return { added: [...b.values()].filter(x => !a.has(x.key)).map(one), removed: [...a.values()].filter(x => !b.has(x.key)).map(one),
      changed: both.map(([x, y]) => (kind !== 'settings' ? { key: y.key, name: y.name, from: nth(x), to: nth(y) } : { key: y.key, name: y.name, values: Array.from(new Set([...Object.keys(x.values!), ...Object.keys(y.values!)])).filter(p => JSON.stringify(x.values![p] ?? null) !== JSON.stringify(y.values![p] ?? null)).map(product => ({ product, from: x.values![product] ?? null, to: y.values![product] ?? null })) })) };
  };
  const [rules, flows, settings] = await Promise.all([compare('rules'), compare('flows'), compare('settings')]);
  return { from: { id: from.id, name: from.name }, to: { id: to.id, name: to.name }, rules, flows, settings };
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

/** Who did what in a project: approvals, edits, releases, promotions, live parameters, rollbacks, member changes. Read by whoever may view the audit area.
 *  f.by: only those of these people, by address; f.resourceId: only those of one item. */
export async function trail(projectIdOrSlug: string, user: AuthUser, q: { take?: number; before?: string; list?: Record<string, any> } = {}) {
  const p = await assertView(projectIdOrSlug, user, 'audit');
  await (await import('./access.service.js')).assertCapable(user, 'view_audit', { area: 'audit', workspaceId: p.workspaceId, projectId: p.id });
  const fmtA = (a: any) => ({ id: a.id, at: a.createdAt, by: a.user?.email || a.user?.name || null, userId: a.userId, action: a.action, resource: a.resource, resourceId: a.resourceId, details: a.details ?? null });
  const LQ = await import('../platform/listquery.js');
  if (q.list && LQ.wantsEnvelope(q.list)) {
    const base = { workspaceId: p.workspaceId, OR: [{ details: { path: ['projectId'], equals: p.id } }, { resourceId: p.id }, { resource: 'member' }], ...(q.list.signins === '0' ? { NOT: [{ action: { startsWith: 'auth.' } }, { action: { contains: 'login' } }, { action: { contains: 'logout' } }] } : {}) };
    const r = await (await import('../platform/audit-filter.js')).auditList(q.list, base);
    return { ...r, items: r.items.map(fmtA) };
  }
  const take = Math.min(Math.max(Number(q.take) || 100, 1), 500);
  const rows = await prisma.auditLog.findMany({
    where: { workspaceId: p.workspaceId, ...(q.before ? { createdAt: { lt: new Date(q.before) } } : {}),
      OR: [{ details: { path: ['projectId'], equals: p.id } }, { resourceId: p.id }, { resource: 'member' }] },
    orderBy: { createdAt: 'desc' }, take, include: { user: { select: { email: true, name: true } } },
  });
  return rows.map(fmtA);
}

/** Organization-level entries (member and role changes). */
export async function auditWorkspace(workspaceId: string, userId: string, action: string, resourceId: string, meta?: any) {
  if (!userId || userId === '__system__') return;
  await prisma.auditLog.create({ data: { workspaceId, userId, action, resource: 'member', resourceId, details: meta ?? {} } }).catch(() => {});
}
