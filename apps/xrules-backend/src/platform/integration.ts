// Database integration for topics: read the input from a database, write the decision back,
// and publish released rules to a table the core system pulls from.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { assertViewItem } from '../services/view.js';
import { assertProjectReleaser, assertReleaser } from './promotion.js';
import type { AuthUser } from '../middleware/auth.js';
import { resolveBySlug } from '../services/connections.service.js';
import { query } from '../data/connectors.js';
import { writeRows, renderColumns, assertWritable } from '../data/writers.js';

export interface WriteBack { connection: string; table: string; key?: string[]; columns: Record<string, any> }
export interface InputFrom { connection?: string; sql?: string; params?: any[]; dataset?: string; key?: string }

export const newTraceId = () => `xr-${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}`;

/** Version label written with every decision: the latest published release of the project, else "draft". */
const versionCache = new Map<string, { at: number; v: string }>();
export async function liveVersion(projectId: string): Promise<string> {
  const c = versionCache.get(projectId);
  if (c && Date.now() - c.at < 30_000) return c.v;
  const r = await prisma.release.findFirst({ where: { projectId, status: 'PUBLISHED' }, orderBy: { createdAt: 'desc' }, select: { name: true } });
  const v = r?.name || 'draft';
  versionCache.set(projectId, { at: Date.now(), v });
  return v;
}

export function checkWriteBack(wb: any): WriteBack | undefined {
  if (!wb) return undefined;
  if (!wb.connection || !wb.table || !wb.columns || typeof wb.columns !== 'object' || !Object.keys(wb.columns).length)
    throw new ValidationError('writeBack needs connection, table and columns');
  return wb;
}

export async function writeDecisions(projectId: string, wb: WriteBack, ctxs: Record<string, any>[]): Promise<number> {
  if (!ctxs.length) return 0;
  const rc = await resolveBySlug(projectId, wb.connection);
  return writeRows(rc, wb.table, ctxs.map(c => renderColumns(wb.columns, c)), { key: wb.key });
}

async function loadInput(projectId: string, f: InputFrom): Promise<any> {
  if (f.dataset) {
    if (f.key === undefined) throw new ValidationError('inputFrom.key is required with a Data Set');
    const { lookup } = await import('../data/datasets-runtime.js');
    const r = await lookup(projectId, f.dataset, String(f.key));
    if (!r.found) throw new NotFoundError(`Row ${f.key} in Data Set ${f.dataset}`);
    return r.data;
  }
  if (f.connection && f.sql) {
    const rows = await query(await resolveBySlug(projectId, f.connection), f.sql, f.params || [], 2);
    if (!rows.length) throw new NotFoundError('Input row');
    if (rows.length > 1) throw new ValidationError('The input query returned more than one row');
    return rows[0];
  }
  throw new ValidationError('inputFrom needs a dataset and key, or a connection and sql');
}

/** One decision: input from the body, a Data Set row or a SQL row; result optionally written back. */
export async function decide(topicId: string, body: { input?: any; inputFrom?: InputFrom; writeBack?: WriteBack }, user: AuthUser, caller: { ip?: string; ua?: string } = {}) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } });
  if (!t) throw new NotFoundError('Product');
  await (body.writeBack ? assertEdit(t.projectId, user, 'integration') : assertProjectAccess(t.projectId, user).then(() => assertViewItem('topic', t.id, user)));   // writing into another system is integration work
  await (await import('./reach-out.js')).mayRunTests('topic', t.id, t.projectId, user, true);
  const wb = checkWriteBack(body.writeBack);
  if (wb) { try { assertWritable(await resolveBySlug(t.projectId, wb.connection), wb.table); } catch (e: any) { throw new ValidationError(e.message); } }
  const input = body.inputFrom ? { ...(await loadInput(t.projectId, body.inputFrom)), ...(body.input || {}) } : (body.input || {});
  const { runTopic } = await import('./topic-run.js'); const { keepDecision } = await import('./decision-record.js');
  const traceId = newTraceId();
  const decidedAt = new Date().toISOString();
  // kept under the trace id as well: that is what the row written back holds, and an outcome may be sent for it
  const { answer: r, executionId } = await keepDecision({ topicId: t.id, projectId: t.projectId, input, caller: { ...caller, requestId: traceId } },
    () => runTopic(t.id, input, { serve: true, run: { projectId: t.projectId, userId: user.userId } }) as Promise<any>);
  // the release that answered (unit release live in this environment), else the project's live version name
  const version = r.release?.name || await liveVersion(t.projectId);
  let written = 0;
  if (wb) written = await writeDecisions(t.projectId, wb, [{ input, output: r.output, trace: r.trace, traceId, executionId, topic: t.name, version, decidedAt, status: 'DECIDED' }]);
  return { traceId, version, ...(r.release && { release: r.release }), decidedAt, input, output: r.output, trace: r.trace, written, executionId };
}

// ---------------------------------------------------------------- rules deployment to a database

/** Publish a bundle (a release, or the current project) into a table the core system reads. */
export async function publishToDb(data: { projectId: string; releaseId?: string; product?: string; parts?: string; connection: string; table: string }, user: AuthUser) {
  // the core system runs what is in the table: a release. A kept release goes in whole, whatever product is named with it
  const rel = data.releaseId ? await prisma.release.findUnique({ where: { id: data.releaseId }, select: { name: true, status: true, projectId: true, manifest: true } }) : null;
  const p = data.product && !data.releaseId ? await assertReleaser(data.projectId, user, data.product) : await assertProjectReleaser(data.projectId, user, rel?.manifest);
  if (data.releaseId && rel?.projectId !== p.id) throw new NotFoundError('Release');
  if (!data.connection || !data.table) throw new ValidationError('connection and table are required');
  const rc = await resolveBySlug(p.id, data.connection);
  try { assertWritable(rc, data.table); } catch (e: any) { throw new ValidationError(e.message); }
  const { exportBundle } = await import('./ops.js');
  const bundle = await exportBundle({ projectId: p.id, releaseId: data.releaseId, product: data.product, parts: data.parts }, user);
  if (bundle.leftOut) throw new ForbiddenError(`Nothing was published: your team cannot view ${bundle.leftOut} shared rule${bundle.leftOut === 1 ? '' : 's'} of this project. Ask an administrator for the View right on shared rules, or publish a release`);
  if (rel && rel.status !== 'PUBLISHED') throw new ValidationError(`Release ${rel.name} is ${rel.status.toLowerCase()}: only published releases can be deployed`);
  const json = JSON.stringify(bundle);
  // checksum over the content only (not the export time): the same rules give the same checksum
  const checksum = crypto.createHash('sha256').update(JSON.stringify(bundle.parts)).digest('hex');
  const counts = Object.fromEntries(Object.entries(bundle.parts).map(([k, v]) => [k, (v as any[])?.length || 0]));
  const row = {
    bundle_id: newTraceId(), project: p.name, version: rel?.name || `draft-${bundle.exportedAt}`, release_id: data.releaseId || null,
    parts: data.parts || 'all', checksum, object_counts: counts, published_by: user.email || user.userId, published_at: new Date().toISOString(), bundle,
  };
  await writeRows(rc, data.table, [row]);
  await (await import('../services/governance.service.js')).audit(p.id, user, 'bundle.publish', 'project', p.id, { version: row.version, table: data.table, connection: data.connection, checksum, product: data.product || null });
  return { bundleId: row.bundle_id, version: row.version, checksum, objectCounts: counts, bytes: json.length, table: data.table };
}
