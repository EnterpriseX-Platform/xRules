// Who may see a rule, a flow, a product, a data set or a connection: the project role is asked where the item is read
// (assertProjectAccess, projectScope); here comes the View right of the person's teams on top of it.
//   lists    const may = await mayView('flow', rows, user); rows.filter(r => may(r.id))      never refuse
//   one item await assertViewItem('flow', id, user)                                          403
// A person in no team, an organization without teams and a run without a person (an API key, a background job) are not
// limited here. What a run reaches (platform/scope, platform/runner) never asks this: a flow may use what its caller cannot see. But a run
// on recorded calls, on a data set, on a query of the person's own or on kept versions gives them back in its result: whoever starts one needs View on what it reads,
// and whoever reads the rows of a run that somebody else started needs it too (assertViewRows).
import { prisma } from '../config/database.js';
import { ForbiddenError } from '../utils/errors.js';
import { assertProjectAccess } from './_access.js';
import { flowArea, getConfig, rightsIn, ruleArea, teamsOf, topicArea, type AreaRef, type Area, type Ctx, type Team } from './access.service.js';
import { WORK_AREAS } from './edit-any.js';
import type { AuthUser } from '../middleware/auth.js';

export type Seen = 'rule' | 'flow' | 'topic' | 'dataset' | 'connection';
export type May = (id: string | null | undefined) => boolean;
const NAME: Record<Seen, string> = { rule: 'rule', flow: 'flow', topic: 'product', dataset: 'data set', connection: 'connection' };
/** Data sets are looked at by the people who keep them and by those who train on them. */
export const DATASET_AREAS: Area[] = ['data', 'models'];
/** A data flow reads other systems and fills data sets (as running one, routes/data.routes). */
export const DATA_FLOW_AREAS: Area[] = ['integration', 'data'];
/** The go-live checks of a product are followed by its own people and by those who release. */
export const GO_LIVE_AREAS: Area[] = ['products', 'release'];

type Where = Omit<Ctx, 'workspaceId' | 'projectId'>;
interface Eyes { one(projectId: string, area: Area, ctx?: Where): boolean; any(projectId: string, areas: Area[], ctx?: Where): boolean; teams(projectId: string): Team[]; model(projectId: string): any }
const uniq = <T>(l: T[]) => Array.from(new Set(l.filter(Boolean)));

/** What the teams of a person let them see in these projects, decided in memory; null = nothing here is limited for them. */
async function eyes(projectIds: (string | null | undefined)[], user?: AuthUser | null): Promise<Eyes | null> {
  const ids = uniq(projectIds) as string[]; if (!user?.userId || !ids.length) return null;
  const projects = await prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true, workspaceId: true, visibility: true, kind: true } });
  const orgs = new Map(await Promise.all(uniq(projects.map(p => p.workspaceId)).map(async id => { const cfg = await getConfig(id); return [id, { cfg, teams: await teamsOf(id, user, cfg) }] as const; })));
  if (![...orgs.values()].some(o => o.teams.length)) return null;
  const may = await (await import('../platform/teams.js')).rightsFor(projects as any, user);
  const of = new Map(projects.map(p => [p.id, orgs.get(p.workspaceId)!]));
  const free = (projectId: string) => !of.get(projectId)?.teams.length;
  const one = (projectId: string, area: Area, ctx: Where = {}) => free(projectId) || may.edit(projectId, area, { ...ctx, action: 'view', perm: 'read' });
  // an organization's own areas count as the one they stand for, as in assertEditAny
  const any = (projectId: string, areas: Area[], ctx: Where = {}) => free(projectId)
    || [...areas, ...of.get(projectId)!.cfg.model.areas.filter(a => areas.includes(a.base)).map(a => a.key as Area)].some(a => one(projectId, a, ctx));
  return { one, any, teams: id => of.get(id)?.teams || [], model: id => of.get(id)?.cfg.model };
}

type Asked = { ref: AreaRef; any?: Area[] };
/** The area each item belongs to, as areaOf reads it for one of them. */
async function areasOf(kind: Seen, ids: string[]): Promise<Map<string, Asked>> {
  const where = { id: { in: ids } }; const out = new Map<string, Asked>();
  const products = async (topicIds: (string | null)[]) => new Map((await prisma.topic.findMany({ where: { id: { in: uniq(topicIds) as string[] } }, select: { id: true, product: true } })).map(t => [t.id, t.product]));
  if (kind === 'rule') {
    const rows = await prisma.rule.findMany({ where, select: { id: true, projectId: true, topicId: true, type: true, tags: true, library: true, outputSchema: true } });
    const of = await products(rows.map(r => r.topicId)); for (const r of rows) out.set(r.id, { ref: ruleArea(r, of.get(r.topicId!)) });
  } else if (kind === 'flow') {
    const rows = await prisma.flow.findMany({ where, select: { id: true, projectId: true, topicId: true, kind: true, tags: true } });
    const of = await products(rows.map(r => r.topicId)); for (const f of rows) out.set(f.id, { ref: flowArea(f, of.get(f.topicId!)), any: f.kind === 'DATA' ? DATA_FLOW_AREAS : undefined });
  } else if (kind === 'topic') for (const t of await prisma.topic.findMany({ where, select: { id: true, projectId: true, product: true } })) out.set(t.id, { ref: topicArea(t) });
  else {
    const rows: { id: string; projectId: string }[] = await (prisma[kind] as any).findMany({ where, select: { id: true, projectId: true } });
    for (const d of rows) out.set(d.id, { ref: { area: kind === 'dataset' ? 'data' : 'integration', projectId: d.projectId }, any: kind === 'dataset' ? DATASET_AREAS : undefined });
  }
  return out;
}

type Item = { id: string; projectId: string };
/** Which of these may the person see? A fixed number of queries, however many there are. */
export async function mayView(kind: Seen, items: Item[], user?: AuthUser | null): Promise<May> {
  const see = await eyes(items.map(x => x.projectId), user); if (!see) return () => true;
  const at = await areasOf(kind, uniq(items.map(x => x.id)));
  const yes = new Set([...at].filter(([, { ref: { area, projectId, ...ctx }, any }]) => see.one(projectId!, area, ctx) || (!!any && see.any(projectId!, any))).map(([id]) => id));
  // rows that are recorded decisions are for whoever may read those decisions
  if (kind === 'dataset' && yes.size) for (const id of await (await import('../platform/decision-cases.js')).closedSets([...yes], user!)) yes.delete(id);
  return id => !!id && yes.has(id);
}
/** The rows a list shows this person. */
export async function onlySeen<T extends Item>(kind: Seen, rows: T[], user?: AuthUser | null): Promise<T[]> { const may = await mayView(kind, rows, user); return rows.filter(r => may(r.id)); }

const LOAD = (kind: Seen) => prisma[kind] as any;
/** What a list of these projects leaves out for this person: for a filter inside a query, so that pages and totals stay right. */
export async function hiddenIn(kind: Seen, projectIds: string[], user?: AuthUser | null): Promise<string[]> {
  if (!(await eyes(projectIds, user))) return [];
  const rows: Item[] = await LOAD(kind).findMany({ where: { projectId: { in: projectIds } }, select: { id: true, projectId: true } });
  const may = await mayView(kind, rows, user); return rows.filter(r => !may(r.id)).map(r => r.id);
}
/**
 * Whose runs this person sees: one belongs to what answered it (a rule or a flow) and to the product it decided for (named in its lineage,
 * else the product of the flow), and View on either opens it. `hidden` = the rules, flows and products of these projects they may not view
 * (ids are unique across the three); `products` = those of the organization they may, as a shared flow decides for products of other projects.
 * Two empty lists: nothing is hidden. One rule in four forms: SEEN_RUN in SQL, runsSeen for Prisma, runShown in memory, assertViewRun for one run.
 */
export interface RunEyes { hidden: string[]; products: string[] }
export async function runEyes(projectIds: string[], user?: AuthUser | null): Promise<RunEyes> {
  const hidden = (await Promise.all((['rule', 'flow', 'topic'] as const).map(k => hiddenIn(k, projectIds, user)))).flat(); if (!hidden.length) return { hidden, products: [] };
  const orgs = uniq((await prisma.project.findMany({ where: { id: { in: projectIds } }, select: { workspaceId: true } })).map(p => p.workspaceId));
  const all = (await prisma.project.findMany({ where: { workspaceId: { in: orgs } }, select: { id: true } })).map(p => p.id);
  const topics = await prisma.topic.findMany({ where: { projectId: { in: all } }, select: { id: true, projectId: true } });
  return { hidden, products: (await onlySeen('topic', topics, user)).map(t => t.id) };
}
/** by = the column with the rule or flow that answered, about = the one with the product (either may be NULL); hidden, products = the parameters. */
export const SEEN_RUN = (by: string, about: string, hidden: string, products: string) =>
  `(cardinality(${hidden}::text[]) = 0 OR COALESCE(${about}, '') = ANY(${products}::text[]) OR (${by} IS NOT NULL AND NOT (${by} = ANY(${hidden}::text[]))))`;
export const runShown = (by: string | null | undefined, about: string | null | undefined, eyes: RunEyes) => !eyes.hidden.length || (!!about && eyes.products.includes(about)) || (!!by && !eyes.hidden.includes(by));
/** The same as a filter on executions; {} when nothing is hidden. */
export async function runsSeen(projectIds: string[], user?: AuthUser | null): Promise<Record<string, any>> {
  const { hidden, products } = await runEyes(projectIds, user); if (!hidden.length) return {};
  return { AND: [{ OR: [{ ruleId: { not: null, notIn: hidden } }, { ruleId: null, flowId: { not: null, notIn: hidden } }, { flow: { topicId: { in: products } } }, ...products.map(id => ({ lineage: { path: ['topicId'], equals: id } }))] }] };
}
/** What answers about one run load of the flow or rule behind it: who sees the call through its product may not open those, so never their content. */
export const BY_NAME = { flow: { select: { id: true, slug: true, name: true, projectId: true } }, rule: { select: { id: true, slug: true, name: true, projectId: true } } } as const;
/** One recorded run. */
export async function assertViewRun(e: { ruleId?: string | null; flowId?: string | null; lineage?: unknown }, user?: AuthUser | null) {
  const about = (e.lineage as any)?.topicId || (e.flowId && (await prisma.flow.findUnique({ where: { id: e.flowId }, select: { topicId: true } }))?.topicId);
  if (about && (await mayViewIds('topic', [String(about)], user))(String(about))) return;
  if (e.ruleId) return assertViewItem('rule', e.ruleId, user);
  if (e.flowId) return assertViewItem('flow', e.flowId, user);
  return assertViewItem('topic', String(about || '-'), user);                    // one that names nothing is shown to nobody a team limits
}
/** The same for items a row names by id only (the flow of a job, the target of a run). An item that is gone is shown to nobody a team limits. */
export async function mayViewIds(kind: Seen, ids: (string | null | undefined)[], user?: AuthUser | null): Promise<May> {
  const of = uniq(ids) as string[]; if (!user?.userId || !of.length) return () => true;
  const rows: Item[] = await LOAD(kind).findMany({ where: { id: { in: of } }, select: { id: true, projectId: true } });
  if (!rows.length && await inTeam(user)) return () => false;
  return mayView(kind, rows, user);
}
async function inTeam(user: AuthUser) { const ws = (user as any).tenant?.id; return !!ws && (await teamsOf(ws, user)).length > 0; }

/** One item: refused (403) when none of the person's teams may view it. Whether it exists and its project is open to them is asked by the caller. */
export async function assertViewItem(kind: Seen | 'decision_flow', id: string, user?: AuthUser | null) {
  const k = kind === 'decision_flow' ? 'flow' : kind;
  if (!(await mayViewIds(k, [id], user))(id)) throw new ForbiddenError(`Your team cannot view this ${NAME[k]}`);
}
// ---------------------------------------------------------------- the rows of a run
/** A bulk run, a simulation or a try on a data set, as far as it matters here: who started it and where its rows came from. */
export interface RowsOf { projectId: string; createdBy?: string | null; source?: any }
export const startedBy = (run: { createdBy?: string | null }, user: AuthUser) => !!run.createdBy && [user.email, user.userId].includes(run.createdBy);
/** The item the rows were read from; no id = it is gone. Null: rows that were typed in or uploaded belong to the run alone. */
async function rowsFrom({ projectId, source }: RowsOf): Promise<{ kind: Seen; id?: string | null } | null> {
  const s = source || {}; const kind = s.kind || (s.dataset ? 'dataset' : '');
  if (kind === 'dataset') {
    const kept = s.snapshotId && await prisma.datasetSnapshot.findUnique({ where: { id: String(s.snapshotId) }, select: { datasetId: true } });
    return { kind: 'dataset', id: kept?.datasetId ?? (await (await import('../data/datasets-runtime.js')).findDataset(projectId, String(s.dataset ?? '')).catch(() => null))?.id };
  }
  if (kind === 'executions') return { kind: 'flow', id: (await (await import('../platform/bulk.js')).pastRunsOf(projectId, s).catch(() => null))?.flowId };
  if (kind === 'traffic') return { kind: 'topic', id: s.topicId };
  if (kind === 'sql') return { kind: 'connection', id: (await prisma.connection.findFirst({ where: { projectId, slug: String(s.connection ?? '') }, select: { id: true } }))?.id };
  return null;
}
/** A run on a query the person wrote gives them the rows of the connection it asks: View on it, before anything is read. One that is not there is reported by whoever reads it. */
export async function assertViewQuery(projectId: string, source: any, user?: AuthUser | null) {
  if (source?.kind !== 'sql') return;
  const from = await rowsFrom({ projectId, source }); if (from?.id) await assertViewItem('connection', from.id, user);
}
/** What keeps the person from the rows of this run, null = nothing does. Who started a run reads its rows; the others need View on their source. */
async function rowsClosed(run: RowsOf, user?: AuthUser | null): Promise<Seen | null> {
  if (!user || startedBy(run, user) || !(await isLimited(run.projectId, user))) return null;
  const from = await rowsFrom(run); return !from || (from.id && (await mayViewIds(from.kind, [from.id], user))(from.id)) ? null : from.kind;
}
export const mayViewRows = async (run: RowsOf, user?: AuthUser | null): Promise<boolean> => !(await rowsClosed(run, user));
/** For every answer that holds rows of a run. Its figures (totals, outcomes, rates) stay open to whoever may view what it ran. */
export async function assertViewRows(run: RowsOf, user?: AuthUser | null) {
  const kind = await rowsClosed(run, user); if (kind) throw new ForbiddenError(`Your team cannot view the rows of this run: they come from a ${NAME[kind]} it may not see`);
}

/** May the person see one of these areas of a project (null, undefined = no product)? */
export async function maySeeAny(projectId: string, user: AuthUser | null | undefined, areas: Area[], ctx: Where = {}): Promise<boolean> { const see = await eyes([projectId], user); return !see || see.any(projectId, areas, ctx); }
/** Does a team limit what this person sees here? People in no team, and everybody where there are no teams, see all of it. */
export const isLimited = async (projectId: string, user?: AuthUser | null): Promise<boolean> => !!(await eyes([projectId], user));
/** The project role, then View in at least one of the areas: for what two areas share. */
export async function assertViewAny(idOrSlug: string, user: AuthUser, areas: Area[], ctx: Where = {}) {
  const p = await assertProjectAccess(idOrSlug, user);
  if (!(await maySeeAny(p.id, user, areas, ctx))) throw new ForbiddenError(`Your team cannot view ${areas.map(a => a.replace('_', ' ')).join(' or ')} in this project`);
  return p;
}
/** The products of a project by name, for the settings table: a team limited to some of them sees those. Who asks for live values reads them there too. */
export async function mayViewProducts(projectId: string, user?: AuthUser | null): Promise<(product: string) => boolean> { const see = await eyes([projectId], user); return product => !see || see.any(projectId, ['products', 'live_params'], { product }); }
/** Who may follow a product on its way to live: whoever may view it, and the people who release. */
export async function mayFollow(rows: Item[], user?: AuthUser | null): Promise<May> {
  const may = await mayView('topic', rows, user); const release = new Set(await projectsSeen(uniq(rows.map(r => r.projectId)), user, ['release']));
  const at = new Map(rows.map(r => [r.id, r.projectId])); return id => may(id) || (!!id && release.has(at.get(id)!));
}
/** The projects of a list in which the person may see one of the areas. */
export async function projectsSeen(projectIds: string[], user: AuthUser | null | undefined, areas: Area[]): Promise<string[]> { const see = await eyes(projectIds, user); return see ? projectIds.filter(id => see.any(id, areas)) : projectIds; }

// ---------------------------------------------------------------- names for the pickers
/**
 * May the person choose an item of this kind by its name, also when they may not open it? Whoever edits in a work area or keeps the
 * data: a flow names a connection, a product a shared rule. Release people see the name of everything that goes live.
 * The teams of the person decide, not their role in the project: the item is often in another one (the integration project).
 */
export async function mayPick(kind: Seen, projectId: string, user: AuthUser): Promise<boolean> {
  const see = await eyes([projectId], user); if (!see) return true;
  const work = [...WORK_AREAS, 'data' as Area]; const own = (areas: Area[]) => [...areas, ...see.model(projectId).areas.filter((a: any) => areas.includes(a.base)).map((a: any) => a.key)];
  const goesLive = kind === 'rule' || kind === 'flow' || kind === 'topic';
  return see.teams(projectId).some(t => own(work).some(a => rightsIn(t, a).includes('edit')) || (goesLive && rightsIn(t, 'release').length > 0));
}
export interface PickRow { id: string; name: string; slug: string | null; type: string | null; status: string | null; projectId: string; canView: boolean; version?: number | null; reviewState?: string | null; topicId?: string | null; product?: string | null; inputSchema?: unknown }
/** The names-only form of a list (?names=1): everything the person may choose, with nothing of what is inside it. `canView` = they may open it. */
export async function namesOnly(kind: Seen, projectId: string, rows: any[], user: AuthUser): Promise<PickRow[]> {
  const [may, all] = [await mayView(kind, rows, user), await mayPick(kind, projectId, user)];
  return rows.filter(r => all || may(r.id)).map(r => ({
    id: r.id, name: r.name, slug: r.slug ?? null, type: r.kind ?? r.type ?? r.format ?? null, status: r.status ? String(r.status).toLowerCase() : null, projectId: r.projectId, canView: may(r.id),
    ...(kind === 'rule' || kind === 'flow' ? { version: r.version ?? null, reviewState: r.reviewState ?? null, topicId: r.topicId ?? null, inputSchema: r.inputSchema ?? null } : {}),   // a release asks what is approved, a caller fills in what it takes
    ...(kind === 'topic' ? { product: r.product ?? null } : {}),
  })).map(r => ({ ...r, type: r.type && String(r.type).toLowerCase() }));
}
export const wantsNames = (q: any) => ['1', 'true'].includes(String(q?.names ?? ''));
