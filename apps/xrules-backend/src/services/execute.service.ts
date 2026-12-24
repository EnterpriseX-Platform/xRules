import axios from 'axios';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import { callAIAgent } from './llm.service.js';
import { runScripting, evalExpression, noLongerRead, setSolveResolver } from './sandbox.service.js';
import { runFlow } from './flow-runtime.service.js';
import { dispatch as dispatchWebhook } from './webhooks.service.js';
import type { AuthUser } from '../middleware/auth.js';
import { engineAnswers, evaluateTable, expandForEngine, isElseCell, rowMatches, usesGroupsOrReasons, usesPower, withWords, DATE_FUNCS, totalsOver, isNoting, notedAs, noting } from './table-eval.js';
import { assertInForce, linesInForce } from './effective.js';
import { compileExpr, copiedWord, textArgs, getter, pathsOf, asWordValue } from './expr.js';
import { dateWords } from './date-words.js';
import { evalTable, tableWords } from './rule-tables.js';
import { failedSteps, isServing, NotPublishedError, servedRule, StepFailedError } from '../platform/served.js';
import { approvedCatalogue, approvedWords, calledWith } from '../platform/product-live.js';
import { enterCall, ownItem, UnknownReferenceError } from '../platform/call-chain.js';
import { assertModelReach, canOpen, deeper, resolveRef, type Run } from '../platform/scope.js';
import { leaveOut, rehearsing } from '../platform/reach-out.js';
import { memoryOf } from '../platform/fresh.js';
import { onRuleDay } from '../platform/decision-day.js';
import { assertProjectAccess } from './_access.js';
import { PROGRAM_VERSION } from '../utils/version.js';
export { asWordValue };

/** The type of each data field, by its path. */
const typesOf = (words: any[]): Record<string, string> => Object.fromEntries(words.map(w => [String(w.path || ''), String(w.type || '').toLowerCase()]));
/** The project's reason codes, for tables whose lines add reasons. rule: the one that runs, when it was called and has its own approval. */
export async function reasonCatalogue(projectId: string, rule?: any) {
  const called = await calledWith(rule); if (called) return called.base;
  // called from a step of a product that answers a caller: the reasons, words and lists approved with that product
  const approved = approvedCatalogue(projectId); if (approved) return approved;
  const [list, words, sets] = await Promise.all([
    prisma.reasonCode.findMany({ where: { projectId, deletedAt: null }, select: { code: true, text: true, outcome: true, result: true, priority: true } }),
    prisma.vocabularyTerm.findMany({ where: { projectId, deletedAt: null }, select: { term: true, path: true, type: true, aggregate: true, valueSetId: true } }).catch(() => [] as any[]),
    prisma.valueSet.findMany({ where: { projectId, deletedAt: null } }).catch(() => [] as any[]),
  ]);
  // aggregate words and value sets travel with the catalogue to the table evaluator
  // an approved rule that answers a caller by itself: what is missing in its lists is an error, as in a product
  const strict = isServing() && await (await import('./governance.service.js')).reviewRequired(projectId);
  const project = { ...(strict && { strict }), aggs: {} as Record<string, any>, sets: {} as Record<string, any>, words: (words as any[]).map(w => ({ term: String(w.term || ''), path: String(w.path || '') })), types: typesOf(words as any[]) };
  for (const w of words as any[]) {
    if (w.aggregate) project.aggs[w.path] = w.aggregate;
    const vs = w.valueSetId && (sets as any[]).find(s => s.id === w.valueSetId);
    if (vs) project.sets[w.path] = { name: vs.name, rows: vs.rows || [], groups: vs.groups || {}, columns: vs.columns || [] };
  }
  return Object.assign(list, { project });
}

// The system runs what a request reaches: the person or the key was checked where the request came in, and the person travels along (Run).
const SYSTEM_USER: AuthUser = { userId: '__system__', email: 'system@xrules', tenantId: '*', roles: ['OWNER'] } as any;
/**
 * A rule that calls another one (DR.solve in a script, a step of a rule flow or of a flow) by id, slug or alias. It is looked up
 * from the caller's project: there first, then in the rest of the organization, never outside it, and only what the person it
 * runs for may open.
 */
export async function callRule(run: Run, ref: string, payload: any): Promise<any> {
  const by = deeper(run);
  const target = run.projectId && ref ? await resolveRef<any>('rule', run.projectId, String(ref)) : null;
  if (!target || !(await canOpen(target.projectId, run.userId))) throw new UnknownReferenceError('Rule', String(ref));
  // no caller gets an archived rule (servedRule): a test run that did would pass on what fails once it is live
  if (String(target.status) === 'ARCHIVED') throw new NotPublishedError(`"${target.name}" is archived`);
  return ((await executeRule(target.id, payload || {}, {}, SYSTEM_USER, { by })) as any).output;
}
let solveResolverWired = false;
function ensureSolveResolver() {
  if (solveResolverWired) return;
  solveResolverWired = true;
  setSolveResolver((ref, payload, opts) => callRule(opts || {}, String(ref), payload));
}

// In-process executors for rule kinds that don't go through the Rust engine:
// AI Agent (LLM), Scorecard, Scripting Rule, Lookup Table. undefined = not one of these, ask the engine; null is an answer
// (a lookup with no such row, a script that returns nothing).
export async function tryLocalExecutor(rule: any, input: any, context: any, words?: string[], by: Run = {}): Promise<any | null | undefined> {
  // the two kinds that call other rules: each is a link of the chain, and what it calls is seen from its own project
  const calling = (fn: () => Promise<any>) => enterCall({ kind: 'rule', id: String(rule.id ?? ''), name: String(rule.name || rule.slug || 'rule') }, fn);
  const run = { projectId: rule.projectId as string, userId: by.userId ?? undefined, depth: by.depth || 0 };
  switch (rule.type) {
    case 'AI_AGENT': return callAIAgent(rule.definition, {
      input, ruleVariables: rule.ruleVariables, outputSchema: rule.outputSchema, projectId: rule.projectId,
    });
    case 'SCORECARD': return runScorecard(rule.definition, input);
    // every path to the engine asks here first: it only gets the tables it reads as the API does
    case 'DECISION_TABLE': return engineAnswers(plainTable(rule), input || {}) ? undefined : executeDmnLocally(rule, input, await powerWords(rule));
    case 'DECISION_TREE': return rule.definition?.root ? runDecisionTree(rule.definition.root, input) : undefined;
    case 'SCRIPT':    ensureSolveResolver(); return (await calling(() => runScripting(rule.definition, input, rule.ruleVariables, run))) ?? null;
    case 'FORMULA':   return (await runFormula(rule.definition, input, rule.ruleVariables, Array.isArray(rule.definition?.lines) && rule.projectId ? words ?? await wordPaths(rule.projectId, rule) : [])) ?? null;
    case 'LOOKUP':    return runLookup(rule.definition, input);
    case 'NEXT_BEST_OFFER': {
      // { setId, record? } — the offer set's ranked offers with reasons
      const d: any = rule.definition || {};
      if (!d.setId) throw new Error('Next best offer rule needs definition.setId (the offer set)');
      await ownItem('model', rule.projectId, String(d.setId));
      const { decide } = await import('../platform/adaptive.js');
      const record = d.record !== false; if (record && rehearsing()) leaveOut(rule.name || rule.slug || 'Next best offer', 'records the offers it made');
      return decide(String(d.setId), input || {}, { record: record && !rehearsing(), run });
    }
    case 'MODEL_CALL': {
      // { model: "<slug>", version?: 3, forEach?: "items", fields?: [...] } — predictions from the pinned version, else the published one
      const d: any = rule.definition || {};
      if (!d.model) throw new Error('Model Call rule needs definition.model (the model slug)');
      const pick = (o: any) => (Array.isArray(d.fields) && d.fields.length ? Object.fromEntries(d.fields.map((f: string) => [f, o?.[f]])) : o);
      const list = d.forEach ? String(d.forEach).split('.').reduce((o: any, k: string) => o?.[k], input) : null;
      const rows = Array.isArray(list) ? list.map(pick) : [pick(input)];
      await assertModelReach(run, String(d.model));
      const { predict } = await import('../platform/ml.js');
      const r = await predict(rule.projectId, String(d.model), rows, d.version ? { version: Number(d.version) } : {});
      return Array.isArray(list) ? { model: r.model, version: r.version, results: r.results } : { model: r.model, version: r.version, ...r.results[0] };
    }
    case 'RULE_FLOW': {
      const graph = (rule.definition && rule.definition.graph) || rule.definition;
      return (await calling(() => runFlow(graph, input, (ref, payload) => callRule(run, ref, payload), run))) ?? null;
    }
    default: return undefined;
  }
}

// Scorecard: { attributes: [{ name, bands: [{ match, points }] }], thresholds: [{ score, decision }] }
function runScorecard(def: any, input: any): any {
  let score = 0;
  for (const attr of (def?.attributes || [])) {
    const v = input[attr.name];
    for (const band of (attr.bands || [])) {
      if (matchBand(v, band.match)) { score += Number(band.points || 0); break; }
    }
  }
  // Thresholds sorted high → low; pick first whose score >= score
  const sorted = [...(def?.thresholds || [])].sort((a, b) => Number(b.score) - Number(a.score));
  let decision: any = null;
  for (const t of sorted) if (score >= Number(t.score)) { decision = t.decision; break; }
  return { score, decision };
}
function matchBand(value: any, m: any): boolean {
  if (!m || typeof m !== 'object') return false;
  if ('eq'  in m) return value === m.eq;
  if ('lt'  in m) return Number(value) <  Number(m.lt);
  if ('lte' in m) return Number(value) <= Number(m.lte);
  if ('gt'  in m) return Number(value) >  Number(m.gt);
  if ('gte' in m) return Number(value) >= Number(m.gte);
  if ('btw' in m && Array.isArray(m.btw)) {
    const [lo, hi] = m.btw; return Number(value) >= Number(lo) && Number(value) <= Number(hi);
  }
  if ('in'  in m && Array.isArray(m.in))  return m.in.includes(value);
  return false;
}

// Formula: { source: '<expression>' } — single expression returning a value.
// Distinguished from SCRIPT in that the source is an EXPRESSION (no braces, no return).
// Business calculations: lines "result term = expression over terms", worked out in order; each result can be
// used by the lines after it. Functions business users pick: SUM AVG MIN MAX COUNT ROUND ROUNDDOWN ROUNDUP LN EXP IF.
const num = (x: any) => (typeof x === 'number' ? x : x === '' || x == null || typeof x === 'boolean' ? NaN : Number(String(x).replace(/,/g, '').trim()));
/** SUM(a, b, c) adds the values; SUM(list, "field") adds a field of each item in a list. */
const values = (args: any[]): any[] => (Array.isArray(args[0]) && args.length === 2 && typeof args[1] === 'string' && isNaN(num(args[1])) ? args[0].map((x: any) => x?.[args[1]]) : args.flat(Infinity));
const nums = (args: any[]) => values(args).map(num).filter((n: number) => !isNaN(n));
export const CALC_FUNCS = {
  SUM: (...a: any[]) => nums(a).reduce((s: number, n: number) => s + n, 0),
  AVG: (...a: any[]) => { const xs = nums(a); return xs.length ? xs.reduce((s: number, n: number) => s + n, 0) / xs.length : 0; },
  COUNT: (...a: any[]) => (a.length === 1 ? (Array.isArray(a[0]) ? a[0].length : a[0] == null || a[0] === '' ? 0 : 1) : values(a).filter((x: any) => x != null && x !== '').length),
  MIN: (...a: any[]) => { const xs = nums(a); return xs.length ? Math.min(...xs) : 0; },
  MAX: (...a: any[]) => { const xs = nums(a); return xs.length ? Math.max(...xs) : 0; },
  ROUND: (x: any, d = 0) => { const f = Math.pow(10, d); return Math.round((num(x) || 0) * f) / f; },
  ROUNDDOWN: (x: any, d = 0) => { const f = Math.pow(10, d); return Math.floor((num(x) || 0) * f) / f; },
  ROUNDUP: (x: any, d = 0) => { const f = Math.pow(10, d); return Math.ceil((num(x) || 0) * f) / f; },
  LN: (x: any) => { const n = num(x); return n > 0 ? Math.log(n) : null; },
  EXP: (x: any) => { const n = num(x); return isNaN(n) ? null : Math.exp(n); },
  OR: (...a: any[]) => a.some(Boolean),
  AND: (...a: any[]) => a.every(Boolean),
  NOT: (x: any) => !x,
  IF: (c: any, a: any, b: any) => (c ? a : b),
  ...DATE_FUNCS,
};
// names the function bar and spreadsheets use for the same functions
Object.assign(CALC_FUNCS, { AVERAGE: CALC_FUNCS.AVG, MINIMUM: CALC_FUNCS.MIN, LOWEST: CALC_FUNCS.MIN, MAXIMUM: CALC_FUNCS.MAX, HIGHEST: CALC_FUNCS.MAX, ROUND_DOWN: CALC_FUNCS.ROUNDDOWN, ROUND_UP: CALC_FUNCS.ROUNDUP });

export function calcExpr(e: string) { return String(e).replace(/×/g, '*').replace(/÷/g, '/').replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/≠/g, '!=').replace(/(^|[^=!<>])=(?!=)/g, '$1==').replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?<=[\p{L}\p{M}\p{N}_$)\]]\s*)\^/gu, m => (m === '^' ? '**' : m)); }
/** A formula error in words a business user reads; the parser's own text stays in `detail` for developers. */
export function plainCalcError(e: any, expr: string, line: number): { error: string; line: number; detail: string } {
  const detail = String(e?.message || e).replace(/^.*?:\s*(?=\S+ is not defined)/, '');
  const opens = (expr.match(/\(/g) || []).length, closes = (expr.match(/\)/g) || []).length;
  const unknown = detail.match(/^(\S+) is not defined/);
  let error: string;
  if (e?.code === 'NOT_HELD') error = detail;
  else if (unknown) error = `uses "${unknown[1]}" which is not in the data list yet`;
  else if (opens > closes) error = 'the formula is not finished (a bracket is open)';
  else if (closes > opens) error = 'the formula has a closing bracket with no opening one';
  else if (/Unexpected end of input/i.test(detail) || /[+\-*/×÷=<>,]\s*$/.test(expr)) error = 'the formula is not finished';
  else if (/Unterminated string|Invalid or unexpected token/i.test(detail) && /["“']/.test(expr)) error = 'the formula has a quote that is not closed';
  else if (/is not a function/i.test(detail)) error = 'uses a name as a function that is not one';
  else error = "the formula can't be read here";
  return { error, line, detail };
}
import { assignFn } from './split.js';
const CALC_NAMES = () => [...Object.keys(CALC_FUNCS), 'ASSIGN', '__blank'];
let calcNames: string[] | null = null;
export function runCalc(def: any, input: any, words: string[] = []): any {
  const ctx: Record<string, any> = { ...(input || {}) };
  const out: Record<string, any> = {};
  const names = (def.lines || []).map((l: any) => String(l?.name || '')).filter(Boolean);
  // a condition approved with its words (limits-run.ts wordsOf) knows only these: a key of the request named "amount > 5" must not stand for the comparison
  const paths = (words as any).only ? [...words, ...names] : [...words, ...names, ...pathsOf(ctx)];
  const types: Record<string, string> = (words as any).types || {};
  const raw = getter(ctx); const made = new Set<string>();
  const copies = new Set<string>();   // results that are the plain copy of a text word: they go on as that word
  const isText = (p: string) => (made.has(p) ? copies.has(p) : types[p] === 'text');
  // a total over a list ("@total_debt") is worked out here, as in a decision table
  const totals = totalsOver((words as any).project, ctx); const isTotal = (p: string) => p[0] === '@' && !made.has(p) && totals.has(p);
  const get = (p: string) => (isTotal(p) ? asWordValue(totals.get(p), 'number') : made.has(p) && !copies.has(p) ? raw(p) : asWordValue(raw(p), copies.has(p) ? 'text' : types[p]));
  const warnings: { line: number; word: string; message: string }[] = []; let at = { line: 0, word: '' };
  const warn = (message: string) => { if (!warnings.some(w => w.line === at.line && w.message === message)) warnings.push({ ...at, message }); };
  // each line on its own: a line that fails, or has no name or formula, is reported with its message; a line that
  // uses a failed word says which, and the lines that do not depend on it still work out
  const errors: Record<string, { error: string; line: number; dependsOn?: string; detail?: string }> = {}; const bad = new Set<string>();
  // a word worked out in several lines keeps the error of the line that failed first, not "depends on" itself
  const waits = (name: string, i: number, dep: string) => { errors[name] ||= { error: `depends on ${dep} (error)`, line: i + 1, dependsOn: dep }; bad.add(name); };
  // the lines that take one date from another: without the dates their result is blank. Any other line that comes to no number (0 / 0) is not,
  // as approved rules were answered before; in the condition of a limit it always is
  const gaps = new Set<string>();
  // one scope for every line of this run (it reads ctx through get, so later lines see earlier results)
  const scope = { __get: get, __text: (p: string) => (isText(p) ? raw(p) : get(p)), ...CALC_FUNCS, ASSIGN: assignFn(ctx, warn), Math, __blank: (w: string) => { const x = isTotal(w) ? totals.get(w) : raw(w); return x === null || x === undefined || x === '' || (Number.isNaN(x) && ((words as any).only || gaps.has(w))); } };
  (def.lines || []).forEach((line: any, i: number) => {
    const name = String(line?.name || '').trim(); const expr = String(line?.expr || '').trim();
    at = { line: i + 1, word: name };
    // a table line (points, lookup, grid) works its value out from the table
    if (line?.table && typeof line.table === 'object') {
      if (!name) { errors[`line ${i + 1}`] = { error: 'has a table but no result name', line: i + 1 }; return; }
      const dep = tableWords(line.table).find(w => bad.has(w));
      if (dep) { waits(name, i, dep); return; }
      try {
        // a pinned label is compared as it was sent
        const r = evalTable(line.table, w => (w.startsWith('Split.') ? raw(w) : get(w)), name);
        if (r.warning) warn(r.warning);
        for (const [k, v] of Object.entries(r.outputs)) { made.add(k); copies.delete(k); gaps.delete(k); ctx[k] = v; out[k] = v; totals.changed(k); }
        if (r.reasons) { made.add(`${name}_reasons`); ctx[`${name}_reasons`] = r.reasons; out[`${name}_reasons`] = r.reasons; }
      } catch (e: any) { errors[name] = { error: "the table can't be worked out", line: i + 1, detail: String(e?.message || e) }; bad.add(name); }
      return;
    }
    if (!name && !expr) return;
    if (!name) { errors[`line ${i + 1}`] = { error: 'has a formula but no result name', line: i + 1 }; return; }
    if (!expr) { errors[name] = { error: 'has no formula', line: i + 1 }; bad.add(name); return; }
    let code: string;
    // ISBLANK(word): the word was not sent (or sent empty); a number word otherwise reads as 0
    const blankExpr = expr.replace(/\bISBLANK\(\s*(@?[A-Za-z_][\w.\- ]*?)\s*\)/g, (_m, w) => `__blank(${JSON.stringify(w)})`);
    try { code = compileExpr(blankExpr, paths, calcNames ||= CALC_NAMES()); } catch (e: any) { errors[name] = plainCalcError(e, expr, i + 1); bad.add(name); return; }
    const dep = Array.from(bad).find(b => code.includes(`__get(${JSON.stringify(b)})`));
    if (dep) { waits(name, i, dep); return; }
    try {
      const from = copiedWord(code); const copy = from !== null && isText(from);
      const dated = dateWords(code, w => !made.has(w) && types[w] === 'date'); const v = copy ? raw(from) : evalExpression(textArgs(dated), scope);
      if (dated.includes('__days(')) gaps.add(name); else gaps.delete(name);
      if (copy) copies.add(name); else copies.delete(name);
      made.add(name); ctx[name] = v; out[name] = v; totals.changed(name);
    } catch (e: any) { errors[name] = plainCalcError(e, expr, i + 1); bad.add(name); }
  });
  if (Object.keys(errors).length) Object.defineProperty(out, '_errors', { value: errors, enumerable: true });
  // for the trace of the step, never part of the answer
  if (warnings.length) Object.defineProperty(out, '_warnings', { value: warnings });
  return out;
}
/** The project's word paths, so formulas can name words with dots and spaces. */
// the project's words change rarely: read once per 10 s per project (a query per calculation per decision before)
const wordCache = new Map<string, { at: number; v: Promise<string[]> }>();
export async function wordPaths(projectId: string, rule?: any): Promise<string[]> {
  const called = await calledWith(rule); if (called) return called.paths;
  const approved = approvedWords(projectId); if (approved) return approved;
  const kept = memoryOf(wordCache); const c = kept.get(projectId);
  if (c && Date.now() - c.at < 10_000) return c.v;
  const v = loadWordPaths(projectId); kept.set(projectId, { at: Date.now(), v }); v.catch(() => kept.delete(projectId));
  return v;
}
async function loadWordPaths(projectId: string): Promise<string[]> {
  const ws = await prisma.vocabularyTerm.findMany({ where: { projectId, deletedAt: null }, select: { term: true, path: true, type: true, aggregate: true } }).catch(() => [] as any[]);
  // the totals over lists, with the groups their filters may name
  const project = ws.some((w: any) => w.aggregate) ? ((await reasonCatalogue(projectId)) as any).project : undefined;
  return Object.assign(ws.map((w: any) => w.path), { ...(project && { project }), types: typesOf(ws) });
}

function runFormula(def: any, input: any, vars?: any, words?: string[]): any {
  if (Array.isArray(def?.lines)) return runCalc(def, input, words);
  const src = def?.source ?? def?.expression;
  if (!src) throw new Error('Formula rule has no source');
  // fields are reachable both as input.x and as bare x
  try { return evalExpression(String(src), { ...(input || {}), input, ruleVariables: vars || {}, Math, Date, JSON, parseInt, parseFloat, isNaN, isFinite }); }
  catch (e) { const why = noLongerRead(String(src)); throw why ? new ValidationError(`The formula is not allowed any more: ${why}`) : e; }
}

// Decision Tree as the studio designs it: { root: { type:'if', conditions, orGroups, then, else } | { type:'then', outputs } }.
// A node's conditions are ANDed; each OR group is another ANDed set — the node matches if any set matches.
function runDecisionTree(node: any, input: any): any {
  while (node) {
    if (node.type !== 'if') return { ...(node.outputs || {}) };
    const sets = [node.conditions || [], ...(node.orGroups || [])].filter((g: any[]) => g.length);
    const hit = sets.length === 0 || sets.some((g: any[]) => g.every((c: any) => treeCondition(c, input)));
    node = hit ? node.then : node.else;
  }
  return {};
}
function treeCondition(c: any, input: any): boolean {
  const v = String(c.field || '').split('.').reduce((o: any, k: string) => o?.[k], input);
  const num = (x: any) => (x === '' || x == null || isNaN(Number(x)) ? NaN : Number(x));
  const list = (x: any) => (Array.isArray(x) ? x : String(x ?? '').split(',')).map((s: any) => String(s).trim());
  const eq = (a: any, b: any) => (!isNaN(num(a)) && !isNaN(num(b)) ? num(a) === num(b) : String(a ?? '') === String(b ?? ''));
  const lo = num(c.value), hi = num(c.value2), n = num(v);
  switch (String(c.op || '=').toUpperCase()) {
    case 'ANY': case 'ELSE': return true;
    case '=': return eq(v, c.value);
    case '!=': return !eq(v, c.value);
    case 'IN': return list(c.value).some(x => eq(v, x));
    case '!IN': return !list(c.value).some(x => eq(v, x));
    case '>': return n > lo;
    case '>=': return n >= lo;
    case '<': return n < lo;
    case '<=': return n <= lo;
    case 'BTW': return n >= lo && n <= hi;
    case 'BTW LO': return n > lo && n <= hi;
    case 'BTW RO': return n >= lo && n < hi;
    case '!BTW': return !(n >= lo && n <= hi);
    case 'NULL': return v == null || v === '';
    case '!NULL': return !(v == null || v === '');
    case 'C TXT': return String(v ?? '').includes(String(c.value ?? ''));
    case 'C IN': return Array.isArray(v) && v.some(x => eq(x, c.value));
    case '!C IN': return !(Array.isArray(v) && v.some(x => eq(x, c.value)));
    case 'EQ ARR': return Array.isArray(v) && JSON.stringify(v.map(String)) === JSON.stringify(list(c.value));
    default: throw new Error(`Decision Tree: unknown operator '${c.op}'`);
  }
}

// Lookup: { primaryKey, columns, rows: [{...}] } — exact match by primaryKey
function runLookup(def: any, input: any): any {
  const pk = def?.primaryKey;
  if (!pk) throw new Error('Lookup has no key column');
  const key = input[pk];
  const found = (def?.rows || []).find((r: any) => r[pk] === key);
  return found || null;
}

/** Served on its own (by a flow, a script, the rule routes): a calculation with a failed line is not an answer. */
export function assertWorkedOut(rule: any, output: any) {
  const failed = failedSteps([{ name: rule.name, lineErrors: output?._errors }]);
  if (failed.length) throw new StepFailedError(failed, [], '');
}

/** The context a caller sent, without the names the server keeps for itself. */
export const callerContext = (c: any): Record<string, any> => (c && typeof c === 'object' && !Array.isArray(c) ? Object.fromEntries(Object.entries(c).filter(([k]) => !k.startsWith('__'))) : {});

/** The rule a request names. A person: by id, slug or alias, among the rules they may open. The server names rules by id. */
async function ruleNamed(ref: string, user: AuthUser) {
  const include = { project: { include: { workspace: true } } };
  const server = user.userId === SYSTEM_USER.userId; const person = String(user.userId);
  const hit = await prisma.rule.findUnique({ where: { id: ref }, include });
  if (hit || server) return hit && (server || await canOpen(hit.projectId, person)) ? hit : null;
  const tenant = (user as any).tenant?.id;
  const found = await prisma.rule.findMany({ where: { OR: [{ slug: ref }, { alias: ref }], project: tenant ? { workspaceId: tenant } : { workspace: { members: { some: { userId: person } } } } }, include, orderBy: { createdAt: 'asc' } });
  for (const r of found) if (await canOpen(r.projectId, person)) return r;
  return null;
}

/**
 * A person runs a rule from the Studio. `projectId`: the project they are in, for a slug that several projects use.
 * What the request sends as context never replaces the rule: the "__" keys are for runs inside the server.
 */
export async function runRuleAs(ref: string, input: any, context: any, user: AuthUser, projectId?: string) {
  if (!ref || !input) throw new ValidationError('Rule ID and input are required');
  const home = projectId ? await assertProjectAccess(projectId, user) : null;
  const rule = home ? await resolveRef<any>('rule', home.id, String(ref)) : await ruleNamed(String(ref), user);
  if (!rule || !(await canOpen(rule.projectId, String(user.userId)))) throw new NotFoundError('Rule');
  return executeRule(rule.id, input, callerContext(context), user);
}

/** What the server's own code hands over with a run, apart from the caller's context: the rule row it already holds
 *  (then the caller keeps its own record: no lookup, no execution row, no webhook), and who the run is for. */
export interface Handed { rule?: any; definition?: any; words?: string[]; filled?: boolean; by?: Run }

/** Runs a rule with the decision date of its product (or the case's own) unless a run already set one. */
export async function executeRule(ruleId: string, input: any, context: any, user: AuthUser, handed: Handed = {}) {
  if (!ruleId || !input) {
    throw new ValidationError('Rule ID and input are required');
  }
  const rule: any = handed.rule ?? await ruleNamed(String(ruleId), user);
  if (!rule) {
    throw new NotFoundError('Rule');
  }
  return onRuleDay(rule, input, async () => {
    // a rule tried by itself says which groups and words nobody holds; inside a product its step does
    if (handed.rule || isServing() || isNoting()) return executeRuleIn(rule, input, callerContext(context), user, handed);
    const notes = new Set<string>(); const res: any = await noting(notes, () => executeRuleIn(rule, input, callerContext(context), user, handed));
    if (notes.size && res.output && typeof res.output === 'object') Object.defineProperty(res.output, '_warnings', { value: [...(res.output._warnings || []), ...notedAs(notes)] });
    return res;
  });
}
async function executeRuleIn(rule: any, input: any, context: any, user: AuthUser, { rule: inline, definition, words, filled, by }: Handed) {
  // no caller calls a rule here: it is a step of what keeps the decision (a flow, a bulk run), or somebody's try
  const targetType = by || isServing() ? 'step' : 'test';
  // a topic run hands over the definition it works with; settings are filled for the product this run is for
  if (definition) rule = { ...rule, definition };
  // called by a served run (a flow, a script, a bulk run): the published version, never the working copy
  // and what was approved with it goes along into the product that is answering: also the reasons of a script, which reads no list itself
  else if (!inline && isServing()) { rule = await servedRule(rule); await calledWith(rule); }
  if (!filled) rule = await (await import('../platform/product-settings.js')).withSettings(rule, input);
  const run: Run = by ?? { userId: user.userId === SYSTEM_USER.userId ? undefined : String(user.userId) };

  const startTime = Date.now();

  try {
    assertInForce(rule);
    let output: any;

    // 1) In-process executors for non-Rust rule kinds (AI Agent / Scorecard / Script / Lookup)
    const local = rule.type === 'DECISION_TABLE' && usesGroupsOrReasons(rule.definition)
      ? evaluateTable(rule.definition, input, await reasonCatalogue(rule.projectId, rule))
      : rule.type === 'DECISION_TABLE' && String((rule.definition as any)?.hitPolicy).toUpperCase() === 'EVALUATE_ALL'
      ? executeDmnLocally(rule, input, await powerWords(rule))
      : await tryLocalExecutor(rule, input, context, words, run);
    if (local !== undefined) {
      output = local;
    } else
    // 2) Rust engine for everything else (Decision Table / Tree / Flow primitives)
    try {
      const engineDefinition = transformDefinitionForEngine(rule);

      const engineResponse = await axios.post(
        `${env.engineHubUrl}/api/v1/execute`,
        {
          rule: {
            type: rule.type,
            engine: rule.engine || 'rules',
            definition: engineDefinition,
          },
          input,
          context: { ...context, rule_id: rule.id, version: rule.version },
        },
        {
          timeout: 30000,
          headers: { 'Content-Type': 'application/json' },
        },
      );

      output = shapeByHitPolicy(rule, applyElseRow(rule, engineResponse.data && typeof engineResponse.data === 'object' && 'output' in engineResponse.data ? engineResponse.data.output : engineResponse.data));
    } catch (engineError: any) {
      if (engineError instanceof ValidationError) throw engineError;
      // Only fallback to local DMN for connection errors, not for all errors
      const isConnectionError = engineError?.code === 'ECONNREFUSED' || engineError?.code === 'ENOTFOUND' || engineError?.code === 'ETIMEDOUT';
      // a caller gets an error, never an answer worked out another way; the Studio goes on with the table evaluator of the API
      if ((isConnectionError || (engineError?.isAxiosError && !engineError.response)) && isServing()) throw Object.assign(new Error('The rules engine did not answer'), { callerText: 'the rules engine did not answer' });
      if (isConnectionError && rule.type === 'DECISION_TABLE') {
        console.log('[Execute] Engine Hub unavailable: table worked out in the API');
        output = executeDmnLocally(rule, input);
      } else {
        // Re-throw engine errors (validation, execution errors)
        const message = engineError?.response?.data?.message || engineError?.message || 'Engine execution failed';
        if (noUniqueMatch(rule, message)) output = applyElseRow(rule, null);
        else {
        // a missing input field is the caller's mistake: say which field, as a 400, not "Internal server error"
        const missing = /Path not found: ([\w.\[\]]+)/.exec(message);
        if (missing) throw new ValidationError(`Input is missing field "${missing[1]}"`);
        if (/Validation error/i.test(message)) throw new ValidationError(message.replace(/^.*Validation error:\s*/i, ''));
        throw new Error(message);
        }
      }
    }

    // a calculation line that failed: a product run reads it from the output; a rule called by itself fails as a whole
    if (!inline && isServing()) assertWorkedOut(rule, output);
    const duration = Date.now() - startTime;
    if (inline) return { id: null, ruleId: rule.id, version: rule.version, input, output, success: true, duration, executedAt: new Date().toISOString() };

    const execution = await prisma.execution.create({
      data: {
        targetType, ruleId: rule.id, programVersion: PROGRAM_VERSION,
        ruleVersion: rule.version,
        input: input as object,
        output: (output ?? undefined) as object,
        status: 'SUCCESS',
        duration,
      },
    });

    // Fire-and-forget webhook dispatch
    dispatchWebhook('execute.success', {
      executionId: execution.id,
      ruleId: rule.id, ruleSlug: rule.slug, ruleVersion: rule.version,
      input, output, duration,
    }, { workspaceId: rule.project.workspaceId, ruleId: rule.id });

    return {
      id: execution.id,
      ruleId: rule.id,
      version: rule.version,
      input,
      output,
      success: true,
      duration,
      executedAt: execution.createdAt.toISOString(),
    };
  } catch (execError) {
    const duration = Date.now() - startTime;
    const errorMsg = execError instanceof Error ? execError.message : 'Execution failed';
    if (inline) throw execError;

    const failed = await prisma.execution.create({
      data: {
        targetType, ruleId: rule.id, programVersion: PROGRAM_VERSION,
        ruleVersion: rule.version,
        input: input as object,
        status: 'FAILED',
        duration,
        error: errorMsg,
      },
    });

    dispatchWebhook('execute.error', {
      executionId: failed.id,
      ruleId: rule.id, ruleSlug: rule.slug, ruleVersion: rule.version,
      input, error: errorMsg, duration,
    }, { workspaceId: rule.project.workspaceId, ruleId: rule.id });

    throw execError;
  }
}

/**
 * Transform Prisma-format rule definition to Engine Hub format.
 * Prisma stores: { hitPolicy, inputs: [{id,name,label,type}], outputs, rules }
 * Engine expects: { nodes: [], edges: [], dmn: { hit_policy, inputs: [{name,expression,type}], outputs: [{name,label,type}], rules: [{id,inputs,outputs}] } }
 */
// Studio hit policies → DMN names the Rust engine knows (UNIQUE | FIRST | COLLECT | ANY).
//   STANDARD     all matches in rule order        → COLLECT
//   FIRST_MATCH  first match only                  → FIRST
//   ARRAY        matches folded into column arrays → COLLECT, then reshaped here
//   EVALUATE_ALL every row with a _match flag      → evaluated in the API (no engine policy)
const HIT_POLICY_TO_DMN: Record<string, string> = { STANDARD: 'COLLECT', FIRST_MATCH: 'FIRST', ARRAY: 'COLLECT' };
export function engineHitPolicy(p?: string): string {
  const k = String(p || 'FIRST').toUpperCase();
  return HIT_POLICY_TO_DMN[k] ?? k;
}
/** A "unique" table where no row matched: the engine calls it an error, here it is no answer (its Else row, or nothing), as in the other hit policies. Two or more matches stay an error. */
export const noUniqueMatch = (rule: any, message: any) => rule.type === 'DECISION_TABLE' && /UNIQUE policy: expected 1 match, got 0\b/.test(String(message || ''));
function isElseRow(r: any): boolean { return Array.isArray(r?.inputs) && r.inputs.length > 0 && r.inputs.some(isElseCell); }
// Decision Table Else row: its results are the answer when no other row matched.
export function applyElseRow(rule: any, out: any): any {
  if (rule.type !== 'DECISION_TABLE') return out;
  const def = rule.definition as any;
  const row = linesInForce(def?.rules || []).find(isElseRow);
  const empty = out == null || (Array.isArray(out) && out.length === 0) || (typeof out === 'object' && !Array.isArray(out) && Object.values(out).every(v => v == null));
  if (!row || !empty) return out;
  const names: string[] = (def?.outputs || []).map((o: any) => o.name);
  const value: Record<string, unknown> = {};
  names.forEach((n, i) => { value[n] = row.outputs?.[i] ?? null; });
  return engineHitPolicy(def?.hitPolicy) === 'COLLECT' || Array.isArray(out) ? [value] : value;
}
export function shapeByHitPolicy(rule: any, out: any): any {
  const p = String((rule.definition as any)?.hitPolicy || '').toUpperCase();
  if (p !== 'ARRAY') return out;
  const rows: any[] = Array.isArray(out) ? out : out && typeof out === 'object' ? [out] : [];
  const cols: Record<string, unknown[]> = {};
  for (const row of rows) for (const [k, v] of Object.entries(row)) (cols[k] ||= []).push(v);
  return cols;
}

// A tree kept as a step graph runs in the engine, which only works things out: a step there that calls an address,
// a model or another rule would skip the checks those steps have here (flow-runtime).
const ENGINE_STEPS = new Set(['apiInput', 'condition', 'transform', 'decisionTable']);
export function engineSteps(def: any): any {
  const other = (Array.isArray(def?.nodes) ? def.nodes : []).find((n: any) => !ENGINE_STEPS.has(String(n?.type)));
  if (other) throw new ValidationError(`Step '${other?.type}' does not run inside this kind of rule; use a flow`);
  return def;
}

export function transformDefinitionForEngine(rule: any): any {
  const def = rule.definition as any;

  if (rule.type === 'DECISION_TABLE') {
    // Engine expects { nodes, edges, dmn: { hit_policy, inputs, outputs, rules } }
    // even when the stored definition is just { rules: [...] } without metadata.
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
        hit_policy: engineHitPolicy(def?.hitPolicy),
        inputs: inputs.map((i: any) => ({
          name: i.name, expression: i.name, type: i.type || 'string',
        })),
        outputs: outputs.map((o: any) => ({
          name: o.name, label: o.label || o.name, type: o.type || 'string',
        })),
        // no Else row (applied after, when nothing matched); lines with "or" groups become one plain row per
        // alternative (the engine knows AND rows only)
        rules: expandForEngine(def),
      },
    };
  }

  // WORKFLOW type: definition already has nodes/edges format
  // Flatten nested config objects into node data for the engine
  if ((rule.type as string) === 'WORKFLOW' && def?.nodes) {
    return {
      nodes: def.nodes.map((n: any) => {
        const data = { ...(n.data || {}) };
        // Flatten nested config objects into data root for the engine
        if (data.httpConfig) { Object.assign(data, data.httpConfig); delete data.httpConfig; }
        if (data.conditionConfig) { Object.assign(data, data.conditionConfig); delete data.conditionConfig; }
        if (data.transformConfig) { Object.assign(data, data.transformConfig); delete data.transformConfig; }
        if (data.dmnConfig) { Object.assign(data, data.dmnConfig); delete data.dmnConfig; }
        // New node types
        if (data.ruleRefConfig) { Object.assign(data, data.ruleRefConfig); delete data.ruleRefConfig; }
        if (data.mlModelConfig) {
          Object.assign(data, data.mlModelConfig);
          data.endpoint = data.endpoint || process.env.ML_ENGINE_URL || 'http://localhost:50053';
          delete data.mlModelConfig;
        }
        if (data.llmPromptConfig) {
          Object.assign(data, data.llmPromptConfig);
          data.endpoint = data.endpoint || process.env.LLM_ENGINE_URL || 'http://localhost:50054';
          delete data.llmPromptConfig;
        }
        if (data.subflowConfig) { Object.assign(data, data.subflowConfig); delete data.subflowConfig; }
        return {
          id: n.id,
          type: n.type || n.node_type,
          data,
        };
      }),
      edges: (def.edges || []).map((e: any) => ({
        id: e.id,
        source: e.source,
        target: e.target,
      })),
    };
  }

  // For other types, pass definition as-is
  return engineSteps(def);
}

/** A plain table as it is worked out: columns from the schemas when it lists none; without a hit policy it stops at its first line. */
export function plainTable(rule: any): any {
  const columns = (listed: any, schema: any) => listed?.length ? listed : Object.keys(schema?.properties || {}).map(name => ({ name, type: schema.properties[name]?.type || 'string' }));
  return { ...rule.definition, inputs: columns(rule.definition?.inputs, rule.inputSchema), outputs: columns(rule.definition?.outputs, rule.outputSchema), hitPolicy: rule.definition?.hitPolicy || 'FIRST', strict: true };
}
/** The names a plain table's conditions may be written with, looked up only where one holds a power. The simulation reads them the same way. */
export async function powerWords(rule: any): Promise<{ term: string; path: string }[] | undefined> {
  return rule?.projectId && usesPower(rule.definition) ? ((await reasonCatalogue(rule.projectId, rule)) as any)?.project?.words : undefined;
}
/** A plain table worked out by the API's own evaluator, with the refusals of the engine. The simulation in Rust does the same for a `strict` table (src/sim/table.rs). */
export function executeDmnLocally(rule: any, input: any, words?: { term: string; path: string }[]): any {
  if (rule.type !== 'DECISION_TABLE') throw new Error('The rules engine did not answer');
  input = input || {};
  const def = plainTable(rule); const at = getter(input);
  // a line that gets to a field the request does not hold is refused; "is blank" is a question a missing field answers
  const missing = def.inputs.map((c: any) => !/^(any|all):|\[/.test(String(c.name)) && at(String(c.name)) === undefined);
  const reads = (c: any) => !(c === null || c === undefined || /^(|-|any|!?null|not null)$/i.test(String(c).trim()));
  if (missing.some(Boolean)) for (const r of linesInForce(def.rules || [])) {
    const i = isElseRow(r) ? -1 : missing.findIndex((m: boolean, k: number) => m && reads(r?.inputs?.[k]));
    if (i >= 0 && withWords(words, () => rowMatches(def, { inputs: r.inputs.slice(0, i) }, input))) throw new ValidationError(`Input is missing field "${def.inputs[i].name}"`);
  }
  const policy = String(def.hitPolicy).toUpperCase();
  if (policy !== 'UNIQUE' && policy !== 'ANY') return evaluateTable(def, input, [], words);
  const hits: any[] = evaluateTable({ ...def, hitPolicy: 'STANDARD' }, input, [], words);
  if (policy === 'UNIQUE' && hits.length > 1) throw new Error(`UNIQUE policy: expected 1 match, got ${hits.length}`);
  if (hits.some(h => JSON.stringify(h) !== JSON.stringify(hits[0]))) throw new Error('ANY policy: different outputs found');
  return hits[0] ?? null;
}
