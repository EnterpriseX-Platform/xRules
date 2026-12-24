// ML inside the existing structure (TOR 4.13):
//   Data Sets › Prepare  — profile (stats, outliers, correlation, relevance) and prepare steps → new snapshot
//   Models › Train       — algorithm + parameters (+ grid/random search) on a Data Set → model version + report;
//                          the Data Set's preparation steps are learned again on the training rows and kept in the version,
//                          so a prediction takes raw columns and goes through the same steps
//   Models › Publish     — evaluation gate (metric ≥ threshold) and approval, like rules
//   Rules › Model Call   — predictions inside decision flows → REST APIs
//   POST /{tenant}/v1/predictions/{model} — a published version called directly with an API key (publicTenant.routes.ts)
// The maths runs in apps/xrules-ml (scikit-learn) at XRULES_ML_URL; this module owns data, versions and access.
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEditItem, assertProjectAccess, assertView } from '../services/_access.js';
import { assertViewItem } from '../services/view.js';
import { assertEditAny } from '../services/edit-any.js';
import { assertNotFrozen } from '../services/freeze.js';
import type { AuthUser } from '../middleware/auth.js';
import { registerHandler, enqueue, onLost } from './queue.js';
import { writeSnapshot, activate } from '../data/datasets-runtime.js';
import { resolveRef } from './scope.js';
import { askFor, endRequest, usesRequests } from './version-requests.js';

// training data is made by whoever keeps the data, and by the people who make the models from it
const mayMakeData = (projectId: string, user: AuthUser) => assertEditAny(projectId, user, ['data', 'models']);
const logModel = async (m: { id: string; projectId: string; name: string }, user: AuthUser, action: string, meta: any = {}) =>
  (await import('../services/governance.service.js')).audit(m.projectId, user, action, 'model', m.id, { name: m.name, ...meta });

const ML = () => process.env.XRULES_ML_URL || 'http://localhost:4600';
const MAX_ROWS = Number(process.env.XRULES_ML_MAX_ROWS || 200_000);

async function ml<T = any>(path: string, body: any, timeoutMs = 600_000): Promise<{ status: number; data: T }> {
  const r = await fetch(`${ML()}${path}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) })
    .catch((e: any) => { throw new ValidationError(`ML service unavailable (${e?.message || e})`); });
  const data: any = await r.json().catch(() => ({}));
  if (r.status >= 500) throw new AppError('ML_SERVICE_ERROR', `The ML service failed (${r.status}). The request was not the cause; try again or check the service log`, 502);
  // 4xx = the data or settings sent: the service says which row or field
  if (!r.ok && r.status !== 409) { const d = data?.detail; throw new ValidationError(typeof d === 'string' ? d : d?.message || d?.[0]?.msg || `The ML service refused the request (${r.status})`, d?.errors); }
  return { status: r.status, data };
}

export const catalogue = () => ml('/catalogue', null, 10_000).then(r => r.data);

// ---------------------------------------------------------------- data
async function datasetRows(datasetId: string, snapshotId?: string) {
  const ds = await prisma.dataset.findUnique({ where: { id: datasetId } });
  if (!ds) throw new NotFoundError('Data Set');
  const sid = snapshotId || ds.activeSnapshotId;
  if (!sid) throw new ValidationError(`Data Set ${ds.slug} has no active snapshot yet`);
  const rows = await prisma.datasetRow.findMany({ where: { snapshotId: sid }, select: { data: true }, take: MAX_ROWS, orderBy: { idx: 'asc' } });
  return { ds, snapshotId: sid, rows: rows.map(r => r.data as any) };
}

export async function profileDataset(datasetId: string, body: { target?: string; outlier?: string }, user: AuthUser) {
  const own = await prisma.dataset.findUnique({ where: { id: datasetId }, select: { projectId: true } }); if (!own) throw new NotFoundError('Data Set');
  await assertProjectAccess(own.projectId, user); await assertViewItem('dataset', datasetId, user);
  const { rows } = await datasetRows(datasetId);
  return (await ml('/profile', { rows, target: body.target || null, outlier: body.outlier || 'iqr' })).data;
}

/** The preparation behind a snapshot: its steps in order, and the oldest snapshot they start from (steps applied one Apply after another are joined).
 *  complete=false when an earlier snapshot is no longer kept: the steps before it cannot be repeated on raw rows. */
async function preparationOf(snapshotId: string): Promise<{ baseSnapshotId: string; steps: any[]; complete: boolean }> {
  let id = snapshotId; let steps: any[] = [];
  for (let i = 0; i < 100; i++) {
    const s = await prisma.datasetSnapshot.findUnique({ where: { id }, select: { datasetId: true, qualityReport: true } });
    const p = (s?.qualityReport as any)?.prepared;
    if (!p?.from || !Array.isArray(p.steps)) return { baseSnapshotId: id, steps, complete: true };
    const from = await prisma.datasetSnapshot.findUnique({ where: { id: p.from }, select: { datasetId: true } });
    if (from?.datasetId !== s!.datasetId) return { baseSnapshotId: id, steps, complete: false };
    steps = [...p.steps, ...steps]; id = p.from;
  }
  return { baseSnapshotId: id, steps, complete: false };
}

/** Preparation steps of the active snapshot (Models › Train shows what goes into the model). */
export async function datasetPreparation(datasetId: string, user: AuthUser) {
  const ds = await prisma.dataset.findUnique({ where: { id: datasetId } });
  if (!ds) throw new NotFoundError('Data Set');
  await assertProjectAccess(ds.projectId, user); await assertViewItem('dataset', ds.id, user);
  return ds.activeSnapshotId ? preparationOf(ds.activeSnapshotId) : { baseSnapshotId: null, steps: [], complete: true };
}

/** preview=true returns the first 50 rows and the fitted values; otherwise writes and activates a new snapshot. */
export async function prepareDataset(datasetId: string, body: { steps: any[]; preview?: boolean }, user: AuthUser) {
  if (!Array.isArray(body.steps) || !body.steps.length) throw new ValidationError('Add at least one step');
  const own = await prisma.dataset.findUnique({ where: { id: datasetId }, select: { projectId: true } }); if (!own) throw new NotFoundError('Data Set');
  await mayMakeData(own.projectId, user); await assertViewItem('dataset', datasetId, user);   // the answer holds its rows
  const { ds, snapshotId, rows } = await datasetRows(datasetId);
  const out = (await ml<any>('/prepare', { rows, steps: body.steps })).data;
  if (body.preview) return { rows: out.rows.slice(0, 50), total: out.rows.length, columns: out.columns, fitted: out.fitted };
  const report = { prepared: { from: snapshotId, steps: body.steps, fitted: out.fitted, by: user.email, at: new Date().toISOString() } };
  const snap = await writeSnapshot(ds.id, null, out.rows, ds.keyFields, ds.piiFields, report, rows.length - out.rows.length);
  await activate(ds.id, snap.id);
  await prisma.dataset.update({ where: { id: ds.id }, data: { rowCount: out.rows.length } }).catch(() => {});
  return { snapshotId: snap.id, rows: out.rows.length, columns: out.columns, fitted: out.fitted };
}

// ---------------------------------------------------------------- models
const fmtVersion = (v: any) => ({ id: v.id, modelId: v.modelId, version: v.version, status: v.status.toLowerCase(), config: v.config, report: v.report, error: v.error,
  createdAt: v.createdAt.toISOString(), trainedAt: v.trainedAt?.toISOString() ?? null, publishedAt: v.publishedAt?.toISOString() ?? null, hasArtifact: !!v.artifact });

async function modelFor(id: string, user: AuthUser, perm: 'read' | 'edit' = 'read') {
  const m = await prisma.model.findFirst({ where: { OR: [{ id }, { slug: id }] } });
  if (!m) throw new NotFoundError('Model');
  await (perm === 'edit' ? assertEditItem('model', m.id, user) : assertView(m.projectId, user, 'models'));
  return m;
}

export async function listVersions(modelId: string, user: AuthUser) {
  const m = await modelFor(modelId, user);
  const vs = await prisma.modelVersion.findMany({ where: { modelId: m.id }, orderBy: { version: 'desc' }, select: { id: true, modelId: true, version: true, status: true, config: true, report: true, error: true, createdById: true, createdAt: true, trainedAt: true, publishedAt: true } });
  const steps = await versionSteps(m, vs, user);
  return vs.map(v => ({ ...fmtVersion(v), signOff: v.report && (v.report as any).signOff || null, ...steps(v) }));
}

export async function getVersion(versionId: string, user: AuthUser) {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId }, include: { model: true } });
  if (!v) throw new NotFoundError('Model version');
  await assertView(v.model.projectId, user, 'models');
  return { ...fmtVersion(v), signOff: (v.report as any)?.signOff || null, ...(await versionSteps(v.model, [v], user))(v), model: { id: v.model.id, slug: v.model.slug, name: v.model.name, config: v.model.config } };
}

/** Settings named in a one-line message (the form shows the message on the field itself). */
const SETTING_NAME: Record<string, string> = { testSize: 'Test share: ', seed: 'Seed: ', 'search.iterations': 'Rounds: ', 'search.cv': 'Search folds: ' };

/** Start a training run; the queue worker calls the ML service and stores report + artifact. */
export async function train(modelId: string, body: any, user: AuthUser) {
  const m = await modelFor(modelId, user, 'edit');
  if (!body.dataset && !body.datasetId) throw new ValidationError('Choose a Data Set');
  if (!body.algorithm) throw new ValidationError('Choose an algorithm');
  if (!Array.isArray(body.features) || !body.features.length) throw new ValidationError('Choose at least one feature');
  // by id (the same name may exist in the project and in the shared ones) or by name, seen from the model's project
  const ds = body.datasetId ? await prisma.dataset.findUnique({ where: { id: String(body.datasetId) } }) : await resolveRef<any>('dataset', m.projectId, String(body.dataset));
  if (!ds) throw new NotFoundError(`Data Set ${body.dataset || body.datasetId}`);
  const [home, owner] = await Promise.all([m.projectId, ds.projectId].map(id => prisma.project.findUnique({ where: { id }, select: { workspaceId: true } })));
  if (home?.workspaceId !== owner?.workspaceId) throw new NotFoundError(`Data Set ${body.dataset || body.datasetId}`);
  await assertProjectAccess(ds.projectId, user); await assertViewItem('dataset', ds.id, user);
  if (!ds.activeSnapshotId) throw new ValidationError(`Data Set ${ds.slug} has no active snapshot yet`);
  const prep = await preparationOf(ds.activeSnapshotId);
  const settings = { algorithm: body.algorithm, target: body.target || null, features: body.features, params: body.params || {}, scaler: body.scaler || 'standard',
    testSize: body.testSize ?? 0.2, search: body.search && Object.keys(body.search.params || {}).length ? body.search : null, seed: body.seed ?? 42, steps: prep.steps };
  // wrong settings are refused here, before a version exists
  const { errors } = (await ml<any>('/validate', settings, 30_000)).data;
  if (errors?.length) throw new ValidationError(errors.map((e: any) => `${SETTING_NAME[e.field] ?? (/^params\./.test(e.field) ? `${e.field.slice(7)}: ` : '')}${e.message}`).join('; '), errors);
  const last = await prisma.modelVersion.findFirst({ where: { modelId: m.id }, orderBy: { version: 'desc' } });
  const config = { dataset: ds.slug, datasetId: ds.id, snapshotId: ds.activeSnapshotId, rawSnapshotId: prep.baseSnapshotId, preparationComplete: prep.complete,
    ...settings, testSize: Number(settings.testSize), seed: Number(settings.seed) };
  const v = await prisma.modelVersion.create({ data: { modelId: m.id, version: (last?.version ?? 0) + 1, status: 'TRAINING', config, createdById: user.userId } });
  await enqueue('ml.train', { versionId: v.id });
  await logModel(m, user, 'model.train', { version: v.version, algorithm: config.algorithm, dataset: ds.slug });
  return fmtVersion(v);
}

registerHandler('ml.train', async ({ versionId }: { versionId: string }) => {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId } });
  if (!v || v.status !== 'TRAINING') return;
  const c: any = v.config;
  try {
    const { rows } = await datasetRows(c.datasetId, c.rawSnapshotId || c.snapshotId);
    const r = await ml<any>('/train', { rows, algorithm: c.algorithm, target: c.target, features: c.features, params: c.params, scaler: c.scaler, testSize: c.testSize, search: c.search, seed: c.seed, steps: c.steps || [] });
    await prisma.modelVersion.update({ where: { id: v.id }, data: { status: 'READY', report: r.data.report, artifact: Buffer.from(r.data.artifact, 'base64'), trainedAt: new Date() } });
  } catch (e: any) {
    await prisma.modelVersion.update({ where: { id: v.id }, data: { status: 'FAILED', error: String(e?.message || e).slice(0, 2000) } });
  }
});
onLost('ml.train', async (p, message) => { await prisma.modelVersion.updateMany({ where: { id: p.versionId, status: 'TRAINING' }, data: { status: 'FAILED', error: message.slice(0, 2000) } }); });

/** The headline metric a gate checks, per task. */
const HEADLINE: Record<string, string> = { classification: 'f1', regression: 'r2', clustering: 'silhouette' };

/**
 * Why this person cannot publish a version now (empty = may publish); the one rule for the button and the server.
 * Where the organization requires approval, publishing is the approval: the approve right on models for people in teams, never
 * the person who trained or imported the version, and after Validation signed it off when a team does that (report.signOff).
 */
async function publishRules(m: { id: string; projectId: string }, user: AuthUser, apply = false) {
  const acc = await import('../services/access.service.js'); const tm = await import('../services/testmode.service.js'); const bg = await import('../services/breakglass.service.js');
  const { reviewRequired } = await import('../services/governance.service.js');
  const ws = (await prisma.project.findUnique({ where: { id: m.projectId }, select: { workspaceId: true } }))!.workspaceId;
  const review = await reviewRequired(m.projectId);
  const right = async (action: 'approve' | 'edit') => (await acc.can(user, 'models', action, { workspaceId: ws, projectId: m.projectId })).allowed;
  // no approval in this organization: whoever makes models puts them live, as before. Where a version goes live by a request, the approve right decides
  const may = await usesRequests(m.projectId) ? await right('approve') : !(await acc.teamsOf(ws, user)).length ? await assertProjectAccess(m.projectId, user, 'write').then(() => true, () => false) : await right('approve') || (!review && await right('edit'));
  const signOff = review && await acc.needsSignOff(ws, 'models');
  const ownOk = async () => (!tm.isProd() && !!(await bg.activeSession(ws, user.userId).catch(() => null)) && await bg.allowSelfApprove(ws)) || (apply ? await tm.sodBypass(user, ws, 'own model version') : await tm.adminBypass(user, ws));
  const bypass = review ? await ownOk() : true;
  return (v: { createdById?: string | null; report?: any }) => [
    ...(may ? [] : ['you are not an approver of models here']),
    ...(review && v.createdById === user.userId && !bypass ? ['you made this version, so someone else publishes it'] : []),
    ...(signOff && !v.report?.signOff ? ['Validation has not signed off'] : []),
    ...(signOff && v.report?.signOff?.userId === user.userId && !bypass ? ['you signed it off, so someone else publishes it'] : []),
  ];
}

/**
 * What this person can do with each version now, for the page: it shows no button the server refuses. publishBlocks = why they cannot
 * publish it; sendBlock = why whoever makes models cannot send it for approval; review = its open request and whose turn it is; sentBack = how the last one ended.
 */
async function versionSteps(m: { id: string; projectId: string; config?: any }, vs: { id: string; status: string }[], user: AuthUser) {
  const acc = await import('../services/access.service.js'); const ws = (await prisma.project.findUnique({ where: { id: m.projectId }, select: { workspaceId: true } }))!.workspaceId;
  const rules = await publishRules(m, user); const may = async (a: 'validate' | 'submit') => (await acc.can(user, 'models', a, { workspaceId: ws, projectId: m.projectId })).allowed;
  const signs = await (await import('../services/governance.service.js')).reviewRequired(m.projectId) && await acc.needsSignOff(ws, 'models'); const validates = signs && await may('validate');
  const sends = await usesRequests(m.projectId) && await assertProjectAccess(m.projectId, user, 'write').then(() => may('submit'), () => false);
  const bypass = validates && await (await import('../services/testmode.service.js')).adminBypass(user, ws);
  const asked = await prisma.reviewRequest.findMany({ where: { targetType: 'model_version', targetId: { in: vs.map(v => v.id) } }, select: { id: true, targetId: true, status: true, signedOffBy: true, signedOffAt: true, reviewedBy: true, decisionNote: true }, orderBy: { createdAt: 'asc' } });
  return (v: any) => {
    const snap = (v.config as any)?.kind === 'adaptive-snapshot', waits = !snap && (v.status === 'READY' || v.status === 'RETIRED'); const below = belowGate({ report: v.report, model: m }); const last = asked.filter(r => r.targetId === v.id).at(-1); const open = waits && last?.status === 'PENDING' ? last : null;
    return { publishBlocks: snap ? ['decide on this snapshot in Adaptive models'] : [...rules(v), ...(waits && below ? [below] : [])],
      maySignOff: waits && validates && !v.report?.signOff && (v.createdById !== user.userId || bypass), maySend: waits && sends && !open && !below, sendBlock: waits && sends && !open ? below : null,
      review: open && { id: open.id, waitsFor: signs && !open.signedOffAt ? 'signoff' : 'approval' }, sentBack: v.status === 'READY' && last?.status === 'REJECTED' ? { by: last.reviewedBy, note: last.decisionNote } : null };
  };
}

/** Validation's sign-off on one trained or imported version (kept in its report). Not the approval: an approver still publishes it. */
export async function signOffVersion(versionId: string, note: string | undefined, user: AuthUser) {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId }, include: { model: true } });
  if (!v) throw new NotFoundError('Model version');
  const p = await assertProjectAccess(v.model.projectId, user);
  const { assertCan } = await import('../services/access.service.js');
  await assertCan(user, 'models', 'validate', { workspaceId: p.workspaceId, projectId: p.id });
  if ((v.config as any)?.kind === 'adaptive-snapshot') throw new ValidationError('Decide on this snapshot in Adaptive models');
  if (v.status !== 'READY' && v.status !== 'RETIRED') throw new ValidationError(`Version ${v.version} is ${v.status.toLowerCase()}`);
  const rep: any = v.report || {};
  if (rep.signOff) throw new ValidationError(`already signed off by ${rep.signOff.by}`);
  if (v.createdById === user.userId && !(await (await import('../services/testmode.service.js')).sodBypass(user, p.workspaceId, 'own model version'))) throw new ForbiddenError('You made this version; someone else signs it off');
  // with teams the sign-off is a step of the request in Approvals, which writes it here as well
  if (await usesRequests(p.id)) await (await import('../services/governance.service.js')).signOff((await askFor('model_version', v.id, user, undefined, true)).id, note, user);
  else await markSigned(v.id, note, user);
  return getVersion(v.id, user);
}
export async function markSigned(versionId: string, note: string | undefined, user: AuthUser) {
  const v = await prisma.modelVersion.findUniqueOrThrow({ where: { id: versionId }, include: { model: true } });
  const signOff = { by: user.email || user.userId, userId: user.userId, at: new Date().toISOString(), note: String(note || '').trim().slice(0, 2000) || null };
  await prisma.modelVersion.update({ where: { id: v.id }, data: { report: { ...((v.report as any) || {}), signOff } } });
  await logModel(v.model, user, 'model.signoff', { version: v.version, note: signOff.note });
}

/** A request that is sent back or withdrawn takes its sign-off along: what went wrong is looked at again. A version that is live keeps it. */
export async function clearSignOff(versionId: string) {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId }, select: { status: true, report: true } }); if (!v || v.status === 'PUBLISHED' || !(v.report as any)?.signOff) return;
  const { signOff: _ended, ...report } = v.report as any; await prisma.modelVersion.update({ where: { id: versionId }, data: { report } });
}

/** The headline number of a version against the pass mark of its model. */
function marks(v: { report?: any; model: { config?: any } }) { const gate = v.model.config?.gate; const metric = gate?.metric || HEADLINE[v.report?.task]; return { gate, metric, value: v.report?.metrics?.[metric] }; }
/** Why the evaluation does not let this version go live; null = it does. */
export function belowGate(v: { report?: any; model: { config?: any } }): string | null {
  const { gate, metric, value } = marks(v);
  return gate?.min !== undefined && (value === undefined || value === null || Number(value) < Number(gate.min)) ? `Evaluation gate: ${metric} ${value ?? 'n/a'} is below ${gate.min}` : null;
}

/** Publish one version: the rules above, and the model's evaluation gate (model.config.gate = { metric, min }). */
export async function publish(versionId: string, user: AuthUser) {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId }, include: { model: true } });
  if (!v) throw new NotFoundError('Model version');
  await assertProjectAccess(v.model.projectId, user);
  if ((v.config as any)?.kind === 'adaptive-snapshot') throw new ValidationError('Decide on this snapshot in Adaptive models');
  const blocks = (await publishRules(v.model, user, true))(v);
  if (blocks.length) throw new ForbiddenError(`Cannot publish: ${blocks.join('; ')}`);
  await (await import('../services/testmode.service.js')).assertActAsApprovalAllowed(user, (await prisma.project.findUnique({ where: { id: v.model.projectId }, select: { workspaceId: true } }))!.workspaceId);
  if (v.status !== 'READY' && v.status !== 'RETIRED') throw new ValidationError(`Version ${v.version} is ${v.status.toLowerCase()}`);
  const below = belowGate(v); if (below) throw new ValidationError(below);       // before a request is made that nobody could approve
  const asked = await prisma.reviewRequest.findFirst({ where: { targetType: 'model_version', targetId: v.id, status: 'PENDING' }, select: { submittedById: true } });
  if (v.status !== 'RETIRED') await assertNotFrozen(v.model.projectId, user, { also: [asked?.submittedById] });   // one that was live before goes back
  // with teams a version goes live by the approval of a request, the same one as in Approvals
  if (await usesRequests(v.model.projectId)) await (await import('../services/governance.service.js')).decide((await askFor('model_version', v.id, user, undefined, true)).id, 'APPROVED', undefined, user);
  else { await putLive(v.id, user); await endRequest('model_version', v.id, v.model.projectId, true, null, user); }
  return getVersion(v.id, user);
}
/** The version goes live in place of the one before it, when its evaluation is good enough. */
export async function putLive(versionId: string, user: AuthUser) {
  const v = await prisma.modelVersion.findUniqueOrThrow({ where: { id: versionId }, include: { model: true } }); const rep: any = v.report || {}; const { metric, value } = marks(v);
  const below = belowGate(v); if (below) throw new ValidationError(below);
  await prisma.$transaction([
    prisma.modelVersion.updateMany({ where: { modelId: v.modelId, status: 'PUBLISHED' }, data: { status: 'RETIRED' } }),
    prisma.modelVersion.update({ where: { id: v.id }, data: { status: 'PUBLISHED', publishedAt: new Date() } }),
    prisma.model.update({ where: { id: v.modelId }, data: { status: 'ACTIVE', version: String(v.version) } }),
  ]);
  await logModel(v.model, user, 'model.publish', { version: v.version, ...(value !== undefined ? { [metric]: value } : {}), ...(rep.signOff ? { signedOffBy: rep.signOff.by } : {}) });
}

export async function setGate(modelId: string, gate: { metric?: string; min?: number | null }, user: AuthUser) {
  const m = await modelFor(modelId, user, 'edit');
  const cfg: any = { ...(m.config as any || {}), gate: gate.min === null || gate.min === undefined ? undefined : { metric: gate.metric, min: Number(gate.min) } };
  await prisma.model.update({ where: { id: m.id }, data: { config: cfg } });
  await logModel(m, user, 'model.gate', { from: (m.config as any)?.gate ?? null, to: cfg.gate ?? null });
  return { gate: cfg.gate ?? null };
}

/** Call the ML service about one version; the artifact goes along only when the service does not have it yet. */
async function onVersion(v: { id: string; version: number; status: string; artifact: any }, path: string, body: any = {}) {
  if (!v.artifact) throw new ValidationError(`Version ${v.version} is ${v.status.toLowerCase()}`);
  const r = await ml<any>(path, { ...body, versionId: v.id }, 60_000);
  return r.status === 409 ? ml<any>(path, { ...body, versionId: v.id, artifact: Buffer.from(v.artifact).toString('base64') }, 60_000) : r;
}

/** Predict with the published version (or a given one). Used by Model Call rules and the Try panel. */
export async function predict(projectId: string, modelRef: string, rows: any[], o: { versionId?: string; version?: number } = {}) {
  // own project first, then anywhere in the tenant
  const m = await prisma.model.findFirst({ where: { projectId, OR: [{ id: modelRef }, { slug: modelRef }] } })
    ?? await prisma.model.findFirst({ where: { OR: [{ id: modelRef }, { slug: modelRef }], project: { workspace: { projects: { some: { id: projectId } } } } } });
  if (!m) throw new NotFoundError(`Model ${modelRef}`);
  const v = o.versionId ? await prisma.modelVersion.findUnique({ where: { id: o.versionId } })
    : o.version ? await prisma.modelVersion.findFirst({ where: { modelId: m.id, version: Number(o.version) } })
    : await prisma.modelVersion.findFirst({ where: { modelId: m.id, status: 'PUBLISHED' } });
  if (!v) throw new ValidationError(o.version ? `Model ${m.slug} has no version ${o.version}` : `Model ${m.slug} has no published version`);
  // a pinned version must have been published (it may since have been retired by a newer one)
  if (o.version && !['PUBLISHED', 'RETIRED'].includes(v.status)) throw new ValidationError(`Model ${m.slug} version ${o.version} is ${v.status.toLowerCase()}, not published`);
  // imported files (PMML / pickle): model input name ← word or field name, from model.config.inputMap
  const map: Record<string, string> = (m.config as any)?.inputMap || {};
  if ((v.config as any)?.kind && Object.keys(map).length) rows = rows.map(r => ({ ...r, ...Object.fromEntries(Object.entries(map).filter(([, f]) => f).map(([k, f]) => [k, pathGet(r, f)])) }));
  const r = await onVersion(v, '/predict', { rows });
  return { model: m.slug, version: v.version, results: r.data.results };
}

const pathGet = (o: any, p: string) => (p in (o || {}) ? o[p] : String(p).split('.').reduce((x: any, k: string) => x?.[k], o));

/** Import a model file as a new version: PMML (text) or a scikit-learn pickle / joblib. Ready to publish; no training. */
export async function importArtifact(modelId: string, body: { fileName?: string; contentBase64?: string; note?: string }, user: AuthUser) {
  const m = await modelFor(modelId, user, 'edit');
  if (!body.contentBase64) throw new ValidationError('Choose a model file');
  const buf = Buffer.from(body.contentBase64, 'base64');
  if (buf.length > 20 * 1024 * 1024) throw new ValidationError('The file is larger than 20 MB');
  const isPmml = buf.subarray(0, 512).toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('<');
  const info: any = isPmml ? (await ml<any>('/pmml/inspect', { pmml: buf.toString('utf8') }, 30_000)).data
                           : (await ml<any>('/pickle/inspect', { artifact: body.contentBase64 }, 60_000)).data;
  if (!info.supported) throw new ValidationError(info.reason || 'This model type is not supported');
  const { createHash } = await import('node:crypto');
  const last = await prisma.modelVersion.findFirst({ where: { modelId: m.id }, orderBy: { version: 'desc' } });
  const kind = isPmml ? 'pmml' : 'pickle';
  const config = { kind, fileName: body.fileName || (isPmml ? 'model.pmml' : 'model.pkl'), algorithm: info.algorithm || info.modelType, features: (info.inputs || []).map((i: any) => i.name), note: body.note || null };
  const report = { kind, task: info.function, ...info, bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex'), importedBy: user.email };
  const v = await prisma.modelVersion.create({ data: { modelId: m.id, version: (last?.version ?? 0) + 1, status: 'READY', config, report, artifact: buf, trainedAt: new Date(), createdById: user.userId } });
  await logModel(m, user, 'model.import', { version: v.version, file: config.fileName, sha256: report.sha256 });
  if (m.type !== 'PMML' && isPmml) await prisma.model.update({ where: { id: m.id }, data: { type: 'PMML' } }).catch(() => {});
  return getVersion(v.id, user);
}

/** Which word / input field feeds each model input (imported models). Empty = same name. */
export async function setInputMap(modelId: string, map: Record<string, string>, user: AuthUser) {
  const m = await modelFor(modelId, user, 'edit');
  const clean = Object.fromEntries(Object.entries(map || {}).filter(([k, v]) => k && typeof v === 'string' && v.trim()).map(([k, v]) => [k, v.trim()]));
  await assertNotFrozen(m.projectId, user);
  if (await (await import('./model-changes.js')).holdChange(m as any, { inputMap: clean }, user)) return { inputMap: (m.config as any)?.inputMap || {}, waiting: clean };
  await prisma.model.update({ where: { id: m.id }, data: { config: { ...(m.config as any || {}), inputMap: clean } } });
  await logModel(m, user, 'model.input_map', { from: (m.config as any)?.inputMap ?? null, to: clean });
  return { inputMap: clean };
}

export async function tryPredict(versionId: string, rows: any[], user: AuthUser) {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId }, include: { model: true } });
  if (!v) throw new NotFoundError('Model version');
  await assertView(v.model.projectId, user, 'models');
  return predict(v.model.projectId, v.model.id, rows, { versionId });
}

/** What a model is called in its public address: the slug. When projects of a tenant share a slug it stays with the model that had it
 *  first (its callers keep working); the others are called by id. */
async function publicName(m: { id: string; slug: string }, workspaceId: string) {
  const first = await prisma.model.findFirst({ where: { slug: m.slug, project: { workspaceId } }, orderBy: { createdAt: 'asc' }, select: { id: true } });
  return first?.id === m.id ? m.slug : m.id;
}

/** Predictions for a caller outside the Studio (API key of the tenant): the published version, or ?v=N for one that was published before. */
export async function publicPredict(workspaceId: string, name: string, version: string | undefined, rows: any[], projectIds: string[] = []) {
  const hits = await prisma.model.findMany({ where: { OR: [{ id: name }, { slug: name }], project: { workspaceId }, ...(projectIds.length && { projectId: { in: projectIds } }) }, select: { id: true, projectId: true }, orderBy: { createdAt: 'asc' } });
  const m = hits.find(x => x.id === name) ?? hits[0];
  if (!m) throw new NotFoundError('Model');
  if (version !== undefined && !/^[1-9]\d*$/.test(version)) throw new ValidationError('v must be a version number');
  return predict(m.projectId, m.id, rows, version ? { version: Number(version) } : {});
}

/** How another system calls this version: address, the inputs it takes, and a request with the answer it really gives. */
export async function versionApi(versionId: string, user: AuthUser) {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId }, include: { model: { include: { project: { include: { workspace: { select: { slug: true } } } } } } } });
  if (!v) throw new NotFoundError('Model version');
  await assertView(v.model.projectId, user, 'models');
  const map: Record<string, string> = (v.config as any)?.kind ? (v.model.config as any)?.inputMap || {} : {};
  const inputs: any[] = (await onVersion(v, '/describe')).data.inputs.map((i: any) => ({ ...i, name: map[i.name] || i.name }));
  const row: any = {};
  for (const i of inputs) row[i.name] = i.example ?? (i.type === 'text' ? '' : 0);
  const request = { rows: [row] };
  const response = await predict(v.model.projectId, v.model.id, request.rows, { versionId }).catch(() => null);
  // the address answers for versions that are or were published
  const callable = ['PUBLISHED', 'RETIRED'].includes(v.status);
  return { path: callable ? `/${v.model.project.workspace.slug}/v1/predictions/${await publicName(v.model, v.model.project.workspaceId)}` : null, live: v.status === 'PUBLISHED', version: v.version, inputs, request, response };
}

/** Printable evaluation report (browser → Save as PDF). */
export async function reportHtml(versionId: string, user: AuthUser) {
  const v = await getVersion(versionId, user);
  const r: any = v.report || {}; const c: any = v.config;
  const esc = (x: any) => String(x ?? '').replace(/[&<>]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' } as any)[s]);
  const num = (x: any) => (typeof x === 'number' ? (Math.abs(x) >= 1000 ? x.toLocaleString('en-US', { maximumFractionDigits: 0 }) : Number.isInteger(x) ? String(x) : x.toFixed(4)) : esc(x));
  const rows = (o: any) => Object.entries(o || {}).map(([k, x]) => `<tr><th>${esc(k)}</th><td>${num(x)}</td></tr>`).join('');
  const conf = r.confusion ? `<h2>Confusion matrix</h2><table><tr><th>actual \\ predicted</th>${r.confusion.labels.map((l: any) => `<th>${esc(l)}</th>`).join('')}</tr>${r.confusion.matrix.map((row: any[], i: number) => `<tr><th>${esc(r.confusion.labels[i])}</th>${row.map(x => `<td>${x}</td>`).join('')}</tr>`).join('')}</table>` : '';
  const imp = r.importance?.length ? `<h2>Feature importance</h2><table>${r.importance.map((f: any) => `<tr><th>${esc(f.feature)}</th><td>${(f.score * 100).toFixed(1)}%</td></tr>`).join('')}</table>` : '';
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(v.model.name)} v${v.version} — evaluation</title>
<style>body{font:14px/1.5 -apple-system,Segoe UI,sans-serif;color:#161616;max-width:860px;margin:32px auto;padding:0 16px}h1{font-size:24px;font-weight:400}h2{font-size:16px;margin-top:28px}table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #e0e0e0;padding:6px 8px;text-align:left}th{font-weight:600;background:#f4f4f4}.muted{color:#525252}</style></head><body>
<h1>${esc(v.model.name)} · version ${v.version}</h1>
<p class="muted">Status ${esc(v.status)} · trained ${esc(v.trainedAt)} · ${esc(r.rows)} rows (${r.split ? `${r.split.train} train / ${r.split.test} test${r.removedRows ? ` / ${r.removedRows} outlier row${r.removedRows === 1 ? '' : 's'} left out of training` : ''}` : 'all rows'})</p>
<h2>Setup</h2><table>${rows({ 'Data Set': c.dataset, Algorithm: c.algorithm, Task: r.task, Target: c.target ?? '—', Features: (c.features || []).join(', '), ...(r.inputs?.length && { Inputs: r.inputs.map((i: any) => `${i.name} (${i.type})`).join(', ') }), Scaling: c.scaler, ...Object.fromEntries(Object.entries(r.params || {}).map(([k, x]) => [`param ${k}`, x])) })}</table>
${r.preparation?.length ? `<h2>Preparation</h2><table>${r.preparation.map((s: any, i: number) => `<tr><th>${i + 1}. ${esc(s.label)}</th><td>${esc(s.text)}</td></tr>`).join('')}</table>` : ''}
${c.preparationComplete === false ? '<p class="muted">Earlier preparation steps were applied before the oldest snapshot still kept; they are not part of this version</p>' : ''}
${r.search ? `<h2>Parameter search</h2><table>${rows({ Type: r.search.type === 'random' ? 'Random' : 'Grid', ...(r.search.iterations && { Rounds: r.search.iterations }), Tried: r.search.tried, 'Best CV score': r.search.bestScore, ...Object.fromEntries(Object.entries(r.search.best).map(([k, x]) => [`best ${k}`, x])) })}</table>` : ''}
<h2>Metrics</h2><table>${rows(r.metrics)}</table>${conf}${imp}
${r.clusters ? `<h2>Clusters</h2><table>${r.clusters.map((k: any) => `<tr><th>cluster ${k.cluster}</th><td>${k.size} rows</td></tr>`).join('')}</table>` : ''}
</body></html>`;
}

/** Create (or add a snapshot to) a Data Set from an uploaded Excel/CSV file — training data for models. */
export async function uploadDataset(body: { projectId: string; name: string; fileName: string; contentBase64: string; keyFields?: string[]; sheet?: string }, user: AuthUser) {
  if (!body.name?.trim()) throw new ValidationError('Name the Data Set');
  if (!body.contentBase64) throw new ValidationError('Choose a file');
  const p = await mayMakeData(body.projectId, user);
  const { readSheet } = await import('../data/files.js');
  const rows = await readSheet(Buffer.from(body.contentBase64, 'base64'), body.fileName || 'file.xlsx', body.sheet, 1);
  if (!rows.length) throw new ValidationError('The file has no data rows');
  const slug = body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `dataset-${Date.now()}`;
  const keyFields = (body.keyFields || []).filter(k => k in rows[0]);
  const ds = await prisma.dataset.upsert({ where: { projectId_slug: { projectId: p.id, slug } }, update: {},
    create: { projectId: p.id, slug, name: body.name.trim(), format: 'snapshot', keyFields } });
  const snap = await writeSnapshot(ds.id, null, rows, ds.keyFields, ds.piiFields, { uploaded: { file: body.fileName, by: user.email, at: new Date().toISOString() } }, 0);
  await activate(ds.id, snap.id);
  await prisma.dataset.update({ where: { id: ds.id }, data: { rowCount: rows.length } }).catch(() => {});
  return { id: ds.id, slug: ds.slug, rows: rows.length, columns: Object.keys(rows[0]) };
}

// ---------------------------------------------------------------- SQL source
// A Data Set can be filled from a read-only SQL query on a Connection (Oracle / Postgres).
// The query is checked by the connector guard (one SELECT / WITH statement, no write keywords,
// allowed objects), runs inside a read-only transaction where the driver supports it, and is
// capped by rows and time. Each run writes a new snapshot; the query is kept on the Data Set
// (schema.source) so "Refresh" can run it again. Credentials stay encrypted on the Connection.
const SQL_MAX_ROWS = Number(process.env.XRULES_SQL_MAX_ROWS || MAX_ROWS);
const SQL_TIMEOUT_MS = Number(process.env.XRULES_SQL_TIMEOUT_MS || 60_000);

type SqlSource = { connectionId: string; sql: string; limit?: number; timeoutSec?: number };

async function runSqlSource(src: SqlSource, user: AuthUser, previewRows?: number) {
  if (!src.connectionId) throw new ValidationError('Choose a connection');
  if (!src.sql?.trim()) throw new ValidationError('Write a SELECT query');
  const { resolveForUser } = await import('../services/connections.service.js');
  const { connection, rc } = await resolveForUser(src.connectionId, user, 'write');
  if (!['oracle', 'postgres'].includes(rc.type)) throw new ValidationError(`SQL is not supported for ${String(connection.type).toLowerCase()} connections`);
  const { query, assertReadOnlySql } = await import('../data/connectors.js');
  try { assertReadOnlySql(src.sql, rc.allowedObjects); } catch (e: any) { throw new ValidationError(e.message); }
  const limit = Math.min(Math.max(1, Number(src.limit) || SQL_MAX_ROWS), SQL_MAX_ROWS);
  const timeoutMs = Math.min(Math.max(1, Number(src.timeoutSec) || SQL_TIMEOUT_MS / 1000) * 1000, SQL_TIMEOUT_MS);
  const t0 = Date.now();
  const rows = await query(rc, src.sql, [], previewRows ? Math.min(previewRows, limit) : limit, timeoutMs)
    .catch((e: any) => { throw new ValidationError(`Query failed: ${String(e?.message || e).slice(0, 500)}`); });
  return { connection, rows, limit, timeoutMs, ms: Date.now() - t0 };
}

/** preview=true returns the first 50 rows only; otherwise creates the Data Set (or adds a snapshot) from the query. */
export async function queryDataset(body: { projectId: string; name?: string; datasetId?: string; connectionId: string; sql: string; limit?: number; timeoutSec?: number; keyFields?: string[]; preview?: boolean }, user: AuthUser) {
  const src: SqlSource = { connectionId: body.connectionId, sql: String(body.sql || '').trim().replace(/;+\s*$/, ''), limit: body.limit, timeoutSec: body.timeoutSec };
  if (body.preview) {
    // no project named: the one of the connection, so the right on data is always asked
    const at = body.projectId || (await prisma.connection.findFirst({ where: { OR: [{ id: body.connectionId }, { slug: body.connectionId }] }, select: { projectId: true } }))?.projectId;
    if (!at) throw new NotFoundError('Connection');
    await mayMakeData(at, user);
    const r = await runSqlSource(src, user, 50);
    return { rows: r.rows, columns: r.rows[0] ? Object.keys(r.rows[0]) : [], ms: r.ms };
  }
  let ds: any;
  if (body.datasetId) {
    ds = await prisma.dataset.findUnique({ where: { id: body.datasetId } });
    if (!ds) throw new NotFoundError('Data Set');
    await mayMakeData(ds.projectId, user);
  } else if (!body.name?.trim()) throw new ValidationError('Name the Data Set');
  else await mayMakeData(body.projectId, user);
  const r = await runSqlSource(src, user);
  if (!r.rows.length) throw new ValidationError('The query returned no rows');
  if (!ds) {
    const p = await assertProjectAccess(body.projectId, user, 'write');   // the right on data is asked above, before the query runs
    const slug = body.name!.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `dataset-${Date.now()}`;
    const keyFields = (body.keyFields || []).filter(k => k in r.rows[0]);
    ds = await prisma.dataset.upsert({ where: { projectId_slug: { projectId: p.id, slug } }, update: {},
      create: { projectId: p.id, slug, name: body.name!.trim(), format: 'snapshot', keyFields } });
  }
  const source = { kind: 'sql', connectionId: r.connection.id, connection: r.connection.slug, sql: src.sql, limit: r.limit, timeoutSec: r.timeoutMs / 1000 };
  const snap = await writeSnapshot(ds.id, null, r.rows, ds.keyFields, ds.piiFields,
    { query: { connection: r.connection.slug, rows: r.rows.length, truncated: r.rows.length >= r.limit, ms: r.ms, by: user.email, at: new Date().toISOString() } }, 0);
  await activate(ds.id, snap.id);
  await prisma.dataset.update({ where: { id: ds.id }, data: { rowCount: r.rows.length, uri: `connection:${r.connection.slug}`, schema: { ...((ds.schema as any) || {}), source } } }).catch(() => {});
  return { id: ds.id, slug: ds.slug, snapshotId: snap.id, rows: r.rows.length, truncated: r.rows.length >= r.limit, columns: Object.keys(r.rows[0]), ms: r.ms };
}

/** Run the Data Set's saved query again → new active snapshot (the previous one is kept). */
export async function refreshDataset(datasetId: string, user: AuthUser) {
  const ds = await prisma.dataset.findUnique({ where: { id: datasetId } });
  if (!ds) throw new NotFoundError('Data Set');
  const s: any = (ds.schema as any)?.source;
  if (s?.kind !== 'sql') throw new ValidationError('This Data Set has no saved query');
  return queryDataset({ projectId: ds.projectId, datasetId: ds.id, connectionId: s.connectionId, sql: s.sql, limit: s.limit, timeoutSec: s.timeoutSec }, user);
}
