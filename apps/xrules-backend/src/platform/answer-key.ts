// One mark for everything that decides what a product answers its callers now. Two answers with the same mark came from the same content; when one
// thing changes that an answer can depend on, the mark is another one, so an answer from before is not taken for one of today (shadow.ts, gate.ts).
//   - the approved steps, settings, reasons and lists, and the release that is live: planParts (topic-run.ts), whatever is added there as well.
//     The release has to stay in it: the steps it holds have no version of their own;
//   - the limits that are enforced on the answer (limitsPart);
//   - live setting values, which are approved apart from the product;
//   - the rules, flows and products the steps call, however deep, as callers get them; every rule of its project where a script works out the
//     name of the rule it calls;
//   - the rows a step looks up in a data set, the version of each model that answers now, and the offers;
//   - the time zone, which says what day a time is. The day itself follows from the request, so it is no part;
//   - without approval every edit is live at once, so there the content counts and not its version.
// What a service or a database outside answers is not known here: whoever shows a result of this mark says since when it was compared.
import { prisma } from '../config/database.js';
import { stable } from '../services/live-version.js';
import { zoneOf } from './decision-day.js';
import { callsIn, callsKnown, graphOf, productsIn, type Body } from './live-use.js';
import { limitsFor } from './limits.js';
import { enforcedMark } from './limits-run.js';
import { liveContent, readsWith, settingRows } from './product-live.js';
import { answersFor, markOf } from './ran-on.js';
import { resolveRef } from './scope.js';
import { NotPublishedError, servedPlan, type ServedPlan } from './served.js';
import { planParts, topicSettings } from './topic-run.js';

type Topic = { id: string; projectId: string; name: string; product: string | null; stages?: any; settings?: any };
type Kind = Body['kind'];
/** Rows as texts in an order of their own: the database gives them in any. */
const inOrder = (rows: any[]): string[] => rows.map(r => JSON.stringify(stable(r))).sort();

/** A rule or flow as a caller gets it when a step calls it: the newest approved version, else (without approval) the one being worked on. */
async function called(kind: Kind, x: any): Promise<{ mark: any; body: Body }> {
  const base = { kind, id: x.id as string, name: String(x.name ?? ''), projectId: x.projectId as string }, newest = { status: 'PUBLISHED' as any }, orderBy = { version: 'desc' as const };
  if (kind === 'rule') {
    const v = await prisma.ruleVersion.findFirst({ where: { ruleId: x.id, ...newest }, orderBy, select: { id: true, version: true, readsAt: true, reads: true, definition: true, ruleVariables: true, createdAt: true, changeStats: true } });
    const content = v ? v.definition : x.definition, vars = v ? v.ruleVariables : x.ruleVariables, type = String(x.type), body: Body = { ...base, type, content, vars }; if (!v) return { mark: markOf([content, vars ?? null]), body };
    // the lists, reasons and settings it reads can be approved again without a new version of the rule
    const { reasons, lists, values } = await readsWith({ ...base, type }, v); return { mark: [v.id, markOf([reasons, lists, values])], body };
  }
  const v = await prisma.flowVersion.findFirst({ where: { flowId: x.id, ...newest }, orderBy, select: { id: true, graph: true } });
  return { mark: v ? v.id : markOf(x.graph ?? null), body: { ...base, type: 'FLOW', content: v ? v.graph : x.graph } };
}
/** The steps of a plan with their content. */
async function stepsOf(t: Topic, plan: ServedPlan): Promise<Body[]> {
  const [r, f] = [Object.keys(plan.rules), Object.keys(plan.flows)];
  const [rules, flows] = await Promise.all([r.length ? prisma.rule.findMany({ where: { id: { in: r } }, select: { id: true, name: true, type: true, projectId: true } }) : [], f.length ? prisma.flow.findMany({ where: { id: { in: f } }, select: { id: true, name: true, projectId: true, graph: true } }) : []]);
  return [...rules.map((x): Body => ({ kind: 'rule', id: x.id, name: x.name, type: String(x.type), projectId: x.projectId, content: plan.rules[x.id].definition, vars: plan.rules[x.id].ruleVariables })),
    ...await Promise.all(flows.map(async (x): Promise<Body> => { const p = plan.flows[x.id]; const v = p.graph || !p.version ? null : await prisma.flowVersion.findFirst({ where: { flowId: x.id, version: p.version }, select: { graph: true } });
      return { kind: 'flow', id: x.id, name: x.name, type: 'FLOW', projectId: x.projectId, content: p.graph ?? v?.graph ?? x.graph }; }))];
}
/** Every rule of a project as a caller gets it by name, for a script that may call any of them: one that was never approved runs as it is being worked on. */
async function anyRule(projectId: string): Promise<string[]> {
  const [rules, versions] = await Promise.all([prisma.rule.findMany({ where: { projectId }, select: { id: true, slug: true, alias: true, status: true, updatedAt: true } }), prisma.ruleVersion.findMany({ where: { status: 'PUBLISHED' as any, rule: { projectId } }, select: { id: true, ruleId: true, version: true, readsAt: true } })]);
  const newest = new Map<string, typeof versions[number]>(); for (const v of versions) if (v.version > (newest.get(v.ruleId)?.version ?? -1)) newest.set(v.ruleId, v);
  return inOrder(rules.map(r => { const v = newest.get(r.id); return [r.id, r.slug, r.alias ?? null, String(r.status) === 'ARCHIVED', v ? [v.id, v.readsAt ? +new Date(v.readsAt) : 0] : +new Date(r.updatedAt)]; }));
}
/** The limits that change an answer after its last step: without them an answer from before a limit would still count for the product with it. */
const limitsPart = async (t: Topic): Promise<any[]> => enforcedMark(await limitsFor(t.projectId, t.id));
/** The mark of a product. plan: what callers get, as servedPlan gives it. asked: the products that led here, which are not gone into again. */
export async function answerKey(t: Topic, plan: ServedPlan, asked: Set<string> = new Set()): Promise<string> {
  asked.add(t.id); const parts: any[] = [...planParts(plan)], steps = await stepsOf(t, plan), queue = [...steps], bodies: Body[] = [], seen = new Set(steps.map(b => `${b.kind}:${b.id}`)), found = new Set<string>(); const others: any[] = [];
  for (let b = queue.shift(); b; b = queue.shift()) {
    bodies.push(b); const graph = graphOf(b);
    for (const { kind, ref } of callsIn(b)) {
      const name = `${b.projectId}|${kind}|${ref}`; if (found.has(name)) continue; found.add(name);
      const x: any = await resolveRef(kind, b.projectId, ref).catch(() => null); if (!x) { others.push([name, 'none']); continue; }   // the run fails there, until something has that name
      others.push([name, x.id, String(x.status) === 'ARCHIVED']); const at = `${kind}:${x.id}`; if (seen.has(at)) continue; seen.add(at);
      const c = await called(kind, x); others.push([at, c.mark]); queue.push(c.body);
    }
    if (!callsKnown(b) && !found.has(`${b.projectId}|any rule`)) { found.add(`${b.projectId}|any rule`); others.push([b.projectId, 'any rule', await anyRule(b.projectId)]); }
    // the rows a step looks up: a snapshot goes live without anything of the product changing
    for (const ref of new Set<string>((graph?.nodes ?? []).map((n: any) => n?.data?.dataset).filter(Boolean).map(String))) {
      const name = `${b.projectId}|dataset|${ref}`; if (found.has(name)) continue; found.add(name);
      const d: any = await resolveRef('dataset', b.projectId, ref).catch(() => null); others.push([name, d ? [d.id, d.activeSnapshotId ?? null, +new Date(d.updatedAt ?? 0)] : 'none']);
    }
    for (const id of graph ? productsIn(graph) : []) {
      // one that only the request names: any product of the project
      if (!id) { others.push([b.projectId, 'any', inOrder(await prisma.topic.findMany({ where: { projectId: b.projectId, deletedAt: null }, select: { id: true, approvedVersion: true } }))]); continue; }
      if (asked.has(id)) continue; asked.add(id);
      const x = await prisma.topic.findFirst({ where: { id, deletedAt: null } });
      others.push([`topic:${id}`, x ? await servedPlan(x).then(p => answerKey(x as any, p, asked), e => { if (e instanceof NotPublishedError) return 'none'; throw e; }) : 'none']);
    }
  }
  const values = async (projectId: string): Promise<string[]> => {
    const rows: { name: string; values: any }[] = projectId === t.projectId ? await settingRows(projectId, plan.product) : await prisma.productSetting.findMany({ where: { projectId, deletedAt: null, ...(plan.product && { tunable: true }) }, select: { name: true, values: true } }); return inOrder(rows.map(s => [s.name, s.values ?? null])); };
  const projects = [...new Set([t.projectId, ...bodies.map(b => b.projectId)])].sort();
  parts.push(['settings', await Promise.all(projects.map(async p => [p, await values(p)]))]);
  parts.push(['calls', inOrder(others)], ['models', (await Promise.all(bodies.map(answersFor))).flat().sort()], ['zone', (await zoneOf(t.projectId)) ?? process.env.TZ ?? '']);
  const limits = await limitsPart(t); if (limits.length) parts.push(['limits', limits]);
  if (!plan.product) parts.push(['live', inOrder(steps.map(b => [b.id, markOf([b.content ?? null, b.vars ?? null])])), t.product ?? null, t.stages ?? null, topicSettings(t), await Promise.all(projects.map(listsOf))]);
  return markOf(parts);
}
/** What answers for a product now: its mark, and the release that is live, if one is; null = nothing approved answers. */
export async function answersNow(topicId: string): Promise<{ key: string; release: string | null } | null> {
  const t = await prisma.topic.findFirst({ where: { id: topicId, deletedAt: null } }); if (!t) return null;
  try { const plan = await servedPlan(t); return { key: await answerKey(t, plan), release: plan.release?.name ?? null }; } catch (e) { if (e instanceof NotPublishedError) return null; throw e; }
}
export const answerKeyNow = async (topicId: string): Promise<string | null> => (await answersNow(topicId))?.key ?? null;
/** The reasons, words and lists of a project as they are being worked on. The values of a list can be thousands: the time it was written stands for them. */
async function listsOf(projectId: string): Promise<any> {
  const [{ reasons, lists }, sets] = await Promise.all([liveContent(projectId), prisma.valueSet.findMany({ where: { projectId, deletedAt: null }, select: { id: true, version: true, updatedAt: true } })]);
  return [projectId, markOf([inOrder(reasons), inOrder(lists.words), lists.sets]), inOrder(sets.map(s => [s.id, s.version, +new Date(s.updatedAt)]))];
}
