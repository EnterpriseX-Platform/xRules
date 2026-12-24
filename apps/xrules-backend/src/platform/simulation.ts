// Large-scale simulation: a topic over a whole dataset (millions of past applications), decided by two versions
// (Live vs Draft, the baseline, or any two releases). The result is an impact summary kept as a simulation run
// (a bulk run with targetType 'simulation') that an approval can carry as evidence.
//
// How it scales: the dataset is cut into chunks of rows; each chunk is a queue job, so every API replica claims
// chunks (FOR UPDATE SKIP LOCKED) and decides them on its own worker threads. A thread decides a slice both ways and
// returns only the totals, so nothing per row is written. A finished chunk stores its totals; the run is the sum of
// its chunks. Cancel / pause are read once per page; resume queues only the chunks that have no totals yet.
import type { ServedPlan } from './served.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import { assertViewItem, assertViewQuery, assertViewRows, hiddenIn, onlySeen } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';
import { closeJobs, enqueue, giveUp, registerHandler, heartbeat, keepAlive, onLost } from './queue.js';
import { mayRunTests } from './reach-out.js';
import { chosenDay } from './decision-day.js';
import { inForce } from './limits-run.js';
import { reviewOf, reviewSetting } from './review-load.js';
import { named as namedOf, seenFigures, still } from './segments.js';
import { namedKey, partly, segmentsStep, withNames } from './segment-match.js';
import { emptyAgg, mergeAgg, summarise, getPath, isPersonalKey, type Agg, type Sample, type SimSpec } from './sim-agg.js';

const KIND = 'simulation';
const CHUNK_ROW = (c: number) => -1 - c;          // a chunk's totals live in bulk_run_rows at a negative index
const who = (u: AuthUser) => u.email || u.userId;

// ------------------------------------------------------------------------------------------- versions
type Ref = string; // draft | live | baseline | release:<id> | candidate:<optimisation id>:<index>
async function resolveVersion(t: any, ref: Ref, user?: AuthUser): Promise<{ overrides: Record<string, any>; label: string; settings?: Record<string, Record<string, any>>; plan?: ServedPlan }> {
  const cm = ref.match(/^candidate:([^:]+):(\d+)$/);
  if (cm) { const c = await (await import('./optimise.js')).candidateOverrides(cm[1], Number(cm[2]), user!); return { overrides: c.definitions, settings: c.settings, label: c.label, plan: c.plan }; }
  const rules = await prisma.rule.findMany({ where: { topicId: t.id, status: { not: 'ARCHIVED' as any } }, select: { id: true, type: true, definition: true } });
  if (ref === 'draft') return { overrides: Object.fromEntries(rules.map(r => [r.id, r.definition])), label: 'Draft' };
  if (ref === 'live') {
    // what callers get: the release that is live, else the latest approved versions, with their variables and flows
    const plan = await (await import('./served.js')).planOrNull(t);
    if (!plan) throw new ValidationError('Nothing is live for this product in this environment: pick a release or the baseline instead');
    return { overrides: {}, label: plan.release ? `Live (${plan.release.name})` : 'Live (approved versions)', plan };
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

/** A data set by its name, for a run that reads it: its rows come back in the result, so the person needs View on it. */
async function dataSetFor(projectId: string, slug: string | undefined, user: AuthUser) {
  const ds = await prisma.dataset.findFirst({ where: { projectId, slug } }); if (ds) await assertViewItem('dataset', ds.id, user); return ds;
}

/** What the Simulation page offers: the versions, the datasets and the fields to break results down by. */
export async function options(topicId: string, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  await assertProjectAccess(t.projectId, user); await assertViewItem('topic', t.id, user);
  const U = await import('./units.js');
  const served = await U.servingOverrides(t as any).catch(() => null);
  const approved = served ? null : await (await import('./served.js')).planOrNull(t).catch(() => null);
  const product = t.product || t.name;
  const releases = await prisma.release.findMany({ where: { projectId: t.projectId, manifest: { path: ['unit'], equals: `product:${product}` } }, orderBy: { createdAt: 'desc' }, take: 30, select: { id: true, name: true, createdAt: true } });
  const baseline = await prisma.topicBaseline.findUnique({ where: { topicId: t.id }, select: { takenAt: true } });
  const versions = [
    ...(served ? [{ ref: 'live', label: `Live (${served.release})` }] : approved ? [{ ref: 'live', label: 'Live (approved versions)' }] : []),
    { ref: 'draft', label: 'Draft' },
    ...(baseline || (t.settings as any)?.baseline ? [{ ref: 'baseline', label: 'Baseline' }] : []),
    ...releases.map(r => ({ ref: `release:${r.id}`, label: `Release ${r.name}` })),
  ];
  const all = await onlySeen('dataset', await prisma.dataset.findMany({ where: { projectId: t.projectId }, orderBy: { updatedAt: 'desc' }, select: { id: true, projectId: true, slug: true, name: true, rowCount: true, activeSnapshotId: true, inline: true } }), user);
  const datasets = all.filter(d => d.activeSnapshotId).map(d => ({ slug: d.slug, name: d.name, rows: d.rowCount }));
  // what a large dataset can be made from: any dataset with rows, kept as a snapshot or inline
  const seeds = all.filter(d => d.activeSnapshotId || Array.isArray(d.inline)).map(d => ({ slug: d.slug, name: d.name, rows: d.activeSnapshotId ? d.rowCount : (d.inline as any[]).length }));
  const set = (t.settings as any) || {};
  const files = (await prisma.simFile.findMany({ where: { projectId: t.projectId, status: 'READY' }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, name: true, format: true, rows: true } }));
  const connections = (await onlySeen('connection', await prisma.connection.findMany({ where: { projectId: t.projectId }, select: { id: true, projectId: true, slug: true, name: true, type: true } }).catch(() => [] as any[]), user)).map((c: any) => ({ slug: c.slug, name: c.name || c.slug, type: c.type }));
  // optimiser candidates of this product (the best and the frontier the optimiser kept)
  const opts = await prisma.simulation.findMany({ where: { projectId: t.projectId, kind: 'OPTIMISE' as any, status: 'SUCCESS' as any }, orderBy: { createdAt: 'desc' }, take: 10 }).catch(() => [] as any[]);
  for (const o of opts as any[]) {
    if ((o.config as any)?.topicId !== t.id) continue;
    const res: any = o.result || {};
    for (const i of (res.candidates || []).slice(0, 8)) { const m = res.points?.[i]?.m || {}; versions.push({ ref: `candidate:${o.id}:${i}`, label: `${o.name} · candidate ${i + 1}`, hint: [m.approvalRate != null && `approval ${(m.approvalRate * 100).toFixed(1)}%`, m.badRate != null && `bad ${(m.badRate * 100).toFixed(2)}%`].filter(Boolean).join(' · ') } as any); }
  }
  return { topic: { id: t.id, name: t.name, product }, versions, datasets, seeds, files, connections, approve: [set.noReason?.outcome || 'Approve'] };
}

/** Fields of a dataset (from its first rows) with suggested bands for numbers. */
export async function fields(projectId: string, slug: string, user: AuthUser, source?: any) {
  const p = await assertProjectAccess(projectId, user, source?.kind === 'sql' ? 'write' : 'read');   // a query typed here reads another system
  await assertViewQuery(p.id, source, user);
  if (source?.kind === 'traffic' && source.topicId) await assertViewItem('topic', String(source.topicId), user);
  if (source && source.kind && source.kind !== 'dataset') return { fields: fieldsOf((await sourceSample(p.id, source.kind === 'traffic' ? { ...source, days: Math.max(1, Math.min(Number(source.days || 7), 90)), until: new Date().toISOString() } : source)).rows).filter(f => !f.field.startsWith('__recorded')) };
  const ds = await dataSetFor(p.id, slug, user); if (!ds?.activeSnapshotId) throw new NotFoundError('Dataset');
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
export async function readRows(snapshotId: string, from: number, to: number): Promise<{ idx: number; data: any }[]> {
  if (from >= to) return [];
  const v = await virtualOf(snapshotId);
  if (v) { const out = new Array(to - from); for (let i = from; i < to; i++) out[i - from] = { idx: i, data: virtualRow(v, i) }; return out; }
  return prisma.datasetRow.findMany({ where: { snapshotId, idx: { gte: from, lt: to } }, orderBy: { idx: 'asc' }, select: { idx: true, data: true } });
}

// ------------------------------------------------------------------------------------------- sources
// A run reads a Data Set (stored rows or made on read: cut into chunks every replica takes), or streams an uploaded
// CSV / Parquet file or the rows of an SQL connection (one job; with the engine every core of the engine decides them).
export type Source = { kind: 'dataset'; dataset: string } | { kind: 'file'; fileId: string } | { kind: 'sql'; connection: string; sql: string } | { kind: 'traffic'; days?: number };

/** CSV text → rows (RFC 4180: quotes, doubled quotes, line breaks inside quotes); the first line names the columns */
export function* csvRows(text: string): Generator<Record<string, string>> {
  let i = 0; const n = text.length; let head: string[] | null = null;
  const sep = (() => { const line = text.slice(0, text.indexOf('\n') < 0 ? n : text.indexOf('\n')); const c = [',', ';', '\t', '|'].map(x => [x, line.split(x).length] as const).sort((a, b) => b[1] - a[1])[0]; return c[1] > 1 ? c[0] : ','; })();
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    const cells: string[] = []; let cell = ''; let q = false;
    for (; i < n; i++) {
      const ch = text[i];
      if (q) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch; continue; }
      if (ch === '"' && cell === '') { q = true; continue; }
      if (ch === sep) { cells.push(cell); cell = ''; continue; }
      if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; i++; break; }
      cell += ch;
    }
    cells.push(cell);
    if (cells.length === 1 && cells[0] === '') continue;
    if (!head) { head = cells.map(c => c.trim()); continue; }
    const o: Record<string, string> = {}; head.forEach((h, k) => { if (h) o[h] = cells[k] ?? ''; }); yield o;
  }
}
const jsonSafe = (v: any): any => (typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : v instanceof Uint8Array ? null : Array.isArray(v) ? v.map(jsonSafe) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, jsonSafe(x)])) : v);
async function fileBytes(id: string, projectId?: string) { const f = await prisma.simFile.findUnique({ where: { id } }); if (!f || (projectId && f.projectId !== projectId)) throw new NotFoundError('File'); return f; }
/** A moment as a parameter of raw SQL: the columns hold UTC and have no time zone, the database session may have another one. So the
 *  time that is read here is the time that the clean-up of old decisions holds (retention.ts, readBy). */
const utc = (n: number) => `($${n}::timestamptz AT TIME ZONE 'UTC')`;
/** every row of a streamed source in pages, from row `skip` on; returns how many rows it has */
export async function streamSource(projectId: string, src: any, page: number, onPage: (rows: any[], base: number) => Promise<boolean>): Promise<number> {
  if (src.kind === 'file') {
    const f = await fileBytes(String(src.fileId ?? ''), projectId);
    if (f.format === 'parquet') {
      const { parquetMetadata, parquetReadObjects } = await import('hyparquet');
      const ab = new Uint8Array(f.bytes).buffer; const meta = parquetMetadata(ab); const total = Number(meta.num_rows);
      for (let a = 0; a < total; a += page) { const rows = await parquetReadObjects({ file: ab, metadata: meta, rowStart: a, rowEnd: Math.min(a + page, total) } as any); if (!(await onPage(rows.map(jsonSafe), a))) return a + rows.length; }
      return total;
    }
    let buf: any[] = []; let base = 0; let n = 0;
    for (const r of csvRows(Buffer.from(f.bytes).toString('utf8'))) { buf.push(r); n++; if (buf.length === page) { if (!(await onPage(buf, base))) return n; base += buf.length; buf = []; } }
    if (buf.length) await onPage(buf, base);
    return n;
  }
  if (src.kind === 'traffic') {
    if (!(await prisma.topic.findFirst({ where: { id: String(src.topicId ?? ''), projectId }, select: { id: true } }))) throw new NotFoundError('Product');
    // live decisions of the product in the window (requests to its rules, flows or API), oldest first; each row
    // carries what was answered then in __recorded, so "Live answers" can be one of the versions compared
    const since = new Date(new Date(src.until).getTime() - src.days * 864e5); const until = new Date(src.until);
    let after: { at: Date; id: string } | null = null; let base = 0;
    for (;;) {
      const rows: any[] = await prisma.$queryRawUnsafe(`SELECT e.id, e."createdAt" AS at, e.input, e.output FROM executions e
        LEFT JOIN rules r ON r.id = e."ruleId" LEFT JOIN flows f ON f.id = e."flowId"
        WHERE COALESCE(r."topicId", f."topicId", e.lineage->>'topicId') = $1 AND e."createdAt" >= ${utc(2)} AND e."createdAt" < ${utc(3)} AND e.status::text = 'SUCCESS'
          AND e."targetType" IS DISTINCT FROM 'test' AND e."targetType" IS DISTINCT FROM 'challenger' AND e."ruleId" IS NULL ${after ? `AND (e."createdAt", e.id) > (${utc(5)}, $6)` : ''}
        ORDER BY e."createdAt", e.id LIMIT $4`, src.topicId, since, until, page, ...(after ? [after.at, after.id] : []));
      if (!rows.length) return base;
      after = { at: rows[rows.length - 1].at, id: rows[rows.length - 1].id };
      const b = base; base += rows.length;
      if (!(await onPage(rows.map(r => ({ ...(r.input && typeof r.input === 'object' ? r.input : {}), __recorded: r.output && typeof r.output === 'object' ? r.output : {} })), b))) return base;
    }
  }
  if (src.kind === 'sql') {
    const { resolveBySlug } = await import('../services/connections.service.js');
    const { queryPages } = await import('../data/connectors.js');
    let base = 0;
    return queryPages(await resolveBySlug(projectId, src.connection), src.sql, [], page, async rows => { const b = base; base += rows.length; return onPage(rows.map(jsonSafe), b); });
  }
  throw new ValidationError('Unknown source');
}
async function sourceSample(projectId: string, src: any, n = 2000): Promise<{ rows: any[]; total: number | null }> {
  if (src.kind === 'dataset') return { rows: [], total: null };
  let rows: any[] = [];
  await streamSource(projectId, src, n, async r => { rows = r; return false; });
  let total: number | null = null;
  if (src.kind === 'file') total = (await fileBytes(String(src.fileId), projectId)).rows;
  if (src.kind === 'traffic') {
    const r: any[] = await prisma.$queryRawUnsafe(`SELECT count(*)::int AS n FROM executions e LEFT JOIN rules r ON r.id = e."ruleId" LEFT JOIN flows f ON f.id = e."flowId"
      WHERE COALESCE(r."topicId", f."topicId", e.lineage->>'topicId') = $1 AND e."createdAt" >= ${utc(2)} AND e."createdAt" < ${utc(3)} AND e.status::text = 'SUCCESS' AND e."targetType" IS DISTINCT FROM 'test' AND e."targetType" IS DISTINCT FROM 'challenger' AND e."ruleId" IS NULL`,
      src.topicId, new Date(new Date(src.until).getTime() - src.days * 864e5), new Date(src.until));
    total = r[0]?.n ?? 0;
  }
  if (src.kind === 'sql') {
    const { resolveBySlug } = await import('../services/connections.service.js');
    const { queryPages } = await import('../data/connectors.js');
    await queryPages(await resolveBySlug(projectId, src.connection), `SELECT COUNT(*) AS n FROM (${String(src.sql).replace(/;\s*$/, '')}) q`, [], 1, async r => { total = Number((r[0] as any)?.n ?? (r[0] as any)?.N ?? 0); return false; }).catch(() => {});
  }
  return { rows, total };
}

// ------------------------------------------------------------------------------------------- the Rust engine
// The engine decides each row (src/sim in apps/xrules-engine): the plan of each version goes once per engine copy,
// then each page goes as a range of a made-up dataset or as rows, and only totals and swap samples come back.
const planIds = new Map<string, string>();
const NO_ENGINE = 'the rules engine does not answer. Try again in a few minutes';
/** Only a comparison of two versions can run without the rules engine; any other says why it did not start. */
export const notStarted = (what: string, why?: string) => Object.assign(new ValidationError(`${what} needs the rules engine, so nothing was started: ${why || 'the reason is not known'}`), why === NO_ENGINE && { statusCode: 503 });
async function enginePost(p: string, body: string) {
  const { env } = await import('../config/env.js');
  const r = await fetch(`${env.engineHubUrl}/api/v1${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
  const t = await r.text(); let j: any = null; try { j = JSON.parse(t); } catch { /* text */ }
  return { status: r.status, j, t };
}
const specOf = (sim: any) => ({ approve: sim.approve, lineField: sim.lineField, rateField: sim.rateField, riskField: sim.riskField, segments: sim.segments, mask: sim.mask, samplesPerSlice: 5, columns: sim.columns || null });
async function planBody(src: any, sim: any) {
  const v = src.kind === 'dataset' ? await virtualOf(src.snapshotId) : null;
  const versions = sim.engine.versions || [sim.engine.a, sim.engine.b];
  return JSON.stringify({ versions, spec: specOf(sim), virtual: v });
}
async function engineCall(key: string, body: () => Promise<string>, p: string, extra: any) {
  let id = planIds.get(key);
  if (!id) { const b = await body(); const r = await enginePost('/sim/plans', b); if (r.status !== 200) throw new Error(`Engine: ${r.j?.error || r.t.slice(0, 200)}`); id = r.j.id as string; planIds.set(key, id); }
  let r = await enginePost(p, JSON.stringify({ id, ...extra }));
  // the engine has several copies: one that has not seen the plan takes it with the request
  if (r.status === 404) { const b = await body(); r = await enginePost(p, JSON.stringify({ id, ...extra, plan: '\u0000plan' }).replace('"\\u0000plan"', () => b)); }
  if (r.status !== 200) throw new Error(`Engine: ${r.j?.error || r.t.slice(0, 200)}`);
  return r.j;
}

// ------------------------------------------------------------------------------------------- create
export interface CreateSim { topicId: string; dataset?: string; source?: Source; a?: Ref; b?: Ref; versions?: Ref[]; keep?: string[]; outputs?: string[]; name?: string; approve?: string[]; lineField?: string | null; riskField?: string | null; rateField?: string | null; /** loss given default */ lgd?: number | null;
  segments?: { field: string; bands?: number[] }[]; /** ids of segments of the project, at most 4 */ named?: string[]; limit?: number; chunkSize?: number; threads?: number; mask?: string[]; engine?: boolean; /** the day every row is decided for, whatever the row or the product names */ decisionDate?: string | null }

const sim0line = (d: CreateSim) => d.lineField || null;
const sim0risk = (d: CreateSim) => d.riskField || null;
/** Loss given default as a share: 75 and 0.75 are the same. Not given: the whole limit is lost, as before there was a choice. */
export function lossShare(v: unknown): number {
  if (v === undefined || v === null || v === '') return 1;
  const x = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN;
  if (!(x >= 0 && x <= 100)) throw new ValidationError('Loss given default is a number from 0 to 100');
  return x > 1 ? x / 100 : x;
}
/** input words a run keeps for its dashboards: the ones named, else up to 40 seen in the first rows (yes/no, words, numbers) */
function keepInputs(sample: any[], named?: string[]) {
  if (named?.length) return named.slice(0, 60);
  return fieldsOf(sample).filter(f => !f.field.startsWith('__recorded') && !isPersonalKey(f.field.split('.').pop() || '') && (f.numeric || f.distinct <= 2000)).map(f => f.field).slice(0, 40);
}
export async function create(data: CreateSim, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
  // running asks for what a test run asks for, and to view the product: the result says how it decides. A query typed here reads another system through the project's connection, so
  // that source needs a role that may edit.
  await assertProjectAccess(t.projectId, user, (data.source as any)?.kind === 'sql' ? 'write' : 'read');
  await assertViewQuery(t.projectId, data.source, user); await mayRunTests('topic', t.id, t.projectId, user); await assertViewItem('topic', t.id, user);
  const refs: Ref[] = (data.versions?.length ? data.versions : [data.a, data.b]).filter(Boolean) as Ref[];
  if (refs.length < 1 || refs.length > 4) throw new ValidationError('Run 1 to 4 versions');
  if (new Set(refs).size !== refs.length) throw new ValidationError('Pick different versions');
  const lgd = lossShare(data.lgd); const day = chosenDay(data.decisionDate);
  if ((data.named?.length || 0) > 4) throw new ValidationError('Choose at most 4 segments');
  const named = await namedOf(t.projectId, data.named);
  const want: any = data.source || { kind: 'dataset', dataset: data.dataset };
  let src: any; let rows = 0; let sample: any[] = []; let mask: string[] = [];
  const limit = data.limit && data.limit > 0 ? Math.floor(data.limit) : Infinity;
  if (want.kind === 'dataset') {
    const ds = await dataSetFor(t.projectId, want.dataset, user);
    if (!ds?.activeSnapshotId) throw new ValidationError('Pick a dataset that has rows');
    const snap = await prisma.datasetSnapshot.findUnique({ where: { id: ds.activeSnapshotId } });
    rows = Math.min(snap?.rowCount || ds.rowCount, limit);
    src = { kind: 'dataset', dataset: ds.slug, datasetName: ds.name, snapshotId: ds.activeSnapshotId };
    sample = rows ? (await readRows(ds.activeSnapshotId, 0, Math.min(2000, rows))).map(r => r.data as any) : [];
    mask = ds.piiFields || [];
  } else if (want.kind === 'file') {
    const f = await fileBytes(String(want.fileId), t.projectId); if (f.status !== 'READY') throw new ValidationError('Pick an uploaded file that is ready');
    src = { kind: 'file', fileId: f.id, datasetName: f.name, format: f.format };
    const s0 = await sourceSample(t.projectId, src); sample = s0.rows; rows = Math.min(s0.total || 0, limit);
  } else if (want.kind === 'traffic') {
    const days = Math.max(1, Math.min(Number(want.days || 7), 90));
    src = { kind: 'traffic', days, topicId: t.id, until: new Date().toISOString(), datasetName: `Live traffic, last ${days} days` };
    const s0 = await sourceSample(t.projectId, src); sample = s0.rows; rows = Math.min(s0.total || 0, limit);
  } else if (want.kind === 'sql') {
    if (!want.connection || !want.sql) throw new ValidationError('Pick a connection and write the query');
    src = { kind: 'sql', connection: String(want.connection), sql: String(want.sql), datasetName: `${want.connection} query` };
    const s0 = await sourceSample(t.projectId, src); sample = s0.rows; rows = Math.min(s0.total ?? s0.rows.length, limit);
  } else throw new ValidationError('A source is a dataset, a file or an SQL connection');
  if (!rows) throw new ValidationError('The source has no rows');
  if (refs.includes('recorded') && want.kind !== 'traffic') throw new ValidationError('Live answers can be compared on live traffic only');
  const V = await Promise.all(refs.map(r => (r === 'recorded' ? Promise.resolve({ overrides: {}, label: 'Live answers (recorded)', recorded: true } as any) : resolveVersion(t, r, user))));
  const [A, B] = [V[0], V[1] || V[0]];
  // the same limits for every version and every row, also when one is approved while it runs
  const limits = (await (await import('./limits.js')).limitsFor(t.projectId, t.id)).filter(l => inForce(l));
  const chunkSize = Math.max(5_000, Math.min(Number(data.chunkSize || 50_000), 500_000));
  const chunks = Math.ceil(rows / chunkSize);
  // fields named in the run are filled from the first rows (bands for numbers)
  let segments = (data.segments || []).filter(s => s?.field).slice(0, 8 - named.length);
  if (segments.some(s => !s.bands)) {
    const f = new Map(fieldsOf(sample).map(x => [x.field, x]));
    segments = segments.map(s => (s.bands || s.field.startsWith('out.') ? s : { field: s.field, ...(f.get(s.field)?.numeric && { bands: f.get(s.field)!.bands }) }));
  }
  const sim: any = {
    by: user.userId,                                                           // every row is decided for this person
    a: { ref: refs[0], label: A.label }, b: refs[1] ? { ref: refs[1], label: B.label } : null, versions: refs.map((r, i) => ({ ref: r, label: V[i].label })),
    approve: (data.approve?.length ? data.approve : [((t.settings as any)?.noReason?.outcome) || 'Approve']).map(String),
    lineField: data.lineField || null, riskField: data.riskField || null, rateField: data.rateField || null, lgd, segments, ...(named.length && { named }), ...(day && { decisionDate: day }), ...(limits.length && { limits }), review: await reviewSetting(t.id),
    mask: Array.from(new Set([...mask, ...(data.mask || [])])),
    chunkSize, chunks, stream: src.kind !== 'dataset', threads: data.threads ? Math.max(1, Math.min(Number(data.threads), 8)) : null,
    overridesA: A.overrides, overridesB: B.overrides, planA: (A as any).plan ?? null, planB: (B as any).plan ?? null,
    // what each row keeps for the result dashboards: input words seen in the first rows, and per version its answer words
    columns: { inputs: keepInputs(sample, data.keep), outputs: Array.from(new Set([sim0line(data), sim0risk(data), data.rateField || null, 'decisionResult', ...(data.outputs || [])].filter(Boolean) as string[])).slice(0, 12) },
  };
  // the engine path when both versions compile to a plan the engine accepts; else the API's own path, with the reason
  if (data.engine !== false) {
    const { buildPlan, recordedPlan } = await import('./sim-plan.js');
    const { settingOverrides } = await import('./product-settings.js');
    // a candidate's live settings fill the rules as that candidate has them
    const ps = await Promise.all(V.map((v: any) => (v.recorded ? recordedPlan(t, limits) : v.settings && Object.keys(v.settings).length ? settingOverrides.run(v.settings, () => buildPlan(t, v.overrides, sample, v.plan, day, limits)) : buildPlan(t, v.overrides, sample, v.plan, day, limits))));
    if (ps.every(p => p.plan)) {
      const plans = named.length ? ps.map(p => ({ ...p.plan, steps: [...p.plan.steps, segmentsStep(named)] })) : ps.map(p => p.plan);
      const r = await enginePost('/sim/plans', await planBody(src, { ...sim, engine: { versions: plans } })).catch((e: any) => ({ status: 0, j: { error: String(e?.message || e) }, t: '' }));
      if (r.status === 200) sim.engine = { versions: plans }; else sim.engineWhy = !r.status ? NO_ENGINE : `the rules engine did not take this product: ${r.j?.error || r.status}`;
    } else sim.engineWhy = ps.find(p => p.why)?.why;
  } else sim.engineWhy = 'turned off for this run';
  if (!sim.engine && refs.length !== 2) throw notStarted(refs.length === 1 ? 'A run of one version' : `A comparison of ${refs.length} versions`, sim.engineWhy);
  if (!sim.engine && refs.includes('recorded')) throw notStarted('A comparison with live answers', sim.engineWhy);
  if (!sim.engine && V.some(v => v.settings && Object.keys(v.settings).length)) throw notStarted('A version with other live settings', sim.engineWhy);
  const run = await prisma.bulkRun.create({ data: {
    projectId: t.projectId, name: data.name || `${t.name}: ${V.map(v => v.label).join(' vs ')}`, targetType: KIND, targetId: t.id,
    source: { ...src, sim } as any, total: rows, createdBy: who(user) } });
  await enqueueChunks(run.id, sim, new Set(), 0);
  return view(run);
}
async function enqueueChunks(runId: string, sim: any, done: Set<number>, stamp: number) {
  if (sim.stream) { await enqueue('sim.chunk', { runId, chunk: -1 }, { dedupeKey: `sim:${runId}:stream:${stamp}`, maxAttempts: 3 }); return; }
  for (let c = 0; c < sim.chunks; c++) if (!done.has(c)) await enqueue('sim.chunk', { runId, chunk: c }, { dedupeKey: `sim:${runId}:${c}:${stamp}`, maxAttempts: 3 });
}

// ------------------------------------------------------------------------------------------- threads
class Pool {
  private ws: Worker[] = []; private next = 0; private seq = 0; private dead: Error | null = null;
  private wait = new Map<number, { ok: (r: any) => void; no: (e: Error) => void }>();
  constructor(n: number, spec: SimSpec & { by?: string }) {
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
  send(rows: any[], base: number): Promise<{ agg: Agg; samples: Sample[]; notPerformed: string[] }> {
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
    const spec: SimSpec & { by?: string } = { by: sim.by, topicId: t.id, overridesA: sim.overridesA, overridesB: sim.overridesB, planA: sim.planA, planB: sim.planB, limits: sim.limits || [], decisionDate: sim.decisionDate, approve: sim.approve, lineField: sim.lineField, riskField: sim.riskField, rateField: sim.rateField, segments: sim.segments, named: sim.named || [], mask: sim.mask, samplesPerSlice: 5 };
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
/** Decide one page of rows with the engine (rows sent, or a range of a made-up dataset) or with the API's threads. */
/** What the engine is sent for rows [from, to) of a data set: it makes the rows of a made-up set itself, stored rows go with the request. */
export async function enginePage(snapshotId: string, from: number, to: number) {
  if (await virtualOf(snapshotId)) return { from, to };
  const rows = (await readRows(snapshotId, from, to)).map(r => r.data);
  if (!rows.length) throw new Error(`Rows ${from + 1} to ${to} of the data set are no longer there`);
  return { from, rows };
}
async function decidePage(run: any, t: any, rows: any[] | null, base: number, n: number): Promise<{ agg: Agg; samples: Sample[]; threads: number; where: string; columns?: Record<string, any[]>; notPerformed?: string[] }> {
  const src: any = run.source; const sim = src.sim;
  if (sim.engine) {
    const r = await engineCall(run.id, () => planBody(src, sim), '/sim/run', rows ? { from: base, rows } : await enginePage(src.snapshotId, base, base + n));
    return { agg: r.agg, samples: r.samples || [], threads: r.threads, where: 'engine', columns: r.columns };
  }
  const P = poolFor(run.id, t, sim);
  try {
    if (!rows) rows = (await readRows(src.snapshotId, base, base + n)).map(r => r.data);
    const slice = Math.max(100, Math.ceil(rows.length / (P.threads * 2)));
    const agg = emptyAgg(); const samples: Sample[] = []; const left = new Set<string>();
    const parts: ReturnType<Pool['send']>[] = [];
    for (let i = 0; i < rows.length; i += slice) parts.push(P.pool.send(rows.slice(i, i + slice), base + i));
    for (const r of await Promise.all(parts)) { mergeAgg(agg, r.agg); samples.push(...r.samples); r.notPerformed.forEach(x => left.add(x)); }
    return { agg, samples, threads: P.threads, where: os.hostname(), notPerformed: [...left] };
  } finally { releasePool(run.id); }
}

const keepCols = (to: Record<string, any[]>, add?: Record<string, any[]>) => { for (const [k, v] of Object.entries(add || {})) { const a = (to[k] ||= []); for (const x of v) a.push(x); } };
async function runChunk(runId: string, chunk: number, jobId?: string) {
  const run = await prisma.bulkRun.findUnique({ where: { id: runId } });
  if (!run || run.targetType !== KIND || ['COMPLETED', 'CANCELLED', 'PAUSED', 'FAILED'].includes(run.status)) return;
  const src: any = run.source; const sim = src.sim; const nv = (sim.versions || [1, 2]).length;
  if (chunk >= 0 && await prisma.bulkRunRow.findUnique({ where: { runId_idx: { runId, idx: CHUNK_ROW(chunk) } }, select: { id: true } })) return finishIfDone(runId);
  const t = await prisma.topic.findFirst({ where: { id: run.targetId } }); if (!t) throw new NotFoundError('Product');
  if (run.status === 'QUEUED') await prisma.bulkRun.updateMany({ where: { id: runId, status: 'QUEUED' }, data: { status: 'RUNNING', startedAt: new Date() } });
  let lastBeat = Date.now(); let counted = 0; const left = new Set<string>();
  // progress, pause / cancel and the heartbeat once per page; false = stop
  const tick = async (rows: number) => {
    counted += rows;
    const fresh: any[] = await prisma.$queryRawUnsafe(`UPDATE bulk_runs SET processed = processed + $2 WHERE id = $1 RETURNING status`, runId, rows);
    if (jobId && Date.now() - lastBeat > 30_000) { await heartbeat(jobId).catch(() => {}); lastBeat = Date.now(); }
    return fresh[0]?.status === 'RUNNING';
  };
  const undo = () => prisma.$executeRawUnsafe(`UPDATE bulk_runs SET processed = GREATEST(0, processed - $2) WHERE id = $1 AND status <> 'COMPLETED'`, runId, counted);
  const save = (c: number, from: number, to: number, agg: Agg, samples: Sample[], threads: number, where: string, secs: number) =>
    prisma.bulkRunRow.create({ data: { runId, idx: CHUNK_ROW(c), status: 'CHUNK', input: { from, to, host: where, threads, seconds: secs } as any, output: { agg, samples: samples.slice(0, 60), notPerformed: [...left] } as any, ms: Math.round(secs * 1000) } }).catch(() => {});
  try {
    if (chunk >= 0) {
      // a chunk of a Data Set: rows [from, to)
      const from = chunk * sim.chunkSize; const to = Math.min(from + sim.chunkSize, run.total);
      // pages that keep every row's columns are smaller: the engine holds the page's columns in memory
      const made = !!(await virtualOf(src.snapshotId));   // stored rows travel with the request, so those pages are as small as a file's
      const page = !sim.engine ? 4000 : made ? (sim.columns ? 8000 : 25_000) : sim.columns ? 5000 : 10_000;
      const agg = emptyAgg(nv); const samples: Sample[] = []; const t0 = Date.now(); let threads = 0; let where = '';
      const cols: Record<string, any[]> = {};
      for (let at = from; at < to; at += page) {
        const n = Math.min(page, to - at);
        const r = await decidePage(run, t, null, at, n); r.notPerformed?.forEach(x => left.add(x));
        mergeAgg(agg, r.agg); if (samples.length < 60) samples.push(...r.samples.slice(0, 60 - samples.length)); threads = r.threads; where = r.where;
        keepCols(cols, r.columns);
        if (!(await tick(n))) { await undo(); return; }
      }
      if (Object.keys(cols).length) await (await import('./sim-results.js')).saveChunk(runId, chunk, cols);
      await save(chunk, from, to, agg, samples, threads, where, (Date.now() - t0) / 1000);
      return finishIfDone(runId);
    }
    // a streamed source: one pass; every chunkSize rows the totals so far are kept, and a resume skips those rows
    const done = new Set((await prisma.bulkRunRow.findMany({ where: { runId, status: 'CHUNK' }, select: { idx: true } })).map(p => -1 - p.idx));
    let cur = -1; let agg = emptyAgg(nv); let samples: Sample[] = []; let from = 0; let t0 = Date.now(); let threads = 0; let where = ''; let seen = 0;
    let cols: Record<string, any[]> = {};
    const flush = async (end: number) => {
      if (cur < 0 || done.has(cur) || agg.n <= 0) return;
      if (Object.keys(cols).length) await (await import('./sim-results.js')).saveChunk(runId, cur, cols);
      await save(cur, from, end, agg, samples, threads, where, (Date.now() - t0) / 1000);
    };
    let stopped = false;
    const total = await streamSource(run.projectId, src, sim.engine ? (sim.columns ? 5000 : 10_000) : 4000, async (rows, base) => {
      if (base >= run.total) return false;
      rows = rows.slice(0, run.total - base);
      // split the page where a chunk ends
      for (let i = 0; i < rows.length;) {
        const idx = base + i; const c = Math.floor(idx / sim.chunkSize); const end = Math.min((c + 1) * sim.chunkSize - base, rows.length);
        if (c !== cur) { await flush(idx); cur = c; agg = emptyAgg(nv); samples = []; cols = {}; from = idx; t0 = Date.now(); }
        if (!done.has(c)) {
          const r = await decidePage(run, t, rows.slice(i, end), idx, end - i); r.notPerformed?.forEach(x => left.add(x));
          mergeAgg(agg, r.agg); if (samples.length < 60) samples.push(...r.samples.slice(0, 60 - samples.length)); threads = r.threads; where = r.where;
          keepCols(cols, r.columns);
          if (!(await tick(end - i))) { stopped = true; return false; }
        }
        seen = idx + (end - i); i = end;
      }
      return seen < run.total;
    });
    if (stopped) { await undo(); return; }
    await flush(seen);
    // the source can hold fewer rows than counted when the run started (a table that changed): the run ends there
    const parts = await prisma.bulkRunRow.count({ where: { runId, status: 'CHUNK' } });
    if (seen < run.total || total < run.total) await prisma.bulkRun.update({ where: { id: runId }, data: { total: seen, source: { ...src, sim: { ...sim, chunks: parts } } as any } });
    return finishIfDone(runId);
  } catch (e) { await undo(); throw e; }
}

async function finishIfDone(runId: string) {
  const run = await prisma.bulkRun.findUnique({ where: { id: runId } }); if (!run || run.status !== 'RUNNING') return;
  const sim = (run.source as any).sim;
  const parts = await prisma.bulkRunRow.findMany({ where: { runId, status: 'CHUNK' }, select: { input: true, output: true } });
  if (parts.length < sim.chunks) return;
  const nv = (sim.versions || [1, 2]).length;
  const g = emptyAgg(nv); const all: Sample[] = []; const left = new Set<string>(); const hosts = new Map<string, { chunks: number; rows: number; seconds: number; threads: number }>();
  for (const p of parts) {
    const o: any = p.output; const i: any = p.input; mergeAgg(g, o.agg); all.push(...(o.samples || [])); (o.notPerformed || []).forEach((x: string) => left.add(x));
    const h = hosts.get(i.host) || { chunks: 0, rows: 0, seconds: 0, threads: i.threads }; h.chunks++; h.rows += i.to - i.from; h.seconds += i.seconds; hosts.set(i.host, h);
  }
  const finishedAt = new Date(); const secs = Math.max(0.001, (finishedAt.getTime() - (run.startedAt || run.createdAt).getTime()) / 1000);
  const s = summarise(g, !!sim.riskField, !!sim.rateField, sim.lgd ?? 1);
  const labels: string[] = (sim.versions || [sim.a, sim.b]).map((v: any) => v.label);
  const some = partly(g.seg, sim.named || [], g.n), whole = s.segments.filter(f => !some.some(x => namedKey(x) === f.field));
  const out = { ...s, versions: s.versions.map((v, i) => ({ label: labels[i], ...v, ...(sim.review && { review: reviewOf(v.outcomes, g.n, sim.review) }) })), A: { label: labels[0], ...s.versions[0] }, B: { label: labels[1], ...s.versions[1] },
    swaps: s.swaps.map(w => ({ ...w, label: labels[w.vs] })), segments: withNames(whole, sim.named || []), notPerformed: [...left, ...some.map(x => `the figures of segment "${x.name}"`)], ...(sim.limits?.length && { limits: sim.limits.map((l: any) => ({ id: l.id, name: l.name, effect: l.effect })) }),
    speed: { seconds: Math.round(secs * 10) / 10, rowsPerSecond: Math.round((g.n - Number(sim.resumedAt || 0)) / secs), decisionsPerSecond: Math.round((nv * (g.n - Number(sim.resumedAt || 0))) / secs), cpuMsPerRow: g.n ? Math.round((g.ms / g.n) * 1000) / 1000 : 0,
      replicas: Array.from(hosts.entries()).map(([host, h]) => ({ host, ...h, seconds: Math.round(h.seconds) })) } };
  // swap samples: kept as rows of the run (personal fields masked already), at most 100 each way
  const keep = [...all.filter(x => x.dir === 'ad').slice(0, 100), ...all.filter(x => x.dir === 'da').slice(0, 100)];
  await prisma.bulkRunRow.createMany({ skipDuplicates: true, data: keep.map(x => ({ runId, idx: x.idx, status: x.dir === 'ad' ? 'SWAP_AD' : 'SWAP_DA', input: x.input, output: { a: x.a, b: x.b, vs: x.vs ?? 1, all: x.all ?? null } as any })) });
  const errs = Math.max(0, ...g.v.map(v => v.errors));
  await prisma.bulkRun.updateMany({ where: { id: runId, status: 'RUNNING' }, data: { status: 'COMPLETED', finishedAt, processed: g.n, passed: g.n - errs, errored: errs, summary: out as any } });
}

// The shared queue runs in one copy only (the background lease), so chunks have their own claim loop in every
// replica: each copy takes up to XRULES_SIM_PARALLEL chunks (default 2) with FOR UPDATE SKIP LOCKED. A chunk whose copy
// stopped (a redeploy) has no heartbeat for 3 minutes and is taken again; its rows were not counted as done.
const SIM_ME = `${os.hostname()}:${process.pid}:sim`;
let simBusy = 0;
async function simTick() {
  // on the engine path a chunk mostly waits for the engine, so a copy can hold more of them
  const room = Number(process.env.XRULES_SIM_PARALLEL || 4) - simBusy; if (room <= 0) return;
  const jobs = await prisma.$queryRawUnsafe<any[]>(`
    UPDATE queue_jobs SET status = 'RUNNING', "lockedAt" = now(), "lockedBy" = $1, attempts = attempts + 1
    WHERE id IN (SELECT id FROM queue_jobs WHERE queue = 'sim.chunk' AND ((status = 'READY' AND "runAt" <= (now() AT TIME ZONE 'UTC')) OR (status = 'RUNNING' AND attempts < "maxAttempts" AND "lockedAt" < now() - interval '3 minutes')) ORDER BY "runAt", "createdAt" LIMIT $2 FOR UPDATE SKIP LOCKED)
    RETURNING id, payload, attempts, "maxAttempts"`, SIM_ME, room);
  for (const j of jobs) {
    simBusy++; const rest = keepAlive(j.id);
    (async () => {
      try { await runChunk(j.payload.runId, j.payload.chunk, j.id); await prisma.queueJob.update({ where: { id: j.id }, data: { status: 'DONE', doneAt: new Date(), lockedAt: null } }); }
      catch (e: any) {
        const message = String(e?.message || e);
        try {
          if (j.attempts >= j.maxAttempts) await giveUp({ id: j.id, queue: 'sim.chunk', payload: j.payload }, message, (await import('./served.js')).callerText(e));
          else await prisma.queueJob.update({ where: { id: j.id }, data: { status: 'READY', lastError: message.slice(0, 2000), lockedAt: null, runAt: new Date(Date.now() + 10_000 * j.attempts) } });
        } catch (x: any) { console.error('[simulation]', j.id, x?.message || x); }
      } finally { rest(); simBusy--; }
    })();
  }
}
onLost('sim.chunk', async (p, message) => {
  const ended = await prisma.bulkRun.updateMany({ where: { id: p.runId, status: { in: ['QUEUED', 'RUNNING'] } }, data: { status: 'FAILED', finishedAt: new Date(), summary: { error: `${p.chunk < 0 ? '' : `Chunk ${p.chunk + 1}: `}${message.slice(0, 500)}` } as any } });
  if (!ended.count) return;
  const run = await prisma.bulkRun.findUnique({ where: { id: p.runId } });
  // a run that a schedule started: nobody is waiting at the screen
  if (run && await prisma.bulkRun.findFirst({ where: { projectId: run.projectId, targetType: KIND, source: { path: ['sim', 'schedule', 'last'], equals: run.id } }, select: { id: true } })) await tell(run, `Scheduled simulation failed: ${run.name}`, message.slice(0, 500));
});
// a run whose chunks are all done but that is still running (two last chunks counted at the same moment) is finished here
async function sweep() {
  const runs: any[] = await prisma.$queryRawUnsafe(`SELECT r.id FROM bulk_runs r WHERE r."targetType" = 'simulation' AND r.status = 'RUNNING'
    AND NOT EXISTS (SELECT 1 FROM queue_jobs q WHERE q.queue = 'sim.chunk' AND q.status IN ('READY', 'RUNNING') AND q.payload->>'runId' = r.id) LIMIT 20`);
  for (const r of runs) await finishIfDone(r.id).catch((e: any) => console.error('[simulation] finishing', r.id, e?.message || e));
}
let sweepAt = 0;
if (process.env.XRULES_SIM_WORKER !== 'off' && !process.env.JEST_WORKER_ID) { const t = setInterval(() => { simTick().catch(() => {}); if (Date.now() - sweepAt > 30_000) { sweepAt = Date.now(); sweep().catch(() => {}); } }, 2000); t.unref?.(); }

// ------------------------------------------------------------------------------------------- read / control
function view(r: any) {
  const src: any = r.source || {}; const sim = src.sim || {};
  const start = r.startedAt ? new Date(r.startedAt).getTime() : null;
  const end = r.finishedAt ? new Date(r.finishedAt).getTime() : Date.now();
  const secs = start ? Math.max(0.001, (end - start) / 1000) : 0;
  const since = Number(sim.resumedAt || 0);
  const rate = secs && r.processed > since ? (r.processed - since) / secs : 0;
  return { id: r.id, name: r.name, topicId: r.targetId, status: r.status, dataset: { slug: src.dataset, name: src.datasetName }, a: sim.a, b: sim.b, versions: sim.versions || [sim.a, sim.b], kept: !!sim.columns && !!sim.engine, approve: sim.approve, lineField: sim.lineField, riskField: sim.riskField, rateField: sim.rateField ?? null, lgd: sim.lgd ?? null, decisionDate: sim.decisionDate ?? null,
    segments: (sim.segments || []).map((s: any) => s.field), named: (sim.named || []).map((s: any) => ({ id: s.id, name: s.name })), chunks: sim.chunks, chunkSize: sim.chunkSize,
    total: r.total, processed: r.status === 'COMPLETED' && r.summary?.rows != null ? r.summary.rows : Math.min(r.processed, r.total), rowsPerSecond: Math.round(rate), seconds: Math.round(secs), etaSeconds: r.status === 'RUNNING' && rate ? Math.round((r.total - r.processed) / rate) : null,
    path: sim.engine ? 'engine' : 'api', pathWhy: sim.engineWhy || null, schedule: sim.schedule || null, source: { kind: src.kind || 'dataset', name: src.datasetName || src.dataset || null, ...(src.kind === 'file' ? { fileId: src.fileId } : src.kind === 'sql' ? { connection: src.connection, sql: src.sql } : { dataset: src.dataset }) },
    summary: r.summary || null, createdBy: r.createdBy, createdAt: r.createdAt, startedAt: r.startedAt, finishedAt: r.finishedAt };
}
async function runFor(id: string, user: AuthUser) {
  const r = await prisma.bulkRun.findUnique({ where: { id } }); if (!r || r.targetType !== KIND) throw new NotFoundError('Simulation run');
  await assertProjectAccess(r.projectId, user);
  if (r.createdBy !== who(user)) await assertViewItem('topic', r.targetId, user);   // your own run stays yours: to read, to stop
  return r;
}
export async function list(projectId: string, user: AuthUser, topicId?: string) {
  const p = await assertProjectAccess(projectId, user);
  const hidden = await hiddenIn('topic', [p.id], user);
  const mine = hidden.length ? { OR: [{ targetId: { notIn: hidden } }, { createdBy: who(user) }] } : {};
  const rows = await prisma.bulkRun.findMany({ where: { projectId: p.id, targetType: KIND, ...(topicId && { targetId: topicId }), ...mine }, orderBy: { createdAt: 'desc' }, take: 100 });
  const topics = new Map((await prisma.topic.findMany({ where: { id: { in: Array.from(new Set(rows.map(r => r.targetId))) } }, select: { id: true, name: true } })).map(t => [t.id, t.name]));
  return rows.map(r => { const v: any = view(r); delete v.summary; return { ...v, topic: topics.get(r.targetId) || null, headline: r.summary ? headline(r.summary as any) : null }; });
}
const sw0 = (s: any) => (Array.isArray(s?.swaps) ? s.swaps[0] : s?.swaps) || {};
const headline = (s: any) => ({ aRate: s.A?.approvalRate, bRate: s.B?.approvalRate, rates: (s.versions || [s.A, s.B]).map((v: any) => v?.approvalRate ?? null), ad: sw0(s).approvedToDeclined, da: sw0(s).declinedToApproved, rowsPerSecond: s.speed?.rowsPerSecond });
export async function get(id: string, user: AuthUser) {
  const r = await runFor(id, user), sim = (r.source as any)?.sim || {};
  return { ...view(r), summary: await seenFigures({ topicId: r.targetId, named: sim.named, mask: sim.mask, summary: r.summary || null }, user) };
}
export async function swaps(id: string, user: AuthUser, dir: 'ad' | 'da', vs?: number) {
  await assertViewRows(await runFor(id, user), user);
  const rows = await prisma.bulkRunRow.findMany({ where: { runId: id, status: dir === 'ad' ? 'SWAP_AD' : 'SWAP_DA' }, orderBy: { idx: 'asc' }, take: 400, select: { idx: true, input: true, output: true } });
  return rows.map(r => ({ row: r.idx + 1, input: r.input, ...(r.output as any) })).filter(r => !vs || (r.vs ?? 1) === vs - 1).slice(0, 100);   // vs is the version's number (2 = the second); kept 0-based
}
/** A run that goes on, or runs again by itself, reads its product and its data set or connection again. */
async function mayReadAgain(r: any, user: AuthUser) {
  await assertViewItem('topic', r.targetId, user); const src: any = r.source || {}; await assertViewQuery(r.projectId, src, user);
  if ((src.kind || 'dataset') === 'dataset' && src.dataset) await dataSetFor(r.projectId, src.dataset, user);
}
export async function setStatus(id: string, action: 'pause' | 'resume' | 'cancel', user: AuthUser) {
  const r = await runFor(id, user);
  if (r.createdBy !== who(user)) await assertEditItem('topic', r.targetId, user);   // your own run, or one of a product you may edit
  if (action === 'cancel' && ['QUEUED', 'RUNNING', 'PAUSED'].includes(r.status)) await prisma.bulkRun.update({ where: { id }, data: { status: 'CANCELLED', finishedAt: new Date() } });
  if (action === 'pause' && ['QUEUED', 'RUNNING'].includes(r.status)) await prisma.bulkRun.update({ where: { id }, data: { status: 'PAUSED' } });
  if (action === 'resume' && ['PAUSED', 'CANCELLED', 'FAILED'].includes(r.status)) {
    await mayRunTests('topic', r.targetId, r.projectId, user);                 // a run of someone else, or a product that sends since
    await mayReadAgain(r, user);
    // decisions the run reads were removed since: the rows of its finished parts would no longer be the same ones
    if (await (await import('./retention.js')).lostRecords(r)) throw new ValidationError('Some of the decisions this simulation reads were removed since it started. Start a new one');
    // the rows of finished chunks count; the others run again
    const sim = { ...(r.source as any).sim }; sim.by ??= user.userId;
    const doneParts = await prisma.bulkRunRow.findMany({ where: { runId: id, status: 'CHUNK' }, select: { idx: true, input: true } });
    const doneSet = new Set(doneParts.map(p => -1 - p.idx));
    const already = doneParts.reduce((s, p: any) => s + (p.input.to - p.input.from), 0);
    // speed and time left count from the resume: the rows already done and the paused time are left out
    await prisma.bulkRun.update({ where: { id }, data: { status: 'RUNNING', finishedAt: null, processed: already, startedAt: new Date(), source: { ...(r.source as any), sim: { ...sim, resumedAt: already } } as any } });
    await closeJobs('sim.chunk', id);
    await enqueueChunks(id, sim, doneSet, Date.now());
    if (!sim.stream) await finishIfDone(id);
  }
  return get(id, user);
}

/** Attach a finished run to an approval as evidence (the approval page lists it with a link). */
export async function attach(id: string, reviewId: string, user: AuthUser, detach = false, snapshot?: any) {
  const r = await runFor(id, user);
  const rv = await prisma.reviewRequest.findUnique({ where: { id: reviewId } });
  if (!rv || rv.projectId !== r.projectId) throw new NotFoundError('Approval');
  if (rv.status !== 'PENDING') throw new ValidationError('Only an approval that is still waiting can take evidence');
  // evidence is part of what the approver judges: only who may edit what is up for approval adds or takes it away
  const { area, projectId: _p, ...ctx } = await (await import('../services/access.service.js')).areaOf(rv.targetType, rv.targetId, rv.snapshot);
  if (['release', 'live_params'].includes(area)) await assertEditItem('topic', r.targetId, user);   // nobody "edits" those: the product that was run decides
  else await assertEdit(r.projectId, user, area, ctx);
  const ev: any = (rv.evidence as any) || {};
  const s: any = r.summary || {};
  const item = { id: r.id, name: r.name, a: s.A?.label, b: s.B?.label, rows: r.processed, aRate: s.A?.approvalRate ?? null, bRate: s.B?.approvalRate ?? null,
    approvedToDeclined: sw0(s).approvedToDeclined ?? null, declinedToApproved: sw0(s).declinedToApproved ?? null, status: r.status, attachedBy: who(user), attachedAt: new Date().toISOString(),
    versions: (s.versions || []).map((v: any) => ({ label: v.label, approvalRate: v.approvalRate, avgLine: v.avgLine, totalLine: v.totalLine, revenue: v.revenue, expectedLoss: v.expectedLoss, profit: v.profit, lossRate: v.lossRate })),
    // the dashboard as the approver saw it: its widgets with their numbers
    ...(snapshot && { dashboard: snapshot }) };
  const runs = ((ev.simulationRuns || []) as any[]).filter(x => x.id !== r.id);
  await prisma.reviewRequest.update({ where: { id: reviewId }, data: { evidence: { ...ev, simulationRuns: detach ? runs : [...runs, item] } } });
  return { attached: !detach, reviewId };
}

// ------------------------------------------------------------------------------------------- synthetic data
// A large dataset made from a small one (or a product's test cases): rows drawn at random from the seed rows, numbers
// moved by up to ±spread, some words taken from another seed row; personal fields become "Synthetic <n>".
// The rows are made and stored by the server, so the seed rows never leave the environment they are in.
/** What is written about the rows together with them (`on`), asked before anybody can read them (`still`, which throws when they may not be kept) and taken back when they go (`off`): decision-sets.ts, scaleSet */
export interface Marks { on: Mark; still: () => Promise<void>; off: Mark }
type Mark = (tx: Prisma.TransactionClient, datasetId: string, snapshotId: string) => Promise<void>;
export async function scaleDataset(data: { projectId: string; name: string; rows: number; fromDataset?: string; fromTopic?: string; spread?: number; seed?: number }, user: AuthUser, marks?: Marks) {
  const p = await assertEdit(data.projectId, user, 'data');
  const n = Math.floor(Number(data.rows)); if (!(n > 0 && n <= 50_000_000)) throw new ValidationError('Rows must be between 1 and 50,000,000');
  if (!data.name?.trim()) throw new ValidationError('Name the dataset');
  if (!data.fromDataset && !data.fromTopic) throw new ValidationError('Pick the dataset or product to start from');
  let seeds: any[] = [];
  if (data.fromDataset) {
    const src = await dataSetFor(p.id, data.fromDataset, user);
    if (src?.activeSnapshotId) seeds = (await readRows(src.activeSnapshotId, 0, Math.min(src.rowCount || 0, 20_000))).map(r => r.data);
    else if (Array.isArray(src?.inline)) seeds = (src!.inline as any[]).slice(0, 20_000);   // a small dataset kept inline (json)
  } else {
    const t = await prisma.topic.findFirst({ where: { id: data.fromTopic, projectId: p.id, deletedAt: null } }); if (!t) throw new NotFoundError('Product');
    seeds = (await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: t.id }, select: { input: true } })).map(c => c.input);
  }
  seeds = seeds.filter(s => s && typeof s === 'object');
  if (!seeds.length) throw new ValidationError('There are no rows to start from');
  const slug = data.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const had = await prisma.dataset.findFirst({ where: { projectId: p.id, slug } });
  const ds = had || await prisma.dataset.create({ data: { projectId: p.id, slug, name: data.name.trim(), format: 'snapshot', keyFields: [] } });
  let made: string | undefined;
  try {
    // only the seed rows are kept; every row is made from them when it is read (same index, same row)
    const snap = await prisma.$transaction(async tx => {
      const s = await tx.datasetSnapshot.create({ data: { datasetId: ds.id, status: 'VALIDATED', rowCount: n,
        qualityReport: { synthetic: true, virtual: true, from: data.fromDataset || `topic:${data.fromTopic}`, rows: n, spread: data.spread ?? 0.15, seed: data.seed ?? 42, by: who(user), seeds } as any } });
      await marks?.on(tx, ds.id, s.id); return s;
    }, { timeout: 60_000, maxWait: 10_000 });
    made = snap.id; await marks?.still();
    await (await import('../data/datasets-runtime.js')).activate(ds.id, snap.id);
    return { dataset: ds.slug, snapshotId: snap.id, rows: n, seeds: seeds.length };
  } catch (e) {
    // none is left by half: a data set made here goes, unless somebody else put rows into it meanwhile; one that was there keeps the rows it had
    const snapshotId = made; const gone = had ? 0 : (await prisma.dataset.deleteMany({ where: { id: ds.id, activeSnapshotId: null } }).catch(() => ({ count: 0 }))).count;
    if (!gone && snapshotId) await prisma.$transaction(async tx => {
      if (await tx.dataset.count({ where: { id: ds.id, activeSnapshotId: snapshotId } })) return;   // in use already (only older rows could not be removed): it stays, with its mark
      await marks?.off(tx, ds.id, snapshotId); await tx.datasetSnapshot.deleteMany({ where: { id: snapshotId } });
    }).catch(() => {});
    throw e;
  }
}

function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function perturb(row: any, other: any, spread: number, r: () => number, i: number): any {
  const walk = (v: any, o: any, key: string): any => {
    if (isPersonalKey(key) && v != null && v !== '') return typeof v === 'number' ? i : `Synthetic ${i}`;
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

// ------------------------------------------------------------------------------------------- uploaded files
// A CSV or Parquet file comes in parts (each request stays under the API's body limit), then is checked once:
// its rows are counted and its columns named.
export async function fileStart(data: { projectId: string; name: string; format?: string }, user: AuthUser) {
  const p = await assertProjectAccess(data.projectId, user);   // a file to run on is part of a run, kept apart from the project's data sets
  const name = String(data.name || '').trim(); if (!name) throw new ValidationError('Name the file');
  const format = String(data.format || (/\.parquet$/i.test(name) ? 'parquet' : 'csv')).toLowerCase();
  if (!['csv', 'parquet'].includes(format)) throw new ValidationError('A file is CSV or Parquet');
  const f = await prisma.simFile.create({ data: { projectId: p.id, name, format, createdBy: who(user) } });
  return { id: f.id, name, format };
}
export async function filePart(id: string, data: { base64: string }, user: AuthUser) {
  const f = await fileBytes(id); await assertProjectAccess(f.projectId, user); if (f.createdBy !== who(user)) throw new ForbiddenError('Only the person who started this upload can add to it');
  if (f.status !== 'UPLOADING') throw new ValidationError('The file is already complete');
  const b = Buffer.from(String(data.base64 || ''), 'base64');
  await prisma.$executeRawUnsafe(`UPDATE sim_files SET bytes = bytes || $2 WHERE id = $1`, id, b);
  return { bytes: b.length };
}
export async function fileDone(id: string, user: AuthUser) {
  const f = await fileBytes(id); await assertProjectAccess(f.projectId, user); if (f.createdBy !== who(user)) throw new ForbiddenError('Only the person who started this upload can add to it');
  let rows = 0; let columns: string[] = [];
  try {
    if (f.format === 'parquet') {
      const { parquetMetadata, parquetSchema } = await import('hyparquet');
      const meta = parquetMetadata(new Uint8Array(f.bytes).buffer); rows = Number(meta.num_rows);
      columns = (parquetSchema(meta).children || []).map((c: any) => c.element.name);
    } else {
      for (const r of csvRows(Buffer.from(f.bytes).toString('utf8'))) { if (!rows) columns = Object.keys(r); rows++; }
    }
  } catch (e: any) {
    await prisma.simFile.update({ where: { id }, data: { status: 'REJECTED' } });
    throw new ValidationError(`The file can't be read: ${String(e?.message || e).slice(0, 200)}`);
  }
  if (!rows) { await prisma.simFile.update({ where: { id }, data: { status: 'REJECTED' } }); throw new ValidationError('The file has no rows'); }
  await prisma.simFile.update({ where: { id }, data: { status: 'READY', rows, columns } });
  return { id, rows, columns };
}

// ------------------------------------------------------------------------------------------- row by row check
/** The same rows decided by the API's evaluator and by the engine, one version: every word of every answer compared.
 *  Used to prove the engine path gives the API's answers (a sample of a run, or any rows of a dataset). */
export async function check(data: { topicId: string; ref: Ref; dataset?: string; source?: Source; from?: number; rows?: number; decisionDate?: string | null }, user: AuthUser) {
  const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product'); const day = chosenDay(data.decisionDate);
  await assertProjectAccess(t.projectId, user, (data.source as any)?.kind === 'sql' ? 'write' : 'read'); await assertViewItem('topic', t.id, user); await assertViewQuery(t.projectId, data.source, user);
  const V = await resolveVersion(t, data.ref || 'draft', user);
  const n = Math.max(1, Math.min(Number(data.rows || 200), 2000)); const from = Math.max(0, Number(data.from || 0));
  const want: any = data.source || { kind: 'dataset', dataset: data.dataset };
  let rows: any[] = []; let src: any;
  if (want.kind === 'dataset') {
    const ds = await dataSetFor(t.projectId, want.dataset, user); if (!ds?.activeSnapshotId) throw new ValidationError('Pick a dataset that has rows');
    src = { kind: 'dataset', snapshotId: ds.activeSnapshotId };
    rows = (await readRows(ds.activeSnapshotId, from, from + n)).map(r => r.data);
  } else {
    src = want; let skip = from;
    await streamSource(t.projectId, want, Math.min(n, 2000), async (r, base) => { if (base + r.length <= skip) return true; rows.push(...r.slice(Math.max(0, skip - base))); return rows.length < n; });
    rows = rows.slice(0, n);
  }
  const { buildPlan } = await import('./sim-plan.js');
  const limits = await (await import('./limits.js')).limitsFor(t.projectId, t.id);   // the same ones for both
  const p = await buildPlan(t, V.overrides, rows, V.plan, day, limits);
  if (!p.plan) return { version: V.label, path: 'api', why: p.why };
  const sim = { approve: ['Approve'], lineField: null, riskField: null, segments: [], mask: [] };
  // a made-up dataset: the engine makes the rows itself, and they are compared with the rows the API makes
  const virt = src.kind === 'dataset' ? await virtualOf(src.snapshotId) : null;
  const body = JSON.stringify({ versions: [p.plan, p.plan], spec: specOf(sim), virtual: virt });
  const key = `check:${(await import('node:crypto')).createHash('sha1').update(body).digest('hex')}`;
  const r = await engineCall(key, async () => body, '/sim/decide', virt ? { side: 'a', from, to: from + rows.length } : { side: 'a', from, rows });
  const inputsSame = virt ? rows.filter((x, i) => JSON.stringify(x) === JSON.stringify(r[i]?.input)).length : null;
  const c = await (await import('./topic-run.js')).compileTopic(t.id, { overrides: V.overrides, plan: V.plan, day, limits });
  const close = (a: any, b: any): boolean => {
    if (typeof a === 'number' && typeof b === 'number') return a === b || Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
    if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => close(x, b[i]));
    if (a && b && typeof a === 'object' && typeof b === 'object') { const ks = new Set([...Object.keys(a), ...Object.keys(b)]); return Array.from(ks).every(k => close(a[k], b[k])); }
    return a === b || (a == null && b == null);
  };
  const strip = (o: any) => { const x = JSON.parse(JSON.stringify(o ?? {})); delete x._errors; return x; };
  let same = 0; let outcomeSame = 0; const diffs: any[] = [];
  for (let i = 0; i < rows.length; i++) {
    const js: any = await c.decide(rows[i], { lines: false }).then(x => strip(x.output), e => ({ _error: String(e?.message || e) })); const en = r[i]?.error ? { _error: r[i].error } : strip(r[i]?.output);
    if (String(js.outcome) === String(en.outcome) && close(js.reasons, en.reasons)) outcomeSame++;
    if (close(js, en) || (js._error && en._error)) { same++; continue; }   // no decision on both sides, each in its own words
    if (diffs.length < 10) {
      const keys = Array.from(new Set([...Object.keys(js), ...Object.keys(en)])).filter(k => !close(js[k], en[k]));
      diffs.push({ row: from + i + 1, outcome: js.outcome ?? null, reason: js.reason ?? null, reasons: js.reasons ?? null, words: keys.slice(0, 12).map(k => ({ word: k, api: js[k] ?? null, engine: en[k] ?? null })) });
    }
  }
  return { version: V.label, path: 'engine', rows: rows.length, inputsSame, sameAnswer: same, sameOutcomeAndReasons: outcomeSame, diffs };
}

// ------------------------------------------------------------------------------------------- runs again on a schedule
/** Run the same simulation again every day or week (live traffic: the latest days; else the same data). */
export async function schedule(id: string, data: { every: 'day' | 'week' | 'off' }, user: AuthUser) {
  const run = await runFor(id, user); await assertEditItem('topic', run.targetId, user);
  const src: any = run.source; const sim = src.sim || {};
  const every = data.every === 'day' || data.every === 'week' ? data.every : null;
  if (every) await mayReadAgain(run, user);
  const next = every ? new Date(Date.now() + (every === 'day' ? 864e5 : 7 * 864e5)) : null;
  await prisma.bulkRun.update({ where: { id }, data: { source: { ...src, sim: { ...sim, schedule: every ? { every, next: next!.toISOString(), by: who(user) } : null } } as any } });
  if (every) await enqueue('sim.rerun', { runId: id, at: next!.toISOString() }, { runAt: next!, dedupeKey: `sim:rerun:${id}:${next!.toISOString()}`, maxAttempts: 2 });
  return { every, next };
}
/** Books the next time of a schedule; null when it was turned off or moved since. The job comes first: if the run cannot be written after it, this time is tried again. */
async function bookNext(runId: string, at: string, more: { last?: string; error?: string | null } = {}) {
  const run = await prisma.bulkRun.findUnique({ where: { id: runId } }); const src: any = run?.source; const sch = src?.sim?.schedule;
  if (!run || !sch || sch.next !== at) return null;
  const next = new Date(Date.now() + (sch.every === 'day' ? 864e5 : 7 * 864e5));
  await enqueue('sim.rerun', { runId, at: next.toISOString() }, { runAt: next, dedupeKey: `sim:rerun:${runId}:${next.toISOString()}`, maxAttempts: 2 });
  await prisma.bulkRun.update({ where: { id: runId }, data: { source: { ...src, sim: { ...src.sim, schedule: { ...sch, ...more, next: next.toISOString() } } } as any } });
  return run;
}
/** A note in the inbox of the organization, for whoever may view the product. */
async function tell(run: { id: string; projectId: string; targetId: string }, title: string, body: string) {
  const p = await prisma.project.findUnique({ where: { id: run.projectId }, select: { workspaceId: true } });
  if (p) await prisma.monitorNotification.create({ data: { workspaceId: p.workspaceId, title, body, href: `/p/${run.projectId}/simulations/${run.id}?topic=${run.targetId}` } });
}
onLost('sim.rerun', async (p, message) => {
  const run = await bookNext(p.runId, p.at, { error: message.slice(0, 500) });
  if (run) await tell(run, `Scheduled simulation did not start: ${run.name}`, message.slice(0, 500));
});
registerHandler('sim.rerun', async (p: any) => {
  const run = await prisma.bulkRun.findUnique({ where: { id: p.runId } }); if (!run) return;
  const src: any = run.source; const sim = src.sim || {}; const sch = sim.schedule;
  if (!sch || sch.next !== p.at) return;   // turned off or moved since
  if (!(await prisma.topic.findFirst({ where: { id: run.targetId, deletedAt: null }, select: { id: true } }))) { await bookNext(run.id, p.at); return; }   // the product was removed: nothing to run, and nobody to tell
  const owner = await prisma.user.findFirst({ where: { email: sch.by } });
  const user: any = { userId: owner?.id || '__system__', email: sch.by || 'schedule', tenantId: '*', roles: ['OWNER'] };
  const source = src.kind === 'file' ? { kind: 'file', fileId: src.fileId } : src.kind === 'sql' ? { kind: 'sql', connection: src.connection, sql: src.sql } : src.kind === 'traffic' ? { kind: 'traffic', days: src.days } : { kind: 'dataset', dataset: src.dataset };
  const made: any = await create({ topicId: run.targetId, source: source as any, versions: (sim.versions || [sim.a, sim.b].filter(Boolean)).map((v: any) => v.ref), lineField: sim.lineField, riskField: sim.riskField, rateField: sim.rateField, lgd: sim.lgd, approve: sim.approve, decisionDate: sim.decisionDate,
    segments: (sim.segments || []).map((s: any) => ({ field: s.field })), named: await still(run.projectId, (sim.named || []).map((s: any) => s.id)), keep: sim.columns?.inputs, outputs: (sim.columns?.outputs || []).filter((x: string) => ![sim.lineField, sim.riskField, sim.rateField, 'decisionResult'].includes(x)), name: `${run.name} · scheduled` }, user);
  await bookNext(run.id, p.at, { last: made.id, error: null });
});
