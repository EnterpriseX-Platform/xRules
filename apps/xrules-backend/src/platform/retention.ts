// How long an organization keeps its decision records (Admin > Safety). Off unless an owner or administrator sets a number of
// days; from then on finished records older than that are deleted in small batches, in the copy that runs the background work.
// Copies of them, in test cases and data sets, go with the same period (decision-cleanup.ts).
// What stays for good: the hourly counts of Monitor, outcomes, the results of experiments, the change history, approvals, versions.
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, ValidationError } from '../utils/errors.js';
import { LIVE_TARGETS, WM_KEY } from './decision-monitor.js';
import { REMOVED, forgetRecords } from './decision-record.js';
import { cleanCopies } from './decision-cleanup.js';

const DAY = 86_400_000;
/** At least what Monitor counts again when its fields change (decision-monitor.ts). */
export const MIN_DAYS = 30;
export const MAX_DAYS = 3650;
const BATCH = 500;
const PASS_MS = 10 * 60_000;

// ---------------------------------------------------------------- the setting
// A row of its own in system_settings, not part of Workspace.settings: that one is read, changed and written back whole in several
// places, so a save that was already under way could bring back a period somebody has just cleared.
const KEEP = 'decisions-keep:';
export interface Keep { keepDays: number; by: string; at: string }
/** The setting as it is stored. None, or one that cannot be read, means everything is kept. */
export function keepOf(d: any): Keep | null {
  const n = d?.keepDays;
  return Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS && !isNaN(Date.parse(d.at)) ? { keepDays: n, by: String(d.by || ''), at: d.at } : null;
}
type Db = Prisma.TransactionClient;
export const keepFor = async (workspaceId: string, tx: Db = prisma) => keepOf((await tx.systemSetting.findUnique({ where: { key: KEEP + workspaceId } }))?.value);
/** Nothing goes in the first day after turning it on or shortening it, so a mistake can be undone. */
export const cleanFrom = (k: Keep) => new Date(Date.parse(k.at) + DAY);
/** What the settings page shows. */
export function keepView(k: Keep | null) {
  return { keepDecisionsDays: k?.keepDays ?? null, decisionsCleanFrom: k ? cleanFrom(k).toISOString() : null };
}
/** Records of before this moment go. Whole days, so the records of a day go together, with one entry in the change history. */
export function cutOff(k: Keep | null, now = new Date()): Date | null {
  if (!k || now < cleanFrom(k)) return null;
  return new Date(Math.floor((+now - k.keepDays * DAY) / DAY) * DAY);
}

interface Change { asked: unknown; userId: string; acting?: boolean; confirm?: boolean; reason?: string }
/** A change of the setting: what is kept from now on, and what the change history says. null = nothing changes. */
export function changeKeep(was: Keep | null, { asked, ...by }: Change) {
  if (asked === undefined) return null;
  const days = asked === null || asked === '' ? null : Number(asked);
  if (days !== null && !(Number.isInteger(days) && days >= MIN_DAYS && days <= MAX_DAYS)) throw new ValidationError(`Decisions are kept for ${MIN_DAYS} to ${MAX_DAYS} days, or for good`);
  if (days === (was?.keepDays ?? null)) return null;
  if (by.acting) throw new ForbiddenError('Return to your own account first');
  const removesMore = days !== null && (!was || days < was.keepDays);
  if (removesMore && !by.confirm) throw new AppError('CONFIRM_REQUIRED', 'Removing decisions after a number of days needs confirmation', 428);
  // a longer period removes nothing more: the day of waiting goes on from the change that started it
  const keep: Keep | null = days === null ? null : { keepDays: days, by: by.userId, at: removesMore ? new Date().toISOString() : was!.at };
  return { keep, details: { before: was?.keepDays ?? null, after: days, reason: by.reason ?? null } };
}
/** Saves it in the caller's transaction, never without its entry in the change history. The row is locked first, so of two people the second is judged by what the first left. */
export async function saveKeep(tx: Db, workspaceId: string, c: Change): Promise<Keep | null> {
  if (c.asked === undefined) return keepFor(workspaceId, tx);
  const key = KEEP + workspaceId; const was = keepOf((await tx.systemSetting.upsert({ where: { key }, create: { key, value: {} }, update: { updatedAt: new Date() } })).value);
  const change = changeKeep(was, c); if (!change) return was;
  await tx.systemSetting.update({ where: { key }, data: { value: (change.keep ?? {}) as any } });
  await tx.auditLog.create({ data: { workspaceId, userId: c.userId, action: 'tenant.decisions_keep', resource: 'member', resourceId: workspaceId, details: change.details } });
  return change.keep;
}
/** The change history has to say the same as the setting; a period nobody is on record for removes nothing. */
async function onRecord(workspaceId: string, k: Keep): Promise<boolean> {
  const last = await prisma.auditLog.findFirst({ where: { workspaceId, action: 'tenant.decisions_keep' }, orderBy: { createdAt: 'desc' }, select: { details: true } });
  return (last?.details as any)?.after === k.keepDays;
}

// ---------------------------------------------------------------- what a pass removed
// One row per organization in system_settings: how far each project was cleaned, and what is removed but not yet in the change
// history. It is written together with each batch, so a copy that stops half-way loses no count.
const PREFIX = 'decisions-cleaned:';
interface Held { id: string; name: string; from: string | null; until: string | null }
interface Open { by: string; keepDays: number; before: string; removed: number; projects: Record<string, number>; oldest: string; newest: string; heldBy?: Omit<Held, 'name'>[] }
interface State { done?: Record<string, { before: string; at: string }>; open?: Open }
const later = (a: string | undefined, b: string) => (a && a > b ? a : b);
const earlier = (a: string | undefined, b: string) => (a && a < b ? a : b);

function added(s: State, projectId: string, x: Omit<Open, 'projects'>): State {
  const o = s.open; const before = later(s.done?.[projectId]?.before, x.before); const heldBy = [...(o?.heldBy || []).filter(h => !x.heldBy?.some(y => y.id === h.id)), ...(x.heldBy || [])];
  return {
    done: { ...s.done, [projectId]: { before, at: new Date().toISOString() } },
    open: { by: x.by, keepDays: x.keepDays, before: later(o?.before, x.before), removed: (o?.removed || 0) + x.removed,
      projects: { ...o?.projects, [projectId]: (o?.projects[projectId] || 0) + x.removed }, oldest: earlier(o?.oldest, x.oldest), newest: later(o?.newest, x.newest), ...(heldBy.length && { heldBy }) },
  };
}
/** How far the decisions of each project of its organization were removed, and when that was last done. */
async function doneBeside(projectId: string): Promise<NonNullable<State['done']>> {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
  const row = p && await prisma.systemSetting.findUnique({ where: { key: PREFIX + p.workspaceId } });
  return (row?.value as State | undefined)?.done || {};
}
/** The day up to which decisions of a project were removed; null when none ever were. */
export async function cleaned(projectId: string): Promise<Date | null> { const d = (await doneBeside(projectId))[projectId]; return d ? new Date(d.before) : null; }

/** The entry in the change history. The helpers of governance.service.ts leave out automatic work and swallow errors; this one may not. */
async function writeEntry(key: string) {
  const workspaceId = key.slice(PREFIX.length);
  await prisma.$transaction(async tx => {
    const row = await tx.systemSetting.update({ where: { key }, data: { updatedAt: new Date() } });   // locked until the entry is written
    const { open, ...rest } = row.value as State; if (!open) return;
    const { by, ...said } = open;
    await tx.auditLog.create({ data: { workspaceId, userId: by, action: 'decisions.cleaned', resource: 'member', resourceId: workspaceId, details: { ...said, automatic: true } as any } });
    await tx.systemSetting.update({ where: { key }, data: { value: rest as any } });
  });
}
/** The change history names a person: who set the period, else an owner. Nobody = nothing is removed. */
async function signer(workspaceId: string, k: Keep): Promise<string | null> {
  if (k.by && await prisma.user.findUnique({ where: { id: k.by }, select: { id: true } })) return k.by;
  return (await prisma.workspaceMember.findFirst({ where: { workspaceId, role: 'OWNER' }, orderBy: { createdAt: 'asc' }, select: { userId: true } }))?.userId ?? null;
}

// ---------------------------------------------------------------- the clean-up
/** The time a simulation on past decisions reads (simulation.ts); one that does not say reads all. */
export function readBy(source: any): { from: number; until: number } {
  const until = Date.parse(source?.until); const from = until - Number(source?.days) * DAY;
  return Number.isFinite(from) ? { from, until } : { from: -Infinity, until: Infinity };
}
type Reader = { id: string; name: string | null; from: number; until: number };
/** The simulations on past decisions that have not ended. They page through the records of a product, whichever project of the organization keeps them. */
async function readers(projectIds: string[], tx: Db): Promise<Reader[]> {
  const runs = await tx.bulkRun.findMany({ where: { projectId: { in: projectIds }, status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] }, source: { path: ['kind'], equals: 'traffic' } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, source: true } });
  return runs.map(r => ({ id: r.id, name: r.name, ...readBy(r.source) }));
}
/** Whether records a simulation reads may be gone. While it was queued, running or paused they were held; after that they were not. */
export async function lostRecords(r: { projectId: string; status: string; source: any; createdAt: Date; finishedAt: Date | null }): Promise<boolean> {
  if (r.source?.kind !== 'traffic' || r.status === 'PAUSED') return false;
  const { from } = readBy(r.source); const since = r.finishedAt ?? r.createdAt;
  return Object.values(await doneBeside(r.projectId)).some(d => new Date(d.at) >= since && Date.parse(d.before) > from);
}

type Limit = { before: Date; keepDays: number; held: Reader[] };
/** How far an organization may be cleaned now, and what is held back: read anew each time. */
async function limitOf(workspaceId: string, projectIds: string[], now: Date, tx: Db = prisma): Promise<Limit | null> {
  const k = await keepFor(workspaceId, tx); const before = cutOff(k, now); if (!before) return null;
  return { before, keepDays: k!.keepDays, held: (await readers(projectIds, tx)).filter(r => r.from < +before) };
}
const projectsOf = async (workspaceId: string) => (await prisma.project.findMany({ where: { workspaceId }, select: { id: true } })).map(p => p.id);   // deleted ones as well: their records are still there
const sayHeld = (r: Reader): Held => ({ id: r.id, name: r.name || 'Simulation', from: isFinite(r.from) ? new Date(r.from).toISOString() : null, until: isFinite(r.until) ? new Date(r.until).toISOString() : null });
/** The simulations that hold back records which would be gone by now, for the settings page. */
export async function heldBy(workspaceId: string, now = new Date()): Promise<Held[]> { return ((await limitOf(workspaceId, await projectsOf(workspaceId), now))?.held || []).map(sayHeld); }

type Span = { gte?: Date; lt: Date };
/** The time before the limit without what is held: a query for each part reads only what goes. */
export function spans(before: Date, held: { from: number; until: number }[]): Span[] {
  const out: Span[] = []; let at = -Infinity;
  const add = (to: number) => { if (to > at) out.push({ ...(isFinite(at) && { gte: new Date(at) }), lt: new Date(to) }); };
  for (const h of [...held].sort((a, b) => a.from - b.from)) { add(Math.min(h.from, +before)); at = Math.max(at, h.until); }
  add(+before); return out;
}
/** Finished records only; a live decision that Monitor has not counted yet waits until it is (decision-monitor.ts, rollupTick). */
async function goes(before: Date) {
  const wm = await prisma.systemSetting.findUnique({ where: { key: WM_KEY } }); const counted = wm && new Date((wm.value as any).at);
  return { status: { notIn: ['PENDING', 'RUNNING'] as any },
    ...(counted && counted < before && { OR: [{ targetType: null }, { targetType: { notIn: LIVE_TARGETS } }, { createdAt: { lt: counted } }] }) };
}

let stopping = false;
/** A batch says where the next one goes on; 'done' = nothing is left here, 'stop' = the setting was cleared or made longer. */
type Next = Date | 'done' | 'stop';
interface Pass { workspaceId: string; by: string; before: Date; until: number; pauseMs: number; may: (tx?: Db) => Promise<Limit | null> }
/** Batches until nothing is left. false = the pass ends here: its time is over, this copy is being shut down, or the setting says so. */
async function drain(p: Pass, span: Span, batch: (span: Span) => Promise<Next>): Promise<boolean> {
  let gte = span.gte;
  while (!stopping && Date.now() < p.until) {
    const next = await batch({ lt: span.lt, ...(gte && { gte }) }); if (typeof next === 'string') return next === 'done';
    gte = next; await new Promise(r => setTimeout(r, p.pauseMs));
  }
  return false;
}
const free = <T extends { createdAt: Date }>(rows: T[], l: Limit) => rows.filter(r => !l.held.some(h => +r.createdAt >= h.from && +r.createdAt < h.until));

async function sweep(workspaceId: string, by: string, now: Date, until: number, pauseMs: number) {
  const projects = await projectsOf(workspaceId); const limit = await limitOf(workspaceId, projects, now); if (!limit) return;
  // asked again before every batch: a setting that was cleared or made longer counts at once, and so does a simulation that just started
  const p: Pass = { workspaceId, by, before: limit.before, until, pauseMs, may: async tx => { const l = await limitOf(workspaceId, projects, now, tx); return l && l.before >= limit.before ? l : null; } };
  const parts = spans(limit.before, limit.held); const where = await goes(limit.before);
  for (const projectId of projects) {
    // by owner, because the indexes of the table are on (owner, createdAt)
    const [rules, flows] = await Promise.all([prisma.rule.findMany({ where: { projectId }, select: { id: true } }), prisma.flow.findMany({ where: { projectId }, select: { id: true } })]);
    for (const owner of [...rules.map(r => ({ ruleId: r.id })), ...flows.map(f => ({ flowId: f.id })), { projectId }]) for (const part of parts)
      if (!(await drain(p, part, span => removeBatch(p, projectId, { ...owner, ...where, createdAt: span })))) return;
  }
  // what experiments kept without a record of its own: of before, or one that could not be written
  for (const x of await prisma.experiment.findMany({ where: { projectId: { in: projects } }, select: { id: true } })) for (const part of parts) if (!(await drain(p, part, span => forgetBatch(p, x.id, span)))) return;
}
async function removeBatch(p: Pass, projectId: string, where: any): Promise<Next> {
  const found = await prisma.execution.findMany({ where, orderBy: { createdAt: 'asc' }, take: BATCH, select: { id: true, createdAt: true } }); if (!found.length) return 'done';
  const key = PREFIX + p.workspaceId;
  return prisma.$transaction(async (tx): Promise<Next> => {
    // the count is locked first: when two copies are at work, one waits here and then adds only what it removed itself
    const row = await tx.systemSetting.upsert({ where: { key }, create: { key, value: {} }, update: { updatedAt: new Date() } });
    const l = await p.may(tx); if (!l) return 'stop';
    const rows = free(found, l); if (!rows.length) return 'done'; const ids = rows.map(r => r.id);
    // the decisions of an experiment that name these records go with them, whichever project the experiment is in, so that Explore never shows one again under its experiment
    await forgetRecords(tx, ids);
    const { count } = await tx.execution.deleteMany({ where: { id: { in: ids } } });
    if (count) await tx.systemSetting.update({ where: { key }, data: { value: added(row.value as State, projectId, { by: p.by, keepDays: l.keepDays, before: p.before.toISOString(), removed: count, oldest: rows[0].createdAt.toISOString(), newest: rows[rows.length - 1].createdAt.toISOString(), /* without the names: the history is read by people who cannot open every project; Safety names them */ ...(l.held.length && { heldBy: l.held.map(x => { const { name, ...h } = sayHeld(x); return h; }) }) }) as any } });
    return found[found.length - 1].createdAt;
  }, { timeout: 60_000, maxWait: 10_000 });
}
/** The results of an experiment are computed from its decisions, so those stay, without the key of the customer. */
async function forgetBatch(p: Pass, experimentId: string, createdAt: Span): Promise<Next> {
  const found = await prisma.experimentDecision.findMany({ where: { experimentId, createdAt, OR: [{ executionId: null }, { executionId: { not: REMOVED } }] }, orderBy: { createdAt: 'asc' }, take: BATCH, select: { id: true, createdAt: true } }); if (!found.length) return 'done';
  const l = await p.may(); if (!l) return 'stop'; const rows = free(found, l); if (!rows.length) return 'done';
  await prisma.experimentDecision.updateMany({ where: { id: { in: rows.map(r => r.id) } }, data: { executionId: REMOVED, key: null } });
  return found[found.length - 1].createdAt;
}

let busy = false;
/** One pass over the organizations that set a period. The time is shared, so a long one does not keep the others waiting. */
export async function clean(o: { now?: Date; pauseMs?: number } = {}) {
  if (busy || stopping) return; busy = true; const now = o.now ?? new Date();
  const said = (what: string) => (e: any) => console.error('[decisions] clean-up', what, e?.message || e);
  try {
    const due = (await prisma.systemSetting.findMany({ where: { key: { startsWith: KEEP } } })).map(s => ({ id: s.key.slice(KEEP.length), keep: keepOf(s.value)! })).filter(w => cutOff(w.keep, now));
    for (const w of due) {
      if (!(await onRecord(w.id, w.keep))) { said(w.id)('nothing removed: the change history does not say the same number of days as the setting'); continue; }
      const by = await signer(w.id, w.keep);
      if (!by) { said(w.id)('nothing removed: no person to name in the change history'); continue; }
      await sweep(w.id, by, now, Date.now() + PASS_MS / due.length, o.pauseMs ?? 200).catch(said(w.id));
      // the copies as well (decision-cleanup.ts); the setting is read again, it may have been cleared or made longer meanwhile
      const before = stopping ? null : cutOff(await keepFor(w.id), now); if (before) await cleanCopies(w.id, by, before).catch(said(w.id));
    }
    // also what a copy removed that stopped before it could say so
    for (const s of await prisma.systemSetting.findMany({ where: { key: { startsWith: PREFIX } } })) if ((s.value as State).open) await writeEntry(s.key).catch(said(s.key));
  } finally { busy = false; }
}

let timer: NodeJS.Timeout | null = null;
export function startCleaner() { if (timer) return; const go = () => { clean().catch(e => console.error('[decisions] clean-up', e?.message || e)); }; go(); timer = setInterval(go, 3_600_000); timer.unref?.(); }
/** A copy being shut down starts no new batch. */
export function stopCleaner() { stopping = true; if (timer) clearInterval(timer); }
