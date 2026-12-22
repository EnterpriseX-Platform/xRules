// Event triggers: a TRIGGER flow whose start step is { type: 'kafka' } consumes a Kafka-compatible topic
// (Kafka, Redpanda, MSK, Event Hubs Kafka endpoint) and runs the flow for each event.
//
//   start step data = { type: 'kafka', connection: <KAFKA connection id or slug>, topic, groupId,
//                       idPath?: 'eventId', mapping?: { field: 'path.in.event' }, outputTopic?, dlqTopic?,
//                       retry?: { maxAttempts, backoffMs }, enabled? }
//   KAFKA connection config (stored encrypted, never returned) = { brokers: 'h1:9092,h2:9092', clientId?, ssl?,
//                       sasl?: { mechanism: 'plain'|'scram-sha-256'|'scram-sha-512', username, password } }
//
// Delivery is at least once: the offset is committed only after the result (or the DLQ record) is written.
// Idempotency: each event id is recorded once per flow (queue_jobs.dedupeKey `evt:{flowId}:{eventId}`, kept 7 days);
// a redelivered event that already finished is skipped and counted as a duplicate.
// Every API copy runs consumers in the same group, so Kafka spreads partitions across copies.
import { safeSockets } from '../utils/safe-fetch.js';
import crypto from 'node:crypto';
import { Kafka, logLevel, type Consumer, type Producer, type Admin, type SASLOptions } from 'kafkajs';
import { prisma } from '../config/database.js';
import { resolved } from '../services/connections.service.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { runArtifact } from './runner.js';
import { triggerConfig } from './triggers.js';

export interface EventConfig {
  type: 'kafka'; connection: string; topic: string; groupId?: string; idPath?: string;
  mapping?: Record<string, string>; outputTopic?: string; dlqTopic?: string;
  retry?: { maxAttempts?: number; backoffMs?: number }; enabled?: boolean;
}

const readPath = (o: any, p?: string) => !p ? undefined : String(p).replace(/^\$\.?/, '').split('.').filter(Boolean).reduce((a, k) => a == null ? undefined : a[k], o);

/** The flow input from an event: the mapped fields, or the whole event when nothing is mapped. */
export function mapEvent(event: any, mapping?: Record<string, string>) {
  if (!mapping || !Object.keys(mapping).length) return event;
  const out: any = {};
  for (const [field, path] of Object.entries(mapping)) {
    const v = readPath(event, path);
    const keys = field.split('.'); let t = out;
    keys.slice(0, -1).forEach(k => { t = t[k] ??= {}; });
    t[keys[keys.length - 1]] = v;
  }
  return out;
}

export function eventId(event: any, cfg: Pick<EventConfig, 'idPath'>, msg: { key?: Buffer | null; topic: string; partition: number; offset: string }) {
  const v = readPath(event, cfg.idPath || 'eventId');
  if (v != null && v !== '') return String(v);
  if (msg.key?.length) return msg.key.toString();
  return `${msg.topic}:${msg.partition}:${msg.offset}`;
}

export const groupOf = (flow: { id: string; slug: string }, cfg: EventConfig) => cfg.groupId || `xrules-${flow.slug}`;

/** A kafkajs client from a KAFKA connection's settings for this environment (UAT settings when there are none for it). */
export function kafkaFrom(conf: any) {
  const brokers = String(conf.brokers || '').split(/[,\s]+/).filter(Boolean);
  if (!brokers.length) throw new ValidationError('The Kafka connection has no brokers');
  const user = conf.username || conf.sasl?.username;
  const sasl = user ? ({ mechanism: String(conf.saslMechanism || conf.sasl?.mechanism || 'plain').toLowerCase(), username: user, password: conf.password || conf.sasl?.password || '' } as SASLOptions) : undefined;
  return new Kafka({ clientId: conf.clientId || 'xrules', brokers, ssl: conf.ssl === true || conf.ssl === 'true', sasl, logLevel: logLevel.NOTHING, connectionTimeout: 5000, requestTimeout: 15000, socketFactory: safeSockets as any });
}

/** A KAFKA connection of this project, by id or slug, or by id one of the organization's shared hub (platform/scope.ts integrationProject). */
const kafkaOf = (projectId: string, ref: string) => ({ type: 'KAFKA' as const, OR: [{ projectId, id: ref }, { projectId, slug: ref }, { id: ref, project: { kind: 'INTEGRATION' as const, workspace: { projects: { some: { id: projectId } } } } }] });
async function clusterOf(projectId: string, ref: string) {
  if (!ref) throw new ValidationError('Pick a Kafka connection first');
  const c = await prisma.connection.findFirst({ where: kafkaOf(projectId, ref) });
  if (!c) throw new NotFoundError(`Kafka connection '${ref}'`);
  let rc; try { rc = resolved(c); } catch { rc = resolved(c, 'UAT'); }
  return { kafka: kafkaFrom(rc.cfg), conn: c };
}

/** Connection test: brokers answer and topics can be listed. */
export async function kafkaProbe(cfg: any) {
  const admin = kafkaFrom(cfg).admin();
  try { await admin.connect(); const topics = await admin.listTopics(); const cl = await admin.describeCluster(); return { brokers: cl.brokers.length, topics: topics.filter(t => !t.startsWith('_')).length }; }
  finally { await admin.disconnect().catch(() => {}); }
}

// ---------------------------------------------------------------- per-pod counters (since this pod started)
const counters = new Map<string, { processed: number; failed: number; duplicates: number; retries: number; startedAt: string; error?: string | null }>();
const ctr = (flowId: string) => { let c = counters.get(flowId); if (!c) counters.set(flowId, c = { processed: 0, failed: 0, duplicates: 0, retries: 0, startedAt: new Date().toISOString() }); return c; };

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Run one event through the flow: idempotent by event id, retried, written to the output topic or the DLQ. */
export async function handleEvent(flow: { id: string; slug: string; projectId: string }, cfg: EventConfig, producer: Pick<Producer, 'send'>,
  msg: { topic: string; partition: number; offset: string; key?: Buffer | null; value: Buffer | null }) {
  const c = ctr(flow.id);
  let event: any; let parseError: string | null = null;
  try { event = JSON.parse(msg.value?.toString() || 'null'); } catch (e: any) { parseError = `Not JSON: ${e.message}`; event = { raw: msg.value?.toString() }; }
  const id = eventId(event, cfg, msg);
  const dedupeKey = `evt:${flow.id}:${id}`;
  const seen = await prisma.queueJob.findUnique({ where: { dedupeKey } });
  if (seen?.status === 'DONE') { c.duplicates++; return { duplicate: true, id }; }
  if (!seen) await prisma.queueJob.create({ data: { queue: 'event.done', status: 'RUNNING', dedupeKey, payload: { flowId: flow.id, eventId: id } } }).catch(() => {});

  const max = Math.max(1, Math.min(10, Number(cfg.retry?.maxAttempts ?? 3)));
  const backoff = Math.max(0, Math.min(60_000, Number(cfg.retry?.backoffMs ?? 500)));
  const t0 = Date.now(); let attempt = 0; let r: any = null; let error: string | null = parseError;
  while (!parseError && attempt < max) {
    attempt++;
    r = await runArtifact(flow.projectId, flow.id, { trigger: { reason: 'event', topic: msg.topic, partition: msg.partition, offset: msg.offset, eventId: id, at: new Date().toISOString() }, body: mapEvent(event, cfg.mapping), headers: {}, params: {}, query: {} }, { record: { targetType: 'event', requestId: `evt-${id}`.slice(0, 120) } })
      .catch((e: any) => ({ error: e?.message || String(e) }));
    error = r.error || null;
    if (!error) break;
    if (attempt < max) { c.retries++; await sleep(backoff * 2 ** (attempt - 1)); }
  }
  const ms = Date.now() - t0;
  const key = id;
  if (!error) {
    const out = r.output?.decision ?? r.output;
    if (cfg.outputTopic) await producer.send({ topic: cfg.outputTopic, messages: [{ key, value: JSON.stringify({ eventId: id, flow: flow.slug, flowVersion: r.version, decision: out, executionId: r.executionId, ms, attempts: attempt, decidedAt: new Date().toISOString() }), headers: { 'xr-event-id': id } }] });
    c.processed++;
  } else {
    if (cfg.dlqTopic) await producer.send({ topic: cfg.dlqTopic, messages: [{ key, value: JSON.stringify({ eventId: id, flow: flow.slug, error, attempts: attempt, source: { topic: msg.topic, partition: msg.partition, offset: msg.offset }, event, failedAt: new Date().toISOString() }), headers: { 'xr-event-id': id } }] });
    c.failed++;
  }
  const outcome = !error ? String((r.output?.decision ?? r.output)?.action ?? (r.output?.decision ?? r.output)?.outcome ?? 'ok') : 'dlq';
  await prisma.queueJob.update({ where: { dedupeKey }, data: { status: 'DONE', doneAt: new Date(), attempts: attempt, lastError: error, payload: { flowId: flow.id, eventId: id, ok: !error, ms, outcome, executionId: r?.executionId ?? null, partition: msg.partition, offset: msg.offset } } });
  return { duplicate: false, id, ok: !error, ms, attempts: attempt };
}

// ---------------------------------------------------------------- consumer manager
type Running = { hash: string; consumer: Consumer; producer: Producer };
const running = new Map<string, Running>();

async function eventFlows() {
  const flows = await prisma.flow.findMany({ where: { kind: 'TRIGGER', status: 'PUBLISHED' } });
  const out: { flow: any; cfg: EventConfig }[] = [];
  for (const f of flows) {
    const v = await prisma.flowVersion.findFirst({ where: { flowId: f.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });
    const cfg = triggerConfig({ ...f, graph: v?.graph ?? f.graph }) as any as EventConfig;   // the approved version, never the draft
    if (cfg.type === 'kafka' && cfg.topic && cfg.connection && cfg.enabled !== false) out.push({ flow: f, cfg });
  }
  return out;
}

async function start(flow: any, cfg: EventConfig, hash: string) {
  const { kafka } = await clusterOf(flow.projectId, cfg.connection);
  const admin = kafka.admin(); await admin.connect();
  await admin.createTopics({ topics: [cfg.topic, cfg.outputTopic, cfg.dlqTopic].filter(Boolean).map(t => ({ topic: t!, numPartitions: 3 })) }).catch(() => {});
  await admin.disconnect();
  const producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 }); await producer.connect();
  const consumer = kafka.consumer({ groupId: groupOf(flow, cfg), sessionTimeout: 30_000 }); await consumer.connect();
  // a new group starts at the earliest offset: nothing sent before the first start is lost (at least once)
  await consumer.subscribe({ topic: cfg.topic, fromBeginning: true });
  const c = ctr(flow.id); c.error = null;
  await consumer.run({ partitionsConsumedConcurrently: 3, eachMessage: async ({ topic, partition, message }) => {
    await handleEvent(flow, cfg, producer, { topic, partition, offset: message.offset, key: message.key, value: message.value });
  } });
  running.set(flow.id, { hash, consumer, producer });
}

async function stop(flowId: string) {
  const r = running.get(flowId); if (!r) return;
  running.delete(flowId);
  await r.consumer.disconnect().catch(() => {}); await r.producer.disconnect().catch(() => {});
}

async function reconcile() {
  const want = await eventFlows();
  const ids = new Set(want.map(w => w.flow.id));
  for (const id of [...running.keys()]) if (!ids.has(id)) await stop(id);
  for (const { flow, cfg } of want) {
    const conn = await prisma.connection.findFirst({ where: kafkaOf(flow.projectId, cfg.connection), select: { updatedAt: true } });
    const hash = crypto.createHash('sha1').update(JSON.stringify([cfg, flow.version, conn?.updatedAt])).digest('hex');
    if (running.get(flow.id)?.hash === hash) continue;
    await stop(flow.id);
    try { await start(flow, cfg, hash); } catch (e: any) { ctr(flow.id).error = e?.message || String(e); }
  }
}

export function startEventConsumers() {
  if (process.env.XRULES_EVENTS === 'off') return;
  const tick = () => reconcile().catch(() => {});
  setTimeout(tick, 5000); setInterval(tick, 20_000);
}

// ---------------------------------------------------------------- Studio: stats, peek, publish test events
export async function loadEventFlow(flowId: string) {
  const flow = await prisma.flow.findUnique({ where: { id: flowId } });
  if (!flow) return null;
  return { flow, cfg: triggerConfig(flow) as any as EventConfig };
}

export async function stats(flow: any, cfg: EventConfig) {
  const perMin = await prisma.$queryRawUnsafe<any[]>(`SELECT to_char(date_trunc('minute', "doneAt"), 'YYYY-MM-DD"T"HH24:MI') AS m, count(*)::int AS n,
      count(*) FILTER (WHERE payload->>'ok' = 'false')::int AS failed, COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY (payload->>'ms')::float), 0) AS p95
    FROM queue_jobs WHERE queue = 'event.done' AND status = 'DONE' AND payload->>'flowId' = $1 AND "doneAt" >= $2 GROUP BY 1 ORDER BY 1`, flow.id, new Date(Date.now() - 3600_000));
  const totals = await prisma.$queryRawUnsafe<any[]>(`SELECT count(*)::int AS n, count(*) FILTER (WHERE payload->>'ok' = 'false')::int AS failed,
      COALESCE(percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'ms')::float), 0) AS p50, COALESCE(percentile_cont(0.95) WITHIN GROUP (ORDER BY (payload->>'ms')::float), 0) AS p95,
      min("doneAt") AS first, max("doneAt") AS last
    FROM queue_jobs WHERE queue = 'event.done' AND status = 'DONE' AND payload->>'flowId' = $1 AND "doneAt" >= $2`, flow.id, new Date(Date.now() - 86400_000));
  const outcomes = await prisma.$queryRawUnsafe<any[]>(`SELECT payload->>'outcome' AS outcome, count(*)::int AS n FROM queue_jobs
    WHERE queue = 'event.done' AND status = 'DONE' AND payload->>'flowId' = $1 AND "doneAt" >= $2 GROUP BY 1 ORDER BY 2 DESC`, flow.id, new Date(Date.now() - 86400_000));
  const t = totals[0] || {};
  const span = t.first && t.last ? Math.max(1, (new Date(t.last).getTime() - new Date(t.first).getTime()) / 1000) : 0;
  let lag: any = null; let lagError: string | null = null;
  if (cfg.connection && cfg.topic) {
    try {
      const { kafka } = await clusterOf(flow.projectId, cfg.connection);
      const admin = kafka.admin(); await admin.connect();
      try {
        const ends = await admin.fetchTopicOffsets(cfg.topic);
        const [mine] = await admin.fetchOffsets({ groupId: groupOf(flow, cfg), topics: [cfg.topic] });
        const parts = ends.map(e => { const c = mine?.partitions.find(p => p.partition === e.partition); const committed = c && Number(c.offset) >= 0 ? Number(c.offset) : Number(e.low);
          return { partition: e.partition, end: Number(e.high), committed, lag: Math.max(0, Number(e.high) - committed) }; });
        const outEnd = cfg.outputTopic ? (await admin.fetchTopicOffsets(cfg.outputTopic).catch(() => [])).reduce((a, p) => a + Number(p.high), 0) : null;
        const dlqEnd = cfg.dlqTopic ? (await admin.fetchTopicOffsets(cfg.dlqTopic).catch(() => [])).reduce((a, p) => a + Number(p.high), 0) : null;
        lag = { total: parts.reduce((a, p) => a + p.lag, 0), partitions: parts, outputMessages: outEnd, dlqMessages: dlqEnd };
      } finally { await admin.disconnect(); }
    } catch (e: any) { lagError = e?.message || String(e); }
  }
  return {
    flowId: flow.id, topic: cfg.topic, groupId: groupOf(flow, cfg), outputTopic: cfg.outputTopic || null, dlqTopic: cfg.dlqTopic || null,
    running: running.has(flow.id), consumerError: counters.get(flow.id)?.error ?? null, thisCopy: counters.get(flow.id) ?? null,
    last24h: { events: t.n ?? 0, failed: t.failed ?? 0, p50Ms: Math.round(Number(t.p50 || 0)), p95Ms: Math.round(Number(t.p95 || 0)), perSecond: span ? Number(((t.n ?? 0) / span).toFixed(2)) : 0, first: t.first ?? null, last: t.last ?? null },
    perMinute: perMin.map(r => ({ minute: r.m, events: r.n, failed: r.failed, p95Ms: Math.round(Number(r.p95)) })),
    outcomes, lag, lagError,
  };
}

/** The last N messages of one of the trigger's topics (read with a throw-away group, nothing committed). */
export async function peek(flow: any, cfg: EventConfig, which: 'input' | 'output' | 'dlq', limit = 20) {
  const topic = which === 'output' ? cfg.outputTopic : which === 'dlq' ? cfg.dlqTopic : cfg.topic;
  if (!topic) return { topic: null, messages: [] };
  const { kafka } = await clusterOf(flow.projectId, cfg.connection);
  const admin = kafka.admin(); await admin.connect();
  const ends = await admin.fetchTopicOffsets(topic).catch(() => []);
  const total = ends.reduce((a, p) => a + Number(p.high) - Number(p.low), 0);
  if (!total) { await admin.disconnect(); return { topic, messages: [] }; }
  const groupId = `xrules-peek-${crypto.randomUUID()}`;
  const consumer = kafka.consumer({ groupId });
  const msgs: any[] = [];
  const want = ends.reduce((a, p) => a + Math.min(limit, Number(p.high) - Number(p.low)), 0);
  try {
    await consumer.connect(); await consumer.subscribe({ topic, fromBeginning: true });
    await consumer.run({ autoCommit: false, eachMessage: async ({ partition, message }) => {
      let value: any = message.value?.toString(); try { value = JSON.parse(value); } catch { /* text */ }
      msgs.push({ partition, offset: message.offset, key: message.key?.toString() ?? null, timestamp: new Date(Number(message.timestamp)).toISOString(), value });
    } });
    for (const p of ends) consumer.seek({ topic, partition: p.partition, offset: String(Math.max(Number(p.low), Number(p.high) - limit)) });
    const until = Date.now() + 6000;
    while (msgs.length < want && Date.now() < until) await sleep(200);
  } finally {
    await consumer.disconnect().catch(() => {});
    await admin.deleteGroups([groupId]).catch(() => {}); await admin.disconnect().catch(() => {});
  }
  return { topic, messages: msgs.sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, limit) };
}

/** Put events on the trigger's input topic (Studio "Send test events"). */
export async function publish(flow: any, cfg: EventConfig, events: any[]) {
  const { kafka } = await clusterOf(flow.projectId, cfg.connection);
  const producer = kafka.producer(); await producer.connect();
  try {
    const admin = kafka.admin(); await admin.connect(); await admin.createTopics({ topics: [{ topic: cfg.topic, numPartitions: 3 }] }).catch(() => {}); await admin.disconnect();
    const idp = cfg.idPath || 'eventId';
    for (let i = 0; i < events.length; i += 500) {
      await producer.send({ topic: cfg.topic, messages: events.slice(i, i + 500).map(e => ({ key: String(readPath(e, idp) ?? crypto.randomUUID()), value: JSON.stringify(e) })) });
    }
  } finally { await producer.disconnect(); }
  return { topic: cfg.topic, sent: events.length };
}

/** Check a Kafka connection: brokers reachable and topics listable. */
export async function testConnection(projectId: string, ref: string) {
  const t0 = Date.now();
  const { kafka } = await clusterOf(projectId, ref);
  const admin = kafka.admin();
  try { await admin.connect(); const topics = await admin.listTopics(); const cl = await admin.describeCluster(); return { ok: true, ms: Date.now() - t0, brokers: cl.brokers.length, topics: topics.filter(t => !t.startsWith('_')).sort() }; }
  catch (e: any) { return { ok: false, ms: Date.now() - t0, error: e?.message || String(e) }; }
  finally { await admin.disconnect().catch(() => {}); }
}

/** Synthetic AYCAP-style card events for the demo (no client data): payments missed and card transactions. */
export function sampleEvents(kind: 'payment_missed' | 'card_transaction', count: number, seed = Date.now()) {
  let s = seed % 2147483647 || 1; const rnd = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const out: any[] = [];
  for (let i = 0; i < count; i++) {
    const acct = `CC${String(100000 + Math.floor(rnd() * 900000))}`;
    const base = { eventId: `${kind}-${seed}-${i}`, eventType: kind, occurredAt: new Date().toISOString(), account: { id: acct, limit: 20000 + Math.floor(rnd() * 28) * 10000 } };
    if (kind === 'payment_missed') out.push({ ...base, payment: { dueAmount: Math.round(1000 + rnd() * 30000), daysPastDue: Math.floor(rnd() * 95), missedInLast6m: Math.floor(rnd() * 5) },
      account: { ...base.account, balance: Math.round(rnd() * 200000), utilisation: Number(rnd().toFixed(2)), monthsOnBook: 1 + Math.floor(rnd() * 120) } });
    else out.push({ ...base, txn: { amount: Math.round(100 + rnd() * 60000), mcc: ['5411', '5812', '7995', '4829', '5999'][Math.floor(rnd() * 5)], country: rnd() < 0.1 ? 'SG' : 'TH', channel: rnd() < 0.5 ? 'ecom' : 'pos' },
      account: { ...base.account, balance: Math.round(rnd() * 200000), utilisation: Number(rnd().toFixed(2)), daysPastDue: Math.floor(rnd() * 40) } });
  }
  return out;
}
