// The way of one product from its data to live: for each step what is done, what is missing and who it waits for;
// what is approved and not in a release, the release that holds it, and what each environment runs.
// The product page (step bar, header, Go live) and the home feed read the same answer.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';
import { currentEnvironment } from '../modules/index.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { areaOf, can, decide, getConfig, needsSignOff, type Action, type Area, type Ctx } from '../services/access.service.js';
import { assertProjectReleaser, assertReleaser, assertStageOpen, gateOf, isNamed, withGates, type Stage } from './promotion.js';
import { assertReadsAsAsked, keptOf, namesNotHeld, productChanged } from './product-live.js';
import type { rightsFor } from './teams.js';
import { assertViewItem, mayFollow, maySeeAny } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';

export const STEPS = ['data', 'reasons', 'steps', 'rules', 'cases', 'approval', 'golive'] as const;
export type StepId = typeof STEPS[number];
export interface Step { done: boolean; missing: string[]; waitingOn: string }
export interface Next { kind: 'approval' | 'gate' | 'release' | 'approve_release' | 'promote'; label: string; href: string | null; allowed: boolean; waitingOn: string; /** nothing waits for it: callers have what is approved */ optional?: boolean }

const list = (names: string[], max = 3) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));
const are = (n: number) => (n === 1 ? 'is' : 'are');
const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v ?? null);
const hash = (v: any) => crypto.createHash('sha1').update(JSON.stringify(sorted(v))).digest('hex');

// ---------------------------------------------------------------------------------------------- what is approved
interface Item { id: string; kind: 'rule' | 'flow'; name: string; slug: string; type: string; status: string; reviewState: string | null; topicId: string | null; projectId: string; version: number; approved: { version: number; at?: Date; mark?: string; asIs: boolean } | null }
const LIGHT = { id: true, name: true, slug: true, status: true, reviewState: true, topicId: true, projectId: true, version: true, createdAt: true } as const;

/** The rules and flows in use, each with the number of its last approved version; the content stays in the database (see mark). */
async function itemsOf(where: { topicId?: string; projectId?: { in: string[] } }): Promise<Item[]> {
  const live = { ...where, status: { not: 'ARCHIVED' as any } };
  const [rules, flows] = await Promise.all([prisma.rule.findMany({ where: live, orderBy: { createdAt: 'asc' }, select: { ...LIGHT, type: true } }), prisma.flow.findMany({ where: live, orderBy: { createdAt: 'asc' }, select: LIGHT })]);
  const [rv, fv] = await Promise.all([
    rules.length ? prisma.ruleVersion.findMany({ where: { ruleId: { in: rules.map(r => r.id) }, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, distinct: ['ruleId'], select: { ruleId: true, version: true, createdAt: true } }) : [],
    flows.length ? prisma.flowVersion.findMany({ where: { flowId: { in: flows.map(f => f.id) }, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, distinct: ['flowId'], select: { flowId: true, version: true, createdAt: true } }) : [],
  ]);
  const last = new Map<string, { version: number; at: Date }>(); for (const [id, v] of [...rv.map(v => [v.ruleId, { version: v.version, at: v.createdAt }] as const), ...fv.map(v => [v.flowId, { version: v.version, at: v.createdAt }] as const)]) if (!last.has(id)) last.set(id, v);   // the first of each is the highest
  const row = (x: any, kind: 'rule' | 'flow'): Item => ({ id: x.id, kind, name: x.name, slug: x.slug, type: String(x.type || 'FLOW').toUpperCase(), status: String(x.status).toUpperCase(), reviewState: x.reviewState ?? null, topicId: x.topicId ?? null, projectId: x.projectId, version: x.version,
    approved: last.has(x.id) ? { ...last.get(x.id)!, asIs: false } : null });
  return [...rules.map(r => row(r, 'rule')), ...flows.map(f => row(f, 'flow'))];
}
// the content of an approved version never changes: its mark is worked out once
const marks = new Map<string, string>();
/** Marks for items that are compared with the release of one unit, which keeps contents and no version numbers. */
async function mark(items: Item[]) {
  const key = (i: Item) => `${i.id}:${i.approved!.version}`; const todo = items.filter(i => i.approved && !i.approved.mark);
  for (const i of todo) if (!i.approved!.asIs && marks.has(key(i))) i.approved!.mark = marks.get(key(i));
  const of = (kind: Item['kind'], asIs: boolean) => todo.filter(i => i.kind === kind && i.approved!.asIs === asIs && !i.approved!.mark);
  const set = (list: Item[], id: string, content: any, version?: number) => { const i = list.find(x => x.id === id && (version === undefined || x.approved!.version === version)); if (i) { i.approved!.mark = hash(content); if (version !== undefined) { if (marks.size > 5000) marks.clear(); marks.set(key(i), i.approved!.mark); } } };
  const [r, f, ra, fa] = [of('rule', false), of('flow', false), of('rule', true), of('flow', true)];
  await Promise.all([
    r.length && prisma.ruleVersion.findMany({ where: { OR: r.map(i => ({ ruleId: i.id, version: i.approved!.version })) }, select: { ruleId: true, version: true, definition: true } }).then(xs => xs.forEach(x => set(r, x.ruleId, x.definition ?? {}, x.version))),
    f.length && prisma.flowVersion.findMany({ where: { OR: f.map(i => ({ flowId: i.id, version: i.approved!.version })) }, select: { flowId: true, version: true, graph: true } }).then(xs => xs.forEach(x => set(f, x.flowId, x.graph, x.version))),
    ra.length && prisma.rule.findMany({ where: { id: { in: ra.map(i => i.id) } }, select: { id: true, definition: true } }).then(xs => xs.forEach(x => set(ra, x.id, x.definition ?? {}))),
    fa.length && prisma.flow.findMany({ where: { id: { in: fa.map(i => i.id) } }, select: { id: true, graph: true } }).then(xs => xs.forEach(x => set(fa, x.id, x.graph))),
  ]);
}

// ---------------------------------------------------------------------------------------------- what a release holds
interface Contents { unit: string | null; rules: Map<string, number | string>; flows: Map<string, number | string>; pins: Set<string>; topics: { product?: string | null; name: string }[];
  /** the products a release of one unit answers for */ topicIds: Set<string>; /** it holds the content of the rules, and so can answer callers */ full: boolean; /** older releases hold no flows: those run as approved */ hasFlows: boolean }
interface Held extends Contents { id: string; projectId: string; name: string; status: string; createdAt: Date }
const HEAD = { id: true, projectId: true, name: true, status: true, createdAt: true } as const;
// what a release holds never changes: kept small (versions or marks, not the snapshot) so the feed does not read every snapshot again
const kept = new Map<string, Contents>();
function contents(m: any): Contents {
  const unit = m.format === 'xrules-unit-release'; const c = m.content || {};
  const map = (xs: any[] | undefined, idKey: string, val: (x: any) => number | string) => new Map<string, number | string>((xs || []).flatMap(x => [x[idKey], x.id, x.slug, x.key].filter(Boolean).map(k => [String(k), val(x)] as [string, number | string])));
  return unit
    ? { unit: String(m.unit || ''), rules: map(c.rules, 'ruleId', x => hash(x.definition ?? {})), flows: map(c.flows, 'flowId', x => hash(x.graph)), pins: new Set<string>((c.pins || []).map((p: any) => String(p.unit))), topics: [], topicIds: new Set<string>((c.topics || []).map((t: any) => String(t.id))), full: true, hasFlows: !!c.flows }
    : { unit: null, rules: map(m.rules, 'ruleId', x => Number(x.version)), flows: map(m.flows, 'flowId', x => Number(x.version)), pins: new Set<string>(), topics: (m.bundle?.parts?.topics || []).map((t: any) => ({ product: t.product ?? null, name: String(t.name ?? t.key ?? '') })), topicIds: new Set<string>(), full: !!m.bundle?.parts?.rules?.length, hasFlows: !!m.bundle?.parts?.flows };
}
/** The releases with what they hold; one query for those not read before. */
async function filled(rows: { id: string; projectId: string; name: string; status: any; createdAt: Date }[]): Promise<Held[]> {
  const out = new Map(rows.map(r => [r.id, kept.get(r.id)])); const todo = rows.filter(r => !out.get(r.id)).map(r => r.id);
  if (kept.size > 1000) kept.clear();
  if (todo.length) for (const r of await prisma.release.findMany({ where: { id: { in: todo } }, select: { id: true, manifest: true } })) { const c = contents(r.manifest || {}); out.set(r.id, c); kept.set(r.id, c); }
  return rows.map(r => ({ ...r, status: String(r.status), ...(out.get(r.id) || contents({})) }));
}
/** Does the release hold the item, and as it was last approved? */
const holds = (r: Contents, i: Item): 'same' | 'other' | null => {
  if (r.unit && r.pins.has(`scorecard:${i.slug}`)) return 'same';                                  // ships on its own, next to the product
  const v = (i.kind === 'rule' ? r.rules : r.flows).get(i.id) ?? (i.kind === 'rule' ? r.rules : r.flows).get(i.slug);
  if (v === undefined) return null;
  return i.approved && v === (r.unit ? i.approved.mark : i.approved.version) ? 'same' : 'other';
};

/** The releases of a project, newest first (revoked ones left out), and the ones its environments run. */
async function releasesOf(projectId: string, also: string[] = []): Promise<Held[]> {
  const rows = await prisma.release.findMany({ where: { projectId, status: { not: 'REVOKED' as any } }, select: HEAD, orderBy: { createdAt: 'desc' }, take: 20 });
  const missing = also.filter(id => !rows.some(r => r.id === id));
  if (missing.length) rows.push(...(await prisma.release.findMany({ where: { id: { in: missing } }, select: HEAD })));
  return filled(rows);
}
/** The page that lists the release: the releases of one unit have their own. */
const pageOf = (projectId: string, unit: boolean) => `/p/${projectId}/${unit ? 'units' : 'releases'}`;

// ---------------------------------------------------------------------------------------------- environments
/** Who a stage names as its promoters (teams or e-mail addresses); nobody named = everyone with the release right. */
const promotersOf = (s?: Stage) => String(s?.promoters || '').split(/[,;\n]/).map(x => x.trim()).filter(Boolean);
/** The promotion path of the project; without one, its environments in the order they were made. */
function pathOf(projectId: string, settings: any, envs: any[]): { stages: Stage[]; set: boolean } {
  const path = withGates(settings?.promotionPathByProject?.[projectId] || settings?.promotionPath || [], settings);
  const set = Array.isArray(path) && path.length > 0;
  return { stages: set ? path : envs.map(e => ({ name: e.name })), set };
}
const envFor = (envs: any[], stage: string) => envs.find(e => isNamed(e, stage)) || null;
const unitPin = (e: any, unit: string) => (e?.overrides as any)?.units?.[unit] || null;

// ---------------------------------------------------------------------------------------------- what callers get
type Row = { id: string; name: string; product: string | null };
/**
 * The release that answers callers of this server, or null: then each approved version answers as soon as it is approved. As units.ts
 * servingOverrides picks it: the release of the product alone, else the one of the project, in the environment this server is.
 */
function servedRelease(row: Row & { approved?: any }, envs: any[], releases: Held[]): { env: any | null; release: Held | null } {
  const now = currentEnvironment(); const is = (x: any) => [now, ...(now === 'PROD' ? ['PRODUCTION'] : [])].includes(String(x || '').toUpperCase());
  const env = envs.find(e => is(e.slug) || String(e.name).toUpperCase() === now) || null; const as = keptOf(row) || row;   // under its approved name
  const own = releases.find(r => r.id === unitPin(env, `product:${as.product || as.name}`)?.releaseId);
  if (own?.unit && own.topicIds.has(row.id)) return { env, release: own };
  const whole = releases.find(r => r.id === env?.releaseId);
  return { env, release: whole && !whole.unit && whole.full ? whole : null };
}
/** Where the approved content of one product is: the release that holds it, and what callers get. The product page and the list read the same. */
async function standing(row: Row & { approved?: any }, items: Item[], envs: any[], all: Held[]) {
  const unit = `product:${row.product || row.name}`; const releases = all.filter(r => !r.unit || r.unit === unit);
  const approved = items.filter(i => i.approved); if (releases.some(r => r.unit)) await mark(approved);
  const whole = (r: Held | undefined | null) => !!r && approved.length > 0 && approved.every(i => holds(r, i) === 'same');
  const { env, release } = servedRelease(row, envs, all);
  const waits = new Set(keptOf(row)?.held || []);                              // moved in, and not approved with this product yet
  const answers = (i: Item) => !!i.approved && (release ? holds(release, i) !== null || (i.kind === 'flow' && !release.hasFlows) : !waits.has(i.id));
  // without a release and without an approved copy of the product, one part that was never approved refuses every call
  const live = release || keptOf(row) ? items.some(answers) : items.length > 0 && items.every(answers);
  return { unit, releases, approved, whole, env, release, answers, live, newest: releases.find(r => r.status === 'PUBLISHED') || null, holding: releases.find(r => r.status === 'PUBLISHED' && whole(r)) || null };
}
/** The version of each item that callers get now; null = none, 0 = one whose number is not known. */
async function liveVersions(items: Item[], s: Awaited<ReturnType<typeof standing>>): Promise<Map<string, number | null>> {
  const r = s.release; const held = (i: Item) => { const m = i.kind === 'rule' ? r!.rules : r!.flows; return m.get(i.id) ?? m.get(i.slug); };
  const out = new Map(items.map(i => [i.id, !s.answers(i) ? null : !r || held(i) === undefined || holds(r, i) === 'same' ? i.approved!.version : typeof held(i) === 'number' ? held(i) as number : null] as [string, number | null]));
  // the release of one unit keeps contents and no version numbers: the approved version with that content says which it is
  const older = r?.unit ? items.filter(i => s.answers(i) && out.get(i.id) === null) : [];
  for (const i of older) {
    const vs: { version: number; content: any }[] = i.kind === 'rule' ? (await prisma.ruleVersion.findMany({ where: { ruleId: i.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, take: 50, select: { version: true, definition: true } })).map(v => ({ version: v.version, content: v.definition ?? {} }))
      : (await prisma.flowVersion.findMany({ where: { flowId: i.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, take: 50, select: { version: true, graph: true } })).map(v => ({ version: v.version, content: v.graph }));
    out.set(i.id, vs.find(v => hash(v.content) === held(i))?.version ?? 0);
  }
  return out;
}
const pinsOf = (envs: any[]) => envs.flatMap(e => [e.releaseId, ...Object.values<any>((e.overrides as any)?.units || {}).map(u => u?.releaseId)]).filter(Boolean) as string[];
type StateKey = 'draft' | 'testing' | 'review' | 'approved' | 'released' | 'live';
/** One word for where a product is. Live = callers get what is approved: at once, or from the release that is live here. */
function stateOf(o: { sent: boolean; open: boolean; ran: boolean }, s: Awaited<ReturnType<typeof standing>>, where: string | null): { key: StateKey; label: string } {
  const key: StateKey = o.sent ? 'review' : o.open ? (o.ran ? 'testing' : 'draft') : (s.release ? s.whole(s.release) : s.live) ? 'live' : s.holding ? 'released' : 'approved';
  return { key, label: { draft: 'Draft', testing: 'Testing', review: 'In review', approved: 'Approved', released: 'Released', live: s.release && where ? `Live in ${where}` : 'Live' }[key] };
}

// ---------------------------------------------------------------------------------------------- who
/** The teams that hold a right here, by name; when the organization has no teams, who it is in words. */
async function holders(ctx: Ctx & { workspaceId: string }, area: Area, action: Action): Promise<string[]> {
  const cfg = await getConfig(ctx.workspaceId); if (!cfg.enabled) return [];
  const has = cfg.teams.filter(t => decide({ role: 'VIEWER' }, [t], cfg.model, area, action, ctx).allowed);
  const staffed = has.filter(t => t.members.length || t.ssoGroups.length);
  return (staffed.length ? staffed : has).map(t => t.name);
}
const FALLBACK: Partial<Record<Action, string>> = { approve: 'an approver', release: 'an administrator', edit: 'someone who can edit this product', submit: 'someone who can edit this product' };
const nameThem = (teams: string[], action: Action) => (teams.length ? Array.from(new Set(teams)).join(' or ') : FALLBACK[action] || 'an administrator');

// ---------------------------------------------------------------------------------------------- the journey
export async function journey(topicId: string, user: AuthUser) {
  const row = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!row) throw new NotFoundError('Product');
  const p = await assertProjectAccess(row.projectId, user);
  if (!(await mayFollow([row], user))(row.id)) throw new ForbiddenError('Your team cannot view this product');
  const ctx = { workspaceId: p.workspaceId, projectId: p.id, product: row.product, topicId: row.id };
  const settings: any = (await prisma.workspace.findUnique({ where: { id: p.workspaceId }, select: { settings: true } }))?.settings || {};
  const t: any = await (await import('./topics.js')).whole(row);
  const { testsFor } = await import('./topics.js');
  const { pending: waitingHere, reviewRequired } = await import('../services/governance.service.js');
  const [items, usage, terms, reasons, requests, tests, pending, unknown] = await Promise.all([
    itemsOf({ topicId: row.id }),
    (await import('./links.js')).wordsUsed(p.id),
    prisma.vocabularyTerm.findMany({ where: { projectId: p.id, deletedAt: null }, select: { path: true } }),
    prisma.reasonCode.count({ where: { projectId: p.id, deletedAt: null } }),
    prisma.dataRequest.findMany({ where: { projectId: p.id, topicId: row.id, deletedAt: null, status: 'OPEN' }, select: { term: true }, orderBy: { createdAt: 'asc' } }),
    testsFor('topic', [row.id]).then(m => (m.get(row.id) || { total: 0, pass: 0, run: 0 }) as { total: number; pass: number; run?: number }),
    waitingHere(p.id, user), namesNotHeld(p.id, row.id),
  ]);
  // without approval in the organization a release takes an item as it is now
  if (items.some(i => !i.approved) && !(await reviewRequired(p.id))) for (const i of items) i.approved ||= { version: i.version, asIs: true };

  // who may do what here: each by the check the action itself makes
  const mayEdit = await assertEdit(p.id, user, 'products', { product: row.product, topicId: row.id }).then(() => true, () => false);
  const maySubmit = await assertProjectAccess(p.id, user, 'write').then(async () => (await can(user, 'products', 'submit', ctx)).allowed, () => false);
  const editors = mayEdit ? 'you' : nameThem(await holders(ctx, 'products', 'edit'), 'edit');

  const step = (missing: string[], waitingOn: string): Step => ({ done: !missing.length, missing, waitingOn });
  // data the rules read, without what they work out themselves
  const made = new Set<string>((t.decisions as any[]).flatMap(d => [...(d.definition?.outputs || []), ...(String(d.type).toUpperCase() === 'FORMULA' ? d.definition?.lines || [] : [])]).map((x: any) => String(x?.name)));
  const reads = terms.filter(w => !made.has(w.path) && (usage[w.path] || []).some(u => u.topicId === row.id)).length;
  const asked = requests.map(r => r.term);
  const integrators = asked.length ? (await assertEdit(p.id, user, 'integration').then(() => true, () => false) ? 'you' : nameThem(await holders({ workspaceId: p.workspaceId, projectId: p.id }, 'integration', 'edit'), 'release')) : '';
  const lines = (d: any) => { const def: any = d.definition || {}; return d.type === 'DECISION_TABLE' ? (def.rules || []).length : d.type === 'FORMULA' ? (def.lines || []).length : d.kind === 'flow' ? (d.graph?.nodes || []).length : 1; };
  const empty = ((t.stages || []) as any[]).filter(s => t.shape === 'steps' && !s.items.length).map(s => s.name);
  const noLines = (t.decisions as any[]).filter(d => !lines({ ...d, type: String(d.type).toUpperCase() })).map(d => d.name);
  const waiting = items.filter(i => i.reviewState === 'PENDING'), changed = items.filter(i => i.status !== 'PUBLISHED' && i.reviewState !== 'PENDING');
  // the steps, settings, reasons and lists of the product have an approval of their own
  const ownAsked = pending.rows.find(r => r.targetType === 'topic' && r.targetId === row.id);
  const ownChanged = !ownAsked && t.approval.changed;
  const names = { sent: [...(ownAsked ? ['The product itself'] : []), ...waiting.map(i => i.name)], open: [...(ownChanged ? ['The product itself (steps, settings, reasons, lists)'] : []), ...changed.map(i => i.name)] };

  // a request is decided in the area of the item (a scorecard in a product belongs to Models)
  const mineToDecide = pending.toDecide.some(r => r.id === ownAsked?.id || waiting.some(w => w.id === r.targetId));
  const approvers = async (of: Item[]) => { const out: string[] = []; for (const w of of) { const a = await areaOf(w.kind === 'rule' ? 'rule' : 'decision_flow', w.id); out.push(...(await holders({ ...a, workspaceId: p.workspaceId, projectId: p.id }, a.area, 'approve'))); } if (ownAsked) out.push(...(await holders(ctx, 'products', 'approve'))); return nameThem(out, 'approve'); };
  const approvalOn = names.open.length || !names.sent.length ? (maySubmit ? 'you' : nameThem(await holders(ctx, 'products', 'submit'), 'submit')) : mineToDecide ? 'you' : await approvers(waiting);

  // ---- to live
  const envs = await prisma.environment.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'asc' } }); const { stages, set } = pathOf(p.id, settings, envs);
  const name = row.product || row.name;
  const stand = await standing(row, items, envs, await releasesOf(p.id, pinsOf(envs)));
  const { unit, releases, approved, whole, holding, newest } = stand; const versions = await liveVersions(items, stand);
  const notReleased = holding ? [] : approved.filter(i => !newest || holds(newest, i) !== 'same');
  // the product ships on its own when an environment runs a release of it alone, or when only such releases exist
  const alone = envs.some(e => unitPin(e, unit)?.releaseId) || (!!releases.length && releases.every(r => r.unit));
  // the right to release, asked as the page it leads to asks it: this product alone, or every product of the project
  const releaser = (one: boolean, r?: Held) => (one ? assertReleaser(p.id, user, name) : assertProjectReleaser(p.id, user, { bundle: { parts: { topics: r?.topics || [] } } })).then(() => true, () => false);
  const mayRelease = await releaser(holding ? !!holding.unit : alone, holding || undefined);
  const releasers = mayRelease ? 'you' : nameThem(await holders(ctx, 'release', 'release'), 'release');
  const since = async (e: any, releaseId: string) => {
    const pin = unitPin(e, unit); if (pin?.releaseId === releaseId && pin.since) return new Date(pin.since);
    const log = await prisma.auditLog.findMany({ where: { workspaceId: p.workspaceId, action: { in: ['release.promote', 'environment.pin'] }, OR: [{ resourceId: releaseId }, { resourceId: e.id }] }, orderBy: { createdAt: 'desc' }, take: 50 });
    return log.find(a => { const d: any = a.details || {}; return a.action === 'environment.pin' ? a.resourceId === e.id && d.releaseId === releaseId : String(d.to || '').toUpperCase() === String(e.slug).toUpperCase(); })?.createdAt ?? e.updatedAt ?? null;
  };
  const environments = await Promise.all(stages.map(async (s, i) => {
    const e = envFor(envs, s.name); const own = unitPin(e, unit)?.releaseId;
    const r = e ? releases.find(x => x.id === (own || e.releaseId)) : undefined;
    const here = !!r && items.some(i => holds(r, i));
    return { name: s.name, approval: !!s.approval, checks: gateOf(stages, i) === 'all', release: r ? { id: r.id, name: r.name } : null, since: r && e ? await since(e, r.id) : null, holds: here, current: whole(r) };
  }));

  const last = environments[environments.length - 1];
  const current = [...environments].reverse().find(e => e.current) || null;
  const golive: string[] = [];                                                 // with no release live here, callers have each approval: nothing is missing
  if (!approved.length) golive.push(items.length ? 'Nothing in this product is approved yet' : 'The product has no rules yet');
  if (stand.release && notReleased.length) golive.push(`${list(notReleased.map(i => i.name))} ${are(notReleased.length)} approved and not in a release`);
  if (stand.release && last && approved.length && !last.current) golive.push(`Not live in ${last.name}`);

  // the one next thing: a release that holds the approved content, then the next stage; the checks come before a stage that asks for them
  let next: Next | null = null;
  const act = (kind: Next['kind'], label: string, href: string | null, allowed = mayRelease, waitingOn = releasers): Next => ({ kind, label, href, allowed, waitingOn: allowed ? 'you' : waitingOn });
  const gate = async () => (row.product ? (await import('./gate.js')).gate(p.id, row.product, user).then(g => ({ ready: !!(g as any).ready && !g.stale, ran: !!g.lastRun }), () => null) : null);
  let checks: { ready: boolean; ran: boolean } | null = null;
  if (!approved.length) next = act('approval', 'Open approval', null, maySubmit || mineToDecide, approvalOn);
  else if (!holding) {
    const draft = releases.find(r => r.status === 'DRAFT' && whole(r));
    const asked = draft && pending.rows.find(r => r.targetType === 'unit_release' && r.targetId === draft.id);
    next = draft ? act('approve_release', `Open ${draft.name}`, asked ? `/p/${p.id}/approvals?review=${asked.id}` : pageOf(p.id, !!draft.unit), asked ? pending.toDecide.some(r => r.id === asked.id) : (await can(user, 'products', 'approve', ctx)).allowed, nameThem(await holders(ctx, 'products', 'approve'), 'approve'))
      : { ...act('release', 'New release', pageOf(p.id, alone)), ...(!stand.release && { optional: true }) };
  } else if (environments.length && !last.current) {
    const to = environments[environments.findIndex(e => e.name === current?.name) + 1];
    checks = to.checks ? await gate() : null;
    next = checks && !checks.ready ? act('gate', 'Ready to go live?', `/p/${p.id}/go-live?product=${encodeURIComponent(row.product!)}`, mayRelease || mayEdit, releasers)
      : await (async () => { const st = stages.find(s => s.name === to.name); const mine = mayRelease && (!st || await assertStageOpen(p.id, { ...st, freeze: '' }, user).then(() => true, () => false));
        return act('promote', set ? `Promote to ${to.name}` : `Put live in ${to.name}`, pageOf(p.id, !!holding.unit), mine, nameThem(promotersOf(st).length ? promotersOf(st) : await holders(ctx, 'release', 'release'), 'release')); })();
  }

  const steps: Record<StepId, Step> = {
    data: step([...(reads ? [] : [terms.length ? 'No rule reads any data yet' : 'No data in this project yet']), ...(asked.length ? [`${list(asked)} ${are(asked.length)} asked for and not here yet`] : [])], asked.length ? integrators : editors),
    reasons: step(reasons ? [] : ['No reasons yet'], editors),
    steps: step(t.shape !== 'steps' || t.stages.length ? [] : ['No steps yet'], editors),
    rules: step([...(items.length ? [] : ['No rules yet']), ...(empty.length ? [`No rule in ${list(empty)}`] : []), ...(noLines.length ? [`${list(noLines)} ${are(noLines.length)} empty`] : []), ...unknown], editors),
    cases: step(!tests.total ? ['No test cases yet'] : !tests.run ? ['The test cases have not been run'] : tests.pass < tests.total ? [`${tests.total - tests.pass} of ${tests.total} test cases do not pass`] : [], editors),
    approval: step([...(items.length ? [] : ['Nothing to approve yet']), ...(names.open.length ? [`${list(names.open)} ${are(names.open.length)} not sent for approval`] : []), ...(names.sent.length ? [`${list(names.sent)} ${names.sent.length === 1 ? 'waits' : 'wait'} for approval`] : [])], approvalOn),
    golive: step(golive, next?.allowed ? 'you' : next?.waitingOn || releasers),
  };
  const state = stateOf({ sent: !!names.sent.length, open: !!names.open.length || !items.length, ran: !!tests.run }, stand, current?.name ?? stand.env?.name ?? null);
  // sent for approval: the approver has to act, whatever else the product could still get (reasons, data)
  const waitsAt = state.key === 'review' ? 'approval' : ['draft', 'testing'].includes(state.key) ? STEPS.find(s => s !== 'golive' && !steps[s].done) : 'golive';
  return {
    topicId: row.id, projectId: p.id, product: row.product, steps,
    // an earlier version can be live while a change is on its way: said next to the state, never instead of it
    state: { ...state, environment: current?.name ?? null, live: stand.live, liveIn: state.key !== 'live' && stand.live ? stand.release && stand.env ? String(stand.env.name) : null : null, waitingOn: state.key === 'live' && !golive.length ? null : steps[waitsAt || 'approval'].waitingOn },
    // what callers of this server get: the release that is live here, or each version as soon as it is approved
    served: { by: stand.release ? 'release' as const : 'approval' as const, release: stand.release ? { id: stand.release.id, name: stand.release.name } : null, environment: stand.env ? String(stand.env.name) : null },
    items: items.map(i => ({ id: i.id, kind: i.kind, name: i.name, approved: i.approved?.version ?? null, live: versions.get(i.id) ?? null })),
    notReleased: notReleased.map(i => ({ id: i.id, kind: i.kind, name: i.name, version: i.approved!.version })),
    release: holding ? { id: holding.id, name: holding.name, createdAt: holding.createdAt, href: pageOf(p.id, !!holding.unit) } : null,
    environments, promotionPath: set, checks, next, may: { edit: mayEdit, submit: maySubmit, release: mayRelease },
    approvers: await approvers([...waiting, ...changed]),                          // who decides what is sent, by team name
  };
}

/** Asked for the item it is about, or by the people who release: their release waits for it. */
async function assertFollows(targetType: string, targetId: string, projectId: string, user: AuthUser) {
  if (!['rule', 'decision_flow', 'topic'].includes(targetType) || await maySeeAny(projectId, user, ['release'])) return;
  await assertViewItem(targetType as 'rule' | 'decision_flow' | 'topic', targetId, user);
}
/**
 * The request an item waits in and who has to act on it: 'you', or the teams that hold the right, by name. For the line on its page.
 * The same rights the decision itself asks for; who sent it, or made what is in it, does not decide it. Who sent it reads the approvers' name
 * even where test mode lets them decide their own: their list of approvals (governance.service pending) leaves it out too. `changed`: what was sent is not
 * what is here any more, so nobody can approve it and whoever sent it has to send it again. null: it waits for nobody.
 */
export async function waitsOn(targetType: string, targetId: string, user: AuthUser) {
  const r = await prisma.reviewRequest.findFirst({ where: { targetType, targetId, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, select: { id: true, projectId: true, targetType: true, targetId: true, submittedBy: true, submittedById: true, createdAt: true, signedOffAt: true, signedOffBy: true, signedOffById: true, title: true, snapshot: true } });
  if (!r) return null;
  const p = await assertProjectAccess(r.projectId, user); await assertFollows(targetType, targetId, r.projectId, user);
  const { askedBy, asSent, leftToOthers } = await import('../services/governance.service.js');
  const a = await areaOf(targetType, targetId); const ctx = { ...a, workspaceId: p.workspaceId, projectId: p.id }; const own = askedBy(r, user);
  const changed = !(await asSent(r)) || (targetType === 'rule' && !(await assertReadsAsAsked(targetId, r.title, r.snapshot).then(() => true, () => false)));
  const signOff = !changed && !r.signedOffAt && await needsSignOff(p.workspaceId, a.area); const act = signOff ? 'validate' as const : 'approve' as const;
  const mine = changed ? own : !own && (await can(user, a.area, act, ctx)).allowed && !(await leftToOthers(r, act, user, p.workspaceId));
  const m = own ? null : await prisma.workspaceMember.findFirst({ where: { workspaceId: p.workspaceId, userId: user.userId }, select: { role: true } });
  return { id: r.id, projectId: p.id, by: r.submittedBy, at: r.createdAt, signOff, changed, waitingOn: mine ? 'you' : changed ? r.submittedBy : nameThem(await holders(ctx, a.area, act), act),
    mayWithdraw: own || ['OWNER', 'ADMIN'].includes(String(m?.role)) };                                  // as governance.service withdraw asks it
}

// ---------------------------------------------------------------------------------------------- the list of products
/** Every product of a project with its state and its next step, in the words of its own page. The same few queries for one product and for many. */
export async function journeys(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user); const { testsFor } = await import('./topics.js'); const { pending: waitingHere, reviewRequired } = await import('../services/governance.service.js');
  const every = await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { createdAt: 'asc' } });
  const may = await mayFollow(every, user); const rows = every.filter(t => may(t.id));
  const [all, envs, tests, pending, org, required] = await Promise.all([itemsOf({ projectId: { in: [p.id] } }), prisma.environment.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'asc' } }), testsFor('topic', rows.map(t => t.id)), waitingHere(p.id, user),
    prisma.workspace.findUnique({ where: { id: p.workspaceId }, select: { settings: true } }), reviewRequired(p.id)]);
  if (!required) for (const i of all) i.approved ||= { version: i.version, asIs: true };
  const releases = await releasesOf(p.id, pinsOf(envs)); const { stages, set } = pathOf(p.id, org?.settings, envs); const out = [];
  for (const row of rows) {
    const items = all.filter(i => i.topicId === row.id); const s = await standing(row, items, envs, releases); const t: any = tests.get(row.id) || { total: 0, pass: 0, run: 0 };
    const asked = pending.rows.find(r => r.targetType === 'topic' && r.targetId === row.id); const waiting = items.filter(i => i.reviewState === 'PENDING');
    const sent = !!asked || !!waiting.length, open = !items.length || items.some(i => i.status !== 'PUBLISHED' && i.reviewState !== 'PENDING') || (!asked && (await productChanged(row)).changed);
    const at = stages.map(x => { const e = envFor(envs, x.name); return { name: x.name, current: !!e && s.whole(s.releases.find(r => r.id === (unitPin(e, s.unit)?.releaseId || e.releaseId))) }; });
    const k = at.map(x => x.current).lastIndexOf(true); const to = at[k + 1];
    const state = stateOf({ sent, open, ran: !!t.run }, s, at[k]?.name ?? s.env?.name ?? null); const bad = t.total - t.pass;
    const go = (step: StepId, label: string) => ({ label, step });
    const next = !items.length ? go('rules', 'Add rules') : open && !t.total ? go('cases', 'Add test cases') : t.total && !t.run ? go('cases', 'Run the test cases') : bad ? go('cases', `Fix ${bad} failing case${bad === 1 ? '' : 's'}`)
      : sent ? go('approval', pending.toDecide.some(r => r.id === asked?.id || waiting.some(i => i.id === r.targetId)) ? 'Approve' : 'Waits for approval') : open ? go('approval', 'Send for approval')
      : !s.release ? null : !s.holding ? go('golive', 'New release') : to ? go('golive', `${set ? 'Promote to' : 'Put live in'} ${to.name}`) : null;
    out.push({ topicId: row.id, state: { ...state, live: s.live }, next });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- the home feed
/** For the people who release: approved content no release holds, and the newest release on its way to the next environment. The same few queries for one project and for all. */
export async function releaseWork(projects: { id: string; name: string; workspaceId: string }[], may: Awaited<ReturnType<typeof rightsFor>>) {
  const toRelease: any[] = [], toPromote: any[] = [];
  const mine = projects.filter(p => may.release(p.id)); const where = { projectId: { in: mine.map(p => p.id) } };
  if (!mine.length) return { toRelease, toPromote };
  const [items, heads, unitIds, topics, envs, orgs] = await Promise.all([
    itemsOf(where), prisma.release.findMany({ where: { ...where, status: 'PUBLISHED' }, select: HEAD, orderBy: { createdAt: 'desc' } }),
    prisma.release.findMany({ where: { ...where, status: 'PUBLISHED', manifest: { path: ['format'], equals: 'xrules-unit-release' } }, select: { id: true } }).then(rs => new Set(rs.map(r => r.id))),
    prisma.topic.findMany({ where: { ...where, deletedAt: null }, select: { id: true, name: true, product: true, projectId: true } }),
    prisma.environment.findMany({ where, select: { projectId: true, name: true, slug: true, releaseId: true }, orderBy: { createdAt: 'asc' } }),
    prisma.workspace.findMany({ where: { id: { in: Array.from(new Set(mine.map(p => p.workspaceId))) } }, select: { id: true, settings: true } }),
  ]);
  const by = <T extends { projectId: string }>(xs: T[]) => { const m = new Map<string, T[]>(); for (const x of xs) m.set(x.projectId, [...(m.get(x.projectId) || []), x]); return (id: string) => m.get(id) || []; };
  const itemsIn = by(items), headsIn = by(heads), topicsIn = by(topics), envsIn = by(envs); const of = new Map(topics.map(t => [t.id, t])); const productOf = (t: { product?: string | null; name: string }) => t.product || t.name;
  const newest = new Map((await filled(mine.flatMap(p => headsIn(p.id).find(r => !unitIds.has(r.id)) || []))).map(r => [r.projectId, r]));
  // what the newest release of the project does not hold; it may be in the newest release of its own unit (read only for these)
  const left = new Map(mine.map(p => [p.id, itemsIn(p.id).filter(i => i.approved && (!i.topicId || of.has(i.topicId))).filter(i => !newest.has(p.id) || holds(newest.get(p.id)!, i) !== 'same')]));
  const units = by(await filled(mine.flatMap(p => (left.get(p.id)!.length ? headsIn(p.id).filter(r => unitIds.has(r.id)).slice(0, 20) : []))));
  const own = (i: Item) => { const t = i.topicId ? of.get(i.topicId) : null; return units(i.projectId).find(r => (t && r.unit === `product:${productOf(t)}`) || r.unit!.split(':')[1] === i.slug); };
  await mark([...left.values()].flat().filter(own));
  for (const p of mine) {
    const r = newest.get(p.id); const whole = may.release(p.id, [...topicsIn(p.id), ...(r?.topics || [])].map(t => t.product).filter((x): x is string => !!x));
    const free = left.get(p.id)!.filter(i => whole || !i.topicId || may.release(p.id, [of.get(i.topicId)!.product].filter((x): x is string => !!x))).filter(i => { const u = own(i); return !(u && holds(u, i) === 'same'); });
    if (free.length) toRelease.push({ projectId: p.id, project: p.name, count: free.length, items: free.slice(0, 5).map(i => i.name), oldest: free.reduce((a, b) => (+(b.approved!.at ?? 0) < +(a.approved!.at ?? 0) ? b : a)),
      products: Array.from(new Map(free.filter(i => i.topicId).map(i => [i.topicId!, { id: i.topicId!, name: of.get(i.topicId!)!.name }])).values()) });
    const { stages, set } = pathOf(p.id, orgs.find(o => o.id === p.workspaceId)?.settings, envsIn(p.id));
    if (!r || !set || !whole) continue;
    const at = stages.reduce((a, s, k) => (envFor(envsIn(p.id), s.name)?.releaseId === r.id ? k : a), -1); const to = stages[at + 1];
    if (to && may.named(p.id, promotersOf(to))) toPromote.push({ projectId: p.id, project: p.name, releaseId: r.id, release: r.name, createdAt: r.createdAt, from: at >= 0 ? stages[at].name : null, to: to.name });
  }
  // waiting since the oldest approval no release holds, and who gave it
  const ids = toRelease.map(r => r.oldest.id); const approver = new Map<string, string | null>();
  if (ids.length) for (const r of await prisma.reviewRequest.findMany({ where: { targetId: { in: ids }, targetType: { in: ['rule', 'decision_flow'] }, status: 'APPROVED' }, orderBy: { decidedAt: 'desc' }, select: { targetId: true, reviewedBy: true } })) if (!approver.has(r.targetId)) approver.set(r.targetId, r.reviewedBy);
  return { toRelease: toRelease.map(({ oldest, ...r }) => ({ ...r, since: oldest.approved.at ?? null, by: approver.get(oldest.id) ?? null })), toPromote };
}
