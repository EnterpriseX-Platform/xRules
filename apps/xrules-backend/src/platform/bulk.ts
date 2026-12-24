// Bulk Runs: run a rule / decision flow / API operation flow over many rows.
// Rows are stored first (bulk_run_rows), then a queue job processes them in chunks with a
// concurrency limit. Version and data snapshots are fixed for the whole run.
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { assertEdit, assertProjectAccess } from '../services/_access.js';
import { assertViewItem, assertViewQuery, assertViewRows, hiddenIn, mayViewIds, startedBy } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { fitterOf, type Fitter } from './body-contract.js';
import { closeJobs, enqueue, onLost, registerHandler } from './queue.js';
import { loadFlow, runArtifact } from './runner.js';
import { UnknownReferenceError } from './call-chain.js';
import { inMode, servedRule, StepFailedError } from './served.js';
import { readSheet } from '../data/files.js';
import { resolveBySlug } from '../services/connections.service.js';
import { query } from '../data/connectors.js';
import { countingOf, statsBeside } from './bulk-stats.js';

const CHUNK = 200;
const MAX_ROWS = 500_000;

function applyMapping(row: any, mapping: any): any {
  if (!mapping) return row;
  const render = (v: any): any => {
    if (typeof v === 'string') { const m = v.match(/^\{\{\s*(.+?)\s*\}\}$/); return m ? row[m[1]] : v; }
    if (Array.isArray(v)) return v.map(render);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, render(x)]));
    return v;
  };
  return render(mapping);
}

/** Whose past inputs may be read: one named operation or flow of this project, never everything recorded. */
export async function pastRunsOf(projectId: string, source: any): Promise<{ where: { operationId: string } | { flowId: string }; flowId: string }> {
  const id = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  if (id(source.operationId)) {
    const o = await prisma.apiOperation.findFirst({ where: { id: id(source.operationId), spec: { projectId } }, select: { id: true, flowId: true } });
    if (!o) throw new NotFoundError('Operation'); return { where: { operationId: o.id }, flowId: o.flowId };
  }
  if (!id(source.flowId)) throw new ValidationError('Past inputs: name a flow (flowId) or an API operation (operationId) of this project');
  const f = await prisma.flow.findFirst({ where: { projectId, OR: [{ id: id(source.flowId) }, { slug: id(source.flowId) }] }, select: { id: true } });
  if (!f) throw new NotFoundError('Flow'); return { where: { flowId: f.id }, flowId: f.id };
}
/** Recorded inputs are what the Executions pages show: the same right to see them is asked. */
async function assertSeesInputs(flowId: string, user: AuthUser) {
  const { assertCapable, areaOf } = await import('../services/access.service.js');
  await assertCapable(user, 'view_inputs', { ...(await areaOf('decision_flow', flowId)), resourceType: 'decision_flow', resourceId: flowId });
}
/** A data set another project shares is used only by people who can open that project. The run gives its rows back, so it asks View on it. */
async function dataSetOf(projectId: string, slug: any, user: AuthUser) {
  const { findDataset } = await import('../data/datasets-runtime.js');
  const ds = await findDataset(projectId, String(slug ?? ''));
  if (ds && ds.projectId !== projectId) await assertProjectAccess(ds.projectId, user).catch(() => { throw new NotFoundError(`Data Set '${slug}'`); });
  if (ds) await assertViewItem('dataset', ds.id, user);
  if (!ds?.activeSnapshotId) throw new ValidationError(`Data Set '${slug}' has no active snapshot`);
  return ds;
}

async function loadRows(projectId: string, source: any, user: AuthUser): Promise<any[]> {
  if (source.kind === 'rows') { if (source.rows && !Array.isArray(source.rows)) throw new ValidationError('source.rows must be a list'); return source.rows || []; }
  if (source.kind === 'file' && !source.contentBase64) throw new ValidationError('source.contentBase64 must hold the file');
  if (source.kind === 'file') return readSheet(Buffer.from(source.contentBase64, 'base64'), source.name || 'file.xlsx', source.sheet, source.headerRow || 1);
  if (source.kind === 'dataset') {
    const ds = await dataSetOf(projectId, source.dataset, user);
    const rows = await prisma.datasetRow.findMany({ where: { snapshotId: ds.activeSnapshotId! }, take: source.limit || MAX_ROWS, orderBy: { idx: 'asc' }, select: { data: true } });
    return rows.map(r => r.data);
  }
  if (source.kind === 'executions') {
    // past real inputs: of a flow (decision flow) or of an API operation (request body)
    const from = await pastRunsOf(projectId, source); await assertViewItem('flow', from.flowId, user); await assertSeesInputs(from.flowId, user);
    const since = source.since ? new Date(source.since) : new Date(Date.now() - 30 * 86400_000);
    if (isNaN(since.getTime())) throw new ValidationError('source.since must be a date');
    const where: any = { createdAt: { gte: since }, targetType: { not: 'challenger' }, ...from.where };
    const ex = await prisma.execution.findMany({ where, orderBy: { createdAt: 'desc' }, take: source.limit || 5000, select: { input: true } });
    return ex.map(e => (source.operationId ? (e.input as any)?.body : e.input));
  }
  if (source.kind === 'sql') return query(await resolveBySlug(projectId, source.connection), source.sql, source.params || [], source.limit);
  throw new ValidationError('source.kind must be rows, file, dataset, executions or sql');
}

export async function createBulkRun(data: { projectId: string; name?: string; targetType: 'decision_flow' | 'rule' | 'operation' | 'topic'; target: string; source: any; mapping?: any; concurrency?: number; compareToId?: string; writeBack?: any }, user: AuthUser) {
  // running a decision over many rows changes no configuration: whoever works in the project may (capability run_bulk can narrow it);
  // writing the results into another system is integration work
  const p = await assertProjectAccess(data.projectId, user, 'write');
  if (data.writeBack) await assertEdit(p.id, user, 'integration');
  if (!['decision_flow', 'rule', 'operation', 'topic'].includes(data.targetType)) throw new ValidationError('targetType must be decision_flow, rule, operation or topic');
  if (!data.source || typeof data.source !== 'object') throw new ValidationError('source says where the rows come from: { kind: rows, file, dataset, executions or sql }');
  await assertViewQuery(p.id, data.source, user);
  const { checkWriteBack } = await import('./integration.js');
  const writeBack = checkWriteBack(data.writeBack);
  if (writeBack) { const { assertWritable } = await import('../data/writers.js'); try { assertWritable(await resolveBySlug(p.id, writeBack.connection), writeBack.table); } catch (e: any) { throw new ValidationError(e.message); } }
  let targetId = data.target; let targetVersion: number | undefined; let fit: Fitter | null = null;
  if (data.targetType === 'topic') {
    // a whole product: every step in order, the final outcome and reason per row
    const t = await prisma.topic.findFirst({ where: { projectId: p.id, deletedAt: null, OR: [{ id: data.target }, { name: data.target }] } });
    if (!t) throw new NotFoundError('Product'); targetId = t.id;
  } else if (data.targetType === 'rule') {
    const r = await prisma.rule.findFirst({ where: { projectId: p.id, OR: [{ id: data.target }, { slug: data.target }] } });
    if (!r) throw new NotFoundError('Rule'); targetId = r.id;
    // rows run the published version; a rule nobody published is refused here, not row by row (source.draft runs the working copy)
    targetVersion = (data.source?.draft ? r : await servedRule(r)).version;
  } else {
    let flowRef = data.target;
    if (data.targetType === 'operation') { const op = await prisma.apiOperation.findUnique({ where: { id: data.target }, include: { spec: true } }); if (!op) throw new NotFoundError('Operation'); flowRef = op.flowId; fit = fitterOf(op.spec.projectId, op.requestSchema, op.spec.components); }
    // found anywhere in the organization; one of another organization, or of a project this person cannot open, is the same as none
    const art = await loadFlow(p.id, flowRef, { draft: !!data.source?.draft }).catch(e => { throw e instanceof UnknownReferenceError ? new NotFoundError(data.targetType === 'operation' ? 'Operation' : 'Flow') : e; });
    if (art.projectId !== p.id) await assertProjectAccess(art.projectId, user).catch(() => { throw new NotFoundError(data.targetType === 'operation' ? 'Operation' : 'Flow'); });
    targetId = art.id; targetVersion = data.source?.draft ? undefined : art.version;
  }
  // the working copy, which nobody approved yet, answers only people who may open it
  if (data.source.draft && data.targetType !== 'topic') await assertViewItem(data.targetType === 'rule' ? 'rule' : 'flow', targetId, user);
  // a topic batch (source.batch): rows stream from the source while it runs; nothing is copied into bulk_run_rows first
  if (data.source?.batch) {
    if (data.targetType !== 'topic') throw new ValidationError('Batch mode runs a product');
    if (!['sql', 'dataset', 'rows'].includes(data.source.kind)) throw new ValidationError('Batch mode reads a database query, a Data Set or rows');
    if (data.source.kind === 'dataset') await dataSetOf(p.id, data.source.dataset, user);
    let total = data.source.kind === 'rows' ? (data.source.rows || []).length : 0;
    if (data.source.kind === 'sql') {
      const n = await query(await resolveBySlug(p.id, data.source.connection), `SELECT count(*) AS n FROM (${String(data.source.sql).trim().replace(/;+\s*$/, '')}) q`, data.source.params || []).catch(() => null);
      total = Number(n?.[0]?.n || 0); if (data.source.limit) total = Math.min(total, data.source.limit);
    }
    const { contentBase64: _d, ...meta } = data.source;
    const run = await prisma.bulkRun.create({ data: {
      projectId: p.id, name: data.name, targetType: 'topic', targetId, source: writeBack ? { ...meta, writeBack } : meta, mapping: data.mapping,
      total, concurrency: 1, createdBy: user.email || user.userId } });
    await enqueue('bulk.run', { runId: run.id }, { dedupeKey: `bulk:${run.id}:start`, maxAttempts: 1 });
    return run;
  }
  const rows = await loadRows(p.id, data.source, user);
  if (!rows.length) throw new ValidationError('No rows to run');
  if (rows.length > MAX_ROWS) throw new ValidationError(`At most ${MAX_ROWS} rows per run`);
  // an API that takes its body flat or nested gets each row as a caller's would arrive; one that cannot be put into shape stops the run, as in a batch of the API
  const inputOf = (row: any) => applyMapping(row, data.mapping) ?? {}; const fitted: any[] = [];
  if (fit) for (const [i, row] of rows.entries()) {
    const r = await fit(inputOf(row), {}); if ('problems' in r) throw new ValidationError(`Row ${i + 1}: ${r.problems[0].field} ${r.problems[0].message}`);
    fitted.push(r.body);
  }
  const { contentBase64: _drop, rows: _r, ...rest } = data.source || {};
  // write-back settings travel with the run (no extra columns): source.writeBack
  const sourceMeta = writeBack ? { ...rest, writeBack } : rest;
  const run = await prisma.bulkRun.create({ data: {
    projectId: p.id, name: data.name, targetType: data.targetType, targetId, targetVersion, source: sourceMeta, mapping: data.mapping,
    total: rows.length, concurrency: Math.min(Math.max(data.concurrency || 8, 1), 32), createdBy: user.email || user.userId, compareToId: data.compareToId,
  } });
  for (let i = 0; i < rows.length; i += 1000) {
    await prisma.bulkRunRow.createMany({ data: rows.slice(i, i + 1000).map((r, k) => ({ runId: run.id, idx: i + k, input: fit ? fitted[i + k] : inputOf(r) })) });
  }
  await enqueue('bulk.run', { runId: run.id }, { dedupeKey: `bulk:${run.id}:start` });
  return run;
}

const why = (trace: any[]) => (trace || []).map((s: any) => ({ name: s.name, added: s.added, cleared: s.cleared, decision: s.decision, error: s.error, lines: s.lines, lineErrors: s.lineErrors }));

async function runOne(run: any, input: any): Promise<{ output: any; status: string; error?: string; ms: number }> {
  const t0 = Date.now();
  try {
    let output: any;
    if (run.targetType === 'topic') {
      const { runTopic } = await import('./topic-run.js');
      const r: any = await runTopic(run.targetId, input, { serve: true, cacheMs: 5000 });
      // the steps are kept with the row so the dashboard can show why without running it again
      output = { ...r.output, _why: why(r.trace) };
      return { output, status: 'PASSED', ms: Date.now() - t0 };
    } else if (run.targetType === 'rule') {
      const { executeRule } = await import('../services/execute.service.js');
      output = (await inMode(run.source?.draft ? 'draft' : 'served', () => executeRule(run.targetId, input, {}, { userId: '__system__', email: 'bulk@xrules', tenantId: '*', roles: ['OWNER'] } as any)) as any).output;
    } else {
      const body = run.targetType === 'operation' ? { params: {}, query: {}, body: input } : input;
      const r = await runArtifact(run.projectId, run.targetId, body, run.source?.draft ? { draft: true } : { version: run.targetVersion ?? undefined });
      // which step failed is kept with the row
      if (r.error) return { output: r.failure?.details ? { _why: r.failure.details.map(d => ({ name: d.step, error: d.message })) } : null, status: 'ERROR', error: r.error, ms: Date.now() - t0 };
      output = r.output?.__apiResponse ? r.output.body : r.output;
    }
    const passed = output?.passed !== false && output?.pass !== false && output?.valid !== false;
    return { output, status: passed ? 'PASSED' : 'FAILED', ms: Date.now() - t0 };
  } catch (e: any) {
    // no decision: the row keeps its steps (which one failed), never an outcome
    return { output: e instanceof StepFailedError ? { _why: why(e.trace) } : null, status: 'ERROR', error: e?.message || String(e), ms: Date.now() - t0 };
  }
}

async function processRun(runId: string, job?: { id: string; last?: boolean }) {
  let run = await prisma.bulkRun.findUnique({ where: { id: runId } });
  if (run && (run.source as any)?.batch) {
    const { runTopicBatch } = await import('./batch.js'); const { heartbeat } = await import('./queue.js');
    await runTopicBatch(runId, job ? () => heartbeat(job.id) : undefined, job?.last ?? true); return;
  }
  if (!run || ['COMPLETED', 'CANCELLED', 'PAUSED'].includes(run.status)) return;
  if (run.status === 'QUEUED') run = await prisma.bulkRun.update({ where: { id: runId }, data: { status: 'RUNNING', startedAt: run.startedAt ?? new Date() } });
  for (;;) {
    const fresh = await prisma.bulkRun.findUnique({ where: { id: runId }, select: { status: true } });
    if (!fresh || fresh.status !== 'RUNNING') return;   // paused or cancelled between chunks
    const rows = await prisma.bulkRunRow.findMany({ where: { runId, status: 'PENDING' }, orderBy: { idx: 'asc' }, take: CHUNK });
    if (!rows.length) break;
    let i = 0;
    const results: any[] = new Array(rows.length);
    await Promise.all(Array.from({ length: run.concurrency }, async () => {
      for (;;) { const k = i++; if (k >= rows.length) return; results[k] = await runOne(run, rows[k].input); }
    }));
    const wb = (run.source as any)?.writeBack;
    if (wb) await writeBackChunk(run, wb, rows, results);
    await prisma.$transaction(rows.map((r, k) => prisma.bulkRunRow.update({ where: { id: r.id }, data: { output: results[k].output ?? undefined, status: results[k].status, error: results[k].error, ms: results[k].ms } })));
    await refreshCounts(runId);
  }
  const summary: any = await summarize(run);
  const cur = await prisma.bulkRun.findUnique({ where: { id: runId }, select: { summary: true } });
  if ((cur?.summary as any)?.writeBack) summary.writeBack = (cur!.summary as any).writeBack;
  await prisma.bulkRun.update({ where: { id: runId }, data: { status: 'COMPLETED', finishedAt: new Date(), summary } });
}

/** Write the decisions of one chunk to the results table; counts are kept on the run summary. */
async function writeBackChunk(run: any, wb: any, rows: any[], results: any[]) {
  const { writeDecisions, newTraceId, liveVersion } = await import('./integration.js');
  // the release that answered when this product has one live here, else the project's live version name
  const t = run.targetType === 'topic' ? await prisma.topic.findFirst({ where: { id: run.targetId, deletedAt: null } }) : null;
  const served = t ? await (await import('./units.js')).servingOverrides(t as any) : null;
  const version = served?.release || await liveVersion(run.projectId);
  const decidedAt = new Date().toISOString();
  const ctxs = rows.map((r, k) => ({ input: r.input, output: results[k].output, trace: results[k].output?._why, traceId: newTraceId(), runId: run.id,
    version, decidedAt, status: results[k].status, error: results[k].error })).filter(c => c.status !== 'ERROR');
  let written = 0; let error: string | undefined;
  try { written = await writeDecisions(run.projectId, wb, ctxs); } catch (e: any) { error = e?.message || String(e); }
  const cur = await prisma.bulkRun.findUnique({ where: { id: run.id }, select: { summary: true } });
  const prev = (cur?.summary as any)?.writeBack || { written: 0, failed: 0 };
  const next = { table: wb.table, connection: wb.connection, written: prev.written + written, failed: prev.failed + (error ? ctxs.length : 0), lastError: error || prev.lastError };
  await prisma.bulkRun.update({ where: { id: run.id }, data: { summary: { ...((cur?.summary as any) || {}), writeBack: next } } });
}

async function refreshCounts(runId: string) {
  const g = await prisma.bulkRunRow.groupBy({ by: ['status'], where: { runId }, _count: true });
  const c = Object.fromEntries(g.map(x => [x.status, x._count as number]));
  await prisma.bulkRun.update({ where: { id: runId }, data: { passed: c.PASSED || 0, failed: c.FAILED || 0, errored: c.ERROR || 0, processed: (c.PASSED || 0) + (c.FAILED || 0) + (c.ERROR || 0) } });
}

/** What a finished run says as a whole: the findings by rule, and where the rows tell who turned bad, how well that was seen (bulk-stats.ts). */
export async function summarize(run: { id: string; targetType: string; targetId: string; source: any }) {
  const byRule: Record<string, Record<string, number>> = {}; const PAGE = 2000;
  const stats = await countingOf(run); let cursor: string | undefined;
  for (;;) {
    const rows: { id: string; output: any; input?: any }[] = await prisma.bulkRunRow.findMany({ where: { runId: run.id, status: { in: ['FAILED', 'PASSED'] } }, take: PAGE, orderBy: { idx: 'asc' }, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true, output: true, ...(stats.reads() && { input: true }) } });
    if (!rows.length) break;
    for (const r of rows) for (const f of (r.output?.findings || [])) {
      byRule[f.ruleCode] = byRule[f.ruleCode] || {}; byRule[f.ruleCode][f.severity] = (byRule[f.ruleCode][f.severity] || 0) + 1;
    }
    stats.add(rows); if (rows.length < PAGE) break;
    cursor = rows[rows.length - 1].id;
  }
  const s = stats.done(); return { byRule, ...(s && { stats: s }) };
}

registerHandler('bulk.run', async (p, job) => processRun(p.runId, job));
onLost('bulk.run', async (p, message) => {
  const run = await prisma.bulkRun.findUnique({ where: { id: p.runId } }); if (!run || !['QUEUED', 'RUNNING'].includes(run.status)) return;
  await prisma.bulkRun.updateMany({ where: { id: run.id, status: run.status }, data: { status: 'FAILED', finishedAt: new Date(), summary: { ...((run.summary as any) || {}), error: message.slice(0, 500) } as any } });
});

// ---------------------------------------------------------------- control + results
/** What a run ran: a product, a rule or a flow (an API operation is run by its flow). */
export const ranOn = (run: { targetType: string }) => (['topic', 'simulation'].includes(run.targetType) ? 'topic' : run.targetType === 'rule' ? 'rule' : 'flow') as 'topic' | 'rule' | 'flow';
/** Running is open to whoever works in the project, and who started a run reads what came out of it; the others need to see what it ran.
 *  A simulation is kept in the same table, with the versions it compared: it has addresses of its own that leave those out (/platform/sim-runs). */
async function runFor(id: string, user: AuthUser, perm: 'read' | 'write' = 'read') {
  const run = await prisma.bulkRun.findUnique({ where: { id } });
  if (!run || run.targetType === 'simulation') throw new NotFoundError('Bulk run');
  await assertProjectAccess(run.projectId, user, perm);
  if (perm === 'read' && !startedBy(run, user)) await assertViewItem(ranOn(run), run.targetId, user);
  return run;
}
/** The rows of a run, read by a person: they follow View on where they came from, recorded calls also the right to see their inputs. */
async function rowsFor(id: string, user: AuthUser) {
  const run = await runFor(id, user); const s = run.source as any; await assertViewRows(run, user);
  if (s?.kind === 'executions') await assertSeesInputs((await pastRunsOf(run.projectId, s).catch(() => null))?.flowId ?? run.targetId, user);
}
export async function list(projectIdOrSlug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectIdOrSlug, user);
  // asked in the query, so that the newest 100 are the newest of theirs; what a run took from another project is asked below
  const hidden = (await Promise.all((['topic', 'rule', 'flow'] as const).map(k => hiddenIn(k, [p.id], user)))).flat();
  const mine = hidden.length ? { OR: [{ targetId: { notIn: hidden } }, { createdBy: { in: [user.email, user.userId].filter(Boolean) } }] } : {};
  const runs = await prisma.bulkRun.findMany({ where: { projectId: p.id, targetType: { not: 'simulation' }, ...mine }, orderBy: { createdAt: 'desc' }, take: 100 });
  const may = Object.fromEntries(await Promise.all((['topic', 'rule', 'flow'] as const).map(async k => [k, await mayViewIds(k, runs.filter(r => ranOn(r) === k).map(r => r.targetId), user)])));
  return runs.filter(r => startedBy(r, user) || may[ranOn(r)](r.targetId));
}
export const get = (id: string, user: AuthUser) => runFor(id, user);
type RunAction = 'pause' | 'resume' | 'cancel' | 'retry_errors';
/** Who may stop or retry a run may do so without viewing what it ran: the answer then says only where the run stands. */
export async function setStatus(id: string, action: RunAction, user: AuthUser) {
  await steer(id, action, user);
  const run = (await prisma.bulkRun.findUnique({ where: { id } }))!;
  if (startedBy(run, user) || (await mayViewIds(ranOn(run), [run.targetId], user))(run.targetId)) return run;
  return { id: run.id, projectId: run.projectId, status: run.status, processed: run.processed, total: run.total };
}
async function steer(id: string, action: RunAction, user: AuthUser): Promise<unknown> {
  const run = await runFor(id, user, 'write');
  if ((action === 'resume' || action === 'retry_errors') && (run.source as any)?.writeBack) await assertEdit(run.projectId, user, 'integration');
  if (action === 'pause' && run.status === 'RUNNING') return prisma.bulkRun.update({ where: { id }, data: { status: 'PAUSED' } });
  if (action === 'cancel' && !['COMPLETED', 'CANCELLED'].includes(run.status)) return prisma.bulkRun.update({ where: { id }, data: { status: 'CANCELLED', finishedAt: new Date() } });
  if (action === 'resume' && run.status === 'FAILED' && run.processed && (run.source as any)?.batch && (run.source as any).writeBack && !(run.source as any).writeBack.key?.length)
    throw new ValidationError('This run would start at its first row again, and its results table has no key columns: the rows written so far would be there twice. Remove them and start a new run');
  // a product batch starts at its first row each time, so it is not tried again by itself (as when it was created)
  if (action === 'resume' && ['PAUSED', 'FAILED'].includes(run.status)) { await prisma.bulkRun.update({ where: { id }, data: { status: 'RUNNING', finishedAt: null } }); await closeJobs('bulk.run', id); return enqueue('bulk.run', { runId: id }, (run.source as any)?.batch ? { maxAttempts: 1 } : {}); }
  if (action === 'retry_errors') {
    await prisma.bulkRunRow.updateMany({ where: { runId: id, status: 'ERROR' }, data: { status: 'PENDING', error: null } });
    await prisma.bulkRun.update({ where: { id }, data: { status: 'RUNNING', finishedAt: null } });
    return enqueue('bulk.run', { runId: id });
  }
  throw new ValidationError(`Cannot ${action} a ${run.status.toLowerCase()} run`);
}
export async function rows(id: string, user: AuthUser, o: { status?: string; offset?: number; limit?: number }) {
  await rowsFor(id, user);
  return prisma.bulkRunRow.findMany({ where: { runId: id, ...(o.status ? { status: o.status } : {}) }, orderBy: { idx: 'asc' }, skip: o.offset || 0, take: Math.min(o.limit || 100, 1000) });
}
const csvCell = (v: any) => { const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
/** CSV: original columns + result, error and finding codes. Streamed in pages. */
export async function* resultsCsv(id: string, user: AuthUser) {
  await rowsFor(id, user);
  const first = await prisma.bulkRunRow.findFirst({ where: { runId: id }, orderBy: { idx: 'asc' } });
  const cols = Object.keys((first?.input as any) || {});
  yield '﻿' + [...cols, 'result', 'error', 'findings'].map(csvCell).join(',') + '\n';
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.bulkRunRow.findMany({ where: { runId: id }, orderBy: { idx: 'asc' }, take: 2000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    if (!page.length) break;
    yield page.map(r => [...cols.map(c => (r.input as any)?.[c]), r.status, r.error, ((r.output as any)?.findings || []).map((f: any) => `${f.severity}:${f.ruleCode}`).join(' ')].map(csvCell).join(',')).join('\n') + '\n';
    cursor = page[page.length - 1].id;
  }
}
/** Rows whose result differs between two runs over the same input order. */
export async function compare(id: string, otherId: string, user: AuthUser) {
  await rowsFor(id, user); const [run, other] = [await runFor(id, user), await runFor(otherId, user)];
  const diff = await prisma.$queryRawUnsafe<any[]>(`
    SELECT a.idx, a.status AS "now", b.status AS "before", a.input
    FROM bulk_run_rows a JOIN bulk_run_rows b ON b."runId" = $2 AND b.idx = a.idx
    WHERE a."runId" = $1 AND a.status <> b.status ORDER BY a.idx LIMIT 1000`, id, otherId);
  const counts: Record<string, number> = {};
  for (const d of diff) counts[`${d.before}→${d.now}`] = (counts[`${d.before}→${d.now}`] || 0) + 1;
  return { changed: diff.length, counts, rows: diff, stats: statsBeside(run.summary, other.summary) };
}

/** Synchronous batch for the gateway: up to 1,000 items, run with limited concurrency. ids[k] is the record of item k. */
export async function runBatch(projectId: string, flowId: string, items: any[], concurrency = 8, record?: NonNullable<Parameters<typeof runArtifact>[3]>['record']) {
  const out: any[] = new Array(items.length); const ids: (string | null)[] = new Array(items.length).fill(null); let i = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (;;) { const k = i++; if (k >= items.length) return;
      const r = await runArtifact(projectId, flowId, { params: {}, query: {}, body: items[k] }, { record }); ids[k] = r.executionId ?? null;
      out[k] = r.error ? { error: r.callerText ?? r.error, ...(r.executionId && { executionId: r.executionId }), ...(r.failure && { code: r.failure.code, details: r.failure.details }) } : r.output?.__apiResponse ? r.output.body : r.output; }
  }));
  return { results: out, ids };
}

/** Backtest: run the published version and the draft over the same past inputs, then compare. */
export async function backtest(data: { projectId: string; flow: string; since?: string; limit?: number; operationId?: string; stats?: { score?: string; bad?: string } }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'write');
  const f = await prisma.flow.findFirst({ where: { projectId: p.id, OR: [{ id: data.flow }, { slug: data.flow }] } });
  if (!f) throw new NotFoundError('Flow');
  const src = { kind: 'executions', flowId: f.id, operationId: data.operationId, since: data.since, limit: data.limit || 2000, ...(data.stats && { stats: data.stats }) };
  const live = await createBulkRun({ projectId: p.id, name: `Backtest: ${f.slug} (live)`, targetType: 'decision_flow', target: f.id, source: src }, user);
  const draft = await createBulkRun({ projectId: p.id, name: `Backtest: ${f.slug} (draft)`, targetType: 'decision_flow', target: f.id, source: { ...src, draft: true }, compareToId: live.id }, user);
  return { liveRunId: live.id, draftRunId: draft.id, compareUrl: `/platform/bulk/${draft.id}/compare/${live.id}` };
}
