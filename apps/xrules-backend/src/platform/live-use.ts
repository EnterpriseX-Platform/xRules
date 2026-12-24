// What a live product needs while it answers callers, beyond the content that is kept in its approved copy (product-live.ts): the rules
// and flows its approved steps call by name, however deep and in whichever project of the organization, and the live settings they read.
// Those are read when a call comes in, so taking one away would stop the product at once: the person is told which product needs it.
// Without approval there is nothing to protect: every edit is live at once, and nothing here refuses anything.
import { prisma } from '../config/database.js';
import { AppError } from '../utils/errors.js';
import { asApproved, keepLive, keptOf } from './product-live.js';
import { contentOf } from '../services/live-version.js';
import { resolveRef } from './scope.js';
import { runnable } from './served.js';
import { sendsWhat } from './reach-out.js';

type Kind = 'rule' | 'flow';
export type Ref = { kind: Kind; ref: string };
/** An approved rule or flow as it runs for a product: its content, and the project its names are looked up from. */
export type Body = { kind: Kind; id: string; name: string; type: string; projectId: string; content: any; vars?: any; /** in a test run: all that is tested of it, and whether its published copy ran */ whole?: any; called?: true; topicId?: string | null; /** of a flow: its product, whose rules a script that it runs may call */ home?: string | null };
type Product = { id: string; projectId: string; label: string; where: string; removed: boolean };
type Call = Ref & { product: Product; by: string; from: string; target: { id: string; projectId: string; slug: string } };

const required = async (projectId: string) => (await import('../services/governance.service.js')).reviewRequired(projectId);
const quote = (s: any) => `"${s}"`;

// ---------------------------------------------------------------- what a rule or a flow calls
/** A script without its comments. */
export const uncommented = (source: string) => source.replace(/(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\.|[^\\`])*`|(?<!\\)\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => (m[0] === '/' ? ' ' : m));
/** The names a script gives to DR.solve, and whether that is all of them. One it works out (from a variable, a map) is not in the call: then every
 *  text in the script may be it, and so may a name that stands nowhere (put together, or sent with the request). A call in a comment is none. */
function solved(source: string, vars: any): { names: string[]; sure: boolean } {
  const code = uncommented(source);
  const plain = [...code.matchAll(/\bDR\s*\.\s*solve\s*\(\s*(["'`])([\w\-/]+)\1\s*[,)]/g)].map(m => m[2]);
  const uses = (code.match(/\bsolve\b/g) || []).length; if (uses <= plain.length) return { names: plain, sure: true };
  const texts = [...code.matchAll(/["'`]([\w\-/]+)["'`]/g), ...JSON.stringify(vars ?? null).matchAll(/"([\w\-/]+)"/g)].map(m => m[1]);
  return { names: [...plain, ...texts], sure: false };
}
/** Every step of services/flow-runtime.service.ts that runs a rule or a flow by name. */
function inGraph(graph: any): Ref[] {
  const out: Ref[] = []; const add = (kind: Kind, ref: any) => { if (ref) out.push({ kind, ref: String(ref) }); };
  for (const n of graph?.nodes ?? []) {
    const d = n?.data || {}; const type = String(n?.type || d.kind || '').toLowerCase();
    if (type === 'foreach') { if (d.flow) add('flow', d.flow); else add('rule', d.rule); continue; }
    add('rule', d.ruleSlug || d.rule); add('flow', d.flow || d.flowSlug);
    if (type === 'rulecall' && !d.ruleSlug && !d.rule) add('rule', d.slug);
    if (type === 'decisionengine' && ['rules', 'scorecard'].includes(d.mode)) for (const r of d.rules || []) add('rule', r);
  }
  return out;
}
export const graphOf = (b: Body): any => (b.kind === 'flow' ? b.content : b.type === 'RULE_FLOW' ? b.content?.graph || b.content : null);
export function callsIn(b: Body): Ref[] {
  const graph = graphOf(b); if (graph) return inGraph(graph);
  return b.type === 'SCRIPT' ? [...new Set(solved(String(b.content?.source ?? ''), b.vars).names)].map(ref => ({ kind: 'rule' as const, ref })) : [];
}
/** Does callsIn give every rule it calls? Not where a script works the name out: then any rule may be called. */
export const callsKnown = (b: Body): boolean => !!graphOf(b) || b.type !== 'SCRIPT' || solved(String(b.content?.source ?? ''), b.vars).sure;
/** The products a step graph decides with, a For each that runs one for every item too; null = one that only the request names (a gateway). */
export const productsIn = (graph: any): (string | null)[] => (graph?.nodes ?? []).flatMap((n: any) => {
  const d = n?.data || {}, type = String(n?.type || d.kind || '').toLowerCase(); if (type === 'routeproduct' || (type === 'condition' && (d.branches || []).some((x: any) => x?.product))) return [null];
  if (type === 'foreach') return !d.flow && !d.rule && d.topicId ? [String(d.topicId)] : [];
  return type === 'topiccall' || (type === 'decisionengine' && !['rules', 'scorecard'].includes(d.mode)) ? [d.topicId || d.topic ? String(d.topicId || d.topic) : null] : []; });

/** Does one of these write to another system or send something when it runs? A rule can be a flow of its own, or record the offers it made. */
export const writesOrSends = (bodies: Body[]) => bodies.some(b => (b.type === 'NEXT_BEST_OFFER' ? b.content?.record !== false : (graphOf(b)?.nodes ?? []).some((n: any) => !!sendsWhat(n))));

// ---------------------------------------------------------------- what a test run of a product runs
const ofRule = (r: any): Body => ({ kind: 'rule', id: r.id, name: r.name, type: String(r.type), projectId: r.projectId, topicId: r.topicId ?? null, content: r.definition, vars: r.ruleVariables, whole: contentOf(r) });
const ofFlow = (f: any): Body => ({ kind: 'flow', id: f.id, name: f.name, type: 'FLOW', projectId: f.projectId, home: f.topicId ?? null, content: f.graph, whole: f.graph });
type Runs = { bodies: Body[]; steps: Set<Body>; sure: boolean; /** the products that run, with the rules and flows each of them runs */ products: { topic: any; items: string[] }[]; /** the names that are called and that nothing has: project|kind|name */ missing: string[]; /** who calls whom: the rules and flows (bodyKey) that each of them calls */ calls: Map<string, Set<string>> };
export const bodyKey = (b: Body) => `${b.kind}:${b.id}${b.called ? '|called' : ''}`;
/** What a test run of one rule or flow by itself runs. */
export async function itemRuns(kind: Kind, id: string, into?: (b: Body) => boolean): Promise<Runs> {
  const x: any = await (kind === 'rule' ? prisma.rule.findUnique({ where: { id } }) : prisma.flow.findUnique({ where: { id } }));
  return x ? draftRuns({ topicId: x.topicId ?? null, items: [(kind === 'rule' ? ofRule : ofFlow)(x)] }, into) : { bodies: [], steps: new Set(), sure: true, products: [], missing: [], calls: new Map() };
}
/** What the working copy of a product runs: its steps and flows, and what those call, however deep. Names are looked up as the run does it, from the
 *  project of the caller; a called rule runs its working copy, a called flow its published graph. sure = every call could be worked out; if not, any
 *  rule of the product may be called, so all of them are given. steps: what the product runs itself. into: whose calls are followed (all).
 *  Given some rules and flows of a product (or of none), the same for a run of those alone. as: a product as something else than its working copy; one
 *  with a `copy` (the mark of its content) runs the steps of that approved copy. */
export async function draftRuns(of: string | { topicId: string | null; items: Body[] }, into: (b: Body) => boolean = () => true, as?: (topic: any) => Promise<any>): Promise<Runs> {
  const bodies: Body[] = [], queue: Body[] = [], seen = new Set<string>(), found = new Map<string, Promise<any>>(), products: Runs['products'] = [], missing = new Set<string>(), calls: Runs['calls'] = new Map(); let sure = true;
  const add = (b: Body, how = '') => { const key = `${b.kind}:${b.id}${how}`; if (!seen.has(key)) { seen.add(key); bodies.push(b); queue.push(b); } };
  const call = (by: Body, b: Body) => { const k = bodyKey(by); let l = calls.get(k); if (!l) calls.set(k, l = new Set()); l.add(bodyKey(b)); }; let idle: Body[] = [], given = false;
  const product = async (id: string) => {
    if (seen.has(`topic:${id}`)) return; seen.add(`topic:${id}`); const row = await prisma.topic.findFirst({ where: { id, deletedAt: null } }); if (!row) return;
    const t: any = as ? await as(row) : row, kept = t.copy === undefined ? null : keptOf(t); const here = { topicId: id, projectId: t.projectId, status: { not: 'ARCHIVED' as any } };
    // an approved step runs until the product is approved without it, one that was moved in waits for that
    const where = kept ? { OR: [here, { id: { in: kept.items.map(x => x.id) }, projectId: t.projectId }] } : here, held = (x: { id: string }) => !!kept && kept.held.includes(x.id) && !kept.items.some(y => y.id === x.id);
    const [rules, flows] = (await Promise.all([prisma.rule.findMany({ where }), prisma.flow.findMany({ where })])).map((l: any[]) => l.filter(x => !held(x))) as [any[], any[]]; const inStep = runnable(t);
    for (const r of rules) if (inStep(r.id)) add(ofRule(r)); if (id === of) idle = rules.filter(r => !inStep(r.id)).map(ofRule);
    for (const f of flows) add(ofFlow(f)); products.push({ topic: t, items: [...rules.filter(r => inStep(r.id)), ...flows].map(x => x.id) });
  };
  if (typeof of === 'string') await product(of); else { of.items.forEach(b => add(b)); if (of.topicId) idle = (await prisma.rule.findMany({ where: { topicId: of.topicId, status: { not: 'ARCHIVED' as any } } })).map(ofRule); }
  const steps = new Set(bodies);
  for (let b = queue.shift(); b; b = queue.shift()) {
    if (!into(b)) continue; const graph = graphOf(b); let known = true;
    for (const id of graph ? productsIn(graph) : []) if (id) await product(id); else known = false;
    if (b.type === 'SCRIPT' && !solved(String(b.content?.source ?? ''), b.vars).sure) known = false;
    if (!known) { sure = false; idle.forEach(r => call(b, r)); if (!given) { given = true; idle.forEach(r => add(r)); } }
    for (const { kind, ref } of callsIn(b)) {
      const key = `${b.projectId}|${kind}|${ref}`; let get = found.get(key); if (!get) found.set(key, get = resolveRef<any>(kind, b.projectId, ref).catch(() => null)); const x = await get; if (!x || (kind === 'rule' && String(x.status) === 'ARCHIVED')) { missing.add(key); continue; }   // nothing by that name, or archived: the run fails there
      if (kind === 'rule') { const r = ofRule(x); call(b, r); add(r); continue; }
      call(b, { ...ofFlow(x), called: true }); if (seen.has(`flow:${x.id}|called`)) continue; const v = await prisma.flowVersion.findFirst({ where: { flowId: x.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { graph: true } });
      if (v) add({ ...ofFlow({ ...x, graph: v.graph }), called: true }, '|called');
    }
  }
  return { bodies, steps, sure, products, missing: [...missing], calls };
}

// ---------------------------------------------------------------- what runs for the live products
/** The approved version of a rule or flow (the pinned one, else the newest); null = nobody approved one. */
async function approvedBody(kind: Kind, id: string, version?: number): Promise<Body | null> {
  const which = { status: 'PUBLISHED' as any, ...(version !== undefined && { version }) }, orderBy = { version: 'desc' as const };
  if (kind === 'rule') {
    const [r, v] = await Promise.all([prisma.rule.findUnique({ where: { id }, select: { id: true, name: true, type: true, projectId: true } }), prisma.ruleVersion.findFirst({ where: { ruleId: id, ...which }, orderBy })]);
    return r && v && { kind, id, name: r.name, type: String(r.type), projectId: r.projectId, content: v.definition, vars: v.ruleVariables };
  }
  const [f, v] = await Promise.all([prisma.flow.findUnique({ where: { id }, select: { id: true, name: true, projectId: true } }), prisma.flowVersion.findFirst({ where: { flowId: id, ...which }, orderBy })]);
  return f && v && { kind, id, name: f.name, type: 'FLOW', projectId: f.projectId, content: v.graph };
}
/** The releases that answer callers in a project: pinned in an environment (also for a share of the calls) or by an operation of an API. */
export async function liveReleases(projectId: string): Promise<{ id: string; name: string; manifest: any }[]> {
  const [envs, ops] = await Promise.all([prisma.environment.findMany({ where: { projectId }, select: { releaseId: true, overrides: true } }), prisma.apiOperation.findMany({ where: { releaseId: { not: null } }, select: { releaseId: true } })]);
  const units = envs.flatMap(e => Object.values<any>((e.overrides as any)?.units || {})); const ids = [...new Set([...envs, ...ops, ...units, ...units.map(u => u?.canary)].map(x => x?.releaseId).filter(Boolean))] as string[];
  return ids.length ? prisma.release.findMany({ where: { projectId, id: { in: ids } }, select: { id: true, name: true, manifest: true } }) : [];
}
const holds = (release: { manifest: any }, topicId: string) => (release.manifest?.content?.topics || []).some((t: any) => t.id === topicId);
const rulesIn = (release: { manifest: any }, topicId: string) => (release.manifest.content.rules || []).filter((x: any) => !x.topic || x.topic === topicId);
const itemsOf = (t: any) => { const kept = keptOf(t); return kept ? kept.items.filter(x => x.kind === 'flow' || runnable(asApproved(t, kept))(x.id)) : []; };
const nameOf = (t: any): string => { const x = keptOf(t) || t; return x.product || x.name; };

/** What answers for one product now: its approved steps, what the live releases hold of it, and a running challenger. */
async function startsOf(t: any, releases: { manifest: any }[]): Promise<Body[]> {
  const items = itemsOf(t); const out: (Body | null)[] = await Promise.all(items.map(x => approvedBody(x.kind, x.id, x.pin)));
  const rows = items.length ? await prisma.rule.findMany({ where: { id: { in: items.map(x => x.id) } }, select: { id: true, slug: true, type: true } }) : []; const flows = items.length ? await prisma.flow.findMany({ where: { id: { in: items.map(x => x.id) } }, select: { id: true, slug: true } }) : [];
  const held = (kind: Kind, x: any, id: string, type?: any): Body => ({ kind, id, name: String(x.name || x.key || id), type: String(x.type || type || ''), projectId: t.projectId, content: kind === 'rule' ? x.definition : x.graph, vars: x.ruleVariables });
  for (const r of releases) {
    const c = r.manifest?.content; const parts = r.manifest?.bundle?.parts;
    if (holds(r as any, t.id)) out.push(...rulesIn(r, t.id).map((x: any) => held('rule', x, x.id)), ...(c.flows || []).map((x: any) => held('flow', x, x.id)));
    // a release of the whole project names its rules and flows by key
    else if (parts) { for (const x of parts.rules || []) { const row = rows.find(y => y.slug === x.key); if (row) out.push(held('rule', x, row.id, row.type)); } for (const x of parts.flows || []) { const row = flows.find(y => y.slug === x.key); if (row) out.push(held('flow', x, row.id)); } }
  }
  for (const e of await prisma.experiment.findMany({ where: { topicId: t.id, status: 'RUNNING', deletedAt: null }, select: { changes: true } })) for (const [id, c] of Object.entries<any>((e.changes as any) || {})) {
    const row = rows.find(y => y.id === id); if (row && c?.challenger) out.push(held('rule', { name: `${c.name || id} (challenger)`, definition: c.challenger }, id, row.type)); }
  return out.filter((b): b is Body => !!b);
}

/** The products in the trash that can still be brought back (services/trash.service.ts keeps them for 90 days). */
export async function inTrash(projectIds: string[]): Promise<any[]> {
  const { KEEP_DAYS } = await import('../services/trash.service.js');
  const ids = (await prisma.deletedItem.findMany({ where: { kind: 'topic', projectId: { in: projectIds }, restoredAt: null, deletedAt: { gte: new Date(Date.now() - KEEP_DAYS * 864e5) } }, select: { itemId: true } })).map(d => d.itemId);
  return ids.length ? prisma.topic.findMany({ where: { id: { in: ids }, deletedAt: { not: null } } }) : [];
}

/** Everything the live products of the organization run and call. removed: with the products that can come back from the trash. */
async function inUse(projectId: string, o: { removed?: boolean } = {}): Promise<{ calls: Call[]; runs: { product: Product; body: Body }[] }> {
  const workspaceId = (await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }))?.workspaceId; const calls: Call[] = [], runs: { product: Product; body: Body }[] = []; if (!workspaceId) return { calls, runs };
  const projects = await prisma.project.findMany({ where: { workspaceId, deletedAt: null }, select: { id: true, name: true } }); const ids = projects.map(p => p.id);
  const read = () => prisma.topic.findMany({ where: { projectId: { in: ids }, deletedAt: null } });
  let topics: any[] = await read(); const fresh = topics.filter(t => !keptOf(t));
  for (const t of fresh) await keepLive(t.projectId, t.id);                    // a live product nobody called yet has no copy: it gets one, a product that is not live does not
  if (fresh.length) topics = await read();
  if (o.removed) topics.push(...await inTrash(ids));

  // the same names and versions come back for many products: each is read once
  const once = <T>(m: Map<string, Promise<T>>, key: string, get: () => Promise<T>) => { let v = m.get(key); if (!v) m.set(key, v = get()); return v; };
  const found = new Map<string, Promise<any>>(), bodies = new Map<string, Promise<Body | null>>(), releases = new Map<string, Promise<any[]>>();
  for (const t of topics) {
    if (!keptOf(t)) continue;
    const product: Product = { id: t.id, projectId: t.projectId, label: nameOf(t), where: t.projectId === projectId ? '' : ` (project ${projects.find(p => p.id === t.projectId)?.name})`, removed: !!t.deletedAt };
    const live = await once(releases, t.projectId, () => liveReleases(t.projectId));
    const queue = await startsOf(t, live); const seen = new Set<string>();
    const call = async (by: string, from: string, r: Ref) => {
      const target = await once(found, `${from}|${r.kind}|${r.ref}`, () => resolveRef<any>(r.kind, from, r.ref).catch(() => null)); if (!target) return;   // nothing by that name: it does not run today either
      calls.push({ ...r, product, by, from, target: { id: target.id, projectId: target.projectId, slug: target.slug } });
      const key = `${r.kind}:${target.id}`; if (seen.has(key)) return; seen.add(key);
      const body = await once(bodies, key, () => approvedBody(r.kind, target.id)); if (body) queue.push(body);
    };
    // the rules around the decision belong to the gateway step, not to a step of the product
    const g = t.settings?.gateway; if (g?.enabled && itemsOf(t).length) for (const ref of [...(g.before || []), ...(g.after || [])]) await call('', t.projectId, { kind: 'rule', ref: String(ref) });
    for (let body = queue.shift(); body; body = queue.shift()) { runs.push({ product, body }); for (const r of callsIn(body)) await call(body.name, body.projectId, r); }
  }
  return { calls, runs };
}

// ---------------------------------------------------------------- refusals
const caller = (by: string) => (by ? `${quote(by)} calls it` : 'the decision gateway calls it');
/** Each product once, with what calls it there. */
function needs(calls: Call[], say = ''): string {
  const by = new Map<string, Call>(); for (const c of calls) if (!by.has(c.product.id)) by.set(c.product.id, c);
  return [...by.values()].map(c => (c.product.removed ? `${c.product.label}${c.product.where} is in Deleted items and needs it when it comes back (${caller(c.by)}${say})` : `${c.product.label}${c.product.where} answers callers with it (${caller(c.by)}${say})`)).join('; ');
}
/** A rule or flow that a live product calls is not deleted or archived under it. */
export async function assertNotCalled(projectId: string, kind: Kind, id: string, does: 'delete' | 'archive') {
  if (!(await required(projectId)) || !(await approvedBody(kind, id))) return;   // what nobody approved answers nobody
  const { calls } = await inUse(projectId, { removed: does === 'delete' }); const hit = calls.filter(c => c.kind === kind && c.target.id === id); if (!hit.length) return;
  const row = await (kind === 'rule' ? prisma.rule.findUnique({ where: { id }, select: { name: true } }) : prisma.flow.findUnique({ where: { id }, select: { name: true } }));
  throw new AppError('IN_USE', `${quote(row?.name ?? id)} cannot be ${does}d: ${needs(hit)}. Take the call out and have that approved, then ${does} it`, 409);
}

const keyOf = (ref: string) => (ref.includes('/') ? ref.split('/', 2)[1] : ref);
/** Calls by this name that find another rule or flow today, and would find the one that gets the name in this project, or two. */
const takenBy = (calls: Call[], kind: Kind, projectId: string, id: string | null, name: string) => calls.filter(c => c.kind === kind && keyOf(c.ref) === name && c.target.id !== id
  && (c.ref.includes('/') ? c.target.projectId === projectId : c.from === projectId || c.target.projectId !== c.from));
/** The names (slug or short name) another rule or flow of the organization has: only those can be called already. */
async function elsewhere(kind: Kind, projectId: string, names: string[], id: string | null): Promise<string[]> {
  if (!names.length) return []; const workspaceId = (await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }))?.workspaceId; if (!workspaceId) return [];
  const where = { project: { workspaceId }, OR: [{ slug: { in: names } }, { alias: { in: names } }], ...(id && { id: { not: id } }) }, select = { slug: true, alias: true } as const;
  const rows = kind === 'rule' ? await prisma.rule.findMany({ where, select }) : await prisma.flow.findMany({ where, select });
  return names.filter(n => rows.some(r => r.slug === n || r.alias === n));
}
/** Of the names a new rule or flow of this project would get, those a live product calls another one by, with the reason in words. */
export async function namesInUse(projectId: string, kind: Kind, names: string[]): Promise<{ name: string; why: string }[]> {
  if (!names.length || !(await required(projectId))) return [];
  const known = await elsewhere(kind, projectId, names, null); if (!known.length) return [];
  const { calls } = await inUse(projectId);
  return known.flatMap(name => { const hit = takenBy(calls, kind, projectId, null, name); return hit.length ? [{ name, why: needs(hit, ' by this name') }] : []; });
}
export const nameInUse = async (projectId: string, kind: Kind, name: string) => (await namesInUse(projectId, kind, [name])).length > 0;

/** A rule gets another short name: a live product that calls it by the old one would no longer find it, and the new one must not catch the calls to another rule. */
export async function assertAliasFree(rule: { id: string; projectId: string; name: string; slug: string; alias: string | null }, next: string) {
  const was = rule.alias; if (was === next || !(await required(rule.projectId))) return;
  const lost = !!was && was !== rule.slug && !!(await approvedBody('rule', rule.id)); const other = next !== rule.slug && (await elsewhere('rule', rule.projectId, [next], rule.id)).length > 0; if (!lost && !other) return;
  const { calls } = await inUse(rule.projectId);
  const mine = lost ? calls.filter(c => c.kind === 'rule' && c.target.id === rule.id && keyOf(c.ref) === was) : [];
  if (mine.length) throw new AppError('IN_USE', `The short name ${quote(was)} stays: ${needs(mine, ' by this name')}. Have it call ${quote(rule.slug)} instead and have that approved, then change the name`, 409);
  const theirs = other ? takenBy(calls, 'rule', rule.projectId, rule.id, next) : [];
  if (theirs.length) throw new AppError('IN_USE', `${quote(next)} is the name of another rule: ${needs(theirs, ' by this name')}, and would find this one instead. Pick another name`, 409);
}

/** Live settings that get another name or are removed. The name a live product reads is in its approved rules, and the value of a live setting is
 *  read when a call comes in; the value of any other one was kept with the approval, so that one may change its name or go. */
export async function assertSettingNames(projectId: string, settings: { name: string; tunable: boolean }[], does: 'rename' | 'remove' = 'rename') {
  const mine = settings.filter(s => s.tunable); if (!mine.length || !(await required(projectId))) return;
  const all = [...new Set((await prisma.productSetting.findMany({ where: { projectId, deletedAt: null }, select: { name: true } })).map(s => s.name.toLowerCase()))].sort((a, b) => b.length - a.length);
  const { runs } = await inUse(projectId); const { OF_THIS } = await import('./product-settings.js');
  // the longest names first, as the run fills them in: "score" is not read in "min score of this product"
  const reads = (b: Body) => { let t = JSON.stringify(b.content ?? null).toLowerCase(); const out = new Set<string>(); for (const n of all) { const k = `${JSON.stringify(n).slice(1, -1)}${OF_THIS}`; if (t.includes(k)) { out.add(n); t = t.split(k).join('\n'); } } return out; };
  const here = runs.filter(r => r.body.projectId === projectId).map(r => ({ ...r, names: reads(r.body) }));
  for (const s of mine) { const hit = here.find(r => r.names.has(s.name.toLowerCase())); if (!hit) continue;
    throw new AppError('LIVE_SETTING', `${quote(s.name)} is a live setting that ${hit.product.label}${hit.product.where} reads (in ${quote(hit.body.name)}) while it answers callers, so ${does === 'remove' ? 'it' : 'its name'} stays. ${hit.product.projectId === projectId ? 'Take the live mark off first, or have' : 'Have'} the rule approved without it, then ${does} it`, 409); }
}

/** A product that answers callers is not removed: every call would be refused from that moment. */
export async function assertProductNotLive(t: { id: string; projectId: string }) {
  if (!(await required(t.projectId))) return;
  await keepLive(t.projectId, t.id); const row: any = await prisma.topic.findUnique({ where: { id: t.id } });
  if (itemsOf(row).length) throw new AppError('IN_USE', `${nameOf(row)} answers callers, so it is not removed: take every rule and flow out of it and have that approved, then remove it`, 409);
  const r = (await liveReleases(t.projectId)).find(x => holds(x, t.id) && (rulesIn(x, t.id).length || x.manifest.content.flows?.length));
  if (r) throw new AppError('IN_USE', `Release ${r.name} is live and answers for ${nameOf(row)}: put a release of it without rules and flows live first, then remove the product`, 409);
}
