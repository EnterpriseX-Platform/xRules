// A new version of a scorecard, a snapshot of an adaptive model and a trained model wait like every other change, when the
// organization works with teams and needs approval: Model Validation signs the version off, then somebody else with the approve
// right decides. The request is an ordinary one (Approvals, My work, the bell); its target is the version, which never changes.
// Without teams, or with approval switched off, a version is decided on its own page and there is no request.
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { settingsOf } from './model-changes.js';

export const VERSION_TYPES = ['scorecard_version', 'adaptive_snapshot', 'model_version'] as const;
export type VersionType = typeof VERSION_TYPES[number];
export const isVersion = (targetType: string): targetType is VersionType => (VERSION_TYPES as readonly string[]).includes(targetType);

export interface Version { type: VersionType; id: string; projectId: string; title: string; version: number; waits: boolean; is: string; madeBy: string | null; madeAt: Date; note: string | null; ruleId?: string; modelId?: string; snapshot: any; evidence?: any; signOff?: any; below?: string | null }

export async function usesRequests(projectId: string): Promise<boolean> {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }); if (!p) return false;
  const cfg = await (await import('../services/access.service.js')).getConfig(p.workspaceId);
  return cfg.enabled && cfg.teams.length > 0 && (await import('../services/governance.service.js')).reviewRequired(projectId);
}

/** The version a request is about: whose it is, whether it still waits, and what an approver compares. */
export async function versionOf(type: VersionType, id: string): Promise<Version> {
  if (type === 'scorecard_version') {
    const v = await prisma.ruleVersion.findUnique({ where: { id } }); const r = v && await prisma.rule.findUnique({ where: { id: v.ruleId } }); if (!v || !r) throw new NotFoundError('Scorecard version');
    const live = await prisma.ruleVersion.findFirst({ where: { ruleId: r.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { version: true, definition: true, outputSchema: true } });
    const contract = (x: any) => { const c = x?.outputSchema?.['x-contract'] ?? (r.outputSchema as any)?.['x-contract']; return c ? { outputs: c.outputs ?? null, segments: c.segments ?? [] } : null; };
    return { type, id, projectId: r.projectId, title: `${r.name} version ${v.version}`, version: v.version, waits: v.status === 'DRAFT', is: v.status === 'PUBLISHED' ? 'approved' : 'sent back', madeBy: v.createdById, madeAt: v.createdAt, note: v.message, ruleId: r.id,
      snapshot: { type: r.type, ruleId: r.id, scorecard: (r.outputSchema as any)?.['x-contract']?.code ?? null, version: v.version, definition: v.definition, contract: contract(v), liveVersion: live?.version ?? null, live: live?.definition ?? null, liveContract: live ? contract(live) : null } };
  }
  const v = await prisma.modelVersion.findUnique({ where: { id }, select: { id: true, version: true, status: true, config: true, report: true, createdById: true, createdAt: true, model: { select: { id: true, name: true, projectId: true, config: true } } } });
  if (!v || ((v.config as any)?.kind === 'adaptive-snapshot') !== (type === 'adaptive_snapshot')) throw new NotFoundError('Model version');
  const live = await prisma.modelVersion.findFirst({ where: { modelId: v.model.id, status: 'PUBLISHED' }, select: { version: true, report: true } }); const rep: any = v.report || {}, was: any = live?.report || {};
  const base = { type, id, projectId: v.model.projectId, title: `${v.model.name} version ${v.version}`, version: v.version, is: v.status.toLowerCase(), madeBy: v.createdById, madeAt: v.createdAt, modelId: v.model.id };
  if (type === 'adaptive_snapshot') return { ...base, waits: v.status === 'READY', note: rep.note ?? null, snapshot: { modelId: v.model.id, version: v.version, liveVersion: live?.version ?? null, summary: rep.summary ?? null, liveSummary: was.summary ?? null, predictors: rep.predictors ?? null, ...settingsOf(v.model.config) } };
  // a version that was live before may go live again
  return { ...base, waits: v.status === 'READY' || v.status === 'RETIRED', note: null, signOff: rep.signOff, below: (await import('./ml.js')).belowGate(v), ...(rep.metrics && { evidence: { metrics: rep.metrics } }),
    snapshot: { modelId: v.model.id, version: v.version, liveVersion: live?.version ?? null, algorithm: (v.config as any)?.algorithm ?? null, features: (v.config as any)?.features ?? null, metrics: rep.metrics ?? null, liveMetrics: was.metrics ?? null, ...settingsOf(v.model.config) } };
}

export const requestOf = (type: VersionType, id: string) => prisma.reviewRequest.findFirst({ where: { targetType: type, targetId: id, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });

/**
 * The open request of a version; made when there is none yet (a new version, or one from before versions had requests), in the name of who made the version.
 * deciding: `user` is about to decide on it and does not ask for anything, so a maker nobody knows any more is not replaced by them.
 */
export async function askFor(type: VersionType, id: string, user: AuthUser, note?: string | null, deciding = false) {
  const open = await requestOf(type, id); if (open) return open;
  const v = await versionOf(type, id); if (!v.waits) throw new ValidationError(`${v.title} is not waiting for approval: it is ${v.is}`);
  const maker = v.madeBy && v.madeBy !== user.userId ? await prisma.user.findUnique({ where: { id: v.madeBy }, select: { id: true, email: true } }) : null;
  const by = maker ? { submittedBy: maker.email || maker.id, submittedById: maker.id } : deciding && v.madeBy !== user.userId ? { submittedBy: v.madeBy || 'unknown', submittedById: v.madeBy } : { submittedBy: user.email || user.userId, submittedById: user.userId };
  const r = await prisma.reviewRequest.create({ data: { projectId: v.projectId, targetType: type, targetId: id, title: v.title, ...by, note: note ?? v.note, evidence: v.evidence, snapshot: v.snapshot,
    ...(v.signOff && { signedOffBy: v.signOff.by, signedOffById: v.signOff.userId, signedOffAt: new Date(v.signOff.at), signOffNote: v.signOff.note }) } });
  await (await import('../services/governance.service.js')).audit(v.projectId, user, 'review.submit', type, id, { reviewId: r.id });
  return r;
}

/** Did this person make the version, or change what it holds before it was made? Then somebody else signs it off and approves it. */
export async function workedOn(v: Version, user: AuthUser, workspaceId: string): Promise<'made' | 'changed' | null> {
  if (v.madeBy === user.userId) return 'made';
  return v.ruleId && await (await import('../services/governance.service.js')).wroteRule(v.ruleId, v.projectId, user, workspaceId, v.madeAt) ? 'changed' : null;
}

/** Approve or send back on the version's own page: Validation's Approve is its sign-off, the approver's puts the version live. */
export async function decideVersion(type: VersionType, id: string, d: { decision: 'approve' | 'reject'; note?: string }, user: AuthUser) {
  const v = await versionOf(type, id); const { areaOf, can, needsSignOff } = await import('../services/access.service.js'); const gov = await import('../services/governance.service.js');
  const { area, ...ctx } = await areaOf(type, id); const may = async (x: 'validate' | 'approve') => (await can(user, area, x, { ...ctx, projectId: v.projectId })).allowed;
  const signs = await may('validate'); if (!signs && !(await may('approve'))) throw new ForbiddenError('Only someone who may sign off models, or approve them, decides on a version');
  const r = await askFor(type, id, user, undefined, true);
  if (d.decision !== 'approve') await gov.decide(r.id, 'REJECTED', d.note, user);
  else if (signs && !r.signedOffAt && await needsSignOff((await prisma.project.findUniqueOrThrow({ where: { id: v.projectId }, select: { workspaceId: true } })).workspaceId, area)) await gov.signOff(r.id, d.note, user);
  else await gov.decide(r.id, 'APPROVED', d.note, user);
}

/** What the sign-off, the decision or a withdrawal of the request does to the version. */
export async function signedOff(r: any, note: string | undefined, user: AuthUser) { if (r.targetType === 'model_version') await (await import('./ml.js')).markSigned(r.targetId, note, user); }
export async function decided(r: any, approved: boolean, note: string | null | undefined, user: AuthUser) {
  if (r.targetType === 'scorecard_version') return (await import('./scorecards.js')).settle(r.targetId, approved, note, user);
  if (r.targetType === 'adaptive_snapshot') return (await import('./adaptive.js')).settle(r.targetId, approved, note, user);
  // sent back: the version stays ready, another request can be made for it, and it is signed off again then
  const m = await import('./ml.js'); return approved ? m.putLive(r.targetId, user) : m.clearSignOff(r.targetId);
}
/** The version was decided on its own page (teams or approval are switched off since it was asked for): the request that waited for it ends with it. */
export async function endRequest(type: VersionType, id: string, projectId: string, approved: boolean, note: string | null | undefined, user: AuthUser) {
  const r = await requestOf(type, id); if (!r) return;
  await prisma.reviewRequest.updateMany({ where: { targetType: type, targetId: id, status: 'PENDING' }, data: { status: approved ? 'APPROVED' : 'REJECTED', reviewedBy: user.email || user.userId, decisionNote: note || null, decidedAt: new Date() } });
  await (await import('../services/governance.service.js')).audit(projectId, user, approved ? 'review.approved' : 'review.rejected', type, id, { reviewId: r.id, requestedBy: r.submittedBy });
}
