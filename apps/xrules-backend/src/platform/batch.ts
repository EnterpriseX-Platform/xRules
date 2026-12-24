// Batch decisions for a topic (end-of-day portfolio runs, PoC Benchmark 2: 1.5M rows in 20 minutes).
// The normal bulk run stores every input row first, then runs each row through runTopic, which reads the topic, its
// rules, the reason list and the words from the database again for every row, and updates every row one by one.
// Here the release is resolved once, the topic is compiled once per thread, rows stream from the source in pages
// (server-side cursor), worker threads decide them in parallel, and results go out with multi-row inserts.
// Full traces are kept only for a sample and for errors; every row keeps its summary in the results table.
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { prisma } from '../config/database.js';
import type { Limit } from './limits-run.js';
import { NotPublishedError, servedPlan, StepFailedError, type ServedPlan } from './served.js';

export type TraceMode = 'none' | 'errors' | 'sample' | 'all';
export interface BatchOptions { workers?: number; pageSize?: number; traces?: TraceMode; sampleEvery?: number; keepRows?: 'all' | 'sample' }
export interface BatchSetup { topicId: string; plan: ServedPlan; /** what every decision must keep, as approved when the run began */ limits: Limit[]; mapping?: any; columns?: Record<string, any> | null; traces: TraceMode; sampleEvery: number; runId: string; version: string; topic: string }
export interface RowResult { ok: boolean; ms: number; outcome?: any; decisionResult?: any; reason?: any; error?: string; written?: Record<string, any>; keep?: { input: any; output: any } }

const sampled = (s: BatchSetup, idx: number) => s.traces === 'all' || (s.traces === 'sample' && idx % Math.max(1, s.sampleEvery) === 0);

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

const whyOf = (trace: any[]) => (trace || []).map((x: any) => ({ name: x.name, added: x.added, cleared: x.cleared, decision: x.decision, error: x.error, lines: x.lines, lineErrors: x.lineErrors }));

/** Decide a slice of rows with a compiled topic. Runs inside a worker thread (or inline when workers = 0). */
export async function decideRows(c: { decide: (input: any, o?: { lines?: boolean }) => Promise<{ output: any; trace: any[] }> }, s: BatchSetup, rows: any[], base: number): Promise<RowResult[]> {
  const { newTraceId } = await import('./integration.js');
  const { renderColumns } = await import('../data/writers.js');
  const out: RowResult[] = new Array(rows.length);
  const decidedAt = new Date().toISOString();
  for (let k = 0; k < rows.length; k++) {
    const idx = base + k; const input = applyMapping(rows[k], s.mapping) ?? {};
    const keepTrace = sampled(s, idx);
    const t0 = performance.now();
    try {
      const r = await c.decide(input, { lines: keepTrace });
      const ms = performance.now() - t0;
      const why = keepTrace ? whyOf(r.trace) : null;
      const o = r.output || {};
      out[k] = { ok: true, ms, outcome: o.outcome, decisionResult: o.decisionResult, reason: o.reason,
        ...(s.columns && { written: renderColumns(s.columns, { input, output: o, trace: why, traceId: newTraceId(), runId: s.runId, version: s.version, decidedAt, status: 'PASSED', topic: s.topic }) }),
        ...(keepTrace && { keep: { input, output: { ...o, _why: why } } }) };
    } catch (e: any) {
      out[k] = { ok: false, ms: performance.now() - t0, error: String(e?.message || e), ...(s.traces !== 'none' && { keep: { input, output: e instanceof StepFailedError ? { _why: whyOf(e.trace) } : null } }) };
    }
  }
  return out;
}

/** A pool of worker threads, each holding the compiled topic. send() resolves with the results of one slice. */
class Pool {
  private ws: Worker[] = []; private next = 0; private seq = 0; private dead: Error | null = null;
  private wait = new Map<number, { ok: (r: RowResult[]) => void; no: (e: Error) => void }>();
  constructor(n: number, setup: BatchSetup) {
    for (let i = 0; i < n; i++) {
      const w = new Worker(path.join(__dirname, 'batch-worker.js'), { workerData: setup });
      w.on('message', (m: any) => { const p = this.wait.get(m.id); if (!p) return; this.wait.delete(m.id); m.error ? p.no(new Error(m.error)) : p.ok(m.results); });
      // a thread that dies fails the run (no row is silently skipped)
      const die = (e: Error) => { this.dead ||= e; for (const p of this.wait.values()) p.no(e); this.wait.clear(); };
      w.on('error', die);
      w.on('exit', code => { if (code !== 0) die(new Error(`Batch thread stopped (exit ${code})`)); });
      this.ws.push(w);
    }
  }
  send(rows: any[], base: number): Promise<RowResult[]> {
    if (this.dead) return Promise.reject(this.dead);
    const id = ++this.seq; const w = this.ws[this.next++ % this.ws.length];
    return new Promise((ok, no) => { this.wait.set(id, { ok, no }); w.postMessage({ id, rows, base }); });
  }
  async close() { await Promise.all(this.ws.map(w => w.terminate())); }
}

/** Stream the source in pages; returns the number of rows read. */
async function streamSource(projectId: string, source: any, pageSize: number, onPage: (rows: any[]) => Promise<boolean | void>): Promise<number> {
  if (source.kind === 'sql') {
    const { resolveBySlug } = await import('../services/connections.service.js');
    const { queryPages } = await import('../data/connectors.js');
    let left = source.limit || Infinity; let n = 0;
    await queryPages(await resolveBySlug(projectId, source.connection), source.sql, source.params || [], pageSize, async rows => {
      if (rows.length > left) rows = rows.slice(0, left);
      left -= rows.length; n += rows.length;
      const go = await onPage(rows);
      return go !== false && left > 0;
    });
    return n;
  }
  if (source.kind === 'dataset') {
    const { findDataset } = await import('../data/datasets-runtime.js');
    const ds = await findDataset(projectId, source.dataset);
    let after = -1; let n = 0; const limit = source.limit || Infinity;
    while (n < limit) {
      const rows = await prisma.datasetRow.findMany({ where: { snapshotId: ds.activeSnapshotId, idx: { gt: after } }, orderBy: { idx: 'asc' }, take: Math.min(pageSize, limit - n), select: { idx: true, data: true } });
      if (!rows.length) break;
      after = rows[rows.length - 1].idx; n += rows.length;
      if ((await onPage(rows.map(r => r.data))) === false) break;
    }
    return n;
  }
  const all: any[] = source.kind === 'rows' ? source.rows || [] : [];
  for (let i = 0; i < all.length; i += pageSize) if ((await onPage(all.slice(i, i + pageSize))) === false) break;
  return all.length;
}

/** Run a topic over a whole source as a batch. Called by the bulk queue for runs created with source.batch. */
/** last: the queue will not try this job again. */
export async function runTopicBatch(runId: string, beat?: () => Promise<void>, last = true) {
  let run = await prisma.bulkRun.findUnique({ where: { id: runId } });
  if (!run || ['COMPLETED', 'CANCELLED', 'PAUSED', 'FAILED'].includes(run.status)) return;
  const src: any = run.source || {};
  const o: BatchOptions = src.batch || {};
  // threads run the compiled build (dist/*.js); run from source (tsx) the rows are decided on this thread
  const threads = !__filename.endsWith('.ts');
  const workers = threads ? Math.max(0, Math.min(Number(o.workers ?? Math.max(1, os.availableParallelism() - 1)), 16)) : 0;
  const pageSize = Math.max(500, Math.min(Number(o.pageSize || 5000), 50_000));
  const slice = Math.max(50, Math.ceil(pageSize / Math.max(1, workers * 2)));
  const traces: TraceMode = (['none', 'errors', 'sample', 'all'] as const).includes(o.traces as any) ? o.traces! : 'sample';
  const wb = src.writeBack;
  const keepAll = !wb || o.keepRows === 'all';   // without a results table every row keeps its summary in bulk_run_rows

  const t = await prisma.topic.findFirst({ where: { id: run.targetId, deletedAt: null } });
  if (!t) throw new Error('Product not found');
  // what this run serves, worked out once: every thread runs the same versions, also when someone publishes meanwhile
  // a product nobody approved is refused for good; any other error is tried again while the queue still will
  let plan: ServedPlan, limits: Limit[];
  try { plan = await servedPlan(t as any); limits = await (await import('./limits.js')).limitsFor(t.projectId, t.id); } catch (e: any) {
    const refused = e instanceof NotPublishedError;
    if (refused || last) await prisma.bulkRun.update({ where: { id: runId }, data: { status: 'FAILED', finishedAt: new Date(), summary: { error: String(e?.message || e) } as any } });
    if (refused) return;
    throw e;
  }
  const served = plan.release;
  const { liveVersion } = await import('./integration.js');
  const setup: BatchSetup = { topicId: t.id, plan, limits, mapping: run.mapping, columns: wb?.columns || null, traces, sampleEvery: Number(o.sampleEvery || 1000),
    runId, version: served?.name || await liveVersion(run.projectId), topic: t.name };

  if (run.status === 'QUEUED') run = await prisma.bulkRun.update({ where: { id: runId }, data: { status: 'RUNNING', startedAt: run.startedAt ?? new Date() } });
  const started = Date.now();
  const pool = workers > 0 ? new Pool(workers, setup) : null;
  const inline = pool ? null : await (await import('./topic-run.js')).compileTopic(t.id, { plan, limits });
  const rc = wb ? await (await import('../services/connections.service.js')).resolveBySlug(run.projectId, wb.connection) : null;
  const { writeRows } = await import('../data/writers.js');

  const stats = { processed: 0, passed: 0, errored: 0, written: 0, writeFailed: 0, decideMs: 0, maxMs: 0, readMs: 0, writeMs: 0, outcomes: {} as Record<string, number>, lastError: undefined as string | undefined };
  let idx = 0; let stopped = false; let pending: Promise<void> = Promise.resolve();
  let lastBeat = Date.now(); let readAt = Date.now();
  try {
    await streamSource(run.projectId, src, pageSize, async rows => {
      stats.readMs += Date.now() - readAt;
      const base = idx; idx += rows.length;
      // decide this page while the previous page is still being written
      const parts: Promise<RowResult[]>[] = [];
      for (let i = 0; i < rows.length; i += slice) parts.push(pool ? pool.send(rows.slice(i, i + slice), base + i) : decideRows(inline!, setup, rows.slice(i, i + slice), base + i));
      const results = (await Promise.all(parts)).flat();
      await pending;
      pending = (async () => {
        const w0 = Date.now();
        const written = results.filter(r => r.written).map(r => r.written!);
        if (rc && written.length) {
          try { stats.written += await writeRows(rc, wb.table, written, { key: wb.key }); }
          catch (e: any) { stats.writeFailed += written.length; stats.lastError = e?.message || String(e); }
        }
        const keep = results.map((r, k) => ({ r, k })).filter(({ r }) => keepAll || r.keep);
        for (let i = 0; i < keep.length; i += 1000) {
          await prisma.bulkRunRow.createMany({ skipDuplicates: true, data: keep.slice(i, i + 1000).map(({ r, k }) => ({ runId, idx: base + k,
            input: r.keep?.input ?? {}, output: (r.keep?.output ?? (r.ok ? { outcome: r.outcome, decisionResult: r.decisionResult, reason: r.reason } : undefined)) as any,
            status: r.ok ? 'PASSED' : 'ERROR', error: r.error, ms: Math.round(r.ms) })) });
        }
        stats.writeMs += Date.now() - w0;
      })();
      for (const r of results) {
        stats.processed++; stats.decideMs += r.ms; if (r.ms > stats.maxMs) stats.maxMs = r.ms;
        if (r.ok) { stats.passed++; const k = String(r.outcome ?? '(none)'); stats.outcomes[k] = (stats.outcomes[k] || 0) + 1; } else stats.errored++;
      }
      // progress, pause / cancel and the queue heartbeat once per page
      const fresh = await prisma.bulkRun.update({ where: { id: runId }, data: { processed: stats.processed, passed: stats.passed, errored: stats.errored, total: Math.max(run!.total, stats.processed) }, select: { status: true } });
      if (beat && Date.now() - lastBeat > 30_000) { await beat().catch(() => {}); lastBeat = Date.now(); }
      readAt = Date.now();
      if (fresh.status !== 'RUNNING') { stopped = true; return false; }
    });
    await pending;
  } finally { await pool?.close(); }

  const secs = (Date.now() - started) / 1000;
  const summary = {
    batch: { workers, pageSize, traces, sampleEvery: setup.sampleEvery, release: served ? { id: served.id, name: served.name } : null,
      seconds: Math.round(secs * 10) / 10, rowsPerSecond: Math.round(stats.processed / Math.max(secs, 0.001)),
      avgMs: stats.processed ? Math.round((stats.decideMs / stats.processed) * 1000) / 1000 : 0, maxMs: Math.round(stats.maxMs * 10) / 10,
      readSeconds: Math.round(stats.readMs / 100) / 10, writeSeconds: Math.round(stats.writeMs / 100) / 10, cpus: os.availableParallelism() },
    outcomes: stats.outcomes,
    ...(wb && { writeBack: { table: wb.table, connection: wb.connection, written: stats.written, failed: stats.writeFailed, lastError: stats.lastError } }),
  };
  await prisma.bulkRun.update({ where: { id: runId }, data: { summary: summary as any, processed: stats.processed, passed: stats.passed, errored: stats.errored, total: stats.processed,
    ...(stopped ? {} : { status: 'COMPLETED', finishedAt: new Date() }) } });
  return summary;
}
