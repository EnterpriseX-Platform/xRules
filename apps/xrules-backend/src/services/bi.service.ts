// Business Intelligence — query the execution audit log with cursor pagination.
// Backed by the Execution table (every solve gets logged with apiKey + correlation).
import { prisma } from '../config/database.js';
import { assertWorkspaceAccess } from './_access.js';
import { runsSeen } from './view.js';
import { inputsVisible } from './access.service.js';
import { visibleProjectIds, type TenantCtx } from '../middleware/tenant.js';
import { DECISIONS, forgetRecords, ofProjects, runFrom } from '../platform/decision-record.js';
import { forgetCopies } from '../platform/decision-cleanup.js';
import type { AuthUser } from '../middleware/auth.js';

interface ListOpts {
  workspaceId: string;
  tenant: TenantCtx;
  ruleIds?: string[];
  correlationIds?: string[];
  apiKeyIds?: string[];
  tags?: string[];
  dateGte?: string;
  dateLte?: string;
  status?: string[];
  pageSize?: number;
  after?: string; // cursor (Execution.id)
  fields?: string[];
}

/** Which decisions: those of the projects this person can open, whether a rule, a flow or a product called by its id answered. */
async function chosen(opts: ListOpts, user: AuthUser): Promise<any> {
  await assertWorkspaceAccess(opts.workspaceId, user, 'read');
  const ids = await visibleProjectIds(user.userId, opts.tenant);
  const where: any = { AND: [...DECISIONS.AND, ofProjects(ids), ...((await runsSeen(ids, user)).AND || [])] };
  if (opts.ruleIds?.length) where.ruleId = { in: opts.ruleIds };
  if (opts.correlationIds?.length) where.id = { in: opts.correlationIds };
  if (opts.apiKeyIds?.length) where.apiKeyId = { in: opts.apiKeyIds };
  if (opts.dateGte || opts.dateLte) where.createdAt = { ...(opts.dateGte && { gte: new Date(opts.dateGte) }), ...(opts.dateLte && { lte: new Date(opts.dateLte) }) };
  if (opts.status?.length) where.status = { in: opts.status.map(s => s.toUpperCase()) };
  if (opts.tags?.length) where.AND.push({ OR: [{ rule: { tags: { hasSome: opts.tags } } }, { flow: { tags: { hasSome: opts.tags } } }] });
  return where;
}

export async function listAudits(opts: ListOpts, user: AuthUser) {
  const where = await chosen(opts, user);
  const take = Math.min(opts.pageSize || 100, 1000);
  const args: any = {
    where,
    take: take + 1,
    orderBy: { createdAt: 'desc' },
    include: { rule: { select: { id: true, name: true, slug: true, alias: true, tags: true } }, flow: { select: { id: true, name: true, slug: true } } },
  };
  if (opts.after) {
    args.cursor = { id: opts.after };
    args.skip = 1;
  }

  const rows = await prisma.execution.findMany(args);
  const hasMore = rows.length > take;
  const data: any[] = rows.slice(0, take);
  const topicOf = (e: any): string | undefined => e.lineage?.topicId;
  const ids = [...new Set(data.map(topicOf).filter(Boolean))] as string[];
  const products = new Map(ids.length ? (await prisma.topic.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map(t => [t.id, t]) : []);
  // what went in is shown to those who may see it, as on the page of the call; asked once for each rule, flow or product
  const keyOf = (e: any) => `${e.ruleId || ''}:${e.flowId || ''}:${topicOf(e) || ''}`; const seen = new Map<string, boolean>();
  for (const e of data) if (!seen.has(keyOf(e))) seen.set(keyOf(e), await inputsVisible(user, e));

  // Optional field selection
  const project = (e: any) => {
    const base: any = {
      id: e.id, ruleId: e.ruleId, ruleVersion: e.ruleVersion, status: e.status,
      duration: e.duration, environment: e.environment, apiKeyId: e.apiKeyId,
      createdAt: e.createdAt.toISOString(), rule: e.rule,
      source: runFrom(e), flowId: e.flowId ?? null, flow: e.flow ?? null, product: products.get(topicOf(e) || '') ?? null,
    };
    if (!opts.fields || opts.fields.includes('inputData')) { if (seen.get(keyOf(e))) base.input = e.input; else base.inputHidden = true; }
    if (!opts.fields || opts.fields.includes('outputData')) base.output = e.output;
    if (e.error) base.error = e.error;
    return base;
  };

  return {
    data: data.map(project),
    pageSize: take,
    nextCursor: hasMore ? data[data.length - 1]?.id : null,
  };
}

export async function countAudits(opts: ListOpts, user: AuthUser) {
  return { count: await prisma.execution.count({ where: await chosen(opts, user) }) };
}

/** Deleted by an administrator: the change history says who, how many and which (the first 100), never what was in them. */
export async function deleteAudits(ids: string[], user: AuthUser, workspaceId: string) {
  await assertWorkspaceAccess(workspaceId, user, 'admin');
  const own = (await prisma.project.findMany({ where: { workspaceId }, select: { id: true } })).map(p => p.id);
  const gone = await prisma.execution.findMany({ where: { id: { in: ids }, ...ofProjects(own) }, select: { id: true, createdAt: true, lineage: true } }); const found = gone.map(e => e.id);
  if (!found.length) return { deleted: 0 };
  const done = await prisma.$transaction(async tx => {
    await forgetRecords(tx, found); const copies = await forgetCopies(tx, own, gone);   // test cases and rows of data sets made from them
    const { count } = await tx.execution.deleteMany({ where: { id: { in: found } } });
    if (count) await tx.auditLog.create({ data: { workspaceId, userId: user.userId, action: 'decisions.delete', resource: 'member', resourceId: workspaceId, details: { removed: count, ids: found.slice(0, 100), ...(Object.values(copies).some(Boolean) && { copies }) } } });
    return { deleted: count };
  }, { timeout: 60_000, maxWait: 10_000 });
  // once more: a copy written while they were being deleted could not be seen, and whoever wrote it still saw them (platform/decision-cleanup.ts, goneOf)
  await prisma.$transaction(tx => forgetCopies(tx, own, gone), { timeout: 60_000, maxWait: 10_000 }).catch(e => console.error('[decisions] copies of deleted decisions', e?.message || e));
  return done;
}
