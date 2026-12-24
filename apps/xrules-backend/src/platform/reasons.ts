// Reason codes: a project catalogue (code, text, outcome, priority) that decision lines raise with "add reason".
// The decision returns every code raised, the top one by priority (1 = most important) and its outcome.
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { assertNotFrozen } from '../services/freeze.js';
import { changesOf } from '../utils/changes.js';
import type { AuthUser } from '../middleware/auth.js';
import { keepLive, keptNote } from './product-live.js';

const log = async (projectId: string, user: AuthUser, action: string, id: string, meta: any) => (await import('../services/governance.service.js')).audit(projectId, user, action, 'reason', id, meta);
const FIELDS = ['code', 'text', 'outcome', 'result', 'priority'];

// Suggested outcomes; a project may use its own (Reject, Cancel, Pending, …).
export const OUTCOMES = ['Decline', 'Refer', 'Approve', 'Reject', 'Cancel', 'Pending'];
const outcomeOf = (v: unknown) => {
  const o = String(v ?? '').trim() || 'Decline';
  if (o.length > 40) throw new ValidationError('Outcome is at most 40 characters');
  return OUTCOMES.find(x => x.toLowerCase() === o.toLowerCase()) || o;
};
const resultOf = (v: unknown) => { const o = String(v ?? '').trim(); if (o.length > 40) throw new ValidationError('Result is at most 40 characters'); return o ? OUTCOMES.find(x => x.toLowerCase() === o.toLowerCase()) || o : null; };
const priorityOf = (v: unknown) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? 100 : Math.round(Number(v)));

/** The row a save or an import writes. An import leaves the final decision empty where it was, unless the row names an outcome. */
export const rowOf = (r: any, noFinal: boolean) => ({ code: String(r?.code ?? '').trim(), text: String(r?.text ?? '').trim(), outcome: noFinal ? '' : outcomeOf(r?.outcome), result: resultOf(r?.result), priority: priorityOf(r?.priority) });
export const staysOpen = (r: any, have: { code: string; outcome: string }[]) => r?.noFinal === true || (r?.noFinal !== false && !String(r?.outcome ?? '').trim() && have.some(x => x.code === String(r?.code ?? '').trim() && x.outcome === ''));

export async function list(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  return prisma.reasonCode.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: [{ priority: 'asc' }, { code: 'asc' }] });
}

export async function save(data: { id?: string; projectId: string; code: string; text: string; outcome?: string; result?: string | null; priority?: number; noFinal?: boolean }, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'data'); await assertNotFrozen(p.id, user);
  const code = String(data.code || '').trim(); const text = String(data.text || '').trim();
  // noFinal: the reason sends its result but leaves the final decision and final reason empty (e.g. "N/A" in a client's sheet)
  const noFinal = data.noFinal === true;
  if (!code || (!text && !noFinal)) throw new ValidationError('A reason needs a code and a text');
  const fields = rowOf(data, noFinal);
  const clash = await prisma.reasonCode.findFirst({ where: { projectId: p.id, code, deletedAt: null, ...(data.id ? { NOT: { id: data.id } } : {}) } });
  if (clash) throw new ValidationError(`${code} is already in the catalogue`);
  if (data.id) {
    const r = await prisma.reasonCode.findFirst({ where: { id: data.id, projectId: p.id, deletedAt: null } }); if (!r) throw new NotFoundError('Reason');
    await keepLive(p.id);                                                      // live products go on with the reason they were approved with
    const out = await prisma.reasonCode.update({ where: { id: r.id }, data: fields });
    await log(p.id, user, 'reason.update', r.id, { name: out.code, changes: changesOf(r, out, FIELDS) });
    return { ...out, note: await keptNote(p.id) };
  }
  await keepLive(p.id);
  const made = await prisma.reasonCode.create({ data: { projectId: p.id, ...fields } });
  await log(p.id, user, 'reason.create', made.id, { name: code, text, outcome: fields.outcome });
  return { ...made, note: await keptNote(p.id) };
}

/** Many reasons in one call (import): a code already in the catalogue is updated, a new one added. */
export async function bulk(data: { projectId: string; rows: { code: string; text?: string; outcome?: string; result?: string | null; priority?: number | string; noFinal?: boolean }[] }, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'data'); await assertNotFrozen(p.id, user);
  const have = await prisma.reasonCode.findMany({ where: { projectId: p.id, deletedAt: null } });
  const rows = (Array.isArray(data.rows) ? data.rows : []).map((r, i) => {
    const code = String(r?.code ?? '').trim(); const text = String(r?.text ?? '').trim();
    const noFinal = staysOpen(r, have);
    if (!code || (!text && !noFinal)) throw new ValidationError(`Row ${i + 1}: a reason needs a code and a text`);
    return rowOf(r, noFinal);
  });
  if (!rows.length) throw new ValidationError('Nothing to import');
  if (rows.length > 2000) throw new ValidationError('At most 2,000 reasons in one import');
  const dup = rows.find((r, i) => rows.findIndex(x => x.code === r.code) !== i);
  if (dup) throw new ValidationError(`${dup.code} is in the import twice`);
  let created = 0, updated = 0; await keepLive(p.id);
  await prisma.$transaction(rows.map(r => {
    const h = have.find(x => x.code === r.code);
    if (h) { updated++; return prisma.reasonCode.update({ where: { id: h.id }, data: r }); }
    created++; return prisma.reasonCode.create({ data: { projectId: p.id, ...r } });
  }));
  const changed = rows.flatMap(r => { const h = have.find(x => x.code === r.code); return h ? changesOf(h, r, FIELDS).map(c => ({ ...c, code: r.code })) : []; });
  await log(p.id, user, 'reason.import', p.id, { created, updated, changes: changed.slice(0, 200) });
  return { created, updated, note: await keptNote(p.id) };
}

/** Removing a reason stamps it; lines that raise it still return the code. */
export async function remove(id: string, user: AuthUser) {
  const r = await prisma.reasonCode.findFirst({ where: { id, deletedAt: null } }); if (!r) throw new NotFoundError('Reason');
  await assertEdit(r.projectId, user, 'data'); await assertNotFrozen(r.projectId, user); await keepLive(r.projectId);
  await prisma.reasonCode.update({ where: { id }, data: { deletedAt: new Date() } });
  await log(r.projectId, user, 'reason.remove', id, { name: r.code, text: r.text });
  return { removed: id };
}

export async function catalogue(projectId: string) {
  return prisma.reasonCode.findMany({ where: { projectId, deletedAt: null } });
}
