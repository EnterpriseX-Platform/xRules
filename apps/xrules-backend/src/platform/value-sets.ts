// Value sets: the possible values of a word — code · label · extra columns, and named groups of codes.
// Several words can use one set. Saving bumps the version; rules keep the codes they store.
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { assertNotFrozen } from '../services/freeze.js';
import { changesOf } from '../utils/changes.js';
import type { AuthUser } from '../middleware/auth.js';
import { keepLive, keptNote } from './product-live.js';

const log = async (projectId: string, user: AuthUser, action: string, id: string, meta: any) => (await import('../services/governance.service.js')).audit(projectId, user, action, 'value_set', id, meta);
/** What changed in the values: codes added, removed, and the ones with another label or column (from → to). */
function rowChanges(before: any[], after: Row[]) {
  const was = new Map((before || []).map((r: any) => [String(r.code), r])), now = new Map(after.map(r => [r.code, r]));
  const edited = after.filter(r => was.has(r.code)).flatMap(r => changesOf(was.get(r.code), r, ['label', 'extra']).map(c => ({ ...c, code: r.code })));
  return { added: after.filter(r => !was.has(r.code)).map(r => r.code).slice(0, 100), removed: [...was.keys()].filter(c => !now.has(c)).slice(0, 100), edited: edited.slice(0, 100) };
}

type Row = { code: string; label: string; extra?: Record<string, any> };

export function clean(data: any) {
  const name = String(data?.name || '').trim(); if (!name) throw new ValidationError('A value set needs a name');
  const columns: string[] = Array.from(new Set<string>((data.columns || []).map((c: any) => String(c).trim()).filter(Boolean)));
  const rows: Row[] = (data.rows || []).map((r: any) => ({ code: String(r?.code ?? '').trim(), label: String(r?.label ?? r?.code ?? '').trim(),
    extra: Object.fromEntries(columns.map(c => { const v = r?.extra?.[c]; const n = Number(v); return [c, v === '' || v == null ? null : !isNaN(n) && String(v).trim() !== '' ? n : v]; })) })).filter((r: Row) => r.code);
  const dup = rows.map(r => r.code).filter((c, i, a) => a.indexOf(c) !== i);
  if (dup.length) throw new ValidationError(`Code ${dup[0]} is listed twice`);
  const groups: Record<string, string[]> = {};
  for (const [g, codes] of Object.entries(data.groups || {})) { const k = String(g).trim(); if (k) groups[k] = (codes as any[]).map(String).filter(c => rows.some(r => r.code === c)); }
  if (rows.length > 20000) throw new ValidationError('At most 20,000 values');
  return { name, columns, rows, groups };
}

export async function listSets(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  const [sets, words] = await Promise.all([
    prisma.valueSet.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { name: 'asc' } }),
    prisma.vocabularyTerm.findMany({ where: { projectId: p.id, deletedAt: null, NOT: { valueSetId: null } }, select: { id: true, term: true, path: true, valueSetId: true } }),
  ]);
  return sets.map(s => ({ ...s, words: words.filter(w => w.valueSetId === s.id) }));
}
export async function saveSet(data: any, user: AuthUser) {
  const p = await assertEdit(data.projectId, user, 'data'); await assertNotFrozen(p.id, user);
  const f = clean(data);
  const clash = await prisma.valueSet.findFirst({ where: { projectId: p.id, name: f.name, deletedAt: null, ...(data.id ? { NOT: { id: data.id } } : {}) } });
  if (clash) throw new ValidationError(`"${f.name}" is already a value set`);
  if (data.id) {
    const s = await prisma.valueSet.findFirst({ where: { id: data.id, projectId: p.id } }); if (!s) throw new NotFoundError('Value set');
    await keepLive(p.id);                                                      // live products go on with the list they were approved with
    const out = await prisma.valueSet.update({ where: { id: s.id }, data: { ...f, rows: f.rows as any, groups: f.groups as any, deletedAt: null, version: s.version + 1 } });
    await log(p.id, user, 'list.update', s.id, { name: out.name, version: out.version, changes: changesOf(s, out, ['name', 'columns', 'groups']), values: rowChanges(s.rows as any[], f.rows) });
    return { ...out, note: await keptNote(p.id) };
  }
  const made = await prisma.valueSet.create({ data: { projectId: p.id, ...f, rows: f.rows as any, groups: f.groups as any } });
  await log(p.id, user, 'list.create', made.id, { name: made.name, values: f.rows.length });
  return made;
}
export async function removeSet(id: string, user: AuthUser) {
  const s = await prisma.valueSet.findFirst({ where: { id, deletedAt: null } }); if (!s) throw new NotFoundError('Value set');
  await assertEdit(s.projectId, user, 'data'); await assertNotFrozen(s.projectId, user); await keepLive(s.projectId);
  await prisma.valueSet.update({ where: { id }, data: { deletedAt: new Date() } });
  await log(s.projectId, user, 'list.remove', id, { name: s.name });
}
export async function restoreSet(id: string, user: AuthUser) {
  const s = await prisma.valueSet.findFirst({ where: { id } }); if (!s) throw new NotFoundError('Value set');
  await assertEdit(s.projectId, user, 'data'); await assertNotFrozen(s.projectId, user); await keepLive(s.projectId);
  const out = await prisma.valueSet.update({ where: { id }, data: { deletedAt: null } });
  await log(s.projectId, user, 'list.restore', id, { name: s.name });
  return out;
}
/** Words on the set and the decisions that decide by those words. */
export async function setUsage(id: string, user: AuthUser) {
  const s = await prisma.valueSet.findFirst({ where: { id } }); if (!s) throw new NotFoundError('Value set');
  await assertProjectAccess(s.projectId, user);
  const words = await prisma.vocabularyTerm.findMany({ where: { projectId: s.projectId, deletedAt: null, valueSetId: id }, select: { id: true, term: true, path: true } });
  const paths = new Set(words.map(w => w.path));
  const rules = await prisma.rule.findMany({ where: { projectId: s.projectId }, select: { id: true, projectId: true, name: true, definition: true } });
  const used = rules.filter(r => ((r.definition as any)?.inputs || []).some((c: any) => paths.has(String(c?.name || '').replace(/^(any|all):/, ''))) ||
    JSON.stringify((r.definition as any)?.lines || []).match(new RegExp(words.map(w => w.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '^$')));
  const seen = await (await import('../services/view.js')).onlySeen('rule', used, user);
  return { words, hidden: used.length - seen.length, decisions: seen.map(r => ({ id: r.id, name: r.name, href: `/p/${s.projectId}/rules/${r.id}` })) };
}
