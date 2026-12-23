// What goes live with the request of a product: its steps, settings, reasons and lists as they were sent, the steps the same person sent along with
// it, and of every other rule and flow the approved version. Somebody else's draft of a step is no part of it: the request is neither held up nor let
// through by a result on that draft. Where there is no such draft, that is what the test cases of the product run anyway (null here).
import { prisma } from '../config/database.js';
import { contentOf, sameContent, stable } from '../services/live-version.js';
import { draftRuns, type Body } from './live-use.js';
import { asApproved, keptOf, productChanged } from './product-live.js';
import { ranOn, type RanOn } from './ran-on.js';
import type { ServedPlan } from './served.js';
import { canOpen } from './scope.js';
import { mayViewIds } from '../services/view.js';
import type { AuthUser } from '../middleware/auth.js';

/** along: the steps a person is about to send with it, while nothing was sent yet. */
export type Asked = { id?: string; targetId: string; submittedBy: string; submittedById?: string | null; createdAt: Date; along?: string[] };
export type Left = { id: string; kind: 'rule' | 'flow' | 'topic'; name: string; projectId: string };
/** id: the request. without: the drafts that are no part of it. on: the marks of a run of it. sends: does a run of it write or send. decide: a run of it, loaded once for many cases. */
export type GoesLive = { id: string; without: Left[]; on: RanOn; sends: () => Promise<boolean>; decide: (input: any, run?: { projectId: string; userId: string }) => Promise<{ output: any; trace: any[] }> };
const byPerson = (a: Asked, b: Asked) => (a.submittedById && b.submittedById ? a.submittedById === b.submittedById : a.submittedBy === b.submittedBy);

/** The newest approved version of each of these rules and flows. */
async function approved(bodies: Body[]): Promise<Map<string, any>> {
  const ids = (kind: string) => [...new Set(bodies.filter(b => b.kind === kind && !b.called).map(b => b.id))], [r, f] = [ids('rule'), ids('flow')]; const last = <T extends { version: number }>(rows: T[], id: (x: T) => string) => { const m = new Map<string, T>(); for (const x of rows) if (!m.has(id(x))) m.set(id(x), x); return [...m.values()]; };   // the first of each is the highest
  const where = { status: 'PUBLISHED' as any }, orderBy = { version: 'desc' as const };
  const [rv, fv] = await Promise.all([r.length ? prisma.ruleVersion.findMany({ where: { ...where, ruleId: { in: r } }, orderBy, distinct: ['ruleId'], select: { ruleId: true, version: true } }) : [], f.length ? prisma.flowVersion.findMany({ where: { ...where, flowId: { in: f } }, orderBy, distinct: ['flowId'], select: { flowId: true, version: true } }) : []]);
  const [rules, flows] = await Promise.all([rv.length ? prisma.ruleVersion.findMany({ where: { OR: last(rv, x => x.ruleId).map(x => ({ ruleId: x.ruleId, version: x.version })) } }) : [], fv.length ? prisma.flowVersion.findMany({ where: { OR: last(fv, x => x.flowId).map(x => ({ flowId: x.flowId, version: x.version })) } }) : []]);
  return new Map<string, any>([...rules.map(v => [`rule:${v.ruleId}`, v] as const), ...flows.map(v => [`flow:${v.flowId}`, v] as const)]);
}
const versionOf = (live: Map<string, any>, b: Body) => live.get(`${b.kind}:${b.id}`);
/** Its working copy is what was approved last. */
const settled = (b: Body, v: any) => !!v && (b.kind === 'rule' ? sameContent(b.whole, v) : JSON.stringify(stable(v.graph)) === JSON.stringify(stable(b.content)));
const at = (b: Body, v: any): Body => (b.kind === 'rule' ? { ...b, content: v.definition, vars: v.ruleVariables, whole: contentOf(v) } : { ...b, content: v.graph, whole: v.graph });

export async function goesLive(r: Asked): Promise<GoesLive | null> {
  const id = r.targetId, now = await draftRuns(id); const row = now.products.find(p => p.topic.id === id)?.topic; if (!row || !keptOf(row)) return null;   // not live yet: all of its steps go live for the first time
  const mine = now.bodies.filter(b => !b.called); const [live, asked] = await Promise.all([approved(mine), prisma.reviewRequest.findMany({ where: { status: 'PENDING', targetType: { in: ['rule', 'decision_flow'] }, targetId: { in: mine.map(b => b.id) } }, select: { targetId: true, submittedBy: true, submittedById: true, createdAt: true } })]);
  const along = new Set((asked as Asked[]).filter(x => byPerson(x, r) && +new Date(x.createdAt) <= +new Date(r.createdAt)).map(x => x.targetId).concat(r.along ?? []));
  // a product that a step decides with answers with its own approved steps and settings
  const nested = new Map<string, any>(); const nestedOf = async (t: any) => { let x = nested.get(t.id); if (!x) { const waits = (await productChanged(t)).changed, kept = keptOf(t); nested.set(t.id, x = { waits, topic: waits && kept ? { ...asApproved(t, kept), copy: t.approvedVersion } : t }); } return x; };
  const without: Left[] = mine.filter(b => !along.has(b.id) && !settled(b, versionOf(live, b))).map(({ id, kind, name, projectId }) => ({ id, kind, name, projectId })); for (const p of now.products) if (p.topic.id !== id && (await nestedOf(p.topic)).waits) without.push({ id: p.topic.id, kind: 'topic', name: p.topic.product || p.topic.name, projectId: p.topic.projectId });
  if (!without.length) return null;

  // its steps: as sent, or as approved; one that nobody approved does not run
  const steps: Body[] = [], left: Body[] = []; for (const b of now.steps) { const v = versionOf(live, b); if (along.has(b.id)) steps.push(b); else if (v) steps.push(settled(b, v) ? b : at(b, v)); else left.push(b); }
  // what these call, however deep, answers as approved: followed again, since a draft may call something else
  const bodies = [...steps], seen = new Set(bodies.map(b => `${b.kind}:${b.id}`)); let runs: Awaited<ReturnType<typeof draftRuns>>;
  for (;;) {
    runs = await draftRuns({ topicId: id, items: bodies }, b => !!b.called || bodies.includes(b)); const more = runs.bodies.filter(b => !b.called && !seen.has(`${b.kind}:${b.id}`)); if (!more.length) break;
    const v = await approved(more); for (const b of more) { seen.add(`${b.kind}:${b.id}`); const x = versionOf(v, b); if (x) bodies.push(at(b, x)); }
  }
  const has = new Set(bodies.map(b => b.id)); const products = [{ topic: row, items: steps.map(b => b.id) }]; for (const p of runs.products) if (p.topic.id !== id) products.push({ topic: (await nestedOf(p.topic)).topic, items: p.items.filter(i => has.has(i)) });
  const all = [...bodies, ...runs.bodies.filter(b => b.called)], on = (await ranOn('topic', id, { bodies: all, steps: new Set(steps), products }))!;

  const load = async () => {
    const plan: ServedPlan = { release: null, rules: {}, flows: {}, left: left.map(b => ({ id: b.id, name: b.name, why: 'no part of this request' })), product: await contentNow(row, steps) };
    for (const b of steps) { const v = versionOf(live, b); if (b.kind === 'flow') plan.flows[b.id] = along.has(b.id) ? { graph: b.content } : { version: v.version }; else plan.rules[b.id] = { ...(b.whole as ReturnType<typeof contentOf>), ...(v && !along.has(b.id) && { version: v.version }) }; }
    return (await import('./topic-run.js')).compileTopic(id, { plan });
  };
  let sends: Promise<boolean> | undefined; let loaded: ReturnType<typeof load> | undefined; const { underRecord } = await import('./decision-record.js');
  return { id: r.id ?? '', without, on, sends: () => (sends ??= import('./testing.js').then(m => m.runsReachOut(all))), decide: async (input, run) => { const c = await (loaded ??= load()); return underRecord(null, () => c.decide(input, { run })); } };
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
/** The same for the request of this product that waits, if one does. */
export async function waitingWith(topicId: string): Promise<GoesLive | null> {
  const r = await prisma.reviewRequest.findFirst({ where: { targetType: 'topic', targetId: topicId, status: 'PENDING' }, orderBy: { createdAt: 'desc' }, select: { id: true, targetId: true, submittedBy: true, submittedById: true, createdAt: true } }); return r && goesLive(r);
}
/** The drafts that are no part of a request, in words. Only those this person may open have a name. */
export async function withoutWords(left: Left[], user: AuthUser): Promise<string> {
  const one = new Map([...new Set(left.map(x => x.projectId))].map(p => [p, canOpen(p, user.userId)])), may = new Map(await Promise.all((['rule', 'flow', 'topic'] as const).map(async k => [k, await mayViewIds(k, left.filter(x => x.kind === k).map(x => x.id), user)] as const)));
  const names = new Set<string>(); let others = 0; for (const x of left) if (await one.get(x.projectId) && may.get(x.kind)!(x.id)) names.add(`"${x.name}"`); else others++;
  const n = names.size + others; if (!n) return ''; const said = [...names].join(', ');
  return `without ${names.size ? `the draft${n > 1 ? 's' : ''} of ${said}${others ? ` and ${others} you cannot open` : ''}` : `${others} draft${n > 1 ? 's' : ''} you cannot open`}, which ${n > 1 ? 'are' : 'is'} no part of this request`;
}
