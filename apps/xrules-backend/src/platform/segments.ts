// Segments of a project: a name for the requests that meet a few conditions ("New customers", "Large loans"). A simulation breaks its figures down
// by them, a data set can be a sample of one, and the monitoring of live decisions counts them by the hour. What a condition means: segment-match.ts.
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertEdit } from '../services/_access.js';
import { capable, inputsVisible } from '../services/access.service.js';
import { assertViewAny } from '../services/view.js';
import { AppError, NotFoundError, ValidationError } from '../utils/errors.js';
import { isPersonalKey } from './sim-agg.js';
import { checkRules, namedKey, OTHERS, segKey, type NamedSegment, type SegRule } from './segment-match.js';

/** So many a project has at most, because every live decision is looked at with each of them. */
const MOST = 20;
/** Fewer requests than this in a segment that reads personal data could say something of one person: whoever may not see the inputs of decisions gets no figures of it. */
export const SMALLEST = 20;
const NAME = 80;

const rulesOf = (s: { rules: unknown }) => (Array.isArray(s.rules) ? s.rules : []) as unknown as SegRule[];
const asNamed = (s: { id: string; name: string; rules: unknown }): NamedSegment => ({ id: s.id, name: s.name, rules: rulesOf(s) });
const shown = (s: any) => ({ ...asNamed(s), updatedAt: s.updatedAt });

// ---------------------------------------------------------------- personal data
/** One of its conditions reads a field that holds personal data, by its name (sim-agg.ts) or because the data set says so. */
export const readsPersonal = (rules: SegRule[], more: string[] = []) => {
  const named = new Set(more.map(x => x.toLowerCase()));
  return rules.some(r => named.has(r.field.toLowerCase()) || r.field.split('.').some(k => named.has(k.toLowerCase()) || isPersonalKey(k)));
};
/** Too few in it, or too few outside it: the one says the other. */
export const tooFew = (n: number, all: number) => n < SMALLEST || all - n < SMALLEST;
/** The figures of a run as this person may see them. `named`: the segments the run was started with; `mask`: the personal fields of its data. */
export async function seenFigures(run: { topicId: string; named?: NamedSegment[]; mask?: string[]; summary: any }, user: AuthUser): Promise<any> {
  const closed = (run.named || []).filter(s => readsPersonal(s.rules, run.mask)).map(namedKey);
  if (!closed.length || !Array.isArray(run.summary?.segments) || await inputsVisible(user, { lineage: { topicId: run.topicId } })) return run.summary;
  const few = (rows: any[]) => rows.length < 2 || rows.some(r => r.n < SMALLEST);
  return { ...run.summary, segments: run.summary.segments.map((s: any) => (closed.includes(s.field) && few(s.rows) ? { ...s, rows: [], few: true } : s)) };
}
/** May this person count the rows of a data set by a segment that reads personal data, however few they are? */
export const seesInputs = async (projectId: string, user: AuthUser) => (await capable(user, 'view_inputs', { area: 'data', projectId })).allowed;

// ---------------------------------------------------------------- the list
export async function list(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertViewAny(projectIdOrSlug, user, ['data', 'models', 'products']);
  return (await prisma.segment.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { name: 'asc' } })).map(shown);
}
async function load(id: string, user: AuthUser) {
  const s = await prisma.segment.findFirst({ where: { id: String(id || ''), deletedAt: null } }); if (!s) throw new NotFoundError('Segment');
  await assertEdit(s.projectId, user, 'data').catch((e: any) => { throw e?.statusCode === 404 ? new NotFoundError('Segment') : e; });
  return s;
}
/** The change history says which fields a segment reads, never the values it is compared with. */
async function log(s: { id: string; projectId: string; name: string }, user: AuthUser, action: string, rules: SegRule[]) {
  await (await import('../services/governance.service.js')).audit(s.projectId, user, action, 'segment', s.id, { name: s.name, fields: [...new Set(rules.map(r => r.field))] });
}
/** One change of a project's names at a time, whichever copy of the server makes it: two at once would both find a name free. */
const alone = <T>(projectId: string, act: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(async tx => { await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', `segments:${projectId}`); return act(tx); });
async function nameFor(tx: Prisma.TransactionClient, projectId: string, v: unknown, id?: string): Promise<string> {
  const name = String(v ?? '').trim(); if (!name || name.length > NAME) throw new ValidationError(`Give the segment a name of up to ${NAME} characters`);
  if (name.toLowerCase() === OTHERS.toLowerCase()) throw new ValidationError(`"${OTHERS}" is what is not in a segment. Choose another name`);
  if (name in {}) throw new ValidationError('Choose another name');   // the figures of a run are kept by it
  const live = await tx.segment.findMany({ where: { projectId, deletedAt: null }, select: { id: true, name: true } });
  const twin = live.find(s => s.id !== id && s.name.toLowerCase() === name.toLowerCase()); if (twin) throw new AppError('CONFLICT', `There is already a segment "${twin.name}"`, 409);
  if (!id && live.length >= MOST) throw new ValidationError(`A project has at most ${MOST} segments`);
  return name;
}
export async function create(body: any, user: AuthUser) {
  const p = await assertEdit(String(body?.projectId || ''), user, 'data');
  const rules = checkRules(body?.rules);
  const s = await alone(p.id, async tx => tx.segment.create({ data: { projectId: p.id, name: await nameFor(tx, p.id, body?.name), rules: rules as any, createdBy: user.email || user.userId, deletedAt: null } }));
  kept.delete(p.id); await log(s, user, 'segment.create', rules);
  return shown(s);
}
export async function update(id: string, body: any, user: AuthUser) {
  const was = await load(id, user), rules = body?.rules === undefined ? undefined : checkRules(body.rules);
  // only what was sent is written: somebody else may have changed the rest, or deleted it, a moment ago
  const s = await alone(was.projectId, async tx => {
    const name = body?.name === undefined ? undefined : await nameFor(tx, was.projectId, body.name, was.id);
    if (!(await tx.segment.updateMany({ where: { id: was.id, deletedAt: null }, data: { name, rules: rules as any } })).count) throw new NotFoundError('Segment');
    return tx.segment.findUniqueOrThrow({ where: { id: was.id } });
  });
  kept.delete(s.projectId); await log(s, user, 'segment.update', rulesOf(s));
  return shown(s);
}
/** Runs and hours name it, so it is stamped; its name is free again. */
export async function remove(id: string, user: AuthUser) {
  const s = await load(id, user);
  await prisma.segment.update({ where: { id: s.id }, data: { deletedAt: new Date() } }); kept.delete(s.projectId);
  await log(s, user, 'segment.delete', rulesOf(s));
  return { id: s.id };
}

// ---------------------------------------------------------------- for those who use them
/** These segments of the project, in the order they were asked for. */
export async function named(projectId: string, ids: unknown): Promise<NamedSegment[]> {
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(String))]; if (!want.length) return [];
  const rows = await prisma.segment.findMany({ where: { projectId, id: { in: want }, deletedAt: null } });
  return want.map(id => { const s = rows.find(x => x.id === id); if (!s) throw new NotFoundError('Segment'); return asNamed(s); });
}
/** Of these, the ones that are still there. */
export async function still(projectId: string, ids: string[]): Promise<string[]> {
  const rows = ids.length ? await prisma.segment.findMany({ where: { projectId, id: { in: ids }, deletedAt: null }, select: { id: true } }) : [];
  return ids.filter(id => rows.some(r => r.id === id));
}
/** A segment with the name of its figures in an hour. */
export type Counted = NamedSegment & { key: string };
const kept = new Map<string, { at: number; all: Counted[] }>();
/** The segments of a project now. Kept for 30 seconds, as another copy of the server may have changed them: until then it counts by the old conditions, under their own key. */
export async function current(projectId: string): Promise<Counted[]> {
  const hit = kept.get(projectId); if (hit && Date.now() - hit.at < 30_000) return hit.all;
  const all = (await prisma.segment.findMany({ where: { projectId, deletedAt: null }, orderBy: { name: 'asc' } })).map(s => ({ ...asNamed(s), key: segKey(asNamed(s)) }));
  kept.set(projectId, { at: Date.now(), all }); return all;
}
