// What each person can act on: products and failing tests for those who change them, changes to approve, approved content
// to release and releases to promote for those who release, data requests and API errors for those who work on integration.
// Nobody gets an item they cannot do anything about. The launcher, the bell and My work read this one call.
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { can, type Area } from '../services/access.service.js';
import type { AuthUser } from '../middleware/auth.js';
import { testsFor } from './topics.js';

/** The projects this person can open, not every project of the organization. */
async function projectIds(user: AuthUser) {
  const ids = await (await import('./scope.js')).projectScope('_all', user);
  return prisma.project.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, name: true, workspaceId: true, kind: true } });
}
/** Asked once per project, area and product. */
function rights(user: AuthUser) {
  const known = new Map<string, Promise<boolean>>();
  const once = (k: string, f: () => Promise<boolean>) => { if (!known.has(k)) known.set(k, f().catch(() => false)); return known.get(k)!; };
  return {
    edit: (projectId: string, area: Area, product?: string | null) => once(`${projectId}|${area}|${product || ''}`, () => assertEdit(projectId, user, area, { product }).then(() => true)),
    integration: (p: { id: string; workspaceId: string }) => once(`${p.id}|it`, () => can(user, 'integration', 'edit', { projectId: p.id, workspaceId: p.workspaceId }).then(r => r.allowed)),
  };
}

export async function home(user: AuthUser) {
  const ps = await projectIds(user); const ids = ps.map(p => p.id); const pname = new Map(ps.map(p => [p.id, p.name]));
  const me = user.email || user.userId; const may = rights(user);
  const itIds = (await Promise.all(ps.map(async p => ((await may.integration(p)) ? p.id : '')))).filter(Boolean);
  const [topics, failing, reviews, mine, requests, errors] = await Promise.all([
    prisma.topic.findMany({ where: { projectId: { in: ids }, deletedAt: null }, orderBy: { updatedAt: 'desc' }, take: 12 }),
    prisma.testCase.findMany({ where: { projectId: { in: ids }, deletedAt: null, lastStatus: 'FAIL' }, orderBy: { updatedAt: 'desc' }, take: 300, select: { id: true, name: true, targetType: true, targetId: true, projectId: true, updatedAt: true } }),
    (await import('../services/governance.service.js')).pending('_all', user).then(x => x.toDecide),
    prisma.reviewRequest.findMany({ where: { projectId: { in: ids }, submittedBy: me }, orderBy: { createdAt: 'desc' }, take: 8 }),
    itIds.length ? prisma.dataRequest.findMany({ where: { projectId: { in: itIds }, deletedAt: null, status: 'OPEN' }, orderBy: { createdAt: 'asc' }, take: 20 }) : [],
    !itIds.length ? [] : prisma.execution.findMany({ where: { OR: [{ rule: { projectId: { in: itIds } } }, { flow: { projectId: { in: itIds } } }], status: 'FAILED' as any, createdAt: { gte: new Date(Date.now() - 7 * 864e5) } }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, error: true, createdAt: true, ruleId: true, flowId: true, rule: { select: { name: true, projectId: true } }, flow: { select: { name: true, projectId: true } } } }).catch(() => []),
  ]);
  const idsOf = (tt: string) => Array.from(new Set(failing.filter(f => f.targetType === tt).map(f => f.targetId!)));
  const [frules, fflows] = await Promise.all([prisma.rule.findMany({ where: { id: { in: idsOf('rule') } }, select: { id: true, name: true, type: true, topicId: true } }), prisma.flow.findMany({ where: { id: { in: idsOf('decision_flow') } }, select: { id: true, name: true, kind: true, topicId: true } })]);
  const ftopics = await prisma.topic.findMany({ where: { id: { in: [...idsOf('topic'), ...[...frules, ...fflows].map(x => x.topicId!).filter(Boolean)] } }, select: { id: true, name: true, product: true } });
  // the thing being tested, with the area whose people can fix it
  const product = new Map(ftopics.map(t => [t.id, t.product]));
  const rn = new Map<string, { name: string; area: Area; product?: string | null }>([
    ...frules.map(r => [r.id, { name: r.name, area: String(r.type).toUpperCase() === 'SCORECARD' ? 'models' : r.topicId ? 'products' : 'shared_rules', product: product.get(r.topicId!) }] as [string, any]),
    ...fflows.map(f => [f.id, { name: f.name, area: f.topicId && f.kind === 'DECISION' ? 'products' : 'integration', product: product.get(f.topicId!) }] as [string, any]),
    ...ftopics.map(t => [t.id, { name: t.name, area: 'products', product: t.product }] as [string, any])]);
  // one line per thing being tested, not one per failing case
  const byTarget = new Map<string, any>();
  for (const f of failing) { const k = `${f.targetType}:${f.targetId}`; const g = byTarget.get(k); if (g) { g.count++; continue; } byTarget.set(k, { ...f, count: 1 }); }
  // per topic: lines, state and tests, so the home table reads without opening each one
  const tids = topics.map(t => t.id);
  const trules = await prisma.rule.findMany({ where: { topicId: { in: tids } }, select: { id: true, topicId: true, type: true, status: true, reviewState: true, definition: true } });
  const tflows = await prisma.flow.findMany({ where: { topicId: { in: tids }, status: { not: 'ARCHIVED' as any } }, select: { id: true, topicId: true, status: true, reviewState: true } });
  const rt = await testsFor('rule', trules.map(r => r.id)); const ft = await testsFor('decision_flow', tflows.map(f => f.id)); const tt = await testsFor('topic', tids);
  const lineCount = (r: any) => { const d: any = r.definition || {}; return String(r.type).toUpperCase() === 'DECISION_TABLE' ? (d.rules || []).length : String(r.type).toUpperCase() === 'FORMULA' ? (d.lines || []).length : 0; };
  const sum = (t: any) => {
    const rs = trules.filter(r => r.topicId === t.id), fs = tflows.filter(f => f.topicId === t.id); const items: any[] = [...rs, ...fs];
    const ts = [...rs.map(r => rt.get(r.id)), ...fs.map(f => ft.get(f.id)), tt.get(t.id)].filter(Boolean) as any[];
    // live when anything in it is live; unpublished edits on a live product are counted, not shown as Draft
    const isLive = (i: any) => String(i.status).toUpperCase() === 'PUBLISHED';
    const state = !items.length ? 'empty' : items.some(i => i.reviewState === 'PENDING') ? 'review' : items.some(isLive) ? 'live' : 'draft';
    return { decisions: items.length, changes: items.some(isLive) ? items.filter(i => !isLive(i)).length : 0, lines: rs.reduce((a, r) => a + lineCount(r), 0), state,
      tests: { total: ts.reduce((a, b) => a + b.total, 0), pass: ts.reduce((a, b) => a + b.pass, 0), fail: ts.reduce((a, b) => a + (b.fail || 0), 0) } };
  };
  const ready = await prisma.dataRequest.findMany({ where: { projectId: { in: ids }, deletedAt: null, status: { in: ['DONE', 'DECLINED'] }, requestedBy: me, doneAt: { gte: new Date(Date.now() - 14 * 864e5) } }, orderBy: { doneAt: 'desc' }, take: 10 }).catch(() => []);
  const asked = await prisma.dataRequest.findMany({ where: { projectId: { in: ids }, deletedAt: null, status: 'OPEN', requestedBy: me }, orderBy: { createdAt: 'asc' }, take: 20 });
  const behind = await (await import('./library.js')).behind(ids).catch(() => []);
  const fixable = []; for (const f of byTarget.values()) { const x = rn.get(f.targetId!); if (x && (await may.edit(f.projectId!, x.area, x.product))) fixable.push({ ...f, target: x.name, project: pname.get(f.projectId!) }); }
  const { toRelease, toPromote } = await (await import('./journey.js')).releaseWork(ps.filter(p => p.kind !== 'INTEGRATION'), user);
  return {
    libraryBehind: behind,
    topics: topics.map(t => ({ id: t.id, name: t.name, goal: t.goal, projectId: t.projectId, project: pname.get(t.projectId), updatedAt: t.updatedAt, shape: t.shape, ...sum(t) })),
    dataReady: (ready as any[]).map(d => ({ id: d.id, term: d.term, projectId: d.projectId, createdAt: d.createdAt, status: d.status, doneBy: d.doneBy, doneAt: d.doneAt, answer: d.answer })),
    failingTests: fixable,
    toRelease, toPromote,
    toApprove: reviews.map(r => ({ id: r.id, title: r.title, targetType: r.targetType, targetId: r.targetId, projectId: r.projectId, project: pname.get(r.projectId), submittedBy: r.submittedBy, createdAt: r.createdAt })),
    myRequests: mine.map(r => ({ id: r.id, title: r.title, status: r.status, projectId: r.projectId, createdAt: r.createdAt, decidedAt: r.decidedAt, decisionNote: r.decisionNote })),
    dataRequests: requests.map(d => ({ ...d, project: pname.get(d.projectId) })),
    myDataRequests: asked.map(d => ({ id: d.id, term: d.term, note: d.note, projectId: d.projectId, project: pname.get(d.projectId), createdAt: d.createdAt })),
    apiErrors: (errors as any[]).map(e => ({ id: e.id, error: e.error, at: e.createdAt, name: e.rule?.name || e.flow?.name, projectId: e.rule?.projectId || e.flow?.projectId, kind: e.ruleId ? 'rule' : 'flow', targetId: e.ruleId || e.flowId })),
  };
}

export async function requestData(data: { projectId: string; term: string; path?: string; note?: string; sampleValue?: string; ruleId?: string; topicId?: string }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'write');
  const term = String(data.term || '').trim(); if (!term) throw new ValidationError('Say which data you need');
  return prisma.dataRequest.create({ data: { projectId: p.id, term, path: data.path || null, note: data.note?.trim() || null, sampleValue: data.sampleValue ?? null, ruleId: data.ruleId || null, topicId: data.topicId || null, requestedBy: user.email || user.userId } });
}
export async function listRequests(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  return prisma.dataRequest.findMany({ where: { projectId: p.id, deletedAt: null }, orderBy: { createdAt: 'desc' }, take: 200 });
}
/** Data is there, or will not come: said by the people who work on integration, to the person who asked. */
export async function closeRequest(id: string, data: { status?: 'DONE' | 'DECLINED'; answer?: string }, user: AuthUser) {
  const d = await prisma.dataRequest.findFirst({ where: { id, deletedAt: null } }); if (!d) throw new NotFoundError('Data request');
  await assertEdit(d.projectId, user, 'integration');
  const status = data.status === 'DECLINED' ? 'DECLINED' : 'DONE'; const answer = data.answer?.trim() || null;
  if (status === 'DECLINED' && !answer) throw new ValidationError('Say why the data cannot come');
  return prisma.dataRequest.update({ where: { id }, data: { status, answer, doneBy: user.email || user.userId, doneAt: new Date() } });
}
