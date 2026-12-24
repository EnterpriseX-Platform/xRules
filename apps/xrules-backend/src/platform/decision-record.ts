// The one record a live decision leaves: one execution per call that is answered or refused, so the decision can be named later
// (GET …/decisions/{id}, outcomes) and is seen by Monitor. Flows and published APIs write theirs in runner.ts, a product called by
// its id writes it here; both take the trace sampling and the naming of the decision from this file.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import { cuid } from '../utils/cuid.js';
import { PROGRAM_VERSION } from '../utils/version.js';
import { clip, type TraceStep } from '../services/flow-runtime.service.js';
import { callerLineage, callerText, failedSteps } from './served.js';
import { limitsIn } from './limits-run.js';

// ---------------------------------------------------------------- which record a decision belongs to
// The id is given out before the run: a champion/challenger decision is kept in its own table as well (experiments.ts) and names the
// execution it is part of, so Explore counts the two as one. null = a run beside the real one (a flow's challenger): no decision of a caller.
const record = new AsyncLocalStorage<string | null>();
export const underRecord = <T>(id: string | null, fn: () => T): T => record.run(id, fn);
export const recordUnder = () => record.getStore();

// ---------------------------------------------------------------- trace
const TRACE_SAMPLE = Number(process.env.XRULES_TRACE_SAMPLE ?? 0.1);
/** One line per step for a sampled-out run: no data values, only the step, its status, time and how many rows it read or wrote. */
function stepSummary(t: TraceStep): any {
  const o: any = t.output;
  const n = o && typeof o === 'object' ? [o.rows, o.written].find(v => typeof v === 'number') : undefined;
  return { id: t.nodeId, label: t.label, k: t.kind, s: t.status, ms: t.ms, ...(n !== undefined ? { n } : {}), ...(t.note ? { note: t.note } : {}) };
}
/** The trace as it is kept: in full when somebody will ask about the run (always, or a step that is not ok) and for a share of the others. */
export function sampledTrace(trace: TraceStep[], always: boolean): { trace: any; traceFull: boolean } {
  const traceFull = always || trace.some(t => t.status !== 'ok') || Math.random() < TRACE_SAMPLE;
  return { trace: traceFull ? trace : { summary: trace.map(stepSummary) }, traceFull };
}
/** The steps of a product as the pages show a trace; which lines matched and which reasons they gave stay with the step. */
export function productTrace(trace: any[] | undefined): TraceStep[] {
  return (trace || []).map((x: any, i: number) => {
    const bad = failedSteps([x]); const { id, name, output, callerText: _said, ...rest } = x;
    return { ...rest, seq: i + 1, nodeId: String(id), kind: 'step', label: name, name, status: x.skipped ? 'skipped' : bad.length ? 'error' : 'ok',
      ...(output !== undefined && { output: clip(output) }), ...((bad.length || x.skipped) && { note: x.skipped || bad.map(b => b.message).join('; ') }) } as any;
  });
}
/** The product a flow decided for (its Product decision step, also inside a sub-flow) and the side of a running experiment that answered. */
export function productIn(trace: TraceStep[] | undefined): { topicId?: string; arm?: string; releaseId?: string; releaseEnv?: string; limits?: string[]; turnedBy?: string } {
  for (const t of trace || []) {
    if (t.output?.topicId) return { topicId: String(t.output.topicId), ...(t.output.arm && { arm: String(t.output.arm) }), ...(t.output.releaseId && { releaseId: String(t.output.releaseId) }), ...(t.output.releaseEnv && { releaseEnv: String(t.output.releaseEnv) }),
      ...(Array.isArray(t.output.limits) && t.output.limits.length && { limits: t.output.limits.map(String) }), ...(t.output.turnedBy && { turnedBy: String(t.output.turnedBy) }) };
    const below = productIn(t.children); if (below.topicId) return below;
  }
  return {};
}

// ---------------------------------------------------------------- whose it is
/** Executions of these projects: of their rules, their flows, and of a product called by its id, which has neither. Prisma where. */
export const ofProjects = (ids: string[]) => ({ OR: [{ rule: { projectId: { in: ids } } }, { flow: { projectId: { in: ids } } }, { projectId: { in: ids } }] });
/** What is kept inside a decision, a bulk run or a test that has a record of its own: a scorecard that answered, a rule a flow called. */
const PARTS = ['scorecard', 'step'];
/** Without those parts. Rows of before name no target and stay. Prisma where. */
export const DECISIONS = { AND: [{ OR: [{ targetType: null }, { targetType: { notIn: PARTS } }] }] };
/** Only what callers got: no tries, no tests, no run beside the real one either. Prisma where. */
export const LIVE = { AND: [{ OR: [{ targetType: null }, { targetType: { notIn: [...PARTS, 'test', 'challenger'] } }] }] };
/** The same in SQL for live decisions, table e: tries and tests are none either. */
export const LIVE_SQL = `COALESCE(e."targetType", '') NOT IN (${[...PARTS, 'test'].map(x => `'${x}'`).join(', ')})`;

/** Where a run came from, in the words of the page. Rows of before name no target. */
export const RUN_FROM: Record<string, string[]> = {
  'Published API': ['operation'], 'Direct call': ['topic', 'rule', 'decision_flow'], 'Release environment': ['release'], Event: ['trigger'], 'Bulk run': ['bulk'], Test: ['test'], 'Champion / challenger': ['challenger'],
};
export const runFrom = (e: { targetType?: string | null; apiKeyId?: string | null }) => Object.keys(RUN_FROM).find(k => RUN_FROM[k].includes(e.targetType || '')) ?? (e.apiKeyId ? 'Direct call' : 'Not recorded');

/** What a decision of an experiment names once its record was deleted on purpose, so Explore does not take it for one that was never written. */
export const REMOVED = 'removed';
/** Before records are deleted: the decisions of experiments that name them stay for the results, without the key of the customer. In the transaction of the delete. */
export const forgetRecords = (tx: Prisma.TransactionClient, ids: string[]) => tx.experimentDecision.updateMany({ where: { executionId: { in: ids } }, data: { executionId: REMOVED, key: null } });
/** Delete rules, flows, operations or an API with their records: the database takes the records of a rule or flow along (ON DELETE CASCADE).
 *  Returns how many went, for the change history. */
export async function deleteWithRecords(owner: { ruleId: string[] } | { flowId: string[] }, ...deletes: Prisma.PrismaPromise<any>[]): Promise<number> {
  const [[column, ids]] = Object.entries(owner);
  const [, count] = await prisma.$transaction([
    prisma.$executeRawUnsafe(`UPDATE experiment_decisions d SET "executionId" = '${REMOVED}', key = NULL FROM executions e WHERE e.id = d."executionId" AND e."${column}" = ANY($1::text[])`, ids),
    prisma.execution.count({ where: { [column]: { in: ids } } }), ...deletes]);
  return count as number;
}

// ---------------------------------------------------------------- the row
/** Write the row of a call that is already decided: when it cannot be written the answer still goes out, and the log says so (never the input). */
export async function keepRow(data: any): Promise<string | null> {
  try { return (await prisma.execution.create({ data: { programVersion: PROGRAM_VERSION, ...data }, select: { id: true } })).id; }
  catch (e: any) { console.error('[decisions] answered but not recorded', JSON.stringify({ execution: data.id, target: data.targetType, topic: data.lineage?.topicId, rule: data.ruleId, flow: data.flowId, request: data.requestId, why: e?.code || e?.name || 'error' })); return null; }
}

export interface Caller { apiKeyId?: string; requestId?: string; ip?: string; ua?: string }
export interface Decision {
  id?: string; topicId: string; projectId: string; input: any; ms: number; caller?: Caller;
  output?: any; trace?: any[]; release?: { id: string; name: string; environment?: string } | null; experiment?: { id: string; arm: string } | null;
  /** the error, when there is no decision */
  failed?: any;
  /** a call to one environment (units.ts): its name, and what it keeps about the release */
  environment?: string; targetType?: 'topic' | 'release'; lineage?: Record<string, any>;
}
/** A product decided, or refused, without a flow of its own. Returns the id the decision is known by, null when it could not be kept. */
export function recordDecision(d: Decision): Promise<string | null> {
  const { failed } = d; const trace = failed ? failed.trace : d.trace; const release = d.release ?? failed?.release; const experiment = d.experiment ?? failed?.experiment;
  const error = failed ? String(failed.message || failed) : undefined;
  // a release says which versions it holds; a challenger runs changes that have no version yet
  const versions = release || experiment?.arm === 'challenger' ? [] : (trace || []).filter((x: any) => typeof x.version === 'number' && !x.error).map((x: any) => [x.id, x.version]);
  const broke: ReturnType<typeof limitsIn> = failed ? {} : limitsIn(trace);   // no decision, nothing broken
  const lineage = { topicId: d.topicId, ...(release && { release: release.name, releaseId: release.id, ...(release.environment && { releaseEnv: release.environment }) }), ...(experiment && { arm: experiment.arm, experimentId: experiment.id }), ...(versions.length && { versions: Object.fromEntries(versions) }), ...broke,
    ...d.lineage, ...(failed && callerLineage(error, callerText(failed))) };
  return keepRow({
    ...(d.id && { id: d.id }), projectId: d.projectId, targetType: d.targetType || 'topic', input: d.input ?? {}, output: failed ? undefined : d.output ?? undefined, status: failed ? 'FAILED' : 'SUCCESS', error, duration: Math.round(d.ms),
    environment: d.environment ?? (process.env.XRULES_ENV || null), lineage, ...sampledTrace(productTrace(trace), !!failed || !!broke.limits),
    apiKeyId: d.caller?.apiKeyId, requestId: d.caller?.requestId, ipAddress: d.caller?.ip, userAgent: d.caller?.ua,
  });
}

type Answer = Pick<Decision, 'output' | 'trace' | 'release' | 'experiment'>;
/** Decide a product for a caller and keep it, answered or refused. `named` hears the id before an error goes on to the caller. */
export async function keepDecision<T extends Answer>(d: Pick<Decision, 'topicId' | 'projectId' | 'input' | 'caller' | 'environment' | 'targetType' | 'lineage'>, run: () => Promise<T>, named?: (id: string) => void): Promise<{ answer: T; executionId: string | null; ms: number }> {
  const id = cuid(); const t0 = Date.now(); let answer: T | undefined; let failed: any;
  try { answer = await underRecord(id, run); } catch (e: any) { failed = e || new Error('Decision failed'); }
  const ms = Date.now() - t0;
  const executionId = await recordDecision({ ...d, id, ms, ...(failed ? { failed } : { output: answer!.output, trace: answer!.trace, release: answer!.release, experiment: answer!.experiment }) });
  if (executionId) named?.(executionId);
  if (failed) throw failed;
  return { answer: answer!, executionId, ms };
}
