// Sandboxed JS execution for Scripting Rules + Custom Code flow nodes.
// Uses Node's built-in `vm` module — sufficient for AGPL self-host without native deps.
// Runs in a fresh context with a timeout. NOT a true security boundary against
// determined attackers; for hostile multi-tenant SaaS, swap to isolated-vm.
import { Script, createContext } from 'node:vm';

const DEFAULT_TIMEOUT_MS = 5000;
// a script's own work blocks every other request while it runs: a rule cannot ask for more than this
const MAX_TIMEOUT_MS = 30_000;
/** The whole run, with the time spent waiting for the rules it calls. */
const MAX_RUN_MS = 120_000;

interface ScriptingDefinition {
  source: string;
  language?: 'javascript';
  timeoutMs?: number;
}

/** Calls another rule for `await DR.solve(slugOrId, input)`: given by the caller, who knows which project the script belongs to. */
export type SolveFn = (slugOrId: string, input: any) => Promise<any>;

const seconds = (ms: number) => `${Math.round(ms / 100) / 10} seconds`;
const stoppedAfter = (e: any, what: string, ms: number) => (e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? new Error(`${what} ran longer than ${seconds(ms)} and was stopped`) : e);
// an error made inside the sandbox is not an `Error` out here: callers would lose its message
const asError = (e: any) => (e instanceof Error ? e : new Error(String(e && typeof e === 'object' && 'message' in e ? e.message : e)));

// The script is wrapped in an `async function` so it can `await DR.solve(...)`. The timeout covers its work up to the first
// `await`; the time limit of the whole run covers waiting (a rule that never answers, calls in an endless loop).
// Not covered: a loop without a call after an `await`. `vm` stops that only with microtaskMode "afterEvaluate", and stopping it
// there aborted the whole process when tried (Node 23, AsyncLocalStorage in use); it takes a worker thread per run.
export async function runScripting(def: ScriptingDefinition, input: any, ruleVariables?: any, solve?: SolveFn, maxRunMs = MAX_RUN_MS): Promise<any> {
  if (!def?.source) throw new Error('Scripting rule has no source');
  const asked = Number(def.timeoutMs); const timeout = asked > 0 ? Math.min(Math.ceil(asked), MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
  const wrapped = `
    (async function() {
      ${def.source}
    })()
  `;
  let over = false;
  const sandbox: Record<string, any> = {
    input,
    ruleVariables: ruleVariables || {},
    DR: {
      solve: (slugOrId: string, payload: any): Promise<any> => {
        // stopped: the script waits here for good and goes away, an error it could catch and try again
        if (over) return new Promise(() => {});
        if (!solve) return Promise.reject(new Error('DR.solve() is not available here'));
        const p = solve(String(slugOrId), payload);
        p.catch(() => {});                       // a call the script does not wait for may fail without ending the server
        return p;
      },
    },
    Math, Date, JSON, Number, String, Array, Object, Boolean, Promise,
    parseInt, parseFloat, isNaN, isFinite,
    console: { log: (..._a: any[]) => {} }, // muted
  };
  const ctx = createContext(sandbox, { name: 'xrules-sandbox' });
  const script = new Script(wrapped, { filename: 'rule.js' });
  let timer: NodeJS.Timeout | undefined;
  try {
    const running = script.runInContext(ctx, { timeout, displayErrors: true });
    return await Promise.race([running, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`The script did not finish in ${seconds(maxRunMs)}`)), maxRunMs); })]);
  } catch (e) { throw asError(stoppedAfter(e, 'The script', timeout)); } finally { over = true; clearTimeout(timer); }
}

// Evaluate a single expression that returns a value. Used by Transform nodes
// in flows and Formula rules. Same sandbox; expression auto-wrapped.
// Each distinct expression is compiled once into a function in one shared sandbox context and then called with
// its scope; a new context per call cost about a millisecond each and made topic runs slow. Expressions come from
// the formula language (one expression, no statements), which cannot loop: only one that carries a loop or a function
// of its own is run under the timeout.
const exprCtx = createContext({}, { name: 'xrules-expr' }) as any;
const exprFns = new Map<string, (scope: any) => any>();
const CAN_LOOP = /\b(while|for|do|function)\b/;
const CALL = new Script('__fn(__scope)');
export function evalExpression(expr: string, scope: Record<string, any>, timeoutMs = 1000): any {
  let fn = exprFns.get(expr);
  if (!fn) {
    const script = new Script(`(function (__scope) { with (__scope) { return (${expr}); } })`, { filename: 'expr.js' });
    fn = script.runInContext(exprCtx, { timeout: timeoutMs, displayErrors: true }) as (scope: any) => any;
    if (exprFns.size > 20_000) exprFns.clear();
    exprFns.set(expr, fn);
  }
  if (!CAN_LOOP.test(expr)) return fn(scope);
  exprCtx.__fn = fn; exprCtx.__scope = scope;
  try { return CALL.runInContext(exprCtx, { timeout: timeoutMs }); }
  catch (e) { throw stoppedAfter(e, 'The formula', timeoutMs); } finally { exprCtx.__fn = exprCtx.__scope = undefined; }
}
