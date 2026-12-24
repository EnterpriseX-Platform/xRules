// A small in-memory database for tests: enough of Prisma for the services, one organization with people, teams and projects.
//   import { db, person, setTeams, reset } from './fakes.js'
//   beforeEach(reset); const ann = person('ann', 'MEMBER'); setTeams([{ name: 'Credit Policy', members: ['ann'] }]);
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { defaultTeams, type Team } from '../services/access.service.js';

const T: Record<string, any[]> = {}; let seq = 0;
const copy = (x: any) => (x == null ? x : structuredClone(x));
const same = (a: any, b: any) => (a instanceof Date || b instanceof Date ? +new Date(a) === +new Date(b) : (a ?? null) === (b ?? null));
const fits = (row: any, where: any): boolean => Object.entries(where || {}).every(([k, w]: [string, any]) => {
  if (w === undefined) return true;
  if (k === 'OR') return w.some((x: any) => fits(row, x));
  if (k === 'AND') return (Array.isArray(w) ? w : [w]).every((x: any) => fits(row, x));
  if (k === 'NOT') return !(Array.isArray(w) ? w : [w]).some((x: any) => fits(row, x));
  if (k === 'project' && w && typeof w === 'object') return fits(db('project').find(p => p.id === row.projectId) || {}, w.is || w);
  if ((k === 'rule' || k === 'flow') && w && typeof w === 'object') { const x = db(k).find(r => r.id === row[`${k}Id`]); return !!x && fits(x, w.is || w); }
  if (k === 'deliveries' && w?.some) return db('webhookDelivery').some(d => d.webhookId === row.id && fits(d, w.some));
  if (k === 'spec' && w && typeof w === 'object') { const x = db('apiSpec').find(s => s.id === row.specId); return !!x && fits(x, w.is || w); }
  if (k === 'workspace' && w?.members?.some) return db('workspaceMember').some(m => m.workspaceId === row.workspaceId && fits(m, w.members.some));
  if (k === 'workspace' && w?.projects?.some) return db('project').some(p => p.workspaceId === row.workspaceId && fits(p, w.projects.some));
  if (k === 'workspace' && w?.slug) return fits(db('workspace').find(x => x.id === row.workspaceId) || {}, w);
  if (k.includes('_') && w && typeof w === 'object' && !(k in row)) return fits(row, w);                 // compound key
  const v = row[k];
  if (w === null || typeof w !== 'object' || w instanceof Date) return same(v, w);
  if ('path' in w) return same(w.path.reduce((o: any, p: string) => o?.[p], v), w.equals);
  return Object.entries(w).every(([op, x]: [string, any]) => {
    if (x === undefined || op === 'mode') return true;
    if (op === 'in') return x.includes(v); if (op === 'notIn') return !x.includes(v);
    if (op === 'not' && x === Prisma.AnyNull) return v != null;
    if (op === 'not') return x && typeof x === 'object' ? !fits(row, { [k]: x }) : !same(v, x);
    if (op === 'equals') return w.mode === 'insensitive' ? String(v).toLowerCase() === String(x).toLowerCase() : same(v, x);
    if (op === 'isEmpty') return Array.isArray(v) && !v.length === x;   // no list is neither, as in the database
    if (op === 'has') return (v || []).includes(x); if (op === 'startsWith') return String(v ?? '').startsWith(x); if (op === 'contains') return String(v ?? '').includes(x);
    if (op === 'gt') return v > x; if (op === 'gte') return v >= x; if (op === 'lt') return v < x; if (op === 'lte') return v <= x;
    throw new Error(`fakes: no filter "${op}" on ${k}; add it in fakes.ts`);                             // never quietly true
  });
});
const RELATIONS: Record<string, (r: any) => any> = {
  project: r => db('project').find(p => p.id === r.projectId), workspace: r => db('workspace').find(w => w.id === r.workspaceId),
  release: r => db('release').find(x => x.id === r.releaseId) || null, model: r => db('model').find(m => m.id === r.modelId), topic: r => db('topic').find(t => t.id === r.topicId) || null,
  flow: r => db('flow').find(f => f.id === r.flowId) || null, spec: r => db('apiSpec').find(s => s.id === r.specId) || null, operations: r => db('apiOperation').filter(o => o.specId === r.id),
  user: r => db('user').find(u => u.id === r.userId) || null, createdBy: r => db('user').find(u => u.id === r.createdById) || null,
};
const withRelations = (r: any, a: any): any => {
  if (!r) return null; const out = copy(r);
  for (const [k, on] of Object.entries({ ...(a?.include || {}), ...Object.fromEntries(Object.entries(a?.select || {}).filter(([, v]) => v && typeof v === 'object')) })) {
    if (!on || !RELATIONS[k]) continue; const x = RELATIONS[k](r);
    out[k] = Array.isArray(x) ? x.map(y => withRelations(y, on)) : x ? withRelations(x, on) : x;
  }
  return out;
};
const table = (name: string) => {
  const find = (a: any = {}) => {
    const out = db(name).filter(r => fits(r, a.where));
    const by = Object.entries((Array.isArray(a.orderBy) ? a.orderBy[0] : a.orderBy) || {})[0] as [string, string] | undefined;
    if (by) out.sort((x, y) => (x[by[0]] > y[by[0]] ? 1 : x[by[0]] < y[by[0]] ? -1 : 0) * (by[1] === 'desc' ? -1 : 1));
    return a.take ? out.slice(0, a.take) : out;
  };
  const add = (d: any) => { const r = { id: `${name}-${++seq}`, createdAt: new Date(1_700_000_000_000 + seq * 1000), updatedAt: new Date(), ...(name === 'reviewRequest' && { status: 'PENDING' }), ...copy(d) }; /* the default of that column */ db(name).push(r); return r; };
  const set = (r: any, d: any) => { for (const [k, v] of Object.entries(d || {}) as [string, any][]) if (v !== undefined) r[k] = v && typeof v === 'object' && 'increment' in v ? (r[k] || 0) + v.increment : v === Prisma.DbNull ? null : copy(v); if (name === 'testCase') r.updatedAt = new Date(+new Date(r.updatedAt || 0) + 1); /* a later time with every write */ return r; };
  const one = (a: any) => { const r = find(a)[0]; if (!r) throw Object.assign(new Error(`${name} not found`), { code: 'P2025' }); return r; };
  return {
    findMany: async (a: any) => find(a).map(r => withRelations(r, a)), findFirst: async (a: any) => withRelations(find(a)[0], a), findUnique: async (a: any) => withRelations(find(a)[0], a),
    findUniqueOrThrow: async (a: any) => withRelations(one(a), a), count: async (a: any) => find(a).length,
    create: async (a: any) => withRelations(add(a.data), a), createMany: async (a: any) => ({ count: a.data.map(add).length }),
    update: async (a: any) => withRelations(set(one(a), a.data), a), updateMany: async (a: any) => ({ count: find(a).map(r => set(r, a.data)).length }),
    upsert: async (a: any) => withRelations(find(a)[0] ? set(find(a)[0], a.update) : add(a.create), a),
    delete: async (a: any) => { const r = one(a); T[name] = db(name).filter(x => x !== r); return copy(r); }, deleteMany: async (a: any) => { const rs = find(a); T[name] = db(name).filter(x => !rs.includes(x)); return { count: rs.length }; },
    groupBy: async () => [], aggregate: async () => ({ _avg: {}, _sum: {} }),
  };
};
/** The rows of a table (live: push to it, read from it). */
export const db = (name: string): any[] => (T[name] ||= []);
/** A person of the organization. `project` = an explicit role in p1; without it the tenant role decides. */
export function person(id: string, role = 'MEMBER', o: { canApprove?: boolean; canTune?: boolean; project?: 'ADMIN' | 'EDITOR' | 'VIEWER' } = {}) {
  db('user').push({ id, email: `${id}@x`, name: id }); db('workspaceMember').push({ id: `m-${id}`, workspaceId: 'ws1', userId: id, role, canApprove: !!o.canApprove, canTune: !!o.canTune, createdAt: new Date() });
  if (o.project) db('projectMember').push({ id: `pm-${id}`, projectId: 'p1', userId: id, role: o.project });
  return { userId: id, email: `${id}@x`, tenantId: 'demo', tenant: { id: 'ws1', slug: 'demo', role } } as any;
}
/** Turn teams on. A standard team's rights are used when only its name and members are given. */
export function setTeams(teams: (Partial<Team> & { name: string })[], model: any = {}) {
  const std = defaultTeams(); const ws = db('workspace').find(w => w.id === 'ws1');
  ws.settings = { ...ws.settings, access: { enabled: true, model, teams: teams.map(t => ({ ...(std.find(s => s.name === t.name) || { id: t.name.toLowerCase(), ssoGroups: [], members: [], products: [], rights: {} }), ...t })) } };
}
export function reset() {
  for (const k of Object.keys(T)) delete T[k];
  db('workspace').push({ id: 'ws1', slug: 'demo', settings: {} }, { id: 'ws2', slug: 'other', settings: {} });
  db('project').push({ id: 'p1', workspaceId: 'ws1', slug: 'p1', name: 'Cards', visibility: 'TENANT', kind: 'DECISION', deletedAt: null }, { id: 'p2', workspaceId: 'ws1', slug: 'p2', name: 'Loans', visibility: 'TENANT', kind: 'DECISION', deletedAt: null },
    { id: 'hub', workspaceId: 'ws1', slug: 'integration', name: 'Integration', visibility: 'TENANT', kind: 'INTEGRATION', deletedAt: null }, { id: 'x1', workspaceId: 'ws2', slug: 'x1', name: 'Other organization', visibility: 'TENANT', kind: 'DECISION', deletedAt: null });
}
for (const name of Object.keys((prisma as any)._runtimeDataModel?.models || {})) { const k = name[0].toLowerCase() + name.slice(1); Object.defineProperty(prisma, k, { value: table(k), configurable: true }); }
// the one raw statement of deleting a rule or flow (decision-record.ts, deleteWithRecords); any other goes to the client as before
const raw = prisma.$executeRawUnsafe.bind(prisma);
Object.defineProperty(prisma, '$executeRawUnsafe', { value: async (sql: string, ...args: any[]) => {
  const owner = /^UPDATE experiment_decisions .* e\."(\w+)" = ANY/.exec(sql)?.[1]; if (!owner) return raw(sql, ...args);
  const gone = db('experimentDecision').filter(d => db('execution').some(e => e.id === d.executionId && args[0].includes(e[owner]))); for (const d of gone) Object.assign(d, { executionId: 'removed', key: null }); return gone.length;
}, configurable: true });
Object.defineProperty(prisma, '$transaction', { value: async (x: any) => (typeof x === 'function' ? x(prisma) : Promise.all(x)), configurable: true });
reset();
