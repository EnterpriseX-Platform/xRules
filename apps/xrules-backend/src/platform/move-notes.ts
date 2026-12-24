// Why a release was moved, and what was checked before it: kept with every promotion, change of release and roll back, and read back
// per release. The note is what the person wrote; the checks are the ones the stage asked for, as they were at that moment.
import { prisma } from '../config/database.js';
import type { StageGate } from './promotion.js';

/** What the stage asked for. `ranBefore`: the release ran there before, so its order and today's drafts were not asked. */
export interface MoveChecks { at: string; gate: StageGate; ranBefore?: true; tests?: { total: number; passed: number }; products?: { product: string; checks: number; passed: number }[] }

/** A note as it is kept: without the spaces around it, and nothing for an empty one. */
export const noteOf = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 2000) : null);
/** The parts that say something, for an entry of the change history. */
export const said = (o: Record<string, any>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== ''));

/** Where a release of the whole project went, newest first: by whom, why (in a fix session: its reason), and what was checked. */
export async function movesOf(rel: { id: string; projectId: string }) {
  const p = await prisma.project.findUnique({ where: { id: rel.projectId }, select: { workspaceId: true } }); if (!p) return [];
  const rows = await prisma.auditLog.findMany({ where: { workspaceId: p.workspaceId, OR: [{ action: { in: ['release.promote', 'emergency.revert'] }, resourceId: rel.id }, { action: 'environment.pin', details: { path: ['releaseId'], equals: rel.id } }] }, orderBy: { createdAt: 'desc' }, take: 50, include: { user: { select: { email: true, name: true } } } });
  return rows.map(a => { const d: any = a.details || {}; return { at: a.createdAt, environment: String(d.environment ?? d.to ?? ''), by: a.user?.email || a.user?.name || null, requestedBy: d.requestedBy ?? null, approvedBy: d.approvedBy ?? null, note: d.note ?? d.reason ?? null, checks: (d.checks ?? null) as MoveChecks | null }; });
}

/** The checks in words, for a report: "Gold Card 12 of 12 checks, 5 of 5 test cases". Empty for what is no such record. */
export function checksText(c: any): string {
  if (!c || typeof c !== 'object' || typeof c.gate !== 'string') return '';
  if (c.ranBefore) return 'Ran there before, not checked again';
  const list = [...(Array.isArray(c.products) ? c.products.map((p: any) => `${p.product} ${p.passed} of ${p.checks} checks`) : []), ...(c.tests?.total ? [`${c.tests.passed} of ${c.tests.total} test cases`] : [])];
  return list.length ? `Passed before it: ${list.join(', ')}` : c.gate === 'none' ? 'No checks asked for' : '';
}
/** What an entry about a release says, for a report: the note first, then the checks, then the rest as it is kept. */
export function moveText(details: any, rest: (o: Record<string, any>) => string): string {
  const { note, checks, ...more } = (details || {}) as Record<string, any>; const first = [noteOf(note) && `Note: ${noteOf(note)}`, checksText(checks)].filter(Boolean);
  return first.length ? [...first, rest(more)].join(' · ') : rest(details || {});
}
