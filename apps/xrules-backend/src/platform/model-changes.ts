// An offer set, and the names an imported model reads its input by, have no versions: callers get what the model row holds.
// So where the organization needs approval, a change of one that callers use does not touch the row. It waits as a request that
// holds the new content, and is written when somebody else approves it (as a change of a split does).
import { prisma } from '../config/database.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { stable } from '../services/live-version.js';
import type { AuthUser } from '../middleware/auth.js';

const same = (a: any, b: any) => JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null));
const pick = (c: any, keys: string[]) => Object.fromEntries(keys.map(k => [k, c?.[k] ?? null]));
const gov = () => import('../services/governance.service.js');
export const waitingChange = (modelId: string) => prisma.reviewRequest.findFirst({ where: { targetType: 'model_change', targetId: modelId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });

/** Do callers get this model: a live version of it, an approved rule or flow that names the offer set, or a decision it was already asked for? */
async function inUse(m: { id: string; projectId: string }): Promise<boolean> {
  if (await prisma.modelVersion.findFirst({ where: { modelId: m.id, status: 'PUBLISHED' }, select: { id: true } })) return true;
  if (await prisma.adaptiveDecision.findFirst({ where: { setId: m.id }, select: { id: true } })) return true;
  const ws = (await prisma.project.findUnique({ where: { id: m.projectId }, select: { workspaceId: true } }))?.workspaceId; const projectId = { in: (await prisma.project.findMany({ where: { workspaceId: ws }, select: { id: true } })).map(p => p.id) };
  const rules = await prisma.rule.findMany({ where: { projectId, type: 'NEXT_BEST_OFFER' as any }, select: { id: true } });
  if ((rules.length ? await prisma.ruleVersion.findMany({ where: { ruleId: { in: rules.map(r => r.id) }, status: 'PUBLISHED' }, select: { definition: true } }) : []).some(v => (v.definition as any)?.setId === m.id)) return true;
  const flows = await prisma.flow.findMany({ where: { projectId }, select: { id: true } });
  return (flows.length ? await prisma.flowVersion.findMany({ where: { flowId: { in: flows.map(f => f.id) }, status: 'PUBLISHED' }, select: { graph: true } }) : []).some(v => ((v.graph as any)?.nodes || []).some((n: any) => n?.data?.setId === m.id));
}

/** Ask for the change when it has to wait. false = it does not: write it now. */
export async function holdChange(m: { id: string; projectId: string; name: string; config: any }, next: Record<string, any>, user: AuthUser): Promise<boolean> {
  const keys = Object.keys(next).filter(k => !same(m.config?.[k], next[k])); const { audit, reviewRequired } = await gov();
  if (!keys.length || !(await reviewRequired(m.projectId)) || !(await inUse(m))) return false;
  await prisma.reviewRequest.updateMany({ where: { targetType: 'model_change', targetId: m.id, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  const r = await prisma.reviewRequest.create({ data: { projectId: m.projectId, targetType: 'model_change', targetId: m.id, title: m.config?.kind === 'nbo' ? `${m.name}: offers` : `${m.name}: input names`, submittedBy: user.email || user.userId, submittedById: user.userId,
    snapshot: { modelId: m.id, before: pick(m.config, keys), after: pick(next, keys) } as any } });
  await audit(m.projectId, user, 'review.submit', 'model_change', m.id, { reviewId: r.id, changed: keys });
  return true;
}

/** Approved: callers get it from now on. Not when the model was changed meanwhile: the approver compared with something else. */
export async function applyChange(r: any, approver: AuthUser) {
  const m = await prisma.model.findUnique({ where: { id: r.targetId } }); if (!m) throw new NotFoundError('Model');
  const { before, after } = r.snapshot as any; if (!same(pick(m.config, Object.keys(before)), before)) throw new AppError('CHANGED_SINCE_REQUEST', `${m.name} changed after this approval was asked for: withdraw the request and make the change again`, 409);
  await prisma.model.update({ where: { id: m.id }, data: { config: { ...((m.config as any) || {}), ...after } } });
  await (await gov()).audit(r.projectId, approver, 'model.update', 'model', m.id, { name: m.name, changed: Object.keys(after), reviewId: r.id, requestedBy: r.submittedBy });
}
