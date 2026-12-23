import { Prisma } from '@prisma/client';
import { projectScope, refsInGraph, resolveRef } from './scope.js';
// Test cases for every target (rule, decision flow, API operation), suites, the publish gate
// and the nightly run. Cases run against the DRAFT — the thing that is about to be published.
import { prisma } from '../config/database.js';
import { ForbiddenError, NotFoundError, ValidationError, AppError } from '../utils/errors.js';
import { assertEdit, assertEditItem, assertProjectAccess } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';
import type { Ctx } from '../services/access.service.js';
import { stable } from '../services/live-version.js';
import { keyOf, productKey, ranOn, type Marks, type RanOn } from './ran-on.js';
import { freshly } from './fresh.js';
import type { Asked, GoesLive } from './goes-live.js';
import { runArtifact } from './runner.js';
import { mayRunTests, rehearsing, sendsWhat } from './reach-out.js';
import type { Body } from './live-use.js';
import { enqueue, registerHandler, outbox } from './queue.js';

export interface Expectation { kind: 'status' | 'equals' | 'has_finding' | 'no_finding' | 'max_ms'; path?: string; value?: any; code?: string; severity?: string }

/** The value at a path. A result may have a dot in its own name ("Max._limit"): that name comes first. */
const read = (o: any, path = '') => { const p = path.replace(/^\$\.?/, ''); return p && o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, p) ? o[p] : p.split('.').filter(Boolean).reduce((a, k) => a?.[k], o); };

const CODE = /^[A-Za-z]{1,4}\d{2,}$/;
const tokens = (x: any): string[] => (Array.isArray(x) ? x.flatMap(tokens) : String(x ?? '').split(/[\s,:;|]+/).filter(Boolean)) as string[];
/** The codes in a list or a text: "E002:M005", "M005 E002", "M009: Score Reject" → {E002, M005} / {M009}. */
function codeSet(x: any): Set<string> { const t = tokens(x); const codes = t.filter(w => CODE.test(w)); return new Set((codes.length ? codes : t).map(w => w.toUpperCase())); }
const isCodes = (x: any) => typeof x === 'string' && tokens(x).some(w => CODE.test(w)) && /[\s,:;|]/.test(x.trim());
/** An object, or a list with one in it: compared part by part, never as the text of an object, which is the same for all of them. */
const deep = (x: any): boolean => (Array.isArray(x) ? x.some(deep) : !!x && typeof x === 'object');
// 1000 = "1000", "Y" = "Y", ["M004"] = "M004" (a list matches a single expected code it holds alone, or "M004 M010")
function sameValue(v: any, e: any): boolean {
  if (JSON.stringify(v) === JSON.stringify(e)) return true;
  if (deep(v) || deep(e)) return !!v && !!e && typeof v === 'object' && typeof e === 'object' && Array.isArray(v) === Array.isArray(e) && [...new Set([...Object.keys(v), ...Object.keys(e)])].every(k => sameValue(v[k], e[k]));
  const n = (x: any) => (x === '' || x === null || x === undefined || typeof x === 'boolean' ? NaN : Number(String(x).replace(/,/g, '')));
  if (!isNaN(n(v)) && !isNaN(n(e))) return Math.abs(n(v) - n(e)) <= 1e-9 * Math.max(1, Math.abs(n(e)));
  // lists of reason codes: same codes in any order, written with ":" "," ";" or spaces, text after a code ignored
  if (Array.isArray(v) || Array.isArray(e) || (isCodes(v) && isCodes(e))) { const a = codeSet(v), b = codeSet(e); return a.size === b.size && Array.from(a).every(x => b.has(x)); }
  const blank = (x: any) => x === null || x === undefined || x === '';
  if (blank(v) && blank(e)) return true;
  return String(v ?? '').trim() === String(e ?? '').trim();
}

function check(exp: Expectation, r: { status: number; body: any; ms: number }): { ok: boolean; message: string } {
  const findings: any[] = r.body?.findings || [];
  switch (exp.kind) {
    case 'status': return { ok: r.status === Number(exp.value), message: `status ${r.status} (expected ${exp.value})` };
    case 'equals': { const v = read(r.body, exp.path); return { ok: sameValue(v, exp.value), message: `${exp.path} = ${JSON.stringify(v)} (expected ${JSON.stringify(exp.value)})` }; }
    case 'has_finding': { const hit = findings.some(f => f.ruleCode === exp.code && (!exp.severity || f.severity === exp.severity)); return { ok: hit, message: hit ? `has ${exp.code}` : `missing ${exp.code}${exp.severity ? ` at ${exp.severity}` : ''}` }; }
    case 'no_finding': { const hit = findings.some(f => f.ruleCode === exp.code); return { ok: !hit, message: hit ? `should not have ${exp.code}` : `no ${exp.code}` }; }
    case 'max_ms': return { ok: r.ms <= Number(exp.value), message: `${r.ms} ms (max ${exp.value})` };
  }
  return { ok: false, message: `unknown expectation ${(exp as any).kind}` };
}

/** What a run says without failing: a split pinned to something that is none of its arms. The case keeps its pass or fail. */
const notes = (warnings: any, step?: { id: string; name: string }) => (Array.isArray(warnings) ? warnings : []).map((w: any) => ({ ok: true, note: true, ...(step && { step: step.id }), word: w.word, message: `${step ? `${step.name}: ` : ''}${w.message}` }));
/** Steps of a topic run that failed: each fails on its own, the other steps and fields are still judged. */
const stepErrors = (trace: any[]) => (trace || []).flatMap((x: any) => [
  ...notes(x.warnings ?? x.output?._warnings, x),
  ...(x.error ? [{ ok: false, step: x.id, message: `${x.name}: ${x.error}` }] : []),
  // a calculation line that failed names its word; lines that depend on it say so
  ...Object.entries(x.lineErrors || {}).map(([w, e]: [string, any]) => ({ ok: false, step: x.id, word: w, message: `${x.name} · line ${e?.line ?? ''} ${w}: ${e?.error ?? e}` })),
]);
/** Checks for a run: a run that did not happen is one error; a failed step adds its own failed check after the fields. */
function judge(exps: Expectation[], r: { status: number; body: any; ms: number; error?: string; steps?: any[] }) {
  const checks: any[] = r.error ? [{ ok: false, message: r.error }] : [...exps.map(e => check(e, r)), ...(r.steps || [])];
  return { checks, pass: !r.error && checks.every(x => x.ok) };
}

/** userId: who the run is for, so it reaches only what they may open; none for the server's own runs. */
async function execute(c: any, userId?: string): Promise<{ status: number; body: any; ms: number; error?: string; steps?: any[] }> {
  const t0 = Date.now();
  if (c.targetType === 'rule' || (!c.targetType && c.ruleId)) {
    const { executeRule } = await import('../services/execute.service.js'); const { inMode } = await import('./served.js');
    // the rules it calls through a flow run their working copies too, as in a run of its product
    try { const out = (await inMode('draft', () => executeRule(c.ruleId || c.targetId, c.input, {}, { userId: '__system__', email: 'test@xrules', tenantId: '*', roles: ['OWNER'] } as any, userId ? { by: { projectId: c.projectId, userId } } : undefined)) as any).output; return { status: 200, body: out, ms: Date.now() - t0, steps: notes(out?._warnings) }; }
    catch (e: any) { return { status: 500, body: null, ms: Date.now() - t0, error: e.message }; }
  }
  if (c.targetType === 'topic') {
    const { runTopic } = await import('./topic-run.js');
    try { const r = await runTopic(c.targetId, c.input, userId ? { run: { projectId: c.projectId, userId } } : {}); return { status: 200, body: { ...r.output, _trace: r.trace }, ms: Date.now() - t0, steps: stepErrors(r.trace) }; }
    catch (e: any) { return { status: 500, body: null, ms: Date.now() - t0, error: e.message }; }
  }
  let projectId = c.projectId; let flowId = c.targetId; let input = c.input;
  if (c.targetType === 'operation') {
    const op = await prisma.apiOperation.findUnique({ where: { id: c.targetId }, include: { spec: true } });
    if (!op) throw new NotFoundError('Operation');
    projectId = op.spec.projectId; flowId = op.flowId;
    input = { params: c.input?.params || {}, query: c.input?.query || {}, body: c.input?.body ?? c.input ?? {} };
  }
  const r = await runArtifact(projectId, flowId, input, { draft: true, userId, record: { targetType: 'test', forceTrace: true } });
  if (r.error) return { status: 500, body: null, ms: r.ms, error: r.error };
  if (r.output?.__apiResponse) return { status: r.output.status, body: r.output.body, ms: r.ms };
  return { status: 200, body: r.output, ms: r.ms };
}

/** Run a topic's cases with some decisions replaced, without saving results (approval ripple, taking a new version). */
export async function dryRunTopic(topicId: string, overrides: Record<string, any>, userId?: string) {
  const { runTopic } = await import('./topic-run.js');
  const run = userId ? { projectId: (await prisma.topic.findUnique({ where: { id: topicId }, select: { projectId: true } }))?.projectId, userId } : undefined;
  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, orderBy: { createdAt: 'asc' } });
  const out: { id: string; name: string; pass: boolean; checks: { ok: boolean; message: string }[]; result: any }[] = [];
  for (const c of cases) {
    const exps: Expectation[] = (c.expectations as any) || (c.expected ? [{ kind: 'equals', path: '$', value: c.expected }] : []);
    const t0 = Date.now(); let r: { status: number; body: any; ms: number; error?: string; steps?: any[] };
    // judged exactly like a saved case run (same call, the trace in the body), so "now" here matches the product's own count
    try { const x = await freshly(() => runTopic(topicId, c.input, Object.keys(overrides || {}).length ? { overrides, run } : { run })); r = { status: 200, body: { ...x.output, _trace: x.trace }, ms: Date.now() - t0, steps: stepErrors(x.trace) }; }
    catch (e: any) { r = { status: 500, body: null, ms: Date.now() - t0, error: e.message }; }
    const { checks, pass } = judge(exps, r);
    const result = Object.fromEntries(exps.filter(e => e.kind === 'equals' && e.path).map(e => [e.path!, read(r.body, e.path)]));
    out.push({ id: c.id, name: c.name, pass, checks, result });
  }
  return out;
}

/** `user`: the person who asked; left out by the server's own runs (gate, suites, nightly), which checked before. */
export async function runCase(caseId: string, user?: AuthUser) {
  const c = await prisma.testCase.findUnique({ where: { id: caseId } });
  if (!c) throw new NotFoundError('Test case');
  if (user) { if (!c.projectId) throw new NotFoundError('Test case'); await assertProjectAccess(c.projectId, user); }
  return runSaved(c, user?.userId);
}
const testedBy = (c: any): [type: string, id: string] => (c.targetType === 'rule' || (!c.targetType && c.ruleId) ? ['rule', String(c.ruleId || c.targetId)] : [String(c.targetType), String(c.targetId)]);
/** The cases of a kind of item. A case of a rule made at the older address names the rule only. */
export const casesOf = (targetType: string, ids: string[]) => ({ deletedAt: null, ...(targetType === 'rule' ? { OR: [{ ruleId: { in: ids } }, { targetType, targetId: { in: ids } }] } : { targetType, targetId: { in: ids } }) });
/** The cases with a result on this content, kept at this place of it. One question for all of them: cases that read the same settings have the same marks. */
async function withMarks(where: any, ran: any[], on: RanOn, at: string[], only?: Set<string>, more: any[] = []): Promise<Set<string>> {
  const by = new Map<string, { marks: Marks; ids: string[] }>(); for (const c of ran) { const marks = await on.marks(c.input), k = JSON.stringify(marks); const g = by.get(k) || { marks, ids: [] }; g.ids.push(c.id); by.set(k, g); }
  const same = [...by.values()].map(({ marks, ids }) => ({ ...(by.size > 1 && { id: { in: ids } }), AND: Object.entries(marks).filter(([k]) => !only || only.has(k)).map(([k, equals]) => ({ lastResult: { path: [...at, k], equals } })) }));
  return new Set((same.length ? await prisma.testCase.findMany({ where: { ...where, AND: [{ OR: same }, ...more] }, select: { id: true } }) : []).map(c => c.id));
}
/** Cases counted by results on this content only. `old`: they have a result, and it is not known to be from it; `unrun`: they have none.
 *  `only`: the marks that count, of all that a case runs. */
async function counted(where: any, on?: RanOn, only?: Set<string>) {
  const cases: any[] = await prisma.testCase.findMany({ where, select: { id: true, lastStatus: true, ...(on?.asks && { input: true }) } }); const ran = cases.filter(c => c.lastStatus && c.lastStatus !== 'PENDING');
  const now = on && ran.length ? await withMarks(where, ran, on, ['ranOn'], only) : new Set(ran.map(c => c.id)), fresh = ran.filter(c => now.has(c.id));
  return { total: cases.length, unrun: cases.length - ran.length, old: ran.length - fresh.length, passed: fresh.filter(c => c.lastStatus === 'PASS').length };
}
/** The own cases of a rule or a flow, by results on it, on all it calls and on what these read, as they are now. */
export const ownCases = async (targetType: string, id: string) => counted(casesOf(targetType, [id]), await ranOn(targetType, id));
/** The cases of a product as the tests of some of its rules and flows, or of all of it. `runs`: the ones the product runs at all. `old`: how many
 *  cases have no result on these, on all they call and on the steps and settings of the product, as they are now. */
export async function productCases(topicId: string, itemIds: string[], whole = false) {
  const { draftRuns } = await import('./live-use.js'); const on = await ranOn('topic', topicId); const items = (on?.bodies || []).filter(b => !b.called && itemIds.includes(b.id));
  const part = !whole && items.length ? await draftRuns({ topicId, items }) : null;
  const n = await counted(casesOf('topic', [topicId]), whole || part ? on : undefined, part ? new Set([productKey(topicId), ...part.products.map(p => productKey(p.topic.id)), ...part.bodies.map(keyOf)]) : undefined);
  return { runs: new Set(items.map(b => b.id)), total: n.total, old: n.old + n.unrun, passed: n.passed };
}
/** The cases of a product for a request of it: by results on what goes live with it. live: that, where drafts of others are no part of it. */
export async function requestCases(r: Asked): Promise<{ total: number; old: number; passed: number; live: GoesLive | null }> {
  const live = await (await import('./goes-live.js')).goesLive(r); if (!live) { const { total, old, passed } = await productCases(r.targetId, [], true); return { total, old, passed, live }; }
  const where = casesOf('topic', [r.targetId]); const cases: any[] = await prisma.testCase.findMany({ where, select: { id: true, lastStatus: true, ...(live.on.asks && { input: true }) } }); const ran = cases.filter(c => c.lastStatus && c.lastStatus !== 'PENDING');
  // a case that ran before the draft was begun has its own result on it, a later run keeps one beside its own (a case that never ran on the working copy has only that)
  const [own, beside, good] = await Promise.all([withMarks(where, ran, live.on, ['ranOn']), withMarks(where, cases, live.on, ['goesLive', 'ranOn']), withMarks(where, cases, live.on, ['goesLive', 'ranOn'], undefined, [{ lastResult: { path: ['goesLive', 'pass'], equals: true } }])]);
  return { total: cases.length, old: cases.filter(c => !own.has(c.id) && !beside.has(c.id)).length, passed: cases.filter(c => good.has(c.id) || (own.has(c.id) && c.lastStatus === 'PASS')).length, live };
}
/** The result there is of a case on what goes live with a request: the one kept beside its own, or its own where that ran on the same. A pass counts first. */
async function standing(c: any, live: GoesLive) {
  const ranOn = await live.on.marks(c.input), was = c.lastResult as any; const same = (m: any) => !!m && Object.entries(ranOn).every(([k, v]) => m[k] === v), pass = c.lastStatus === 'PASS';
  const there = [...(same(was?.goesLive?.ranOn) ? [was.goesLive] : []), ...(c.lastStatus && c.lastStatus !== 'PENDING' && same(was?.ranOn) ? [{ at: was.at, ranOn, pass, checks: pass ? [] : (was.checks || []).filter((x: any) => !x.ok) }] : [])];
  return { ranOn, kept: there.find(x => x.pass) ?? there[0] ?? null };
}
/** Run a case on what goes live with a request. One that passed on it is not run again. */
async function runThere(c: any, live: GoesLive, userId?: string) {
  const { ranOn, kept } = await standing(c, live); if (kept?.pass) return kept;
  const t0 = Date.now(); const r = await freshly(() => live.decide(c.input, userId ? { projectId: c.projectId, userId } : undefined)).then(x => ({ status: 200, body: { ...x.output, _trace: x.trace }, ms: Date.now() - t0, steps: stepErrors(x.trace) }), (e: any) => ({ status: 500, body: null, ms: Date.now() - t0, error: String(e?.message || e) }));
  const { checks, pass } = judge(expsOf(c), r); return { at: new Date().toISOString(), ranOn, pass, checks: checks.filter(x => !x.ok) };
}
const expsOf = (c: any): Expectation[] => (c.expectations as any) || (c.expected ? [{ kind: 'equals', path: '$', value: c.expected }] : []);
type Ran = { total: number; passed: number; results: any[] };
const going = new Map<string, Promise<Ran>>();
/** Do the cases of this request run now (started on this copy of the server)? */
export const requestRuns = (reviewId: string) => going.get(reviewId);
/** The cases of a product on what goes live with its request, kept beside their results on the working copy. Who asks while they run waits for that run. */
export function runRequest(topicId: string, live: GoesLive, user: AuthUser): Promise<Ran> {
  const now = going.get(live.id); if (now) return now;
  const run = (async () => {
    const results: any[] = [], cases = await casesFor('topic', topicId), from = new Date().toISOString();
    for (const c of cases) {
      if ((await prisma.reviewRequest.findUnique({ where: { id: live.id }, select: { status: true } }))?.status !== 'PENDING') break;   // withdrawn or decided meanwhile: nothing more is sent
      const goesLive = await runThere(c, live, user.userId); results.push({ id: c.id, name: c.name, ...goesLive });
      // beside the result that stands there now: a run on the working copy may keep another one at the same moment, and halves of two results are none
      for (let tries = 0; tries < 5; tries++) {
        const at = await prisma.testCase.findUnique({ where: { id: c.id }, select: { input: true, expectations: true, lastStatus: true, lastResult: true } }); if (!at || otherCase(c, at)) break;
        const was: any = at.lastResult; const same = { id: c.id, lastStatus: at.lastStatus, ...(was?.at && { lastResult: { path: ['at'], equals: was.at } }) };
        if ((await prisma.testCase.updateMany({ where: same, data: { lastResult: { ...(was || {}), goesLive } as any } })).count) break;
      }
    }
    const ran = results.filter(r => r.at >= from).length, passed = results.filter(r => r.pass).length; if (ran && cases[0].projectId) await (await import('../services/governance.service.js')).audit(cases[0].projectId, user, 'review.cases', 'topic', topicId, { reviewId: live.id, ran, passed, total: results.length });
    return { total: results.length, passed, results };
  })().finally(() => going.delete(live.id));
  going.set(live.id, run); return run;
}
/** A product was sent for approval while drafts of others lie in its reach: its cases ran on these too, so they run once on what was sent, for the
 *  person who sent it. Whoever approves may only read, and could not start a run that writes or sends. */
export async function runOnAsking(r: Asked, user: AuthUser) { const live = await (await import('./goes-live.js')).goesLive(r); if (live) runRequest(r.targetId, live, user).catch(e => console.error('[approval] the test cases of a request did not run', r.id, e?.message || e)); }
/** The cases that will run when this is sent, where such a run writes or sends: the person is told before. */
export async function runsOnAsking(r: Asked, user: AuthUser): Promise<{ cases: number; without: string } | null> {
  if (!(await testsReachOut('topic', r.targetId, true))) return null;
  const { total, passed, live } = await requestCases(r); return live && passed < total && await live.sends() ? { cases: total - passed, without: await (await import('./goes-live.js')).withoutWords(live.without, user) } : null;
}
/** A run a person starts on a page. unasked: the page starts it by itself when it opens, so it does not start where it would write or send: the answer is `asks`,
 *  and whether this person may start it. request: on what goes live with the request of the product that waits, where that is not the working copy. */
export async function runAsked(targetType: string, targetId: string, user: AuthUser, o: { unasked?: unknown; request?: unknown } = {}): Promise<Ran & { asks?: true; mayRun?: boolean }> {
  const none = { total: 0, passed: 0, results: [] }, unasked = o.unasked === true;
  if (unasked && (!(await assertTarget(targetType, targetId, user)) || !(await casesFor(targetType, targetId)).length)) return none;
  const live = o.request === true && targetType === 'topic' && await assertTarget(targetType, targetId, user) ? await waitingFor(targetType, targetId) : null;
  let known: Promise<boolean> | undefined; const sends = () => (known ??= live ? live.sends() : testsReachOut(targetType, targetId)), may = () => mayRunTests(targetType, targetId, null, user, false, sends);
  if (unasked && await sends()) return { ...none, asks: true, mayRun: await may().then(() => true, e => { if (e instanceof ForbiddenError) return false; throw e; }) };
  await may(); return live ? runRequest(targetId, live, user) : runForTarget(targetType, targetId, user.userId);
}
const waitingFor = async (type: string, id: string) => (type === 'topic' ? (await import('./goes-live.js')).waitingWith(id) : null);
/** What is written with a case when what it sends or expects is another: its result was one of the case as it stood before. */
export const NOT_RUN = { lastStatus: 'PENDING' as const, lastResult: Prisma.DbNull };
export const otherCase = (was: any, now: any) => ['input', 'expectations'].some(k => now[k] !== undefined && JSON.stringify(stable(now[k])) !== JSON.stringify(stable(was[k])));
/** Run a case and keep its result, with the marks of what it ran on (ran-on.ts); who may run it was asked before. `on`: read once for a run of
 *  many, before the first, so that an edit meanwhile leaves results that count as old. live: what goes live with the request of its product that waits. The case runs on that as
 *  well where it writes and sends nothing; else a run performs such a step once, on the working copy, and the request has a run of its own (runRequest). */
async function runSaved(c: any, userId?: string, on?: RanOn, live?: GoesLive | null) {
  if (live === undefined) live = await waitingFor(...testedBy(c)); on ??= await ranOn(...testedBy(c)); const marks = await on?.marks(c.input);
  const r = await freshly(() => execute(c, userId)); const { checks, pass } = judge(expsOf(c), r);
  const lastResult: any = { at: new Date().toISOString(), status: r.status, ms: r.ms, checks, output: r.body, ...(marks && { ranOn: marks }) }; const said = { id: c.id, name: c.name, pass, ...(r.error && { error: r.error }), ...lastResult };
  if (rehearsing()) return said;   // steps were left out: no result that a request may count
  if (live) { const row = { ...c, ...(await prisma.testCase.findUnique({ where: { id: c.id }, select: { lastStatus: true, lastResult: true } })) }; const goesLive = await live.sends() ? (await standing(row, live)).kept : await runThere(row, live, userId); if (goesLive) lastResult.goesLive = goesLive; }
  // edited while it ran (a run of many takes minutes): this is no result of the case as it is now
  const now = await prisma.testCase.findUnique({ where: { id: c.id }, select: { input: true, expectations: true } });
  if (!now || !otherCase(c, now)) await prisma.testCase.update({ where: { id: c.id }, data: { lastStatus: r.error ? 'ERROR' : pass ? 'PASS' : 'FAIL', lastResult } });
  return { ...said, ...lastResult };
}

async function casesFor(targetType: string, targetId: string) {
  if (targetType === 'api_spec') { const ops = await prisma.apiOperation.findMany({ where: { specId: targetId } }); return prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'operation', targetId: { in: ops.map(o => o.id) } } }); }
  return prisma.testCase.findMany({ where: casesOf(targetType, [targetId]) });
}

/** The caller may open the project the target is in; false for a target that never has cases (a release, a setting change). */
async function assertTarget(targetType: string, targetId: string, user: AuthUser): Promise<boolean> {
  const q: any = { where: { id: String(targetId) }, select: { projectId: true } };
  let t: { projectId: string } | null | undefined;
  switch (targetType) {
    case 'rule': t = await prisma.rule.findUnique(q) as any; break;
    case 'topic': t = await prisma.topic.findUnique(q) as any; break;
    case 'flow': case 'decision_flow': t = await prisma.flow.findUnique(q) as any; break;
    case 'api_spec': t = await prisma.apiSpec.findUnique(q) as any; break;
    case 'operation': t = (await prisma.apiOperation.findUnique({ where: q.where, select: { spec: { select: { projectId: true } } } }))?.spec; break;
    case 'project': t = { projectId: q.where.id }; break;
    default: return false;
  }
  if (!t) throw new NotFoundError('Test target');
  return (await assertProjectAccess(t.projectId, user)).id === t.projectId;   // a project may be asked for by its slug: no cases are kept under that
}

/** `userId`: the person who asked (their access is checked and the run is kept in the history); none for the server's own runs.
 *  `by`: a run of the server on behalf of a person, which is not in the history but reaches only what they may open. */
export async function runForTarget(targetType: string, targetId: string, userId?: string, by = userId) {
  const cases = userId && !(await assertTarget(targetType, targetId, { userId } as AuthUser)) ? [] : await casesFor(targetType, targetId);
  const results = []; const startedAt = new Date().toISOString();
  const on = cases.length ? await ranOn(targetType, targetId) : undefined, live = cases.length ? await waitingFor(targetType, targetId) : null;
  for (const c of cases) results.push(await runSaved(c, by, on, live));
  await recordRun(targetType, targetId, userId, startedAt, results);
  return { total: results.length, passed: results.filter(r => r.pass).length, results };
}

const kindOf = (n: any) => String(n?.type || n?.data?.kind || '').toLowerCase();
/** A step that sends or writes something a test run does not take back. */
const sends = (n: any) => !!sendsWhat(n);
/** A test run is a real run. Do the tests of this product, flow, API operation or API write to a database, call another system or send a message?
 *  live: does what is approved do so, as well as the draft? */
export async function testsReachOut(targetType: string, targetId: string, live = false, projects = new Set<string>()): Promise<boolean> {
  const { productsIn, draftRuns, itemRuns } = await import('./live-use.js'); const seen = new Set<string>();
  const flow = async (id: string | null | undefined, sub = false): Promise<boolean> => {
    const key = `${id}|${sub}`; if (!id || seen.has(key)) return false; seen.add(key);
    const f = await prisma.flow.findUnique({ where: { id }, select: { kind: true, graph: true, projectId: true } }); if (!f) return false;
    if (f.kind !== 'DECISION' && f.kind !== 'API') return true;
    // a sub-flow runs its published graph, the flow itself its working copy
    const graph: any = sub ? (await prisma.flowVersion.findFirst({ where: { flowId: id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { graph: true } }))?.graph : f.graph;
    if ((graph?.nodes || []).some(sends)) return true;
    // a product that only the request names (a gateway) may be any of the project
    for (const id of productsIn(graph)) if (await topic(id ? { topicId: id } : { topicId: { not: null }, projectId: f.projectId })) return true;
    const refs = [...refsInGraph(graph).filter(r => r.kind === 'flow').map(r => r.ref), ...(graph?.nodes || []).filter((n: any) => kindOf(n) === 'foreach' && n.data?.flow).map((n: any) => String(n.data.flow))];
    for (const ref of refs) if (await flow((await resolveRef<any>('flow', f.projectId, ref).catch(() => null))?.id, true)) return true;
    return false;
  };
  // the flows among a product's steps run too
  const topic = async (where: { topicId: any; projectId?: string }): Promise<boolean> => {
    for (const f of await prisma.flow.findMany({ where: { ...where, status: { not: 'ARCHIVED' } }, select: { id: true } })) if (await flow(f.id) || (live && await flow(f.id, true))) return true;
    return false;
  };
  // the rules that run, and what they call, however deep: a rule can be a flow of its own
  const rules = async (bodies: Body[]): Promise<boolean> => {
    if (await runsReachOut(bodies, projects)) return true; const ids = live ? bodies.filter(b => b.kind === 'rule').map(b => b.id) : []; if (!ids.length) return false;
    const last = new Map<string, any>(); for (const v of await prisma.ruleVersion.findMany({ where: { ruleId: { in: ids }, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, distinct: ['ruleId'] })) if (!last.has(v.ruleId)) last.set(v.ruleId, v);
    return runsReachOut((await draftRuns({ topicId: null, items: bodies.filter(b => last.has(b.id)).map(b => ({ ...b, content: last.get(b.id).definition, vars: last.get(b.id).ruleVariables })) })).bodies, projects);
  };
  if (targetType === 'decision_flow' || targetType === 'flow') return await flow(targetId) || rules((await itemRuns('flow', targetId)).bodies);
  if (targetType === 'topic') return await topic({ topicId: targetId }) || rules((await draftRuns(targetId)).bodies);
  if (targetType === 'rule') return rules((await itemRuns('rule', targetId)).bodies);
  if (targetType !== 'operation' && targetType !== 'api_spec') return targetType !== 'project';   // a kind nobody knows is not taken for harmless
  for (const o of await prisma.apiOperation.findMany({ where: targetType === 'operation' ? { id: targetId } : { specId: targetId }, select: { flowId: true } })) if (await flow(o.flowId) || (live && await flow(o.flowId, true)) || await rules((await itemRuns('flow', o.flowId)).bodies)) return true;
  return false;
}
/** Does a run of these rules and flows write or send? One that takes its product from the request may run any product of its project. */
export async function runsReachOut(bodies: Body[], projects = new Set<string>()): Promise<boolean> {
  const { graphOf, productsIn, writesOrSends } = await import('./live-use.js'); if (writesOrSends(bodies)) return true;
  for (const b of bodies) {
    if (projects.has(b.projectId) || !productsIn(graphOf(b)).includes(null)) continue; projects.add(b.projectId);
    for (const t of await prisma.topic.findMany({ where: { projectId: b.projectId, deletedAt: null }, select: { id: true } })) if (await testsReachOut('topic', t.id, true, projects)) return true;
  }
  return false;
}

/** Runs of a target started from the studio: the request returns at once and the page asks for the state, so a long run
 *  (many cases, a proxy that cuts slow requests) never leaves the page waiting on a request that will not answer. */
type RunState = { id: number; running: boolean; startedAt: string; finishedAt?: string; total: number; done: number; passed: number; error?: string; again?: boolean };
const runs = new Map<string, RunState>();
let runSeq = 0;
export function runState(targetType: string, targetId: string): RunState | { running: false; id: 0 } {
  return runs.get(`${targetType}:${targetId}`) || { running: false, id: 0 };
}
/** A finished run of a topic's or a rule's cases is kept in the history (Test results) with what passed per expected value. */
async function recordRun(targetType: string, targetId: string, userId: string | undefined, startedAt: string, results: { id: string; name: string; pass: boolean; checks?: { ok: boolean; message: string; note?: boolean }[] }[]) {
  if (!['topic', 'rule'].includes(targetType) || !userId || !results.length) return;
  const t = targetType === 'topic'
    ? await prisma.topic.findFirst({ where: { id: targetId }, select: { id: true, name: true, projectId: true } })
    : await prisma.rule.findFirst({ where: { id: targetId }, select: { id: true, name: true, projectId: true } });
  const proj = t && await prisma.project.findFirst({ where: { id: t.projectId }, select: { id: true, workspaceId: true } });
  if (!t || !proj) return;
  const fields: Record<string, [number, number]> = {};
  for (const r of results) for (const c of (r.checks || []).filter(x => !x.note)) { const f = String(c.message).split(' ')[0]; const x = (fields[f] ||= [0, 0]); x[1]++; if (c.ok) x[0]++; }
  const passed = results.filter(r => r.pass).length;
  await prisma.auditLog.create({ data: { workspaceId: proj.workspaceId, userId, action: `${targetType}.cases.run`, resource: targetType, resourceId: t.id,
    details: { projectId: proj.id, [targetType]: t.name, startedAt, finishedAt: new Date().toISOString(), total: results.length, passed, failed: results.length - passed, fields,
      results: results.map(r => ({ id: r.id, name: r.name, pass: r.pass, checks: (r.checks || []).filter(c => !c.ok).map(c => c.message) })) } as any } }).catch(() => {});
}

/** Case runs kept in the history (products and rules), newest first. */
export async function topicRuns(projectIds: string[], take = 200) {
  const rows = await prisma.auditLog.findMany({ where: { OR: [{ action: 'topic.cases.run', resource: 'topic' }, { action: 'rule.cases.run', resource: 'rule' }] }, orderBy: { createdAt: 'desc' }, take: 1000 });
  return rows.filter(r => projectIds.includes(String((r.details as any)?.projectId))).slice(0, take).map(r => {
    const d: any = r.details || {};
    return { id: r.id, targetType: r.resource, targetId: r.resourceId, ...(r.resource === 'topic' ? { topicId: r.resourceId } : {}), name: d.topic || d.rule, createdAt: r.createdAt, by: r.userId, ...d };
  });
}

export async function startRun(targetType: string, targetId: string, userId?: string) {
  const key = `${targetType}:${targetId}`;
  const cur = runs.get(key);
  // a run asked for while one is going is done once more after it (it would read the old version otherwise)
  if (cur?.running) { cur.again = true; return cur; }
  const cases = await casesFor(targetType, targetId);
  const st: RunState = { id: ++runSeq, running: true, startedAt: new Date().toISOString(), total: cases.length, done: 0, passed: 0 };
  runs.set(key, st);
  (async () => {
    const results: any[] = [];
    try {
      const on = await ranOn(targetType, targetId).catch(() => undefined), live = await waitingFor(targetType, targetId).catch(() => undefined);   // each case then asks again and says what is wrong
      for (const c of cases) {
        try { const r = await runSaved(c, userId, on, live); results.push(r); if (r.pass) st.passed++; } catch (e: any) { st.error = String(e?.message || e); results.push({ id: c.id, name: c.name, pass: false, checks: [{ ok: false, message: `error ${st.error}` }] }); }
        st.done++;
      }
    } finally {
      st.running = false; st.finishedAt = new Date().toISOString();
      await recordRun(targetType, targetId, userId, st.startedAt, results);
      if (st.again) { st.again = false; startRun(targetType, targetId, userId).catch(() => {}); }
    }
  })();
  return st;
}

/** Publish gate: every test case of the target must pass. */
export async function assertTestsPass(targetType: string, targetId: string) {
  if (process.env.XRULES_TEST_GATE === 'off') return;
  const r = await runForTarget(targetType, targetId);
  if (r.passed < r.total) throw new AppError('TESTS_FAILED', `Tests failed: ${r.total - r.passed} of ${r.total} cases`, 409);
  return r;
}

// ---- CRUD
const KINDS: Record<string, string[]> = { status: ['value'], equals: ['path'], has_finding: ['code'], no_finding: ['code'], max_ms: ['value'] };
/** Reject malformed expectations when saving, with a message that says what is expected. */
function checkExpectations(list: any) {
  if (!Array.isArray(list) || !list.length) throw new ValidationError('Add at least one expectation');
  list.forEach((e: any, i: number) => {
    const need = KINDS[e?.kind];
    if (!need) throw new ValidationError(`Expectation ${i + 1}: "kind" must be one of ${Object.keys(KINDS).join(', ')}`);
    for (const f of need) if (e[f] === undefined || e[f] === '') throw new ValidationError(`Expectation ${i + 1} (${e.kind}) needs "${f}"`);
  });
}

type CaseRef = { targetType?: string | null; targetId?: string | null; ruleId?: string | null; projectId?: string | null };
/** Cases belong to the team that owns what they test: only those who may edit the rule, flow, product or operation change its cases. */
export async function assertCaseEdit(c: CaseRef, user: AuthUser) {
  const type = c.targetType || (c.ruleId ? 'rule' : 'project'); const id = String(c.targetId || c.ruleId || c.projectId || '');
  const ac = await import('../services/access.service.js');
  // cases of flows and APIs: people in no team need the integration role as well, an editor of the project is not enough
  const integration = async (projectId: string, ctx: Omit<Ctx, 'projectId' | 'workspaceId'> = {}) => {
    const p = await assertEdit(projectId, user, 'integration', ctx); await ac.assertCan(user, 'integration', 'edit', { ...ctx, projectId: p.id, workspaceId: p.workspaceId }); return p;
  };
  if (type === 'operation') { const o = await prisma.apiOperation.findUnique({ where: { id }, include: { spec: { select: { projectId: true } } } }); if (o) return integration(o.spec.projectId); }
  else if (type !== 'project') { const { area, projectId, ...ctx } = await ac.areaOf(type, id); if (projectId) return area === 'integration' ? integration(projectId, ctx) : assertEditItem(type, id, user); }
  if (!c.projectId) throw new NotFoundError('Test case');
  return type === 'operation' || type === 'decision_flow' ? integration(c.projectId) : assertEdit(c.projectId, user, 'products');   // the project's own cases, or what it tested is gone
}
/** Several cases at once: every different thing they test is checked, once. */
export async function assertCasesEdit(cases: CaseRef[], user: AuthUser) {
  for (const c of new Map(cases.map(x => [`${x.targetType}|${x.targetId || x.ruleId}|${x.projectId}`, x])).values()) await assertCaseEdit(c, user);
}
/** One audit entry per thing tested, with the names of the cases. */
export async function logCases(cases: (CaseRef & { name: string })[], user: AuthUser, action: string) {
  const { audit } = await import('../services/governance.service.js'); const { areaOf } = await import('../services/access.service.js');
  const by = new Map<string, typeof cases>();
  for (const c of cases) { const k = `${c.projectId}|${c.targetType}|${c.targetId || c.ruleId}`; by.set(k, [...(by.get(k) || []), c]); }
  for (const l of by.values()) {
    const type = String(l[0].targetType || 'rule'), id = String(l[0].targetId || l[0].ruleId || l[0].projectId || '');
    const projectId = l[0].projectId || (await areaOf(type, id)).projectId;                  // an older case names its rule only
    if (projectId) await audit(projectId, user, action, type, id, { count: l.length, cases: l.slice(0, 50).map(c => c.name) });
  }
}
/** Remove cases (kept, not erased) or bring them back; who and which is in the audit trail. */
export async function stampCases(ids: any, user: AuthUser, remove: boolean) {
  const list = (Array.isArray(ids) ? ids : []).map(String).slice(0, 5000);
  const cases = await prisma.testCase.findMany({ where: { id: { in: list } }, select: { id: true, name: true, projectId: true, targetType: true, targetId: true, ruleId: true } });
  await assertCasesEdit(cases, user);
  const r = await prisma.testCase.updateMany({ where: { id: { in: cases.map(c => c.id) } }, data: remove ? { deletedAt: new Date(), deletedBy: user.userId } : { deletedAt: null, deletedBy: null } });
  await logCases(cases, user, remove ? 'case.remove' : 'case.restore');
  return { count: r.count };
}
/** A case joins suites of its own organization only: a suite runs every case that names it. */
async function assertSuites(ids: any, projectId: string) {
  const want = Array.from(new Set((Array.isArray(ids) ? ids : []).map(String))); if (!want.length) return;
  const own = await prisma.testSuite.findMany({ where: { id: { in: want }, project: { workspace: { projects: { some: { id: projectId } } } } }, select: { id: true } });
  if (own.length !== want.length) throw new NotFoundError('Test suite');
}
export async function createCase(data: Parameters<typeof addCase>[0], user: AuthUser) { const c = await addCase(data, user); await logCases([c], user, 'case.create'); return c; }
/** The case itself, without its audit entry: a sheet writes one for all its rows. */
async function addCase(data: { projectId?: string; name: string; targetType: string; targetId: string; input: any; expectations: Expectation[]; suiteIds?: string[] }, user: AuthUser) {
  checkExpectations(data.expectations);
  if (!['rule', 'decision_flow', 'operation', 'topic'].includes(data.targetType)) throw new ValidationError('targetType must be rule, decision_flow, operation or topic');
  // the case lives with its target, so it can be created from the tenant-level Testing screen
  const t: any = (user as any).tenant;
  const inTenant = t ? { project: { workspaceId: t.id } } : {};
  let targetId = data.targetId; let owner: string | undefined;
  if (data.targetType === 'decision_flow') { const f = await prisma.flow.findFirst({ where: { ...inTenant, OR: [{ id: targetId }, { slug: targetId }] } }); if (!f) throw new NotFoundError('Flow'); targetId = f.id; owner = f.projectId; }
  if (data.targetType === 'rule') { const r = await prisma.rule.findFirst({ where: { ...inTenant, OR: [{ id: targetId }, { slug: targetId }] } }); if (!r) throw new NotFoundError('Rule'); targetId = r.id; owner = r.projectId; }
  if (data.targetType === 'operation') { const o = await prisma.apiOperation.findUnique({ where: { id: targetId }, include: { spec: { select: { projectId: true } } } }); if (!o) throw new NotFoundError('Operation'); owner = o.spec.projectId; }
  if (data.targetType === 'topic') { const tp = await prisma.topic.findFirst({ where: { id: targetId, deletedAt: null } }); if (!tp) throw new NotFoundError('Product'); owner = tp.projectId; }
  const p = await assertCaseEdit({ targetType: data.targetType, targetId, projectId: owner }, user);
  await assertSuites(data.suiteIds, p.id);
  return prisma.testCase.create({ data: { name: data.name, projectId: p.id, targetType: data.targetType, targetId, ruleId: data.targetType === 'rule' ? targetId : null, input: data.input ?? {}, expectations: data.expectations as any, suiteIds: data.suiteIds || [] } });
}
export async function listCases(projectIdOrSlug: string, user: AuthUser, f: { targetType?: string; targetId?: string; suiteId?: string }) {
  const ids = await projectScope(projectIdOrSlug, user);
  return prisma.testCase.findMany({ where: { deletedAt: null, projectId: { in: ids }, ...(f.targetType ? { targetType: f.targetType } : {}), ...(f.targetId ? { targetId: f.targetId } : {}), ...(f.suiteId ? { suiteIds: { has: f.suiteId } } : {}) }, orderBy: { name: 'asc' } });
}
export async function updateCase(id: string, data: any, user: AuthUser) { const { changed, ...c } = await changeCase(id, data, user); if (changed) await logCases([c], user, 'case.update'); return c; }
async function changeCase(id: string, data: any, user: AuthUser) {
  const c = await prisma.testCase.findUnique({ where: { id } }); if (!c?.projectId) throw new NotFoundError('Test case');
  await assertCaseEdit(c, user);
  if (data.expectations !== undefined) checkExpectations(data.expectations);
  if (Array.isArray(data.suiteIds)) await assertSuites(data.suiteIds.filter((x: any) => !(c.suiteIds || []).includes(x)), c.projectId);
  const u: any = {}; for (const k of ['name', 'input', 'expectations', 'suiteIds']) if (data[k] !== undefined) u[k] = data[k];
  const changed = Object.keys(u).some(k => JSON.stringify(stable(u[k])) !== JSON.stringify(stable((c as any)[k])));
  return { ...(await prisma.testCase.update({ where: { id }, data: { ...u, ...(otherCase(c, u) && NOT_RUN) } })), changed };
}

/** Save a whole test sheet for one target: rows with an id are updated, rows without are created,
 *  and ids listed in `removed` are stamped deleted (kept, not erased). */
export async function saveSheet(data: { targetType: string; targetId: string; rows: any[]; removed?: string[] }, user: AuthUser) {
  // everything is checked before anything is written: a sheet is not saved by half
  const ids = (data.rows || []).map((r: any) => r.id).filter(Boolean).map(String);
  if (ids.length) await assertCasesEdit(await prisma.testCase.findMany({ where: { id: { in: ids } } }), user);
  const gone = data.removed?.length ? await prisma.testCase.findMany({ where: { id: { in: data.removed.map(String) }, deletedAt: null } }) : [];
  await assertCasesEdit(gone, user);
  // a new row may name its rule or flow by slug (createCase finds it): then only the saved count goes back
  const known = await assertTarget(data.targetType, data.targetId, user).catch(e => { if (e instanceof NotFoundError && data.rows?.length) return false; throw e; });
  const made: any[] = [], kept: any[] = [];
  for (const row of data.rows || []) {
    const name = String(row.name || '').trim();
    if (!name) continue;
    const exps = (row.expectations || []).filter((e: any) => e && e.kind && !(e.kind === 'equals' && (e.path ?? '') === ''));
    if (row.id) kept.push(await changeCase(row.id, { name, input: row.input ?? {}, expectations: exps }, user));
    else made.push(await addCase({ name, targetType: data.targetType, targetId: data.targetId, input: row.input ?? {}, expectations: exps, suiteIds: row.suiteIds || [] }, user));
  }
  await logCases(made, user, 'case.create'); await logCases(kept.filter(c => c.changed), user, 'case.update');
  if (gone.length) await stampCases(gone.map(c => c.id), user, true);
  return { saved: made.length + kept.length, cases: known ? await casesFor(data.targetType, data.targetId) : [] };
}

export async function listForTarget(targetType: string, targetId: string, user: AuthUser) {
  if (!(await assertTarget(targetType, targetId, user))) return [];
  const cases = await casesFor(targetType, targetId);
  return cases.sort((a, b) => a.createdAt < b.createdAt ? -1 : 1);
}

/** Run a suite (cases whose suiteIds contain it) and keep the run. */
export async function runSuite(suiteId: string, user: AuthUser | null) {
  const suite = await prisma.testSuite.findUnique({ where: { id: suiteId } });
  if (!suite) throw new NotFoundError('Test suite');
  if (user) await assertProjectAccess(suite.projectId, user);
  const run = await prisma.testRun.create({ data: { testSuiteId: suiteId, status: 'RUNNING', startedAt: new Date() } });
  const own = await prisma.project.findMany({ where: { workspace: { projects: { some: { id: suite.projectId } } } }, select: { id: true } });
  const cases = await prisma.testCase.findMany({ where: { suiteIds: { has: suiteId }, projectId: { in: own.map(p => p.id) } } });
  const on = new Map<string, [RanOn | undefined, GoesLive | null]>(); for (const c of cases) { const [type, id] = testedBy(c), k = `${type}|${id}`; if (!on.has(k)) on.set(k, [await ranOn(type, id), await waitingFor(type, id)]); }
  const results = []; for (const c of cases) results.push(await runSaved(c, user?.userId, ...on.get(testedBy(c).join('|'))!));
  const passed = results.filter(r => r.pass).length;
  return prisma.testRun.update({ where: { id: run.id }, data: { status: passed === results.length ? 'SUCCESS' : 'FAILED', passed, failed: results.length - passed, totalRows: results.length, finishedAt: new Date(), coverage: { results } as any } });
}

// nightly: all suites; failures go to the outbox as webhook alerts if NIGHTLY_ALERT_URL is set
registerHandler('tests.nightly', async () => {
  for (const s of await prisma.testSuite.findMany({ where: { deletedAt: null } })) {
    const r = await runSuite(s.id, null);
    if (r.failed && process.env.NIGHTLY_ALERT_URL) await outbox('webhook', process.env.NIGHTLY_ALERT_URL, { event: 'tests.nightly.failed', suite: s.name, failed: r.failed, total: r.totalRows });
  }
});
export async function scheduleNightly(now = new Date()) {
  if (now.getHours() === 2 && now.getMinutes() === 0) await enqueue('tests.nightly', {}, { dedupeKey: `nightly:${now.toISOString().slice(0, 10)}` });
}
