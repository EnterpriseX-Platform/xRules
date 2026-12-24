// Code written by users: Scripting Rules (a whole script, in a process of its own: sandbox-pool.ts) and single
// expressions of formulas and flow steps (read and worked out here without making code of them: sandbox-expr.ts).
// node:vm alone keeps nobody in: an object of this program in its context leads back to everything the program can do.
import { Script } from 'node:vm';
import { readExpression, type Read } from './sandbox-expr.js';
import { runInProcess } from './sandbox-pool.js';
import { AppError } from '../utils/errors.js';
import { assertRuns } from './script-language.js';

export { readExpression };
const DEFAULT_TIMEOUT_MS = 5000, MAX_TIMEOUT_MS = 60_000;

interface ScriptingDefinition {
  source: string;
  language?: string;
  timeoutMs?: number;
}
/** Who the script runs for; handed on to the rules it calls. */
export type ScriptOptions = { projectId?: string; userId?: string; depth?: number };

// Optional `solve` callback so SCRIPT rules can invoke other rules
// asynchronously via `await DR.solve(slugOrId, input)`. The runner wires
// this via setSolveResolver to avoid a circular import on execute.service.
type SolveFn = (slugOrId: string, input: any, opts?: ScriptOptions) => Promise<any>;
let solveResolver: SolveFn | null = null;
export function setSolveResolver(fn: SolveFn) {
  solveResolver = fn;
}

// Returns a Promise — the script is the body of an `async function`,
// so it can `await DR.solve(...)` etc.
export function runScripting(def: ScriptingDefinition, input: any, ruleVariables?: any, opts?: ScriptOptions): Promise<any> {
  if (!def?.source) throw new Error('Scripting rule has no source');
  assertRuns(def);
  const ms = Number(def.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  // the text and the code of an error reach the script; when it ends the script, the caller gets the error itself (its code, the steps that failed)
  const refused = new Map<string, any>();
  return runInProcess(String(def.source), input, ruleVariables || {}, ms > 0 ? Math.min(Math.ceil(ms), MAX_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS, async (slugOrId, payload) => {
    if (!solveResolver) throw new Error('DR.solve() not available — solve resolver not registered');
    return solveResolver(slugOrId, payload, opts).catch(e => { refused.set(String(e?.message ?? e), e); throw e; });
  }, opts?.projectId).catch(e => {
    const whole = refused.get(String(e?.message)); if (whole) throw whole;
    // caught, said in other words and thrown again: the same refusal
    const same = [...refused.values()].find(x => x instanceof AppError && x.code === e?.code);
    throw same ? new AppError(same.code, String(e.message), same.statusCode, same.details) : e;
  });
}

// Evaluate a single expression that returns a value. Used by Transform nodes in flows and Formula rules.
// Each distinct expression is read once and then worked out with the scope of each call.
const read = new Map<string, Read>();
export function evalExpression(expr: string, scope: Record<string, any>, timeoutMs = 1000): any {
  let fn = read.get(expr);
  if (!fn) {
    fn = readExpression(expr);
    if (read.size > 20_000) read.clear();
    read.set(expr, fn);
  }
  return fn(scope, timeoutMs);
}

/** Why an expression that is good JavaScript, and worked before the reader, is not read any more; null = it is read, or never was right. */
export function noLongerRead(expr: string): string | null {
  try { readExpression(expr); return null; } catch (e: any) { try { new Script(`(${expr}\n)`); return e.message; } catch { return null; } }   // compiled, never run
}
/** A condition of a flow: what cannot be worked out counts as no. One that only stopped being allowed is an error: as "no" it would change the decision in silence. */
const GONE = /^(Array|Set|Map|RegExp|Intl|Symbol|BigInt) is not defined$|^Array is not a function$|\b(push|pop|shift|unshift|splice|fill|copyWithin) is not a function$/;
export function holds(expr: string, scope: Record<string, any>): boolean {
  try { return !!evalExpression(expr, scope); } catch (e: any) {
    const why = GONE.test(e?.message) ? e.message : noLongerRead(expr);
    if (why) throw new Error(`The condition "${expr.length > 80 ? `${expr.slice(0, 80)}...` : expr}" is not allowed any more: ${why}`);
    return false;
  }
}
