// Copies of recorded decisions go when the decisions themselves would: with the period an organization keeps them (retention.ts), counted from the day of the
// decision and not from the day of the copy, and when an administrator deletes a decision (bi.service.ts). Copies are the test cases made from decisions, the
// rows of data sets made from them, and the snapshots prepared or made up from such rows: these name no decision any more, so they go as a whole.
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { holdSet, originOf, productsOf, rowKey, type SetOrigin } from './decision-cases.js';

type Db = Prisma.TransactionClient;
type SetRow = { id: string; projectId: string; name: string; origin: SetOrigin; activeSnapshotId: string | null };
const LONG = { timeout: 120_000, maxWait: 10_000 }, CHUNK = 1_000;

async function sets(projectIds: string[], tx: Db = prisma): Promise<SetRow[]> {
  const kinds = ['decisions', 'made'].map(kind => ({ origin: { path: ['kind'], equals: kind } }));
  const rows = await tx.dataset.findMany({ where: { projectId: { in: projectIds }, OR: kinds }, orderBy: { id: 'asc' }, select: { id: true, projectId: true, name: true, origin: true, activeSnapshotId: true } });   // held one after another, by everybody in the same order
  return rows.flatMap(d => { const origin = originOf(d); return origin ? [{ ...d, origin }] : []; });
}
/** The same data set as it is now, held for this transaction. */
async function held(tx: Db, id: string): Promise<SetRow | null> { const d = await holdSet(tx, id), origin = originOf(d); return d && origin ? { ...d, origin } : null; }
const cases = (projectIds: string[], tx: Db = prisma) => tx.testCase.findMany({ where: { projectId: { in: projectIds }, source: { path: ['kind'], equals: 'decision' } }, select: { id: true, projectId: true, source: true } });
/** The day of the oldest decision behind a data set; '' = none is left in it. */
const oldestOf = (o: SetOrigin) => [o.oldest, ...Object.values(o.made || {}).map(x => x.oldest)].filter((x): x is string => !!x).sort()[0] ?? '';

/** The snapshots of a data set that were worked out from decisions: `made` of them by id, and those prepared from another one (platform/ml.ts, prepareDataset). */
async function dropWorkedOut(tx: Db, d: SetRow, made: string[]): Promise<number> {
  const prepared = (await tx.datasetSnapshot.findMany({ where: { datasetId: d.id }, select: { id: true, qualityReport: true } })).filter(s => (s.qualityReport as any)?.prepared).map(s => s.id);
  const { count } = await tx.datasetSnapshot.deleteMany({ where: { datasetId: d.id, id: { in: [...made, ...prepared] } } });
  for (const id of made) delete d.origin.made?.[id];
  return count;
}
/** What a data set says about itself once rows of it are gone. The active snapshot may be one of them: then the decisions themselves are read again, or nothing. */
async function settle(tx: Db, d: SetRow) {
  const { origin } = d; const own = origin.snapshotId ? await tx.datasetSnapshot.findUnique({ where: { id: origin.snapshotId }, select: { id: true, status: true } }) : null;
  if (own) {
    const [rows, last] = [await tx.datasetRow.count({ where: { snapshotId: own.id } }), await tx.datasetRow.findFirst({ where: { snapshotId: own.id }, orderBy: { idx: 'desc' }, select: { key: true } })];
    await tx.datasetSnapshot.update({ where: { id: own.id }, data: { rowCount: rows } }); origin.rows = rows; origin.oldest = last ? last.key.split('|')[0] : null; if (!last) origin.newest = null;
  } else if (origin.kind === 'decisions') { origin.rows = 0; origin.oldest = null; origin.newest = null; }
  const active = d.activeSnapshotId ? await tx.datasetSnapshot.findUnique({ where: { id: d.activeSnapshotId }, select: { id: true } }) : null; const now = active ?? (own?.status === 'RUNNING' ? null : own);   // one that is still being written, or was left by half, is not read
  if (now && !active) await tx.datasetSnapshot.update({ where: { id: now.id }, data: { status: 'ACTIVE', activatedAt: new Date() } });
  const rowCount = now ? (await tx.datasetSnapshot.findUnique({ where: { id: now.id }, select: { rowCount: true } }))!.rowCount : 0;
  await tx.dataset.update({ where: { id: d.id }, data: { activeSnapshotId: now?.id ?? null, rowCount, origin: origin as any } });
}
const entry = (tx: Db, workspaceId: string, userId: string, action: string, resource: string, resourceId: string, details: any) => tx.auditLog.create({ data: { workspaceId, userId, action, resource, resourceId, details } });

/** The copies of decisions of before this day, for one organization. A data set that a run still reads waits for the next pass, as records do; one that cannot be cleaned does not keep the others. */
export async function cleanCopies(workspaceId: string, by: string, before: Date) {
  const ids = (await prisma.project.findMany({ where: { workspaceId }, select: { id: true } })).map(p => p.id), day = before.toISOString();   // deleted ones as well
  const said = (what: string) => (e: any) => console.error('[decisions] clean-up of copies', what, e?.message || e);
  const old = (await cases(ids)).filter(c => String((c.source as any)?.at) < day);
  for (const projectId of new Set(old.map(c => c.projectId!))) await prisma.$transaction(async tx => {
    const { count } = await tx.testCase.deleteMany({ where: { id: { in: old.filter(c => c.projectId === projectId).map(c => c.id) } } });
    if (count) await entry(tx, workspaceId, by, 'case.clean', 'project', projectId, { projectId, removed: count, before: day, automatic: true });
  }, LONG).catch(said(projectId));
  const due = (await sets(ids)).filter(d => { const at = oldestOf(d.origin); return at && at < day; }); if (!due.length) return;
  const runs = await prisma.bulkRun.findMany({ where: { projectId: { in: ids }, status: { in: ['QUEUED', 'RUNNING', 'PAUSED'] } }, select: { projectId: true, source: true } });
  const slug = new Map((await prisma.dataset.findMany({ where: { id: { in: due.map(d => d.id) } }, select: { id: true, slug: true } })).map(d => [d.id, d.slug]));
  // a run names the data set by its slug, or <project>/<slug> from another project
  const read = (d: SetRow) => runs.some(r => { const name = String((r.source as any)?.dataset ?? ''); return !!name && name.split('/').pop() === slug.get(d.id); });
  for (const x of due) if (!read(x)) await prisma.$transaction(async tx => {
    const d = await held(tx, x.id); if (!d) return;
    const made = Object.entries(d.origin.made || {}).filter(([, x]) => x.oldest < day).map(([id]) => id);
    const { count: rows } = d.origin.snapshotId ? await tx.datasetRow.deleteMany({ where: { snapshotId: d.origin.snapshotId, key: { lt: day } } }) : { count: 0 };   // the newest come first, so the ones that stay keep their places
    const snapshots = await dropWorkedOut(tx, d, made); await settle(tx, d);
    if (rows || snapshots) await entry(tx, workspaceId, by, 'dataset.clean', 'dataset', d.id, { projectId: d.projectId, name: d.name, removed: rows, snapshots, before: day, automatic: true });
  }, LONG).catch(said(x.id));
}

/** An administrator deletes these decisions: their copies in the organization go in the same transaction. Returns how many, for the change history. */
export async function forgetCopies(tx: Db, projectIds: string[], gone: { id: string; createdAt: Date; lineage?: unknown }[]): Promise<{ cases: number; rows: number; snapshots: number }> {
  const ids = new Set(gone.map(e => e.id)); const out = { cases: 0, rows: 0, snapshots: 0 };
  const mine = (await cases(projectIds, tx)).filter(c => ids.has(String((c.source as any)?.executionId))).map(c => c.id); if (mine.length) out.cases = (await tx.testCase.deleteMany({ where: { id: { in: mine } } })).count;
  const at = gone.map(e => ({ key: rowKey(e), day: e.createdAt.toISOString(), topic: String((e.lineage as any)?.topicId ?? '') })).filter(e => e.topic);
  for (const x of await sets(projectIds, tx)) {
    if (!at.some(e => productsOf(x.origin).includes(e.topic))) continue; const d = await held(tx, x.id); if (!d) continue;
    const of = at.filter(e => productsOf(d.origin).includes(e.topic)); const { snapshotId, oldest, newest } = d.origin;
    const own = snapshotId ? await tx.datasetSnapshot.findUnique({ where: { id: snapshotId }, select: { id: true } }) : null; const rows = own ? await takeRows(tx, own.id, of.map(e => e.key)) : 0;
    // its own rows were dropped with the old snapshots: what was prepared from them may hold any decision of their time
    const maybe = !!snapshotId && !own && !!oldest && !!newest && of.some(e => oldest <= e.day && e.day <= newest);
    const made = Object.entries(d.origin.made || {}).filter(([, x]) => of.some(e => x.topics.includes(e.topic) && x.oldest <= e.day && e.day <= x.newest)).map(([id]) => id);
    if (!rows && !made.length && !maybe) continue;
    out.rows += rows; out.snapshots += await dropWorkedOut(tx, d, made); await settle(tx, d);
  }
  return out;
}
/** Of these decisions, the ones that were deleted. Asked once copies are written: whoever deleted them meanwhile did not find the copies yet. */
export async function goneOf<T extends { id: string }>(of: T[]): Promise<T[]> {
  const there = new Set<string>(); for (let i = 0; i < of.length; i += CHUNK) for (const e of await prisma.execution.findMany({ where: { id: { in: of.slice(i, i + CHUNK).map(x => x.id) } }, select: { id: true } })) there.add(e.id);
  return of.filter(x => !there.has(x.id));
}
/** Rows by their key. The ones behind close up: a run reads a snapshot by the places of its rows. */
async function takeRows(tx: Db, snapshotId: string, keys: string[]): Promise<number> {
  const gone = await tx.datasetRow.findMany({ where: { snapshotId, key: { in: keys } }, orderBy: { idx: 'asc' }, select: { idx: true } }); if (!gone.length) return 0; const first = gone[0].idx;
  const rest = await tx.datasetRow.findMany({ where: { snapshotId, idx: { gt: first }, key: { notIn: keys } }, orderBy: { idx: 'asc' }, select: { key: true, data: true, answer: true } });
  await tx.datasetRow.deleteMany({ where: { snapshotId, idx: { gte: first } } });
  for (let i = 0; i < rest.length; i += CHUNK) await tx.datasetRow.createMany({ data: rest.slice(i, i + CHUNK).map((r, k) => ({ snapshotId, idx: first + i + k, key: r.key, data: r.data as any, ...(r.answer != null && { answer: r.answer as any }) })) });
  return gone.length;
}
