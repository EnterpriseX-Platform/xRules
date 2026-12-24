// Approved changes of live settings whose date has come (ops.ts › applyDueChanges): in which order they are made, and how one value is
// written without undoing what somebody else saved in the same setting a moment before.
import { prisma } from '../config/database.js';
import { AppError } from '../utils/errors.js';

type Asked = { id: string; createdAt: Date; snapshot: unknown };
const day = (r: Asked) => +new Date((r.snapshot as any)?.effectiveAt || 0) || 0;
/** Not carried out yet, and due: the earliest date first, and of the same date the one asked for first, so that the later one stands. */
export const dueInOrder = <R extends Asked>(requests: R[], now = Date.now()): R[] =>
  requests.filter(r => !(r.snapshot as any)?.applied && day(r) <= now).sort((a, b) => day(a) - day(b) || +new Date(a.createdAt) - +new Date(b.createdAt));

/** Puts one value into its setting. False: the setting was deleted, or is no live setting any more, so nothing was written. */
export async function writeValue(c: { settingId: string; product: string; to: any }): Promise<boolean> {
  for (let i = 0; i < 5; i++) {
    const row = await prisma.productSetting.findUnique({ where: { id: c.settingId } }); if (!row || row.deletedAt || !row.tunable) return false;
    // a setting holds the values of every product: only over the row as it was read, with a later time for whoever read it too
    const { count } = await prisma.productSetting.updateMany({ where: { id: row.id, updatedAt: row.updatedAt }, data: { values: { ...((row.values as any) || {}), [c.product]: c.to }, updatedAt: new Date(Math.max(Date.now(), +new Date(row.updatedAt || 0) + 1)) } });
    if (count) return true;
  }
  throw new AppError('CONFLICT', 'The setting is being changed by someone else: try again', 409);
}
