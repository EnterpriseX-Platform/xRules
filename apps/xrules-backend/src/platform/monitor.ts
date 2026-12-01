// Monitoring: overview, API traffic, decisions, data health, alerts, /metrics.
// Aggregates straight from executions with Postgres percentile functions (indexes on
// operationId/targetType + createdAt). TimescaleDB continuous aggregates can replace these later.
import { prisma } from '../config/database.js';
import { projectScope } from './scope.js';
import type { AuthUser } from '../middleware/auth.js';
import { enqueue, registerHandler, outbox } from './queue.js';

const since = (h: number) => new Date(Date.now() - h * 3600_000);

export async function traffic(projectIdOrSlug: string, user: AuthUser, hours = 24) {
  const ids = await projectScope(projectIdOrSlug, user);   // one project or the whole tenant
  const ops = await prisma.$queryRawUnsafe<any[]>(`
    SELECT o.id, o.method, o.path, s.name AS spec, s."basePath", s.version, w.slug AS tenant,
      count(e.id)::int AS calls,
      count(e.id) FILTER (WHERE e.status <> 'SUCCESS')::int AS errors,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY e.duration) AS p50,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration) AS p95,
      percentile_cont(0.99) WITHIN GROUP (ORDER BY e.duration) AS p99
    FROM api_operations o JOIN api_specs s ON s.id = o."specId" JOIN workspaces w ON w.id = s."workspaceId"
    LEFT JOIN executions e ON e."operationId" = o.id AND e."createdAt" >= $2 AND e."targetType" = 'operation'
    WHERE s."projectId" = ANY($1) GROUP BY o.id, s.id, w.slug ORDER BY calls DESC`, ids, since(hours));
  const keys = await prisma.$queryRawUnsafe<any[]>(`
    SELECT k.id, k.name, k."systemName", k.prefix, count(e.id)::int AS calls, count(e.id) FILTER (WHERE e.status <> 'SUCCESS')::int AS errors
    FROM executions e JOIN api_keys k ON k.id = e."apiKeyId" JOIN api_operations o ON o.id = e."operationId" JOIN api_specs s ON s.id = o."specId"
    WHERE s."projectId" = ANY($1) AND e."createdAt" >= $2 AND e."targetType" = 'operation' GROUP BY k.id ORDER BY calls DESC`, ids, since(hours));
  const series = await prisma.$queryRawUnsafe<any[]>(`
    SELECT date_trunc('hour', e."createdAt") AS t, count(*)::int AS calls, count(*) FILTER (WHERE e.status <> 'SUCCESS')::int AS errors,
      percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration) AS p95
    FROM executions e JOIN api_operations o ON o.id = e."operationId" JOIN api_specs s ON s.id = o."specId"
    WHERE s."projectId" = ANY($1) AND e."createdAt" >= $2 AND e."targetType" = 'operation' GROUP BY 1 ORDER BY 1`, ids, since(hours));
  return { hours, operations: ops.map(n), keys, series: series.map(n) };
}
const n = (r: any) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : v === null ? null : typeof v === 'object' && v && 'toNumber' in (v as any) ? (v as any).toNumber() : v]));

export async function decisions(projectIdOrSlug: string, user: AuthUser, hours = 24 * 7) {
  const ids = await projectScope(projectIdOrSlug, user);   // one project or the whole tenant
  const byRule = await prisma.$queryRawUnsafe<any[]>(`
    SELECT f->>'ruleCode' AS code, f->>'severity' AS severity, count(*)::int AS n
    FROM executions e JOIN flows fl ON fl.id = e."flowId", jsonb_array_elements(COALESCE(e.findings, '[]'::jsonb)) f
    WHERE fl."projectId" = ANY($1) AND e."createdAt" >= $2 AND e."targetType" IS DISTINCT FROM 'challenger' AND e."targetType" IS DISTINCT FROM 'test'
    GROUP BY 1, 2 ORDER BY n DESC`, ids, since(hours));
  const totals = await prisma.$queryRawUnsafe<any[]>(`
    SELECT count(*)::int AS total,
      count(*) FILTER (WHERE e.status = 'FAILED' OR (e.output->>'passed') = 'false' OR (e.output->'body'->>'passed') = 'false')::int AS failed
    FROM executions e JOIN flows fl ON fl.id = e."flowId"
    WHERE fl."projectId" = ANY($1) AND e."createdAt" >= $2 AND e."targetType" IS DISTINCT FROM 'challenger' AND e."targetType" IS DISTINCT FROM 'test'`, ids, since(hours));
  // Every decision the project's flows and APIs answered counts (product decisions return no findings list).
  // one row per product the flows and APIs decided for (from the flow's topic or the Product decision step)
  const byProduct = await prisma.$queryRawUnsafe<any[]>(`
    SELECT COALESCE(t.product, t.name) AS product, count(*)::int AS n,
      count(*) FILTER (WHERE e.status = 'FAILED')::int AS failed,
      round(avg(e.duration))::int AS avg_ms
    FROM executions e JOIN flows fl ON fl.id = e."flowId"
      LEFT JOIN topics t ON t.id = COALESCE(fl."topicId", e.lineage->>'topicId')
    WHERE fl."projectId" = ANY($1) AND e."createdAt" >= $2 AND e."targetType" IS DISTINCT FROM 'challenger' AND e."targetType" IS DISTINCT FROM 'test'
    GROUP BY 1 ORDER BY n DESC LIMIT 30`, ids, since(hours));
  return { hours, totals: totals[0], byRule, byProduct };
}

export async function dataHealth(projectIdOrSlug: string, user: AuthUser) {
  const ids = await projectScope(projectIdOrSlug, user);   // one project or the whole tenant
  const sets = await prisma.dataset.findMany({ where: { projectId: { in: ids } } });
  const out = [];
  for (const d of sets) {
    const latest = await prisma.datasetSnapshot.findFirst({ where: { datasetId: d.id }, orderBy: { createdAt: 'desc' } });
    const active = d.activeSnapshotId ? await prisma.datasetSnapshot.findUnique({ where: { id: d.activeSnapshotId } }) : null;
    out.push({ id: d.id, slug: d.slug, name: (d as any).name, rows: d.rowCount, activeAt: active?.createdAt.toISOString() ?? null,
      ageHours: active ? Math.round((Date.now() - active.createdAt.getTime()) / 36e5) : null,
      lastStatus: latest?.status ?? null, lastAt: latest?.createdAt.toISOString() ?? null, rejectedRows: latest?.rejectedCount ?? 0,
      stale: !!latest && !!active && latest.id !== active.id && latest.status === 'REJECTED' });
  }
  const conns = (await prisma.connection.findMany({ where: { projectId: { in: ids } } })).map(c => ({ id: c.id, slug: c.slug, name: (c as any).name, type: c.type.toLowerCase(), lastTest: (c.meta as any)?.lastTest ?? null }));
  return { datasets: out, connections: conns };
}

export async function overview(projectIdOrSlug: string, user: AuthUser) {
  const ids = await projectScope(projectIdOrSlug, user);   // one project or the whole tenant
  const t = await traffic(projectIdOrSlug, user, 24);
  const y = await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int AS n FROM executions e JOIN api_operations o ON o.id = e."operationId" JOIN api_specs s ON s.id = o."specId" WHERE s."projectId" = ANY($1) AND e."createdAt" BETWEEN $2 AND $3`, ids, since(48), since(24));
  const dh = await dataHealth(projectIdOrSlug, user);
  const alerts = await prisma.alertEvent.findMany({ where: { status: 'FIRING', rule: { projectId: { in: ids } } }, include: { rule: true }, orderBy: { startedAt: 'desc' } });
  const bulk = await prisma.bulkRun.count({ where: { projectId: { in: ids }, status: { in: ['RUNNING', 'QUEUED'] } } });
  const calls = t.operations.reduce((a: number, o: any) => a + o.calls, 0);
  return {
    callsToday: calls, callsYesterday: y[0]?.n ?? 0,
    slowOrFailing: t.operations.filter((o: any) => o.calls && ((o.errors / o.calls) > 0.05 || (o.p95 ?? 0) > 3000)),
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

async function measure(rule: any): Promise<{ value: number; message: string; details?: any }> {
  if (String(rule.metric).startsWith('decision_')) return (await import('./decision-monitor.js')).measureDecision(rule);
  const p = rule.projectId; const w = new Date(Date.now() - rule.windowMin * 60_000);
  if (rule.metric === 'error_rate' || rule.metric === 'p95_ms') {
    const r = await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int AS n, count(*) FILTER (WHERE e.status <> 'SUCCESS')::int AS err, percentile_cont(0.95) WITHIN GROUP (ORDER BY e.duration) AS p95
      FROM executions e JOIN api_operations o ON o.id = e."operationId" JOIN api_specs s ON s.id = o."specId" WHERE s."projectId" = ANY($1) AND e."createdAt" >= $2`, p, w);
    const x = r[0]; if (!x.n) return { value: 0, message: 'No calls' };
    return rule.metric === 'error_rate' ? { value: x.err / x.n, message: `${x.err} errors in ${x.n} calls` } : { value: Number(x.p95), message: `p95 ${Math.round(Number(x.p95))} ms` };
  }
  if (rule.metric === 'dataset_age_h') {
    const sets = await prisma.dataset.findMany({ where: { projectId: p, activeSnapshotId: { not: null } } });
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
    const down = (await prisma.connection.findMany({ where: { projectId: p } })).filter(c => (c.meta as any)?.lastTest && !(c.meta as any).lastTest.ok);
    return { value: down.length, message: down.map(c => c.slug).join(', ') || 'all reachable' };
  }
  if (rule.metric === 'key_expiring') {
    const proj = await prisma.project.findUnique({ where: { id: p } });
    const ks = await prisma.apiKey.findMany({ where: { workspaceId: proj!.workspaceId, active: true, expiresAt: { not: null, lte: new Date(Date.now() + rule.threshold * 86400_000) } } });
    return { value: ks.length ? rule.threshold : 0, message: ks.map(k => `${k.name} expires ${k.expiresAt!.toISOString().slice(0, 10)}`).join(', ') || 'none' };
  }
  if (rule.metric === 'nightly_tests_failed') {
    const r = await prisma.testRun.findFirst({ where: { testSuite: { projectId: p } }, orderBy: { createdAt: 'desc' } });
    return { value: r?.status === 'FAILED' ? 1 : 0, message: r ? `last run ${r.passed}/${r.totalRows} passed` : 'never run' };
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
const noData = (m: { details?: any }) => { const d = m.details || {}; return [d.n, d.count, d.total, d.decisions, d.sample].some(x => x === 0); };
async function evaluateAll() {
  const D = await import('./decision-monitor.js');
  for (const rule of await prisma.alertRule.findMany({ where: { enabled: true } })) {
    let m: { value: number; message: string; details?: any };
    try { m = await measure(rule); } catch (e: any) { console.error('[alerts]', rule.id, e?.message); continue; }
    const firing = await prisma.alertEvent.findFirst({ where: { ruleId: rule.id, status: 'FIRING' } });
    const breach = m.value >= rule.threshold && m.value > 0;
    const decision = String(rule.metric).startsWith('decision_');
    if (breach && !firing) {
      await prisma.alertEvent.create({ data: { ruleId: rule.id, value: m.value, message: m.message, details: m.details ?? undefined } });
      if (decision) await D.notify(rule, 'firing', m);
      else for (const ch of (rule.channels as any[]) || []) if (ch.kind === 'webhook' && ch.url) await outbox('webhook', ch.url, { event: 'alert.firing', alert: rule.name, message: m.message, value: m.value });
    } else if (!breach && firing && noData(m)) {
      // no decisions in the window: say so instead of resolving the alert
      await prisma.alertEvent.update({ where: { id: firing.id }, data: { message: `Not enough data · ${firing.message}`.slice(0, 500) } }).catch(() => {});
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
