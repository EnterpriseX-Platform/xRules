// The way of one product from its data to live: for each step what is done, what is missing and who it waits for;
// what is approved and not in a release, the release that holds it, and what each environment runs.
// The product page (step bar, header, Go live) and the home feed read the same answer.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { NotFoundError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { areaOf, can, decide, getConfig, teamsOf, type Action, type Area, type Ctx } from '../services/access.service.js';
import { contentOf } from '../services/live-version.js';
import type { AuthUser } from '../middleware/auth.js';

export const STEPS = ['data', 'reasons', 'steps', 'rules', 'cases', 'approval', 'golive'] as const;
export type StepId = typeof STEPS[number];
export interface Step { done: boolean; missing: string[]; waitingOn: string }
export interface Next { kind: 'approval' | 'gate' | 'release' | 'approve_release' | 'promote'; label: string; href: string | null; allowed: boolean; waitingOn: string }

const list = (names: string[], max = 3) => (names.length > max ? `${names.slice(0, max).join(', ')} and ${names.length - max} more` : names.join(', '));
const are = (n: number) => (n === 1 ? 'is' : 'are');
const sorted = (v: any): any => (Array.isArray(v) ? v.map(sorted) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sorted(v[k])])) : v ?? null);
const mark = (v: any) => crypto.createHash('sha1').update(JSON.stringify(sorted(v))).digest('hex');

// ---------------------------------------------------------------------------------------------- what is approved
interface Item { id: string; kind: 'rule' | 'flow'; name: string; slug: string; type: string; status: string; reviewState: string | null; topicId: string | null; projectId: string; version: number; approved: { version: number; mark: string; asIs: boolean } | null }

/** The rules and flows in use, each with its last approved version (without approval in the organization: as it is now, the way a release takes it). */
async function itemsOf(where: { topicId?: string; projectId?: string }): Promise<Item[]> {
  const live = { ...where, status: { not: 'ARCHIVED' as any } };
  const [rules, flows] = await Promise.all([prisma.rule.findMany({ where: live, orderBy: { createdAt: 'asc' } }), prisma.flow.findMany({ where: live, orderBy: { createdAt: 'asc' } })]);
  if (!rules.length && !flows.length) return [];
  const [rv, fv] = await Promise.all([
    prisma.ruleVersion.findMany({ where: { ruleId: { in: rules.map(r => r.id) }, status: 'PUBLISHED' }, orderBy: { version: 'asc' } }),
    prisma.flowVersion.findMany({ where: { flowId: { in: flows.map(f => f.id) }, status: 'PUBLISHED' }, orderBy: { version: 'asc' } }),
  ]);
  const rl = new Map(rv.map(v => [v.ruleId, v])), fl = new Map(fv.map(v => [v.flowId, v]));   // the last one of each wins: the highest
  const { reviewRequired } = await import('../services/governance.service.js');
  const required = await reviewRequired((rules[0] || flows[0]).projectId);
  const row = (x: any, kind: 'rule' | 'flow', v: any): Item => ({ id: x.id, kind, name: x.name, slug: x.slug, type: String(x.type || 'FLOW').toUpperCase(), status: String(x.status).toUpperCase(), reviewState: x.reviewState ?? null, topicId: x.topicId ?? null, projectId: x.projectId, version: x.version,
    approved: v || !required ? { version: (v || x).version, mark: mark(kind === 'rule' ? contentOf(v || x).definition : (v || x).graph), asIs: !v } : null });
  return [...rules.map(r => row(r, 'rule', rl.get(r.id))), ...flows.map(f => row(f, 'flow', fl.get(f.id)))];
}

// ---------------------------------------------------------------------------------------------- what a release holds
interface Held { id: string; name: string; status: string; createdAt: Date; unit: string | null; rules: Map<string, number | string>; flows: Map<string, number | string>; pins: Set<string> }
// what a release holds never changes: kept small (versions or marks, not the snapshot) so the feed does not read every snapshot again
const kept = new Map<string, Pick<Held, 'unit' | 'rules' | 'flows' | 'pins'>>();
async function contents(id: string): Promise<Pick<Held, 'unit' | 'rules' | 'flows' | 'pins'>> {
  const hit = kept.get(id); if (hit) return hit;
  const m: any = (await prisma.release.findUnique({ where: { id }, select: { manifest: true } }))?.manifest || {};
  const unit = m.format === 'xrules-unit-release'; const c = m.content || {};
  const map = (xs: any[] | undefined, idKey: string, val: (x: any) => number | string) => new Map<string, number | string>((xs || []).flatMap(x => [x[idKey], x.id, x.slug, x.key].filter(Boolean).map(k => [String(k), val(x)] as [string, number | string])));
  const out = unit
    ? { unit: String(m.unit || ''), rules: map(c.rules, 'ruleId', x => mark(x.definition ?? {})), flows: map(c.flows, 'flowId', x => mark(x.graph)), pins: new Set<string>((c.pins || []).map((p: any) => String(p.unit))) }
    : { unit: null, rules: map(m.rules, 'ruleId', x => Number(x.version)), flows: map(m.flows, 'flowId', x => Number(x.version)), pins: new Set<string>() };
  if (kept.size > 1000) kept.clear();
  kept.set(id, out); return out;
}
/** Does the release hold the item, and as it was last approved? */
const holds = (r: Pick<Held, 'unit' | 'rules' | 'flows' | 'pins'>, i: Item): 'same' | 'other' | null => {
  if (r.unit && r.pins.has(`scorecard:${i.slug}`)) return 'same';                                  // ships on its own, next to the product
  const v = (i.kind === 'rule' ? r.rules : r.flows).get(i.id) ?? (i.kind === 'rule' ? r.rules : r.flows).get(i.slug);
  if (v === undefined) return null;
  return i.approved && v === (r.unit ? i.approved.mark : i.approved.version) ? 'same' : 'other';
};

/** The releases of a project, newest first (revoked ones left out), and the ones its environments run. */
async function releasesOf(projectId: string, also: string[] = []): Promise<Held[]> {
  const rows = await prisma.release.findMany({ where: { projectId, status: { not: 'REVOKED' as any } }, select: { id: true, name: true, status: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 20 });
  const missing = also.filter(id => !rows.some(r => r.id === id));
  if (missing.length) rows.push(...(await prisma.release.findMany({ where: { id: { in: missing } }, select: { id: true, name: true, status: true, createdAt: true } })));
  return Promise.all(rows.map(async r => ({ ...r, status: String(r.status), ...(await contents(r.id)) })));
}

// ---------------------------------------------------------------------------------------------- environments
type Stage = { name: string; approval?: boolean; promoters?: string };
/** Who a stage names as its promoters (teams or e-mail addresses); nobody named = everyone with the release right. */
const promotersOf = (s?: Stage) => String(s?.promoters || '').split(/[,;\n]/).map(x => x.trim()).filter(Boolean);
async function mayPromote(workspaceId: string, projectId: string, s: Stage | undefined, user: AuthUser): Promise<boolean> {
  const names = promotersOf(s).map(n => n.toLowerCase()); if (!names.length || names.includes(String(user.email || '').toLowerCase())) return true;
  if ((await teamsOf(workspaceId, user)).some(t => (!t.projects?.length || t.projects.includes(projectId)) && names.includes(t.name.toLowerCase()))) return true;
  return !!(await (await import('../services/breakglass.service.js')).activeSession(workspaceId, user.userId).catch(() => null));   // a fix session passes
}
/** The promotion path of the project; without one, its environments in the order they were made. */
async function pathOf(projectId: string, settings: any): Promise<{ stages: Stage[]; envs: any[]; set: boolean }> {
  const envs = await prisma.environment.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });
  const path = settings?.promotionPathByProject?.[projectId] || settings?.promotionPath || [];
  const set = Array.isArray(path) && path.length > 0;
  return { stages: set ? path : envs.map(e => ({ name: e.name })), envs, set };
}
const envFor = (envs: any[], stage: string) => { const n = stage.toUpperCase(); return envs.find(e => String(e.slug).toUpperCase() === n) || envs.find(e => String(e.name).toUpperCase() === n) || null; };
const unitPin = (e: any, unit: string) => (e?.overrides as any)?.units?.[unit] || null;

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
  const ctx = { workspaceId: p.workspaceId, projectId: p.id, product: row.product, topicId: row.id };
  const settings: any = (await prisma.workspace.findUnique({ where: { id: p.workspaceId }, select: { settings: true } }))?.settings || {};
  const t: any = await (await import('./topics.js')).get(row.id, user);
  const { testsFor } = await import('./topics.js');
  const [items, usage, terms, reasons, requests, tests, pending] = await Promise.all([
    itemsOf({ topicId: row.id }),
    (await import('./links.js')).termUsage(p.id, user),
    prisma.vocabularyTerm.findMany({ where: { projectId: p.id, deletedAt: null }, select: { path: true } }),
    prisma.reasonCode.count({ where: { projectId: p.id, deletedAt: null } }),
    prisma.dataRequest.findMany({ where: { projectId: p.id, topicId: row.id, deletedAt: null, status: 'OPEN' }, select: { term: true }, orderBy: { createdAt: 'asc' } }),
    testsFor('topic', [row.id]).then(m => (m.get(row.id) || { total: 0, pass: 0, run: 0 }) as { total: number; pass: number; run?: number }),
    (await import('../services/governance.service.js')).pending(p.id, user),
  ]);

  // who may do what here: the project role and the team together for changes, the right itself for approval and release
  const mayEdit = await assertEdit(p.id, user, 'products', { product: row.product, topicId: row.id }).then(() => true, () => false);
  const maySubmit = await assertEdit(p.id, user, 'products', { action: 'submit', product: row.product, topicId: row.id }).then(() => true, () => false);
  const mayRelease = (await can(user, 'release', 'release', ctx)).allowed;
  const editors = mayEdit ? 'you' : nameThem(await holders(ctx, 'products', 'edit'), 'edit');
  const releasers = mayRelease ? 'you' : nameThem(await holders(ctx, 'release', 'release'), 'release');

  const step = (missing: string[], waitingOn: string): Step => ({ done: !missing.length, missing, waitingOn });
  // data the rules read, without what they work out themselves
  const made = new Set<string>((t.decisions as any[]).flatMap(d => [...(d.definition?.outputs || []), ...(String(d.type).toUpperCase() === 'FORMULA' ? d.definition?.lines || [] : [])]).map((x: any) => String(x?.name)));
  const reads = terms.filter(w => !made.has(w.path) && (usage[w.path] || []).some(u => u.topicId === row.id)).length;
  const asked = requests.map(r => r.term);
  const integrators = asked.length ? ((await can(user, 'integration', 'edit', { workspaceId: p.workspaceId, projectId: p.id })).allowed ? 'you' : nameThem(await holders({ workspaceId: p.workspaceId, projectId: p.id }, 'integration', 'edit'), 'release')) : '';
  const lines = (d: any) => { const def: any = d.definition || {}; return d.type === 'DECISION_TABLE' ? (def.rules || []).length : d.type === 'FORMULA' ? (def.lines || []).length : d.kind === 'flow' ? (d.graph?.nodes || []).length : 1; };
  const empty = ((t.stages || []) as any[]).filter(s => t.shape === 'steps' && !s.items.length).map(s => s.name);
  const noLines = (t.decisions as any[]).filter(d => !lines({ ...d, type: String(d.type).toUpperCase() })).map(d => d.name);
  const waiting = items.filter(i => i.reviewState === 'PENDING'), changed = items.filter(i => i.status !== 'PUBLISHED' && i.reviewState !== 'PENDING');

  // a request is decided in the area of the item (a scorecard in a product belongs to Models)
  const mineToDecide = pending.toDecide.some(r => waiting.some(w => w.id === r.targetId));
  const approvers = async (of: Item[]) => { const out: string[] = []; for (const w of of) { const a = await areaOf(w.kind === 'rule' ? 'rule' : 'decision_flow', w.id); out.push(...(await holders({ ...a, workspaceId: p.workspaceId, projectId: p.id }, a.area, 'approve'))); } return nameThem(out, 'approve'); };
  const approvalOn = changed.length || !waiting.length ? (maySubmit ? 'you' : nameThem(await holders(ctx, 'products', 'submit'), 'submit')) : mineToDecide ? 'you' : await approvers(waiting);

  // ---- to live
  const { stages, envs, set } = await pathOf(p.id, settings);
  const unit = `product:${row.product || row.name}`;
  const pinned = envs.flatMap(e => [e.releaseId, unitPin(e, unit)?.releaseId]).filter(Boolean) as string[];
  const releases = (await releasesOf(p.id, pinned)).filter(r => !r.unit || r.unit === unit);
  const approved = items.filter(i => i.approved);
  const whole = (r: Held | undefined) => !!r && approved.length > 0 && approved.every(i => holds(r, i) === 'same');
  const holding = releases.find(r => r.status === 'PUBLISHED' && whole(r)) || null;
  const newest = releases.find(r => r.status === 'PUBLISHED') || null;
  const notReleased = holding ? [] : approved.filter(i => !newest || holds(newest, i) !== 'same');
  // the product ships on its own when an environment runs a release of it alone, or when only such releases exist
  const alone = envs.some(e => unitPin(e, unit)?.releaseId) || (!!releases.length && releases.every(r => r.unit));
  const page = alone ? `/p/${p.id}/units` : `/p/${p.id}/releases`;
  const since = async (e: any, releaseId: string) => {
    const pin = unitPin(e, unit); if (pin?.releaseId === releaseId && pin.since) return new Date(pin.since);
    const log = await prisma.auditLog.findMany({ where: { workspaceId: p.workspaceId, action: { in: ['release.promote', 'environment.pin'] }, OR: [{ resourceId: releaseId }, { resourceId: e.id }] }, orderBy: { createdAt: 'desc' }, take: 50 });
    return log.find(a => { const d: any = a.details || {}; return a.action === 'environment.pin' ? a.resourceId === e.id && d.releaseId === releaseId : String(d.to || '').toUpperCase() === String(e.slug).toUpperCase(); })?.createdAt ?? e.updatedAt ?? null;
  };
  const environments = await Promise.all(stages.map(async s => {
    const e = envFor(envs, s.name); const own = unitPin(e, unit)?.releaseId;
    const r = e ? releases.find(x => x.id === (own || e.releaseId)) : undefined;
    const here = !!r && items.some(i => holds(r, i));
    return { name: s.name, approval: !!s.approval, release: r ? { id: r.id, name: r.name } : null, since: r && e ? await since(e, r.id) : null, holds: here, current: whole(r) };
  }));

  const last = environments[environments.length - 1];
  const live = [...environments].reverse().find(e => e.holds) || null;
  const current = [...environments].reverse().find(e => e.current) || null;
  const golive: string[] = [];
  if (!approved.length) golive.push(items.length ? 'Nothing in this product is approved yet' : 'The product has no rules yet');
  if (notReleased.length) golive.push(`${list(notReleased.map(i => i.name))} ${are(notReleased.length)} approved and not in a release`);
  if (!environments.length) golive.push('This project has no environments');
  else if (approved.length && !last.current) golive.push(`Not live in ${last.name}`);

  // the one next thing: a release that holds the approved content, then the next stage; the checks come before a stage that asks for them
  let next: Next | null = null;
  const act = (kind: Next['kind'], label: string, href: string | null, allowed = mayRelease, waitingOn = releasers): Next => ({ kind, label, href, allowed, waitingOn: allowed ? 'you' : waitingOn });
  const gate = async () => (row.product ? (await import('./gate.js')).gate(p.id, row.product, user).then(g => ({ ready: !!(g as any).ready && !g.stale, ran: !!g.lastRun }), () => null) : null);
  let checks: { ready: boolean; ran: boolean } | null = null;
  if (!approved.length) next = act('approval', 'Open approval', null, maySubmit || mineToDecide, approvalOn);
  else if (!holding) {
    const draft = releases.find(r => r.status === 'DRAFT' && whole(r));
    next = draft ? act('approve_release', `Open ${draft.name}`, page, (await can(user, 'products', 'approve', ctx)).allowed, nameThem(await holders(ctx, 'products', 'approve'), 'approve')) : act('release', 'New release', page);
  } else if (environments.length && !last.current) {
    const to = environments[environments.findIndex(e => e.name === current?.name) + 1];
    checks = to.approval ? await gate() : null;
    next = checks && !checks.ready ? act('gate', 'Ready to go live?', `/p/${p.id}/go-live?product=${encodeURIComponent(row.product!)}`, mayRelease || mayEdit, releasers)
      : await (async () => { const st = stages.find(s => s.name === to.name); const mine = mayRelease && await mayPromote(p.workspaceId, p.id, st, user);
        return act('promote', set ? `Promote to ${to.name}` : `Put live in ${to.name}`, page, mine, nameThem(promotersOf(st).length ? promotersOf(st) : await holders(ctx, 'release', 'release'), 'release')); })();
  }

  const steps: Record<StepId, Step> = {
    data: step([...(reads ? [] : [terms.length ? 'No rule reads any data yet' : 'No data in this project yet']), ...(asked.length ? [`${list(asked)} ${are(asked.length)} asked for and not here yet`] : [])], asked.length ? integrators : editors),
    reasons: step(reasons ? [] : ['No reasons yet'], editors),
    steps: step(t.shape !== 'steps' || t.stages.length ? [] : ['No steps yet'], editors),
    rules: step([...(items.length ? [] : ['No rules yet']), ...(empty.length ? [`No rule in ${list(empty)}`] : []), ...(noLines.length ? [`${list(noLines)} ${are(noLines.length)} empty`] : [])], editors),
    cases: step(!tests.total ? ['No test cases yet'] : !tests.run ? ['The test cases have not been run'] : tests.pass < tests.total ? [`${tests.total - tests.pass} of ${tests.total} test cases do not pass`] : [], editors),
    approval: step([...(items.length ? [] : ['Nothing to approve yet']), ...(changed.length ? [`${list(changed.map(i => i.name))} ${are(changed.length)} not sent for approval`] : []), ...(waiting.length ? [`${list(waiting.map(i => i.name))} ${waiting.length === 1 ? 'waits' : 'wait'} for approval`] : [])], approvalOn),
    golive: step(golive, next?.allowed ? 'you' : next?.waitingOn || releasers),
  };
  const open = changed.length || waiting.length || !items.length;
  const state = waiting.length ? 'review' : open ? (tests.run ? 'testing' : 'draft') : current ? 'live' : holding ? 'released' : 'approved';
  const LABEL = { draft: 'Draft', testing: 'Testing', review: 'In review', approved: 'Approved', released: 'Released', live: `Live in ${current?.name}` } as const;
  const waitsAt = state === 'review' || state === 'draft' || state === 'testing' ? STEPS.find(s => s !== 'golive' && !steps[s].done) : 'golive';
  return {
    topicId: row.id, projectId: p.id, product: row.product, steps,
    // an earlier version can be live while a change is on its way: said next to the state, never instead of it
    state: { key: state, label: LABEL[state], environment: current?.name ?? null, liveIn: state !== 'live' && live ? live.name : null, waitingOn: state === 'live' && !golive.length ? null : steps[waitsAt || 'approval'].waitingOn },
    notReleased: notReleased.map(i => ({ id: i.id, kind: i.kind, name: i.name, version: i.approved!.version })),
    release: holding ? { id: holding.id, name: holding.name, createdAt: holding.createdAt } : null,
    environments, promotionPath: set, checks, next, may: { edit: mayEdit, submit: maySubmit, release: mayRelease },
    approvers: await approvers([...waiting, ...changed]),                          // who decides what is sent, by team name
  };
}

// ---------------------------------------------------------------------------------------------- the home feed
/** For the people who release: approved content no release holds, and the newest release on its way to the next environment. */
export async function releaseWork(projects: { id: string; name: string; workspaceId: string }[], user: AuthUser) {
  const toRelease: any[] = [], toPromote: any[] = [];
  const settings = new Map<string, any>();
  await Promise.all(projects.map(async p => {
    if (!(await can(user, 'release', 'release', { workspaceId: p.workspaceId, projectId: p.id })).allowed) return;
    if (!settings.has(p.workspaceId)) settings.set(p.workspaceId, prisma.workspace.findUnique({ where: { id: p.workspaceId }, select: { settings: true } }));
    const [items, releases, topics, { stages, envs, set }] = await Promise.all([itemsOf({ projectId: p.id }), releasesOf(p.id),
      prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, select: { id: true, name: true, product: true } }), pathOf(p.id, (await settings.get(p.workspaceId))?.settings)]);
    const out = releases.filter(r => r.status === 'PUBLISHED'); const newest = out.find(r => !r.unit);
    const of = new Map(topics.map(t => [t.id, t]));
    const free = items.filter(i => i.approved && !i.approved.asIs && (!i.topicId || of.has(i.topicId))).filter(i => {
      if (newest && holds(newest, i) === 'same') return false;
      const t = i.topicId ? of.get(i.topicId) : null;                                              // or in the newest release of its own unit
      const own = out.find(r => r.unit && (t && r.unit === `product:${t.product || t.name}` || r.unit.split(':')[1] === i.slug));
      return !(own && holds(own, i) === 'same');
    });
    if (free.length) toRelease.push({ projectId: p.id, project: p.name, count: free.length, items: free.slice(0, 5).map(i => i.name),
      products: Array.from(new Map(free.filter(i => i.topicId).map(i => [i.topicId!, { id: i.topicId!, name: of.get(i.topicId!)!.name }])).values()) });
    if (!newest || !set) return;
    const at = stages.reduce((a, s, k) => (envFor(envs, s.name)?.releaseId === newest.id ? k : a), -1); const to = stages[at + 1];
    if (to && await mayPromote(p.workspaceId, p.id, to, user)) toPromote.push({ projectId: p.id, project: p.name, releaseId: newest.id, release: newest.name, createdAt: newest.createdAt, from: at >= 0 ? stages[at].name : null, to: to.name });
  }));
  return { toRelease, toPromote };
}
