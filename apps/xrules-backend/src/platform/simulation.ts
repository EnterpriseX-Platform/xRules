// Large-scale simulation: a topic over a whole dataset (millions of past applications), decided by two versions
// (Live vs Draft, the baseline, or any two releases). The result is an impact summary kept as a simulation run
// (a bulk run with targetType 'simulation') that an approval can carry as evidence.
//
// How it scales: the dataset is cut into chunks of rows; each chunk is a queue job, so every API replica claims
// chunks (FOR UPDATE SKIP LOCKED) and decides them on its own worker threads. A thread decides a slice both ways and
// returns only the totals, so nothing per row is written. A finished chunk stores its totals; the run is the sum of
// its chunks. Cancel / pause are read once per page; resume queues only the chunks that have no totals yet.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { prisma } from '../config/database.js';
import { assertProjectAccess } from '../services/_access.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import { enqueue, registerHandler, heartbeat } from './queue.js';
import { emptyAgg, mergeAgg, summarise, getPath, type Agg, type Sample, type SimSpec } from './sim-agg.js';

const KIND = 'simulation';
const CHUNK_ROW = (c: number) => -1 - c;          // a chunk's totals live in bulk_run_rows at a negative index
const who = (u: AuthUser) => u.email || u.userId;

// ------------------------------------------------------------------------------------------- versions
type Ref = string; // draft | live | baseline | release:<id>
async function resolveVersion(t: any, ref: Ref): Promise<{ overrides: Record<string, any>; label: string }> {
  const rules = await prisma.rule.findMany({ where: { topicId: t.id, status: { not: 'ARCHIVED' as any } }, select: { id: true, type: true, definition: true } });
  if (ref === 'draft') return { overrides: Object.fromEntries(rules.map(r => [r.id, r.definition])), label: 'Draft' };
  if (ref === 'live') {
    const s = await (await import('./units.js')).servingOverrides(t);
    if (!s) throw new ValidationError('Nothing is live for this product in this environment: pick a release or the baseline instead');
    return { overrides: { ...Object.fromEntries(rules.map(r => [r.id, r.definition])), ...s.overrides }, label: `Live (${s.release})` };
  }
  if (ref === 'baseline') {
    const kept = await prisma.topicBaseline.findUnique({ where: { topicId: t.id } });
    const base: any = kept?.rules || (t.settings as any)?.baseline?.rules;
    if (!base) throw new ValidationError('This product has no baseline');
    const empty = (type: string) => (type === 'FORMULA' ? { lines: [] } : { inputs: [], outputs: [], rules: [] });
    return { overrides: Object.fromEntries(rules.map(r => [r.id, base[r.id]?.definition ?? empty(String(r.type))])), label: `Baseline (${kept ? kept.takenAt.toISOString().slice(0, 10) : 'kept'})` };
  }
  const m = ref.match(/^release:(.+)$/);
  if (m) { const r = await (await import('./units.js')).releaseOverrides(t.projectId, m[1]); return { overrides: { ...Object.fromEntries(rules.map(x => [x.id, x.definition])), ...r.overrides }, label: `Release ${r.name}` }; }
  throw new ValidationError('A version is draft, live, baseline or release:<id>');
}

/** What the Simulation page offers: the versions, the datasets and the fields to break results down by. */
export async function options(topicId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Topic');
  await assertProjectAccess(t.projectId, user);
  const U = await import('./units.js');
  const served = await U.servingOverrides(t as any).catch(() => null);
  const product = t.product || t.name;
  const releases = await prisma.release.findMany({ where: { projectId: t.projectId, manifest: { path: ['unit'], equals: `product:${product}` } }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, name: true, createdAt: true } });
  const baseline = await prisma.topicBaseline.findUnique({ where: { topicId: t.id }, select: { takenAt: true } });
  const versions = [
    ...(served ? [{ ref: 'live', label: `Live (${served.release})` }] : []),
    { ref: 'draft', label: 'Draft' },
    ...(baseline || (t.settings as any)?.baseline ? [{ ref: 'baseline', label: 'Baseline' }] : []),
    ...releases.map(r => ({ ref: `release:${r.id}`, label: `Release ${r.name}` })),
  ];
  const all = await prisma.dataset.findMany({ where: { projectId: t.projectId }, orderBy: { updatedAt: 'desc' }, select: { slug: true, name: true, rowCount: true, activeSnapshotId: true, inline: true } });
  const datasets = all.filter(d => d.activeSnapshotId).map(d => ({ slug: d.slug, name: d.name, rows: d.rowCount }));
  // what a large dataset can be made from: any dataset with rows, kept as a snapshot or inline
  const seeds = all.filter(d => d.activeSnapshotId || Array.isArray(d.inline)).map(d => ({ slug: d.slug, name: d.name, rows: d.activeSnapshotId ? d.rowCount : (d.inline as any[]).length }));
  const set = (t.settings as any) || {};
  return { topic: { id: t.id, name: t.name, product }, versions, datasets, seeds, approve: [set.noReason?.outcome || 'Approve'] };
}

/** Fields of a dataset (from its first rows) with suggested bands for numbers. */
export async function fields(projectId: string, slug: string, user: AuthUser) {
  const p = await assertProjectAccess(projectId, user);
  const ds = await prisma.dataset.findFirst({ where: { projectId: p.id, slug } }); if (!ds?.activeSnapshotId) throw new NotFoundError('Dataset');
  const rows = (await readRows(ds.activeSnapshotId, 0, Math.min(2000, ds.rowCount || 2000))).map(r => r.data as any);
  return { fields: fieldsOf(rows) };
}
function fieldsOf(rows: any[]) {
  const paths = new Map<string, any[]>();
  const walk = (o: any, pre: string, depth: number) => { for (const [k, v] of Object.entries(o || {})) { const p = pre ? `${pre}.${k}` : k; if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) walk(v, p, depth + 1); else if (!Array.isArray(v)) { const a = paths.get(p) || []; a.push(v); paths.set(p, a); } } };
  rows.forEach(r => walk(r, '', 0));
  return Array.from(paths.entries()).map(([field, vs]) => {
    const nums = vs.map(v => (typeof v === 'number' ? v : NaN)).filter(Number.isFinite).sort((a, b) => a - b);
    const distinct = new Set(vs.map(v => String(v))).size;
    const numeric = nums.length > vs.length * 0.8 && distinct > 12;
    return { field, numeric, distinct, bands: numeric ? niceBands(nums) : undefined };
  });
}
/** five bands at the quintiles, rounded to two significant figures */
function niceBands(sorted: number[]) {
  const q = [0.2, 0.4, 0.6, 0.8].map(p => sorted[Math.floor(p * (sorted.length - 1))]);
  const r = (x: number) => { if (x === 0) return 0; const e = Math.pow(10, Math.floor(Math.log10(Math.abs(x))) - 1); return Math.round(x / e) * e; };
  return Array.from(new Set(q.map(r))).sort((a, b) => a - b);
}

// ------------------------------------------------------------------------------------------- reading rows
/** A made-up dataset ("Make a large dataset") keeps only its seed rows; each row is made when it is read, the same every time. */
type Virtual = { seeds: any[]; spread: number; seed: number };
const virtuals = new Map<string, Promise<Virtual | null>>();
function virtualOf(snapshotId: string) {
  let v = virtuals.get(snapshotId);
  if (!v) { v = prisma.datasetSnapshot.findUnique({ where: { id: snapshotId }, select: { qualityReport: true } }).then(s => { const q: any = s?.qualityReport; return q?.virtual && Array.isArray(q.seeds) ? { seeds: q.seeds, spread: q.spread ?? 0.15, seed: q.seed ?? 42 } : null; }); virtuals.set(snapshotId, v); }
  return v;
}
export function virtualRow(v: Virtual, idx: number) {
  const r = rng((v.seed * 2654435761 + idx * 40503) >>> 0);
  const s = v.seeds[Math.floor(r() * v.seeds.length)]; const o = v.seeds[Math.floor(r() * v.seeds.length)];
  return perturb(s, o, v.spread, r, idx + 1);
}
/** rows [from, to) of a dataset snapshot, stored or made on read */
async function readRows(snapshotId: string, from: number, to: number): Promise<{ idx: number; data: any }[]> {
  if (from >= to) return [];
  const v = await virtualOf(snapshotId);
  if (v) { const out = new Array(to - from); for (let i = from; i < to; i++) out[i - from] = { idx: i, data: virtualRow(v, i) }; return out; }
  return prisma.datasetRow.findMany({ where: { snapshotId, idx: { gte: from, lt: to } }, orderBy: { idx: 'asc' }, select: { idx: true, data: true } });
}

// ------------------------------------------------------------------------------------------- create
export interface CreateSim { topicId: string; dataset: string; a: Ref; b: Ref; name?: string; approve?: string[]; lineField?: string | null; riskField?: string | null;
  segments?: { field: string; bands?: number[] }[]; limit?: number; chunkSize?: number; threads?: number; mask?: string[] }

export async function create(data: CreateSim, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Topic');
  await assertProjectAccess(t.projectId, user, 'write');
  if (!data.a || !data.b) throw new ValidationError('Pick version A and version B');
  const ds = await prisma.dataset.findFirst({ where: { projectId: t.projectId, slug: data.dataset } });
  if (!ds?.activeSnapshotId) throw new ValidationError('Pick a dataset that has rows');
  const snap = await prisma.datasetSnapshot.findUnique({ where: { id: ds.activeSnapshotId } });
  const rows = Math.min(snap?.rowCount || ds.rowCount, data.limit && data.limit > 0 ? data.limit : Infinity);
  if (!rows) throw new ValidationError('The dataset has no rows');
  const [A, B] = await Promise.all([resolveVersion(t, data.a), resolveVersion(t, data.b)]);
  const chunkSize = Math.max(5_000, Math.min(Number(data.chunkSize || 50_000), 500_000));
  const chunks = Math.ceil(rows / chunkSize);
  // fields named in the run are filled from the dataset's first rows (bands for numbers)
  let segments = (data.segments || []).filter(s => s?.field).slice(0, 8);
  if (segments.some(s => !s.bands)) {
    const sample = (await readRows(ds.activeSnapshotId!, 0, Math.min(2000, rows))).map(r => r.data as any);
    const f = new Map(fieldsOf(sample).map(x => [x.field, x]));
    segments = segments.map(s => (s.bands || s.field.startsWith('out.') ? s : { field: s.field, ...(f.get(s.field)?.numeric && { bands: f.get(s.field)!.bands }) }));
  }
  const sim = {
    a: { ref: data.a, label: A.label }, b: { ref: data.b, label: B.label },
    approve: (data.approve?.length ? data.approve : [((t.settings as any)?.noReason?.outcome) || 'Approve']).map(String),
    lineField: data.lineField || null, riskField: data.riskField || null, segments,
    mask: Array.from(new Set([...(ds.piiFields || []), ...(data.mask || [])])),
    chunkSize, chunks, threads: data.threads ? Math.max(1, Math.min(Number(data.threads), 8)) : null,
    overridesA: A.overrides, overridesB: B.overrides,
  };
  const run = await prisma.bulkRun.create({ data: {
    projectId: t.projectId, name: data.name || `${t.name}: ${A.label} vs ${B.label}`, targetType: KIND, targetId: t.id,
    source: { kind: 'dataset', dataset: ds.slug, datasetName: ds.name, snapshotId: ds.activeSnapshotId, sim } as any, total: rows, createdBy: who(user) } });
  for (let c = 0; c < chunks; c++) await enqueue('sim.chunk', { runId: run.id, chunk: c }, { dedupeKey: `sim:${run.id}:${c}:0`, maxAttempts: 3 });
  return view(run);
}

// ------------------------------------------------------------------------------------------- threads
class Pool {
  private ws: Worker[] = []; private next = 0; private seq = 0; private dead: Error | null = null;
  private wait = new Map<number, { ok: (r: any) => void; no: (e: Error) => void }>();
  constructor(n: number, spec: SimSpec) {
    // the compiled build runs sim-worker.js; from source (tests, tsx) the same file runs through the loader
    const file = path.join(__dirname, __filename.endsWith('.ts') ? 'sim-worker.ts' : 'sim-worker.js');
    for (let i = 0; i < n; i++) {
      const w = new Worker(file, { workerData: spec, ...(__filename.endsWith('.ts') && { execArgv: ['--import', 'tsx'] }) });
      w.on('message', (m: any) => { const p = this.wait.get(m.id); if (!p) return; this.wait.delete(m.id); m.error ? p.no(new Error(m.error)) : p.ok(m.result); });
      const die = (e: Error) => { this.dead ||= e; for (const p of this.wait.values()) p.no(e); this.wait.clear(); };
      w.on('error', die); w.on('exit', code => { if (code !== 0) die(new Error(`Simulation thread stopped (exit ${code})`)); });
      this.ws.push(w);
    }
  }
  send(rows: any[], base: number): Promise<{ agg: Agg; samples: Sample[] }> {
    if (this.dead) return Promise.reject(this.dead);
    const id = ++this.seq; const w = this.ws[this.next++ % this.ws.length];
    return new Promise((ok, no) => { this.wait.set(id, { ok, no }); w.postMessage({ id, rows, base }); });
  }
  async close() { await Promise.all(this.ws.map(w => w.terminate())); }
}
/** threads per replica: the run's choice, else XRULES_SIM_THREADS, else the CPUs this container may use */
function threadCount(sim: any) {
  if (sim.threads) return sim.threads;
  if (process.env.XRULES_SIM_THREADS) return Math.max(1, Number(process.env.XRULES_SIM_THREADS));
  let n = os.availableParallelism();
  try { const [q, p] = fs.readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/); if (q !== 'max') n = Math.min(n, Math.max(1, Math.round(Number(q) / Number(p)))); } catch { /* not in a container */ }
  return Math.max(1, n);
}
const pools = new Map<string, { pool: Pool; users: number; idle?: NodeJS.Timeout; threads: number }>();
function poolFor(runId: string, t: any, sim: any) {
  let p = pools.get(runId);
  if (!p) {
    const spec: SimSpec = { topicId: t.id, overridesA: sim.overridesA, overridesB: sim.overridesB, approve: sim.approve, lineField: sim.lineField, riskField: sim.riskField, segments: sim.segments, mask: sim.mask, samplesPerSlice: 5 };
    const threads = threadCount(sim);
    p = { pool: new Pool(threads, spec), users: 0, threads }; pools.set(runId, p);
  }
  if (p.idle) { clearTimeout(p.idle); p.idle = undefined; }
  p.users++;
  return p;
}
function releasePool(runId: string, now = false) {
  const p = pools.get(runId); if (!p) return;
  p.users = Math.max(0, p.users - 1);
  if (p.users === 0) { const close = () => { if (pools.get(runId) === p && p.users === 0) { pools.delete(runId); p.pool.close().catch(() => {}); } }; if (now) close(); else { p.idle = setTimeout(close, 60_000); p.idle.unref?.(); } }
}

// ------------------------------------------------------------------------------------------- one chunk
async function runChunk(runId: string, chunk: number, jobId?: string) {
  let run = await prisma.bulkRun.findUnique({ where: { id: runId } });
  if (!run || run.targetType !== KIND || ['COMPLETED', 'CANCELLED', 'PAUSED', 'FAILED'].includes(run.status)) return;
  if (await prisma.bulkRunRow.findUnique({ where: { runId_idx: { runId, idx: CHUNK_ROW(chunk) } }, select: { id: true } })) return finishIfDone(runId);
  const src: any = run.source; const sim = src.sim;
  const t = await prisma.topic.findFirst({ where: { id: run.targetId } }); if (!t) throw new NotFoundError('Topic');
  if (run.status === 'QUEUED') await prisma.bulkRun.updateMany({ where: { id: runId, status: 'QUEUED' }, data: { status: 'RUNNING', startedAt: new Date() } });
  const from = chunk * sim.chunkSize; const to = Math.min(from + sim.chunkSize, run.total);
  const P = poolFor(runId, t, sim);
  const page = 4000; const slice = Math.max(100, Math.ceil(page / (P.threads * 2)));
  const agg = emptyAgg(); const samples: Sample[] = []; let done = 0; let stopped = false;
  const t0 = Date.now(); let lastBeat = Date.now();
  const read = (a: number) => readRows(src.snapshotId, a, Math.min(a + page, to));
  try {
    let at = from; let next = read(at);
    while (at < to) {
      const rows = await next; const base = at; at = Math.min(at + page, to); next = read(at);   // read the next page while this one is decided
      if (!rows.length) continue;
      const parts: Promise<{ agg: Agg; samples: Sample[] }>[] = [];
      for (let i = 0; i < rows.length; i += slice) parts.push(P.pool.send(rows.slice(i, i + slice).map(r => r.data), rows[i].idx));
      for (const r of await Promise.all(parts)) { mergeAgg(agg, r.agg); if (samples.length < 60) samples.push(...r.samples.slice(0, 60 - samples.length)); }
      done += rows.length;
      const fresh: any[] = await prisma.$queryRawUnsafe(`UPDATE bulk_runs SET processed = processed + $2 WHERE id = $1 RETURNING status`, runId, rows.length);
      if (jobId && Date.now() - lastBeat > 30_000) { await heartbeat(jobId).catch(() => {}); lastBeat = Date.now(); }
      if (fresh[0]?.status !== 'RUNNING') { stopped = true; break; }
      void base;
    }
  } catch (e) {
    await prisma.$executeRawUnsafe(`UPDATE bulk_runs SET processed = GREATEST(0, processed - $2) WHERE id = $1`, runId, done);
    releasePool(runId, true); throw e;
  }
  releasePool(runId);
  // a second copy of a chunk (taken again after a redeploy) can find the run already finished: it leaves the count alone
  if (stopped) { await prisma.$executeRawUnsafe(`UPDATE bulk_runs SET processed = GREATEST(0, processed - $2) WHERE id = $1 AND status <> 'COMPLETED'`, runId, done); return; }
  await prisma.bulkRunRow.create({ data: { runId, idx: CHUNK_ROW(chunk), status: 'CHUNK', input: { from, to, host: os.hostname(), threads: P.threads, seconds: (Date.now() - t0) / 1000 } as any, output: { agg, samples } as any, ms: Date.now() - t0 } }).catch(() => {});
  return finishIfDone(runId);
}

async function finishIfDone(runId: string) {
  const run = await prisma.bulkRun.findUnique({ where: { id: runId } }); if (!run || run.status !== 'RUNNING') return;
  const sim = (run.source as any).sim;
  const parts = await prisma.bulkRunRow.findMany({ where: { runId, status: 'CHUNK' }, select: { input: true, output: true } });
  if (parts.length < sim.chunks) return;
  const g = emptyAgg(); const all: Sample[] = []; const hosts = new Map<string, { chunks: number; rows: number; seconds: number; threads: number }>();
  for (const p of parts) {
    const o: any = p.output; const i: any = p.input; mergeAgg(g, o.agg); all.push(...(o.samples || []));
    const h = hosts.get(i.host) || { chunks: 0, rows: 0, seconds: 0, threads: i.threads }; h.chunks++; h.rows += i.to - i.from; h.seconds += i.seconds; hosts.set(i.host, h);
  }
  const finishedAt = new Date(); const secs = Math.max(0.001, (finishedAt.getTime() - (run.startedAt || run.createdAt).getTime()) / 1000);
  const { a: sa, b: sb, ...s } = summarise(g, !!sim.riskField);
  const out = { ...s, A: { label: sim.a.label, ...sa }, B: { label: sim.b.label, ...sb },
    speed: { seconds: Math.round(secs * 10) / 10, rowsPerSecond: Math.round((g.n - Number(sim.resumedAt || 0)) / secs), decisionsPerSecond: Math.round((2 * (g.n - Number(sim.resumedAt || 0))) / secs), cpuMsPerRow: g.n ? Math.round((g.ms / g.n) * 1000) / 1000 : 0,
      replicas: Array.from(hosts.entries()).map(([host, h]) => ({ host, ...h, seconds: Math.round(h.seconds) })) } };
  // swap samples: kept as rows of the run (personal fields masked already), at most 100 each way
  const keep = [...all.filter(x => x.dir === 'ad').slice(0, 100), ...all.filter(x => x.dir === 'da').slice(0, 100)];
  await prisma.bulkRunRow.createMany({ skipDuplicates: true, data: keep.map(x => ({ runId, idx: x.idx, status: x.dir === 'ad' ? 'SWAP_AD' : 'SWAP_DA', input: x.input, output: { a: x.a, b: x.b } as any })) });
  await prisma.bulkRun.updateMany({ where: { id: runId, status: 'RUNNING' }, data: { status: 'COMPLETED', finishedAt, processed: g.n, passed: g.n - Math.max(g.a.errors, g.b.errors), errored: Math.max(g.a.errors, g.b.errors), summary: out as any } });
}

// The shared queue runs in one copy only (the background lease), so chunks have their own claim loop in every
// replica: each copy takes up to XRULES_SIM_PARALLEL chunks (default 2) with FOR UPDATE SKIP LOCKED. A chunk whose copy
// stopped (a redeploy) has no heartbeat for 3 minutes and is taken again; its rows were not counted as done.
const SIM_ME = `${os.hostname()}:${process.pid}:sim`;
let simBusy = 0;
async function simTick() {
  const room = Number(process.env.XRULES_SIM_PARALLEL || 2) - simBusy; if (room <= 0) return;
  const jobs = await prisma.$queryRawUnsafe<any[]>(`
    UPDATE queue_jobs SET status = 'RUNNING', "lockedAt" = now(), "lockedBy" = $1, attempts = attempts + 1
    WHERE id IN (SELECT id FROM queue_jobs WHERE queue = 'sim.chunk' AND ((status = 'READY' AND "runAt" <= now()) OR (status = 'RUNNING' AND "lockedAt" < now() - interval '3 minutes')) ORDER BY "runAt", "createdAt" LIMIT $2 FOR UPDATE SKIP LOCKED)
    RETURNING id, payload, attempts, "maxAttempts"`, SIM_ME, room);
  for (const j of jobs) {
    simBusy++;
    (async () => {
      try { await runChunk(j.payload.runId, j.payload.chunk, j.id); await prisma.queueJob.update({ where: { id: j.id }, data: { status: 'DONE', doneAt: new Date(), lockedAt: null } }); }
      catch (e: any) {
        const last = j.attempts >= j.maxAttempts;
        await prisma.queueJob.update({ where: { id: j.id }, data: { status: last ? 'FAILED' : 'READY', lastError: String(e?.message || e).slice(0, 2000), lockedAt: null, runAt: new Date(Date.now() + 10_000 * j.attempts) } }).catch(() => {});
        if (last) await prisma.bulkRun.updateMany({ where: { id: j.payload.runId, status: 'RUNNING' }, data: { status: 'FAILED', summary: { error: `Chunk ${j.payload.chunk + 1}: ${String(e?.message || e).slice(0, 500)}` } as any } }).catch(() => {});
      } finally { simBusy--; }
    })();
  }
}
if (process.env.XRULES_SIM_WORKER !== 'off' && !process.env.JEST_WORKER_ID) { const t = setInterval(() => { simTick().catch(() => {}); }, 2000); t.unref?.(); }

// ------------------------------------------------------------------------------------------- read / control
function view(r: any) {
  const src: any = r.source || {}; const sim = src.sim || {};
  const start = r.startedAt ? new Date(r.startedAt).getTime() : null;
  const end = r.finishedAt ? new Date(r.finishedAt).getTime() : Date.now();
  const secs = start ? Math.max(0.001, (end - start) / 1000) : 0;
  const since = Number(sim.resumedAt || 0);
  const rate = secs && r.processed > since ? (r.processed - since) / secs : 0;
  return { id: r.id, name: r.name, topicId: r.targetId, status: r.status, dataset: { slug: src.dataset, name: src.datasetName }, a: sim.a, b: sim.b, approve: sim.approve, lineField: sim.lineField, riskField: sim.riskField,
    segments: (sim.segments || []).map((s: any) => s.field), chunks: sim.chunks, chunkSize: sim.chunkSize,
    total: r.total, processed: r.status === 'COMPLETED' && r.summary?.rows != null ? r.summary.rows : Math.min(r.processed, r.total), rowsPerSecond: Math.round(rate), seconds: Math.round(secs), etaSeconds: r.status === 'RUNNING' && rate ? Math.round((r.total - r.processed) / rate) : null,
    summary: r.summary || null, createdBy: r.createdBy, createdAt: r.createdAt, startedAt: r.startedAt, finishedAt: r.finishedAt };
}
async function runFor(id: string, user: AuthUser) {
  const r = await prisma.bulkRun.findUnique({ where: { id } }); if (!r || r.targetType !== KIND) throw new NotFoundError('Simulation run');
  await assertProjectAccess(r.projectId, user); return r;
}
export async function list(projectId: string, user: AuthUser, topicId?: string) {
  const p = await assertProjectAccess(projectId, user);
  const rows = await prisma.bulkRun.findMany({ where: { projectId: p.id, targetType: KIND, ...(topicId && { targetId: topicId }) }, orderBy: { createdAt: 'desc' }, take: 100 });
  const topics = new Map((await prisma.topic.findMany({ where: { id: { in: Array.from(new Set(rows.map(r => r.targetId))) } }, select: { id: true, name: true } })).map(t => [t.id, t.name]));
  return rows.map(r => { const v: any = view(r); delete v.summary; return { ...v, topic: topics.get(r.targetId) || null, headline: r.summary ? headline(r.summary as any) : null }; });
}
const headline = (s: any) => ({ aRate: s.A?.approvalRate, bRate: s.B?.approvalRate, ad: s.swaps?.approvedToDeclined, da: s.swaps?.declinedToApproved, rowsPerSecond: s.speed?.rowsPerSecond });
export async function get(id: string, user: AuthUser) { return view(await runFor(id, user)); }
export async function swaps(id: string, user: AuthUser, dir: 'ad' | 'da') {
  await runFor(id, user);
  const rows = await prisma.bulkRunRow.findMany({ where: { runId: id, status: dir === 'ad' ? 'SWAP_AD' : 'SWAP_DA' }, orderBy: { idx: 'asc' }, take: 100, select: { idx: true, input: true, output: true } });
  return rows.map(r => ({ row: r.idx + 1, input: r.input, ...(r.output as any) }));
}
export async function setStatus(id: string, action: 'pause' | 'resume' | 'cancel', user: AuthUser) {
  const r = await runFor(id, user); await assertProjectAccess(r.projectId, user, 'write');
  if (action === 'cancel' && ['QUEUED', 'RUNNING', 'PAUSED'].includes(r.status)) await prisma.bulkRun.update({ where: { id }, data: { status: 'CANCELLED', finishedAt: new Date() } });
  if (action === 'pause' && ['QUEUED', 'RUNNING'].includes(r.status)) await prisma.bulkRun.update({ where: { id }, data: { status: 'PAUSED' } });
  if (action === 'resume' && ['PAUSED', 'CANCELLED', 'FAILED'].includes(r.status)) {
    // the rows of finished chunks count; the others run again
    const sim = (r.source as any).sim;
    const doneParts = await prisma.bulkRunRow.findMany({ where: { runId: id, status: 'CHUNK' }, select: { idx: true, input: true } });
    const doneSet = new Set(doneParts.map(p => -1 - p.idx));
    const already = doneParts.reduce((s, p: any) => s + (p.input.to - p.input.from), 0);
    // speed and time left count from the resume: the rows already done and the paused time are left out
    await prisma.bulkRun.update({ where: { id }, data: { status: 'RUNNING', finishedAt: null, processed: already, startedAt: new Date(), source: { ...(r.source as any), sim: { ...sim, resumedAt: already } } as any } });
    const stamp = Date.now();
    for (let c = 0; c < sim.chunks; c++) if (!doneSet.has(c)) await enqueue('sim.chunk', { runId: id, chunk: c }, { dedupeKey: `sim:${id}:${c}:${stamp}`, maxAttempts: 3 });
    await finishIfDone(id);
  }
  return get(id, user);
}

/** Attach a finished run to an approval as evidence (the approval page lists it with a link). */
export async function attach(id: string, reviewId: string, user: AuthUser, detach = false) {
  const r = await runFor(id, user);
  const rv = await prisma.reviewRequest.findUnique({ where: { id: reviewId } });
  if (!rv || rv.projectId !== r.projectId) throw new NotFoundError('Approval');
  if (rv.status !== 'PENDING') throw new ValidationError('Only an approval that is still waiting can take evidence');
  const ev: any = (rv.evidence as any) || {};
  const s: any = r.summary || {};
  const item = { id: r.id, name: r.name, a: s.A?.label, b: s.B?.label, rows: r.processed, aRate: s.A?.approvalRate ?? null, bRate: s.B?.approvalRate ?? null,
    approvedToDeclined: s.swaps?.approvedToDeclined ?? null, declinedToApproved: s.swaps?.declinedToApproved ?? null, status: r.status, attachedBy: who(user), attachedAt: new Date().toISOString() };
  const runs = ((ev.simulationRuns || []) as any[]).filter(x => x.id !== r.id);
  await prisma.reviewRequest.update({ where: { id: reviewId }, data: { evidence: { ...ev, simulationRuns: detach ? runs : [...runs, item] } } });
  return { attached: !detach, reviewId };
}

// ------------------------------------------------------------------------------------------- synthetic data
// A large dataset made from a small one (or a product's test cases): rows drawn at random from the seed rows, numbers
// moved by up to ±spread, some words taken from another seed row; personal fields become "Synthetic <n>".
// The rows are made and stored by the server, so the seed rows never leave the environment they are in.
export async function scaleDataset(data: { projectId: string; name: string; rows: number; fromDataset?: string; fromTopic?: string; spread?: number; seed?: number }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user, 'write');
  const n = Math.floor(Number(data.rows)); if (!(n > 0 && n <= 50_000_000)) throw new ValidationError('Rows must be between 1 and 50,000,000');
  if (!data.name?.trim()) throw new ValidationError('Name the dataset');
  if (!data.fromDataset && !data.fromTopic) throw new ValidationError('Pick the dataset or product to start from');
  let seeds: any[] = [];
  if (data.fromDataset) {
    const src = await prisma.dataset.findFirst({ where: { projectId: p.id, slug: data.fromDataset } });
    if (src?.activeSnapshotId) seeds = (await readRows(src.activeSnapshotId, 0, Math.min(src.rowCount || 0, 20_000))).map(r => r.data);
    else if (Array.isArray(src?.inline)) seeds = (src!.inline as any[]).slice(0, 20_000);   // a small dataset kept inline (json)
  } else {
    const t = await prisma.topic.findFirst({ where: { id: data.fromTopic, projectId: p.id, deletedAt: null } }); if (!t) throw new NotFoundError('Topic');
    seeds = (await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: t.id }, select: { input: true } })).map(c => c.input);
  }
  seeds = seeds.filter(s => s && typeof s === 'object');
  if (!seeds.length) throw new ValidationError('There are no rows to start from');
  const slug = data.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const ds = (await prisma.dataset.findFirst({ where: { projectId: p.id, slug } })) || await prisma.dataset.create({ data: { projectId: p.id, slug, name: data.name.trim(), format: 'snapshot', keyFields: [] } });
  // only the seed rows are kept; every row is made from them when it is read (same index, same row)
  const snap = await prisma.datasetSnapshot.create({ data: { datasetId: ds.id, status: 'VALIDATED', rowCount: n,
    qualityReport: { synthetic: true, virtual: true, from: data.fromDataset || `topic:${data.fromTopic}`, rows: n, spread: data.spread ?? 0.15, seed: data.seed ?? 42, by: who(user), seeds } as any } });
  const { activate } = await import('../data/datasets-runtime.js');
  await activate(ds.id, snap.id);
  return { dataset: ds.slug, snapshotId: snap.id, rows: n, seeds: seeds.length };
}

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const PII_KEY = /(^|_|\b)(name|first.?name|last.?name|surname|full.?name|id.?card|citizen|national.?id|passport|phone|mobile|tel|e.?mail|address|account.?no|account.?number|tax.?id)($|_|\b)/i;
export function perturb(row: any, other: any, spread: number, r: () => number, i: number): any {
  const walk = (v: any, o: any, key: string): any => {
    if (PII_KEY.test(key) && v != null && v !== '') return typeof v === 'number' ? i : `Synthetic ${i}`;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return v;
      if (Number.isInteger(v)) { if (v === 0 || v === 1) return v;   // flags stay flags
        if (Math.abs(v) < 10) return r() < 0.1 ? Math.max(0, v + (r() < 0.5 ? -1 : 1)) : v; return Math.round(v * (1 + (r() * 2 - 1) * spread)); }
      return Math.round(v * (1 + (r() * 2 - 1) * spread) * 10000) / 10000;
    }
    if (typeof v === 'string') return o !== undefined && typeof o === 'string' && r() < 0.15 && !/^\d{4}-\d{2}-\d{2}/.test(v) ? o : v;
    if (Array.isArray(v)) return v.map((x, k) => walk(x, Array.isArray(o) ? o[k] : undefined, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, o && typeof o === 'object' ? o[k] : undefined, k)]));
    return v;
  };
  return walk(row, other, '');
}

// an earlier version stored every row (slow on QA); a job left from it stops and its partial snapshot is dropped
registerHandler('sim.scale', async (p: any) => {
  await prisma.datasetSnapshot.deleteMany({ where: { id: p.snapshotId, status: 'RUNNING' } }).catch(() => {});
});

export { getPath };
