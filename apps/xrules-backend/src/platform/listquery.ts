// Server-side table operations for list endpoints: paging (cursor or page+size), sort, per-column filters,
// group-by counts and free-text search, turned into a Prisma where/orderBy from a per-resource column whitelist.
// Scoping is the caller's: pass the scoped where as `base`; filters are ANDed on top, never replace it.
//
// Query params:
//   cursor=<id> & size=N          (cursor lists; next cursor returned as nextCursor)
//   page=N & size=N               (page lists, and cursor lists when asked for a page; size max 200, default 50)
//   sort=col | sort=-col          (descending with "-")
//   f.<col>=a,b                   (set filter: text / status / enum)
//   f.<col>.from=x & f.<col>.to=y (range filter: number / date)
//   q=text                        (free text over the resource's search columns, case-insensitive)
//   groupBy=col                   (returns groups: [{ value, count }] after filters)
// Response envelope (only when a paging param is present): { items, total, groups?, nextCursor?, page?, size }
import { ValidationError } from '../utils/errors.js';

export type ColKind = 'text' | 'status' | 'number' | 'date' | 'bool';
export interface ListSpec { columns: Record<string, { field?: string; kind: ColKind; upper?: boolean }>; search?: string[]; defaultSort: string; mode: 'cursor' | 'page' }
export interface ListQuery { where: any; orderBy: any[]; take: number; skip?: number; cursor?: { id: string }; size: number; page?: number; groupBy?: string }

export const wantsEnvelope = (q: Record<string, any>) => ['cursor', 'page', 'size', 'sort', 'groupBy', 'q'].some(k => q[k] !== undefined) || Object.keys(q).some(k => k.startsWith('f.'));

const val = (kind: ColKind, v: string) => {
  if (kind === 'number') { const n = Number(v); if (!Number.isFinite(n)) throw new ValidationError(`"${v}" is not a number`); return n; }
  if (kind === 'date') { const d = new Date(v); if (isNaN(+d)) throw new ValidationError(`"${v}" is not a date`); return d; }
  if (kind === 'bool') return v === 'true';
  return v;
};

export function parseList(spec: ListSpec, q: Record<string, any>, base: any = {}): ListQuery {
  const and: any[] = [base];
  for (const [k, raw] of Object.entries(q)) {
    const m = /^f\.([A-Za-z0-9_]+)(?:\.(from|to))?$/.exec(k); if (!m) continue;
    const c = spec.columns[m[1]]; if (!c) throw new ValidationError(`Cannot filter by "${m[1]}"`);
    const field = c.field || m[1];
    if (m[2]) and.push({ [field]: { [m[2] === 'from' ? 'gte' : 'lte']: val(c.kind, String(raw)) } });
    else { const vs = String(raw).split(',').filter(Boolean).map(v => val(c.kind, c.upper ? v.toUpperCase() : v)); if (vs.length) and.push({ [field]: { in: vs } }); }
  }
  if (q.q && spec.search?.length) and.push({ OR: spec.search.map(f => ({ [f]: { contains: String(q.q), mode: 'insensitive' } })) });
  const s = String(q.sort || spec.defaultSort); const desc = s.startsWith('-'); const col = spec.columns[desc ? s.slice(1) : s];
  if (!col) throw new ValidationError(`Cannot sort by "${s}"`);
  const orderBy = [{ [col.field || (desc ? s.slice(1) : s)]: desc ? 'desc' : 'asc' }, { id: desc ? 'desc' : 'asc' }];
  const size = Math.min(Math.max(Number(q.size) || 50, 1), 200);
  let groupBy: string | undefined;
  if (q.groupBy) { const g = spec.columns[String(q.groupBy)]; if (!g) throw new ValidationError(`Cannot group by "${q.groupBy}"`); groupBy = g.field || String(q.groupBy); }
  const where = and.length === 1 ? base : { AND: and };
  if (spec.mode === 'cursor' && q.page === undefined) return { where, orderBy, size, take: size + 1, ...(q.cursor ? { cursor: { id: String(q.cursor) }, skip: 1 } : {}), groupBy };
  const page = Math.max(Number(q.page) || 1, 1);
  return { where, orderBy, size, page, take: size, skip: (page - 1) * size, groupBy };
}

/** Run a parsed list on a Prisma delegate: items, total after filters, group counts, next cursor. */
export async function runList<T extends { id: string }>(delegate: any, lq: ListQuery, extra: any = {}) {
  const [rows, total, groups] = await Promise.all([
    delegate.findMany({ where: lq.where, orderBy: lq.orderBy, take: lq.take, skip: lq.skip, cursor: lq.cursor, ...extra }),
    delegate.count({ where: lq.where }),
    lq.groupBy ? delegate.groupBy({ by: [lq.groupBy], where: lq.where, _count: { _all: true } }) : Promise.resolve(null),
  ]);
  const more = lq.page === undefined && rows.length > lq.size;
  const items: T[] = more ? rows.slice(0, lq.size) : rows;
  return { items, total, size: lq.size, ...(lq.page !== undefined ? { page: lq.page } : { nextCursor: more ? items[items.length - 1].id : null }),
    ...(groups ? { groups: groups.map((g: any) => ({ value: g[lq.groupBy!], count: g._count._all })).sort((a: any, b: any) => b.count - a.count) } : {}) };
}

export const SPECS = {
  executions: { mode: 'cursor', defaultSort: '-createdAt', search: ['error', 'requestId'], columns: {
    createdAt: { kind: 'date' }, status: { kind: 'status', upper: true }, duration: { kind: 'number' }, environment: { kind: 'text' }, targetType: { kind: 'text' }, ruleId: { kind: 'text' }, flowId: { kind: 'text' } } },
  connections: { mode: 'page', defaultSort: '-updatedAt', search: ['name', 'slug'], columns: {
    name: { kind: 'text' }, type: { kind: 'status', upper: true }, updatedAt: { kind: 'date' }, createdAt: { kind: 'date' } } },
  apiKeys: { mode: 'page', defaultSort: '-createdAt', search: ['name', 'systemName', 'prefix'], columns: {
    name: { kind: 'text' }, systemName: { kind: 'text' }, active: { kind: 'bool' }, createdAt: { kind: 'date' }, lastUsedAt: { kind: 'date' }, rateLimitPerMin: { kind: 'number' } } },
  decisions: { mode: 'cursor', defaultSort: '-createdAt', search: ['requestId'], columns: {
    createdAt: { kind: 'date' }, status: { kind: 'status', upper: true }, duration: { kind: 'number' }, environment: { kind: 'text' }, flowId: { kind: 'text' }, flowVersion: { kind: 'number' } } },
  audit: { mode: 'cursor', defaultSort: '-createdAt', search: ['action', 'resource', 'resourceId'], columns: {
    createdAt: { kind: 'date' }, action: { kind: 'text' }, resource: { kind: 'text' }, resourceId: { kind: 'text' }, userId: { kind: 'text' } } },
  alerts: { mode: 'cursor', defaultSort: '-startedAt', search: ['message'], columns: {
    startedAt: { kind: 'date' }, resolvedAt: { kind: 'date' }, status: { kind: 'status', upper: true }, value: { kind: 'number' }, ruleId: { kind: 'text' } } },
  webhooks: { mode: 'page', defaultSort: '-createdAt', search: ['name', 'url'], columns: {
    name: { kind: 'text' }, active: { kind: 'bool' }, createdAt: { kind: 'date' }, updatedAt: { kind: 'date' } } },
} satisfies Record<string, ListSpec>;
