// Approved changes of live settings whose date has come (ops.ts › applyDueChanges): in which order they are made, and how one value is
// written without undoing what somebody else saved in the same setting a moment before.
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { AppError } from '../utils/errors.js';

type Made = { changes: any[]; skipped: any[] };
type Asked = { id: string; createdAt: Date; snapshot: unknown };
const day = (r: Asked) => +new Date((r.snapshot as any)?.effectiveAt || 0) || 0;
/** Not carried out yet, and due: the earliest date first, and of the same date the one asked for first, so that the later one stands. */
export const dueInOrder = <R extends Asked>(requests: R[], now = Date.now()): R[] =>
  requests.filter(r => !(r.snapshot as any)?.applied && day(r) <= now).sort((a, b) => day(a) - day(b) || +new Date(a.createdAt) - +new Date(b.createdAt));

/** Puts one value into its setting. False: the setting was deleted, or is no live setting any more, so nothing was written. */
export async function writeValue(c: { settingId: string; product: string; to: any }, tx: Prisma.TransactionClient = prisma): Promise<boolean> {
  for (let i = 0; i < 5; i++) {
    const row = await tx.productSetting.findUnique({ where: { id: c.settingId } }); if (!row || row.deletedAt || !row.tunable) return false;
    // a setting holds the values of every product: only over the row as it was read, with a later time for whoever read it too
    const { count } = await tx.productSetting.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { values: { ...((row.values as any) || {}), [c.product]: c.to }, updatedAt: new Date(Math.max(Date.now(), +new Date(row.updatedAt || 0) + 1)) } });
    if (count) return true;
  }
  throw new AppError('CONFLICT', 'The setting is being changed by someone else: try again', 409);
}

/**
 * Makes the changes of one approved request: all of them or, when one fails, none. Every copy of the server looks for due changes, so
 * the request is held until it is done and read again once it is free: null when another copy made it, or when it is no longer approved.
 * Without that a slower copy would write an older value over the one a later request has put there since.
 * `entry` makes the entry of the change history: it is written with the change, so that neither is there without the other.
 */
export async function carryOutDue(id: string, entry?: ((made: Made) => Prisma.AuditLogUncheckedCreateInput) | null): Promise<Made | null> {
  return prisma.$transaction(async tx => {
    const { count } = await tx.reviewRequest.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'APPROVED' } }); if (!count) return null;   // writing the row holds it
    const s: any = (await tx.reviewRequest.findUnique({ where: { id }, select: { snapshot: true } }))?.snapshot || {}; if (s.applied) return null;
    const changes: any[] = [], skipped: any[] = []; const newer = s.waited ? await putThereSince(tx, id, s.waited.since) : new Set<string>();
    for (const c of s.changes || []) (!newer.has(cell(c)) && (await writeValue(c, tx)) ? changes : skipped).push(c);
    // a setting that is gone, or got a newer value while this one waited: what was not changed is said
    await tx.reviewRequest.update({ where: { id }, data: { snapshot: { ...s, applied: true, appliedAt: new Date().toISOString(), ...(skipped.length && { skipped }) } } });
    if (entry) await tx.auditLog.create({ data: entry({ changes, skipped }) });
    return { changes, skipped };
  });
}

const cell = (c: { settingId: string; product: string }) => `${c.settingId}|${c.product}`;
/** The values that other requests changed since this one began to wait: somebody named in the freeze may go on. The later one stands. */
async function putThereSince(tx: Prisma.TransactionClient, id: string, since: string): Promise<Set<string>> {
  const me = await tx.reviewRequest.findUnique({ where: { id }, select: { projectId: true } }); if (!me) return new Set();
  const others = await tx.reviewRequest.findMany({ where: { projectId: me.projectId, targetType: 'param_change', status: 'APPROVED', id: { not: id } }, select: { snapshot: true } });
  // one that waited as well was made in the order of the dates, and says nothing about which is newer
  return new Set(others.map(o => (o.snapshot as any) || {}).filter(s => s.applied && !s.waited && String(s.appliedAt || '') >= since).flatMap(s => ((s.changes || []) as any[]).map(cell)));
}
/** The project is frozen on the day of an approved change: the request says until when it waits. True the first time. */
export async function markWaiting(id: string, until: string): Promise<boolean> {
  return prisma.$transaction(async tx => {
    const { count } = await tx.reviewRequest.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'APPROVED' } }); if (!count) return false;   // holds the row, as above
    const s: any = (await tx.reviewRequest.findUnique({ where: { id }, select: { snapshot: true } }))?.snapshot || {}; if (s.applied || s.waited?.until === until) return false;
    await tx.reviewRequest.update({ where: { id }, data: { snapshot: { ...s, waited: { since: s.waited?.since ?? new Date().toISOString(), until } } } });
    return !s.waited;
  });
}
