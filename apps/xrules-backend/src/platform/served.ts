// What the API runs. A served decision uses approved versions only (the release live in the environment, else the latest
// published version of each rule and flow) and fails closed: a product that is not fully approved, or a step that could
// not be worked out, gives an error and never a decision. Studio and test runs keep reading the working copies.
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '../config/database.js';
import { AppError } from '../utils/errors.js';
import { contentOf } from '../services/live-version.js';
import { asApproved, contentFor, dropCopy, inRelease, keptOf, versionTag, type ServedProduct } from './product-live.js';

// ---------------------------------------------------------------- served or draft
// Set where a run starts (runArtifact, a served topic) and read by whatever it reaches: a product step, a sub-flow,
// a rule called by slug, DR.solve in a script. Nothing set = a Studio or test call: working copies.
export type RunMode = 'served' | 'draft';
const mode = new AsyncLocalStorage<RunMode>();
export const runMode = () => mode.getStore();
export const isServing = () => mode.getStore() === 'served';
export const inMode = <T>(m: RunMode, fn: () => T): T => mode.run(m, fn);

// a test run of what goes live with a request (goes-live.ts): the rules that go live with it are found as they were sent, where a caller still gets their approved version
const sent = new AsyncLocalStorage<Map<string, ReturnType<typeof contentOf>>>();
export const withSent = <T>(rules: Map<string, any>, fn: () => T): T => sent.run(rules, fn);

// ---------------------------------------------------------------- errors
export type FailedStep = { step: string; message: string };
/** The product, rule or flow asked for has nothing approved to run. */
export class NotPublishedError extends AppError {
  constructor(message: string, public steps: FailedStep[] = []) { super('NOT_PUBLISHED', message, 400, steps); }
}
/** A step of a served decision could not be worked out: there is no decision to give. */
export class StepFailedError extends AppError {
  constructor(public steps: FailedStep[], public trace: any[], public topicId: string, public release: any = null) {
    super('STEP_FAILED', `No decision: ${steps.map(s => `step "${s.step}" failed (${s.message})`).join('; ')}`, 500, steps);
  }
}

/**
 * An error in words a caller may read. A failed connection, database or HTTP client names hosts, ports and users: those
 * stay in the recorded trace, and so does every address.
 */
export function callerText(e: any): string {
  if (e?.callerText) return e.callerText;
  const raw = String(e?.response?.data?.error?.message || e?.message || e);
  if (!(e instanceof AppError) && (typeof e?.code === 'string' || e?.isAxiosError || /^Prisma/.test(e?.name || '') || /\b(ECONN\w+|ENOTFOUND|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|EPIPE|getaddrinfo)\b/.test(raw))) return 'a service or database this step uses did not answer';
  return raw.replace(/(?:\b(?:GET|POST|PUT|PATCH|DELETE|HEAD)\s+)?\bhttps?:\/\/[^\s'"<>)]+/gi, 'the service');
}

/** Codes a caller can act on: they go out as they are, with the steps; anything else is a FLOW_ERROR. */
export const REFUSALS = new Set(['STEP_FAILED', 'NOT_PUBLISHED', 'CALL_LOOP', 'CALL_TOO_DEEP', 'UNKNOWN_REFERENCE', 'EMPTY_KEY', 'NO_DECISION_DATE', 'NOT_IN_FORCE']);
/** Refusals that have their own status on a published API too, as when the product, rule or flow is called by its name. The others are a 500 there, as before. */
export const OWN_STATUS: Record<string, number> = { NO_DECISION_DATE: 422, NOT_IN_FORCE: 409 };

// a line that has no result name works nothing out that another step could read: shown in the editor, not a failed decision
const NAMELESS = /has a (formula|table) but no result name/;
/** Steps of a topic run that failed: the whole step, or a line of a calculation (only the line that failed, not those that wait for it). */
export function failedSteps(trace: any[]): FailedStep[] {
  return (trace || []).flatMap((x: any) => {
    const step = String(x?.name ?? x?.id);
    if (x?.error) return [{ step, message: String(x.callerText ?? x.error) }];
    const lines = Object.entries<any>(x?.lineErrors || {}).filter(([, e]) => !NAMELESS.test(String(e?.error ?? '')));
    const first = lines.filter(([, e]) => !e?.dependsOn);
    return (first.length ? first : lines).map(([word, e]) => ({ step, message: `line ${e?.line ?? '?'}, ${word}: ${e?.error ?? e}` }));
  });
}

// ---------------------------------------------------------------- one rule by itself
/** Not what the version reads (its lists can be long): that is read once, by whoever needs it. */
const CONTENT = { id: true, ruleId: true, version: true, definition: true, inputSchema: true, outputSchema: true, ruleVariables: true } as const;
/** A rule called on its own (by id or slug) as the API runs it: its latest published version. */
export async function servedRule<T extends { id: string; name: string; projectId: string; status: any; version: number }>(rule: T): Promise<T> {
  if (String(rule.status) === 'ARCHIVED') throw new NotPublishedError(`"${rule.name}" is archived`);
  const mine = sent.getStore()?.get(rule.id); if (mine) return { ...rule, ...mine, status: 'PUBLISHED' };
  const v = await prisma.ruleVersion.findFirst({ where: { ruleId: rule.id, status: 'PUBLISHED' as any }, orderBy: { version: 'desc' }, select: { ...CONTENT, readsAt: true, createdAt: true, changeStats: true } });
  if (v) return atVersion(rule, v);
  const { reviewRequired } = await import('../services/governance.service.js');
  if (!(await reviewRequired(rule.projectId))) return rule;                    // approval is off: a rule never published runs as it is
  throw new NotPublishedError(`"${rule.name}" has no published version. Approve and publish it first`, [{ step: rule.name, message: 'no published version' }]);
}
/** The rule row with an approved version's content in it. */
export function atVersion<T>(rule: T, v: any): T {
  return { ...rule, ...contentOf(v), version: v.version, status: 'PUBLISHED', approval: versionTag(v) };
}

// ---------------------------------------------------------------- a whole product
/** What a served topic runs, worked out once. Plain data: a batch hands it to its threads so all of them run the same versions. */
export interface ServedPlan {
  release: { id: string; name: string; scope: 'product' | 'environment'; environment?: string } | null;
  rules: Record<string, { definition: any; ruleVariables: any; inputSchema: any; outputSchema: any; version?: number }>;
  /** flow id → its published version, the graph the release holds, or neither: the working graph (only while approval is off) */
  flows: Record<string, { version?: number; graph?: any }>;
  /** steps that do not run because nobody approved them yet, or because the release that is live does not hold them */
  left: { id: string; name: string; why: string }[];
  /** the approved steps, settings, reasons and lists (platform/product-live.ts); none while the organization works without approval */
  product?: ServedProduct;
}
/** named: the release that is live names this step, so it is not a later addition that can wait */
type Step = { id: string; name: string; live: boolean; named?: boolean };

/**
 * Steps without an approved version, decided:
 * - approval is off for the organization: they run as they are (there is nobody to approve them);
 * - a release is live, or every step was approved at some point: a step added since then is left out until it is approved,
 *   so a new draft in the Studio neither changes nor stops a live product;
 * - else (never approved as a whole, or the release that is live names the step): refuse, a decision without these steps
 *   could approve what they decline.
 */
export function settleUnpublished(steps: Step[], o: { required: boolean; settled: boolean; product: string }): { run: string[]; left: Step[] } {
  const missing = steps.filter(s => !s.live);
  if (!o.required) return { run: missing.map(s => s.id), left: [] };
  const needed = missing.filter(s => !o.settled || s.named);
  if (needed.length) throw new NotPublishedError(`${o.product} cannot decide yet: ${needed.map(s => `"${s.name}"`).join(', ')} ${needed.length === 1 ? 'has' : 'have'} no published version. Approve and publish ${needed.length === 1 ? 'it' : 'them'} first`,
    needed.map(s => ({ step: s.name, message: 'no published version' })));
  return { run: [], left: missing };
}

/** The steps of a topic that can run at all: an archived one never does; once the topic has steps, one taken out of every step does not either. */
export function runnable(t: any): (id: string) => boolean {
  const stages: any[] = Array.isArray(t.stages) ? t.stages : [];
  const staged = new Set(stages.flatMap((s: any) => (s?.items || []).map(String)));
  return id => t.shape !== 'steps' || !stages.length || staged.has(id);
}

// served-complete: every step of the product was approved once. served-open: it answered callers while approval was off,
// perhaps with steps nobody ever published; keepWhatRuns gives those a version when approval is switched on.
type Mark = 'served-complete' | 'served-open';
const marked = new Set<string>();                                              // a mark is never taken back: fine to remember
async function hasMark(mark: Mark, topicId: string) {
  const key = `${mark}:${topicId}`; if (marked.has(key)) return true;
  const hit = !!(await prisma.systemSetting.findUnique({ where: { key } }));
  if (hit) marked.add(key);
  return hit;
}
async function setMark(mark: Mark, topicId: string) {
  const key = `${mark}:${topicId}`; if (marked.has(key)) return;
  await prisma.systemSetting.upsert({ where: { key }, update: {}, create: { key, value: { at: new Date().toISOString() } } });
  marked.add(key);
}

export async function servedPlan(row: { id: string; projectId: string; product: string | null; name: string }, o: { force?: boolean; tries?: number } = {}): Promise<ServedPlan> {
  const { servingOverrides } = await import('./units.js');
  const { reviewRequired } = await import('../services/governance.service.js');
  // force: approval is being switched on (keepWhatRuns)
  const approval = o.force || await reviewRequired(row.projectId); const kept = approval ? keptOf(row) : null;
  if (!approval && keptOf(row)) await dropCopy(row).catch(() => {});
  let t: any = kept ? asApproved(row, kept) : row;
  const released = await servingOverrides(t);
  if (kept && released?.scope === 'product') t = asApproved(row, await inRelease({ ...kept, rev: 0 }, released.releaseId, row.id));
  const canRun = runnable(t);
  // a step stays the product's until the product is approved without it, wherever its rule or flow is now
  const approved = new Map((kept?.items || []).map(x => [x.id, x])); const ofRelease = kept ? [...(released?.items || []).filter((x: any) => x.topic === row.id), ...(released?.scope === 'product' ? released.flows || [] : [])].filter((x: any) => x.id).map((x: any) => String(x.id)) : [];
  // of its own project only: an item of another project that names this product is no step of it
  const here = { topicId: t.id, projectId: row.projectId, status: { not: 'ARCHIVED' as any } }; const where = kept ? { OR: [here, { id: { in: [...approved.keys(), ...ofRelease] }, projectId: row.projectId }] } : here;
  let [ruleRows, flowRows] = await Promise.all([
    prisma.rule.findMany({ where, select: { id: true, name: true, slug: true, type: true, definition: true, inputSchema: true, outputSchema: true, ruleVariables: true, version: true } }),
    prisma.flow.findMany({ where, select: { id: true, name: true, slug: true } }),
  ]);
  // a copy written before that was checked may name such an item: it is left out, not missed
  const absent = [...approved.values()].filter(x => ![...ruleRows, ...flowRows].some(r => r.id === x.id)).map(x => x.id); const elsewhere = { where: { id: { in: absent }, projectId: { not: row.projectId } }, select: { id: true } } as const;
  const foreign = absent.length ? (await Promise.all([prisma.rule.findMany(elsewhere), prisma.flow.findMany(elsewhere)])).flat().map(x => x.id) : [];
  const plan: ServedPlan = { release: released ? { id: released.releaseId, name: released.release, scope: released.scope || 'product', ...(released.environment && { environment: released.environment }) } : null, rules: {}, flows: {}, left: [] };
  // a release of the whole project holds a step that moved out since: it still answers here
  const overrides: Record<string, any> = { ...released?.overrides }; const whole = released?.scope === 'environment';
  if (kept && whole) for (const r of ruleRows) if (approved.has(r.id) && !(r.id in overrides)) { const x = (released!.items || []).find((i: any) => i.key === r.slug); if (x) overrides[r.id] = x.definition; }
  if (kept && (!released || whole)) {
    const gone = released ? [] : kept.items.filter(x => !foreign.includes(x.id) && (x.kind === 'flow' || canRun(x.id)) && ![...ruleRows, ...flowRows].some(r => r.id === x.id));
    if (gone.length) throw new NotPublishedError(`${t.product || t.name} cannot decide: ${gone.map(x => `"${x.name}"`).join(', ')} ${gone.length === 1 ? 'was' : 'were'} deleted. Bring ${gone.length === 1 ? 'it' : 'them'} back, or have the product approved without ${gone.length === 1 ? 'it' : 'them'}`, gone.map(x => ({ step: x.name, message: 'deleted' })));
    // moved in, or put in a step: it starts when the product is approved with it
    const working = runnable(row); const waits = [...ruleRows.filter(r => !approved.has(r.id) && (kept.held.includes(r.id) || (!canRun(r.id) && working(r.id)))), ...flowRows.filter(f => !approved.has(f.id) && kept.held.includes(f.id))];
    plan.left.push(...waits.map(x => ({ id: x.id, name: x.name, why: 'waits for the approval of the product' })));
    ruleRows = ruleRows.filter(r => !waits.includes(r)); flowRows = flowRows.filter(f => !waits.includes(f as any));
  }
  // with a release live, what it holds runs; only a scorecard (it has its own release) runs from its own approved version
  const scorecards = new Set(released?.scorecards || []); const NOT_HELD = 'not in the release that is live';
  const open: string[] = [];                                                   // steps nobody had approved when the release was made
  const own: typeof ruleRows = []; const held: typeof ruleRows = [];
  for (const r of ruleRows.filter(x => canRun(x.id))) {
    const o = overrides[r.id];
    if (o && !o.__notInRelease) held.push(r);
    else if (!released || (!o && scorecards.has(r.slug))) own.push(r);
    else { plan.left.push({ id: r.id, name: r.name, why: NOT_HELD }); if (released.notApproved?.has(r.slug)) open.push(r.name); }
  }
  const ownFlows: typeof flowRows = [];
  for (const f of flowRows) {
    const g = released?.flows?.find(x => x.id === f.id || x.key === f.slug)?.graph;
    if (g) plan.flows[f.id] = { graph: g };
    else if (released?.flows) { plan.left.push({ id: f.id, name: f.name, why: NOT_HELD }); if (released.notApproved?.has(f.slug)) open.push(f.name); }
    else ownFlows.push(f);                                                     // no release, or one from before releases held the flows
  }
  if (open.length && !(await hasMark('served-complete', t.id))) throw new NotPublishedError(`${t.product || t.name} cannot decide with release ${released!.release}: ${open.map(n => `"${n}"`).join(', ')} ${open.length === 1 ? 'was' : 'were'} not approved when it was made. Approve ${open.length === 1 ? 'it' : 'them'} and make a new release`,
    open.map(n => ({ step: n, message: 'not approved when the release was made' })));
  // a release from before it held a rule's variables and schemas: those of its latest approved version, never the working copy's
  const extra = new Map((released?.items || []).map((x: any) => [x.key, x]));
  const noExtra = held.filter(r => !('ruleVariables' in (extra.get(r.slug) || {})));
  const ask = [...own, ...noExtra];
  const [rv, fv] = await Promise.all([
    ask.length ? prisma.ruleVersion.groupBy({ by: ['ruleId'], where: { ruleId: { in: ask.map(r => r.id) }, status: 'PUBLISHED' as any }, _max: { version: true } }) : [],
    ownFlows.length ? prisma.flowVersion.groupBy({ by: ['flowId'], where: { flowId: { in: ownFlows.map(f => f.id) }, status: 'PUBLISHED' as any }, _max: { version: true } }) : [],
  ]);
  // a step that left for another product runs the version that was approved here
  for (const x of rv) x._max.version = approved.get(x.ruleId)?.pin ?? x._max.version;
  for (const x of fv) x._max.version = approved.get(x.flowId)?.pin ?? x._max.version;
  const versions = rv.length ? await prisma.ruleVersion.findMany({ where: { OR: rv.map(x => ({ ruleId: x.ruleId, version: x._max.version! })) }, select: CONTENT }) : [];
  const liveOf = new Map(versions.map(v => [v.ruleId, v])); const flowLive = new Map(fv.map(x => [x.flowId, x._max.version!]));
  for (const r of held) plan.rules[r.id] = { ...contentOf(noExtra.includes(r) ? liveOf.get(r.id) : extra.get(r.slug)), definition: overrides[r.id] };
  const steps: Step[] = [...own.map(r => ({ id: r.id, name: r.name, live: liveOf.has(r.id), named: !!released })), ...ownFlows.map(f => ({ id: f.id, name: f.name, live: flowLive.has(f.id), named: !!released }))];
  const complete = steps.every(s => s.live);
  const required = complete || approval;
  const { run, left } = settleUnpublished(steps, { required, settled: complete || (!released && !!kept) || (!released && await hasMark('served-complete', t.id)), product: t.product || t.name });
  plan.left.push(...left.map(({ id, name }) => ({ id, name, why: 'not published yet' })));
  for (const r of own) {
    const v = liveOf.get(r.id);
    if (v) plan.rules[r.id] = { ...contentOf(v), version: v.version };
    else if (run.includes(r.id)) plan.rules[r.id] = { ...contentOf(r), version: r.version };
  }
  for (const f of ownFlows) { const v = flowLive.get(f.id); if (v) plan.flows[f.id] = { version: v }; else if (run.includes(f.id)) plan.flows[f.id] = {}; }
  if (!Object.keys(plan.rules).length && !Object.keys(plan.flows).length) throw new NotPublishedError(`${t.product || t.name} has nothing published to run`);
  // every step approved: from now on a step added later waits for its own approval without stopping the product
  if (complete && !released) await setMark('served-complete', t.id).catch(() => {});
  if (!required) await setMark('served-open', t.id).catch(() => {});
  if (!approval) return plan;
  const content = await contentFor(row, plan, ruleRows.map(r => ({ id: r.id, type: String(r.type), name: r.name })).concat(flowRows.map(f => ({ id: f.id, type: 'FLOW', name: f.name }))), foreign);
  if (!content) {                                                              // the copy was written meanwhile: once more, from what it is now
    const fresh = await prisma.topic.findFirst({ where: { id: row.id, deletedAt: null } });
    if (!fresh || (o.tries ?? 0) > 4) throw new AppError('CONFLICT', `${t.product || t.name} is being changed: try again`, 409);
    return servedPlan(fresh, { ...o, tries: (o.tries ?? 0) + 1 });
  }
  plan.product = released?.scope === 'product' ? await inRelease(content, released.releaseId, row.id) : content;
  return plan;
}

/** What answers callers now, for screens that compare with it (challenger, optimise, simulation); null = nothing is approved yet. */
export async function planOrNull(t: any): Promise<ServedPlan | null> {
  try { return await servedPlan(t); } catch (e) { if (e instanceof NotPublishedError) return null; throw e; }
}
/** One item of a call with many: its error stands in its place, the other items are answered. */
export const asRowError = (e: any) => ({ error: callerText(e), code: e instanceof AppError ? e.code : 'INTERNAL_ERROR', ...((e as any)?.details?.length && { details: e.details }) });

/** The caller's wording is kept with the execution when it differs from the error (GET /decisions/{id} answers with it). */
export const callerLineage = (error: string | undefined, text: string | undefined) => (error && text && text !== error ? { callerText: text } : {});

/** A plan as rule overrides: what each step runs, and nothing for a step that is left out. */
export function planOverrides(p: ServedPlan | null): Record<string, any> {
  if (!p) return {};
  return { ...Object.fromEntries(Object.entries(p.rules).map(([id, r]) => [id, r.definition])), ...Object.fromEntries(p.left.map(x => [x.id, { lines: [], rules: [], __notInRelease: true }])) };
}

/**
 * Approval is being switched on for an organization. A product that already answered callers may hold steps nobody
 * published, because without approval they ran as they were: they get a version holding what runs today. Without it they
 * would be taken for later additions and left out without a word.
 */
export async function keepWhatRuns(workspaceId: string, userId: string): Promise<{ rules: string[]; flows: string[] }> {
  const { writeLive, liveVersionOf } = await import('../services/live-version.js');
  const done = { rules: [] as string[], flows: [] as string[] };
  const message = 'Live when approval was switched on';
  // a topic row has no relation to its project: the organization's projects are read first
  const projects = await prisma.project.findMany({ where: { workspaceId }, select: { id: true } });
  for (const t of await prisma.topic.findMany({ where: { deletedAt: null, projectId: { in: projects.map(p => p.id) } } })) {
    const canRun = runnable(t);
    if (keptOf(t)) await dropCopy(t);                                          // from when approval was on before: not what callers get now
    if (!(await hasMark('served-complete', t.id)) && !(await hasMark('served-open', t.id))) continue;
    for (const r of await prisma.rule.findMany({ where: { topicId: t.id, projectId: t.projectId, status: { not: 'ARCHIVED' as any } } }))
      if (canRun(r.id) && !(await liveVersionOf(r.id))) { await writeLive(r, { message, userId }); done.rules.push(r.name); }
    for (const f of await prisma.flow.findMany({ where: { topicId: t.id, projectId: t.projectId, status: { not: 'ARCHIVED' as any } } })) {
      const vs = await prisma.flowVersion.findMany({ where: { flowId: f.id }, orderBy: { version: 'desc' } });
      if (vs.some(v => String(v.status) === 'PUBLISHED')) continue;
      const version = Math.max(f.version, (vs[0]?.version ?? 0) + 1);
      await prisma.flowVersion.create({ data: { flowId: f.id, version, graph: f.graph as any, inputSchema: f.inputSchema as any, outputSchema: f.outputSchema as any, status: 'PUBLISHED', message } });
      await prisma.flow.update({ where: { id: f.id }, data: { status: 'PUBLISHED', version } }); done.flows.push(f.name);
    }
    // and so do its steps, settings, reasons and lists
    const now = await prisma.topic.findFirst({ where: { id: t.id } });
    try { if (now) await servedPlan(now, { force: true }); } catch (e) { if (!(e instanceof AppError)) throw e; }
  }
  return done;
}
