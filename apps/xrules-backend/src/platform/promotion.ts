// The promotion path (Settings › Release path): which environments a release goes through, in what order, who may put it there
// and when. One set of rules for promoting a release, pinning it to an environment and putting a release unit live.
import { prisma } from '../config/database.js';
import { ForbiddenError, ValidationError } from '../utils/errors.js';
import { localStamp } from '../utils/stamp.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertRight } from './teams.js';

/** `promoters` = names of teams or e-mail addresses, comma separated; empty = anyone with the release right. */
export interface Stage { name: string; approval?: boolean; gateTests?: boolean; promoters?: string; freeze?: string }

/** The project's promotion path: its own, else the organization's, else none. */
export async function pathOf(projectId: string): Promise<Stage[]> {
  const p = await prisma.project.findUnique({ where: { id: projectId }, select: { workspace: { select: { settings: true } } } });
  const st: any = p?.workspace?.settings || {};
  return st.promotionPathByProject?.[projectId] || st.promotionPath || [];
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

/**
 * The one check before a release of the whole project goes into an environment (promote and pin): the release right, not revoked,
 * and when the environment is a stage of the path: open for this person today, live in the stage before it, every product ready
 * to go live where the stage needs approval, and no test that passed before fails now. A release that ran in this environment before
 * goes back at once: the order and the checks of today's drafts say nothing about it.
 */
export async function assertReleaseMove(rel: { id: string; name: string; projectId: string; status: string; manifest: any }, env: { id?: string; name: string; slug: string }, user: AuthUser) {
  const p = await assertProjectReleaser(rel.projectId, user, rel.manifest);
  if (rel.status === 'REVOKED') throw new ValidationError(`${rel.name} is revoked: undo the revoke first`);
  if (rel.manifest?.format === 'xrules-unit-release') throw new ValidationError(`${rel.name} is the release of one unit: put it live from Release units`);
  const path = await pathOf(p.id); const i = placeOf(path, env);
  if (i < 0) return { stage: null, tests: null };
  const stage = path[i];
  await assertStageOpen(p.id, stage, user);
  if (await ranHere(p.workspaceId, rel, env)) return { stage, tests: { ok: true, total: 0, passed: 0, regressions: 0 } };
  if (i > 0) {
    const before = path[i - 1]; const pe = (await prisma.environment.findMany({ where: { projectId: p.id } })).find(e => placeOf(path, e) === i - 1);
    if (pe?.releaseId !== rel.id) throw new ValidationError(`${rel.name} is not live in ${before.name} yet: promote it there first`);
  }
  // a stage that needs approval also needs every product of the project to be Ready to go live (the go-live checks)
  if (stage.approval) {
    const products = Array.from(new Set((await prisma.topic.findMany({ where: { projectId: p.id, deletedAt: null }, select: { product: true } })).map(t => t.product).filter(Boolean))) as string[];
    const { assertReady } = await import('./gate.js');
    for (const pr of products) { try { await assertReady(p.id, pr); } catch (e: any) { throw new ValidationError(`${stage.name} needs ${pr} to pass Ready to go live: ${e?.message || e}`); } }
  }
  const tests = stage.gateTests === false ? { ok: true, total: 0, passed: 0, regressions: 0 } : await (await import('./ops.js')).runSuites(p.id, user, 'regressions');
  if (!tests.ok) throw new ValidationError(`Tests regressed: ${tests.regressions} case${tests.regressions === 1 ? '' : 's'} that passed before fail now`);
  return { stage, tests };
}
