// Explore: live decisions and simulation rows as one stream of events, queried like Loki
// (time range, label filters, volume over time, breakdowns, latency, newest lines).
// The source is pluggable: "store" reads xRules' own tables; "loki" reads a Loki that the
// shipper below fills (only when XRULES_LOKI_URL is set). The browser never talks to Loki.
import { prisma } from '../config/database.js';
import { LIVE_SQL, REMOVED } from './decision-record.js';
import { ranOn } from './bulk.js';
import { projectScope } from './scope.js';
import { assertViewItem, assertViewRows, assertViewRun, runEyes, runShown, SEEN_RUN, type RunEyes } from '../services/view.js';
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';

export const LABELS = ['kind', 'product', 'topic', 'rule', 'outcome', 'reason', 'arm', 'environment', 'run', 'status'] as const;
type Label = typeof LABELS[number];
export type Filters = Partial<Record<Label, string[]>>;
export interface ExploreQuery { projectId: string; from?: string; to?: string; include?: Filters; exclude?: Filters; text?: string; limit?: number; source?: string; eyes?: RunEyes }
export interface Event { id: string; kind: string; at: string; rule: string; topic: string; product: string; arm: string; environment: string; run: string; runName: string | null; status: string; error: boolean; ms: number | null; outcome: string; reason: string; item: string | null; /** the product a call decided for */ about?: string | null }

const NONE = '—';
const STEPS = [60, 300, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 7 * 86400];
export const stepFor = (fromMs: number, toMs: number) => STEPS.find(s => (toMs - fromMs) / 1000 / s <= 80) ?? STEPS[STEPS.length - 1];

export function range(q: { from?: string; to?: string }) {
  const to = q.to ? new Date(q.to) : new Date();
  const from = q.from ? new Date(q.from) : new Date(to.getTime() - 24 * 3600_000);
  if (isNaN(+from) || isNaN(+to) || from >= to) throw new ValidationError('The time range is not valid');
  return { from, to };
}

// ---------------------------------------------------------------- events from the store
const outcomeOf = (o: string, err: string) => `COALESCE(NULLIF(${o}->>'outcome',''), NULLIF(${o}->'body'->>'outcome',''),
  CASE WHEN ${err} THEN 'error' WHEN ${o}->>'passed' = 'false' OR ${o}->'body'->>'passed' = 'false' THEN 'fail'
       WHEN ${o}->>'passed' = 'true' OR ${o}->'body'->>'passed' = 'true' THEN 'pass' ELSE 'ok' END)`;
const reasonOf = (o: string, fi: string) => `COALESCE(NULLIF(${o}->>'reason',''), ${o}->'reasons'->>0, ${o}->'body'->>'reason', ${fi}->0->>'ruleCode', '${NONE}')`;

/** One row per decision or simulation row. $1 project ids (unused when all), $2 from, $3 to. */
// timestamp columns hold UTC; compare in UTC whatever the database session's time zone is (QA runs Asia/Bangkok)
const F = `($2::timestamptz AT TIME ZONE 'UTC')`, T = `($3::timestamptz AT TIME ZONE 'UTC')`;
const eventsSql = (all = false) => `
  SELECT e.id, 'decision'::text AS kind, e."createdAt" AS at,
    COALESCE(r.slug, f.slug, t.name, '${NONE}') AS rule, COALESCE(t.name, '${NONE}') AS topic, COALESCE(t.product, '${NONE}') AS product,
    COALESCE(e.lineage->>'arm', CASE WHEN e."targetType" = 'challenger' THEN 'challenger' ELSE 'champion' END) AS arm,
    COALESCE(e.environment, 'default') AS environment, '${NONE}'::text AS run, NULL::text AS run_name,
    e.status::text AS status, e.status::text = 'FAILED' AS error, e.duration AS ms,
    ${outcomeOf('e.output', `e.status::text = 'FAILED'`)} AS outcome, ${reasonOf('e.output', 'e.findings')} AS reason,
    COALESCE(r."projectId", f."projectId", e."projectId") AS project, COALESCE(e."ruleId", e."flowId", e.lineage->>'topicId') AS item,
    COALESCE(e.lineage->>'topicId', f."topicId") AS about
  FROM executions e
    LEFT JOIN rules r ON r.id = e."ruleId" LEFT JOIN flows f ON f.id = e."flowId"
    LEFT JOIN topics t ON t.id = COALESCE(r."topicId", f."topicId", e.lineage->>'topicId')
  WHERE ${all ? 'COALESCE(r."projectId", f."projectId", e."projectId") IS NOT NULL' : 'COALESCE(r."projectId", f."projectId", e."projectId") = ANY($1)'} AND e."createdAt" >= ${F} AND e."createdAt" < ${T}
    AND ${LIVE_SQL}
  UNION ALL
  SELECT * FROM (
    SELECT br.id, 'simulation'::text AS kind,
      -- rows spread over the run's own duration, so a run reads as a block in the histogram
      COALESCE(b."startedAt", b."createdAt") + (COALESCE(b."finishedAt", now() AT TIME ZONE 'UTC') - COALESCE(b."startedAt", b."createdAt")) * (br.idx::float8 / GREATEST(b.total, 1)) AS at,
      COALESCE(r.slug, f.slug, tt.name, '${NONE}') AS rule, COALESCE(t.name, tt.name, '${NONE}') AS topic, COALESCE(t.product, tt.product, '${NONE}') AS product,
      CASE WHEN b.source->>'draft' = 'true' OR b."compareToId" IS NOT NULL THEN 'challenger' ELSE 'champion' END AS arm,
      'simulation'::text AS environment, b.id AS run, b.name AS run_name,
      br.status, br.status = 'ERROR' AS error, br.ms,
      ${outcomeOf('br.output', `br.status = 'ERROR'`)} AS outcome, ${reasonOf('br.output', `(br.output->'findings')`)} AS reason,
      b."projectId" AS project, b."targetId" AS item, CASE WHEN b."targetType" = 'topic' THEN b."targetId" END AS about
    FROM bulk_run_rows br JOIN bulk_runs b ON b.id = br."runId"
      LEFT JOIN rules r ON b."targetType" = 'rule' AND r.id = b."targetId"
      LEFT JOIN flows f ON b."targetType" IN ('decision_flow', 'operation') AND f.id = b."targetId"
      LEFT JOIN topics tt ON b."targetType" = 'topic' AND tt.id = b."targetId"
      LEFT JOIN topics t ON t.id = COALESCE(r."topicId", f."topicId")
    WHERE ${all ? 'TRUE' : 'b."projectId" = ANY($1)'} AND br.status <> 'PENDING' AND b."createdAt" < ${T} AND COALESCE(b."finishedAt", now() AT TIME ZONE 'UTC') >= ${F}
  ) s WHERE s.at >= ${F} AND s.at < ${T}
  UNION ALL
  -- live product decisions taken while a champion / challenger experiment ran, with the arm that answered: those without an execution
  -- of their own (of before, or one that could not be written); the others are above, with their arm. One whose execution was deleted on purpose stays away.
  SELECT d.id, 'decision'::text, d."createdAt", COALESCE(x.name, '${NONE}'), COALESCE(t.name, '${NONE}'), COALESCE(t.product, '${NONE}'),
    d.arm, 'experiment'::text, '${NONE}'::text, NULL::text,
    CASE WHEN d.error IS NULL THEN 'SUCCESS' ELSE 'FAILED' END, d.error IS NOT NULL, d.ms,
    COALESCE(d.outcome, CASE WHEN d.error IS NOT NULL THEN 'error' ELSE 'ok' END), COALESCE(d.result, '${NONE}'), x."projectId", x."topicId", x."topicId"
  FROM experiment_decisions d JOIN experiments x ON x.id = d."experimentId" LEFT JOIN topics t ON t.id = x."topicId"
  WHERE ${all ? 'TRUE' : 'x."projectId" = ANY($1)'} AND d."createdAt" >= ${F} AND d."createdAt" < ${T}
    AND d."executionId" IS DISTINCT FROM '${REMOVED}' AND NOT EXISTS (SELECT 1 FROM executions k WHERE k.id = d."executionId")`;

function where(q: ExploreQuery, params: any[]) {
  const parts: string[] = [];
  for (const [neg, f] of [[false, q.include], [true, q.exclude]] as const) {
    for (const [k, vals] of Object.entries(f || {})) {
      if (!(LABELS as readonly string[]).includes(k)) throw new ValidationError(`Unknown filter ${k}`);
      if (!Array.isArray(vals) || !vals.length) continue;
      params.push(vals.map(String));
      parts.push(`${neg ? 'NOT ' : ''}(x.${k} = ANY($${params.length}))`);
    }
  }
  // what this person may view; a product called by its id is its own item, so there only the product counts
  if (q.eyes?.hidden.length) { params.push(q.eyes.hidden, q.eyes.products); parts.push(SEEN_RUN('NULLIF(x.item, x.about)', 'x.about', `$${params.length - 1}`, `$${params.length}`)); }
  if (q.text?.trim()) { params.push(`%${q.text.trim()}%`); const p = `$${params.length}`; parts.push(`(x.id ILIKE ${p} OR x.rule ILIKE ${p} OR x.reason ILIKE ${p} OR x.outcome ILIKE ${p} OR COALESCE(x.run_name, '') ILIKE ${p})`); }
  return parts.length ? `WHERE ${parts.join(' AND ')}` : '';
}
const num = (v: any) => (v === null || v === undefined ? null : typeof v === 'bigint' ? Number(v) : typeof v === 'object' && 'toNumber' in v ? v.toNumber() : Number(v));

export interface Source {
  name: string;
  query(ids: string[], q: ExploreQuery): Promise<any>;
  labels(ids: string[], q: ExploreQuery): Promise<Record<string, Record<string, number>>>;
}

const store: Source = {
  name: 'store',
  async query(ids, q) {
    const { from, to } = range(q);
    const step = stepFor(+from, +to);
    const params: any[] = [ids, from, to];
    const w = where(q, params);
    const base = `WITH x AS (${eventsSql()}) `;
    const t0 = Date.now();
    params.push(step);
    const sp = `$${params.length}`;
    const [tot] = await prisma.$queryRawUnsafe<any[]>(`${base}
      SELECT count(*)::int AS n, count(*) FILTER (WHERE x.error)::int AS errors,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY x.ms) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY x.ms) AS p95
      FROM x ${w}`, ...params.slice(0, -1));
    const vol = await prisma.$queryRawUnsafe<any[]>(`${base}
      SELECT floor(extract(epoch FROM x.at) / ${sp})::bigint * ${sp} AS t, x.outcome, count(*)::int AS n FROM x ${w} GROUP BY 1, 2 ORDER BY 1`, ...params);
    const lat = await prisma.$queryRawUnsafe<any[]>(`${base}
      SELECT floor(extract(epoch FROM x.at) / ${sp})::bigint * ${sp} AS t, count(*)::int AS n, count(*) FILTER (WHERE x.error)::int AS errors,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY x.ms) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY x.ms) AS p95
      FROM x ${w} GROUP BY 1 ORDER BY 1`, ...params);
    const p2 = params.slice(0, -1);
    const by = async (col: string) => (await prisma.$queryRawUnsafe<any[]>(`${base} SELECT x.${col} AS v, count(*)::int AS n FROM x ${w} GROUP BY 1 ORDER BY 2 DESC LIMIT 30`, ...p2)).map(r => ({ value: r.v, n: r.n }));
    const breakdown: Record<string, any[]> = {};
    for (const c of ['outcome', 'reason', 'arm', 'rule', 'environment', 'kind']) breakdown[c] = await by(c);
    const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 1000);
    const rows = await prisma.$queryRawUnsafe<any[]>(`${base} SELECT x.* FROM x ${w} ORDER BY x.at DESC LIMIT ${limit}`, ...p2);
    return {
      source: 'store', from: from.toISOString(), to: to.toISOString(), stepMs: step * 1000, tookMs: Date.now() - t0,
      total: tot.n, errors: tot.errors, p50: num(tot.p50), p95: num(tot.p95),
      volume: vol.map(r => ({ t: num(r.t)! * 1000, outcome: r.outcome, n: r.n })),
      latency: lat.map(r => ({ t: num(r.t)! * 1000, n: r.n, errors: r.errors, p50: num(r.p50), p95: num(r.p95) })),
      breakdown, rows: rows.map(toEvent),
    };
  },
  async labels(ids, q) {
    const { from, to } = range(q);
    const out: Record<string, Record<string, number>> = {};
    // only the product scope narrows the label browser
    const params: any[] = [ids, from, to]; const w = where({ projectId: q.projectId, eyes: q.eyes, include: q.include?.product ? { product: q.include.product } : undefined }, params);
    const rows = await prisma.$queryRawUnsafe<any[]>(`WITH x AS (${eventsSql()})
      SELECT k, v, n FROM (SELECT k, v, count(*)::int AS n, row_number() OVER (PARTITION BY k ORDER BY count(*) DESC) AS rk
        FROM x CROSS JOIN LATERAL (VALUES ${LABELS.map(l => `('${l}', x.${l})`).join(', ')}) kv(k, v) ${w} GROUP BY k, v) y WHERE rk <= 60`, ...params);
    for (const r of rows) (out[r.k] ||= {})[r.v ?? NONE] = r.n;
    const names = await prisma.bulkRun.findMany({ where: { id: { in: Object.keys(out.run || {}) } }, select: { id: true, name: true } });
    (out as any).__runNames = Object.fromEntries(names.map(n => [n.id, n.name || n.id]));
    return out;
  },
};

const toEvent = (r: any): Event => ({ id: r.id, kind: r.kind, at: new Date(r.at).toISOString(), rule: r.rule, topic: r.topic, product: r.product, arm: r.arm, environment: r.environment,
  run: r.run, runName: r.run_name ?? null, status: r.status, error: !!r.error, ms: num(r.ms), outcome: r.outcome, reason: r.reason, item: r.item ?? null, about: r.about ?? null });

// ---------------------------------------------------------------- Loki source (read side)
const lokiUrl = () => (process.env.XRULES_LOKI_URL || '').replace(/\/+$/, '');
async function lokiGet(path: string, qs: Record<string, string>) {
  const u = `${lokiUrl()}${path}?${new URLSearchParams(qs)}`;
  const headers: Record<string, string> = {};
  if (process.env.XRULES_LOKI_TENANT) headers['X-Scope-OrgID'] = process.env.XRULES_LOKI_TENANT;
  if (process.env.XRULES_LOKI_TOKEN) headers.Authorization = `Bearer ${process.env.XRULES_LOKI_TOKEN}`;
  const res = await fetch(u, { headers, signal: AbortSignal.timeout(30_000) });
  const body = await res.text();
  if (!res.ok) throw new ValidationError(`Log store answered ${res.status}: ${body.slice(0, 200)}`);
  return JSON.parse(body);
}
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
/** LogQL for the filters: low-cardinality labels in the stream selector, the rest after | json. */
export function logql(ids: string[], q: ExploreQuery) {
  const sel = [`app="xrules"`, `project=~"${ids.map(esc).join('|')}"`];
  const stages: string[] = ['json'];
  const stream = new Set(['kind', 'environment', 'arm']);
  for (const [k, vals] of Object.entries(q.include || {})) if (vals?.length) {
    const re = vals.map(v => esc(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('|');
    if (stream.has(k)) sel.push(`${k}=~"${re}"`); else stages.push(`${k}=~"${re}"`);
  }
  for (const [k, vals] of Object.entries(q.exclude || {})) if (vals?.length) {
    const re = vals.map(v => esc(v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('|');
    if (stream.has(k)) sel.push(`${k}!~"${re}"`); else stages.push(`${k}!~"${re}"`);
  }
  const line = q.text?.trim() ? ` |= "${esc(q.text.trim())}"` : '';
  return `{${sel.join(', ')}}${line} | ${stages.join(' | ')}`;
}
/** Aggregates computed from fetched events (used by sources that return lines only). */
export function aggregate(events: Event[], from: Date, to: Date) {
  const step = stepFor(+from, +to); const sm = step * 1000;
  const pct = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const i = (s.length - 1) * p; const lo = Math.floor(i); return s[lo] + (s[Math.ceil(i)] - s[lo]) * (i - lo); };
  const vol = new Map<string, number>(); const buckets = new Map<number, Event[]>();
  for (const e of events) { const t = Math.floor(+new Date(e.at) / sm) * sm; vol.set(`${t}|${e.outcome}`, (vol.get(`${t}|${e.outcome}`) || 0) + 1); (buckets.get(t) || buckets.set(t, []).get(t)!).push(e); }
  const count = (k: keyof Event) => { const m = new Map<string, number>(); for (const e of events) m.set(String(e[k]), (m.get(String(e[k])) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([value, n]) => ({ value, n })); };
  const ms = (xs: Event[]) => xs.map(e => e.ms).filter((x): x is number => x !== null);
  return {
    stepMs: sm, total: events.length, errors: events.filter(e => e.error).length, p50: pct(ms(events), 0.5), p95: pct(ms(events), 0.95),
    volume: [...vol].map(([k, n]) => { const [t, outcome] = k.split('|'); return { t: Number(t), outcome, n }; }).sort((a, b) => a.t - b.t),
    latency: [...buckets].sort((a, b) => a[0] - b[0]).map(([t, xs]) => ({ t, n: xs.length, errors: xs.filter(e => e.error).length, p50: pct(ms(xs), 0.5), p95: pct(ms(xs), 0.95) })),
    breakdown: Object.fromEntries(['outcome', 'reason', 'arm', 'rule', 'environment', 'kind'].map(k => [k, count(k as keyof Event)])),
  };
}
const loki: Source = {
  name: 'loki',
  async query(ids, q) {
    const { from, to } = range(q); const t0 = Date.now();
    const r = await lokiGet('/loki/api/v1/query_range', { query: logql(ids, q), start: String(+from * 1e6), end: String(+to * 1e6), limit: '5000', direction: 'backward' });
    const events: Event[] = [];
    for (const s of r?.data?.result || []) for (const [, line] of s.values || []) { try { const e = JSON.parse(line); if (!q.eyes || runShown(e.item === e.about ? null : e.item, e.about, q.eyes)) events.push(e); } catch { /* not ours */ } }
    events.sort((a, b) => b.at.localeCompare(a.at));
    const limit = Math.min(Math.max(Number(q.limit) || 200, 1), 1000);
    return { source: 'loki', from: from.toISOString(), to: to.toISOString(), tookMs: Date.now() - t0, truncated: events.length >= 5000, ...aggregate(events, from, to), rows: events.slice(0, limit) };
  },
  async labels(ids, q) {
    const res = await this.query(ids, { ...q, limit: 1 });
    const out: Record<string, Record<string, number>> = {};
    for (const [k, vals] of Object.entries(res.breakdown as Record<string, any[]>)) out[k] = Object.fromEntries(vals.map(v => [v.value, v.n]));
    return out;
  },
};

export const sources = () => [store, ...(lokiUrl() ? [loki] : [])];
const pick = (name?: string) => sources().find(s => s.name === (name || process.env.XRULES_EXPLORE_SOURCE || 'store')) || store;

// ---------------------------------------------------------------- API
/** Projects and products the user may view in the products area; a team limited to some products sees only those. */
async function scoped(q: ExploreQuery, user: AuthUser): Promise<{ ids: string[]; q: ExploreQuery; scope?: string[]; allows: (product: string | null) => boolean }> {
  const { can } = await import('../services/access.service.js');
  const ids: string[] = []; const products = new Set<string>(); let limited = false;
  for (const projectId of await projectScope(q.projectId, user)) {
    if (!(await can(user, 'products', 'view', { projectId })).allowed) continue;
    ids.push(projectId);
    const names = (await prisma.topic.findMany({ where: { projectId, deletedAt: null, product: { not: null } }, select: { product: true }, distinct: ['product'] })).map(t => t.product!) ;
    for (const product of names) { if ((await can(user, 'products', 'view', { projectId, product })).allowed) products.add(product); else limited = true; }
  }
  if (!ids.length) throw new ForbiddenError('You cannot view decisions of this project');
  q = { ...q, eyes: await runEyes(ids, user) };
  if (!limited) return { ids, q, allows: () => true };
  // only the products the user's teams cover (decisions without a product are left out too)
  const want = q.include?.product?.length ? q.include.product.filter(p => products.has(p)) : [...products];
  const scope = products.size ? [...products] : ['\u0000none'];
  return { ids, scope, allows: (product: string | null) => !!product && products.has(product), q: { ...q, include: { ...(q.include || {}), product: want.length ? want : ['\u0000none'] } } };
}
export async function query(q: ExploreQuery, user: AuthUser) { const s = await scoped(q, user); return pick(q.source).query(s.ids, s.q); }
export async function labels(q: ExploreQuery, user: AuthUser) {
  const s = await scoped(q, user);
  // the label browser lists every value in the user's product scope, whatever is filtered now
  return pick(q.source).labels(s.ids, { ...q, include: s.scope ? { product: s.scope } : undefined });
}
export const listSources = () => sources().map(s => ({ name: s.name, label: s.name === 'store' ? 'xRules decisions' : 'Loki' }));

async function topicProduct(topicId?: string | null) { return topicId ? (await prisma.topic.findUnique({ where: { id: topicId }, select: { product: true } }))?.product ?? null : null; }
async function runProduct(run: { targetType: string; targetId: string }) {
  if (run.targetType === 'topic') return topicProduct(run.targetId);
  if (run.targetType === 'rule') return topicProduct((await prisma.rule.findUnique({ where: { id: run.targetId }, select: { topicId: true } }))?.topicId);
  return topicProduct((await prisma.flow.findUnique({ where: { id: run.targetId }, select: { topicId: true } }))?.topicId);
}
/** Same product scope as the stream: out of scope is refused. */
async function guard(projectId: string, product: string | null, user: AuthUser) {
  const s = await scoped({ projectId }, user);
  if (!s.allows(product)) throw new ForbiddenError('This decision belongs to a product you cannot view');
}

/** One event in full: input, output and the steps that led to it. */
export async function event(kind: string, id: string, user: AuthUser) {
  if (kind === 'decision') {
    const e = await prisma.execution.findUnique({ where: { id }, include: { rule: { select: { projectId: true, slug: true, name: true, topicId: true } }, flow: { select: { projectId: true, slug: true, name: true, topicId: true } } } });
    if (e) {
    const topicId = (e.rule as any)?.topicId ?? (e.flow as any)?.topicId ?? (e.lineage as any)?.topicId;
    await guard(e.rule?.projectId || e.flow?.projectId || e.projectId || '', await topicProduct(topicId), user); await assertViewRun(e, user);
    return { kind, id, at: e.createdAt, name: e.rule?.name || e.flow?.name || (topicId ? (await prisma.topic.findUnique({ where: { id: topicId }, select: { name: true } }))?.name : undefined), input: e.input, output: e.output, error: e.error, ms: e.duration, trace: e.trace, findings: e.findings, executionPage: true };
    }
  }
  if (kind === 'decision') {
    const d = await (prisma as any).experimentDecision.findUnique({ where: { id } });
    if (d) { const x = await (prisma as any).experiment.findUnique({ where: { id: d.experimentId } }); await guard(x.projectId, await topicProduct(x.topicId), user);
      return { kind, id, at: d.createdAt, name: `${x.name} (${d.arm})`, input: null, output: { outcome: d.outcome, decisionResult: d.result, line: d.line, arm: d.arm, key: d.key }, error: d.error, ms: d.ms }; }
    throw new NotFoundError('Decision');
  }
  if (kind === 'simulation') {
    const r = await prisma.bulkRunRow.findUnique({ where: { id }, include: { run: true } });
    if (!r) throw new NotFoundError('Simulation row');
    await guard(r.run.projectId, await runProduct(r.run), user); await assertViewItem(ranOn(r.run), r.run.targetId, user); await assertViewRows(r.run, user);
    const out: any = r.output && typeof r.output === 'object' ? { ...(r.output as any) } : r.output;
    const why = out?._why; if (out) delete out._why;
    return { kind, id, at: r.run.startedAt, name: r.run.name, run: { id: r.run.id, name: r.run.name, targetType: r.run.targetType, targetId: r.run.targetId }, idx: r.idx, input: r.input, output: out, error: r.error, ms: r.ms, why };
  }
  throw new ValidationError('kind must be decision or simulation');
}

/** Two simulation runs side by side: totals, outcome and reason counts, latency, and rows whose answer changed. */
export async function compare(projectId: string, a: string, b: string, user: AuthUser) {
  const { ids, allows } = await scoped({ projectId }, user);
  const side = async (runId: string) => {
    const run = await prisma.bulkRun.findFirst({ where: { id: runId, projectId: { in: ids } } });
    if (!run) throw new NotFoundError('Simulation run');
    if (!allows(await runProduct(run))) throw new ForbiddenError('This run belongs to a product you cannot view');
    const res = await store.query(ids, { projectId, from: new Date(+run.createdAt - 1000).toISOString(), to: new Date(+(run.finishedAt || new Date()) + 60_000).toISOString(), include: { run: [run.id] }, limit: 1 });
    return { id: run.id, name: run.name, status: run.status, total: res.total, errors: res.errors, p50: res.p50, p95: res.p95, outcome: res.breakdown.outcome, reason: res.breakdown.reason, createdAt: run.createdAt };
  };
  // both runs are checked before anything is read
  for (const id of [a, b]) { const run = await prisma.bulkRun.findFirst({ where: { id, projectId: { in: ids } } }); if (run && !allows(await runProduct(run))) throw new ForbiddenError('This run belongs to a product you cannot view'); if (run) await assertViewItem(ranOn(run), run.targetId, user); }
  const [A, B] = [await side(a), await side(b)];
  const ev = (o: string, s: string) => outcomeOf(o, s);
  const diff = await prisma.$queryRawUnsafe<any[]>(`
    SELECT x.idx, ${ev('x.output', `x.status = 'ERROR'`)} AS a_outcome, ${reasonOf('x.output', `(x.output->'findings')`)} AS a_reason, x.id AS a_id,
      ${ev('y.output', `y.status = 'ERROR'`)} AS b_outcome, ${reasonOf('y.output', `(y.output->'findings')`)} AS b_reason, y.id AS b_id, x.input
    FROM bulk_run_rows x JOIN bulk_run_rows y ON y."runId" = $2 AND y.idx = x.idx
    WHERE x."runId" = $1`, a, b);
  const changed = diff.filter(d => d.a_outcome !== d.b_outcome || d.a_reason !== d.b_reason);
  const moves = new Map<string, number>();
  for (const d of changed) moves.set(`${d.a_outcome} → ${d.b_outcome}`, (moves.get(`${d.a_outcome} → ${d.b_outcome}`) || 0) + 1);
  return { a: A, b: B, matched: diff.length, changed: changed.length, moves: [...moves].sort((x, y) => y[1] - x[1]).map(([move, n]) => ({ move, n })),
    examples: changed.slice(0, 200).map(d => ({ idx: d.idx, a: { id: d.a_id, outcome: d.a_outcome, reason: d.a_reason }, b: { id: d.b_id, outcome: d.b_outcome, reason: d.b_reason } })) };
}

// ---------------------------------------------------------------- Loki shipper (only with XRULES_LOKI_URL)
let shipCursor = new Date(Date.now() - 5 * 60_000);
export async function shipToLoki() {
  if (!lokiUrl()) return { shipped: 0 };
  const to = new Date(Date.now() - 5_000);
  // $1 stays in the text so the parameter numbering holds; cast so Postgres knows its type
  const rows = await prisma.$queryRawUnsafe<any[]>(`WITH x AS (${eventsSql(true)}) SELECT x.* FROM x WHERE $1::text IS NULL ORDER BY x.at LIMIT 20000`, null, shipCursor, to);
  if (!rows.length) { shipCursor = to; return { shipped: 0 }; }
  const streams = new Map<string, { stream: Record<string, string>; values: [string, string][] }>();
  for (const r of rows) {
    const e = toEvent(r);
    const stream = { app: 'xrules', project: String(r.project), kind: e.kind, environment: e.environment, arm: e.arm };
    const k = JSON.stringify(stream);
    (streams.get(k) || streams.set(k, { stream, values: [] }).get(k)!).values.push([String(+new Date(e.at) * 1e6), JSON.stringify(e)]);
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (process.env.XRULES_LOKI_TENANT) headers['X-Scope-OrgID'] = process.env.XRULES_LOKI_TENANT;
  if (process.env.XRULES_LOKI_TOKEN) headers.Authorization = `Bearer ${process.env.XRULES_LOKI_TOKEN}`;
  const res = await fetch(`${lokiUrl()}/loki/api/v1/push`, { method: 'POST', headers, body: JSON.stringify({ streams: [...streams.values()] }), signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`Loki push ${res.status}`);
  shipCursor = rows.length >= 20000 ? new Date(rows[rows.length - 1].at) : to;
  return { shipped: rows.length };
}
let shipTimer: ReturnType<typeof setInterval> | null = null;
export function startLokiShipper() {
  if (shipTimer || !lokiUrl()) return;
  shipTimer = setInterval(() => { shipToLoki().catch(e => console.error('[explore] loki ship', e?.message || e)); }, 30_000);
  shipTimer.unref?.();
}
