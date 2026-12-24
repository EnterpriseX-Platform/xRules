import { Router, Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { prisma } from '../config/database.js';
import { env } from '../config/env.js';
import { apiKeyAuthMiddleware } from '../middleware/apiKeyAuth.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { parseSolverHeaders } from '../middleware/solverHeaders.js';
import { assertWorkedOut, tryLocalExecutor, noUniqueMatch, engineHitPolicy, applyElseRow, shapeByHitPolicy, executeDmnLocally, powerWords, reasonCatalogue, callerContext, engineSteps } from '../services/execute.service.js';
import { evaluateTable, expandForEngine, usesGroupsOrReasons } from '../services/table-eval.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { callsFrom, newRequestId } from '../platform/runner.js';
import { keepRow, productIn, sampledTrace, underRecord } from '../platform/decision-record.js';
import { enterCall } from '../platform/call-chain.js';
import { onFlowDay, onRuleDay } from '../platform/decision-day.js';
import { assertInForce } from '../services/effective.js';
import { keyReach, keyRefusal } from '../services/apikeys.service.js';
import { dispatch as dispatchWebhook } from '../services/webhooks.service.js';
import { asRowError, atVersion, callerLineage, callerText, inMode, NotPublishedError, servedRule } from '../platform/served.js';

const router = Router();
// one row of an array: its error stands in its place (the engine's own message says which field was wrong)
const rowError = (e: any) => (e?.response?.data?.message ? { error: String(e.response.data.message), code: 'ENGINE_ERROR' } : asRowError(e));

/** A run without an answer. What is wrong on this server (a connection that is not set up) is a 500 in words for callers, never a 404 or 400 of theirs. */
function failed(res: Response, next: NextFunction, e: any, code: string) {
  const engine = e?.response?.data?.message;
  if (!engine && !e?.callerText) return next(e);
  res.status((engine && e.response.status) || 500).json({ success: false, error: { code: engine ? code : 'FLOW_ERROR', message: engine || e.callerText } });
}

// What a key may name: by id, else by alias or slug (a rule as GET /api/v1/rules finds it), always inside the key's organization
// and, for a key that has them, its projects. Anything else is not found, also when another organization has it.
const WITH_PROJECT = { project: { include: { workspace: true } } } as const;
async function resolveFlow(ref: string, key: any) {
  const by = (where: any) => prisma.flow.findFirst({ where: { ...where, ...keyReach(key) }, orderBy: { createdAt: 'asc' }, include: WITH_PROJECT });
  return await by({ id: ref }) ?? await by({ slug: ref }) ?? by({ alias: ref });
}
async function resolveRule(ref: string, key: any) {
  const by = (where: any) => prisma.rule.findFirst({ where: { ...where, ...keyReach(key) }, orderBy: { createdAt: 'asc' }, include: WITH_PROJECT });
  return await by({ id: ref }) ?? await by({ alias: ref }) ?? by({ slug: ref });
}

/** May this key run a rule or a flow by its name, and is it inside its calls a minute? Answers the refusal itself. A list of inputs is one call. */
function mayRun(req: Request, res: Response): boolean {
  const no = keyRefusal(req, res, req.apiKey!);
  if (no) res.status(no.status).json({ success: false, error: { code: no.code, message: no.message } });
  return !no;
}

/** What every row of a rule call holds. The rows of one list share `call`: Monitor counts them as one call. */
const ruleCall = (rule: any, input: any, apiKey: any, req: Request, call?: string) => ({ ruleId: rule.id, ruleVersion: rule.version, targetType: 'rule', input: (input || {}) as object, environment: process.env.XRULES_ENV || null,
  ...(call && { lineage: { call } }), apiKeyId: apiKey?.keyId || null, ipAddress: req.ip, userAgent: req.headers['user-agent'] });

// Single-row solve (extracted to share with bulk).
async function solveOne(rule: any, input: any, context: any, headers: ReturnType<typeof parseSolverHeaders>, apiKey: any, req: Request, call?: string) {
  const startTime = Date.now();
  try { return await onRuleDay(rule, input, () => solveRow(rule, input, context, headers, apiKey, req, startTime, call)); } catch (e: any) {
    // a call without an answer is recorded too
    const error = String(e?.response?.data?.message || e?.message || e); const duration = Date.now() - startTime;
    const failed = headers.audit ? await keepRow({ ...ruleCall(rule, input, apiKey, req, call), status: 'FAILED', error, duration }) : null;
    dispatchWebhook('execute.error', { executionId: failed ?? undefined, ruleId: rule.id, ruleSlug: rule.slug, ruleVersion: rule.version, input, error, duration }, { workspaceId: rule.project.workspaceId, ruleId: rule.id });
    throw e;
  }
}
async function solveRow(rule: any, input: any, context: any, headers: ReturnType<typeof parseSolverHeaders>, apiKey: any, req: Request, startTime: number, call?: string) {
  assertInForce(rule);
  const strategy = headers.strategy || rule.strategy || 'STANDARD';
  const fullContext = {
    ...callerContext(context),
    rule_id: rule.id, version: rule.version,
    api_key_id: apiKey?.keyId,
    correlation_id: headers.correlationId,
    strategy,
    lookup_method: headers.lookupMethod,
  };

  // 1) In-process executors (AI_AGENT / SCORECARD / SCRIPT / FORMULA / LOOKUP).
  let output: any;
  // EVALUATE_ALL has no engine policy: evaluated in the API, as on the Studio path
  // lines with "or" groups or reason codes are evaluated in the API too
  const local = rule.type === 'DECISION_TABLE' && usesGroupsOrReasons(rule.definition)
    ? evaluateTable(rule.definition, input || {}, await reasonCatalogue(rule.projectId))
    : rule.type === 'DECISION_TABLE' && String((rule.definition as any)?.hitPolicy).toUpperCase() === 'EVALUATE_ALL'
    ? executeDmnLocally(rule, input || {}, await powerWords(rule))
    : await tryLocalExecutor(rule, input, fullContext);
  if (local !== undefined) {
    output = local;
  } else {
    // 2) Rust engine for DECISION_TABLE / DECISION_TREE / etc.
    const engineDefinition = transformForEngine(rule);
    const engineResponse = await axios.post(
      `${env.engineHubUrl}/api/v1/execute`,
      {
        rule: { type: rule.type, engine: rule.engine || 'rules', definition: engineDefinition },
        input: input || {},
        context: fullContext,
      },
      { timeout: 30000 },
    ).catch((e: any) => { if (noUniqueMatch(rule, e?.response?.data?.message)) return { data: { output: null } }; throw e; });
    // same hit-policy handling as the Studio path: Else row fallback, ARRAY reshaped into columns
    output = shapeByHitPolicy(rule, applyElseRow(rule, engineResponse.data && typeof engineResponse.data === 'object' && 'output' in engineResponse.data ? engineResponse.data.output : engineResponse.data));
  }
  assertWorkedOut(rule, output);
  const duration = Date.now() - startTime;

  // Audit gate — skip Execution row if X-Audit=false.
  let executionId: string | undefined;
  if (headers.audit) {
    executionId = await keepRow({ ...ruleCall(rule, input, apiKey, req, call), output: (output ?? undefined) as object, status: 'SUCCESS', duration }) ?? undefined;
  }
  // Webhook dispatch (fire-and-forget)
  dispatchWebhook('execute.success', {
    executionId, ruleId: rule.id, ruleSlug: rule.slug, ruleVersion: rule.version,
    input, output, duration,
  }, { workspaceId: rule.project.workspaceId, ruleId: rule.id });
  return { output, duration_ms: duration, version: rule.version, correlation_id: headers.correlationId };
}

/**
 * Public execute endpoint — authenticates via API key (X-API-Key header).
 * External systems use this to execute rules programmatically.
 *
 * POST /api/v1/rules/:id/execute
 */
// DR-style versioned alias path: POST /api/v1/rules/:idOrAlias/v/:version/execute
router.post('/rules/:idOrAlias/v/:version/execute', apiKeyAuthMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!mayRun(req, res)) return;
    const rule = await resolveRule(req.params.idOrAlias, req.apiKey);
    if (!rule) throw new NotFoundError('Rule');
    // the version asked for, as it was approved: only a published version answers, also when it is the newest one
    const targetVersion = Number(req.params.version);
    const snap = Number.isInteger(targetVersion) && String(rule.status) !== 'ARCHIVED' ? await prisma.ruleVersion.findUnique({ where: { ruleId_version: { ruleId: rule.id, version: targetVersion } },
      select: { id: true, ruleId: true, version: true, status: true, definition: true, inputSchema: true, outputSchema: true, ruleVariables: true, createdAt: true, changeStats: true, readsAt: true } }) : null;   // not what it reads: that can be large, and is kept in memory
    if (!snap || snap.status !== 'PUBLISHED') {
      res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: `Version ${req.params.version} is not a published version of this rule` } }); return;
    }
    const pinned = atVersion(rule, snap);
    const headers = parseSolverHeaders(req);
    const data = req.body?.data ?? req.body?.input;
    const isBulk = Array.isArray(data);
    if (isBulk) {
      const call = newRequestId();
      const results = await Promise.all(data.map((row: any) => inMode('served', () => solveOne(pinned, row, req.body?.context, headers, req.apiKey, req, call)).catch(rowError)));
      res.json(results);
    } else {
      res.json(await inMode('served', () => solveOne(pinned, data, req.body?.context, headers, req.apiKey, req)));
    }
  } catch (e) { failed(res, next, e, 'ENGINE_ERROR'); }
});

// batch-execute is the same call with its rows in { inputs: [...] }
router.post(['/rules/:id/execute', '/rules/:id/batch-execute'], apiKeyAuthMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!mayRun(req, res)) return;
    const rule = await resolveRule(req.params.id, req.apiKey);
    if (!rule) throw new NotFoundError('Rule');
    const live = await servedRule(rule);   // the latest published version; a newer draft waits for its approval
    const headers = parseSolverHeaders(req);
    // Accept both DR-style { data } and legacy { input } body shapes.
    const batch = req.path.endsWith('/batch-execute');
    const data = batch ? req.body?.inputs : req.body?.input ?? req.body?.data;
    if (batch && !Array.isArray(data)) throw new ValidationError('Body must be { "inputs": [ { "field": value } ] }');
    const isBulk = Array.isArray(data);
    if (isBulk) {
      const call = newRequestId();
      const results = await Promise.all(data.map((row: any) => inMode('served', () => solveOne(live, row, req.body?.context, headers, req.apiKey, req, call)).catch(rowError)));
      res.json(results);
    } else {
      res.json(await inMode('served', () => solveOne(live, data, req.body?.context, headers, req.apiKey, req)));
    }
  } catch (e) { failed(res, next, e, 'ENGINE_ERROR'); }
});

// Public flow execute — POST /api/v1/flows/:slug/execute
// Runs the flow's graph through flow-runtime and returns the output.
router.post('/flows/:slug/execute', apiKeyAuthMiddleware, async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (!mayRun(req, res)) return;
    const flow = await resolveFlow(req.params.slug, req.apiKey);
    if (!flow) throw new NotFoundError('Flow');
    // the published version runs; edits made since then wait for their own publish
    const live = String(flow.status) === 'ARCHIVED' ? null : await prisma.flowVersion.findFirst({ where: { flowId: flow.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });
    if (!live) throw new NotPublishedError(`Flow '${flow.slug}' is ${flow.status.toLowerCase()}; publish to expose as endpoint`);
    flow.graph = live.graph; flow.version = live.version;
    const startTime = Date.now();
    const input = req.body?.input ?? req.body ?? {};
    const trace: any[] = []; const id = newRequestId();
    // the one record of this call, of the flow itself whatever rules it calls
    const keep = (o: any) => keepRow({ id, flowId: flow.id, flowVersion: flow.version, targetType: 'decision_flow', input: input as object, ...o,
      environment: process.env.XRULES_ENV || null, apiKeyId: req.apiKey?.keyId || null, ipAddress: req.ip, userAgent: req.headers['user-agent'] });
    // the key was checked against the flow: its steps run for the server, from the flow's own project
    const { solve, callFlow } = callsFrom({ projectId: flow.projectId }, trace);
    const output = await underRecord(id, () => enterCall({ kind: 'flow', id: flow.id, name: flow.name || flow.slug }, () => inMode('served', () => onFlowDay(input, () => runFlow(flow.graph as any, input, solve, { projectId: flow.projectId, trace, callFlow }))))).catch(async (e: any) => {
      const lineage = { ...(e?.topicId && { topicId: e.topicId }), ...productIn(trace), ...callerLineage(String(e?.message || e), callerText(e)) };
      const kept = await keep({ status: 'FAILED', error: String(e?.message || e), duration: Date.now() - startTime, trace, traceFull: true, ...(Object.keys(lineage).length && { lineage }) });
      if (kept) res.setHeader('X-Execution-Id', kept);
      throw e;
    });
    const duration = Date.now() - startTime;

    // A flow that returns findings or decides a product is always recorded, so the decision can be explained; any other when X-Audit asks for it.
    const findings = output && typeof output === 'object' && Array.isArray((output as any).findings) ? (output as any).findings : undefined;
    if (findings) (output as any).lineage = { flow: `${flow.slug}@${flow.version}`, ...((output as any).lineage || {}) };
    const product = productIn(trace); let executionId: string | undefined;
    if (findings || product.topicId || flow.topicId || parseSolverHeaders(req).audit) {
      const { limits: _broke, turnedBy: _by, ...given } = (output as any)?.lineage && typeof (output as any).lineage === 'object' ? (output as any).lineage : {} as any;   // which limits were broken is written here, not by the flow
      const lineage = { flow: `${flow.slug}@${flow.version}`, ...given, ...product };
      executionId = await keep({ output: (output ?? undefined) as object, findings, lineage, status: 'SUCCESS', duration, ...sampledTrace(trace, !!findings?.length || (output as any)?.passed === false || !!product.limits) }) ?? undefined;
      if (findings && executionId) (output as any).executionId = executionId;
    }
    if (executionId) res.setHeader('X-Execution-Id', executionId);

    dispatchWebhook('flow.success', {
      flowId: flow.id, flowSlug: flow.slug, flowVersion: flow.version,
      input, output, duration,
    }, { workspaceId: flow.project.workspaceId });

    res.json({ output, duration_ms: duration, flow: flow.slug, version: flow.version, execution_id: executionId });
  } catch (e) { failed(res, next, e, 'FLOW_ERROR'); }
});

function transformForEngine(rule: any): any {
  const def = rule.definition as any;

  if (rule.type === 'DECISION_TABLE') {
    const inputSchemaProps = (rule.inputSchema as any)?.properties || {};
    const outputSchemaProps = (rule.outputSchema as any)?.properties || {};
    const inputs = (def?.inputs?.length ? def.inputs : Object.keys(inputSchemaProps).map((name) => ({
      name, type: inputSchemaProps[name]?.type || 'string',
    })));
    const outputs = (def?.outputs?.length ? def.outputs : Object.keys(outputSchemaProps).map((name) => ({
      name, type: outputSchemaProps[name]?.type || 'string',
    })));
    return {
      nodes: [],
      edges: [],
      dmn: {
        // Studio hit policies (STANDARD/FIRST_MATCH/ARRAY) → DMN names the engine knows
        hit_policy: engineHitPolicy(def?.hitPolicy),
        inputs: inputs.map((i: any) => ({ name: i.name, expression: i.name, type: i.type || 'string' })),
        outputs: outputs.map((o: any) => ({ name: o.name, label: o.label || o.name, type: o.type || 'string' })),
        rules: expandForEngine(def),
      },
    };
  }

  if ((rule.type as string) === 'WORKFLOW' && def?.nodes) {
    return {
      nodes: def.nodes.map((n: any) => {
        const data = { ...(n.data || {}) };
        for (const key of ['httpConfig', 'conditionConfig', 'transformConfig', 'dmnConfig', 'ruleRefConfig', 'mlModelConfig', 'llmPromptConfig', 'subflowConfig']) {
          if (data[key]) { Object.assign(data, data[key]); delete data[key]; }
        }
        return { id: n.id, type: n.type || n.node_type, data };
      }),
      edges: (def.edges || []).map((e: any) => ({ id: e.id, source: e.source, target: e.target })),
    };
  }

  return engineSteps(def);
}

export default router;
