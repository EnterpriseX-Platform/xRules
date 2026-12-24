// Monitoring: overview, API traffic, decisions, data health, alerts, /metrics.
// Aggregates straight from executions with Postgres percentile functions (indexes on
// operationId/targetType + createdAt). TimescaleDB continuous aggregates can replace these later.
import { prisma } from '../config/database.js';
import { LIVE_SQL } from './decision-record.js';
import { projectScope } from './scope.js';
import { mayFollow, mayViewIds, onlySeen, projectsSeen, runEyes, SEEN_RUN } from '../services/view.js';
import type { Area } from '../services/access.service.js';
import type { AuthUser } from '../middleware/auth.js';
import { enqueue, registerHandler, outbox } from './queue.js';

const since = (h: number) => new Date(Date.now() - h * 3600_000);

/**
 * One row per call made over the REST API: to a published operation, and to a product by its id, a rule or a flow by its name.
 * $1 the projects, $2 from when. The items of one request (a list of inputs) share lineage.call and are one call: as long as its
 * slowest item, and an error when one of them is. A product in a published API belongs to the project of the API, as it is listed.
 * Bulk runs, tests, events, a flow's challenger and a scorecard inside a decision are no calls. Rows of before name no target: those
 * made with an API key were calls. made to currency: the priced calls to other systems (outside-calls.ts), empty for a call that counted none.
 */
const CALLS = `SELECT COALESCE(e.lineage->>'call', e.id) AS id, min(e."createdAt") AS at, max(e.duration) AS ms, bool_or(e.status::text <> 'SUCCESS') AS err,
    max(e."apiKeyId") AS key, max(o.id) AS op, max(CASE WHEN o.id IS NULL THEN COALESCE(e."targetType", CASE WHEN e."ruleId" IS NOT NULL THEN 'rule' ELSE 'decision_flow' END) END) AS kind,
    max(CASE WHEN o.id IS NULL THEN COALESCE(e."ruleId", e."flowId", e.lineage->>'topicId') END) AS target,
    ${['made', 'avoided', 'reused', 'cost', 'saved'].map(w => `sum(CASE WHEN jsonb_typeof(e.lineage->'calls'->'${w}') = 'number' THEN (e.lineage->'calls'->>'${w}')::numeric END)::float8 AS ${w}`).join(', ')}, max(e.lineage->'calls'->>'currency') AS currency
  FROM executions e LEFT JOIN api_operations o ON o.id = e."operationId" LEFT JOIN api_specs s ON s.id = o."specId"
    LEFT JOIN rules r ON r.id = e."ruleId" LEFT JOIN flows f ON f.id = e."flowId"
  WHERE (e."targetType" IN ('operation', 'topic', 'rule', 'decision_flow') OR (e."targetType" IS NULL AND e."apiKeyId" IS NOT NULL)) AND e."createdAt" >= $2
    AND COALESCE(s."projectId", r."projectId", f."projectId", e."projectId") = ANY($1)
  GROUP BY 1`;
const TIMES = `percentile_cont(0.5) WITHIN GROUP (ORDER BY c.ms) AS p50, percentile_cont(0.95) WITHIN GROUP (ORDER BY c.ms) AS p95, percentile_cont(0.99) WITHIN GROUP (ORDER BY c.ms) AS p99`;

/** Calls are watched by the people of the APIs, of the products and by those who release. */
const WATCHERS: Area[] = ['integration', 'products', 'release'];
export async function traffic(projectIdOrSlug: string, user: AuthUser, hours = 24) {
  const ids = await projectsSeen(await projectScope(projectIdOrSlug, user), user, WATCHERS);   // one project or the whole tenant
  const ops = await prisma.$queryRawUnsafe<any[]>(`WITH c AS (${CALLS})
    SELECT o.id, o.method, o.path, s.name AS spec, s."basePath", s.version, w.slug AS tenant,
      count(c.id)::int AS calls, count(c.id) FILTER (WHERE c.err)::int AS errors, ${TIMES}
    FROM api_operations o JOIN api_specs s ON s.id = o."specId" JOIN workspaces w ON w.id = s."workspaceId" LEFT JOIN c ON c.op = o.id
    WHERE s."projectId" = ANY($1) GROUP BY o.id, s.id, w.slug ORDER BY calls DESC`, ids, since(hours));
  // called without a published API: by the id of the product, the name of the rule or the flow
  const direct = await prisma.$queryRawUnsafe<any[]>(`WITH c AS (${CALLS})
    SELECT c.kind, c.target AS id, COALESCE(t.name, r.name, f.name) AS name, COALESCE(t."projectId", r."projectId", f."projectId") AS "projectId",
      count(*)::int AS calls, count(*) FILTER (WHERE c.err)::int AS errors, ${TIMES}
    FROM c LEFT JOIN topics t ON c.kind = 'topic' AND t.id = c.target LEFT JOIN rules r ON c.kind = 'rule' AND r.id = c.target LEFT JOIN flows f ON c.kind = 'decision_flow' AND f.id = c.target
    WHERE c.op IS NULL GROUP BY 1, 2, 3, 4 ORDER BY calls DESC LIMIT 200`, ids, since(hours));
  // by name: what the person may view, and everything where they look after the integrations
  const hub = new Set(await projectsSeen(ids, user, ['integration'])); const kinds = { topic: 'topic', rule: 'rule', decision_flow: 'flow' } as const;
  const may = new Map(await Promise.all(Object.entries(kinds).map(async ([k, kind]) => [k, await mayViewIds(kind, direct.filter(d => d.kind === k && !hub.has(d.projectId)).map(d => d.id), user)] as const)));
  const shown = direct.filter(d => hub.has(d.projectId) || may.get(d.kind)?.(d.id));
  const keys = await prisma.$queryRawUnsafe<any[]>(`WITH c AS (${CALLS})
    SELECT k.id, k.name, k."systemName", k.prefix, count(*)::int AS calls, count(*) FILTER (WHERE c.err)::int AS errors
    FROM c JOIN api_keys k ON k.id = c.key GROUP BY k.id ORDER BY calls DESC`, ids, since(hours));
  const series = await prisma.$queryRawUnsafe<any[]>(`WITH c AS (${CALLS})
    SELECT date_trunc('hour', c.at) AS t, count(*)::int AS calls, count(*) FILTER (WHERE c.err)::int AS errors,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY c.ms) AS p95
    FROM c GROUP BY 1 ORDER BY 1`, ids, since(hours));
  // what the calls to other systems cost and what was left out; the money of two currencies is never added up
  const priced = (await prisma.$queryRawUnsafe<any[]>(`WITH c AS (${CALLS})
    SELECT c.op, CASE WHEN c.op IS NULL THEN c.kind END AS kind, CASE WHEN c.op IS NULL THEN c.target END AS target, COALESCE(c.currency, '') AS currency, count(*)::int AS calls,
      COALESCE(sum(c.made), 0)::float8 AS made, COALESCE(sum(c.avoided), 0)::float8 AS avoided, COALESCE(sum(c.reused), 0)::float8 AS reused, COALESCE(sum(c.cost), 0)::float8 AS cost, COALESCE(sum(c.saved), 0)::float8 AS saved
    FROM c WHERE COALESCE(c.made, 0) + COALESCE(c.avoided, 0) > 0 GROUP BY 1, 2, 3, 4 ORDER BY cost DESC, saved DESC`, ids, since(hours))).map(n);
  const opOf = new Map(ops.map(o => [o.id, o])); const directOf = new Map(shown.map(d => [`${d.kind}:${d.id}`, d])); const outside: any[] = [];
  for (const { op, kind, target, ...x } of priced as any[]) {
    const o = op && opOf.get(op); const d = op ? null : directOf.get(`${kind}:${target}`);
    if (o) outside.push({ ...x, id: o.id, kind: 'operation', method: o.method, path: o.path, spec: o.spec, basePath: o.basePath, version: o.version, tenant: o.tenant });
    else if (d) outside.push({ ...x, id: d.id, kind, name: d.name, projectId: d.projectId });
  }
  return { hours, operations: ops.map(n), direct: shown.map(n), keys, series: series.map(n), outside };
}
const n = (r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : v === null ? null : typeof v === 'object' && v && 'toNumber' in (v as any) ? (v as any).toNumber() : v]));

/** The product a run decided for, and the runs this person sees ($3 and $4: runEyes, services/view.ts). */
const ABOUT = `COALESCE(e.lineage->>'topicId', fl."topicId")`, SEEN = SEEN_RUN(`COALESCE(e."ruleId", e."flowId")`, ABOUT, '$3', '$4');
export async function decisions(projectIdOrSlug: string, user: AuthUser, hours = 24 * 7) {
  const ids = await projectScope(projectIdOrSlug, user);   // one project or the whole tenant
  const { hidden, products } = await runEyes(ids, user);
  const byRule = await prisma.$queryRawUnsafe<any[]>(`
    SELECT f->>'ruleCode' AS code, f->>'severity' AS severity, count(*)::int AS n
    FROM executions e LEFT JOIN flows fl ON fl.id = e."flowId", jsonb_array_elements(COALESCE(e.findings, '[]'::jsonb)) f
    WHERE COALESCE(fl."projectId", e."projectId") = ANY($1) AND e."createdAt" >= $2 AND e."targetType" IS DISTINCT FROM 'challenger' AND ${SEEN} AND ${LIVE_SQL}
    GROUP BY 1, 2 ORDER BY n DESC`, ids, since(hours), hidden, products);
  const totals = await prisma.$queryRawUnsafe<any[]>(`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE e.status = 'FAILED' OR (e.output->>'passed') = 'false' OR (e.output->'body'->>'passed') = 'false')::int AS failed
    FROM executions e LEFT JOIN flows fl ON fl.id = e."flowId"
    WHERE COALESCE(fl."projectId", e."projectId") = ANY($1) AND e."createdAt" >= $2 AND e."targetType" IS DISTINCT FROM 'challenger' AND ${SEEN} AND ${LIVE_SQL}`, ids, since(hours), hidden, products);
  // Every decision the project's products, flows and APIs answered counts (product decisions return no findings list).
  // one row per product the flows and APIs decided for (from the flow's topic or the Product decision step)
  const byProduct = await prisma.$queryRawUnsafe<any[]>(`
    SELECT COALESCE(t.product, t.name) AS product, count(*)::int AS n,
      count(*) FILTER (WHERE e.status = 'FAILED')::int AS failed,
      round(avg(e.duration))::int AS avg_ms
    FROM executions e LEFT JOIN flows fl ON fl.id = e."flowId"
      LEFT JOIN topics t ON t.id = ${ABOUT}
    WHERE COALESCE(fl."projectId", e."projectId") = ANY($1) AND e."createdAt" >= $2 AND e."targetType" IS DISTINCT FROM 'challenger' AND ${SEEN} AND ${LIVE_SQL}
    GROUP BY 1 ORDER BY n DESC LIMIT 30`, ids, since(hours), hidden, products);
  return { hours, totals: totals[0], byRule, byProduct };
}

export async function dataHealth(projectIdOrSlug: string, user: AuthUser) {
  const ids = await projectScope(projectIdOrSlug, user);   // one project or the whole tenant
  const sets = await onlySeen('dataset', await prisma.dataset.findMany({ where: { projectId: { in: ids } } }), user);
  const out = [];
  for (const d of sets) {
    const latest = await prisma.datasetSnapshot.findFirst({ where: { datasetId: d.id }, orderBy: { createdAt: 'desc' } });
    const active = d.activeSnapshotId ? await prisma.datasetSnapshot.findUnique({ where: { id: d.activeSnapshotId } }) : null;
    out.push({ id: d.id, slug: d.slug, name: (d as any).name, rows: d.rowCount, activeAt: active?.createdAt.toISOString() ?? null,
      ageHours: active ? Math.round((Date.now() - active.createdAt.getTime()) / 36e5) : null,
      lastStatus: latest?.status ?? null, lastAt: latest?.createdAt.toISOString() ?? null, rejectedRows: latest?.rejectedCount ?? 0,
      stale: !!latest && !!active && latest.id !== active.id && latest.status === 'REJECTED' });
  }
  const conns = (await onlySeen('connection', await prisma.connection.findMany({ where: { projectId: { in: ids } } }), user)).map(c => ({ id: c.id, slug: c.slug, name: (c as any).name, type: c.type.toLowerCase(), lastTest: (c.meta as any)?.lastTest ?? null }));
  return { datasets: out, connections: conns };
}

/**
 * Alerts of these projects this person sees. The built-in ones name connections, data sets and API keys and are looked after in the
 * integration hub; one about decisions is also for whoever follows its product. Who works on integration sees all of them.
 */
export async function alertsSeen(hubId: string, projectIds: string[], user: AuthUser) {
  const topics = await prisma.topic.findMany({ where: { deletedAt: null, projectId: { in: projectIds } }, select: { id: true, projectId: true, name: true, product: true }, orderBy: { name: 'asc' } });
  const hub = (await projectsSeen([hubId], user, ['integration'])).length > 0; const may = hub ? () => true : await mayFollow(topics, user);
  const seen = topics.filter(t => may(t.id)).map(t => ({ id: t.id, name: t.name, product: t.product })); const about = { target: { in: seen.map(t => t.id) } };
  return { topics: seen, where: { projectId: hubId, OR: hub ? [{ NOT: { metric: { startsWith: 'decision_' } } }, about] : [about] } };
}

export async function overview(projectIdOrSlug: string, user: AuthUser) {
  const ids = await projectScope(projectIdOrSlug, user);   // one project or the whole tenant
  const t = await traffic(projectIdOrSlug, user, 24);
  const y = await prisma.$queryRawUnsafe<any[]>(`WITH c AS (${CALLS}) SELECT count(*)::int AS n FROM c WHERE c.at < $3`, await projectsSeen(ids, user, WATCHERS), since(48), since(24));
  const dh = await dataHealth(projectIdOrSlug, user);
  const hubs = await projectsSeen(ids, user, ['integration']); let mine = {};
  if (hubs.length < ids.length) {                                              // elsewhere: the alerts about a product they follow
    const topics = await prisma.topic.findMany({ where: { projectId: { in: ids } }, select: { id: true, projectId: true } }); const may = await mayFollow(topics, user);
    mine = { OR: [{ projectId: { in: hubs } }, { target: { in: topics.map(t => t.id).filter(may) } }] };
  }
  const alerts = await prisma.alertEvent.findMany({ where: { status: 'FIRING', rule: { projectId: { in: ids }, ...mine } }, include: { rule: true }, orderBy: { startedAt: 'desc' } });
  const bulk = await prisma.bulkRun.count({ where: { projectId: { in: ids }, status: { in: ['RUNNING', 'QUEUED'] } } });
  // the day in one number: the bars of API traffic add up to the same
  const calls = t.series.reduce((a: number, x: any) => a + x.calls, 0);
  return {
    callsToday: calls, callsYesterday: y[0]?.n ?? 0,
    slowOrFailing: [...t.operations, ...t.direct].filter((o: any) => o.calls && ((o.errors / o.calls) > 0.05 || (o.p95 ?? 0) > 3000)),
    staleData: dh.datasets.filter(d => d.stale || (d.ageHours ?? 0) > 36),
    connectionsDown: dh.connections.filter(c => c.lastTest && !c.lastTest.ok),
    alerts: alerts.map(a => ({ id: a.id, rule: a.rule.name, message: a.message, startedAt: a.startedAt.toISOString(), href: (a as any).details?.href ?? null })),
    bulkRunning: bulk,
  };
}

// ---------------------------------------------------------------- alerts
export const DEFAULT_ALERTS = [
  { name: 'API error rate above 5%', metric: 'error_rate', threshold: 0.05, windowMin: 5 },
  { name: 'API p95 response time above 3 s', metric: 'p95_ms', threshold: 3000, windowMin: 5 },
  { name: 'Reference data older than 36 h or sync failed', metric: 'dataset_age_h', threshold: 36, windowMin: 60 },
  { name: 'Connection unreachable', metric: 'connection_down', threshold: 1, windowMin: 5 },
  { name: 'API key expires within 14 days', metric: 'key_expiring', threshold: 14, windowMin: 1440 },
  { name: 'Nightly tests failed', metric: 'nightly_tests_failed', threshold: 1, windowMin: 1440 },
];

async function measure(rule: any): Promise<{ value: number; message: string; details?: any; noData?: boolean }> {
  if (String(rule.metric).startsWith('decision_')) return (await import('./decision-monitor.js')).measureDecision(rule);
  const p = rule.projectId; const w = new Date(Date.now() - rule.windowMin * 60_000);
  // the conditions of an organization live in its hub and watch every project; one kept in a project of its own watches that one
  const own = await prisma.project.findUnique({ where: { id: p }, select: { kind: true, workspaceId: true } });
  const ids = own?.kind === 'INTEGRATION' ? (await prisma.project.findMany({ where: { workspaceId: own.workspaceId, deletedAt: null }, select: { id: true } })).map(x => x.id) : [p];
  if (rule.metric === 'error_rate' || rule.metric === 'p95_ms') {
    const r = await prisma.$queryRawUnsafe<any[]>(`WITH c AS (${CALLS}) SELECT count(*)::int AS n, count(*) FILTER (WHERE c.err)::int AS err, percentile_cont(0.95) WITHIN GROUP (ORDER BY c.ms) AS p95 FROM c`, ids, w);
    const x = r[0]; if (!x.n) return { value: 0, message: 'No calls' };
    return rule.metric === 'error_rate' ? { value: x.err / x.n, message: `${x.err} errors in ${x.n} calls` } : { value: Number(x.p95), message: `p95 ${Math.round(Number(x.p95))} ms` };
  }
  if (rule.metric === 'dataset_age_h') {
    const sets = await prisma.dataset.findMany({ where: { projectId: { in: ids }, activeSnapshotId: { not: null } } });
    let worst = 0, name = '';
    for (const d of sets) {
      const s = await prisma.datasetSnapshot.findUnique({ where: { id: d.activeSnapshotId! } });
      const last = await prisma.datasetSnapshot.findFirst({ where: { datasetId: d.id }, orderBy: { createdAt: 'desc' } });
      const age = s ? (Date.now() - s.createdAt.getTime()) / 36e5 : 0;
      const v = last?.status === 'REJECTED' ? Math.max(age, rule.threshold + 1) : age;
      if (v > worst) { worst = v; name = d.slug; }
    }
    return { value: worst, message: `${name} is ${Math.round(worst)} h old` };
  }
  if (rule.metric === 'connection_down') {
    const down = (await prisma.connection.findMany({ where: { projectId: { in: ids } } })).filter(c => (c.meta as any)?.lastTest && !(c.meta as any).lastTest.ok);
    return { value: down.length, message: down.map(c => c.slug).join(', ') || 'all reachable' };
  }
  if (rule.metric === 'key_expiring') {
    const proj = await prisma.project.findUnique({ where: { id: p } });
    const ks = await prisma.apiKey.findMany({ where: { workspaceId: proj!.workspaceId, active: true, expiresAt: { not: null, lte: new Date(Date.now() + rule.threshold * 86400_000) } } });
    return { value: ks.length ? rule.threshold : 0, message: ks.map(k => `${k.name} expires ${k.expiresAt!.toISOString().slice(0, 10)}`).join(', ') || 'none' };
  }
  if (rule.metric === 'nightly_tests_failed') {
    // the last finished run of each suite: one that passes does not hide another that failed
    const runs = await prisma.testRun.findMany({ where: { status: { in: ['SUCCESS', 'FAILED'] }, testSuite: { projectId: { in: ids } } }, orderBy: { createdAt: 'desc' }, distinct: ['testSuiteId'], include: { testSuite: { select: { name: true } } } });
    const bad = runs.filter(r => r.status === 'FAILED');
    return { value: bad.length ? 1 : 0, message: bad.length ? bad.map(r => `${r.testSuite.name}: ${r.passed}/${r.totalRows} passed`).join(', ').slice(0, 500) : runs.length ? 'last runs passed' : 'never run' };
  }
  return { value: 0, message: 'unknown metric' };
}

registerHandler('alerts.evaluate', async () => {
  // one evaluation at a time across replicas: a short lease row taken in one statement (no session lock, no long transaction)
  // 60 s: a pod killed by a rollout mid-run leaves the lease behind; a long lease skipped every scheduled run until it ran out
  const until = new Date(Date.now() + 60_000).toISOString();
  const got = await prisma.$queryRawUnsafe<any[]>(`INSERT INTO system_settings (key, value, "updatedAt") VALUES ('alerts-evaluate-lease', jsonb_build_object('until', $1::text), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedAt" = now()
    WHERE (system_settings.value->>'until')::timestamptz < now() RETURNING key`, until);
  if (!got.length) return;
  try { await evaluateAll(); }
  finally { await prisma.$executeRawUnsafe(`UPDATE system_settings SET value = jsonb_build_object('until', now()::text) WHERE key = 'alerts-evaluate-lease'`); }
});
/** A measurement over a window with nothing in it cannot clear an alert. */
const noData = (m: { details?: any; noData?: boolean }) => { const d = m.details || {}; return !!m.noData || [d.n, d.count, d.total, d.decisions, d.sample].some(x => x === 0); };
export async function evaluateAll() {
  const D = await import('./decision-monitor.js');
  for (const rule of await prisma.alertRule.findMany({ where: { enabled: true } })) {
    let m: { value: number; message: string; details?: any; noData?: boolean };
    try { m = await measure(rule); } catch (e: any) { console.error('[alerts]', rule.id, e?.message); continue; }
    const firing = await prisma.alertEvent.findFirst({ where: { ruleId: rule.id, status: 'FIRING' } });
    const breach = m.value >= rule.threshold && m.value > 0;
    const decision = String(rule.metric).startsWith('decision_');
    // what was measured last stays on the rule, so a quiet alert says why it is quiet; in one statement, so an edit made meanwhile is kept
    if (decision && m.message !== (rule.config as any)?.last) await prisma.$executeRawUnsafe(`UPDATE alert_rules SET config = (CASE WHEN jsonb_typeof(config) = 'object' THEN config ELSE '{}'::jsonb END) || jsonb_build_object('last', $2::text) WHERE id = $1`, rule.id, m.message).catch(() => {});
    if (breach && !firing) {
      await prisma.alertEvent.create({ data: { ruleId: rule.id, value: m.value, message: m.message, details: m.details ?? undefined } });
      if (decision) await D.notify(rule, 'firing', m);
      else for (const ch of (rule.channels as any[]) || []) if (ch.kind === 'webhook' && ch.url) await outbox('webhook', ch.url, { event: 'alert.firing', alert: rule.name, message: m.message, value: m.value });
    } else if (!breach && firing && noData(m)) {
      // no decisions in the window: say so instead of resolving the alert
      if (!firing.message.startsWith('Not enough data')) await prisma.alertEvent.update({ where: { id: firing.id }, data: { message: `Not enough data · ${firing.message}`.slice(0, 500) } }).catch(() => {});
    } else if (!breach && firing) {
      await prisma.alertEvent.update({ where: { id: firing.id }, data: { status: 'RESOLVED', resolvedAt: new Date() } });
      if (decision) await D.notify(rule, 'resolved', m);
      else for (const ch of (rule.channels as any[]) || []) if (ch.kind === 'webhook' && ch.url) await outbox('webhook', ch.url, { event: 'alert.resolved', alert: rule.name });
    } else if (breach && firing) {
      // keep the latest value and window on the open alert so its link shows the decisions behind it now
      await prisma.alertEvent.update({ where: { id: firing.id }, data: { value: m.value, message: m.message, details: m.details ?? undefined } });
    }
  }
}
export async function scheduleAlerts(now = new Date()) {
  // decision rollups first (every minute), so decision alerts read fresh counts
  const { scheduleRollup } = await import('./decision-monitor.js'); await scheduleRollup(now);
  await enqueue('alerts.evaluate', {}, { dedupeKey: `alerts:${now.toISOString().slice(0, 16)}` });
}
export async function ensureDefaultAlerts(projectId: string) {
  if (await prisma.alertRule.count({ where: { projectId } })) return;
  await prisma.alertRule.createMany({ data: DEFAULT_ALERTS.map(a => ({ ...a, projectId })) });
}

// ---------------------------------------------------------------- Prometheus text
export async function metricsText() {
  const lines: string[] = [];
  const q = await prisma.queueJob.groupBy({ by: ['queue', 'status'], _count: true });
  lines.push('# TYPE xrules_queue_jobs gauge');
  for (const r of q) lines.push(`xrules_queue_jobs{queue="${r.queue}",status="${r.status}"} ${r._count}`);
  const e = await prisma.$queryRawUnsafe<any[]>(`SELECT COALESCE("targetType",'rule') AS t, status, count(*)::int AS n, COALESCE(avg(duration),0) AS avg FROM executions WHERE "createdAt" >= now() - interval '5 minutes' GROUP BY 1, 2`);
  lines.push('# TYPE xrules_executions_5m gauge');
  for (const r of e) lines.push(`xrules_executions_5m{target="${r.t}",status="${r.status}"} ${r.n}`);
  const a = await prisma.alertEvent.count({ where: { status: 'FIRING' } });
  lines.push('# TYPE xrules_alerts_firing gauge', `xrules_alerts_firing ${a}`);
  return lines.join('\n') + '\n';
}
