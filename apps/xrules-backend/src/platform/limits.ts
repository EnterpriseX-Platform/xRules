// Limits that hold for every decision of a product, or of all products of a project: who writes them, how they are approved, and which are live.
// Only `live` is ever applied (limits-run.ts); an edit is a draft until somebody else approved it. A release neither holds nor changes limits.
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertEdit, assertEditItem, assertProjectAccess, assertView } from '../services/_access.js';
import { inputsVisible, topicArea, type AreaRef } from '../services/access.service.js';
import { assertViewItem, onlySeen } from '../services/view.js';
import { assertNotFrozen } from '../services/freeze.js';
import { AppError, ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { applyLimits, inForce, isApproval, unplaced, type Limit, type LimitContent, type LimitReason } from './limits-run.js';

const governance = () => import('../services/governance.service.js');
/** The approved limits of a product, its own and those of its project; one that starts later is in it, one that ended is not. */
export async function limitsFor(projectId: string, topicId: string): Promise<Limit[]> {
  const rows = await prisma.decisionLimit.findMany({ where: { projectId, deletedAt: null, OR: [{ topicId: null }, { topicId }] }, select: { id: true, live: true }, orderBy: { id: 'asc' } });
  return rows.filter(r => r.live && !(r.live as any).retired).map(r => ({ ...(r.live as unknown as LimitContent), id: r.id }));
}

// ---------------------------------------------------------------- whose it is
const TOPIC = { id: true, name: true, product: true, projectId: true } as const;
/** The products a limit reaches. */
const productsOf = (l: { projectId: string; topicId: string | null }) => prisma.topic.findMany({ where: { projectId: l.projectId, deletedAt: null, ...(l.topicId && { id: l.topicId }) }, select: TOPIC, orderBy: { createdAt: 'asc' } });
/** Where a right on a limit is asked: on every product it reaches, because one team may only change some of them. */
export async function reachedBy(id: string): Promise<AreaRef[]> {
  const l = await prisma.decisionLimit.findUnique({ where: { id }, select: { projectId: true, topicId: true } }); if (!l) return [{ area: 'products' }];
  const of = (await productsOf(l)).map(topicArea); return of.length ? of : [{ area: 'products', projectId: l.projectId, product: null }];
}
/** May this person write a limit that reaches these products? */
async function assertWrites(l: { projectId: string; topicId: string | null }, user: AuthUser) {
  if (l.topicId) { await assertEditItem('topic', l.topicId, user); return; }
  await assertEdit(l.projectId, user, 'products'); for (const t of await productsOf(l)) await assertEditItem('topic', t.id, user);
}
const may = (check: Promise<any>) => check.then(() => true, (e: any) => { if ([403, 404].includes(Number(e?.statusCode))) return false; throw e; });
/** One limit, for somebody who may see what it is about; for another organization it does not exist. */
async function load(id: string, user: AuthUser) {
  const l = await prisma.decisionLimit.findFirst({ where: { id: String(id || ''), deletedAt: null } }); if (!l) throw new NotFoundError('Limit');
  const t = l.topicId ? await prisma.topic.findFirst({ where: { id: l.topicId, deletedAt: null }, select: TOPIC }) : null; if (l.topicId && !t) throw new NotFoundError('Limit');
  await assertProjectAccess(l.projectId, user).catch((e: any) => { throw e?.statusCode === 404 ? new NotFoundError('Limit') : e; });
  await (t ? assertViewItem('topic', t.id, user) : assertView(l.projectId, user, 'products'));
  return l;
}
/** One that waits for approval stays as it was sent. */
async function assertFree(l: { id: string; draft: any; live: any }) {
  const r = await prisma.reviewRequest.findFirst({ where: { targetType: 'limit', targetId: l.id, status: 'PENDING' }, select: { submittedBy: true } }); if (!r) return;
  throw new AppError('LOCKED_PENDING_APPROVAL', `"${(l.draft || l.live)?.name}" is waiting for approval and cannot be changed: ${r.submittedBy} asked for it. To change it, ${r.submittedBy} or an administrator withdraws the request in Approvals first`, 409);
}
const said = (c: any) => { if (!c) return null; const { reads: _r, ...rest } = c; return rest; };
const log = async (l: { id: string; projectId: string }, user: AuthUser, action: string, meta: any) => (await governance()).audit(l.projectId, user, action, 'limit', l.id, meta);

// ---------------------------------------------------------------- what is written
export type LimitInput = { name?: any; when?: any; effect?: any; reasonCode?: any; startsAt?: any; owner?: any };
const RULE = { projectId: true, definition: true } as const;
/** What the products say about themselves: the words their steps work out, their outcomes, and what they answer when nothing speaks against it. */
async function saidBy(products: { id: string }[]) {
  const ids = products.map(t => t.id); const here = { topicId: { in: ids } };
  const [rules, flows, topics] = await Promise.all([prisma.rule.findMany({ where: { ...here, status: { not: 'ARCHIVED' as any } }, select: RULE }), prisma.flow.findMany({ where: here, select: { outputSchema: true } }), prisma.topic.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, settings: true } })]);
  const { madeBy, topicSettings } = await import('./topic-run.js'); const sets = topics.map(t => ({ name: t.name, ...topicSettings(t) }));
  return { sets, made: [...madeBy(rules, flows), ...sets.flatMap(s => Object.values(s.outputs)).filter((x): x is string => !!x)] };
}
async function startOf(projectId: string, v: any): Promise<string | null> {
  const s = String(v ?? '').trim(); if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { const { startOf: begins, zoneOf } = await import('./decision-day.js'); const day = new Date(`${s}T00:00:00Z`); if (!isNaN(+day) && day.toISOString().startsWith(s)) return begins(s, await zoneOf(projectId)).toISOString(); }
  const at = /^\d{4}-\d{2}-\d{2}T/.test(s) ? new Date(s) : new Date(NaN); if (isNaN(+at)) throw new ValidationError('Starts is not a date'); return at.toISOString();
}
async function reasonOf(projectId: string, code: any): Promise<LimitReason | null> {
  const c = String(code ?? '').trim(); if (!c) return null;
  const r = await prisma.reasonCode.findFirst({ where: { projectId, code: c, deletedAt: null }, select: { code: true, text: true, outcome: true, result: true, priority: true } }); if (!r) throw new ValidationError(`"${c}" is not a reason of this project`);
  return { code: r.code, text: r.text || r.code, outcome: String(r.outcome || 'Decline'), result: r.result || null, priority: Number(r.priority) || 0 };
}
/** The whole content from what was sent, on top of what is there. */
async function contentOf(l: { id?: string; projectId: string; topicId: string | null }, was: LimitContent | null, d: LimitInput, user: AuthUser): Promise<{ content: LimitContent; warnings: string[] }> {
  const name = String(d.name ?? was?.name ?? '').trim(); if (!name) throw new ValidationError('Give the limit a name'); if (name.length > 120) throw new ValidationError('The name is longer than 120 characters');
  const others = await prisma.decisionLimit.findMany({ where: { projectId: l.projectId, deletedAt: null }, select: { id: true, draft: true, live: true } });
  const taken = (c: any) => !!c && !c.retired && String(c.name).trim().toLowerCase() === name.toLowerCase(); if (others.some(o => o.id !== l.id && (taken(o.draft) || taken(o.live)))) throw new ValidationError(`There is a limit named "${name}" already`);
  const effect = d.effect ?? was?.effect ?? 'record'; if (effect !== 'record' && effect !== 'enforce') throw new ValidationError('effect is record or enforce');
  const when = String(d.when ?? was?.when ?? '').trim(); if (when.length > 2000) throw new ValidationError('The condition is longer than 2,000 characters');
  const reason = d.reasonCode === undefined ? was?.reason ?? null : await reasonOf(l.projectId, d.reasonCode);
  const owner = String(d.owner ?? was?.owner ?? user.userId); const p = await prisma.project.findUnique({ where: { id: l.projectId }, select: { workspaceId: true } });
  if (owner !== was?.owner && !(await prisma.workspaceMember.findFirst({ where: { workspaceId: p!.workspaceId, userId: owner }, select: { userId: true } }))) throw new ValidationError('The owner is not a member of this organization');
  const products = await productsOf(l), { sets, made } = await saidBy(products); const [{ readsOf }, { wordPaths }] = await Promise.all([import('./limit-words.js'), import('../services/execute.service.js')]);
  const { reads, unknown } = readsOf(when, await wordPaths(l.projectId), made); const warnings = unknown.map(w => `"${w}" is not a data field, and no step works it out: without a value for it the limit is not looked at`);
  if (effect === 'enforce') {
    if (!reason) throw new ValidationError('Choose the reason the decision gets when the limit changes it');
    const same = sets.find(s => isApproval(reason.outcome, s.noReason.outcome)); if (same || isApproval(reason.outcome)) throw new ValidationError(`The outcome of ${reason.code} is "${reason.outcome}"${same && !isApproval(reason.outcome) ? `, which ${same.name} answers when nothing speaks against it` : ''}: a limit needs one that declines or sends to a person`);
    for (const s of sets) { const open = unplaced(s.outcomes).filter(o => o.toLowerCase() !== reason.outcome.toLowerCase()); if (open.length) warnings.push(`${s.name}: the limit also changes a decision that is ${open.map(o => `"${o}"`).join(' or ')}`); }
  }
  return { content: { name, when, effect, reason, startsAt: d.startsAt === undefined ? was?.startsAt ?? null : await startOf(l.projectId, d.startsAt), owner, reads }, warnings };
}
const json = (c: LimitContent) => c as unknown as Prisma.InputJsonValue;

// ---------------------------------------------------------------- the list
export type LimitState = 'Draft' | 'Waiting' | 'Live' | 'Starts later' | 'Live with changes' | 'Ended';
const stateOf = (l: { draft: any; live: any }, waits: boolean): LimitState => (waits ? 'Waiting' : !l.live || (l.live.retired && l.draft) ? 'Draft' : l.draft ? 'Live with changes' : l.live.retired ? 'Ended' : inForce(l.live) ? 'Live' : 'Starts later');
/** What the pages show of these limits. */
async function shown(rows: any[], user: AuthUser) {
  const ids = rows.map(r => r.id); const topicIds = rows.map(r => r.topicId).filter(Boolean) as string[]; const owners = [...new Set(rows.map(r => (r.draft || r.live)?.owner).filter(Boolean).map(String))];
  const [asked, topics, people] = await Promise.all([
    ids.length ? prisma.reviewRequest.findMany({ where: { targetType: 'limit', targetId: { in: ids }, status: 'PENDING' }, select: { id: true, targetId: true } }) : [],
    topicIds.length ? prisma.topic.findMany({ where: { id: { in: topicIds } }, select: TOPIC }) : [],
    owners.length ? prisma.user.findMany({ where: { id: { in: owners } }, select: { id: true, name: true, email: true } }) : []]);
  const rights = new Map<string, Promise<boolean>>(); const mayEdit = (l: any) => { const k = `${l.projectId}|${l.topicId ?? ''}`; if (!rights.has(k)) rights.set(k, may(assertWrites(l, user))); return rights.get(k)!; };
  return Promise.all(rows.map(async l => {
    const reviewId = asked.find(r => r.targetId === l.id)?.id ?? null, who = people.find(u => u.id === (l.draft || l.live)?.owner), t = topics.find(x => x.id === l.topicId);
    return { id: l.id as string, projectId: l.projectId as string, topicId: (l.topicId ?? null) as string | null, product: t ? t.product || t.name : null, state: stateOf(l, !!reviewId), live: said(l.live), draft: said(l.draft), version: Number(l.version) || 0,
      ownerName: who ? who.name || who.email : null, mayEdit: await mayEdit(l), reviewId, updatedAt: l.updatedAt };
  }));
}
/** The limits of a project (topicId: those that reach this product). Those of a product somebody may not see are left out. */
export async function list(projectIdOrSlug: string, topicId: string | undefined, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user); const topic = topicId ? await prisma.topic.findFirst({ where: { id: topicId, projectId: p.id, deletedAt: null }, select: TOPIC }) : null; if (topicId && !topic) throw new NotFoundError('Product');
  const rows = await prisma.decisionLimit.findMany({ where: { projectId: p.id, deletedAt: null, ...(topic && { OR: [{ topicId: null }, { topicId: topic.id }] }) }, orderBy: { createdAt: 'asc' } });
  const seen = new Set((await onlySeen('topic', await productsOf({ projectId: p.id, topicId: null }), user)).map(t => t.id)); const all = rows.some(r => !r.topicId) && await may(assertView(p.id, user, 'products'));
  return { rows: await shown(rows.filter(r => (r.topicId ? seen.has(r.topicId) : all)), user) };
}
const one = async (id: string, user: AuthUser, warnings: string[] = []) => ({ ...(await shown([await prisma.decisionLimit.findUnique({ where: { id } })], user))[0], warnings });

// ---------------------------------------------------------------- change
/** What goes live takes the place of what is live: with a later start nothing would count in between. */
function assertNoGap(live: any, next: LimitContent) {
  if (live && inForce(live) && !next.retired && !inForce(next)) throw new ValidationError(`"${live.name}" is live, and with a later start it would not count until then. Add a new limit that starts later, and end this one once that has started`);
}
export async function create(d: LimitInput & { projectId?: any; topicId?: any }, user: AuthUser) {
  const p = await assertProjectAccess(String(d?.projectId || ''), user, 'write'); const topicId = d.topicId ? String(d.topicId) : null;
  if (topicId && !(await prisma.topic.findFirst({ where: { id: topicId, projectId: p.id, deletedAt: null }, select: { id: true } }))) throw new NotFoundError('Product');
  await assertWrites({ projectId: p.id, topicId }, user); await assertNotFrozen(p.id, user);
  const { content, warnings } = await contentOf({ projectId: p.id, topicId }, null, d, user);
  const l = await prisma.decisionLimit.create({ data: { projectId: p.id, topicId, draft: json(content), version: 0, createdById: user.userId, deletedAt: null } });
  await log(l, user, 'limit.create', { name: content.name, after: said(content) });
  return one(l.id, user, warnings);
}
/** It stays where it was made: another project or product that is sent along is refused, or the sender would believe that it moved. */
function assertSamePlace(l: { projectId: string; topicId: string | null }, d: { projectId?: any; topicId?: any }) {
  if ((d.projectId !== undefined && String(d.projectId) !== l.projectId) || (d.topicId !== undefined && (d.topicId ? String(d.topicId) : null) !== l.topicId)) throw new ValidationError('A limit cannot be moved to another product or project: add a new one there and end this one');
}
export async function update(id: string, d: LimitInput & { projectId?: any; topicId?: any }, user: AuthUser) {
  const l = await load(id, user); await assertWrites(l, user); assertSamePlace(l, d || {}); await assertFree(l); await assertNotFrozen(l.projectId, user);
  const was = (l.draft || l.live) as unknown as LimitContent | null; const { content, warnings } = await contentOf(l, was, d || {}, user); assertNoGap(l.live, content);
  await prisma.decisionLimit.update({ where: { id: l.id }, data: { draft: json(content) } });
  await log(l, user, 'limit.update', { name: content.name, before: said(was), after: said(content) });
  return one(l.id, user, warnings);
}
/** One that was never live goes; one that is live ends when somebody approved it. */
export async function remove(id: string, user: AuthUser): Promise<{ removed: boolean; reviewId?: string; live?: true }> {
  const l = await load(id, user); await assertWrites(l, user); await assertFree(l); await assertNotFrozen(l.projectId, user); const live = l.live as unknown as LimitContent | null; const name = ((l.draft || l.live) as any)?.name;
  if (!live || live.retired) { await prisma.decisionLimit.update({ where: { id: l.id }, data: { deletedAt: new Date() } }); await log(l, user, 'limit.remove', { name, before: said(l.draft || l.live) }); return { removed: true }; }
  const end: LimitContent = { ...live, retired: true };
  await prisma.decisionLimit.update({ where: { id: l.id }, data: { draft: json(end) } }); await log(l, user, 'limit.update', { name, before: said(l.draft || live), after: said(end) });
  const sent = await submit(l.id, undefined, user); return { removed: false, ...('reviewId' in sent ? { reviewId: sent.reviewId } : { live: true as const }) };
}
/** Takes a change back that is not sent, or was sent back: what is live stays. */
export async function discard(id: string, user: AuthUser) {
  const l = await load(id, user); await assertWrites(l, user); await assertFree(l); await assertNotFrozen(l.projectId, user); if (!l.live || !l.draft) throw new ValidationError('There is no change to take back');
  await prisma.decisionLimit.update({ where: { id: l.id }, data: { draft: Prisma.DbNull } });
  await log(l, user, 'limit.discard', { name: (l.live as any).name, before: said(l.draft), after: said(l.live) });
  return one(l.id, user);
}
/** Sent for approval, or live at once where the organization asks for none. */
export async function submit(id: string, note: string | undefined, user: AuthUser): Promise<{ reviewId: string } | { live: true }> {
  const l = await load(id, user); if (!l.draft) throw new ValidationError('There is nothing to approve: no change was made'); const draft = l.draft as unknown as LimitContent; assertNoGap(l.live, draft);
  const g = await governance(); const { assertCan } = await import('../services/access.service.js');
  if (!(await g.reviewRequired(l.projectId))) {
    await assertProjectAccess(l.projectId, user, 'write'); for (const at of await reachedBy(l.id)) await assertCan(user, at.area, 'submit', { ...at, projectId: l.projectId });
    await assertNotFrozen(l.projectId, user); await putLive(l.id, draft, user, false); return { live: true };
  }
  await assertFree(l);
  const r = await g.submit({ targetType: 'limit', targetId: l.id, note }, user); return { reviewId: r.id };
}
/** What the approver reads with the request: what the limit would have done lately. Sent all the same when that cannot be said, or not to who
 *  sends it, who reads it in the request too. */
export async function evidenceOf(id: string, user: AuthUser): Promise<{ limit: Tried } | undefined> {
  const l = await prisma.decisionLimit.findFirst({ where: { id, deletedAt: null } }); const draft = l?.draft as unknown as LimitContent | null | undefined; if (!l || !draft || draft.retired) return undefined;
  try { return { limit: await tryOn(l, draft, user) }; } catch (e: any) { if (!(e instanceof ForbiddenError)) console.error('[limits] not tried on the last decisions', id, e?.message || e); return undefined; }
}
/** What was approved goes live, with nothing but what was approved. */
export async function putLive(id: string, content: LimitContent, user: AuthUser, approved = true) {
  const l = await prisma.decisionLimit.findFirst({ where: { id, deletedAt: null } }); if (!l) throw new NotFoundError('Limit');
  if (!content?.reads) throw new ValidationError('This request holds no limit: send it again'); if (!content.retired) (await import('./limit-words.js')).assertReadable(content);
  assertNoGap(l.live, content);
  const live: LimitContent = { ...content, startsAt: content.startsAt ?? new Date().toISOString() };
  await prisma.decisionLimit.update({ where: { id: l.id }, data: { live: json(live), draft: Prisma.DbNull, version: (l.version || 0) + 1 } });
  await log(l, user, content.retired ? 'limit.end' : 'limit.live', { name: live.name, before: said(l.live), after: said(live), approved });
  (await import('./runner.js')).invalidateArtifacts();
}
/** For the request (governance.service.ts): `definition` is what is approved, the rest is there to be read. */
export async function snapshotOfLimit(id: string): Promise<{ projectId: string; title: string; snapshot: any }> {
  const l = await prisma.decisionLimit.findFirst({ where: { id, deletedAt: null } }); if (!l) throw new NotFoundError('Limit'); const draft = l.draft as unknown as LimitContent | null; if (!draft) throw new ValidationError('There is nothing to approve: no change was made');
  const products = (await productsOf(l)).map(t => ({ id: t.id, name: t.name, product: t.product }));
  return { projectId: l.projectId, title: draft.retired ? `End ${draft.name}` : draft.name, snapshot: { definition: draft, live: l.live, topicId: l.topicId, everyProduct: !l.topicId, products, version: (l.version || 0) + 1 } };
}

// ---------------------------------------------------------------- try
const DAYS = 30, EACH = 1000, IN_ALL = 5000;
export type Tried = { checked: number; over: number; turned: number; /** the condition gave no yes or no: enforced, there would have been no decision */ failed: number; products: { topicId: string; name: string; checked: number; over: number; turned: number; failed: number }[] };
/** How many of the last live decisions a limit would have broken, and how many it would have changed. A decision whose record misses a value the limit reads
 *  is not counted: an API can name its fields otherwise than the product does. Who may not see what decisions were made on gets no count of it either:
 *  asked often enough, it would tell the values. */
async function tryOn(at: { projectId: string; topicId: string | null }, content: LimitContent, user: AuthUser): Promise<Tried> {
  const [{ madeBy, RUN_WORDS, sentAs, topicSettings }, { runCalc }, { LIVE_TARGETS }, { inputOf }, { onDay }, { getter }, { ANSWER }] = await Promise.all([import('./topic-run.js'), import('../services/execute.service.js'), import('./decision-monitor.js'), import('./drift.js'), import('../services/table-eval.js'), import('../services/expr.js'), import('./limit-words.js')]);
  const l: Limit = { ...content, id: 'try', startsAt: null }, needs = content.reads.words.filter(w => !w.startsWith('@') && !content.reads.blanks.includes(w)); const products: Tried['products'] = []; let left = IN_ALL;
  for (const t of await productsOf(at)) {
    const rows = left > 0 ? await prisma.$queryRawUnsafe<{ at: Date; input: any; output: any }[]>(`SELECT e."createdAt" AS at, e.input, e.output FROM executions e LEFT JOIN flows f ON f.id = e."flowId"
      WHERE COALESCE(e.lineage->>'topicId', f."topicId") = $1 AND e."targetType" = ANY($2) AND e.status = 'SUCCESS' AND e."createdAt" >= (now() AT TIME ZONE 'UTC') - interval '${DAYS} days' ORDER BY e."createdAt" DESC LIMIT ${Math.min(EACH, left)}`, t.id, LIVE_TARGETS) : [];
    left -= rows.length; const n = { topicId: t.id, name: t.name, checked: 0, over: 0, turned: 0, failed: 0 }; products.push(n); if (!rows.length) continue;
    const [topic, rules, flows] = await Promise.all([prisma.topic.findUnique({ where: { id: t.id }, select: { settings: true } }), prisma.rule.findMany({ where: { topicId: t.id, status: { not: 'ARCHIVED' as any } }, select: RULE }), prisma.flow.findMany({ where: { topicId: t.id }, select: { outputSchema: true } })]);
    const set = topicSettings(topic), made = madeBy(rules, flows);
    const open = await inputsVisible(user, { lineage: { topicId: t.id } }), results = open ? [] : [...made, ...Object.values(set.outputs), ...RUN_WORDS, ...ANSWER];
    if (!open && !content.reads.words.every(w => results.some(x => x && (w === x || w.startsWith(`${x}.`))))) throw new ForbiddenError(`The condition reads what decisions of ${t.name} were made on, which you may not see. A condition on results only can be tried`);
    for (const r of rows) {
      const body = r.output?.__apiResponse ? r.output.body : r.output, ctx = open ? inputOf(r.input) : {}; if (!body || typeof body !== 'object' || !ctx || typeof ctx !== 'object') continue;
      const final = { ...(body.outputs && typeof body.outputs === 'object' ? body.outputs : {}), ...body }, read = getter({ ...ctx, ...final }); if (needs.some(w => [undefined, null, ''].includes(read(w)))) continue;
      const { trace } = onDay({ asOf: new Date(r.at), by: 'case' }, () => applyLimits([l], { ctx, final, set, made }, { runCalc, sentAs })); if (trace && !trace.limits.length) { n.failed++; continue; }
      n.checked++; if (trace) { n.over++; if (trace.turned) n.turned++; }
    }
  }
  const sum = (k: 'checked' | 'over' | 'turned' | 'failed') => products.reduce((s, x) => s + x[k], 0); return { checked: sum('checked'), over: sum('over'), turned: sum('turned'), failed: sum('failed'), products };
}
/** The same for the form, before anything is saved: for who may write the limit. */
export async function tryLimit(d: LimitInput & { projectId?: any; topicId?: any }, user: AuthUser): Promise<Tried & { warnings: string[] }> {
  const p = await assertProjectAccess(String(d?.projectId || ''), user, 'write'); const topicId = d.topicId ? String(d.topicId) : null;
  if (topicId && !(await prisma.topic.findFirst({ where: { id: topicId, projectId: p.id, deletedAt: null }, select: { id: true } }))) throw new NotFoundError('Product');
  await assertWrites({ projectId: p.id, topicId }, user);
  const { content, warnings } = await contentOf({ projectId: p.id, topicId }, null, { ...d, name: `try ${user.userId}` }, user);
  return { ...(await tryOn({ projectId: p.id, topicId }, content, user)), warnings };
}
