// Adaptive models and next-best-offer.
//
// Adaptive model = a Model row with config.kind "adaptive": { offer, predictors, positives, prior }.
//   Its learning state (counts per predictor bin, learning curve) lives in Model.metadata and moves on every outcome.
//   Snapshots are ModelVersion rows (config.kind "adaptive-snapshot", artifact = the frozen state). Live decisions use
//   the snapshot Model Validation approved (status PUBLISHED); until one is approved the model learns in shadow and
//   live decisions use the starting propensity.
// Offer set = a Model row with config.kind "nbo": offers (eligibility, value, cost, lever, model), top N, contact limits.
//   decide(): 1 eligibility filters the offers, 2 each is scored propensity × value − cost + lever,
//   3 arbitration keeps the top N within the contact limits. Every offer comes back with its reasons.
// Outcomes: POST /adaptive/outcomes { decisionId, outcome: accepted|rejected|good|bad, offer?, at? } (or the public
//   /api/v1/adaptive/outcomes with an API key) — stored on the decision and learnt by that offer's model.
import { prisma } from '../config/database.js';
import { AppError, NotFoundError, ValidationError, ForbiddenError } from '../utils/errors.js';
import { assertEdit, assertEditItem, assertProjectAccess, assertView } from '../services/_access.js';
import { assertNotFrozen } from '../services/freeze.js';
import type { AuthUser } from '../middleware/auth.js';
import * as L from './adaptive-learner.js';
import { assertReach, type Run } from './scope.js';
import { askFor, decideVersion, endRequest, usesRequests } from './version-requests.js';

type AdaptiveCfg = { kind: 'adaptive'; offer?: string; predictors: L.Predictor[]; positives?: string[]; prior?: number };
type Offer = { code: string; name?: string; eligibility?: string; value?: number | string; cost?: number | string; lever?: number | string; modelId?: string };
type NboCfg = { kind: 'nbo'; offers: Offer[]; topN?: number; contact?: { maxOffers?: number; days?: number; cooldownDays?: number }; keyPath?: string };

const cfgOf = (m: any) => (m?.config || {}) as any;
const stateOf = (m: any): L.State => ({ ...L.emptyState(), ...((m?.metadata as any)?.state || {}) });
const log = async (m: { id: string; projectId: string; name: string }, user: AuthUser, action: string, meta: any = {}) =>
  (await import('../services/governance.service.js')).audit(m.projectId, user, action, 'model', m.id, { name: m.name, ...meta });
/** What a person may do with the models of a project: make them (models edit) or validate them. */
const may = async (user: AuthUser, projectId: string, action: 'edit' | 'validate') =>
  action === 'edit' ? assertEdit(projectId, user, 'models').then(() => true, () => false) : (await (await import('../services/access.service.js')).can(user, 'models', 'validate', { projectId })).allowed;
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'model';

async function modelOf(id: string, kind: 'adaptive' | 'nbo') {
  const m = await prisma.model.findUnique({ where: { id } });
  if (!m || cfgOf(m).kind !== kind) throw new NotFoundError(kind === 'adaptive' ? 'Adaptive model' : 'Offer set');
  return m;
}

// ---------------------------------------------------------------- adaptive models

export async function list(projectId: string, user: AuthUser) {
  await assertView(projectId, user, 'models');
  const ms = await prisma.model.findMany({ where: { projectId }, orderBy: { name: 'asc' } });
  const out: any[] = [];
  for (const m of ms.filter(m => cfgOf(m).kind === 'adaptive')) {
    const live = await prisma.modelVersion.findFirst({ where: { modelId: m.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });
    out.push({ id: m.id, name: m.name, offer: cfgOf(m).offer || null, ...L.summary(stateOf(m)), live: live ? live.version : null });
  }
  return out;
}

export async function create(body: { projectId: string; name: string; offer?: string; predictors: L.Predictor[]; positives?: string[]; prior?: number }, user: AuthUser) {
  if (!body?.projectId || !body?.name) throw new ValidationError('projectId and name are required');
  if (!Array.isArray(body.predictors) || !body.predictors.length) throw new ValidationError('At least one predictor is needed');
  const p = await assertEdit(body.projectId, user, 'models'); body = { ...body, projectId: p.id };
  const config: AdaptiveCfg = { kind: 'adaptive', offer: body.offer, predictors: body.predictors, positives: body.positives, prior: body.prior ?? 0.05 };
  const m = await prisma.model.create({ data: { projectId: body.projectId, name: body.name, slug: `${slug(body.name)}-${Date.now().toString(36)}`, type: 'ML', config: config as any, metadata: { state: L.emptyState() } as any, createdById: user.userId, status: 'ACTIVE' } });
  await log(m, user, 'model.create', { type: 'adaptive', offer: body.offer || null });
  return get(m.id, user);
}

export async function get(id: string, user: AuthUser) {
  const m = await modelOf(id, 'adaptive'); await assertView(m.projectId, user, 'models');
  const c = cfgOf(m) as AdaptiveCfg; const s = stateOf(m);
  const snaps = await prisma.modelVersion.findMany({ where: { modelId: m.id }, orderBy: { version: 'desc' }, select: { id: true, version: true, status: true, report: true, createdById: true, createdAt: true, publishedAt: true, error: true } });
  const users = await prisma.user.findMany({ where: { id: { in: snaps.flatMap(x => [x.createdById || '', (x.report as any)?.approvedById || '']).filter(Boolean) } }, select: { id: true, email: true } });
  const email = (uid?: string | null) => users.find(u => u.id === uid)?.email || null;
  const live = snaps.find(x => x.status === 'PUBLISHED');
  const waits = new Set(snaps.filter(x => x.status === 'READY').map(x => x.id));                          // a decided one keeps who signed it off
  const all = await prisma.reviewRequest.findMany({ where: { targetType: 'adaptive_snapshot', targetId: { in: snaps.map(x => x.id) } }, select: { id: true, targetId: true, status: true, signedOffBy: true, signedOffAt: true }, orderBy: { createdAt: 'asc' } });
  const last = new Map(all.map(r => [r.targetId, String(r.status)]));                                     // how it ended: taken back by its maker, or refused
  const open = new Map(all.filter(r => (waits.has(r.targetId) ? r.status === 'PENDING' : r.signedOffAt)).map(r => [r.targetId, { id: r.id, signedOffBy: r.signedOffBy, signedOffAt: r.signedOffAt }]));
  return {
    id: m.id, projectId: m.projectId, name: m.name, offer: c.offer || null, positives: c.positives || ['accepted', 'good'], prior: c.prior ?? 0.05,
    mode: live ? 'live' : 'shadow', liveVersion: live?.version ?? null,
    learning: L.summary(s), curve: s.curve, predictors: L.predictorReport(s, c.predictors),
    snapshots: snaps.map(x => ({ version: x.version, status: x.status === 'PUBLISHED' ? 'Live' : x.status === 'READY' ? open.get(x.id)?.signedOffAt ? 'Waiting for approval' : 'Waiting for Model Validation' : x.status === 'RETIRED' ? 'Replaced' : x.status === 'FAILED' ? last.get(x.id) === 'WITHDRAWN' ? 'Withdrawn' : 'Sent back' : x.status,
      ...((x.report as any)?.summary || {}), madeBy: email(x.createdById), madeAt: x.createdAt, approvedBy: email((x.report as any)?.approvedById), approvedAt: x.publishedAt, review: open.get(x.id) ?? null, note: (x.report as any)?.note || x.error || null })),
    canApprove: await may(user, m.projectId, 'validate'), canEdit: await may(user, m.projectId, 'edit'),
  };
}

// one learner at a time per model (read–change–write of the state)
const chains = new Map<string, Promise<any>>();
function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const p = (chains.get(key) || Promise.resolve()).then(fn, fn);
  chains.set(key, p.catch(() => {}));
  return p;
}

/** Learn outcomes: rows [{ input, outcome }]. */
export async function learnRows(modelId: string, rows: { input: any; outcome: string }[]) {
  return serial(modelId, async () => {
    const m = await modelOf(modelId, 'adaptive'); const c = cfgOf(m) as AdaptiveCfg;
    let s = stateOf(m); let learnt = 0, skipped = 0;
    for (const r of rows) {
      const y = L.positiveOf(r.outcome, c.positives);
      if (y == null) { skipped++; continue; }
      s = L.learn(s, c.predictors, r.input || {}, y, c.prior ?? 0.05); learnt++;
    }
    await prisma.model.update({ where: { id: m.id }, data: { metadata: { ...((m.metadata as any) || {}), state: s } as any } });
    return { learnt, skipped, ...L.summary(s) };
  });
}

export async function learnFromApi(modelId: string, rows: any[], user: AuthUser) {
  await modelOf(modelId, 'adaptive'); await assertEditItem('model', modelId, user);
  if (!Array.isArray(rows) || !rows.length) throw new ValidationError('rows: [{ input, outcome }] is required');
  return learnRows(modelId, rows);
}

/** Freeze the learning state as a new snapshot, sent to Model Validation. */
export async function snapshot(modelId: string, body: { note?: string }, user: AuthUser) {
  const m = await modelOf(modelId, 'adaptive'); await assertEditItem('model', modelId, user);
  const s = stateOf(m); const c = cfgOf(m) as AdaptiveCfg;
  if (!(s.pos + s.neg)) throw new ValidationError('The model has not learnt from any outcome yet');
  const last = await prisma.modelVersion.findFirst({ where: { modelId }, orderBy: { version: 'desc' } });
  const version = (last?.version || 0) + 1;
  const v = await prisma.modelVersion.create({ data: { modelId, version, status: 'READY', createdById: user.userId, trainedAt: new Date(),
    config: { kind: 'adaptive-snapshot', predictors: c.predictors, prior: c.prior ?? 0.05 } as any,
    report: { summary: L.summary(s), predictors: L.predictorReport(s, c.predictors).map(p => ({ name: p.name, auc: p.auc, active: p.active })), note: body?.note || null } as any,
    artifact: Buffer.from(JSON.stringify(s)) } });
  await log(m, user, 'model.snapshot', { version });
  if (await usesRequests(m.projectId)) await askFor('adaptive_snapshot', v.id, user, body?.note);
  return get(modelId, user);
}

/** With teams: Validation signs off, then an approver decides (version-requests.ts). Without: Model Validation decides, never the person who took it. Approved = live. */
export async function decideSnapshot(modelId: string, version: number, body: { decision: 'approve' | 'reject'; note?: string }, user: AuthUser) {
  const m = await modelOf(modelId, 'adaptive'); await assertProjectAccess(m.projectId, user);
  const v = await prisma.modelVersion.findFirst({ where: { modelId, version: Number(version) } });
  if (!v) throw new NotFoundError('Snapshot');
  if (await usesRequests(m.projectId)) { await decideVersion('adaptive_snapshot', v.id, body, user); return get(modelId, user); }
  if (!(await may(user, m.projectId, 'validate'))) throw new ForbiddenError('Only someone who may sign off models decides on a snapshot');
  if (v.status !== 'READY') throw new ValidationError(`Snapshot ${v.version} is not waiting for approval`);
  const ws = (await prisma.project.findUnique({ where: { id: m.projectId }, select: { workspaceId: true } }))?.workspaceId;
  if (v.createdById === user.userId && !(await (await import('../services/testmode.service.js')).sodBypass(user, ws, 'own snapshot'))) throw new ForbiddenError('You took this snapshot; someone else approves it');
  if (body?.decision === 'approve') await assertNotFrozen(m.projectId, user, { also: [v.createdById] });
  await settle(v.id, body?.decision === 'approve', body?.note, user); await endRequest('adaptive_snapshot', v.id, m.projectId, body?.decision === 'approve', body?.note, user);
  return get(modelId, user);
}

/** The snapshot goes live in place of the one before it, or is sent back. Sending back changes it only while it waits: a live one, or one
 *  that is gone, is not touched by the end of an old request. */
export async function settle(versionId: string, approve: boolean, note: string | null | undefined, user: AuthUser) {
  const v = await prisma.modelVersion.findUnique({ where: { id: versionId }, select: { id: true, modelId: true, version: true, status: true, report: true } }); if (!approve && v?.status !== 'READY') return; if (!v) throw new NotFoundError('Snapshot'); const m = await modelOf(v.modelId, 'adaptive');
  const report = { ...((v.report as any) || {}), approvedById: user.userId, note: note || (v.report as any)?.note || null };
  if (approve) {
    // one step: the old snapshot never leaves live without the new one taking its place
    await prisma.$transaction([
      prisma.modelVersion.updateMany({ where: { modelId: v.modelId, status: 'PUBLISHED' }, data: { status: 'RETIRED' } }),
      prisma.modelVersion.update({ where: { id: v.id }, data: { status: 'PUBLISHED', publishedAt: new Date(), report: report as any } }),
    ]);
  } else {
    await prisma.modelVersion.update({ where: { id: v.id }, data: { status: 'FAILED', error: note || 'Sent back', report: report as any } });
  }
  await log(m, user, approve ? 'model.publish' : 'model.reject', { version: v.version, note: note || null });
}

// live snapshot states, cached by version id
const snapCache = new Map<string, L.State>();
async function liveState(modelId: string): Promise<{ version: number; state: L.State } | null> {
  const v = await prisma.modelVersion.findFirst({ where: { modelId, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
  if (!v) return null;
  let s = snapCache.get(v.id);
  if (!s) { const full = await prisma.modelVersion.findUnique({ where: { id: v.id }, select: { artifact: true } }); s = JSON.parse(Buffer.from(full!.artifact as any).toString('utf8')) as L.State; snapCache.set(v.id, s); }
  return { version: v.version, state: s };
}

/** Propensity for one input: the live one (approved snapshot, or the starting propensity) and the learning one (shadow). */
export async function propensity(modelId: string, input: any) {
  const m = await modelOf(modelId, 'adaptive'); const c = cfgOf(m) as AdaptiveCfg; const prior = c.prior ?? 0.05;
  const learning = L.score(stateOf(m), c.predictors, input, prior);
  const live = await liveState(modelId);
  const used = live ? L.score(live.state, c.predictors, input, prior) : { propensity: prior, evidence: 0, parts: [] };
  return { model: m.name, liveVersion: live?.version ?? null, propensity: used.propensity, learning: learning.propensity, parts: used.parts, evidence: learning.evidence };
}

// ---------------------------------------------------------------- next-best-offer

export async function listSets(projectId: string, user: AuthUser) {
  await assertView(projectId, user, 'models');
  const ms = await prisma.model.findMany({ where: { projectId }, orderBy: { name: 'asc' } });
  return ms.filter(m => cfgOf(m).kind === 'nbo').map(m => ({ id: m.id, name: m.name, offers: (cfgOf(m).offers || []).length, topN: cfgOf(m).topN ?? 1 }));
}

function checkSet(c: any): NboCfg {
  if (!Array.isArray(c?.offers) || !c.offers.length) throw new ValidationError('offers: at least one offer is needed');
  const seen = new Set<string>();
  for (const o of c.offers) { if (!o?.code) throw new ValidationError('Every offer needs a code'); if (seen.has(o.code)) throw new ValidationError(`Offer ${o.code} is there twice`); seen.add(o.code); }
  return { kind: 'nbo', offers: c.offers, topN: Math.max(1, Number(c.topN) || 1), contact: c.contact || {}, keyPath: c.keyPath || 'customerId' };
}

/** The models an offer set may use: adaptive models of its own organization. */
const offerModels = async (projectId: string, offers: Offer[]) => {
  const ids = offers.map(o => o.modelId || '').filter(Boolean); if (!ids.length) return [];
  return prisma.model.findMany({ where: { id: { in: ids }, project: { workspace: { projects: { some: { id: projectId } } } } }, select: { id: true, name: true } });
};
async function checkModels(projectId: string, set: NboCfg): Promise<NboCfg> {
  const have = await offerModels(projectId, set.offers);
  for (const o of set.offers) if (o.modelId && !have.some(m => m.id === o.modelId)) throw new NotFoundError(`Offer ${o.code}: model`);
  return set;
}

/** The content of an offer set as it may be stored: every offer with a code, and models of its own organization. */
export const checkedSet = (projectId: string, c: any) => checkModels(projectId, checkSet(c));

export async function createSet(body: { projectId: string; name: string } & Partial<NboCfg>, user: AuthUser) {
  if (!body?.projectId || !body?.name) throw new ValidationError('projectId and name are required');
  const p = await assertEdit(body.projectId, user, 'models'); body = { ...body, projectId: p.id };
  const m = await prisma.model.create({ data: { projectId: body.projectId, name: body.name, slug: `${slug(body.name)}-${Date.now().toString(36)}`, type: 'ML', config: (await checkedSet(p.id, body)) as any, createdById: user.userId, status: 'ACTIVE' } });
  await log(m, user, 'model.create', { type: 'offer set', offers: (body.offers || []).length });
  return getSet(m.id, user);
}

export async function updateSet(id: string, body: Partial<NboCfg> & { name?: string }, user: AuthUser) {
  const m = await modelOf(id, 'nbo'); await assertEditItem('model', id, user); await assertNotFrozen(m.projectId, user);
  const next = await checkedSet(m.projectId, { ...cfgOf(m), ...body });
  // offers that callers get change with an approval; the name is not part of an answer
  const waits = await (await import('./model-changes.js')).holdChange(m, next as any, user); if (waits && (!body.name || body.name === m.name)) return getSet(id, user);
  await prisma.model.update({ where: { id }, data: { name: body.name || m.name, ...(!waits && { config: next as any }) } });
  await log(m, user, 'model.update', { changed: waits ? ['name'] : Object.keys(body) });
  return getSet(id, user);
}

export async function getSet(id: string, user: AuthUser) {
  const m = await modelOf(id, 'nbo'); await assertView(m.projectId, user, 'models');
  const c = cfgOf(m) as NboCfg;
  const models = await offerModels(m.projectId, c.offers);
  const live = await prisma.modelVersion.findMany({ where: { modelId: { in: models.map(x => x.id) }, status: 'PUBLISHED' }, select: { modelId: true, version: true } });
  const waiting = await (await import('./model-changes.js')).waitingChange(id);
  const recent = await prisma.adaptiveDecision.findMany({ where: { setId: id }, orderBy: { createdAt: 'desc' }, take: 20 });
  return { id: m.id, name: m.name, topN: c.topN ?? 1, contact: c.contact || {}, keyPath: c.keyPath || 'customerId', waiting: waiting && { reviewId: waiting.id, by: waiting.submittedBy, at: waiting.createdAt, change: (waiting.snapshot as any)?.after },
    offers: c.offers.map(o => ({ ...o, model: models.find(x => x.id === o.modelId)?.name || null, live: live.find(x => x.modelId === o.modelId)?.version ?? null })),
    recent: recent.map(d => ({ id: d.id, key: d.key, at: d.createdAt, presented: ((d.offers as any[]) || []).filter(o => o.presented).map(o => o.offer), outcome: d.outcome, offer: d.offer, outcomeAt: d.outcomeAt })) };
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toLocaleString('en-US');
const pc = (n: number) => `${(n * 100).toFixed(1)}%`;
const getPath = L.get;

/** Run the offer set for one customer. record=false runs it without counting it as a contact.
 *  A rule or a flow says which run it is for: only an offer set within that run's reach answers. */
export async function decide(id: string, input: any, opts: { record?: boolean; user?: AuthUser; key?: string; run?: Run } = {}) {
  const m = await modelOf(id, 'nbo'); if (opts.run) await assertReach(m.projectId, opts.run, 'Offer set'); if (opts.user) await assertProjectAccess(m.projectId, opts.user);
  const c = cfgOf(m) as NboCfg; const topN = c.topN ?? 1;
  const { runCalc, wordPaths } = await import('../services/execute.service.js');
  const words = await wordPaths(m.projectId).catch(() => [] as string[]);
  // a total that cannot be worked out is an error, never "not eligible" or 0
  const work = (name: string, expr: any) => { const r: any = runCalc({ lines: [{ name, expr: String(expr) }] }, input, words), bad = r._errors?.[name]; if (/is not among the lists and data/.test(String(bad?.detail))) throw new AppError('NOT_HELD', String(bad.error), 500); return r[name]; };
  const calc = (expr: any, fallback: number): number => {
    if (expr == null || expr === '') return fallback;
    if (typeof expr === 'number') return expr;
    const r = work('__v', expr);
    return Number.isFinite(Number(r)) ? Number(r) : fallback;
  };
  const key = opts.key ?? (getPath(input, c.keyPath || 'customerId') != null ? String(getPath(input, c.keyPath || 'customerId')) : null);

  // contact history for the limits
  const days = c.contact?.days ?? 30, maxOffers = c.contact?.maxOffers ?? null, cool = c.contact?.cooldownDays ?? null;
  const since = new Date(Date.now() - Math.max(days, cool || 0) * 86400000);
  const past = key ? await prisma.adaptiveDecision.findMany({ where: { setId: id, key, createdAt: { gte: since } }, select: { offers: true, createdAt: true } }) : [];
  const shown = (code: string, d: number) => past.filter(p => p.createdAt.getTime() >= Date.now() - d * 86400000 && ((p.offers as any[]) || []).some(o => o.presented && o.offer === code)).length;
  const contacts = past.filter(p => p.createdAt.getTime() >= Date.now() - days * 86400000 && ((p.offers as any[]) || []).some(o => o.presented)).length;

  const rows: any[] = []; const usable = new Set((await offerModels(m.projectId, c.offers)).map(x => x.id));
  for (const o of c.offers) {
    const reasons: string[] = [];
    // 1 eligibility
    let eligible = true;
    if (o.eligibility) {
      const r = work('__ok', o.eligibility);
      eligible = r === true || r === 1 || r === 'true';
      reasons.push(`${eligible ? 'Eligible' : 'Not eligible'}: ${o.eligibility}`);
    } else reasons.push('Eligible: no conditions');
    if (!eligible) { rows.push({ offer: o.code, name: o.name || o.code, eligible: false, priority: null, propensity: null, reasons }); continue; }
    // 2 score
    const p = o.modelId && usable.has(o.modelId) ? await propensity(o.modelId, input) : null;
    const prop = p ? p.propensity : 1;
    const value = calc(o.value, 0), cost = calc(o.cost, 0), lever = calc(o.lever, 0);
    const priority = prop * value - cost + lever;
    if (p) reasons.push(`Propensity ${pc(prop)} ${p.liveVersion ? `(${p.model} snapshot v${p.liveVersion})` : '(starting propensity: no approved snapshot yet)'} · learning ${pc(p.learning)}`);
    reasons.push(`Priority ${fmt(prop)} × value ${fmt(value)} − cost ${fmt(cost)}${lever ? ` + lever ${fmt(lever)}` : ''} = ${fmt(priority)}`);
    if (p?.parts.length) reasons.push(`Strongest predictors: ${[...p.parts].sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight)).slice(0, 3).map(x => `${x.predictor} ${x.bin} (${x.weight > 0 ? '+' : ''}${x.weight})`).join(', ')}`);
    rows.push({ offer: o.code, name: o.name || o.code, eligible: true, propensity: prop, learning: p?.learning ?? null, liveVersion: p?.liveVersion ?? null, value, cost, lever, priority, modelId: p ? o.modelId : null, reasons });
  }

  // 3 arbitration
  const ranked = rows.filter(r => r.eligible).sort((a, b) => b.priority - a.priority);
  let room = maxOffers == null ? topN : Math.max(0, Math.min(topN, maxOffers - contacts));
  let rank = 0;
  for (const r of ranked) {
    r.rank = ++rank;
    if (cool && shown(r.offer, cool) > 0) { r.presented = false; r.reasons.push(`Held: shown in the last ${cool} days`); continue; }
    if (room <= 0) { r.presented = false; r.reasons.push(maxOffers != null && contacts >= maxOffers ? `Held: ${contacts} contacts in ${days} days (limit ${maxOffers})` : `Below the top ${topN}`); continue; }
    r.presented = true; room--; r.reasons.push(`Offered: rank ${r.rank} of ${ranked.length}`);
  }
  const offers = [...ranked, ...rows.filter(r => !r.eligible)];
  let decisionId: string | null = null;
  if (opts.record !== false) {
    const d = await prisma.adaptiveDecision.create({ data: { projectId: m.projectId, setId: id, key, input: input as any,
      offers: offers.map(r => ({ offer: r.offer, modelId: r.modelId || null, propensity: r.propensity, learning: r.learning ?? null, priority: r.priority, rank: r.rank ?? null, presented: !!r.presented })) as any } });
    decisionId = d.id;
  }
  return { decisionId, set: m.name, key, offers: offers.filter(r => r.presented), ranked: offers };
}

/** An outcome for a decision: stored, then learnt by the model of the offer it is about (the top offer when not named). */
export async function outcome(body: { decisionId: string; outcome: string; offer?: string; at?: string }, check?: (projectId: string) => Promise<void>) {
  if (!body?.decisionId || !body?.outcome) throw new ValidationError('decisionId and outcome are required');
  const d = await prisma.adaptiveDecision.findUnique({ where: { id: String(body.decisionId) } });
  if (!d) throw new NotFoundError('Decision');
  if (check) await check(d.projectId);
  if (d.outcome) throw new ValidationError(`Decision ${d.id} already has outcome ${d.outcome}`);
  const offers = (d.offers as any[]) || [];
  const o = body.offer ? offers.find(x => x.offer === body.offer) : offers.find(x => x.presented);
  if (!o) throw new ValidationError(body.offer ? `Offer ${body.offer} is not in this decision` : 'No offer was presented in this decision');
  const at = body.at ? new Date(body.at) : new Date();
  if (Number.isNaN(at.getTime())) throw new ValidationError('at must be a date-time');
  await prisma.adaptiveDecision.update({ where: { id: d.id }, data: { outcome: String(body.outcome).toLowerCase(), offer: o.offer, outcomeAt: at } });
  const learnt = o.modelId && (await offerModels(d.projectId, [o])).length ? await learnRows(o.modelId, [{ input: d.input, outcome: body.outcome }]) : null;
  return { decisionId: d.id, offer: o.offer, outcome: String(body.outcome).toLowerCase(), at, model: learnt };
}
