// The promotion path (Settings › Release path): which environments a release goes through, in what order, who may put it there
// and when. One set of rules for promoting a release, pinning it to an environment and putting a release unit live.
import { prisma } from '../config/database.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { localStamp } from '../utils/stamp.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertRight } from './teams.js';
import { assertNotFrozen } from '../services/freeze.js';
import { noteOf, said, type MoveChecks } from './move-notes.js';
import { servingEnvironment } from './serving-env.js';
import { currentEnvironment } from '../modules/index.js';

/** `promoters` = names of teams or e-mail addresses, comma separated; empty = anyone with the release right. */
export interface Stage { name: string; approval?: boolean; gate?: StageGate; gateTests?: boolean; promoters?: string; freeze?: string }
/** What is checked before a release goes into a stage: nothing, the test cases, or every check of Ready to go live as well. */
export const GATES = ['none', 'tests', 'all'] as const;
export type StageGate = typeof GATES[number];
/** A path saved before `gate` said only whether tests are asked, and a tick at Approval asked for every check of Ready to go live. It is
 *  read as it was, for the last stage only: a load test or a rollback drill can only be done in the stages before it. */
export function gateOf(path: Stage[], i: number): StageGate {
  const s = path[i]; if (GATES.includes(s.gate as any)) return s.gate!;
  return s.approval && i === path.length - 1 ? 'all' : s.gateTests === false ? 'none' : 'tests';
}
/** A path with the gate of every stage, and gateTests for those who still read that. `settings` = of the organization: a tick at Approval from
 *  before `gate` asked for no second person, so it asks for one only where the organization needs approval. */
export const withGates = (path: Stage[], settings?: any): Stage[] => path.map((s, i) => { const gate = gateOf(path, i); const old = settings && !s.gate && (settings.requireApproval === false || process.env.XRULES_REQUIRE_REVIEW === '0');
  return { ...s, gate, gateTests: gate !== 'none', ...(old && s.approval && { approval: false }) }; });
/** The path as it is saved, from what was sent. */
export function cleanPath(stages: any[]): Stage[] {
  const out = stages.map((s: any) => ({ name: String(s?.name || '').trim(), approval: !!s?.approval, gate: s?.gate ?? undefined, gateTests: s?.gateTests !== false, promoters: String(s?.promoters || '').trim(), freeze: String(s?.freeze || '').trim() })).filter(s => s.name);
  const bad = out.find(s => s.gate !== undefined && !GATES.includes(s.gate)); if (bad) throw new ValidationError(`${bad.name}: the check before a stage is none, tests or all`);
  if (new Set(out.map(s => s.name.toUpperCase())).size !== out.length) throw new ValidationError('Stage names must be different');
  return withGates(out);
}

/** The project's promotion path: its own, else the organization's, else none. */
export async function pathOf(projectId: string): Promise<Stage[]> {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspace: { select: { settings: true } } } });
  const st: any = p?.workspace?.settings || {};
  return withGates(st.promotionPathByProject?.[projectId] || st.promotionPath || [], st);
}
/** "production" is PROD, as serving finds it (units.ts › cachedEnv). */
const norm = (s: any) => String(s || '').trim().toLowerCase().replace(/[\s_-]+/g, '-').replace(/^production$/, 'prod');
export const isNamed = (e: { name: string; slug: string }, name: string) => norm(e.name) === norm(name) || norm(e.slug) === norm(name);
/** Where an environment stands on the path; -1 = not on it, so it has no order. One that answers to two stages is the later one: serving finds it by either. */
export const placeOf = (path: Stage[], e: { name: string; slug: string }) => path.reduce((at, s, i) => (isNamed(e, s.name) ? i : at), -1);

const inFix = async (workspaceId: string, user: AuthUser) => !!(await (await import('../services/breakglass.service.js')).activeSession(workspaceId, user.userId).catch(() => null));

/**
 * May this person work with releases here: the release right for people in teams, an administrator of the project otherwise.
 * With `product` (what the release holds), a team that works for some products releases only those. A topic without a product
 * is of no team in particular, as for every other right: it limits nobody.
 */
export async function assertReleaser(projectId: string, user: AuthUser, product?: string | string[] | null) {
  const p = await assertRight(projectId, user, 'release', 'release');
  const of = (Array.isArray(product) ? product : [product]).filter(Boolean) as string[]; if (!of.length) return p;
  const { rightsIn, teamsOf } = await import('../services/access.service.js');
  const mine = await teamsOf(p.workspaceId, user); if (!mine.length) return p;
  const releasing = mine.filter(t => rightsIn(t, 'release').includes('release') && (!t.projects?.length || t.projects.includes(p.id)));
  let not = of.filter(x => !releasing.some(t => !t.products.length || t.products.includes(x))); if (!not.length) return p;
  const topics = await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, select: { product: true, name: true } });
  not = not.filter(x => !topics.some(t => !t.product && t.name === x) || topics.some(t => t.product === x)); if (releasing.length && !not.length) return p;
  // a fix session or testing mode is not limited by teams
  if (await inFix(p.workspaceId, user) || await (await import('../services/testmode.service.js')).sodBypass(user, p.workspaceId, `release:${not.join(', ')}`)) return p;
  throw new ForbiddenError(`${mine.map(t => t.name).join(', ')} cannot release ${not.join(', ')}`);
}

/** The same for a release of the whole project: it changes every product, those of the project now and those the release holds (`manifest`). */
export async function assertProjectReleaser(projectId: string, user: AuthUser, manifest?: any) {
  const p = await assertReleaser(projectId, user);
  const topics = await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, select: { product: true } });
  return assertReleaser(p.id, user, Array.from(new Set([...topics, ...(manifest?.bundle?.parts?.topics || [])].map(t => t.product).filter(Boolean).map(String))));
}

/** Is this stage open now, and for this person? A fix session passes both: that is what it is for. `anyone` = freeze days only. */
export async function assertStageOpen(projectId: string, stage: Stage, user: AuthUser, on = new Date(), anyone = false) {
  const ws = (await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } }))!.workspaceId;
  if (await inFix(ws, user)) return;
  const day = localStamp(on).slice(0, 10);
  if (String(stage.freeze || '').includes(day)) throw new ValidationError(`${stage.name} is frozen ${day === localStamp().slice(0, 10) ? 'today' : `on ${day}`} (${stage.freeze})`);
  const names = String(stage.promoters || '').split(/[,;\n]/).map(s => s.trim()).filter(Boolean);
  if (anyone || !names.length) return;
  const { teamsOf } = await import('../services/access.service.js');
  const mine = (await teamsOf(ws, user)).filter(t => !t.projects?.length || t.projects.includes(projectId)).map(t => t.name.toLowerCase());
  const me = String(user.email || '').toLowerCase();
  if (names.some(n => n.toLowerCase() === me || mine.includes(n.toLowerCase()))) return;
  if (await (await import('../services/testmode.service.js')).sodBypass(user, ws, `promoters of ${stage.name}`)) return;
  throw new ForbiddenError(`Only ${names.join(', ')} may promote to ${stage.name}`);
}

/** Did this release run in this environment before? The audit trail knows: put there (pinned, promoted, rolled back), or replaced there by another. */
async function ranHere(workspaceId: string, rel: { id: string; name: string }, env: { id?: string; name: string; slug: string }) {
  if (!env.id) return false;                                                 // not made yet
  const has = (key: string, equals: string) => ({ details: { path: [key], equals } });
  if (await prisma.auditLog.findFirst({ where: { workspaceId, action: 'environment.pin', resourceId: env.id, OR: [has('releaseId', rel.id), has('from', rel.id), has('from', rel.name)] }, select: { id: true } })) return true;
  const moves = await prisma.auditLog.findMany({ where: { workspaceId, action: 'release.promote', OR: [{ resourceId: rel.id }, has('from', rel.id)] }, select: { resourceId: true, details: true } });
  return moves.some(m => { const d: any = m.details || {}; return d.environmentId ? d.environmentId === env.id : m.resourceId === rel.id && isNamed(env, String(d.to || '')); });
}

type Made = { id: string; createdAt: Date; manifest: any };
const made = (id: string): Promise<Made | null> => prisma.release.findUnique({ where: { id }, select: { id: true, createdAt: true, manifest: true } });
/** Does a roll back of the whole project go forward: to a release that never ran on this server and was made after the one that runs there?
 *  A roll back makes a release of its own, so what runs there counts as the one it went back to. Without a release there it always goes back. */
export async function rollsForward(rel: { id: string; name: string; projectId: string; createdAt: Date }): Promise<boolean> {
  const env = await servingEnvironment(rel.projectId, currentEnvironment()); if (!env?.releaseId || env.releaseId === rel.id) return false;
  const p = await prisma.project.findUniqueOrThrow({ where: { id: rel.projectId }, select: { workspaceId: true } }); if (await ranHere(p.workspaceId, rel, env)) return false;
  let runs: Made | null = await made(env.releaseId); const seen = new Set<string>();
  while (runs?.manifest?.rolledBackFrom && !seen.has(runs.id)) { seen.add(runs.id); const from: Made | null = await made(String(runs.manifest.rolledBackFrom)); if (!from) break; runs = from; }
  return !!runs && +new Date(rel.createdAt) > +new Date(runs.createdAt);
}

/** One test case that does not pass stops the move, with its name; how it did before does not count. */
function casesPass(stage: Stage, t: { total: number; failed: number; results: { name: string }[] }) {
  if (t.failed) throw new ValidationError(`${stage.name} needs the test cases to pass: ${t.failed} of ${t.total} fail${t.failed === 1 ? 's' : ''} (${t.results.slice(0, 3).map(r => r.name).join(', ')}${t.failed > 3 ? ', …' : ''})`);
}
async function productsReady(stage: Stage, projectId: string, products: string[]) {
  const { assertReady } = await import('./gate.js'); const passed: NonNullable<MoveChecks['products']> = [];
  for (const pr of products) { try { const sum = await assertReady(projectId, pr); passed.push({ product: pr, checks: sum.checks, passed: sum.passed }); } catch (e: any) { throw new ValidationError(`${stage.name} needs ${pr} to pass Ready to go live: ${e?.message || e}`); } }
  return passed;
}

type Rel = { id: string; name: string; projectId: string; status: string; manifest: any };
type Env = { id?: string; name: string; slug: string };
/**
 * The one check before a release of the whole project goes into an environment (promote and pin): the release right, not revoked,
 * and when the environment is a stage of the path: open for this person today, live in the stage before it, and what the stage asks for
 * (its gate). A stage ticked Approval is reached by a request that somebody else decides (askToMove): the person is checked when it is
 * asked for (`ask`), everything else again for the approver (`decide`, without running the cases) and when it happens (`apply`).
 * A release that ran in this environment before goes back at once: the order and the checks of today's drafts say nothing about it.
 * It goes back in a frozen project too, where no other release goes live unless this person, or `asker`, is named in the freeze.
 * `checks`: what was asked and how it stood, to keep with the move.
 */
export async function assertReleaseMove(rel: Rel, env: Env, user: AuthUser, step?: 'ask' | 'decide' | 'apply', asker?: string | null) {
  const asked = step === 'decide' || step === 'apply';
  const p = asked ? await prisma.project.findUniqueOrThrow({ where: { id: rel.projectId } }) : await assertProjectReleaser(rel.projectId, user, rel.manifest);
  if (rel.status === 'REVOKED') throw new ValidationError(`${rel.name} is revoked: undo the revoke first`);
  if (rel.manifest?.format === 'xrules-unit-release') throw new ValidationError(`${rel.name} is the release of one unit: put it live from Release units`);
  const back = await ranHere(p.workspaceId, rel, env); if (!back) await assertNotFrozen(p.id, user, { also: [asker] });
  const path = await pathOf(p.id); const i = placeOf(path, env);
  if (i < 0) return { stage: null, tests: null, checks: null };
  const stage = path[i]; const none = { ok: true, total: 0, passed: 0, regressions: 0 };
  await assertStageOpen(p.id, stage, user, new Date(), asked);
  const gate = gateOf(path, i); const checks: MoveChecks = { at: new Date().toISOString(), gate };
  if (back) return { stage, tests: none, checks: { ...checks, ranBefore: true as const } };
  if (i > 0) {
    const before = path[i - 1]; const pe = (await prisma.environment.findMany({ where: { projectId: p.id } })).find(e => placeOf(path, e) === i - 1);
    if (pe?.releaseId !== rel.id) throw new ValidationError(`${rel.name} is not live in ${before.name} yet: promote it there first`);
  }
  if (stage.approval && !step) throw new AppError('APPROVAL_NEEDED', `${stage.name} needs approval: ask for it, and somebody else decides`, 409);
  if (gate === 'all') checks.products = await productsReady(stage, p.id, Array.from(new Set((await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, select: { product: true } })).map(t => t.product).filter(Boolean))) as string[]);
  if (gate === 'none' || step === 'decide') return { stage, tests: none, checks };
  const tests = await (await import('./ops.js')).runSuites(p.id, user);
  casesPass(stage, tests); checks.tests = { total: tests.total, passed: tests.passed };
  return { stage, tests, checks };
}

/** Does this move wait for somebody else: a stage ticked Approval, for a release that did not run there before. */
export async function needsApproval(rel: Rel, env: Env) {
  const path = await pathOf(rel.projectId); const i = placeOf(path, env); if (i < 0 || !path[i].approval) return false;
  const p = await prisma.project.findUniqueOrThrow({ where: { id: rel.projectId }, select: { workspaceId: true } }); return !(await ranHere(p.workspaceId, rel, env));
}
/** The release, the stage and its environment (if it has one yet) of a move to the stage named `to`. */
async function moveOf(releaseId: string, to: string) {
  const rel = await prisma.release.findUnique({ where: { id: releaseId } }); if (!rel) throw new NotFoundError('Release');
  const path = await pathOf(rel.projectId); const i = placeOf(path, { name: to, slug: to }); if (i < 0) throw new ValidationError(path.length ? `Promote to ${path.map(s => s.name).join(', ')}` : 'Set up the release path first');
  const env = (await prisma.environment.findMany({ where: { projectId: rel.projectId } })).find(e => placeOf(path, e) === i);
  return { rel, stage: path[i], env, at: env || { name: path[i].name, slug: path[i].name } };
}
/** What a request to move a release says, after the person and the release passed every check of the stage. */
export async function askToMove(releaseId: string, to: string, user: AuthUser) {
  const m = await moveOf(releaseId, to); const { tests, checks } = await assertReleaseMove(m.rel, m.at, user, 'ask');
  if (!(await needsApproval(m.rel, m.at))) throw new ValidationError(`${m.stage.name} needs no approval for ${m.rel.name}: promote it`);
  const from = m.env?.releaseId ? await prisma.release.findUnique({ where: { id: m.env.releaseId }, select: { id: true, name: true } }) : null;
  return { projectId: m.rel.projectId, title: `${m.rel.name} to ${m.stage.name}`, snapshot: { stage: m.stage.name, release: m.rel.name, from: from?.id ?? null, fromName: from?.name ?? null }, evidence: { ...(tests!.total && { tests: { total: tests!.total, passed: tests!.passed } }), checks } };
}
/** Why a move that was asked for cannot happen now, if there is a reason. */
export async function assertMoveOpen(review: { targetId: string; submittedById?: string | null; snapshot?: any }, user: AuthUser) { const m = await moveOf(review.targetId, String(review.snapshot?.stage || '')); await assertReleaseMove(m.rel, m.at, user, 'decide', review.submittedById); }
/** The move was approved. */
export async function move(review: { targetId: string; submittedBy: string; submittedById?: string | null; note?: string | null; snapshot?: any }, user: AuthUser) {
  const { rel, stage, env, at } = await moveOf(review.targetId, String(review.snapshot?.stage || '')); const { checks } = await assertReleaseMove(rel, at, user, 'apply', review.submittedById);
  return place(rel, stage, env, user, said({ requestedBy: review.submittedBy, approvedBy: user.email || user.userId, note: noteOf(review.note), checks }));
}
/** Put a release into the environment of a stage; it is made when the project has none for it yet. */
export async function place(rel: Rel, stage: Stage, env: { id: string; releaseId: string | null } | undefined, user: AuthUser, more: any = {}) {
  const to = stage.name.toUpperCase(); env ||= await prisma.environment.create({ data: { projectId: rel.projectId, name: stage.name, slug: to.toLowerCase() } });
  await prisma.environment.update({ where: { id: env.id }, data: { releaseId: rel.id } });
  await (await import('../services/governance.service.js')).audit(rel.projectId, user, 'release.promote', 'release', rel.id, { to, environmentId: env.id, from: env.releaseId ?? null, ...more });
  return { release: rel.name, environment: to };
}

/**
 * The same gate for the release of one unit (platform/units.ts): its product passes what the stage asks for. Every check belongs to a
 * product, so another unit goes by the test cases of what it holds. One that ran here before goes back at once, and one from another
 * installation was checked there. `cases: false` = without running them (the Approve button reads this).
 * What it answers is kept with the go-live: what was asked, and how it stood.
 */
export async function assertUnitReady(rel: Rel, env: { name: string; slug: string; overrides?: any }, o: { cases?: boolean } = {}): Promise<MoveChecks | null> {
  const path = await pathOf(rel.projectId); const i = placeOf(path, env); const m = rel.manifest || {}; const gate = i < 0 ? 'none' : gateOf(path, i);
  if (i < 0) return null; const checks: MoveChecks = { at: new Date().toISOString(), gate };
  if (gate === 'none' || m.imported) return checks; if ((env.overrides?.units?.[m.unit]?.history || []).some((h: any) => h.releaseId === rel.id)) return { ...checks, ranBefore: true };
  if (gate === 'all' && m.kind === 'product') checks.products = await productsReady(path[i], rel.projectId, [m.key]);
  if (o.cases === false) return checks;
  const ids = (xs: any) => ((xs || []) as any[]).map(x => String(x.id)); const c = m.content || {};
  const cases = await prisma.testCase.findMany({ where: { projectId: rel.projectId, deletedAt: null, OR: [{ targetType: 'topic', targetId: { in: ids(c.topics) } }, { targetType: 'rule', targetId: { in: ids(c.rules) } }, { targetType: 'decision_flow', targetId: { in: ids(c.flows) } }] }, select: { id: true, name: true } });
  const { runCase } = await import('./testing.js'); const failed: { name: string }[] = [];
  for (const x of cases) if (!(await runCase(x.id).catch(() => null))?.pass) failed.push({ name: x.name });
  casesPass(path[i], { total: cases.length, failed: failed.length, results: failed }); checks.tests = { total: cases.length, passed: cases.length };
  return checks;
}
