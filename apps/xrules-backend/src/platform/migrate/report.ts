// The conversion report of an imported product: what became of each part of the file, how its answers compare with the old ones, and who
// signed it off. A sign-off is written to the audit log, where nobody edits it, with a stamp of the results it was given for: results that
// came later show that it was given for others.
import { createHash } from 'node:crypto';
import { prisma } from '../../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../../utils/errors.js';
import { sheet } from '../../utils/sheet-cell.js';
import { assertProjectAccess } from '../../services/_access.js';
import { assertViewItem } from '../../services/view.js';
import { stable } from '../../services/live-version.js';
import type { AuthUser } from '../../middleware/auth.js';
import { hasTeam, TEAMS, teamLabels } from '../teams.js';

const ACTION = 'migration.signoff';
export type SignOff = { decision: 'accepted' | 'returned'; note: string | null; by: string; at: Date; checks: number | null; pass: number | null; cases: number | null; /** the results are still the ones it was given for */ current: boolean };
type Row = { id: string; projectId: string; name: string; product: string | null; settings: any };

/** The results a person looks at: the mapping of the file and the last comparison. */
export function stampOf(settings: any): string {
  const { fieldMap: _map, ...migration } = settings?.migration || {}; return createHash('sha1').update(JSON.stringify(stable([migration, settings?.migrationCompare ?? null]))).digest('hex').slice(0, 16);
}
/** Every sign-off of these products, the last one first. */
export async function signOffs(topics: Pick<Row, 'id' | 'settings'>[], workspaceId: string): Promise<Map<string, SignOff[]>> {
  const out = new Map<string, SignOff[]>(topics.map(t => [t.id, []])); if (!topics.length) return out; const stamps = new Map(topics.map(t => [t.id, stampOf(t.settings)]));
  for (const r of await prisma.auditLog.findMany({ where: { workspaceId, action: ACTION, resource: 'topic', resourceId: { in: topics.map(t => t.id) } }, orderBy: { createdAt: 'desc' } })) {
    const d: any = r.details || {}, n = (v: any) => (typeof v === 'number' ? v : null);
    out.get(String(r.resourceId))?.push({ decision: d.decision, note: d.note ?? null, by: String(d.by || ''), at: r.createdAt, checks: n(d.checks), pass: n(d.pass), cases: n(d.cases), current: d.stamp === stamps.get(String(r.resourceId)) });
  }
  return out;
}
/** Who imported it; a product from before that was kept is looked up in the audit log. */
async function importedBy(t: Row, workspaceId: string): Promise<string | null> {
  const m = t.settings?.migration; if (m?.byId) return String(m.byId);
  const rows = await prisma.auditLog.findMany({ where: { workspaceId, action: 'project.import', resource: 'project', resourceId: t.projectId }, orderBy: { createdAt: 'desc' }, take: 100 });
  // the product can have another name by now: the file it came from then says who
  const file = (r: any) => !!m?.file && r.details?.file === m.file, named = (r: any) => (r.details?.products || []).includes(t.name);
  return (rows.find(r => file(r) && named(r)) ?? rows.find(file) ?? (m?.file ? null : rows.find(named)))?.userId ?? null;
}
/** May this person sign it off? The one who imported it may not: a second person looks at the results. */
export async function canSign(t: Row, user: AuthUser, workspaceId: string): Promise<boolean> {
  if (!t.settings?.migration || !(await hasTeam(user, t.projectId, TEAMS.APPROVER, t.product))) return false;
  return (await importedBy(t, workspaceId)) !== user.userId || await (await import('../../services/testmode.service.js')).adminBypass(user, workspaceId);
}
const topicOf = async (id: string): Promise<Row> => { const t = await prisma.topic.findFirst({ where: { id, deletedAt: null }, select: { id: true, projectId: true, name: true, product: true, settings: true } }); if (!t) throw new NotFoundError('Product'); return t; };

export async function signOff(topicId: string, body: { decision?: string; note?: string }, user: AuthUser): Promise<SignOff> {
  const t = await topicOf(topicId); const p = await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const tm = await import('../../services/testmode.service.js');
  if (!(await hasTeam(user, p.id, TEAMS.APPROVER, t.product))) throw new ForbiddenError(`Only ${(await teamLabels(p.workspaceId))[TEAMS.APPROVER] || TEAMS.APPROVER} signs off an import`);
  await tm.assertActAsApprovalAllowed(user, p.workspaceId); if (!t.settings?.migration) throw new ValidationError('This product was not imported');
  if (body.decision !== 'accepted' && body.decision !== 'returned') throw new ValidationError('The decision is accepted or returned'); const note = String(body.note ?? '').trim().slice(0, 2000) || null; if (body.decision === 'returned' && !note) throw new ValidationError('Say what has to change');
  if ((await importedBy(t, p.workspaceId)) === user.userId && !(await tm.sodBypass(user, p.workspaceId, 'own import'))) throw new ForbiddenError('You imported this product, so someone else signs it off');
  const c = t.settings.migrationCompare, teams = await (await import('../../services/access.service.js')).teamNames(p.workspaceId, user);
  // the sign-off is this entry, so a failed write is an error
  await prisma.auditLog.create({ data: { workspaceId: p.workspaceId, userId: user.userId, action: ACTION, resource: 'topic', resourceId: t.id,
    details: { projectId: p.id, name: t.name, decision: body.decision, note, stamp: stampOf(t.settings), by: user.email || user.userId, checks: c?.checks ?? null, pass: c?.pass ?? null, cases: c?.cases ?? null, ...(teams.length && { teams }) } as any } });
  return (await signOffs([t], p.workspaceId)).get(t.id)![0];
}

const STATUS: Record<string, string> = { mapped: 'Mapped', partial: 'Partly', unmapped: 'Not mapped' }; const DECISION: Record<string, string> = { accepted: 'Accepted', returned: 'Returned' };
const share = (part: number, all: number) => (all ? `${(Math.floor((part / all) * 1000) / 10).toFixed(1)}%` : '');
/** The report as a workbook: for a person who may take data out, because the differences hold answers of real cases. */
export async function reportWorkbook(topicId: string, user: AuthUser): Promise<{ name: string; file: Buffer }> {
  const t = await topicOf(topicId); const p: any = await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user); const { areaOf, assertCapable } = await import('../../services/access.service.js');
  await assertCapable(user, 'export_data', { ...(await areaOf('topic', t.id)), resourceType: 'topic', resourceId: t.id }); const m = t.settings?.migration, c = t.settings?.migrationCompare; if (!m) throw new ValidationError('This product was not imported');
  const signed = (await signOffs([t], p.workspaceId)).get(t.id)!, last = signed[0]; const wb = new (await import('exceljs')).default.Workbook(); const time = (v: any) => (v ? new Date(v) : '');
  const differ: any[] = (c?.rows || []).filter((r: any) => r.error || r.diffs?.length);
  sheet(wb, 'Summary', ['Conversion report', ''], [
    ['Product', t.name], ['Project', p.name], ['File', m.file], ['Read as', m.importerName], ['Imported at', time(m.at)], ['Imported by', m.by],
    ['Parts mapped', m.summary?.mapped], ['Parts partly mapped', m.summary?.partial], ['Parts not mapped', m.summary?.unmapped],
    ...(c ? [['Compared at', time(c.at)], ['Cases', c.cases], ['Cases not run', c.left || 0], ['Cases with every result the same', c.casesAllPass], ['Cases listed under Differences', differ.length >= 500 ? 'The first 500' : differ.length], ['Results compared', c.checks], ['Results the same', c.pass], ['Share the same', share(c.pass, c.checks)]] : [['Compared at', 'Not compared']]),
    ['Sign-off', !last ? 'Not signed off' : `${DECISION[last.decision] || ''}${last.current ? '' : ', the results changed since'}`],
  ], 34);
  sheet(wb, 'Elements', ['In the file', 'Kind', 'Became', 'Status', 'Note'], (m.report || []).map((r: any) => [r.source, r.kind, r.target === '-' ? '' : r.target, STATUS[r.status] || r.status, r.note]), 30);
  if (c) {
    if (c.skipped?.length) sheet(wb, 'Skipped', ['Not run', 'Cases', 'Times'], c.skipped.map((x: any) => [x.what, x.cases, x.times]), 30);
    sheet(wb, 'By result', ['Result', 'Compared', 'Same', 'Different'], Object.entries<any>(c.byField || {}).map(([f, x]) => [f, x.total, x.pass, x.total - x.pass]));
    if (c.byRule) sheet(wb, 'By rule', ['Rule', 'Cases', 'Compared', 'Same', 'Different', 'Cases with an error'], c.byRule.map((r: any) => [r.name, r.cases, r.checks, r.pass, r.checks - r.pass, r.failed]));
    if (c.byReason?.length) sheet(wb, 'By reason', ['Reason', 'Both', 'Old system only', 'XRules only', 'Rule'], c.byReason.map((r: any) => [r.code, r.both, r.onlyOld, r.onlyNew, r.rule]));
    sheet(wb, 'Differences', ['Case', 'Result', 'Old system', 'XRules'], differ.flatMap((r: any) => (r.error ? [[r.name, 'No decision', '', r.error]] : r.diffs.map((d: any) => [r.name, d.field, d.want, d.got]))));
  }
  if (await prisma.shadowRun.findUnique({ where: { topicId: t.id }, select: { id: true } })) await (await import('../shadow.js')).differencesSheet(wb, t.id, undefined, 'Beside the old system');
  sheet(wb, 'Sign-off', ['Decision', 'By', 'At', 'Note', 'Cases', 'Results compared', 'Results the same', 'For these results'], signed.map(s => [DECISION[s.decision] || s.decision, s.by, s.at, s.note, s.cases, s.checks, s.pass, s.current ? 'Yes' : 'No, they changed since']));
  return { name: t.name, file: Buffer.from(await wb.xlsx.writeBuffer()) };
}
