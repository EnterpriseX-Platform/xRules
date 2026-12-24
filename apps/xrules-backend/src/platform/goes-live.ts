// What goes live with a request: a product with its steps, settings, reasons and lists as they were sent; a rule or a flow as it was sent; and with
// either of them what the same person sent along. Of every other rule, flow and product the approved version answers. Somebody else's draft is no part
// of it: the request is neither held up nor let through by a result on that draft. Where there is no such draft, that is what the test cases run
// anyway (null here). The cases of a rule or a flow run it by itself; one without cases is tested by those of its product, on the product as it
// answers with it.
import { prisma } from '../config/database.js';
import { contentOf, sameContent, stable } from '../services/live-version.js';
import { leaning, type Leaning } from './leans-on.js';
import { bodyKey, draftRuns, itemRuns, type Body } from './live-use.js';
import { approvedWith, asApproved, calledContent, keptOf, liveContent, productChanged, readsAsSent, readsWith, type Catalogue } from './product-live.js';
import { ranOn, type RanOn, type ReadsIn } from './ran-on.js';
import { inMode, runnable, withSent, type ServedPlan } from './served.js';
import { canOpen } from './scope.js';
import { mayViewIds } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';

/** targetType: of a product where it is left out. along: what a person is about to send with it, while nothing was sent yet. */
export type Asked = { id?: string; targetType?: string; targetId: string; submittedBy: string; submittedById?: string | null; createdAt: Date; evidence?: any; along?: string[] };
export type Left = { id: string; kind: 'rule' | 'flow' | 'topic'; name: string; projectId: string };
/** Approved before this one, which calls it or reads a word it works out. */
export type First = Left & { why: 'calls' | 'reads' };
/** id: the request. type, target: whose test cases run. key: the same for two requests with which the same goes live. without: the drafts that are no part
 *  of it. on: the marks of a run of it. same: every part of one submission that these cases test goes live like this. runsIt: a rule or a flow that the cases of its product test: does the product run it then. sends: does a run of
 *  it write or send. run: a run of it, loaded once for many cases. */
export type GoesLive = { id: string; type: string; target: string; key: string; without: Left[]; on: RanOn; same: boolean; runsIt: boolean; sends: () => Promise<boolean>; run: (input: any, by?: { projectId: string; userId: string }) => Promise<{ status?: number; output: any; trace?: any[] }> };
const byPerson = (a: Asked, b: Asked) => (a.submittedById && b.submittedById ? a.submittedById === b.submittedById : a.submittedBy === b.submittedBy);
/** One submission of a product makes a request for each part of it, one after the other. */
const sentAlong = (x: Asked, r: Asked) => byPerson(x, r) && (+new Date(x.createdAt) <= +new Date(r.createdAt) || (!!r.evidence?.submission && x.evidence?.submission === r.evidence.submission));
type Sent = Asked & { targetType: string };
/** Everything this person has waiting: rules, flows and products. */
async function waitingOf(r: Asked): Promise<Sent[]> {
  const rows = await prisma.reviewRequest.findMany({ where: { status: 'PENDING', targetType: { in: ['rule', 'decision_flow', 'topic'] }, OR: [{ submittedBy: r.submittedBy }, ...(r.submittedById ? [{ submittedById: r.submittedById }] : [])] }, select: { targetType: true, targetId: true, submittedBy: true, submittedById: true, createdAt: true, evidence: true } });
  return (rows as Sent[]).filter(x => byPerson(x, r));
}
/** What a person sent along with this request: rules, flows and the product itself. One that was sent later is part of it as well where it leans on this one (it
 *  calls it, or reads a word it works out): a change is often sent from the bottom up, and the one that leans waits for this one (approvedFirst). It brings what
 *  was sent along with it: this one is then judged on no less than the one that waits for it, or the two could wait for each other. all: everything the person has waiting. */
async function along(r: Asked, all: Sent[], on: Leaning = leansOn(r, all)): Promise<Set<string>> {
  const sent = new Set([r.targetId, ...all.filter(x => sentAlong(x, r)).map(x => x.targetId), ...(r.along ?? [])]);
  for (const x of all) if (!sent.has(x.targetId) && x.targetType !== 'topic' && r.targetType && r.targetType !== 'topic' && await on.reaches(x.targetId, r.targetId)) for (const y of [x, ...all.filter(y => sentAlong(y, x))]) sent.add(y.targetId);
  return sent;
}
/** What leans on what among this request and everything the person has waiting. */
function leansOn(r: Asked, all: Sent[]): Leaning {
  const types = new Map(all.map(x => [x.targetId, x.targetType])); if (r.targetType) types.set(r.targetId, r.targetType); const ids = new Set(types.keys());
  return leaning([...ids], async id => { const type = types.get(id)!, b = type === 'topic' ? undefined : await bodyOf(type, id); return b ? [...(await callsOf(b, ids)).keys()].filter(i => ids.has(i)) : []; });
}
const bodyOf = async (targetType: string, id: string): Promise<Body | undefined> => [...(await itemRuns(targetType === 'rule' ? 'rule' : 'flow', id, () => false)).steps][0];
const homeOf = (b?: Body) => b?.topicId ?? b?.home ?? null;
/** The rules that this one calls, however deep, with these as they were sent and all others as they were approved. What a product runs that is decided with is no call of it. */
async function callsOf(b: Body, sent: Set<string>): Promise<Map<string, Body>> {
  const { bodies, inside } = await follow([b], homeOf(b), id => sent.has(id)); return new Map(bodies.filter(x => x !== b && !x.called && !inside.has(x.id)).map(x => [x.id, x]));
}
/** What these rules and flows call, however deep, as it was sent along, or as it was approved: followed again for each, since a draft may call something else.
 *  none: called, and nobody approved it. inside: what the products run that are decided with, which answer with their approved steps. main: the product of the steps. versions: the approved ones that are
 *  called. */
async function follow(steps: Body[], topicId: string | null, sent: (id: string) => boolean, main?: string, as?: (t: any) => Promise<any>) {
  const bodies = [...steps], none: Body[] = [], versions = new Map<string, any>(), seen = new Set(bodies.map(b => `${b.kind}:${b.id}`));
  for (;;) {
    const runs = await draftRuns({ topicId, items: bodies }, b => !!b.called || bodies.includes(b), as), inside = new Set(runs.products.filter(p => p.topic.id !== main).flatMap(p => p.items));
    const more = runs.bodies.filter(b => !b.called && !seen.has(`${b.kind}:${b.id}`)); if (!more.length) return { bodies, none, runs, inside, versions };
    const v = await approved(more);
    for (const b of more) { seen.add(`${b.kind}:${b.id}`); const x = versionOf(v, b); if (sent(b.id) && !inside.has(b.id)) bodies.push(b); else if (x) { versions.set(b.id, x); bodies.push(settled(b, x) ? b : at(b, x)); } else if (!inside.has(b.id)) none.push({ ...b, type: 'NONE', content: {}, vars: null, whole: 'nobody approved it' }); }
  }
}

/** The newest approved version of each of these rules and flows. pins: the version that answers for a step that left the product. */
async function approved(bodies: Body[], pins?: Map<string, number>): Promise<Map<string, any>> {
  const ids = (kind: string) => [...new Set(bodies.filter(b => b.kind === kind && !b.called).map(b => b.id))], [r, f] = [ids('rule'), ids('flow')]; const last = <T extends { version: number }>(rows: T[], id: (x: T) => string) => { const m = new Map<string, T>(); for (const x of rows) if (!m.has(id(x))) m.set(id(x), x); return [...m].map(([k, x]) => ({ ...x, version: pins?.get(k) ?? x.version })); };   // the first of each is the highest
  const where = { status: 'PUBLISHED' as any }, orderBy = { version: 'desc' as const };
  const [rv, fv] = await Promise.all([r.length ? prisma.ruleVersion.findMany({ where: { ...where, ruleId: { in: r } }, orderBy, distinct: ['ruleId'], select: { ruleId: true, version: true } }) : [], f.length ? prisma.flowVersion.findMany({ where: { ...where, flowId: { in: f } }, orderBy, distinct: ['flowId'], select: { flowId: true, version: true } }) : []]);
  const [rules, flows] = await Promise.all([rv.length ? prisma.ruleVersion.findMany({ where: { OR: last(rv, x => x.ruleId).map(x => ({ ruleId: x.ruleId, version: x.version })) } }) : [], fv.length ? prisma.flowVersion.findMany({ where: { OR: last(fv, x => x.flowId).map(x => ({ flowId: x.flowId, version: x.version })) } }) : []]);
  return new Map<string, any>([...rules.map(v => [`rule:${v.ruleId}`, v] as const), ...flows.map(v => [`flow:${v.flowId}`, v] as const)]);
}
const versionOf = (live: Map<string, any>, b: Body) => live.get(`${b.kind}:${b.id}`);
/** Its working copy is what was approved last. */
const settled = (b: Body, v: any) => !!v && (b.kind === 'rule' ? sameContent(b.whole, v) : JSON.stringify(stable(v.graph)) === JSON.stringify(stable(b.content)));
const at = (b: Body, v: any): Body => (b.kind === 'rule' ? { ...b, content: v.definition, vars: v.ruleVariables, whole: contentOf(v) } : { ...b, content: v.graph, whole: v.graph });

/** standIn: the product whose cases test this rule or flow, which has none of its own. */
export async function goesLive(r: Asked, standIn?: string): Promise<GoesLive | null> {
  const asked = r.targetType ?? 'topic', ofProduct = asked === 'topic' || !!standIn, type = ofProduct ? 'topic' : asked, id = standIn ?? r.targetId; const now = ofProduct ? await draftRuns(id) : await itemRuns(asked === 'rule' ? 'rule' : 'flow', id);
  let row = ofProduct ? now.products.find(p => p.topic.id === id)?.topic : null; const home = row?.projectId ?? [...now.steps][0]?.projectId; if (!home || !(await (await import('../services/governance.service.js')).reviewRequired(home))) return null;   // nothing waits: every edit is live
  // to look for changes may write into the approved copy what a rule brought with its approval: the row is read after that
  const again = async (t: any) => await prisma.topic.findFirst({ where: { id: t.id, deletedAt: null } }) ?? t;
  // not live yet: all of its steps go live for the first time
  const waits = !!row && (await productChanged(row)).changed; if (row) row = await again(row); const first = !!row && !keptOf(row);
  const mine = now.bodies.filter(b => !b.called), live = await approved(mine.filter(b => b.id !== r.targetId)); const open = mine.filter(b => b.id !== r.targetId && !settled(b, versionOf(live, b)) && !(first && now.steps.has(b)));
  // a product that a step decides with answers with its own approved steps and settings
  const nested = new Map<string, any>(); const nestedOf = async (t: any) => { let x = nested.get(t.id); if (!x) { const waits = (await productChanged(t)).changed; t = await again(t); const kept = keptOf(t); nested.set(t.id, x = { waits, topic: waits && kept ? { ...asApproved(t, kept), copy: '' } : t }); } return x; };
  const products: Left[] = []; const change = (t: any) => products.push({ id: t.id, kind: 'topic', name: t.product || t.name, projectId: t.projectId }); for (const p of now.products) if (p.topic.id !== id && (await nestedOf(p.topic)).waits) change(p.topic);
  if (!open.length && !products.length && (!waits || asked === 'topic')) return null;
  const sent = await along(r, await waitingOf(r)); const inside = new Set(now.products.filter(p => p.topic.id !== id).flatMap(p => p.items)); const of = async (whole: boolean) => {
    const without: Left[] = [...open.filter(b => !sent.has(b.id) || (inside.has(b.id) && !now.steps.has(b))).map(({ id, kind, name, projectId }) => ({ id, kind, name, projectId })), ...products];
    if (!whole) without.push({ id, kind: 'topic', name: row.product || row.name, projectId: row.projectId }); return without.length ? compose(whole, without) : null; };
  // the product itself was not sent: it goes on with its approved steps and settings, unless only the change of the product brings this step in
  const whole = !waits || sent.has(id); const x = await of(whole); return whole || x?.runsIt ? x : of(true);

  /** whole: with the product as it is worked on, else with its approved copy. */
  async function compose(whole: boolean, without: Left[]): Promise<GoesLive> {
    const kept = row && keptOf(row), main = row && (whole ? row : { ...asApproved(row, kept!), copy: '' }), as = async (t: any) => (t.id === id ? main : (await nestedOf(t)).topic);
    const base = [...(ofProduct && !whole ? (await draftRuns(id, () => false, as)).steps : now.steps)]; const known = await approved(base.filter(b => b.id !== r.targetId), new Map((kept && !whole ? kept.items : []).flatMap((x: any) => (x.pin ? [[x.id, x.pin] as const] : []))));
    const own = (b: Body) => sent.has(b.id) || first;
    // its steps: as sent, or as approved; one that nobody approved does not run
    const steps: Body[] = [], left: Body[] = [], given = new Map<string, any>(); const asSent = (b: Body) => { if (b.kind === 'rule') given.set(b.id, b.whole); return b; };
    for (const b of base) { const v = versionOf(known, b); if (own(b)) steps.push(asSent(b)); else if (v) steps.push(settled(b, v) ? b : at(b, v)); else left.push(b); }
    const { bodies, none, runs, inside, versions } = await follow(steps, ofProduct ? id : homeOf(steps[0]), i => sent.has(i), id, as); for (const b of bodies) if (sent.has(b.id) && !inside.has(b.id)) asSent(b);
    const has = new Set(bodies.map(b => b.id)); const parts = [...(main ? [{ topic: main, items: steps.map(b => b.id) }] : []), ...runs.products.filter(p => p.topic.id !== id).map(p => ({ topic: p.topic, items: p.items.filter(i => has.has(i)) }))];
    const all = [...bodies, ...runs.bodies.filter(b => b.called)], content = row && !whole ? await approvedWith(row, steps.filter(own)) : null; for (const b of steps) if (!own(b)) versions.set(b.id, versionOf(known, b));
    // a rule that was sent and is called brings what it reads now, as it will once it is approved: a reason or a setting that is new with it
    const called = new Set([...runs.calls.values()].flatMap(l => [...l])), brings = !parts.length ? [] : bodies.filter(b => b.kind === 'rule' && sent.has(b.id) && !inside.has(b.id) && called.has(bodyKey(b)) && (content || parts.length > 1 || b.projectId !== parts[0].topic.projectId));
    for (const [i, v] of await readsAsSent(brings)) { versions.set(i, v); given.set(i, { ...given.get(i), approval: { id: v.id, at: v.reads.at, kept: v.readsAt, reads: v.reads } }); }
    const reads = readsIn(main ? { id, projectId: row.projectId, content } : null, parts.filter(p => p.topic.id !== id).map(p => p.topic), versions);
    const on = (await ranOn(type, id, { bodies: [...all, ...none], steps: new Set(steps), products: parts, missing: runs.missing, calls: runs.calls, reads }))!;

    const load = async (): Promise<GoesLive['run']> => {
      if (asked !== 'topic' && !ofProduct) return itself(asked, id, steps[0]);
      const plan: ServedPlan = { release: null, rules: {}, flows: {}, left: left.map(b => ({ id: b.id, name: b.name, why: 'no part of this request' })), product: content ?? await contentNow(row, steps) };
      for (const b of steps) { const v = versionOf(known, b); if (b.kind === 'flow') plan.flows[b.id] = own(b) || !v ? { graph: b.content } : { version: v.version }; else plan.rules[b.id] = { ...(b.whole as ReturnType<typeof contentOf>), ...(v && !own(b) && { version: v.version }) }; }
      const c = await (await import('./topic-run.js')).compileTopic(id, { plan }); return (input, by) => c.decide(input, { run: by });
    };
    let sends: Promise<boolean> | undefined; let loaded: ReturnType<typeof load> | undefined; const { underRecord } = await import('./decision-record.js');
    return { id: r.id ?? '', type, target: id, key: JSON.stringify([type, id, await on.marks({})]), without, on, same: !waits || sent.has(id), runsIt: asked === 'topic' || has.has(r.targetId), sends: () => (sends ??= import('./testing.js').then(m => m.runsReachOut(all))),
      run: async (input, by) => { const run = await (loaded ??= load()); return underRecord(null, () => withSent(given, () => run(input, by))); } };
  }
}
/** A rule or a flow run by itself, as a caller would get it once it is approved. */
async function itself(type: string, id: string, b: Body): Promise<GoesLive['run']> {
  if (type === 'rule') {
    const { assertWorkedOut, executeRule } = await import('../services/execute.service.js'); const rule: any = { ...(await prisma.rule.findUniqueOrThrow({ where: { id } })), ...b.whole };
    return async (input, by) => { const { output } = await inMode('served', () => executeRule(id, input, {}, { userId: '__system__', email: 'test@xrules', tenantId: '*', roles: ['OWNER'] } as any, { rule, ...(by && { by }) })) as any; assertWorkedOut(rule, output); return { output }; };
  }
  const { runArtifact } = await import('./runner.js');
  return async (input, by) => { const { error, output } = await inMode('served', () => runArtifact(b.projectId, id, input, { graph: b.content, userId: by?.userId })); if (error) throw new Error(error); return output?.__apiResponse ? { status: output.status, output: output.body } : { output }; };
}

/** What the rules and flows of a composition read in it, as calledWith and its neighbours in product-live.ts give it to a run (null: the live rows): a step the content of
 *  its product; a rule that is called what the product that answers holds, with what was approved with the rule itself. main: the product of the steps, with its approved
 *  copy or (null) as it is worked on. versions: of the rules that run as they were approved. */
function readsIn(main: { id: string; projectId: string; content: Catalogue | null } | null, nested: any[], versions: Map<string, any>): ReadsIn {
  const answers = new Map(nested.map(t => [t.id as string, { projectId: t.projectId as string, content: (keptOf(t) as Catalogue | null) ?? null }])); if (main) answers.set(main.id, main);
  const once = <T>(m: Map<string, T>, k: string, get: () => T): T => { let v = m.get(k); if (v === undefined) m.set(k, v = get()); return v; };
  const live = new Map<string, Promise<Catalogue>>(), filled = new Map<string, Promise<ReturnType<typeof calledContent>>>(), reads = new Map<string, Promise<Catalogue>>();
  return { product: id => answers.get(id)?.content ?? null, called: async (b, id) => {
    const a = answers.get(id)!, here = a.projectId === b.projectId, v = b.kind === 'rule' ? versions.get(b.id) : null; if (!v) return here ? a.content : null;
    const own = await once(reads, b.id, () => readsWith(b, v)); if (!here) return own; const rows = a.content ? null : await once(live, a.projectId, () => liveContent(a.projectId));
    const c = (await once(filled, a.content ? id : `live ${a.projectId}`, async () => calledContent(a.content ?? rows!)))(own); return c === rows ? null : c;
  } };
}
/** What the approval of the product makes its content: the steps and settings, and the reasons, words, lists and settings of the project as they are now (the
 *  gate asks apart from this whether they are still what was sent). */
async function contentNow(row: any, steps: Body[]): Promise<ServedPlan['product']> {
  const where = { projectId: row.projectId, deletedAt: null }; const [reasons, words, sets, values] = await Promise.all([prisma.reasonCode.findMany({ where }), prisma.vocabularyTerm.findMany({ where }), prisma.valueSet.findMany({ where }), prisma.productSetting.findMany({ where })]);
  return { name: row.name, product: row.product ?? null, shape: row.shape || 'questions', stages: Array.isArray(row.stages) ? row.stages : null, settings: row.settings || {}, items: steps.map(({ id, kind, name }) => ({ id, kind, name })), held: [], rev: 0,
    reasons: reasons.map(({ code, text, outcome, result, priority }) => ({ code, text, outcome, result: result ?? null, priority })), values: values.map(v => ({ name: v.name, values: (v.values as any) || {}, tunable: !!v.tunable })),
    lists: { words: words.map(w => ({ term: String(w.term || ''), path: String(w.path || ''), type: String(w.type ?? '').trim().toLowerCase(), aggregate: w.aggregate ?? null, set: sets.some(s => s.id === w.valueSetId) ? w.valueSetId : null })),
      sets: Object.fromEntries(sets.map(s => [s.id, { name: s.name, rows: (s.rows as any) || [], groups: (s.groups as any) || {}, columns: (s.columns as any) || [] }])) } };
}
/** The same for the request that waits for this product, rule or flow itself. */
export async function waitingWith(type: string, id: string): Promise<GoesLive | null> {
  const r = ['topic', 'rule', 'decision_flow'].includes(type) ? await prisma.reviewRequest.findFirst({ where: { targetType: type, targetId: id, status: 'PENDING' }, orderBy: { createdAt: 'desc' } }) : null; return r && goesLive(r);
}
/** What this one leans on that the same person sent for approval as well: a rule it calls, or a step of its product whose word it reads. Its cases count on
 *  them as they were sent, so they are approved first: a caller would get it with what was approved before. Those that lean on each other can be approved in
 *  any order, and so can the steps of a product nobody gets yet: it waits for all of them, but not for what they call elsewhere. */
export async function approvedFirst(r: Asked): Promise<First[]> {
  const all = await waitingOf(r), ids = new Set([r.targetId, ...all.map(x => x.targetId)]); if (ids.size < 2) return []; const item = await bodyOf(r.targetType!, r.targetId); if (!item) return [];
  const on = leansOn(r, all), calls = [...(await callsOf(item, ids)).values()].filter(b => ids.has(b.id)), reads = (await on.reads(item.id)).filter(i => !calls.some(b => b.id === i)); if (!calls.length && !reads.length) return [];
  const sent = await along(r, all, on), read = await Promise.all(reads.filter(i => sent.has(i)).map(i => bodyOf('rule', i)));
  let mine = [...calls.filter(b => sent.has(b.id)).map(b => ({ b, why: 'calls' as First['why'] })), ...read.flatMap(b => (b ? [{ b, why: 'reads' as First['why'] }] : []))]; if (!mine.length) return [];
  const live = await approved([...mine.map(x => x.b), item]); if (!versionOf(live, item) && item.topicId) { const t = await prisma.topic.findFirst({ where: { id: item.topicId, deletedAt: null } }); const inStep = t && !keptOf(t) && runnable(t); if (inStep) mine = mine.filter(({ b }) => b.topicId !== item.topicId || !inStep(b.id)); }
  const out: First[] = []; for (const { b, why } of mine) if (!settled(b, versionOf(live, b)) && !(await on.reaches(b.id, r.targetId))) out.push({ id: b.id, kind: b.kind, name: b.name, projectId: b.projectId, why }); return out;
}
/** Their names, in quotes; the ones this person may not open are only counted. */
async function namesFor(all: Left[], user: AuthUser): Promise<{ names: string[]; others: number }> {
  const left = [...new Map(all.map(x => [`${x.kind}:${x.id}`, x])).values()];
  const [one, may] = await Promise.all([Promise.all([...new Set(left.map(x => x.projectId))].map(async p => [p, await canOpen(p, user.userId)] as const)).then(l => new Map(l)), Promise.all((['rule', 'flow', 'topic'] as const).map(async k => [k, await mayViewIds(k, left.filter(x => x.kind === k).map(x => x.id), user)] as const)).then(l => new Map(l))]);
  const names = new Set<string>(); let others = 0; for (const x of left) if (one.get(x.projectId) && may.get(x.kind)!(x.id)) names.add(`"${x.name}"`); else others++; return { names: [...names], others };
}
/** The drafts that are no part of a request, in words. Only those this person may open have a name. */
export async function withoutWords(left: Left[], user: AuthUser): Promise<string> {
  const { names, others } = await namesFor(left, user); const n = names.length + others; if (!n) return ''; const said = names.join(', ');
  return `without ${names.length ? `the draft${n > 1 ? 's' : ''} of ${said}${others ? ` and ${others} you cannot open` : ''}` : `${others} draft${n > 1 ? 's' : ''} you cannot open`}, which ${n > 1 ? 'are' : 'is'} no part of this request`;
}
/** What has to be approved before this one, in words. */
export async function firstWords(left: First[], user: AuthUser): Promise<string> {
  const say = async (why: First['why']) => {
    const { names, others } = await namesFor(left.filter(x => x.why === why), user); const n = names.length + others; if (!n) return '';
    const said = [...names, ...(others ? [`${others} rule${others > 1 ? 's' : ''} you cannot open`] : [])].join(' and ');
    return `it ${why === 'calls' ? `calls ${said}` : `uses what ${said} work${n > 1 ? '' : 's'} out`}, which ${n > 1 ? 'wait' : 'waits'} for approval too: approve ${n > 1 ? 'those' : 'that one'} first`;
  };
  return [await say('calls'), await say('reads')].filter(Boolean).join('; ');
}
