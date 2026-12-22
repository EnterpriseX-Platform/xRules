// An offer set, the predictors an adaptive model scores by and the names an imported model reads its input by have no versions:
// callers get what the model row holds.
// So where the organization needs approval, a change of one that callers use does not touch the row. It waits as a request that
// holds the new content, and is written when somebody else approves it (as a change of a split does). What was sent for approval
// with the model counts as use: the approver decides on the content it was sent with.
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { stable } from '../services/live-version.js';
import type { AuthUser } from '../middleware/auth.js';

const same = (a: any, b: any) => JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null));
const pick = (c: any, keys: string[]) => Object.fromEntries(keys.map(k => [k, c?.[k] ?? null]));
const gov = () => import('../services/governance.service.js');
export const waitingChange = (modelId: string) => prisma.reviewRequest.findFirst({ where: { targetType: 'model_change', targetId: modelId, status: 'PENDING' }, orderBy: { createdAt: 'desc' } });

/** The settings callers get at once from the row. The pass mark, the offer an adaptive model is for and what it counts as positive change no answer. */
const reach = (m: { config: any }): string[] => (m.config?.kind === 'nbo' ? ['offers', 'topN', 'contact', 'keyPath'] : m.config?.kind === 'adaptive' ? ['predictors', 'prior'] : ['inputMap']);
/** What a version of this model answers with besides itself, for the request to put it live. */
export const settingsOf = (config: any) => (config?.kind === 'adaptive' ? { scoredBy: config.predictors ?? null, prior: config.prior ?? null } : { inputMap: config?.inputMap ?? null });
type Row = { id: string; slug: string; projectId: string; name: string; config: any };

type Use = { name: string; waits?: boolean };
/** Does this content name the model where it is called: a rule, the boxes of a flow, a challenger, a whole release, what a request holds? */
const calls = (x: any, is: (ref: any) => boolean): boolean => (Array.isArray(x) ? x.some(y => calls(y, is)) : !!x && typeof x === 'object' && Object.entries(x).some(([k, v]) => (['setId', 'model', 'modelId'].includes(k) && is(v)) || calls(v, is)));

/**
 * What uses this model: approved rules and flows, challengers that answer live calls, releases an environment serves, offer sets in use
 * that score with it, and what waits for approval (`waits`): that was sent with the model as it is now.
 * newest: only the version of a rule or a flow that callers get now.
 */
async function usedBy(m: Row, newest = false): Promise<Use[]> {
  const ws = (await prisma.project.findUnique({ where: { id: m.projectId }, select: { workspaceId: true } }))?.workspaceId; const projectId = { in: (await prisma.project.findMany({ where: { workspaceId: ws }, select: { id: true } })).map(p => p.id) };
  // a name finds the model of the caller's own project first (ml.ts predict)
  const own = new Set((await prisma.model.findMany({ where: { projectId, slug: m.slug }, select: { projectId: true } })).map(x => x.projectId));
  const from = (project: string) => (ref: any) => ref === m.id || (ref === m.slug && (project === m.projectId || !own.has(project)));
  const live = <T extends { version: number }>(vs: T[]) => (newest ? vs.sort((a, b) => b.version - a.version).slice(0, 1) : vs); const out: Use[] = [];
  const rules = (await prisma.rule.findMany({ where: { projectId, type: { in: ['NEXT_BEST_OFFER', 'MODEL_CALL', 'RULE_FLOW'] as any } }, select: { id: true, name: true, projectId: true } }));
  const rv = rules.length ? await prisma.ruleVersion.findMany({ where: { ruleId: { in: rules.map(r => r.id) }, status: 'PUBLISHED' }, select: { ruleId: true, version: true, definition: true } }) : [];
  for (const r of rules) if (live(rv.filter(v => v.ruleId === r.id)).some(v => calls(v.definition, from(r.projectId)))) out.push({ name: r.name });
  const flows = await prisma.flow.findMany({ where: { projectId }, select: { id: true, name: true, projectId: true } });
  const fv = flows.length ? await prisma.flowVersion.findMany({ where: { flowId: { in: flows.map(f => f.id) }, status: 'PUBLISHED' }, select: { flowId: true, version: true, graph: true } }) : [];
  for (const f of flows) if (live(fv.filter(v => v.flowId === f.id)).some(v => calls(v.graph, from(f.projectId)))) out.push({ name: f.name });
  // a challenger answers with its own definitions, which are no version of a rule
  for (const e of await prisma.experiment.findMany({ where: { projectId, status: 'RUNNING', deletedAt: null }, select: { name: true, projectId: true, changes: true } }))
    if (Object.values<any>((e.changes as any) || {}).some(c => calls(c?.challenger, from(e.projectId)))) out.push({ name: e.name });
  // a request about the model itself is no use of it
  const versions = new Set((await prisma.modelVersion.findMany({ where: { modelId: m.id }, select: { id: true } })).map(v => v.id));
  const asked = (await prisma.reviewRequest.findMany({ where: { projectId, status: 'PENDING' }, select: { targetId: true, title: true, projectId: true, snapshot: true } })).filter(r => r.targetId !== m.id && !versions.has(r.targetId));
  for (const r of asked) if (calls(r.snapshot, from(r.projectId))) out.push({ name: r.title, waits: true });
  // an environment can serve a release with older or never separately approved content; a request to approve or move one holds its id only
  const envs = await prisma.environment.findMany({ where: { projectId }, select: { releaseId: true, overrides: true } });
  const served = new Set(envs.flatMap(e => [e.releaseId, ...Object.values<any>((e.overrides as any)?.units || {}).map(u => u?.releaseId)]).filter(Boolean) as string[]);
  const ids = Array.from(new Set([...served, ...asked.map(r => r.targetId)]));
  for (const r of ids.length ? await prisma.release.findMany({ where: { id: { in: ids }, projectId }, select: { id: true, name: true, projectId: true, manifest: true } }) : []) if (calls(r.manifest, from(r.projectId))) out.push({ name: r.name, ...(!served.has(r.id) && { waits: true }) });
  // before a snapshot is approved an offer set scores with the starting propensity of the model. A set is called directly too: one that gave a decision is in use
  if (m.config?.kind === 'adaptive') for (const s of await prisma.model.findMany({ where: { projectId }, select: { id: true, slug: true, projectId: true, name: true, config: true } }) as Row[])
    if (s.config?.kind === 'nbo' && (s.config.offers || []).some((o: any) => o?.modelId === m.id)) { const by = await usedBy(s, newest), gave = await answered(s); if (by.length || gave) out.push({ name: s.name, ...(!gave && by.every(x => x.waits) && { waits: true }) }); }
  return out;
}
const answered = async (s: { id: string }) => !!(await prisma.adaptiveDecision.findFirst({ where: { setId: s.id }, select: { id: true } }));
/** The open requests to put a version of this model live. */
const versionsAsked = async (modelId: string) => prisma.reviewRequest.findMany({ where: { targetType: { in: ['model_version', 'adaptive_snapshot'] }, status: 'PENDING', targetId: { in: (await prisma.modelVersion.findMany({ where: { modelId }, select: { id: true } })).map(v => v.id) } }, select: { id: true, snapshot: true } });

/**
 * Do callers get this model, or did somebody ask for that: a live version of it, a decision it was already asked for, something that uses
 * it, or a version that waits for approval? Validation signs a version off, and an approver decides on it, with the settings as they are.
 */
async function inUse(m: Row): Promise<boolean> {
  if (await prisma.modelVersion.findFirst({ where: { modelId: m.id, status: 'PUBLISHED' }, select: { id: true } })) return true;
  return await answered(m) || (await versionsAsked(m.id)).length > 0 || (await usedBy(m)).length > 0;
}

/** A model that approved work answers with, or that waits for approval with something, is not deleted under it, as a rule or a flow is not. */
export async function assertNotUsed(m: Row) {
  if (!(await (await gov()).reviewRequired(m.projectId))) return;
  const all = await usedBy(m, true); const live = all.filter(x => !x.waits); const by = Array.from(new Set((live.length ? live : all).map(x => `"${x.name}"`))); if (!by.length) return;
  const s = by.length > 1 ? '' : 's';
  throw new AppError('IN_USE', `"${m.name}" cannot be deleted: ${by.join(', ')} ${live.length ? `answer${s} callers with it. Take it out there and have that approved, then delete it` : `wait${s} for approval with it. Withdraw the request first`}`, 409);
}

/** All settings of a model sent at once (PUT /models/:id): checked as on its own address, and what reaches callers waits. config = what to write now. */
export async function holdConfig(m: Row, sent: any, user: AuthUser): Promise<{ config: any; waits: boolean }> {
  if (!sent || typeof sent !== 'object' || Array.isArray(sent)) throw new ValidationError('config must be an object');
  const kind = m.config?.kind; let next = { ...sent, ...(kind && { kind: sent.kind ?? kind }) };
  if ((next.kind ?? null) !== (kind ?? null) && (kind || await inUse(m))) throw new ValidationError('The kind of a model does not change: make a new one');
  if (kind === 'nbo') next = { ...next, ...await (await import('./adaptive.js')).checkedSet(m.projectId, next) };
  if (kind === 'adaptive' && !(Array.isArray(next.predictors) && next.predictors.length)) throw new ValidationError('At least one predictor is needed');
  const keys = reach(m); if (!(await holdChange(m, pick(next, keys), user))) return { config: next, waits: false };
  for (const k of keys) { delete next[k]; if (m.config?.[k] !== undefined) next[k] = m.config[k]; }
  return { config: next, waits: true };
}

/** Ask for the change when it has to wait. false = it does not: write it now. */
export async function holdChange(m: Row, next: Record<string, any>, user: AuthUser): Promise<boolean> {
  const keys = Object.keys(next).filter(k => !same(m.config?.[k], next[k])); const { audit, reviewRequired } = await gov();
  if (!keys.length || !(await reviewRequired(m.projectId)) || !(await inUse(m))) return false;
  await prisma.reviewRequest.updateMany({ where: { targetType: 'model_change', targetId: m.id, status: 'PENDING' }, data: { status: 'WITHDRAWN', decidedAt: new Date() } });
  const r = await prisma.reviewRequest.create({ data: { projectId: m.projectId, targetType: 'model_change', targetId: m.id, title: `${m.name}: ${m.config?.kind === 'nbo' ? 'offers' : m.config?.kind === 'adaptive' ? 'predictors' : 'input names'}`, submittedBy: user.email || user.userId, submittedById: user.userId,
    snapshot: { modelId: m.id, before: pick(m.config, keys), after: pick(next, keys) } as any } });
  await audit(m.projectId, user, 'review.submit', 'model_change', m.id, { reviewId: r.id, changed: keys });
  return true;
}

/** Approved: callers get it from now on. Not when the model was changed meanwhile: the approver compared with something else. */
export async function applyChange(r: any, approver: AuthUser) {
  const m = await prisma.model.findUnique({ where: { id: r.targetId } }); if (!m) throw new NotFoundError('Model');
  const { before, after } = r.snapshot as any; if (!same(pick(m.config, Object.keys(before)), before)) throw new AppError('CHANGED_SINCE_REQUEST', `${m.name} changed after this approval was asked for: withdraw the request and make the change again`, 409);
  const config = { ...((m.config as any) || {}), ...after };
  if (after.offers) await (await import('./adaptive.js')).checkedSet(m.projectId, config);   // a model of one of the offers can be gone by now
  await prisma.model.update({ where: { id: m.id }, data: { config } });
  // a version that waits goes live with these settings: its request shows them
  for (const v of await versionsAsked(m.id)) await prisma.reviewRequest.update({ where: { id: v.id }, data: { snapshot: { ...((v.snapshot as any) || {}), ...settingsOf(config) } } });
  await (await gov()).audit(r.projectId, approver, 'model.update', 'model', m.id, { name: m.name, changed: Object.keys(after), reviewId: r.id, requestedBy: r.submittedBy });
}
