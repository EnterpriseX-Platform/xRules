import { visibleProjectIds, type TenantCtx } from '../middleware/tenant.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ForbiddenError } from '../utils/errors.js';
import { assertViewItem, runsSeen } from './view.js';
import type { AuthUser } from '../middleware/auth.js';
import { parsePagination } from '../utils/pagination.js';
import { DECISIONS, ofProjects, RUN_FROM, runFrom } from '../platform/decision-record.js';

export async function listExecutions(
  query: { rule_id?: string; status?: string; page?: string; limit?: string; q?: string; sort?: string; dir?: string; f?: string; project_id?: string },
  user: AuthUser,
  tenant?: TenantCtx,
) {
  const { page, limit, skip } = parsePagination(query);

  const where: any = {};
  // always scoped first: the selected project, or (tenant-level page) every project the user can see in this tenant
  if (!tenant && !query.project_id) throw new ForbiddenError('Choose a project');
  const ids = query.project_id ? await (await import('../platform/scope.js')).projectScope(String(query.project_id), user) : await visibleProjectIds(user.userId, tenant!);
  Object.assign(where, ofProjects(ids), { AND: [...DECISIONS.AND, ...((await runsSeen(ids, user)).AND || [])] });

  if (query.rule_id) {
    const rule = await prisma.rule.findUnique({
      where: { id: query.rule_id },
      include: { project: true },
    });

    if (!rule) {
      throw new NotFoundError('Rule');
    }

    const membership = await prisma.workspaceMember.findFirst({
      where: { workspaceId: rule.project.workspaceId, userId: user.userId },
    });

    if (!membership) {
      throw new ForbiddenError('Access denied');
    }

    if (!ids.includes(rule.projectId)) throw new NotFoundError('Rule');
    await assertViewItem('rule', rule.id, user);
    where.ruleId = query.rule_id;
  }

  if (query.status) {
    where.status = query.status.toUpperCase();
  }
  // data table (server mode): search by rule or flow name, column filters, sort
  if (query.q) where.AND = [...(where.AND || []), { OR: [{ rule: { name: { contains: String(query.q), mode: 'insensitive' } } }, { flow: { name: { contains: String(query.q), mode: 'insensitive' } } }, { requestId: { contains: String(query.q) } }, { id: String(query.q) }] }];
  if (query.project_id && !String(query.project_id).startsWith('_')) where.AND = [...(where.AND || []), { OR: [{ rule: { projectId: String(query.project_id) } }, { flow: { projectId: String(query.project_id) } }, { projectId: String(query.project_id) }] }];
  let fl: any[] = []; try { fl = JSON.parse(String(query.f || '[]')); } catch {}
  for (const f of fl) {
    if (f.col === 'From' && f.values?.length) where.AND = [...(where.AND || []), { OR: f.values.flatMap((v: string) => (v === 'Not recorded' ? [{ targetType: null, apiKeyId: null }] : [{ targetType: { in: RUN_FROM[v] || [] } }, ...(v === 'Direct call' ? [{ targetType: null, apiKeyId: { not: null } }] : [])])) }];
    if (f.col === 'Status' && f.values?.length) where.status = { in: f.values.map((v: string) => String(v).toUpperCase()) };
    if (f.col === 'When' && (f.min || f.max)) where.createdAt = { ...(f.min && { gte: new Date(f.min) }), ...(f.max && { lte: new Date(new Date(f.max).getTime() + 864e5) }) };
    if (f.col === 'Duration' && (f.min || f.max)) where.duration = { ...(f.min && { gte: Number(f.min) }), ...(f.max && { lte: Number(f.max) }) };
  }
  const dirn = query.dir === 'asc' ? 'asc' : 'desc';
  const orderBy: any = query.sort === 'Duration' ? { duration: { sort: dirn, nulls: 'last' } } : query.sort === 'Status' ? { status: dirn } : query.sort === 'What ran' ? { rule: { name: dirn } } : { createdAt: query.sort === 'When' ? dirn : 'desc' };

  const [executions, total] = await Promise.all([
    prisma.execution.findMany({
      where,
      orderBy,
      skip,
      take: limit,
      include: { rule: { select: { id: true, name: true, type: true } }, flow: { select: { name: true } } },
    }),
    prisma.execution.count({ where }),
  ]);

  const { inputsVisible } = await import('./access.service.js');
  // a product called by its id has no rule or flow: it shows under the product's name
  const topicOf = (e: any) => (!e.ruleId && !e.flowId ? (e.lineage as any)?.topicId as string | undefined : undefined);
  // an operation that answers for many products keeps which one it was: the list says its name, not the short name of the address
  const answered = (e: any) => (e.lineage as any)?.topicId as string | undefined;
  const topicIds = Array.from(new Set(executions.map(answered).filter(Boolean))) as string[];
  const products = new Map(topicIds.length ? (await prisma.topic.findMany({ where: { id: { in: topicIds } }, select: { id: true, name: true } })).map(t => [t.id, t.name]) : []);
  const keyOf = (e: any) => `${e.ruleId || ''}:${e.flowId || ''}:${topicOf(e) || ''}`;
  const seen = new Map<string, boolean>();
  for (const e of executions) { const k = keyOf(e); if (!seen.has(k)) seen.set(k, await inputsVisible(user, e as any)); }
  return {
    data: executions.map((e) => ({
      id: e.id,
      ruleId: e.ruleId,
      ruleName: e.rule?.name ?? (e as any).flow?.name ?? products.get(topicOf(e) || '') ?? 'Flow',
      ruleType: e.rule?.type.toLowerCase() ?? (topicOf(e) ? 'product' : 'flow'),
      product: products.get(answered(e) || '') ?? null,
      apiKeyId: e.apiKeyId,
      source: runFrom(e),
      input: seen.get(keyOf(e)) ? e.input : null,
      inputHidden: !seen.get(keyOf(e)),
      output: e.output,
      status: e.status.toLowerCase(),
      duration: e.duration,
      error: e.error,
      createdAt: e.createdAt.toISOString(),
    })),
    meta: { page, limit, total },
  };
}
