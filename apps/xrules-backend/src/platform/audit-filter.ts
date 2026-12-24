// The change history by person: the list names people by their address, the entries keep who they are. Only `by` is turned here; everything else of the
// query is that of any list (listquery.ts).
import { prisma } from '../config/database.js';
import { parseList, runList, SPECS } from './listquery.js';

/** f.by=ann@x,bob@x · sort=by · groupBy=by. An address that nobody here has finds nothing: the answer is the same as for one of another organization. */
export async function auditList(q: Record<string, any>, base: any) {
  const { 'f.by': by, ...rest } = q; const named = by === undefined ? [] : String(by).split(',').map(s => s.trim()).filter(Boolean);
  const where = named.length ? { AND: [base, { userId: { in: (await prisma.user.findMany({ where: { email: { in: named } }, select: { id: true } })).map(u => u.id) } }] } : base;
  const sort = String(rest.sort ?? ''), byName = sort === 'by' || sort === '-by', dir = sort.startsWith('-') ? 'desc' : 'asc', people = rest.groupBy === 'by';
  const lq = parseList(SPECS.audit, { ...rest, ...(byName && { sort: undefined }), ...(people && { groupBy: 'userId' }) }, where);
  if (byName) lq.orderBy = [{ user: { email: dir } }, { createdAt: 'desc' }, { id: 'desc' }];
  const r = await runList<any>(prisma.auditLog, lq, { include: { user: { select: { email: true, name: true } } } }); if (!people || !r.groups) return r;
  const ids = r.groups.map((g: any) => String(g.value)), names = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } })).map(u => [u.id, u.email]));
  return { ...r, groups: r.groups.filter((g: any) => names.has(g.value)).map((g: any) => ({ value: names.get(g.value)!, count: g.count as number })) };
}
