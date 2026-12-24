// Run a whole topic for one applicant: every step in order, each decision and calculation reading what the
// earlier ones worked out. Reason codes raised in any step are collected; the final reason is the one with the
// best priority in the project's catalogue. Used by topic test cases and by the test strip beside an editor.
import { prisma } from '../config/database.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { tableWords } from '../services/rule-tables.js';
import { outOfDays } from '../services/effective.js';
import { callerText, failedSteps, inMode, runMode, runnable, REFUSALS, servedPlan, StepFailedError, type ServedPlan } from './served.js';
import { answering, asApproved, besideCopy, bringing, broughtReason, callsOthers, catalogueOf, settingRows, type Catalogue } from './product-live.js';
import { assertReach, deeper, tooDeep, type Run } from './scope.js';
import { rehearsing } from './reach-out.js';
import { memoryOf } from './fresh.js';
import { dayFor, NoDecisionDateError } from './decision-day.js';
import { recordUnder } from './decision-record.js';
import { applyLimits, type Limit } from './limits-run.js';

const SYSTEM = { userId: '__system__', email: 'test@xrules', tenantId: '*', roles: ['OWNER'] } as any;
const REASON_KEYS = new Set(['reasons', 'reason', 'reasonText', 'outcome', 'decisionResult', 'clear', 'setDecision', '_errors', '_trace', '_unknown']);
/** Words every step can read: what earlier steps raised. */
export const RUN_WORDS = ['reasons so far', 'outcomes so far', 'top reason so far', 'top outcome so far'];

/** What a topic answers when no reason fires, and its decision date. */
export type OutcomeRow = { name: string; sentAs: string | null; priority: number };
export const topicSettings = (t: any) => {
  const s = t?.settings && typeof t.settings === 'object' ? t.settings : {};
  const outcomes: OutcomeRow[] | null = Array.isArray(s.outcomes) && s.outcomes.length ? s.outcomes : null;
  const nrOutcome = s.noReason?.outcome || 'Approve';
  const row = outcomes?.find(o => String(o.name).toLowerCase() === String(nrOutcome).toLowerCase());
  // in it only when it is set: the marks of a result (ran-on.ts) are made of what is in here
  return { decisionDate: s.decisionDate || null, ...(s.decisionDateField ? { decisionDateField: String(s.decisionDateField) } : {}), outputs: { result: s.outputs?.result || null, decision: s.outputs?.decision || null, reasons: s.outputs?.reasons || null, reasonText: s.outputs?.reasonText || null } as Record<'result' | 'decision' | 'reasons' | 'reasonText', string | null>,
    outcomes, noReason: { outcome: nrOutcome, result: row ? row.sentAs || row.name : s.noReason?.result || nrOutcome, code: (s.noReason?.code as string) || null } };
};
const sameWord = (a: any, b: any) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
/** The code other systems receive for an outcome: the topic's outcome table, else the outcome itself. */
export const sentAs = (outcomes: OutcomeRow[] | null, outcome: any) => { const r = outcomes?.find(o => String(o.name).toLowerCase() === String(outcome ?? '').toLowerCase()); return r ? r.sentAs || r.name : outcome; };

/** A topic's outcomes before it has its own table: each outcome its reasons lead to (most severe reason first), sent as the
 *  code most of its reasons carry, then the outcome when no reason fires. Running with this table gives the same answers. */
export function deriveOutcomes(settings: any, reasons: { code: string; outcome: string; result?: string | null; priority: number }[]): OutcomeRow[] {
  const by = new Map<string, { name: string; first: number; codes: Map<string, number> }>();
  for (const r of [...reasons].sort((a, b) => a.priority - b.priority)) {
    const k = String(r.outcome || 'Decline'); const x = by.get(k.toLowerCase()) || { name: k, first: r.priority, codes: new Map() };
    const code = r.result || k; x.codes.set(code, (x.codes.get(code) || 0) + 1); by.set(k.toLowerCase(), x);
  }
  const nr = settings?.noReason || {}; const nrName = nr.outcome || 'Approve';
  const rows = Array.from(by.values()).filter(x => x.name.toLowerCase() !== nrName.toLowerCase()).sort((a, b) => a.first - b.first)
    .map(x => ({ name: x.name, sentAs: Array.from(x.codes.entries()).sort((a, b) => b[1] - a[1])[0][0] }));
  rows.push({ name: nrName, sentAs: nr.result || by.get(nrName.toLowerCase()) && Array.from(by.get(nrName.toLowerCase())!.codes.keys())[0] || nrName });
  return rows.map((r, i) => ({ name: r.name, sentAs: r.sentAs === r.name ? null : r.sentAs, priority: i + 1 }));
}

/** Take reasons out of the running list: codes, "outcome:Reject" (every code of that outcome) or "all". */
export function clearReasons(codes: string[], specs: string[], info: (c: string) => { outcome?: any }): string[] {
  const gone = codes.filter(c => specs.some(sp => { const t = String(sp).trim(); if (/^all$/i.test(t)) return true; const m = t.match(/^outcome\s*[:=]?\s*(.+)$/i); return m ? String(info(c).outcome).toLowerCase() === m[1].trim().toLowerCase() : t === c; }));
  gone.forEach(c => codes.splice(codes.indexOf(c), 1)); return gone;
}

/**
 * serve: a decision for a caller (the API, bulk runs, decide-from-database). It runs approved versions only, and a step that
 * fails gives a StepFailedError instead of a decision (platform/served.ts). Without it, or inside a draft run of an API or a
 * flow in the Studio, the working copies run and a failed step shows in the trace.
 */
/** run: who asks for it (a flow or a person): products within their reach only.
 *  reads: what the overrides read beyond the approved content, approved together with them (a challenger). */
/** What a check puts in the place of a rule, whatever its type: the values it gives, or the error it ends with. */
export type StandIn = { gives?: Record<string, any>; fails?: string };
export const standIn = (s: StandIn) => ({ __standIn: s });
type ServeOptions = { run?: Run; overrides?: Record<string, any>; reads?: Catalogue | null; serve?: boolean; plan?: ServedPlan; /** The day of a simulation: it counts for every case, whatever the case or the product names. */ day?: string | null;
  /** The limits a simulation was started with, in the place of the ones in force now. */ limits?: Limit[] };

/** What a run works with: the plan of a served run, else the live release for a draft API run, else the working copies. */
async function sourcesOf(t: any, opts: ServeOptions, cacheMs = 0) {
  const extra = opts.overrides || {};
  if (opts.plan || (opts.serve && runMode() !== 'draft')) {
    const plan = opts.plan || await (cacheMs ? cached(`p|${t.id}|${await servingKey()}`, cacheMs, () => servedPlan(t)) : servedPlan(t));
    return { plan: bringing(plan, opts.reads), overrides: extra, release: plan.release };
  }
  const live = opts.serve ? await (await import('./units.js')).servingOverrides(t) : null;
  return { plan: null, overrides: live ? { ...live.overrides, ...extra } : extra, release: live ? { id: live.releaseId, name: live.release, scope: live.scope || 'product' as const } : null };
}
/** The operation's pinned environment or release: two operations of one product may serve different releases. */
async function servingKey() { const p = (await import('./units.js')).servingPin.getStore(); return `${p?.environment ?? ''}|${p?.releaseId ?? ''}`; }

export async function runTopic(topicId: string, input: any, opts: ServeOptions & { cacheMs?: number; scorecards?: boolean; /** The day it was asked, where neither the case nor the product names one. */ asOf?: Date } = {}) {
  const row = opts.cacheMs ? await cached(`t|${topicId}`, opts.cacheMs, () => prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }))
    : await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } });
  if (!row) throw new NotFoundError('Product');
  if (opts.run) await assertReach(row.projectId, opts.run, 'Product');
  const { onDay } = await import('../services/table-eval.js');
  const { plan, overrides, release } = await sourcesOf(row, opts, opts.cacheMs);
  // a caller gets the approved steps and settings, the Studio the ones being worked on
  const t = plan?.product ? asApproved(row, plan.product) : row; const set = topicSettings(t);
  const day = await dayFor(t.projectId, input, set, opts).catch((e: any) => { throw e instanceof NoDecisionDateError ? Object.assign(e, { topicId: t.id }) : e; });
  const res: any = await inMode(plan ? 'served' : 'draft', () => onDay(day, () => runSteps(t, input, set, overrides, opts.cacheMs || 0, plan, opts.run, opts.limits)));
  if (plan) assertDecided(res.trace, t.id, release);
  // live decisions keep each library scorecard's own answer for the model validation report (never blocks the decision)
  if (opts.serve && plan && opts.scorecards !== false && !rehearsing() && recordUnder() !== null) import('./scorecard-results.js').then(m => m.recordScorecards(t.id, res.trace, release?.name)).catch(() => {});
  return release ? Object.assign(res, { release }) : res;
}

/** Fail closed: a decision with a failed step is not given, because the step could have declined or cut the amount. */
function assertDecided(judged: any[], topicId: string, release: any, trace = judged) {
  const failed = failedSteps(judged);
  if (failed.length) throw new StepFailedError(failed, trace, topicId, release);
}

/** A topic loaded once for many rows (batch runs): what it serves, its rules per product, the catalogue and words.
 *  decide() gives the same answer as runTopic() but reads nothing from the database after the first row of each product. */
export async function compileTopic(topicId: string, opts: ServeOptions = {}) {
  const row = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } });
  if (!row) throw new NotFoundError('Product');
  const { onDay } = await import('../services/table-eval.js');
  const { plan, overrides, release } = await sourcesOf(row, opts);
  const t = plan?.product ? asApproved(row, plan.product) : row; const set = topicSettings(t);
  // read once, so that every row and every product in the rows is held to the same ones
  const limits = opts.limits ?? await (await import('./limits.js')).limitsFor(t.projectId, t.id);
  const preps = new Map<string, Promise<PreparedSteps>>();
  const prepFor = (product: string | null) => {
    let p = preps.get(product ?? ''); if (!p) { p = prepareSteps(t, product, overrides, 0, undefined, plan, limits); preps.set(product ?? '', p); p.catch(() => preps.delete(product ?? '')); }
    return p;
  };
  return {
    topic: t, set, release: release ? { id: release.id, name: release.name } : null, plan,
    async decide(input: any, { asOf, ...o }: { lines?: boolean; asOf?: Date; run?: Run } = {}): Promise<{ output: any; trace: any[] }> {
      const product = typeof input?.product === 'string' && input.product.trim() ? input.product.trim() : t.product || null;
      const [prep, day] = await Promise.all([prepFor(product), dayFor(t.projectId, input, set, { day: opts.day, asOf })]);
      const res = await inMode(plan ? 'served' : 'draft', () => onDay(day, () => execSteps(prep, input, set, o)));
      // of a draft a failed step shows in the trace, and only a limit without an answer takes the decision away: the engine does the same
      assertDecided(plan ? res.trace : res.trace.filter((x: any) => x.id === 'limits'), t.id, release, res.trace);
      return res;
    },
  };
}

// API calls (topicCall node) read the topic's decisions, settings and reason list through a short cache:
// a newly published version reaches the API within cacheMs; test runs (fresh.ts) and Studio runs never use it.
const remembered = new Map<string, { at: number; v: Promise<any> }>();
function cached<T>(key: string, ms: number, load: () => Promise<T>): Promise<T> {
  const hot = memoryOf(remembered); const c = hot.get(key);
  if (c && Date.now() - c.at < ms) return c.v;
  const v = load(); hot.set(key, { at: Date.now(), v }); v.catch(() => hot.delete(key));
  return v;
}

async function runSteps(t: any, input: any, set: ReturnType<typeof topicSettings>, overrides: Record<string, any>, cacheMs = 0, plan: ServedPlan | null = null, run?: Run, given?: Limit[]) {
  const product = typeof input?.product === 'string' && input.product.trim() ? input.product.trim() : t.product || null;
  return execSteps(await prepareSteps(t, product, overrides, cacheMs, input, plan, given), input, set, { run });
}

/** Everything a topic run reads from the database, loaded once: the rules (settings filled for one product), flows,
 *  the order they run in, the reason catalogue and the project's words. Pure data, so a batch can reuse it for every row. */
export type PreparedSteps = { t: any; rules: any[]; flows: any[]; order: string[]; base: any; words: string[]; called?: string[]; plan?: ServedPlan | null; /** what every decision must keep, and the words the steps work out */ limits?: Limit[]; made?: string[] };
export async function prepareSteps(row: any, product: string | null, overrides: Record<string, any>, cacheMs = 0, input?: any, plan: ServedPlan | null = null, given?: Limit[]): Promise<PreparedSteps> {
  const approved = plan?.product ?? null; const t = approved ? asApproved(row, approved) : row;
  const topicId = t.id;
  const { OF_THIS, withSettings } = await import('./product-settings.js');
  // a decision replaced for this run (approval ripple, a newer library version) and settings filled for the product
  const stages: any[] = Array.isArray(t.stages) ? (t.stages as any[]) : [];
  // an archived decision never runs; once the topic has steps, a decision taken out of every step does not run either
  const canRun = runnable(t);
  // a served run takes each rule from the plan (approved versions); a rule that is not in it does not run
  const inPlan = (r: any) => {
    if (overrides[r.id]?.__standIn) return { ...r, ...(plan?.rules[r.id] || {}), definition: {}, libraryRef: null, standIn: overrides[r.id].__standIn };
    if (overrides[r.id]) return overrides[r.id].__notInRelease ? null : { ...r, ...(plan?.rules[r.id] || {}), definition: overrides[r.id], libraryRef: null };
    if (!plan) return r;
    const p = plan.rules[r.id]; if (!p) return null;
    return { ...r, definition: p.definition, ruleVariables: p.ruleVariables, inputSchema: p.inputSchema, outputSchema: p.outputSchema, ...(p.version !== undefined && { version: p.version }), status: 'PUBLISHED',
      // where each line came from is kept for the working copy only
      libraryRef: r.libraryRef && typeof r.libraryRef === 'object' ? { ...r.libraryRef, origins: undefined } : r.libraryRef };
  };
  // steps come from the product's own project only: an item of another project that names this product is no step of it.
  // an approved step runs until the product is approved without it, also when it is archived or in another product now
  const whereOf = (ids: string[]) => { const here = { topicId, projectId: t.projectId, status: { not: 'ARCHIVED' as any } }; return approved ? { OR: [here, { id: { in: ids }, projectId: t.projectId }] } : here; };
  const loadRules = async () => {
    const rs: any[] = (await prisma.rule.findMany({ where: whereOf(Object.keys(plan?.rules || {})), orderBy: { createdAt: 'asc' } })).filter(r => canRun(r.id)).map(inPlan).filter(Boolean);
    const rows = approved && rs.some(r => JSON.stringify(r.definition ?? null).includes(OF_THIS)) ? await settingRows(t.projectId, approved) : undefined;
    return Promise.all(rs.map(x => withSettings(x, input, product, rows).catch((e: any) => ({ ...x, settingError: String(e?.message || e) }))));
  };
  const loadFlows = async () => (await prisma.flow.findMany({ where: whereOf(Object.keys(plan?.flows || {})), orderBy: { createdAt: 'asc' } })).filter(f => !plan || f.id in plan.flows);
  const useCache = cacheMs > 0 && !Object.keys(overrides).length;
  // served and draft runs never share an entry, nor do two sets of versions
  const what = plan ? `served|${planKey(plan)}` : 'draft';
  const [rules, flows] = useCache
    ? await Promise.all([cached(`r|${topicId}|${product ?? ''}|${what}`, cacheMs, loadRules), cached(`f|${topicId}|${what}`, cacheMs, loadFlows)])
    : await Promise.all([loadRules(), loadFlows()]);
  const order: string[] = [];
  // within a step, a rule that works out a word runs before the rules that use it; else the step's own order
  for (const s of stages) for (const i of byDependency((s?.items || []).map(String), rules)) if (!order.includes(i)) order.push(i);
  for (const r of rules) if (!order.includes(r.id)) order.push(r.id);
  for (const f of flows) if (!order.includes(f.id)) order.push(f.id);
  const { reasonCatalogue, wordPaths } = await import('../services/execute.service.js');
  const beside = approved && callsOthers(rules, flows) ? await (useCache ? cached(`n|${t.projectId}`, cacheMs, () => besideCopy(t.projectId)) : besideCopy(t.projectId)) : null;
  const own = approved && catalogueOf(approved, beside);
  const [base, words] = own ? [own.base, own.words] : await Promise.all([useCache ? cached(`c|${t.projectId}`, cacheMs, () => reasonCatalogue(t.projectId)) : reasonCatalogue(t.projectId),
    useCache ? cached(`w|${t.projectId}`, cacheMs, () => wordPaths(t.projectId)) : wordPaths(t.projectId)]);
  // approved limits count for every run: a served one, one of an older release, a challenger, a draft. Without them there is no decision
  const loadLimits = async () => (await import('./limits.js')).limitsFor(t.projectId, topicId);
  const limits = given ?? await (useCache ? cached(`l|${t.projectId}|${topicId}`, cacheMs, loadLimits) : loadLimits());
  return { t, rules, flows, order, base, words, ...(own?.called && { called: own.called }), plan, limits, ...(limits.length && { made: madeBy(rules, flows) }) };
}
/** What a served answer depends on, one part each; whatever else can change the answer is added at the end. The steps that a live
 *  release holds have no version here ("id@", "id@release"): then only the first part, the release, says what they hold. */
export const planParts = (p: ServedPlan): string[] => [
  p.release?.id ?? '',
  String(p.product?.rev ?? ''),
  Object.entries(p.rules).map(([id, r]) => `${id}@${r.version ?? ''}`).join(','),
  Object.entries(p.flows).map(([id, v]) => `${id}@${v.version ?? (v.graph ? 'release' : 'working')}`).join(','),
];
/** Two plans with the same key may share what was read for them. */
export const planKey = (p: ServedPlan) => planParts(p).join('|');

/** Run the steps on one input with what prepareSteps loaded: no database reads for decisions, tables and calculations. */
// loaded once: a dynamic import per row goes through the module loader every time (slow in the compiled build)
let stepMods: Promise<[typeof import('../services/execute.service.js'), typeof import('../services/table-eval.js')]> | null = null;
export const execSteps = (prep: PreparedSteps, input: any, set: ReturnType<typeof topicSettings>, opts: { lines?: boolean; run?: Run } = {}) =>
  answering({ projectId: prep.t.projectId, product: prep.plan?.product, base: prep.base, words: prep.called }, () => stepsOf(prep, input, set, opts));
async function stepsOf(prep: PreparedSteps, input: any, set: ReturnType<typeof topicSettings>, opts: { lines?: boolean; run?: Run }) {
  const { t, rules, flows, order, base, words, plan } = prep;
  const by = deeper({ projectId: t.projectId as string, userId: opts.run?.userId, depth: opts.run?.depth });
  const [{ executeRule, runCalc }, { evaluateTable, notedAs, noting, rowMatches, usesGroupsOrReasons }] = await (stepMods ||= Promise.all([import('../services/execute.service.js'), import('../services/table-eval.js')]));
  // the list is shared between runs: each run gets its own copy to hang noReason on
  const catalogue = Object.assign([...base], { project: base.project, noReason: set.noReason });
  const ctx: any = JSON.parse(JSON.stringify(input || {}));
  const out: Record<string, any> = {}; const codes: string[] = []; const trace: any[] = [];
  // the rule that raised it in this run says what it means, else the approved copy; a code neither holds is not approved yet
  const info = (c: string) => broughtReason(c) || catalogue.find((x: any) => x.code === c) || { code: c, text: c, outcome: 'Decline', result: null, priority: Number.MAX_SAFE_INTEGER };
  const topOf = (cs: string[]) => [...cs.map(info)].sort((a: any, b: any) => a.priority - b.priority)[0] as any;
  // what earlier steps raised, readable by the later steps as words
  const soFar = () => { const top = topOf(codes); ctx['reasons so far'] = [...codes]; ctx['outcomes so far'] = Array.from(new Set(codes.map(c => String(info(c).outcome)))); ctx['top reason so far'] = top?.code ?? null; ctx['top outcome so far'] = top?.outcome ?? null; };
  soFar();
  let decision: { value: string; step: string } | null = null;
  // a step's lines clear what earlier steps raised first ("M005", "outcome:Reject", "all"), then add their own
  const clearing = (specs: string[]) => clearReasons(codes, specs, info);
  let step: { added: string[]; cleared: string[]; errors?: any; overrides?: { word: string; earlier: string }[] } = { added: [], cleared: [] };
  // which step last set each word: a later step that sets it again wins, and the trace says whose value it replaced
  const setBy = new Map<string, string>(); let stepName = '';
  const take = (o: any) => {
    if (!o || typeof o !== 'object') return;
    // "every line with its result": the lines that did not match are shown, they set nothing
    if (Array.isArray(o)) { o.forEach(x => { if (x?._match !== false) take(x); }); return; }
    if (Array.isArray(o.clear)) step.cleared.push(...clearing(o.clear.map(String)));
    if (o._errors && typeof o._errors === 'object') step.errors = { ...(step.errors || {}), ...o._errors };
    for (const [k, v] of Object.entries(o)) {
      if (k === 'reasons' && Array.isArray(v)) { v.forEach(c => { if (!codes.includes(String(c))) { codes.push(String(c)); step.added.push(String(c)); } }); continue; }
      if (k === 'setDecision' && typeof v === 'string' && v.trim()) { decision = { value: v.trim(), step: '' }; continue; }
      if (REASON_KEYS.has(k) || k === 'lines' || k === '_match') { if (k === 'lines') take(v); continue; }
      const was = setBy.get(k);
      if (was !== undefined && was !== stepName && !(step.overrides || []).some(x => x.word === k)) (step.overrides ||= []).push({ word: k, earlier: was });
      setBy.set(k, stepName);
      ctx[k] = v; out[k] = v;
    }
  };
  for (const id of order) {
    const r = rules.find(x => x.id === id);
    const f = r ? null : flows.find(x => x.id === id);
    if (!r && !f) continue;
    step = { added: [], cleared: [] }; const before = decision; stepName = r?.name || f?.name || id;
    // approved content stops at what is missing; any other run goes on, and the step says it
    const notes = new Set<string>(); const note = <T>(fn: () => T): T => (plan?.product ? fn() : noting(notes, fn));
    try {
      let o: any; let lines: number[] | undefined;
      const off = r && !(r as any).standIn ? outOfDays(r.definition) : null; if (off) { trace.push({ id, name: r!.name, skipped: off }); continue; }
      if ((r as any)?.settingError) throw new Error((r as any).settingError);
      const standIn = (r as any)?.standIn as StandIn | undefined;
      if (standIn?.fails) throw new Error(standIn.fails);
      if (standIn) o = structuredClone(standIn.gives ?? {});
      else if (r) {
        const def: any = r.definition || {};
        // which lines matched, for the trace (a batch row whose trace is not kept skips it)
        if (r.type === 'DECISION_TABLE' && opts.lines !== false) lines = (def.rules || []).map((row: any, i: number) => (rowMatches(def, row, ctx) ? i + 1 : 0)).filter(Boolean);
        o = r.type === 'DECISION_TABLE' && usesGroupsOrReasons(def) ? note(() => evaluateTable(def, ctx, catalogue)) : ((await note(() => executeRule(r.id, ctx, {}, SYSTEM, { rule: r, definition: def, words, filled: true, by }))) as any).output;
      } else {
        const { runArtifact } = await import('./runner.js');
        const p = plan?.flows[f!.id];
        const res = await note(() => runArtifact(t.projectId, f!.id, ctx, { ...(!p ? { draft: true } : p.graph ? { graph: p.graph } : p.version ? { version: p.version } : { workingGraph: true }), userId: by.userId, depth: by.depth }));
        if (res.error) throw Object.assign(new Error(res.error), { callerText: res.callerText });
        o = res.output;
      }
      take(o);
      if (decision && decision !== before) (decision as any).step = r?.name || f?.name || '';
      soFar();
      // where each line came from: the library (and its version) or this product
      const origins: string[] | undefined = (r as any)?.libraryRef?.origins;
      const from = origins && lines ? lines.map(n => origins[n - 1] || '') : origins && r?.type === 'FORMULA' ? origins : undefined;
      trace.push({ id, name: r?.name || f?.name, ...(r && { version: (r as any).version, state: String((r as any).status || '').toLowerCase() }), lines, output: o, ...(from && { from }), ...((r as any)?.libraryRef?.itemId && { origin: (r as any).libraryRef.mode }),
        ...(step.added.length && { added: step.added }), ...(step.cleared.length && { cleared: step.cleared }), ...(decision && decision !== before ? { decision: (decision as any).value } : {}),
        ...(step.errors && { lineErrors: step.errors }), ...((notes.size || (o as any)?._warnings?.length) && { warnings: [...((o as any)?._warnings || []), ...notedAs(notes)] }), ...(step.overrides && { overrides: step.overrides }) });
    } catch (e: any) {
      // through a flow or a script the error comes back as a text: callers and the record of the refusal need its code
      if (tooDeep(e)) throw REFUSALS.has(e?.code) ? e : new AppError(/ends up calling itself/.test(String(e?.message)) ? 'CALL_LOOP' : 'CALL_TOO_DEEP', String(e?.message || e), 500);
      soFar();
      // the trace keeps the error as it was; a caller of the API reads callerText
      const error = String(e?.response?.data?.error?.message || e?.message || e); const text = callerText(e);
      trace.push({ id, name: r?.name || f?.name, error, ...(text !== error && { callerText: text }) });
    }
  }
  // steps nobody approved yet did not run: the trace says so
  for (const x of plan?.left || []) if (!rules.some(r => r.id === x.id) && !flows.some(y => y.id === x.id)) trace.push({ id: x.id, name: x.name, skipped: x.why });
  const top = topOf(codes);
  const d = decision as { value: string; step: string } | null;
  const plain = set.noReason.code ? (catalogue.find((x: any) => x.code === set.noReason.code) as any)?.text ?? null : null;
  const final: any = { ...out, reasons: codes, reason: top?.code ?? null, // no reason raised, or a step approved in spite of them: the catalogue's default entry (e.g. RF00 "Approve") gives the final reason text
    reasonText: (d && plain && sameWord(d.value, set.noReason.outcome) ? plain : top?.text) ?? plain, outcome: d ? d.value : top ? top.outcome : set.noReason.outcome,
    // the code sent out: a reason that names its own code keeps it; else the outcome table's "sent as"
    decisionResult: d ? (set.outcomes ? sentAs(set.outcomes, d.value) : d.value) : top ? top.result || sentAs(set.outcomes, top.outcome) : set.noReason.result };
  // the topic names the words that receive the top reason's result, the final decision and the reasons list
  // a step that sets the result word itself (e.g. a table row that leaves it blank) keeps its value
  if (set.outputs.result && !Object.prototype.hasOwnProperty.call(out, set.outputs.result)) final[set.outputs.result] = final.decisionResult;
  if (set.outputs.decision) final[set.outputs.decision] = final.outcome;
  if (set.outputs.reasons) final[set.outputs.reasons] = codes;
  if (set.outputs.reasonText) final[set.outputs.reasonText] = final.reasonText;
  const judged = applyLimits(prep.limits || [], { ctx, final, set, made: prep.made }, { runCalc, sentAs }); if (judged.trace) trace.push(judged.trace);
  return { output: judged.output, trace };
}

/** Bring in many cases at once: each row has input words and expected results (by data path).
 *  An expected null is checked as "must be blank"; '' (an empty cell) is not checked. */
export async function importCases(data: { projectId?: string; topicId?: string; rows: { name?: string; input: any; expected: Record<string, any> }[]; replace?: boolean }, user: any) {
  const { assertEdit, assertEditItem } = await import('../services/_access.js');
  let projectId = data.projectId; let targetType = 'project'; let targetId: string | undefined = undefined;
  if (data.topicId) { const t = await prisma.topic.findFirst({ where: { id: data.topicId, deletedAt: null } }); if (!t) throw new NotFoundError('Product'); projectId = t.projectId; targetType = 'topic'; targetId = t.id; }
  const p = targetId ? await assertEditItem('topic', targetId, user) : await assertEdit(String(projectId), user, 'products');
  targetId ||= p.id;
  const gone = data.replace ? await prisma.testCase.findMany({ where: { deletedAt: null, targetType, targetId }, select: { id: true } }) : [];
  if (gone.length) await (await import('./testing.js')).stampCases(gone.map(c => c.id), user, true);
  const out = await writeCases({ projectId: p.id, targetType, targetId, rows: (data.rows || []).map(({ name, input, expected }) => ({ name, input, expected })) });   // where a case comes from is not for the sender to say
  await (await import('../services/governance.service.js')).audit(p.id, user, 'case.import', targetType, targetId, { ...out, removed: gone.length });
  return out;
}
/** The cases themselves, without the check: for a project that is being filled by the system (template, import). */
export async function writeCases({ projectId, targetType, targetId, rows }: { projectId: string; targetType: string; targetId: string; rows: { name?: string; input: any; expected: Record<string, any>; /** the recorded decision it is made from (decision-cases.ts) */ source?: any }[] }) {
  const existing = await prisma.testCase.findMany({ where: { deletedAt: null, targetType, targetId }, select: { id: true, name: true, source: true } });
  const { NOT_RUN } = await import('./testing.js'); const mark = await (await import('./decision-cases.js')).markFor(targetType, targetId); let created = 0, updated = 0;
  for (const [i, row] of (rows || []).entries()) {
    const name = String(row.name || `Case ${i + 1}`).trim().slice(0, 200);
    const expectations = Object.entries(row.expected || {}).filter(([, v]) => v !== '' && v !== undefined).map(([path, value]) => ({ kind: 'equals', path, value })); const source = row.source ?? mark(row.input);
    // a recorded decision that has a case is that case, whatever it is called by now
    const its = row.source ? existing.filter(e => (e.source as any)?.executionId === row.source.executionId) : []; const hit = its.find(e => e.name === name) ?? its[0] ?? existing.find(e => e.name === name);
    if (hit) { await prisma.testCase.update({ where: { id: hit.id }, data: { input: row.input ?? {}, expectations: expectations as any, ...NOT_RUN, ...(source && { source }) } }); updated++; }
    else { await prisma.testCase.create({ data: { name, projectId, targetType, targetId, input: row.input ?? {}, expectations: expectations as any, ...(source && { source }) } }); created++; }
  }
  return { created, updated };
}

/** Cases brought in before the project had a topic move to the first topic made. */
export async function adoptProjectCases(projectId: string, topicId: string) {
  await prisma.testCase.updateMany({ where: { deletedAt: null, targetType: 'project', targetId: projectId }, data: { targetType: 'topic', targetId: topicId } });
}

/** Words a rule works out, and the text it reads them from. */
export function makes(r: any): string[] {
  const d: any = r?.definition || {};
  if (Array.isArray(d.lines)) return d.lines.flatMap((l: any) => [String(l?.name || ''), ...(l?.table?.kind === 'lookup' ? (l.table.outputs || []).map(String) : [])]).filter(Boolean);
  return (d.outputs || []).map((o: any) => String(o?.name || '')).filter(Boolean);
}
/** The words the steps of a product work out. */
export const madeBy = (rules: any[], flows: any[]): string[] => [...new Set([...rules.flatMap(makes), ...flows.flatMap(f => Object.keys(f?.outputSchema?.properties || {}))])];
function reads(r: any): string { const d: any = r?.definition || {}; return JSON.stringify({ i: d.inputs, r: d.rules, l: (d.lines || []).map((l: any) => (l?.table ? tableWords(l.table).join(' ') : l?.expr)) }); }
/** For each of these rules, those among them that work out a word it reads. */
export function needsOf(ids: string[], rules: any[]): Map<string, Set<string>> {
  const of = new Map(ids.map(id => [id, rules.find(r => r.id === id)]));
  const needs = new Map<string, Set<string>>();
  for (const a of ids) {
    const ra = of.get(a); const txt = ra ? reads(ra) : '';
    needs.set(a, new Set(ids.filter(b => b !== a && of.get(b) && makes(of.get(b)).some(w => new RegExp(`(?<![\\w.])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w])`).test(txt)))));
  }
  return needs;
}
export function byDependency(ids: string[], rules: any[]): string[] {
  const needs = needsOf(ids, rules);
  const out: string[] = []; const seen = new Set<string>(); const busy = new Set<string>();
  const visit = (id: string) => { if (seen.has(id) || busy.has(id)) return; busy.add(id); for (const n of ids) if (needs.get(id)!.has(n)) visit(n); busy.delete(id); seen.add(id); out.push(id); };
  ids.forEach(visit);
  return out;
}

/** Remove (stamp) or bring back several test cases at once. */
export async function stampCases(ids: any, user: any, remove: boolean) {
  return (await import('./testing.js')).stampCases(ids, user, remove);
}
