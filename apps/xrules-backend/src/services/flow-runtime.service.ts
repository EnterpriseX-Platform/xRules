// Synchronous in-process flow runner used by RULE_FLOW rules.
//
// Walks the graph topologically from the input node and accumulates a
// "context" map across nodes. Supported node kinds:
//
//   - input          — seed the context with the rule input
//   - output         — terminate and return whatever's in the context
//                      (or, if data.pick is set, just that key)
//   - ruleCall       — DR.solve(data.ruleSlug, mappedInput) → context[data.outputAs]
//   - assign         — set context[data.target] = eval(data.expression, context)
//   - transform      — like assign but writes into a sub-object via data.target path
//   - branch         — eval data.condition; pick "true" / "false" branch edge
//
// Anything else is a no-op (visited but doesn't change context). This lets us
// render fancy node palettes in the UI without breaking execution.

import { evalExpression, holds } from './sandbox.service.js';
import * as strategy from './strategy.js';
import * as datasets from '../data/datasets-runtime.js';
import { checkFile, type Finding, type TemplateSpec } from '../data/files.js';
import { prisma } from '../config/database.js';
import { callerText, failedSteps, isServing, REFUSALS, StepFailedError } from '../platform/served.js';
import { NoDecisionDateError } from '../platform/decision-day.js';
import { enterCall, isCallLoop, ownItem } from '../platform/call-chain.js';
import { assertKey, isEmptyKey } from '../platform/empty-key.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { safeFetch } from '../utils/safe-fetch.js';
import { assertModelReach, assertReach, deeper, tooDeep, type Run } from '../platform/scope.js';
import { leaveOut, rehearsing, sendsWhat } from '../platform/reach-out.js';
import { isFresh } from '../platform/fresh.js';
import { keepValue, keptValue } from '../platform/kept-values.js';
import { bought, tallied, type Tally } from '../platform/outside-calls.js';
import { limitsIn } from '../platform/limits-run.js';

// Decision-flow data nodes (Data Layer):
//   enrich    { dataset, forEach?: "input.items", key: ["{{item.itemCode}}","{{input.context.fiscalYear}}"],
//               writeTo: "ref.standardPrice" (relative to item, or ctx path when no forEach),
//               timeoutMs?: 500, ruleCodes?: ["TOR-4.4.1.3"] }   — on failure the listed rules are SKIPPED
//   filecheck { files: "input.files", ruleCode?: "TOR-4.4.1.7" }   — each file names its templateCode
//   findings  { }                                                  — output: { passed, summary, findings, lineage }
// A ruleCall with data.ruleCode collects findings from the rule's output:
//   output.findings[]  or  output.pass === false / output.valid === false (+ message, severity, lineId, field)
export interface FlowOptions {
  projectId?: string;
  /** the person the flow runs for, and how far down a chain of rules and flows it is (platform/scope.ts Run) */
  userId?: string;
  depth?: number;
  /** run another (published) flow by slug — used by the callDecisionFlow step */
  callFlow?: (slug: string, input: any) => Promise<any>;
  /** collect a step-by-step trace (Rule Trace) */
  trace?: TraceStep[];
  /** internal: run one branch of a Parallel from this step on the given context, up to its Join */
  __branch?: { start: string; ctx: Record<string, any>; seen: string[] };
  /** internal: counts the priced calls of this graph (platform/outside-calls.ts) */
  __calls?: Tally;
}

// ---------------------------------------------------------------- Rule Trace
export interface TraceStep {
  seq: number; nodeId: string; kind: string; label?: string;
  status: 'ok' | 'skipped' | 'error'; ms: number;
  input?: any; output?: any; note?: string; children?: TraceStep[];
}
const MAX_TRACE_VALUE = 4000;
export function clip(v: any): any {
  if (v === undefined) return undefined;
  try { const s = JSON.stringify(v); return s.length > MAX_TRACE_VALUE ? { __truncated: true, preview: s.slice(0, MAX_TRACE_VALUE) } : v; } catch { return String(v); }
}
/** Readable step name when the node has no label: rule code + slug, data set, sub-flow, etc. */
function stepLabel(node: any): string | undefined {
  const d = node?.data ?? {};
  if (d.label) return d.label;
  if (d.ruleSlug || d.ruleId) return [d.ruleCode, d.ruleSlug ?? d.ruleAlias].filter(Boolean).join(' · ') || undefined;
  if (d.dataset) return `Look up ${d.dataset}`;
  if (d.flowSlug) return d.flowSlug;
  if (d.ruleCode) return d.ruleCode;
  return undefined;
}
/** The steps of a product that failed to decide, for the Rule Trace: which one failed and what the others worked out. */
function decisionSteps(trace: any[]): TraceStep[] {
  return (trace || []).map((x: any, i: number) => {
    const bad = failedSteps([x]);
    return { seq: i + 1, nodeId: String(x.id), kind: 'step', label: x.name, ms: 0, status: x.skipped ? 'skipped' as const : bad.length ? 'error' as const : 'ok' as const,
      ...(x.output !== undefined && { output: clip(x.output) }), ...((bad.length || x.skipped) && { note: x.skipped || bad.map(b => b.message).join('; ') }) };
  });
}
const releaseIn = (r: any) => (r?.id ? { releaseId: r.id, ...(r.environment && { releaseEnv: r.environment }) } : {});
function pushTrace(opts: FlowOptions, node: any, kind: string, t0: number, status: TraceStep['status'], extra: Partial<TraceStep> = {}) {
  if (!opts.trace) return;
  opts.trace.push({ seq: opts.trace.length + 1, nodeId: node.id, kind, label: stepLabel(node), status, ms: Date.now() - t0, ...extra,
    input: clip(extra.input), output: clip(extra.output) });
}

/** Marker returned by the apiResponse step */
export interface ApiResponse { __apiResponse: true; status: number; body: any; headers?: Record<string, string> }

interface DataCtx { findings: Finding[]; lineage: Record<string, string>; stale: string[]; skipRules: Set<string> }
function dataCtx(ctx: any): DataCtx {
  if (!ctx.__data) Object.defineProperty(ctx, '__data', { value: { findings: [], lineage: {}, stale: [], skipRules: new Set() }, enumerable: false, writable: true });
  return ctx.__data;
}

const runOf = (o: FlowOptions): Run => ({ projectId: o.projectId, userId: o.userId, depth: o.depth });
/** The flow's project; without one a step that names something of a project does not run. */
function home(o: FlowOptions, step: string): string { if (!o.projectId) throw new Error(`${step} needs a project`); return o.projectId; }
/** A data set may sit in another project of the organization: the person the flow runs for must be able to open that one. */
async function assertDataset(slug: string, o: FlowOptions) {
  if (!o.projectId || !o.userId) return;
  const d = await datasets.findDataset(o.projectId, slug);
  if (d) await assertReach(d.projectId, runOf(o), `Data Set '${slug}'`);
}
/** Run a product for a flow: one of the flow's own organization only. */
async function decideProduct(topicId: string, input: any, o: FlowOptions, cacheMs?: number): Promise<any> {
  const name = await ownItem('topic', o.projectId, topicId); const run = deeper(runOf(o));
  const { decide, forget } = await import('../platform/experiments.js'); if (isFresh()) forget(topicId);   // a test run asks again whether a challenger runs
  return enterCall({ kind: 'product', id: topicId, name }, () => decide(topicId, input, { ...(cacheMs !== undefined && { cacheMs }), run }));
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(new Error(`timeout after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t));
}

async function runEnrich(data: any, ctx: any, opts: FlowOptions) {
  const dc = dataCtx(ctx);
  if (!opts.projectId) throw new Error('enrich needs a project');
  const items: any[] = data.forEach ? (readPath(ctx, String(data.forEach)) || []) : [null];
  const timeoutMs = Number(data.timeoutMs || process.env.XRULES_LOOKUP_TIMEOUT_MS || 2000);   // per lookup; a miss becomes a SKIPPED finding
  try {
    await assertDataset(String(data.dataset), opts);
    await withTimeout(Promise.all(items.map(async (item) => {
      const scope = item === null ? ctx : { ...ctx, item };
      const key = (data.key || []).map((k: string) => { const v = renderTemplate(k, scope); return v == null ? '' : String(v).trim(); }).join('|');
      const r = await datasets.lookup(opts.projectId!, String(data.dataset), key);
      dc.lineage[String(data.dataset)] = r.snapshotAt || '';
      if (r.stale && !dc.stale.includes(String(data.dataset))) dc.stale.push(String(data.dataset));
      const val = r.found ? r.data : null;
      if (item === null) setPath(ctx, String(data.writeTo || data.dataset), val);
      else setPath(item, String(data.writeTo || data.dataset), val);
    })), timeoutMs);
  } catch (e: any) {
    for (const rc of data.ruleCodes || []) {
      dc.skipRules.add(rc);
      dc.findings.push({ ruleCode: rc, severity: 'SKIPPED', message: `Not checked: could not read ${data.dataset} (${e.message})` });
    }
  }
}

async function runFileCheck(data: any, ctx: any, opts: FlowOptions) {
  const dc = dataCtx(ctx);
  const files: any[] = readPath(ctx, String(data.files || 'input.files')) || [];
  const ruleCode = data.ruleCode || 'TOR-4.4.1.7';
  for (const f of files) {
    if (!f?.templateCode) continue;
    // own project first, then any project in the tenant (templates usually live in the Integration hub)
    const tpl = opts.projectId ? (await prisma.fileTemplate.findUnique({ where: { projectId_code: { projectId: opts.projectId, code: String(f.templateCode) } } }))
      ?? (await prisma.fileTemplate.findFirst({ where: { code: String(f.templateCode), project: { workspace: { projects: { some: { id: opts.projectId } } } } } })) : null;
    if (!tpl) { dc.findings.push({ ruleCode, severity: 'SKIPPED', fileId: f.fileId, message: `Template ${f.templateCode} not found, file not checked` }); continue; }
    dc.lineage[`template:${tpl.code}`] = `v${tpl.version}`;
    dc.findings.push(...await checkFile(f, tpl.code, tpl.spec as unknown as TemplateSpec, ruleCode));
  }
}

function collectRuleFindings(data: any, out: any, ctx: any) {
  if (!data.ruleCode) return;
  const dc = dataCtx(ctx);
  const sev = (data.severity || 'ERROR').toUpperCase();
  const list: any[] = Array.isArray(out?.findings) ? out.findings
    : Array.isArray(out) ? out.filter((o: any) => o && (o.pass === false || o.valid === false))
    : (out && (out.pass === false || out.valid === false)) ? [out] : [];
  for (const f of list) dc.findings.push({ ruleCode: f.ruleCode || data.ruleCode, severity: (f.severity || sev).toUpperCase(), message: f.message || `Failed rule ${data.ruleCode}`, lineId: f.lineId, field: f.field, fileId: f.fileId, ref: f.ref });
}

function findingsOutput(ctx: any) {
  const dc = dataCtx(ctx);
  const order: Record<string, number> = { ERROR: 0, WARNING: 1, SKIPPED: 2, INFO: 3 };
  const findings = [...dc.findings].sort((a, b) => (order[a.severity] ?? 9) - (order[b.severity] ?? 9));
  const summary = { error: 0, warning: 0, skipped: 0 } as Record<string, number>;
  for (const f of findings) { const k = f.severity.toLowerCase(); summary[k] = (summary[k] || 0) + 1; }
  return { passed: summary.error === 0, summary, findings, lineage: { datasets: dc.lineage, stale: dc.stale } };
}

// For a rule call: if an enrich step failed for this rule, skip it.
function shouldSkip(data: any, ctx: any) { return !!data.ruleCode && dataCtx(ctx).skipRules.has(data.ruleCode); }

interface FlowGraph {
  nodes: Array<{ id: string; type?: string; data?: any }>;
  edges: Array<{ id?: string; source: string; target: string; sourceHandle?: string; label?: string }>;
}

type SolveFn = (slugOrId: string, input: any) => Promise<any>;

// In an API flow the input is the whole request; a rule without an input map gets its data —
// path parameters, query and JSON body merged — not the envelope.
function ruleInput(input: any): any {
  const isRequest = input && typeof input === 'object' && 'body' in input && 'headers' in input;
  if (!isRequest) return input;
  const body = input.body && typeof input.body === 'object' && !Array.isArray(input.body) ? input.body : {};
  return { ...(input.params || {}), ...(input.query || {}), ...body };
}

const TEMPLATE_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

// "{{input.amount}}" / "{{customer.tier}}" → value from context
function renderTemplate(tpl: any, ctx: Record<string, any>): any {
  if (typeof tpl !== 'string') return tpl;
  // If the entire string is one expression, return the typed value (number, object, …)
  const m = tpl.match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
  if (m) return readPath(ctx, m[1].trim());
  // "$result.decision" — the whole value is one reference (same as "{{result.decision}}")
  const d = tpl.match(/^\$([A-Za-z_][\w]*(?:\.[\w]+)*)$/);
  if (d) return readPath(ctx, d[1]);
  // Otherwise interpolate into a string
  return tpl.replace(TEMPLATE_RE, (_, path) => {
    const v = readPath(ctx, path.trim());
    return v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  });
}

// own fields only: what every object inherits (its constructor) is not data
const own = (o: any, k: string) => (o !== null && o !== undefined && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined);
function readPath(obj: any, path: string): any {
  const parts = path.split('.');
  let cur = obj;
  for (const p of parts) {
    if (cur == null) return undefined;
    // a rule that returns one matching row gives [ {…} ] — "result.decision" reads into that row
    if (Array.isArray(cur) && !/^\d+$/.test(p)) cur = cur.length === 1 ? cur[0] : cur.map((x: any) => own(x, p));
    if (Array.isArray(cur) && !/^\d+$/.test(p)) return cur;
    cur = own(cur, p);
  }
  return cur;
}

function renderObject(o: any, ctx: Record<string, any>): any {
  if (o === null || o === undefined) return o;
  if (typeof o === 'string') return renderTemplate(o, ctx);
  if (Array.isArray(o)) return o.map(x => renderObject(x, ctx));
  if (typeof o === 'object') {
    const out: any = {};
    for (const [k, v] of Object.entries(o)) out[k] = renderObject(v, ctx);
    return out;
  }
  return o;
}

/** The address and headers of a Call API step that goes over a connection of the project. What the flow puts into the path stays one piece of it. */
async function overConnection(project: string, data: any, ctx: Record<string, any>) {
  const { resolveBySlug } = await import('./connections.service.js'); const { httpRequest } = await import('../data/connectors.js');
  const path = String(data.url || '').replace(TEMPLATE_RE, (_m, p) => { const v = readPath(ctx, String(p).trim()); return v === undefined || v === null ? '' : encodeURIComponent(typeof v === 'string' ? v : JSON.stringify(v)); });
  const headers = data.headers && typeof data.headers === 'object' ? data.headers : {};
  return httpRequest(await resolveBySlug(project, String(data.connection)), path, headers);
}

/** A product decided by a step: one of the same organization, and a link of the call chain (its own flows may not lead back to it). */
// messages sent out of a flow never hold it, or the server, longer than this
const NOTICE_MS = 10_000;
// a step is tried again a few times (the editor offers 5), not for ever
const MAX_RETRIES = 10;

export const runFlow = (graph: FlowGraph, input: any, solve: SolveFn, opts: FlowOptions = {}): Promise<any> =>
  tallied(graph, calls => walk(graph, input, solve, { ...opts, __calls: calls }));

async function walk(graph: FlowGraph, input: any, solve: SolveFn, opts: FlowOptions): Promise<any> {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new Error('Flow has no graph');
  }
  const nodeById = new Map<string, any>();
  for (const n of graph.nodes) nodeById.set(n.id, n);

  const childrenOf = new Map<string, Array<{ target: string; sourceHandle?: string }>>();
  for (const e of graph.edges) {
    const arr = childrenOf.get(e.source) || [];
    arr.push({ target: e.target, sourceHandle: e.sourceHandle });
    childrenOf.set(e.source, arr);
  }

  const start = opts.__branch ? nodeById.get(opts.__branch.start) : graph.nodes.find(n => ['input', 'apiinput', 'trigger'].includes(String(n.type || n.data?.kind || '').toLowerCase()));
  if (!start) throw new Error('Flow has no input node');

  const ctx: Record<string, any> = opts.__branch ? { ...opts.__branch.ctx } : { input };
  if (opts.__branch && (opts.__branch.ctx as any).__data) Object.defineProperty(ctx, '__data', { value: (opts.__branch.ctx as any).__data, enumerable: false, writable: true });
  let cur: any = start;
  // a line of a Parallel knows the steps before it: one that leads back to its Parallel would start it again without end
  const visited = new Set<string>(opts.__branch?.seen);
  const attempts = new Map<string, number>();
  const MAX_STEPS = 200;

  for (let step = 0; step < MAX_STEPS; step++) {
    if (!cur) break;
    if (visited.has(cur.id)) {
      throw new Error(`Flow has a cycle at node '${cur.id}'`);
    }
    visited.add(cur.id);

    const kind = String(cur.type || cur.data?.kind || '').toLowerCase();
    const data = cur.data || {};
    if (opts.__branch && (kind === 'merge' || kind === 'join')) return { __branchCtx: ctx, __joinId: cur.id };
    opts.__calls?.reached.add(cur.id);

    let pickedHandle: string | undefined;
    const t0 = Date.now();
    let stepOut: any = undefined; let stepStatus: TraceStep['status'] = 'ok'; let stepNote: string | undefined;
    // in a simulation a step that writes or sends is named in the result, not performed
    const left = () => {
      const what = rehearsing() ? sendsWhat(cur) : null; if (!what) return false;
      leaveOut(stepLabel(cur) || cur.id, what); stepStatus = 'skipped'; stepNote = 'not performed in a simulation'; return true;
    };

    try {
    switch (kind) {
      case 'input':
        // Already seeded ctx.input; nothing to do.
        break;

      case 'findings': {
        const out = findingsOutput(ctx);
        pushTrace(opts, cur, kind, t0, 'ok', { output: out.summary });
        return out;
      }

      case 'trigger':
      case 'apiinput':
        stepOut = { params: ctx.input?.params, query: ctx.input?.query };
        break;

      case 'apiresponse': {
        // fields picked on screen: [{ name: "decision", from: "result.decision" }]
        const everything = data.mode === 'all';
        const picked = !everything && Array.isArray(data.fields) && data.fields.some((f: any) => f?.name && f?.from)
          ? Object.fromEntries(data.fields.filter((f: any) => f?.name && f?.from).map((f: any) => [f.name, readPath(ctx, String(f.from))]))
          : undefined;
        if (data.envelope && !ctx.envelope) ctx.envelope = (await import('../platform/gateway-flow.js')).envelope(ctx);
        const body = data.from ? readPath(ctx, String(data.from)) : picked ?? (!everything && data.body !== undefined && data.body !== '' ? renderObject(data.body, ctx) : (ctx.__data ? findingsOutput(ctx) : (() => { const { input: _i, ...rest } = ctx; return rest; })()));
        const resp: ApiResponse = { __apiResponse: true, status: Number(data.status || 200), body, headers: data.headers };
        pushTrace(opts, cur, kind, t0, 'ok', { output: { status: resp.status } });
        return resp;
      }

      case 'calldecisionflow': {
        if (!opts.callFlow) throw new Error('callDecisionFlow is not available here');
        const slug = data.flow || data.flowSlug;
        if (!slug) throw new Error(`callDecisionFlow node '${cur.id}' needs data.flow`);
        const mapped = data.inputMap ? renderObject(data.inputMap, ctx) : ctx.input?.body ?? ctx.input;
        const sub: TraceStep[] = [];
        const out = await opts.callFlow(String(slug), mapped);
        ctx[data.outputAs || 'decision'] = out;
        stepOut = { passed: out?.passed, summary: out?.summary };
        if (sub.length) stepNote = `${sub.length} steps`;
        break;
      }

      case 'decisionengine':
        if (data.mode === 'rules' || data.mode === 'scorecard') {
          // Library rules in order: each answer joins the next rule's input and the box's answer
          let mapped = data.inputMap ? renderObject(data.inputMap, ctx) : ruleInput(ctx.input);
          let answer: any = {};
          for (const slug of (data.rules || [])) {
            const o = await solve(String(slug), mapped);
            const flat = Array.isArray(o) && o.length === 1 ? o[0] : o;
            if (flat && typeof flat === 'object' && !Array.isArray(flat)) { answer = { ...answer, ...flat }; mapped = { ...mapped, ...flat }; }
            else answer[String(slug).split('/').pop()!.replace(/-/g, '_')] = flat;
          }
          ctx[data.outputAs || 'decision'] = answer;
          stepOut = answer;
          break;
        }
      // falls through: a product
      case 'topiccall': {
        // run a topic (all its steps) on the request body; the answer lands in ctx[outputAs]
        // a gateway's Product decision runs the product Route by product picked
        const topicId = data.topicId || data.topic || ctx.route?.topicId;
        if (!topicId) throw new Error(`topicCall node '${cur.id}' needs data.topicId`);
        let mapped = data.inputMap ? renderObject(data.inputMap, ctx) : ctx.input?.body ?? ctx.input;
        // fields found by an earlier step (e.g. the gateway's Enrich) join the request
        if (data.merge && ctx[data.merge] && typeof ctx[data.merge] === 'object' && !Array.isArray(ctx[data.merge])) mapped = { ...mapped, ...ctx[data.merge] };
        // a product's own extra rules before its decision; their answers join the request
        for (const slug of ctx.route?.before || []) { const o = await solve(String(slug), mapped); if (o && typeof o === 'object' && !Array.isArray(o)) mapped = { ...mapped, ...o }; }
        // a running champion / challenger split on the product decides which side answers (recorded per call);
        // a served decision with a failed step throws here: the flow stops, or takes this step's "If it fails" line
        const r: any = await decideProduct(String(topicId), mapped, opts, Number(data.cacheMs ?? 10_000));
        ctx[data.outputAs || 'decision'] = r.output;
        if (r.release) ctx.release = r.release;
        for (const slug of ctx.route?.after || []) { const o = await solve(String(slug), { ...mapped, ...r.output }); if (o && typeof o === 'object' && !Array.isArray(o)) ctx[data.outputAs || 'decision'] = { ...ctx[data.outputAs || 'decision'], ...o }; }
        const failed = (r.trace || []).filter((x: any) => x.error);
        if (failed.length) { stepStatus = 'error'; stepNote = failed.map((x: any) => `${x.name}: ${x.error}`).join('; '); }
        stepOut = { topicId: String(topicId), outcome: r.output?.outcome, reason: r.output?.reason, ...(r.experiment ? { arm: r.experiment.arm } : {}), ...releaseIn(r.release), ...limitsIn(r.trace) };
        break;
      }

      case 'routeproduct': {
        const gw = await import('../platform/gateway-flow.js'); if (isFresh()) gw.invalidateGateway();
        const r = await gw.route(opts.projectId, ctx.input);
        if (r.stop) { pushTrace(opts, cur, kind, t0, 'ok', { output: { status: 400 } }); return r.stop; }
        ctx.route = r.route; stepOut = { product: r.route!.product };
        break;
      }

      case 'validate': {
        const gw = await import('../platform/gateway-flow.js');
        const stop = gw.check(ctx.route, ctx.input?.body, (ctx.__fired || []).slice(-1)[0]?.branch);
        if (stop) { pushTrace(opts, cur, kind, t0, 'ok', { output: { status: 400 } }); return stop; }
        break;
      }

      case 'decisionlog': {
        // the run itself is recorded with the call; a webhook, when set, gets the envelope (not awaited)
        const gw = await import('../platform/gateway-flow.js');
        ctx.envelope = gw.envelope(ctx);
        if (data.webhook && !left()) safeFetch(String(data.webhook), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ctx.envelope), signal: AbortSignal.timeout(NOTICE_MS) }).catch(() => {});
        stepOut = { product: ctx.envelope.product, outcome: ctx.envelope.outcome, ...(ctx.__fired ? { branches: ctx.__fired.map((f: any) => `${f.step}: ${f.branch}`) } : {}) };
        break;
      }

      case 'lookup': {
        // single key lookup into a Data Set: { dataset, key: [...templates], outputAs }
        const project = home(opts, 'lookup'); await assertDataset(String(data.dataset), opts);
        const key = (data.key || []).map((k: string) => { const v = renderTemplate(k, ctx); return v == null ? '' : String(v).trim(); }).join('|');
        bought(opts.__calls, cur);
        const r = await datasets.lookup(project, String(data.dataset), key);
        dataCtx(ctx).lineage[String(data.dataset)] = r.snapshotAt || '';
        ctx[data.outputAs || 'found'] = r.found ? r.data : null;
        stepOut = { key, found: r.found };
        break;
      }

      case 'enrich':
        await runEnrich(data, ctx, opts);
        break;

      case 'filecheck':
        await runFileCheck(data, ctx, opts);
        break;

      case 'output': {
        pushTrace(opts, cur, kind, t0, 'ok');
        if (ctx.__data && !data.pick && !data.return) return findingsOutput(ctx);
        if (data.pick) return readPath(ctx, String(data.pick));
        // If output node has explicit return shape, render it
        if (data.return) return renderObject(data.return, ctx);
        // Default: drop the original input, return everything else
        const { input: _drop, ...rest } = ctx;
        return rest;
      }

      case 'rulecall': {
        const slug = data.ruleSlug || data.rule || data.slug;
        if (!slug) throw new Error(`ruleCall node '${cur.id}' missing data.ruleSlug`);
        if (shouldSkip(data, ctx)) { stepStatus = 'skipped'; stepNote = 'reference data not available'; break; }
        const mappedInput = data.inputMap ? renderObject(data.inputMap, ctx) : ruleInput(ctx.input);
        const out = await solve(String(slug), mappedInput);
        const key = data.outputAs || slug.toString().replace(/-/g, '_');
        ctx[key] = out;
        collectRuleFindings(data, out, ctx);
        stepOut = out;
        break;
      }

      case 'http': {
        // { method, url, body?, outputAs } — url and body may use {{...}} from the flow; the JSON reply is kept
        if (!data.url && !data.connection) throw new Error(`HTTP step '${cur.id}' has no URL`);
        if (left()) { ctx[data.outputAs || 'http'] = null; break; }
        const method = String(data.method || 'GET').toUpperCase();
        // over a connection of the project the step holds a path; the address and the token stay in the connection, read at the moment of the call
        const over = data.connection ? await overConnection(home(opts, 'Call API'), data, ctx) : null;
        const url = over?.url ?? renderTemplate(String(data.url), ctx);
        const body = method === 'GET' || data.body == null ? undefined
          : typeof data.body === 'string' ? renderTemplate(data.body, ctx) : JSON.stringify(renderObject(data.body, ctx));
        // errors name the address without its user, password and query string: those can hold a key or a customer's id
        const shown = over?.shown ?? url.replace(/^(\w+:\/\/)[^/@]*@/, '$1').replace(/[?#].*$/, '');
        const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), Number(data.timeoutMs) || 10_000);
        const undo = bought(opts.__calls, cur);
        try {
          const r = await safeFetch(url, over ? { method, body, signal: ac.signal, headers: over.headers, redirect: 'manual' } : { method, body, signal: ac.signal, headers: { 'Content-Type': 'application/json', ...(data.headers || {}) } }, { tls: over?.tls })
            .catch(e => { if (e instanceof ValidationError) undo(); throw e; });   // refused before it was sent
          const text = await r.text();
          let parsed: any = text; try { parsed = JSON.parse(text); } catch {}
          if (!r.ok) throw new Error(`HTTP step '${cur.id}': ${method} ${shown} answered ${r.status}`);
          ctx[data.outputAs || 'http'] = parsed;
          stepOut = { status: r.status };
        } catch (e: any) {
          throw e?.name === 'AbortError' ? new Error(`HTTP step '${cur.id}': ${method} ${shown} timed out`) : e;
        } finally { clearTimeout(timer); }
        break;
      }

      case 'items': if (data.dataset) await assertDataset(String(data.dataset), opts); stepOut = await strategy.items(data, ctx, opts.projectId); break;
      case 'screen': stepOut = strategy.filter(data, ctx, stepLabel(cur) || 'Filter'); break;
      case 'score': stepOut = await strategy.score(data, ctx, solve); break;
      case 'rank': stepOut = strategy.rank(data, ctx); break;
      case 'pick': stepOut = strategy.pick(data, ctx, stepLabel(cur) || 'Pick'); break;

      case 'assign':
      case 'transform': {
        if (!data.target || !data.expression) break;
        const val = evalExpression(String(data.expression), { ...ctx, Math, Date, JSON });
        // Allow dotted target ("subtotal" or "result.score")
        setPath(ctx, String(data.target), val);
        break;
      }

      case 'scorecard': {
        const slug = data.rule || data.ruleSlug;
        if (!slug) throw new Error(`Scorecard step '${stepLabel(cur) || cur.id}' has no scorecard`);
        const o = await solve(String(slug), data.inputMap ? renderObject(data.inputMap, ctx) : ruleInput(ctx.input));
        ctx[data.outputAs || 'score'] = Array.isArray(o) && o.length === 1 ? o[0] : o; stepOut = ctx[data.outputAs || 'score'];
        break;
      }

      case 'nextbestoffer': {
        // ranked offers for the customer: eligibility, propensity × value − cost + lever, top N within contact limits
        if (!data.setId) throw new Error(`Next best offer step '${stepLabel(cur) || cur.id}' has no offer set`);
        const customer = data.from ? readPath(ctx, String(data.from)) : (ctx.input?.body ?? ctx.input);
        await ownItem('model', opts.projectId, String(data.setId));
        const { decide } = await import('../platform/adaptive.js');
        const r = await decide(String(data.setId), customer || {}, { record: data.record !== false && !left(), run: runOf(opts) });
        ctx[data.outputAs || 'offers'] = r; stepOut = { decisionId: r.decisionId, offered: r.offers.map((o: any) => o.offer) };
        break;
      }

      case 'model': {
        // a published model on one row: the request, or the fields mapped on screen
        if (!data.model) throw new Error(`Model step '${stepLabel(cur) || cur.id}' has no model`);
        if (!opts.projectId) throw new Error('A model step needs a project');
        const row = Array.isArray(data.fields) && data.fields.length
          ? Object.fromEntries(data.fields.filter((f: any) => f?.name).map((f: any) => [f.name, readPath(ctx, String(f.from || `input.body.${f.name}`))]))
          : (ctx.input?.body ?? ctx.input);
        await assertModelReach(runOf(opts), String(data.model));
        const { predict } = await import('../platform/ml.js');
        const r: any = await predict(home(opts, 'model'), String(data.model), [row]);
        const first = { ...(r?.results?.[0] || {}), model: r?.model, version: r?.version };
        ctx[data.outputAs || 'model'] = first; stepOut = first;
        break;
      }

      case 'calculation': {
        // [{ name, expression }] in order; each result can be used by the next
        const out: any = { ...(ctx[data.outputAs || 'calc'] || {}) };
        for (const c of (data.items || [])) {
          if (!c?.name || !c?.expression) continue;
          out[c.name] = evalExpression(String(c.expression), { ...ctx, ...out, [data.outputAs || 'calc']: out, Math, Date, JSON });
        }
        ctx[data.outputAs || 'calc'] = out; stepOut = out;
        break;
      }

      case 'setvalues': {
        // [{ name, from?, value? }]: copy a field or set a fixed value
        const out: any = { ...(ctx[data.outputAs || 'values'] || {}) };
        for (const f of (data.fields || [])) {
          if (!f?.name) continue;
          out[f.name] = f.from ? readPath(ctx, String(f.from)) : f.value;
        }
        ctx[data.outputAs || 'values'] = out; stepOut = out;
        break;
      }

      case 'dblookup': {
        // one query on a connection; {{...}} in the query come from the flow as parameters; the first row (or all rows) is kept
        if (!data.connection || !data.sql) { if (data.optional) { stepStatus = 'skipped'; stepNote = 'not set up'; break; } throw new Error(`Data lookup '${stepLabel(cur) || cur.id}' needs a connection and a query`); }
        if (left()) { ctx[data.outputAs || 'found'] = null; break; }
        const { resolveBySlug } = await import('./connections.service.js');
        const { query } = await import('../data/connectors.js');
        const rc = await resolveBySlug(home(opts, 'Data lookup'), String(data.connection));
        const params: any[] = [];
        const sql = String(data.sql).replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_m: string, p: string) => { params.push(readPath(ctx, p)); return rc.type === 'oracle' ? `:${params.length}` : rc.type === 'mysql' ? '?' : `$${params.length}`; });
        const most = data.many ? Math.min(Math.max(1, Math.floor(Number(data.maxRows)) || 1000), 50_000) : 1;
        bought(opts.__calls, cur);
        const rows = await query(rc, sql, params, data.many ? most + 1 : 1, Number(data.timeoutMs) || 5000);
        // part of the rows would give an answer that looks whole
        if (data.many && rows.length > most) throw new Error(`Data lookup '${stepLabel(cur) || cur.id}' found more than ${most.toLocaleString('en-US')} rows, the most it keeps. Narrow the query, or raise that number in the step`);
        ctx[data.outputAs || 'found'] = data.many ? rows : rows[0] ?? null; stepOut = { rows: rows.length };
        break;
      }

      case 'dbwrite': {
        // one row to a table: [{ column, from | value }], upsert on key columns when given
        if (!data.connection || !data.table) { if (data.optional) { stepStatus = 'skipped'; stepNote = 'not set up'; break; } throw new Error(`Write to database '${stepLabel(cur) || cur.id}' needs a connection and a table`); }
        const row = Object.fromEntries((data.fields || []).filter((f: any) => f?.column).map((f: any) => [f.column, f.from ? readPath(ctx, String(f.from)) : f.value]));
        assertKey(String(stepLabel(cur) || cur.id), data, row);   // a simulation says it too
        if (left()) break;
        const { resolveBySlug } = await import('./connections.service.js');
        const { writeRows } = await import('../data/writers.js');
        const rc = await resolveBySlug(home(opts, 'Write to database'), String(data.connection));
        const n = await writeRows(rc, String(data.table), [row], { key: data.key?.length ? data.key : undefined });
        stepOut = { written: n };
        break;
      }

      case 'split': {
        // champion / challenger: a share of requests, by a stable key, goes the challenger way
        const share = Math.max(0, Math.min(100, Number(data.percent ?? 10)));
        const key = String(data.key ? readPath(ctx, String(data.key)) : JSON.stringify(ctx.input?.body ?? ''));
        let hsh = 0; for (let i = 0; i < key.length; i++) hsh = (hsh * 31 + key.charCodeAt(i)) >>> 0;
        const challenger = (hsh % 100) < share;
        pickedHandle = challenger ? 'challenger' : 'champion';
        ctx.arm = challenger ? 'Challenger' : 'Champion';
        (ctx.__fired = ctx.__fired || []).push({ step: data.label || 'Split', branch: ctx.arm });
        stepOut = { arm: ctx.arm };
        break;
      }

      case 'switch': {
        // one value, a line per value it can have, "Otherwise" for the rest
        const v = readPath(ctx, String(data.value || 'input.body.product'));
        const hit = (data.cases || []).find((c: any) => c && String(c.equals).split(',').map((x: string) => x.trim().toLowerCase()).includes(String(v ?? '').trim().toLowerCase()));
        pickedHandle = hit ? String(hit.id) : 'else';
        (ctx.__fired = ctx.__fired || []).push({ step: data.label || 'Switch', branch: hit ? (hit.label || hit.equals) : 'Otherwise' });
        stepOut = { value: v, branch: hit ? (hit.label || hit.equals) : 'Otherwise' };
        break;
      }

      case 'wait': {
        const ms = Math.min(30_000, Math.max(0, Number(data.ms) || 0));
        await new Promise(r => setTimeout(r, ms)); stepOut = { waited: ms };
        break;
      }

      case 'stop': {
        // end the flow here: an API answers with the status and body set here, other flows return the body
        const body = data.from ? readPath(ctx, String(data.from)) : data.body !== undefined ? renderObject(data.body, ctx) : (() => { const { input: _i, ...rest } = ctx; return rest; })();
        pushTrace(opts, cur, kind, t0, 'ok', { output: { status: data.status } });
        if (opts.__branch) return { __branchCtx: ctx };
        return data.status ? ({ __apiResponse: true, status: Number(data.status), body } as ApiResponse) : body;
      }

      case 'decisiontable': {
        // rows of when → set values; first match (or every match, later rows win)
        const scope = { ...ctx, Math, Date, JSON };
        const rows: any[] = (data.rows || []).filter((r: any) => r);
        const hits = rows.filter(r => { if (!String(r.when || '').trim()) return true; return holds(String(r.when), scope); });
        const used = data.hit === 'all' ? hits : hits.slice(0, 1);
        const out: any = {}; for (const r of used) for (const f of (r.set || [])) if (f?.name) out[f.name] = f.from ? readPath(ctx, String(f.from)) : f.value;
        ctx[data.outputAs || 'table'] = out; stepOut = { matched: used.length, ...out };
        break;
      }

      case 'filterlist': {
        const list = readPath(ctx, String(data.from || 'input.body.items'));
        if (!Array.isArray(list)) throw new Error(`Filter list '${stepLabel(cur) || cur.id}': ${data.from || 'input.body.items'} is not a list`);
        const kept = list.filter(x => { if (!data.where) return true; return holds(String(data.where), { ...(typeof x === 'object' ? x : {}), item: x, Math, Date, JSON }); });
        ctx[data.outputAs || 'kept'] = kept; stepOut = { from: list.length, kept: kept.length };
        break;
      }

      case 'sortlist': {
        const list = readPath(ctx, String(data.from || 'input.body.items'));
        if (!Array.isArray(list)) throw new Error(`Sort list '${stepLabel(cur) || cur.id}': ${data.from || 'input.body.items'} is not a list`);
        const by = String(data.by || 'value'); const dir = data.order === 'desc' ? -1 : 1;
        const sorted = [...list].map((x, i) => ({ x, i })).sort((a, b) => { const va = readPath(a.x, by), vb = readPath(b.x, by); const c = (typeof va === 'number' && typeof vb === 'number') ? va - vb : String(va ?? '').localeCompare(String(vb ?? '')); return c * dir || a.i - b.i; }).map(o => o.x);
        const top = data.top ? sorted.slice(0, Number(data.top)) : sorted;
        ctx[data.outputAs || 'sorted'] = top; stepOut = { items: top.length };
        break;
      }

      case 'cache': {
        // keep a value for a while under a key, or read it back (every copy of the server reads the same ones: platform/kept-values.ts)
        // a Studio run of the draft, or a simulation, never leaves a value the API would read
        const key = `${rehearsing() ? 'simulation' : isServing() ? 'served' : 'draft'}|${opts.projectId || ''}|${renderTemplate(String(data.key || ''), ctx)}`;
        if (data.mode === 'set') {
          await keepValue(key, opts.projectId || '', readPath(ctx, String(data.from || 'decision')), Number(data.ttlSeconds) || 300);
          stepOut = { stored: true };
        } else {
          const kept = await keptValue(key);
          ctx[data.outputAs || 'cached'] = kept ? kept.v : null; pickedHandle = kept ? 'hit' : 'miss'; stepOut = { found: !!kept };
          if (kept) opts.__calls?.hits.add(cur.id);
        }
        break;
      }

      case 'notifystep':
      case 'notify': {
        // a webhook (Teams / Slack incoming webhook or any URL) gets the message; not awaited unless asked
        if (!data.url) { stepStatus = 'skipped'; stepNote = 'no address set'; break; }
        if (left()) break;
        const text = renderTemplate(String(data.message || '{{decision.outcome}}'), ctx);
        const p = safeFetch(String(data.url), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, ...(data.withData ? { data: ctx.envelope ?? ctx.decision ?? null } : {}) }), signal: AbortSignal.timeout(NOTICE_MS) });
        if (data.wait) { const r = await p; stepOut = { status: r.status }; } else { p.catch(() => {}); stepOut = { sent: true }; }
        break;
      }

      case 'humantask': {
        // a person has to look: the answer is held as "referred" with the team and the time it is due
        const due = new Date(Date.now() + (Number(data.slaHours) || 24) * 3600_000).toISOString();
        ctx[data.outputAs || 'task'] = { status: 'waiting', team: data.team || null, title: renderTemplate(String(data.title || 'Review'), ctx), due };
        if (ctx.decision && typeof ctx.decision === 'object' && data.refer !== false) ctx.decision = { ...ctx.decision, outcome: data.outcome || 'Refer' };
        stepOut = ctx[data.outputAs || 'task'];
        break;
      }

      case 'condition': {
        // ordered branches, the first that matches wins; each branch is its own out port, "else" when none match
        const branches: any[] = Array.isArray(data.branches) ? data.branches : [];
        const scope = { ...ctx, Math, Date, JSON };
        let hit = branches.find(b => { return b?.condition ? holds(String(b.condition), scope) : false; });
        // a product asked for by another of its addresses: the branch may still name it by the old one
        if (!hit && data.gateway && opts.projectId) hit = await (await import('../platform/gateway-flow.js')).branchFor(opts.projectId, branches, ctx.input);
        pickedHandle = hit ? String(hit.id) : 'else';
        const fired = { step: data.label || 'Condition', branch: hit ? (hit.label || hit.condition) : 'Otherwise' };
        (ctx.__fired = ctx.__fired || []).push(fired);
        // a branch that names a product sends the request to that product's decision
        if (hit?.product) {
          const gw = await import('../platform/gateway-flow.js');
          const r = (await gw.routes(home(opts, 'A branch to a product'))).get(String(hit.product));
          if (r) ctx.route = r; else stepNote = `No product '${hit.product}' on this gateway`;
        }
        if (!hit && data.gateway) {
          const gw = await import('../platform/gateway-flow.js');
          const asked = String(ctx.input?.params?.product ?? ctx.input?.body?.product ?? '');
          ctx.unknownProduct = { error: { code: 'UNKNOWN_PRODUCT', message: asked ? `No product '${asked}' on this gateway` : 'Name the product in the path', products: [...(await gw.routes(home(opts, 'A gateway'))).keys()] } };
        }
        stepOut = { branch: fired.branch, ...(ctx.route ? { product: ctx.route.product } : {}) };
        break;
      }

      case 'branch': {
        const cond = data.condition ? !!evalExpression(String(data.condition), { ...ctx, Math, Date, JSON }) : false;
        pickedHandle = cond ? 'true' : 'false';
        break;
      }

      // Fan-out — children run in parallel, all sharing the same ctx snapshot.
      // Each branch is itself a sub-flow that walks until it hits a `merge`
      // node (or runs out of children). Results are merged back in the order
      // declared in data.merge — or "object" by default (each branch's
      // outputAs key becomes a property on ctx[data.outputAs || 'parallel']).
      case 'parallel':
      case 'fanout': {
        // fan-out: every line out of this step runs at the same time (at most data.limit at once) on a copy of the context;
        // the Join after them decides how long to wait (all / any / first N, timeout) and how answers are merged
        const children = (childrenOf.get(cur.id) || []).filter(c => c.sourceHandle !== 'error');
        if (children.length === 0) break;
        const snapshot: Record<string, any> = { ...ctx };
        // branches share the findings collector only when the flow already collects findings
        if ((ctx as any).__data) Object.defineProperty(snapshot, '__data', { value: (ctx as any).__data, enumerable: false, writable: true });
        const join = findJoinAfter(nodeById, childrenOf, cur.id);
        const jd: any = join?.data || {};
        const need = jd.wait === 'any' ? 1 : jd.wait === 'first' ? Math.max(1, Math.min(children.length, Number(jd.n) || 1)) : children.length;
        const limit = Math.max(1, Number(data.limit) || children.length);
        const branchName = (c: { target: string; sourceHandle?: string }) => stepLabel(nodeById.get(c.target)) || c.target;
        type Res = { name: string; order: number; ok: boolean; added?: any; error?: string; said?: string; e?: any; ms: number };
        const done: Res[] = [];
        const result = await new Promise<Res[]>(resolve => {
          let next = 0; let running = 0; let finished = false;
          const timer = jd.timeoutMs ? setTimeout(() => { finished = true; resolve([...done]); }, Number(jd.timeoutMs)) : null;
          const finish = () => { if (finished) return; finished = true; if (timer) clearTimeout(timer); resolve([...done]); };
          const launch = () => {
            while (!finished && running < limit && next < children.length) {
              const i = next++; const c = children[i]; running++;
              const tb = Date.now();
              walk(graph, null, solve, { ...opts, __branch: { start: c.target, ctx: snapshot, seen: [...visited] } })
                .then((r: any) => {
                  const bctx = r?.__branchCtx || {};
                  const added: any = {};
                  for (const [k, v] of Object.entries(bctx)) if (k !== 'input' && snapshot[k] !== v) added[k] = v;
                  done.push({ name: branchName(c), order: i, ok: true, added, ms: Date.now() - tb });
                })
                .catch((e: any) => done.push({ name: branchName(c), order: i, ok: false, error: String(e?.message || e), said: callerText(e), e, ms: Date.now() - tb }))
                .finally(() => { running--; if (done.filter(x => x.ok).length >= need || done.length === children.length) finish(); else launch(); });
            }
          };
          launch();
        });
        // deterministic: answers in the order of the lines, whatever finished first
        const ok = result.filter(r => r.ok).sort((x, y) => x.order - y.order);
        const failed = result.filter(r => !r.ok).sort((x, y) => x.order - y.order);
        const circle = failed.find(r => tooDeep(r.e)); if (circle) throw circle.e;   // as it is: its code tells the caller what is wrong
        const missing = children.map((c, i) => ({ name: branchName(c), order: i })).filter(x => !result.some(r => r.order === x.order));
        // a line's answer: the one value it made (bookkeeping such as the release or the fired branches left aside)
        const META = new Set(['release', '__fired', 'route', 'envelope', 'arm']);
        const flat = (r: Res) => { const ks = Object.keys(r.added || {}).filter(k => !META.has(k)); return ks.length === 1 ? r.added[ks[0]] : r.added; };
        const strategy = jd.strategy || 'combine';
        const prio: string[] = Array.isArray(jd.priority) ? jd.priority : [];
        const pick = strategy === 'priority' ? [...ok].sort((x, y) => ((prio.indexOf(x.name) + 1) || 999) - ((prio.indexOf(y.name) + 1) || 999))[0]
          : strategy === 'first' ? [...ok].sort((x, y) => x.ms - y.ms)[0] : undefined;
        const combined: any = {}; for (const r of ok) Object.assign(combined, r.added);
        const out = {
          branches: Object.fromEntries(ok.map(r => [r.name, flat(r)])),
          list: ok.map(r => ({ branch: r.name, ...(typeof flat(r) === 'object' && flat(r) ? flat(r) : { value: flat(r) }) })),
          ...(strategy === 'combine' ? { combined } : { picked: pick ? { branch: pick.name, value: flat(pick) } : null }),
          errors: [...failed.map(r => ({ branch: r.name, message: r.said })), ...missing.map(m => ({ branch: m.name, message: jd.timeoutMs && result.length < children.length ? 'did not answer in time' : 'not waited for' }))],
        };
        const key = jd.outputAs || data.outputAs || 'parallel';
        ctx[key] = out;
        if (strategy === 'combine') Object.assign(ctx, combined);
        pushTrace(opts, cur, kind, t0, failed.length ? 'error' : 'ok', { output: { ran: children.length, answered: ok.length, failed: failed.length, waitedFor: need, ms: result.map(r => `${r.name} ${r.ms}ms`) }, note: failed.length ? failed.map(f => `${f.name}: ${f.error}`).join('; ') : undefined });
        // a branch that failed: the Parallel's "If it fails" line when there is one, or stop when the Join says every answer is needed
        const onErr = (childrenOf.get(cur.id) || []).find(c => c.sourceHandle === 'error');
        if (failed.length && onErr) { opts.__calls?.failed.add(cur.id); ctx.error = { step: stepLabel(cur) || cur.id, message: out.errors.map((e: any) => `${e.branch}: ${e.message}`).join('; ') }; cur = nodeById.get(onErr.target); continue; }
        if (failed.length && jd.onError === 'stop') throw Object.assign(new Error(`Parallel: ${failed.map(f => `${f.name}: ${f.error}`).join('; ')}`), { callerText: `Parallel: ${failed.map(f => `${f.name}: ${f.said}`).join('; ')}` });
        if (join) pushTrace(opts, join, 'join', t0, 'ok', { output: { strategy, answered: ok.map(r => r.name) } });
        const after = join ? (childrenOf.get(join.id) || [])[0] : undefined;
        cur = after ? nodeById.get(after.target) : null;
        continue;
      }

      case 'foreach': {
        // run a rule or a flow for every item of a list (at most data.limit at once); answers in the list's order
        const list = readPath(ctx, String(data.list || 'input.body.items'));
        if (!Array.isArray(list)) throw new Error(`For each '${stepLabel(cur) || cur.id}': ${data.list || 'input.body.items'} is not a list`);
        const max = list.length; const most = Math.min(Math.max(1, Math.floor(Number(data.max)) || 10_000), 100_000);
        // the first ones alone would give an answer that looks whole
        if (max > most) throw new Error(`For each '${stepLabel(cur) || cur.id}': ${data.list || 'input.body.items'} has ${max.toLocaleString('en-US')} items, more than the ${most.toLocaleString('en-US')} this step takes. Raise that number in the step, or send the list in parts`);
        const limit = Math.max(1, Number(data.limit) || 4);
        const as = data.itemAs || 'item';
        // without this the items would come back as if the flow had answered them
        if (data.flow && !opts.callFlow) throw new Error(`For each '${stepLabel(cur) || cur.id}' runs a flow, which is not available here`);
        const outv: any[] = new Array(max); const errs: { index: number; message: string; said: string; e: any }[] = [];
        let i = 0;
        const worker = async () => {
          while (i < max) {
            const k = i++;
            const payload = { ...(ctx.input?.body ?? {}), [as]: list[k], index: k };
            try {
              outv[k] = data.flow ? await opts.callFlow!(String(data.flow), payload)
                : data.rule ? await solve(String(data.rule), payload)
                : data.topicId ? (await decideProduct(String(data.topicId), { ...payload, ...(typeof list[k] === 'object' ? list[k] : {}) }, opts)).output
                : list[k];
            } catch (e: any) { if (tooDeep(e)) throw e; errs.push({ index: k, message: String(e?.message || e), said: callerText(e), e }); outv[k] = null; }
          }
        };
        await Promise.all(Array.from({ length: Math.min(limit, max) }, worker));
        ctx[data.outputAs || 'results'] = outv;
        stepOut = { items: max, failed: errs.length };
        if (errs.length) {
          errs.sort((a, b) => a.index - b.index);
          const list = (k: 'message' | 'said') => errs.slice(0, 5).map(e => `#${e.index + 1}: ${e[k]}`).join('; ');
          stepNote = list('message');
          // an item without an answer is not an answer: a call fails unless the author chose to go on with the others
          if (data.onItemError !== 'continue' && (isServing() || data.onItemError === 'stop' || data.onError === 'stop')) {
            const known = errs.find(e => REFUSALS.has(e.e?.code));
            throw known ? known.e : Object.assign(new Error(`For each: ${stepNote}`), { callerText: `For each: ${list('said')}` });
          }
          ctx[`${data.outputAs || 'results'}_errors`] = errs.map(e => ({ index: e.index, message: e.said }));
        }
        break;
      }

      case 'aggregate': {
        // count / sum / min / max / avg / any / all / best / worst over a list (default: the last Parallel's answers)
        const src = readPath(ctx, String(data.from || 'parallel.list'));
        const rows: any[] = Array.isArray(src) ? src : src && typeof src === 'object' ? Object.entries(src).map(([k, v]: any) => ({ branch: k, ...(typeof v === 'object' ? v : { value: v }) })) : [];
        const one = (rs: any[]) => {
          const r: any = {};
          for (const m of (data.measures || [{ name: 'count', op: 'count' }])) {
            if (!m?.name) continue;
            const keep = m.where ? rs.filter(x => { return holds(String(m.where), { ...x, row: x, Math, Date, JSON }); }) : rs;
            const vals = keep.map(x => Number(readPath(x, String(m.field || 'value')))).filter(v => Number.isFinite(v));
            switch (m.op) {
              case 'count': r[m.name] = keep.length; break;
              case 'sum': r[m.name] = vals.reduce((a, b) => a + b, 0); break;
              case 'min': r[m.name] = vals.length ? Math.min(...vals) : null; break;
              case 'max': r[m.name] = vals.length ? Math.max(...vals) : null; break;
              case 'avg': r[m.name] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null; break;
              case 'any': r[m.name] = keep.length > 0; break;
              case 'all': r[m.name] = keep.length === rs.length && rs.length > 0; break;
              case 'best': case 'worst': {
                const scored = keep.map(x => ({ x, v: Number(readPath(x, String(m.field || 'value'))) })).filter(o => Number.isFinite(o.v));
                const best = scored.sort((a, b) => (m.op === 'best' ? b.v - a.v : a.v - b.v))[0];
                r[m.name] = best ? best.x : (keep[0] ?? null); break;
              }
              case 'list': r[m.name] = keep.map(x => (m.field ? readPath(x, String(m.field)) : x)); break;
            }
          }
          return r;
        };
        const out = data.groupBy
          ? Object.fromEntries(Array.from(new Set(rows.map(x => String(readPath(x, String(data.groupBy)))))).map(g => [g, one(rows.filter(x => String(readPath(x, String(data.groupBy))) === g))]))
          : one(rows);
        ctx[data.outputAs || 'summary'] = out; stepOut = out;
        break;
      }

      case 'errorhandler': {
        // where an "If it fails" line lands: the error is in ctx.error; fallback values are set, then the flow goes on
        const vals: any = {};
        for (const f of (data.fields || [])) if (f?.name) vals[f.name] = f.from ? readPath(ctx, String(f.from)) : f.value;
        ctx[data.outputAs || 'fallback'] = { ...vals, error: ctx.error ?? null };
        stepOut = { error: ctx.error?.message, ...vals };
        break;
      }

      case 'join':
      case 'merge':
        // No-op — consumed by the fanout traversal above. If the user
        // routes here directly (no parallel), just continue.
        break;

      default:
        // Ignore unknown kinds (sticky, declare, etc).
        break;
    }

    } catch (err: any) {
      if (tooDeep(err)) { pushTrace(opts, cur, kind, t0, 'error', { note: err.message }); throw err; }
      // "Try again": a failing step runs again up to data.retries times, waiting data.retryWaitMs between tries
      const tries = (attempts.get(cur.id) || 0);
      if (Math.min(MAX_RETRIES, Number(data.retries) || 0) > tries && !isCallLoop(err) && !isEmptyKey(err)) {
        attempts.set(cur.id, tries + 1);
        pushTrace(opts, cur, kind, t0, 'error', { note: `${err?.message} · trying again (${tries + 1} of ${data.retries})` });
        await new Promise(r => setTimeout(r, Math.min(10_000, Number(data.retryWaitMs) || 200)));
        visited.delete(cur.id); step--; continue;
      }
      // a product that could not decide: the trace keeps its steps; its half-made answer goes nowhere
      pushTrace(opts, cur, kind, t0, 'error', { note: err?.message, ...(err instanceof StepFailedError && { output: { ...(err.topicId && { topicId: err.topicId }), ...releaseIn(err.release), ...((err as any).experiment && { arm: (err as any).experiment.arm }), failedSteps: err.steps.map(s => s.step) }, ...(err.trace.length && { children: decisionSteps(err.trace) }) }),
        // no day to decide for: no step ran, but the call is one of that product
        ...(err instanceof NoDecisionDateError && err.topicId && { output: { topicId: err.topicId, ...((err as any).experiment && { arm: (err as any).experiment.arm }) } }) });
      // a step with an "If it fails" line goes there instead of stopping the flow
      const onErr = (childrenOf.get(cur.id) || []).find(c => c.sourceHandle === 'error');
      if (onErr && nodeById.get(onErr.target)) { opts.__calls?.failed.add(cur.id); ctx.error = { step: stepLabel(cur) || cur.id, message: callerText(err) }; cur = nodeById.get(onErr.target); continue; }
      throw err;
    }
    if (kind === 'enrich' || kind === 'filecheck') stepOut = { findings: dataCtx(ctx).findings.length };
    pushTrace(opts, cur, kind, t0, stepStatus, { output: stepOut, note: stepNote });

    // Pick next node
    const childs = childrenOf.get(cur.id) || [];
    let next: any = null;
    if (pickedHandle) {
      const match = childs.find(c => c.sourceHandle === pickedHandle);
      next = match && nodeById.get(match.target);
      if (!next && childs[0]) next = nodeById.get(childs[0].target); // fallback to first
    } else {
      next = childs[0] && nodeById.get(childs[0].target);
    }
    cur = next;
  }

  // cut off half-way is not an answer
  if (cur) throw new Error(`The flow has more than ${MAX_STEPS} steps in a row; move some of them to a flow of their own`);
  if (opts.__branch) return { __branchCtx: ctx };
  // the last step was not an output: everything worked out so far
  const { input: _drop, ...rest } = ctx;
  return rest;
}

function setPath(obj: any, path: string, val: any) {
  const parts = path.split('.');
  if (parts.includes('__proto__')) throw new Error(`'${path}' is not a name for a value`);   // it would change every object of the server
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (typeof cur[k] !== 'object' || cur[k] == null) cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = val;
}

// Walk a single branch of a fan-out until we hit a `merge` node or run out
// of nodes. Returns the branch's local context (caller will diff against
// snapshot to extract just what this branch produced).
async function runBranch(
  nodeById: Map<string, any>,
  childrenOf: Map<string, Array<{ target: string; sourceHandle?: string }>>,
  startId: string,
  snapshot: Record<string, any>,
  solve: SolveFn,
  opts: FlowOptions = {},
  parent?: Record<string, any>,
): Promise<Record<string, any>> {
  const ctx: Record<string, any> = { ...snapshot };
  // branches share the parent's findings/lineage collector
  if (parent) Object.defineProperty(ctx, '__data', { value: dataCtx(parent), enumerable: false, writable: true });
  let cur = nodeById.get(startId);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const kind = String(cur.type || cur.data?.kind || '').toLowerCase();
    if (kind === 'merge' || kind === 'output') break;
    const data = cur.data || {};
    const t0 = Date.now();

    if (kind === 'rulecall') {
      const slug = data.ruleSlug || data.rule || data.slug;
      if (slug && !shouldSkip(data, ctx)) {
        const mappedInput = data.inputMap ? renderObject(data.inputMap, ctx) : ruleInput(ctx.input);
        const out = await solve(String(slug), mappedInput);
        const key = data.outputAs || String(slug).replace(/-/g, '_');
        ctx[key] = out;
        collectRuleFindings(data, out, ctx);
      }
    } else if (kind === 'enrich') {
      await runEnrich(data, ctx, opts);
    } else if (kind === 'filecheck') {
      await runFileCheck(data, ctx, opts);
    } else if (kind === 'assign' || kind === 'transform') {
      if (data.target && data.expression) {
        const val = evalExpression(String(data.expression), { ...ctx, Math, Date, JSON });
        setPath(ctx, String(data.target), val);
      }
    }
    pushTrace(opts, cur, kind, t0, kind === 'rulecall' && shouldSkip(data, ctx) ? 'skipped' : 'ok', { output: data.outputAs ? ctx[data.outputAs] : undefined });
    // (branch within branch is not supported — keep it simple)

    const childs = childrenOf.get(cur.id) || [];
    cur = childs[0] ? nodeById.get(childs[0].target) : null;
  }
  return ctx;
}

// After a fanout, find the next `merge` node by walking from any one branch
// child until we hit it. Returns null if the branches don't reconverge.
/** The Join where the lines out of a Parallel meet: the first merge / join reached from its first line. */
function findJoinAfter(
  nodeById: Map<string, any>,
  childrenOf: Map<string, Array<{ target: string; sourceHandle?: string }>>,
  fanoutId: string,
): any {
  const first = (childrenOf.get(fanoutId) || []).find(c => c.sourceHandle !== 'error');
  let cur = first ? nodeById.get(first.target) : null;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const kind = String(cur.type || cur.data?.kind || '').toLowerCase();
    if (kind === 'merge' || kind === 'join') return cur;
    const next = (childrenOf.get(cur.id) || [])[0];
    cur = next ? nodeById.get(next.target) : null;
  }
  return null;
}

function findMergeAfter(
  nodeById: Map<string, any>,
  childrenOf: Map<string, Array<{ target: string; sourceHandle?: string }>>,
  fanoutId: string,
): any {
  const childs = childrenOf.get(fanoutId) || [];
  if (childs.length === 0) return null;
  let cur = nodeById.get(childs[0].target);
  const seen = new Set<string>();
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    const kind = String(cur.type || cur.data?.kind || '').toLowerCase();
    if (kind === 'merge') {
      const next = (childrenOf.get(cur.id) || [])[0];
      return next ? nodeById.get(next.target) : null;
    }
    const next = (childrenOf.get(cur.id) || [])[0];
    cur = next ? nodeById.get(next.target) : null;
  }
  return null;
}
