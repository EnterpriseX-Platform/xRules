import { cuid } from '../utils/cuid.js';
// Runs published artifacts. Every call uses one fixed version per flow and records an Execution
// with findings, lineage and (sampled) Rule Trace. Used by the API gateway, triggers, bulk runs,
// test cases and challenger runs.
import { prisma } from '../config/database.js';
import { runFlow, type TraceStep } from '../services/flow-runtime.service.js';
import { canOpen, deeper, resolveRef, type Run } from './scope.js';
import { rehearsing } from './reach-out.js';
import { isFresh, memoryOf } from './fresh.js';
import { callerLineage, callerText, inMode, isServing, NotPublishedError, OWN_STATUS, REFUSALS, runMode, type FailedStep } from './served.js';
import { enterCall, UnknownReferenceError } from './call-chain.js';
import { productIn, sampledTrace, underRecord } from './decision-record.js';
import { countedCalls, counting, noCalls, productOfFlow, type OutsideCalls } from './outside-calls.js';
import { AppError } from '../utils/errors.js';
import { PROGRAM_VERSION } from '../utils/version.js';
import { onFlowDay } from './decision-day.js';

// ---- artifact cache: published flow graph by flow id → { version, graph }
type Artifact = { at: number; version: number; graph: any; slug: string; name: string; projectId: string; kind: string; id: string };
const artifactCache = new Map<string, Artifact>();
const ARTIFACT_TTL = 30_000;

export function invalidateArtifacts() { artifactCache.clear(); }

export async function loadFlow(projectId: string, slugOrId: string, opts: { version?: number; draft?: boolean; graph?: any } = {}) {
  const ck = `${projectId}|${slugOrId}|${opts.version ?? (opts.draft ? 'draft' : 'live')}`;
  const kept = memoryOf(artifactCache); const c = opts.graph ? null : kept.get(ck);
  if (c && Date.now() - c.at < ARTIFACT_TTL) return c;
  const flow = await resolveRef<any>('flow', projectId, slugOrId);   // same project, then elsewhere in the tenant
  if (!flow) throw new UnknownReferenceError('Flow', slugOrId);
  let graph: any = flow.graph; let version = flow.version;
  if (opts.graph) graph = opts.graph;                                        // the graph a release holds
  else if (!opts.draft) {
    const v = await prisma.flowVersion.findFirst({ where: { flowId: flow.id, status: 'PUBLISHED', ...(opts.version ? { version: opts.version } : {}) }, orderBy: { version: 'desc' } });
    if (!v) throw new NotPublishedError(`Flow '${flow.slug}' has no published version`);
    graph = v.graph; version = v.version;
  }
  const art = { at: Date.now(), version, graph, slug: flow.slug, name: flow.name || flow.slug, projectId: flow.projectId, kind: flow.kind, id: flow.id };
  if (!opts.graph) kept.set(ck, art);
  return art;
}

/** What a running flow calls, seen from its own project and by the person it runs for: rules by id, slug or alias, and other flows (traced as children). */
export const callsFrom = (run: Run & { projectId: string }, trace: TraceStep[]) => ({
  solve: async (ref: string, payload: any) => (await import('../services/execute.service.js')).callRule(run, ref, payload),
  callFlow: async (slug: string, sub: any) => {
    const r = await runArtifact(run.projectId, slug, sub, { subflow: isServing(), userId: run.userId, depth: deeper(run).depth });
    trace.push({ seq: trace.length + 1, nodeId: `flow:${slug}`, kind: 'subflow', label: slug, status: r.error ? 'error' : 'ok', ms: r.ms, children: r.trace, output: r.output?.summary });
    if (r.error) throw r.failure ? new AppError(r.failure.code, r.error, OWN_STATUS[r.failure.code] ?? 500, r.failure.details) : Object.assign(new Error(r.error), { callerText: r.callerText });
    return r.output;
  },
});

export interface RunResult { output: any; trace: TraceStep[]; ms: number; version: number; flowId: string; executionId?: string; error?: string;
  /** a served decision that was refused: the code (STEP_FAILED, NOT_PUBLISHED) and the steps that are the reason */
  failure?: { code: string; details?: FailedStep[]; /** what a published API answers with; 500 without one */ status?: number };
  /** the error in words a caller may read (hosts, keys and users stay in error and the trace) */
  callerText?: string;
  /** the priced calls to other systems that were made and left out, sub-flows included; not there when nothing has a price */
  calls?: OutsideCalls }

/**
 * Run a flow (published unless draft) and return output + trace. Nested decision flows are traced as children.
 * graph / workingGraph: a step of a served product whose flow comes from the live release, or was never published while
 * approval is off. Only this graph is taken from there: the run stays a served one, so what it calls is approved.
 */
export async function runArtifact(projectId: string, slugOrId: string, input: any, o: { version?: number; draft?: boolean; graph?: any; workingGraph?: boolean; subflow?: boolean; userId?: string | null; depth?: number; record?: { /** the items of one request share this: Monitor counts them as one call */ call?: string; targetType: string; operationId?: string; bulkRunId?: string; requestId?: string; apiKeyId?: string; forceTrace?: boolean; ip?: string; ua?: string } } = {}): Promise<RunResult> {
  const art = await loadFlow(projectId, slugOrId, { version: o.version, draft: o.draft || o.workingGraph, graph: o.graph });
  if (!(await canOpen(art.projectId, o.userId))) throw new UnknownReferenceError('Flow', slugOrId);   // as one that does not exist
  const trace: TraceStep[] = []; const recordId = o.record && cuid();
  const t0 = Date.now(); const sums = noCalls();
  let output: any; let error: string | undefined; let failure: RunResult['failure']; let text: string | undefined;
  try {
    const home = art.projectId;   // rules, data sets and sub-flows resolve from the flow's own project
    // everything this run reaches (products, rules by slug, scripts) runs approved versions, or working copies in a draft run
    // (a sub-flow of a draft run runs its published graph, and what it reaches stays a draft run)
    const m = o.draft || runMode() === 'draft' ? 'draft' : 'served';
    const run = { projectId: home, userId: o.userId ?? undefined, depth: o.depth };
    const { solve, callFlow } = callsFrom(run, trace);
    const work = () => enterCall({ kind: 'flow', id: art.id, name: art.name }, () => inMode(m, () => counting(sums, () => onFlowDay(input, () => runFlow(art.graph, input, solve, { ...run, trace, callFlow })))));
    output = await (recordId ? underRecord(o.record!.targetType === 'test' ? null : recordId, work) : work());   // a try is no decision of a caller
  } catch (e: any) {
    error = e?.message || String(e); text = callerText(e);
    if (e instanceof AppError && REFUSALS.has(e.code)) failure = { code: e.code, ...(e.details?.length && { details: e.details as FailedStep[] }), ...(e.code === 'EMPTY_KEY' && e.statusCode < 500 ? { status: e.statusCode } : OWN_STATUS[e.code] && { status: OWN_STATUS[e.code] }) };
  }
  const ms = Date.now() - t0; const calls = await countedCalls(sums, art.projectId);
  let executionId: string | undefined;
  if (o.record) {
    const findings = output && Array.isArray(output.findings) ? output.findings : (output?.body && Array.isArray(output.body.findings) ? output.body.findings : null);
    const failed = !!error || (output && (output.passed === false || output.body?.passed === false));
    // the product the flow decided for (a gateway's Product decision step), so logs and Explore can group by product
    const lin = output?.lineage ?? output?.body?.lineage;
    const { calls: _counted, limits: _broke, turnedBy: _by, ...given } = lin || {}; const about = productIn(trace);   // what was counted is written here, not by the flow
    // answered before its Product decision, to save a priced call: still a decision of that product
    const early = calls && !error && !about.topicId ? await productOfFlow(art.projectId, art.graph) : undefined;
    const lineage = { ...given, ...(early && { topicId: early }), ...about, ...(calls && { calls }), ...(o.record.call && { call: o.record.call }), ...callerLineage(error, text) };
    const ex = await prisma.execution.create({ data: {
      id: recordId, flowId: art.id, flowVersion: art.version, input: input ?? {}, output: output ?? undefined,
      findings: findings ?? undefined, lineage: Object.keys(lineage).length ? lineage : undefined,
      status: error ? 'FAILED' : 'SUCCESS', error, duration: ms,
      environment: process.env.XRULES_ENV || null, programVersion: PROGRAM_VERSION,
      targetType: o.record.targetType, operationId: o.record.operationId, bulkRunId: o.record.bulkRunId, requestId: o.record.requestId,
      apiKeyId: o.record.apiKeyId, ipAddress: o.record.ip, userAgent: o.record.ua,
      ...sampledTrace(trace, o.record.forceTrace || failed || (findings?.length ?? 0) > 0 || !!about.limits),
    } });
    executionId = ex.id;
  }
  maybeChallenger(projectId, art.id, input, output, executionId, o).catch(() => {});
  return { output, trace, ms, version: art.version, flowId: art.id, executionId, error, failure, ...(error && { callerText: text }), ...(calls && { calls }) };
}

// ---------------------------------------------------------------- champion / challenger
const fingerprint = (out: any) => {
  const b = out?.__apiResponse ? out.body : out;
  return JSON.stringify({ passed: b?.passed, codes: (b?.findings || []).map((f: any) => `${f.severity}:${f.ruleCode}`).sort() });
};
async function maybeChallenger(projectId: string, flowId: string, input: any, champion: any, championExecutionId: string | undefined, o: any) {
  if (rehearsing() || isFresh()) return;                                        // its run would be kept as one of a real call
  if (o.draft || ['challenger', 'test'].includes(o.record?.targetType) || (!o.record && !o.subflow)) return;
  if (o.record?.call) return;                                                  // an item of a batch: a second run of each would double the work of one request
  const f = await prisma.flow.findUnique({ where: { id: flowId }, select: { challenger: true } });
  const c: any = f?.challenger;
  if (!c || (c.until && new Date(c.until) < new Date()) || Math.random() >= Number(c.sampleRate ?? 0.1)) return;
  // runs after the champion already answered; never changes the response, nor what is counted for it
  const r = await underRecord(null, () => counting(noCalls(), () => runArtifact(projectId, flowId, input, { ...(c.draft ? { draft: true } : { version: c.version }), userId: o.userId, depth: deeper({ depth: o.depth }).depth })));
  await prisma.execution.create({ data: {
    flowId, flowVersion: r.version, input: input ?? {}, output: r.output ?? undefined, status: r.error ? 'FAILED' : 'SUCCESS', error: r.error, duration: r.ms,
    targetType: 'challenger', programVersion: PROGRAM_VERSION, lineage: { championExecutionId, same: !r.error && fingerprint(r.output) === fingerprint(champion), champion: JSON.parse(fingerprint(champion)), challenger: JSON.parse(fingerprint(r.output)), ...(r.calls && { calls: r.calls }) } as any,
  } });
}

export async function challengerSummary(flowId: string) {
  const rows = await prisma.execution.findMany({ where: { flowId, targetType: 'challenger' }, orderBy: { createdAt: 'desc' }, take: 5000, select: { lineage: true, createdAt: true, id: true } });
  const same = rows.filter(r => (r.lineage as any)?.same).length;
  return { total: rows.length, same, different: rows.length - same, examples: rows.filter(r => !(r.lineage as any)?.same).slice(0, 50) };
}

export const newRequestId = () => cuid();
