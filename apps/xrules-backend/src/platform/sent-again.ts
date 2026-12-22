// Before a reason, a word or a list is saved: the products that wait for approval and would have to be sent again. An edit is never
// refused because one product waits, other products read the same rows; the approval of what was sent before it is.
import { prisma } from '../config/database.js';
import { assertProjectAccess } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';
import { sentAgainAfter, type Edit } from './product-live.js';
import { rowOf, staysOpen } from './reasons.js';
import { clean } from './value-sets.js';
import { wordRow } from './vocabulary.js';

type Row = { id?: string; removed?: boolean; [k: string]: any };
/** What the save itself gets: rows with the id of what they change, or `removed`; `values` = one value added to the list of a word; `import` = many rows, found by code or name. */
export interface Planned { projectId: string; reasons?: Row[]; words?: Row[]; lists?: Row[]; values?: { path: string; value: string }[]; import?: boolean }

const rows = (x: any): any[] => (Array.isArray(x) ? x.slice(0, 2000).filter(r => r && typeof r === 'object') : []);
export async function sentAgain(d: Planned, user: AuthUser): Promise<{ id: string; name: string }[]> {
  const p = await assertProjectAccess(String(d.projectId || ''), user); const projectId = p.id;
  if (!(await prisma.reviewRequest.findFirst({ where: { projectId, targetType: 'topic', status: 'PENDING' }, select: { id: true } }))) return [];
  // the same rows the save writes, so an edit that changes nothing a product reads names no product
  const edit = (r: Row, now: () => any): Edit => ({ ...(r.id && { id: String(r.id) }), now: r.removed ? null : now() });
  const have = d.import && rows(d.reasons).length ? await prisma.reasonCode.findMany({ where: { projectId, deletedAt: null }, select: { code: true, outcome: true } }) : [];
  const lists = rows(d.lists).filter(l => l.id).map(l => edit(l, () => clean(l)));                        // a new list has no word yet, so nothing reads it
  for (const v of rows(d.values)) {
    const w = await prisma.vocabularyTerm.findFirst({ where: { projectId, path: String(v.path || ''), deletedAt: null } }); const s = w?.valueSetId && await prisma.valueSet.findFirst({ where: { id: w.valueSetId, projectId, deletedAt: null } });
    const code = String(v.value ?? '').trim(); if (!s || !code || ((s.rows as any[]) || []).some(r => String(r.code) === code)) continue;
    lists.push({ id: s.id, now: { rows: [...((s.rows as any[]) || []), { code, label: code }] } });
  }
  return sentAgainAfter(projectId, { lists, reasons: rows(d.reasons).map(r => edit(r, () => rowOf(r, d.import ? staysOpen(r, have) : r.noFinal === true))), words: rows(d.words).map(w => edit(w, () => wordRow(w))) });
}
