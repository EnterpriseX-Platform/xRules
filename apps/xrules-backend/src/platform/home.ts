// What each person can act on: products and failing tests for those who change them, changes to approve, approved content
// to release and releases to promote for those who release, data requests and API errors for those who work on integration.
// Nobody gets an item they cannot do anything about. The launcher, the bell and My work read this one call.
import { prisma } from '../config/database.js';
import { LIVE } from './decision-record.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { isCard } from '../services/access.service.js';
import type { Area } from '../services/access.service.js';
import { isLimited, mayView, mayViewIds } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { rightsFor } from './teams.js';
import { testsFor } from './topics.js';

/** The projects this person can open, not every project of the organization. */
async function projectIds(user: AuthUser) {
  const ids = await (await import('./scope.js')).projectScope('_all', user);
  return prisma.project.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, name: true, workspaceId: true, kind: true, visibility: true } });
}

export async function home(user: AuthUser) {
  const ps = await projectIds(user); const ids = ps.map(p => p.id); const pname = new Map(ps.map(p => [p.id, p.name]));
  const me = user.email || user.userId; const may = await rightsFor(ps, user);
  const itIds = ids.filter(id => may.edit(id, 'integration'));                                      // as closeRequest asks it
  const [all, failing, pend, mine, requests, errors] = await Promise.all([
    prisma.topic.findMany({ where: { projectId: { in: ids }, deletedAt: null }, orderBy: { updatedAt: 'desc' }, select: { id: true, name: true, goal: true, product: true, projectId: true, updatedAt: true, shape: true } }),
    prisma.testCase.findMany({ where: { projectId: { in: ids }, deletedAt: null, lastStatus: 'FAIL' }, orderBy: { updatedAt: 'desc' }, take: 2000, select: { id: true, name: true, targetType: true, targetId: true, projectId: true, updatedAt: true } }),
    (await import('../services/governance.service.js')).pending('_all', user),
    prisma.reviewRequest.findMany({ where: { projectId: { in: ids }, OR: [{ submittedById: user.userId }, { submittedById: null, submittedBy: me }] }, orderBy: { createdAt: 'desc' }, take: 8 }),
    itIds.length ? prisma.dataRequest.findMany({ where: { projectId: { in: itIds }, deletedAt: null, status: 'OPEN' }, orderBy: { createdAt: 'asc' }, take: 20 }) : [],
    !itIds.length ? [] : prisma.execution.findMany({ where: { OR: [{ rule: { projectId: { in: itIds } } }, { flow: { projectId: { in: itIds } } }, { projectId: { in: itIds } }], AND: LIVE.AND, status: 'FAILED' as any, createdAt: { gte: new Date(Date.now() - 7 * 864e5) } }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, error: true, createdAt: true, ruleId: true, flowId: true, projectId: true, lineage: true, rule: { select: { name: true, projectId: true } }, flow: { select: { name: true, projectId: true } } } }).catch(() => []),
  ]);
  const idsOf = (tt: string) => Array.from(new Set(failing.filter(f => f.targetType === tt).map(f => f.targetId!)));
  const [frules, fflows] = await Promise.all([prisma.rule.findMany({ where: { id: { in: idsOf('rule') } }, select: { id: true, name: true, type: true, topicId: true, library: true, outputSchema: true } }), prisma.flow.findMany({ where: { id: { in: idsOf('decision_flow') } }, select: { id: true, name: true, kind: true, topicId: true } })]);
  const failingIn = new Set([...idsOf('topic'), ...[...frules, ...fflows].map(x => x.topicId!)]); const ftopics = all.filter(t => failingIn.has(t.id));
  // the thing being tested, with the area whose people can fix it
  const product = new Map(ftopics.map(t => [t.id, t.product]));
  const rn = new Map<string, { name: string; area: Area; product?: string | null }>([
    ...frules.map(r => [r.id, { name: r.name, area: isCard(r) ? 'models' : r.topicId ? 'products' : 'shared_rules', product: product.get(r.topicId!) }] as [string, any]),
    ...fflows.map(f => [f.id, { name: f.name, area: f.topicId && f.kind === 'DECISION' ? 'products' : 'integration', product: product.get(f.topicId!) }] as [string, any]),
    ...ftopics.map(t => [t.id, { name: t.name, area: 'products', product: t.product }] as [string, any])]);
  // one line per thing being tested, not one per failing case
  const byTarget = new Map<string, any>();
  for (const f of failing) { const k = `${f.targetType}:${f.targetId}`; const g = byTarget.get(k); if (g) { g.count++; continue; } byTarget.set(k, { ...f, count: 1 }); }
  // per topic: state and tests, so the home table reads without opening each one
  const inTopics = { where: { topicId: { in: all.map(t => t.id) }, status: { not: 'ARCHIVED' as any } }, select: { id: true, topicId: true, status: true, reviewState: true } };
  const [arules, aflows] = await Promise.all([prisma.rule.findMany(inTopics), prisma.flow.findMany(inTopics)]);
  // a product that is waiting itself (steps, settings, reasons, lists) is in review as well
  const asked = new Set(pend.rows.filter(r => r.targetType === 'topic').map(r => r.targetId)); const isLive = (i: any) => String(i.status).toUpperCase() === 'PUBLISHED';
  const itemsIn = new Map<string, any[]>(all.map(t => [t.id, []])); for (const i of [...arules, ...aflows]) itemsIn.get(i.topicId!)?.push(i);
  // the products changed last, and every one with open work: a draft, a review or a failing case
  const seen = await mayView('topic', all, user);
  const topics = all.filter(t => seen(t.id)).filter((t, i) => i < 12 || failingIn.has(t.id) || asked.has(t.id) || !itemsIn.get(t.id)!.length || itemsIn.get(t.id)!.some(x => !isLive(x) || x.reviewState === 'PENDING'));
  const tids = topics.map(t => t.id), shown = new Set(tids); const trules = arules.filter(r => shown.has(r.topicId!)), tflows = aflows.filter(f => shown.has(f.topicId!));
  const rt = await testsFor('rule', trules.map(r => r.id)); const ft = await testsFor('decision_flow', tflows.map(f => f.id)); const tt = await testsFor('topic', tids);
  const sum = (t: any) => {
    const items = itemsIn.get(t.id)!; const ts = [...items.map(i => rt.get(i.id) || ft.get(i.id)), tt.get(t.id)].filter(Boolean) as any[];
    // live when anything in it is live; unpublished edits on a live product are counted, not shown as Draft
    const state = !items.length ? 'empty' : asked.has(t.id) || items.some(i => i.reviewState === 'PENDING') ? 'review' : items.some(isLive) ? 'live' : 'draft';
    return { decisions: items.length, changes: items.some(isLive) ? items.filter(i => !isLive(i)).length : 0, state,
      tests: { total: ts.reduce((a, b) => a + b.total, 0), pass: ts.reduce((a, b) => a + b.pass, 0), fail: ts.reduce((a, b) => a + (b.fail || 0), 0) } };
  };
  const ready = await prisma.dataRequest.findMany({ where: { projectId: { in: ids }, deletedAt: null, status: { in: ['DONE', 'DECLINED'] }, requestedBy: me, doneAt: { gte: new Date(Date.now() - 14 * 864e5) } }, orderBy: { doneAt: 'desc' }, take: 10 }).catch(() => []);
  const waiting = await prisma.dataRequest.findMany({ where: { projectId: { in: ids }, deletedAt: null, status: 'OPEN', requestedBy: me }, orderBy: { createdAt: 'asc' }, take: 20 });
  const steps = await (await import('./library.js')).behind(ids).catch(() => []); const maySee = await mayViewIds('rule', steps.map(b => b.ruleId), user); const behind = steps.filter(b => maySee(b.ruleId));
  const fixable = []; for (const f of byTarget.values()) { const x = rn.get(f.targetId!); if (x && may.edit(f.projectId!, x.area, { product: x.product })) fixable.push({ ...f, target: x.name, project: pname.get(f.projectId!) }); }
  const { toRelease, toPromote } = await (await import('./journey.js')).releaseWork(ps.filter(p => p.kind !== 'INTEGRATION'), may);
  // a move that waits for approval is with the approver now
  const moving = new Set(pend.rows.filter(r => r.targetType === 'release_promote').map(r => r.targetId));
  const fixSessions = await endedFixSessions(user, ps, pname);
  // a product called by its id: the failed call names it, whether or not it is among those above
  const called = (errors as any[]).filter(e => !e.ruleId && !e.flowId).map(e => e.lineage?.topicId).filter(Boolean);
  const calledProducts = new Map(called.length ? (await prisma.topic.findMany({ where: { id: { in: called } }, select: { id: true, name: true } })).map(t => [t.id, t.name]) : []);
  return {
    fixSessions,
    libraryBehind: behind.map(b => ({ ...b, project: pname.get(b.projectId) })),
    topics: topics.map(t => ({ id: t.id, name: t.name, goal: t.goal, projectId: t.projectId, project: pname.get(t.projectId), updatedAt: t.updatedAt, shape: t.shape, ...sum(t) })),
    dataReady: (ready as any[]).map(d => ({ id: d.id, term: d.term, projectId: d.projectId, project: pname.get(d.projectId), createdAt: d.createdAt, status: d.status, doneBy: d.doneBy, doneAt: d.doneAt, answer: d.answer })),
    failingTests: fixable,
    toRelease, toPromote: toPromote.filter((r: any) => !moving.has(r.releaseId)),
    toApprove: pend.toDecide.map(r => ({ id: r.id, title: r.title, targetType: r.targetType, targetId: r.targetId, projectId: r.projectId, project: pname.get(r.projectId), submittedBy: r.submittedBy, createdAt: r.createdAt })),
    myRequests: mine.map(r => ({ id: r.id, title: r.title, status: r.status, projectId: r.projectId, project: pname.get(r.projectId), createdAt: r.createdAt, decidedAt: r.decidedAt, decisionNote: r.decisionNote })),
    dataRequests: requests.map(d => ({ ...d, project: pname.get(d.projectId) })),
    myDataRequests: waiting.map(d => ({ id: d.id, term: d.term, note: d.note, projectId: d.projectId, project: pname.get(d.projectId), createdAt: d.createdAt })),
    apiErrors: (errors as any[]).map(e => ({ id: e.id, error: e.error, at: e.createdAt, name: e.rule?.name || e.flow?.name || calledProducts.get(e.lineage?.topicId), projectId: e.rule?.projectId || e.flow?.projectId || e.projectId, kind: e.ruleId ? 'rule' : e.flowId ? 'flow' : 'product', targetId: e.ruleId || e.flowId || e.lineage?.topicId })),
  };
}

/** Fix sessions that changed something in a project of this person and ended in the last two weeks, for the owners named in their summary. */
async function endedFixSessions(user: AuthUser, projects: { id: string; workspaceId: string }[], name: Map<string, string>) {
  const rows = await prisma.auditLog.findMany({ where: { workspaceId: { in: Array.from(new Set(projects.map(p => p.workspaceId))) }, action: 'fixsession.summary', createdAt: { gte: new Date(Date.now() - 14 * 864e5) } }, orderBy: { createdAt: 'desc' }, take: 100, include: { user: { select: { email: true } } } });
  return rows.filter(r => { const d: any = r.details || {}; return r.userId !== user.userId && name.has(d.projectId) && (d.summary?.projects || []).some((p: any) => p.id === d.projectId && (p.owners || []).includes(user.email)); }).slice(0, 10)
    .map(r => { const d: any = r.details; return { id: r.resourceId, projectId: d.projectId as string, project: name.get(d.projectId), reason: d.reason as string, by: r.user?.email ?? null, endedAt: r.createdAt, actions: (d.summary?.changes || []).length as number }; });
}

export async function requestData(data: { projectId: string; term: string; path?: string; note?: string; sampleValue?: string; ruleId?: string; topicId?: string }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'write');
  const term = String(data.term || '').trim(); if (!term) throw new ValidationError('Say which data you need');
  return prisma.dataRequest.create({ data: { projectId: p.id, term, path: data.path || null, note: data.note?.trim() || null, sampleValue: data.sampleValue ?? null, ruleId: data.ruleId || null, topicId: data.topicId || null, requestedBy: user.email || user.userId } });
}
/** The data requests of a project: all of them for the people who work on integration, else the person's own and those for a product or a rule they may view. */
export async function listRequests(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user); const all = { where: { projectId: p.id, deletedAt: null }, orderBy: { createdAt: 'desc' as const } };
  if (!(await isLimited(p.id, user)) || (await rightsFor([p], user)).edit(p.id, 'integration')) return prisma.dataRequest.findMany({ ...all, take: 200 });
  const rows = await prisma.dataRequest.findMany(all); const me = user.email || user.userId;
  const topic = await mayViewIds('topic', rows.map(d => d.topicId), user), rule = await mayViewIds('rule', rows.map(d => d.ruleId), user);
  return rows.filter(d => d.requestedBy === me || (!!d.topicId && topic(d.topicId)) || (!!d.ruleId && rule(d.ruleId))).slice(0, 200);
}
/** Data is there, or will not come: said by the people who work on integration, to the person who asked. */
export async function closeRequest(id: string, data: { status?: 'DONE' | 'DECLINED'; answer?: string }, user: AuthUser) {
  const d = await prisma.dataRequest.findFirst({ where: { id, deletedAt: null } }); if (!d) throw new NotFoundError('Data request');
  await assertEdit(d.projectId, user, 'integration');
  const status = data.status === 'DECLINED' ? 'DECLINED' : 'DONE'; const answer = data.answer?.trim() || null;
  if (status === 'DECLINED' && !answer) throw new ValidationError('Say why the data cannot come');
  return prisma.dataRequest.update({ where: { id }, data: { status, answer, doneBy: user.email || user.userId, doneAt: new Date() } });
}
