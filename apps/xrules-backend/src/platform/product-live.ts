// What callers get from a product is its approved content. Rules and flows have versions; what the product itself holds
// (its steps, its settings, the reasons, words, lists and settings-table values its rules use) is kept here as one approved
// copy on the topic (topics.approved). A served decision reads the copy, the Studio reads the live rows, and an approval of
// the product (review request with targetType 'topic') makes the live rows the next copy.
// - A live product without a copy gets one from what is live, when it answers a caller or right before the first edit.
// - A rule or flow that is approved later brings along what it newly uses: its own approval covers that.
// - An organization that works without approval has no copy: every edit is live at once.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { prisma } from '../config/database.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { liveVersionOf, stable } from '../services/live-version.js';
import type { AuthUser } from '../middleware/auth.js';
import { planOrNull, runnable, type ServedPlan } from './served.js';

const OF_THIS = ' of this product';
/** The settings of a topic that decide an answer; the others (API form, migration notes) belong to other screens. */
const KEYS = ['decisionDate', 'outputs', 'noReason', 'outcomes'] as const;

type Reason = { code: string; text: string; outcome: string; result: string | null; priority: number };
type Word = { term: string; path: string; type: string; aggregate: any; set: string | null };
type List = { name: string; rows: any[]; groups: Record<string, string[]>; columns: string[] };
type Value = { name: string; values: Record<string, any>; tunable: boolean };
/** pin: the version that runs for a step that left the product while its removal waits for approval (it has another owner now) */
type Item = { id: string; kind: 'rule' | 'flow'; name: string; pin?: number };
export interface ProductContent {
  name: string; product: string | null; shape: string; stages: any[] | null; settings: Record<string, any>;
  items: Item[]; reasons: Reason[]; lists: { words: Word[]; sets: Record<string, List> }; values: Value[];
}
/** seen: the versions whose use of reasons, words and settings is in the copy. held: published rules and flows moved in, not approved here yet.
 *  drafts: steps approved with the product that have no approved version of their own yet: they do not run, and nothing stops when one is deleted.
 *  before: the product is older than these copies; until then callers got the live rows, also with a release live. */
interface Kept extends ProductContent { version: number; at: string; by: string | null; reviewId?: string; seen: string[]; held: string[]; drafts?: Item[]; before?: string }
/** What a served plan carries: plain data, the same for every thread of a batch. rev changes with every write of the copy. */
export type ServedProduct = ProductContent & { rev: number; held: string[]; unsaved?: boolean; whole?: ServedProduct };
export type Defs = { id: string; type: string; name: string }[];

const low = (s: any) => String(s ?? '').trim().toLowerCase();
const text = (v: any) => JSON.stringify(stable(v));
/** Empty and missing are the same setting. */
const full = (v: any): any => (Array.isArray(v) ? v.map(full) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, full(x)]).filter(([, x]) => x !== null && x !== undefined && x !== '' && !(typeof x === 'object' && !Array.isArray(x) && !Object.keys(x).length))) : v);
const same = (a: any, b: any) => text(full(a)) === text(full(b));
const settingsOf = (t: any) => Object.fromEntries(KEYS.filter(k => t.settings?.[k] !== undefined).map(k => [k, t.settings[k]]));
const required = async (projectId: string) => (await import('../services/governance.service.js')).reviewRequired(projectId);
const label = (t: { name: string; product: string | null }) => t.product || t.name;

/** The approved copy of a topic row, or null while it has none. */
export const keptOf = (row: any): Kept | null => (Array.isArray(row?.approved?.items) ? row.approved : null);
/** The topic as callers get it. */
export const asApproved = <T extends Record<string, any>>(row: T, p: ProductContent): T => {
  const settings: any = { ...((row.settings as any) || {}) }; for (const k of KEYS) delete settings[k];
  return { ...row, name: p.name, product: p.product, shape: p.shape, stages: p.stages, settings: { ...settings, ...p.settings } };
};
/** Written only over the copy that was read: false = someone else wrote it meanwhile. Not an edit, so updatedAt stays. */
async function save(row: any, approved: any): Promise<boolean> {
  const { count } = await prisma.topic.updateMany({ where: { id: row.id, approvedVersion: row.approvedVersion ?? undefined } as any, data: { approved, approvedVersion: (row.approvedVersion ?? 0) + 1, updatedAt: row.updatedAt } as any });
  return count > 0;
}
/** Approval is off: the live rows are what callers get, and an old copy must not come back when it is switched on again. */
export const dropCopy = (row: any) => save(row, row.approved?.before ? { before: row.approved.before } : {});
const rowOf = (id: string): Promise<any> => prisma.topic.findFirst({ where: { id, deletedAt: null } });
async function changeCopy(topicId: string, fn: (k: Kept) => Kept) {
  for (let i = 0; i < 5; i++) { const row = await rowOf(topicId); const k = keptOf(row); if (!k || await save(row, fn(k))) return; }
  throw new AppError('CONFLICT', 'The product is being changed by someone else: try again', 409);
}

// ---------------------------------------------------------------- what the rules of a product use
/** all: the text does not tell (a script or a flow can raise any reason), so everything counts as used. */
type Use = { all: boolean; text: string };
const TELLS = new Set(['DECISION_TABLE', 'DECISION_TREE', 'FORMULA', 'SCORECARD', 'LOOKUP']);
const useOf = (defs: { type: string; definition: any }[], flows: boolean): Use => ({ all: flows || defs.some(d => !TELLS.has(String(d.type).toUpperCase())), text: defs.map(d => JSON.stringify(d.definition ?? null)).join('\n').toLowerCase() });
/** The settings a text reads, found as fillSettings does: the longest name first, so "score" is not taken for used in "min score of this product". */
function settingsIn(t: string, all: string[]): Set<string> {
  const out = new Set<string>();
  for (const n of [...all].sort((a, b) => b.length - a.length)) { const k = `${JSON.stringify(n).slice(1, -1)}${OF_THIS}`; if (n && t.includes(k)) { out.add(n); t = t.split(k).join('\n'); } }
  return out;
}
const names = (t: string, word: any) => { const w = JSON.stringify(String(word ?? '')).slice(1, -1).toLowerCase(); return !!w.trim() && t.includes(w); };

type Catalogue = Pick<ProductContent, 'reasons' | 'lists' | 'values'>;
/** The live reasons, words, lists and settings-table rows a product uses; what `known` holds counts as used. */
async function gather(projectId: string, settings: any, use: Use, known?: Catalogue): Promise<Catalogue> {
  const where = { projectId, deletedAt: null };
  const [reasons, terms, sets, values] = await Promise.all([
    prisma.reasonCode.findMany({ where, select: { code: true, text: true, outcome: true, result: true, priority: true } }),
    prisma.vocabularyTerm.findMany({ where, select: { term: true, path: true, type: true, aggregate: true, valueSetId: true } }),
    prisma.valueSet.findMany({ where, select: { id: true, name: true, groups: true, columns: true } }),
    prisma.productSetting.findMany({ where, select: { name: true, values: true, tunable: true } }),
  ]);
  const setOf = (id: any) => (id ? (sets as any[]).find(s => s.id === id) : undefined);
  const kept = { reasons: new Set(known?.reasons.map(r => r.code)), words: new Set(known?.lists.words.map(w => w.term)), values: new Set(known?.values.map(v => low(v.name))) };
  // an aggregate names other words: read again until nothing is added. "in group X" looks through every list, so a group counts too
  let t = use.text; const words = new Set<any>();
  for (let more = true; more;) {
    more = false;
    for (const w of terms as any[]) if (!words.has(w) && (use.all || kept.words.has(w.term) || names(t, w.path) || names(t, w.term) || Object.keys((setOf(w.valueSetId)?.groups as any) || {}).some(g => names(t, g)))) {
      words.add(w); if (w.aggregate) { t += JSON.stringify(w.aggregate).toLowerCase(); more = true; }
    }
  }
  const used = [...words].map((w): Word => ({ term: String(w.term || ''), path: String(w.path || ''), type: low(w.type), aggregate: w.aggregate ?? null, set: setOf(w.valueSetId) ? w.valueSetId : null }));
  // the values can be thousands: only those of the lists in use are read
  const ids = [...new Set(used.map(w => w.set).filter(Boolean) as string[])]; const rows = new Map(ids.length ? (await prisma.valueSet.findMany({ where: { id: { in: ids } }, select: { id: true, rows: true } })).map(s => [s.id, (s.rows as any[]) || []]) : []);
  const read = settingsIn(use.text, (values as any[]).map(v => low(v.name)));
  return {
    reasons: (reasons as any[]).filter(r => use.all || kept.reasons.has(r.code) || r.code === settings?.noReason?.code || names(use.text, r.code)).map(r => ({ code: r.code, text: r.text, outcome: r.outcome, result: r.result ?? null, priority: r.priority })),
    lists: { words: used, sets: Object.fromEntries(ids.map(id => { const s = setOf(id)!; return [id, { name: s.name, rows: rows.get(id) || [], groups: s.groups || {}, columns: s.columns || [] }]; })) },
    values: (values as any[]).filter(v => use.all || kept.values.has(low(v.name)) || read.has(low(v.name))).map(v => ({ name: v.name, values: v.values || {}, tunable: !!v.tunable })),
  };
}

const staged = (t: any) => t.shape === 'steps' && Array.isArray(t.stages) && t.stages.length > 0;
/** The rules and flows of the product as it is being worked on. A new rule of a product without steps, and a new flow, start to
 *  run with their own approval, so they are no change of the product; one that was published elsewhere and moved in is. */
async function itemsNow(row: any, part: (id: string) => boolean): Promise<(Item & { type: string })[]> {
  const where = { topicId: row.id, status: { not: 'ARCHIVED' as any } }; const runs = runnable(row);
  const [rules, flows] = await Promise.all([prisma.rule.findMany({ where, select: { id: true, name: true, type: true }, orderBy: { createdAt: 'asc' } }), prisma.flow.findMany({ where, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } })]);
  return [...rules.filter(r => runs(r.id) && (staged(row) || part(r.id))).map(r => ({ id: r.id, kind: 'rule' as const, name: r.name, type: String(r.type) })), ...flows.filter(f => part(f.id)).map(f => ({ id: f.id, kind: 'flow' as const, name: f.name, type: 'FLOW' }))];
}
const contentOf = (row: any, items: Item[], c: Catalogue): ProductContent => ({ name: row.name, product: row.product ?? null, shape: row.shape || 'questions', stages: Array.isArray(row.stages) ? row.stages : null, settings: settingsOf(row), items: items.map(({ id, kind, name }) => ({ id, kind, name })), ...c });

/** The last approved version of each of these rules and flows; what was never approved is not in it. */
async function versionsOf(items: { id: string; kind: 'rule' | 'flow' }[]): Promise<Map<string, number>> {
  const ids = (kind: string) => items.filter(x => x.kind === kind).map(x => x.id); const [r, f] = [ids('rule'), ids('flow')]; const out = new Map<string, number>();
  const [rv, fv] = await Promise.all([
    r.length ? prisma.ruleVersion.findMany({ where: { ruleId: { in: r }, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, distinct: ['ruleId'], select: { ruleId: true, version: true } }) : [],
    f.length ? prisma.flowVersion.findMany({ where: { flowId: { in: f }, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, distinct: ['flowId'], select: { flowId: true, version: true } }) : []]);
  for (const [id, v] of [...rv.map(x => [x.ruleId, x.version] as const), ...fv.map(x => [x.flowId, x.version] as const)]) if (!out.has(id)) out.set(id, v);   // the first of each is the highest
  return out;
}
/** What a copy says of the items of a product: what callers get (runs: also what a release holds without a version), the steps still without
 *  a version, and what is archived: when that comes back, it waits like a rule that is moved in. */
async function sorted(row: any, all: Item[], runs: (id: string) => boolean = () => false): Promise<{ items: Item[]; drafts: Item[]; held: string[] }> {
  const where = { topicId: row.id, status: 'ARCHIVED' as any }, select = { id: true } as const;
  const [rules, flows] = await Promise.all([prisma.rule.findMany({ where, select }), prisma.flow.findMany({ where, select })]);
  const away = [...rules.map(x => ({ id: x.id, kind: 'rule' as const })), ...flows.map(x => ({ id: x.id, kind: 'flow' as const }))]; const v = await versionsOf([...all, ...away]);
  const live = (x: Item) => v.has(x.id) || runs(x.id);
  return { items: all.filter(live), drafts: all.filter(x => !live(x)), held: away.filter(x => v.has(x.id) && !all.some(i => i.id === x.id)).map(x => x.id) };
}

/** The content the product would have when it is approved now. drafts: with what the open drafts of its rules use as well. */
async function workingOf(row: any, kept: Kept, drafts = false): Promise<ProductContent> {
  const items = await itemsNow(row, id => kept.items.some(x => x.id === id) || kept.held.includes(id)); const rules = items.filter(x => x.kind === 'rule');
  const last = [...(await versionsOf(rules))].map(([ruleId, version]) => ({ ruleId, version }));
  const live = new Map(last.length ? (await prisma.ruleVersion.findMany({ where: { OR: last }, select: { ruleId: true, definition: true } })).map(v => [v.ruleId, v.definition as any]) : []);
  const defs = rules.map(x => ({ type: x.type, definition: live.get(x.id) }));
  if (drafts) defs.push(...(await prisma.rule.findMany({ where: { id: { in: rules.map(x => x.id) } }, select: { type: true, definition: true } })).map(r => ({ type: String(r.type), definition: r.definition as any })));
  return contentOf(row, items, await gather(row.projectId, settingsOf(row), useOf(defs, items.some(x => x.kind === 'flow')), kept));
}

// ---------------------------------------------------------------- serving
const tagsOf = (plan: ServedPlan) => ({ rules: Object.entries(plan.rules).map(([id, r]) => [id, `${id}@${r.version ?? plan.release?.id ?? ''}`]), flows: Object.entries(plan.flows).map(([id, f]) => [id, `${id}@${f.version ?? plan.release?.id ?? ''}`]) });

/** The approved copy a served plan answers with (called by servedPlan): made from what is live the first time, and with what a rule
 *  approved since then brings along. null = the copy was written by someone else meanwhile: work the plan out again. */
export async function contentFor(row: any, plan: ServedPlan, defs: Defs): Promise<ServedProduct | null> {
  const kept = keptOf(row); const tags = tagsOf(plan); let next: Kept;
  const def = (id: string) => ({ type: defs.find(d => d.id === id)?.type ?? '', definition: plan.rules[id]?.definition });
  if (!kept) {
    const items = await itemsNow(row, id => !!plan.release || id in plan.rules || id in plan.flows);
    const content = contentOf(row, items, await gather(row.projectId, settingsOf(row), useOf(Object.keys(plan.rules).map(def), !!Object.keys(plan.flows).length)));
    next = { ...content, ...(await sorted(row, content.items, id => id in plan.rules || id in plan.flows)), version: 1, at: new Date().toISOString(), by: null, seen: [...tags.rules, ...tags.flows].map(x => x[1]), ...(row.approved?.before && { before: row.approved.before }) };
  } else {
    const isNew = ([, tag]: string[]) => !kept.seen.includes(tag); const rules = tags.rules.filter(isNew), flows = tags.flows.filter(isNew);
    // a step of its own approval joins the product; a release says what it holds, an older one brings no step back
    const joins = plan.release ? [] : [...tags.rules.map(([id]) => ({ id, kind: 'rule' as const })), ...tags.flows.map(([id]) => ({ id, kind: 'flow' as const }))].filter(x => !kept.items.some(y => y.id === x.id));
    if (!rules.length && !flows.length && !joins.length) return { ...kept, rev: row.approvedVersion ?? 0 };
    const got = await gather(row.projectId, kept.settings, useOf(rules.map(([id]) => def(id)), !!flows.length));
    // only what the copy does not hold yet: a changed row waits for the approval of the product
    const words = [...kept.lists.words, ...got.lists.words.filter(w => !kept.lists.words.some(x => x.term === w.term)).map(w => { const x = kept.lists.words.find(k => k.path === w.path); return x ? { ...x, term: w.term } : w; })];
    // nothing was approved yet for a column the copy leaves empty: the rule that reads it brings its value, not the one of another live product
    const empty = (v: any) => v === undefined || v === null || v === ''; const more = (v: Value) => { const x = v.tunable ? null : got.values.find(y => low(y.name) === low(v.name)); return Object.entries(x?.values || {}).filter(([p, y]) => !empty(y) && empty(v.values[p])); };
    const own = kept.values.some(v => more(v).length) ? ownColumn(kept, await othersOf(row)) : null;
    const values = own ? kept.values.map(v => ({ ...v, values: { ...v.values, ...Object.fromEntries(more(v).filter(([p]) => own(v.name, p))) } })) : kept.values;
    next = { ...kept, seen: [...kept.seen, ...rules.map(x => x[1]), ...flows.map(x => x[1])].slice(-1000),
      items: [...kept.items, ...joins.map(x => ({ ...x, name: defs.find(d => d.id === x.id)?.name ?? x.id }))], drafts: (kept.drafts || []).filter(d => !joins.some(x => x.id === d.id)),
      reasons: [...kept.reasons, ...got.reasons.filter(r => !kept.reasons.some(x => x.code === r.code))],
      lists: { words, sets: { ...Object.fromEntries(Object.entries(got.lists.sets).filter(([id]) => words.some(w => w.set === id))), ...kept.lists.sets } },
      values: [...values, ...got.values.filter(v => !values.some(x => low(x.name) === low(v.name)))] };
  }
  let unsaved = false as boolean;
  if (!(await save(row, next).catch(() => { unsaved = true; return true; }))) return null;
  if (!kept && !unsaved) await othersOf(row).then(o => shareColumn(next.product, next.values, o)).catch(() => {});
  return { ...next, rev: (row.approvedVersion ?? 0) + 1, ...(unsaved && { unsaved }) };
}

const releases = new Map<string, Promise<any>>();                              // a release never changes what it holds
/** The steps and settings a product release holds: they were approved with it. A release from before these copies answered with the
 *  live rows, so it goes on with the copy that was made of them; a whole-project release holds the working steps, never those. */
export async function inRelease(p: ServedProduct, releaseId: string, topicId: string): Promise<ServedProduct> {
  let v = releases.get(releaseId);
  if (!v) { v = prisma.release.findUnique({ where: { id: releaseId }, select: { createdAt: true, manifest: true } }); releases.set(releaseId, v); v.catch(() => releases.delete(releaseId)); }
  const r = await v; const c = (r?.manifest as any)?.content; const t = (c?.topics || []).find((x: any) => x.id === topicId);
  const before = (p as any).before; if (!t || (before && +new Date(r.createdAt) < +new Date(before))) return p;
  const value = new Map<string, any>((c.settings || []).filter((s: any) => !s.tunable).map((s: any) => [low(s.name), s.value]));
  return { ...p, ...(p.unsaved && { whole: p }), shape: t.shape || p.shape, stages: Array.isArray(t.stages) ? t.stages : null, settings: settingsOf(t), values: p.values.map(s => (!s.tunable && value.has(low(s.name)) ? { ...s, values: { ...s.values, [c.key]: value.get(low(s.name)) } } : s)) };
}

/** What a flow or a script of the product calls has an approval of its own: its new reasons and words are in no copy, so they are read as they are.
 *  null = every step tells what it uses, and calls nothing. What the copy holds stays as approved; new lists and aggregates wait for the product. */
type Beside = { reasons: Reason[]; words: { path: string; type: string }[] };
export const callsOthers = (rules: { type: any }[], flows: any[]) => useOf(rules.map(r => ({ type: r.type, definition: null })), flows.length > 0).all;
export async function besideCopy(projectId: string): Promise<Beside> {
  const where = { projectId, deletedAt: null };
  const [reasons, words] = await Promise.all([prisma.reasonCode.findMany({ where, select: { code: true, text: true, outcome: true, result: true, priority: true } }), prisma.vocabularyTerm.findMany({ where, select: { path: true, type: true } })]);
  return { reasons, words: words.map(w => ({ path: String(w.path || ''), type: low(w.type) })) };
}
/** The reason catalogue with the words and lists of the project, as execute.service.ts › reasonCatalogue gives it, and the word paths: of the
 *  product, and (called) those the rules it calls read. */
export function catalogueOf(p: ProductContent, beside?: Beside | null): { base: any; words: string[]; called?: string[] } {
  const project = { aggs: {} as Record<string, any>, sets: {} as Record<string, any>, words: p.lists.words.map(w => ({ term: w.term, path: w.path })) };
  for (const w of p.lists.words) { if (w.aggregate) project.aggs[w.path] = w.aggregate; const s = w.set && p.lists.sets[w.set]; if (s) project.sets[w.path] = s; }
  const pathsOf = (ws: { path: string; type: string }[]) => Object.assign(ws.map(w => w.path), { types: Object.fromEntries(ws.map(w => [w.path, w.type])) });
  const reasons = [...p.reasons, ...(beside?.reasons || []).filter(r => !p.reasons.some(x => x.code === r.code))];
  return { base: Object.assign(reasons.map(r => ({ ...r })), { project }), words: pathsOf(p.lists.words), ...(beside && { called: pathsOf([...p.lists.words, ...beside.words.filter(w => !p.lists.words.some(x => x.path === w.path))]) }) };
}

/** The settings-table rows a run reads. A live setting (tunable) has its own approval, so its value is the live one. */
export async function settingRows(projectId: string, p?: ProductContent | null): Promise<{ name: string; values: any }[]> {
  const rows: any[] = await prisma.productSetting.findMany({ where: { projectId, deletedAt: null }, select: { name: true, values: true, tunable: true } });
  if (!p) return rows;
  const live = new Map(rows.map(r => [low(r.name), r])); const known = new Set(p.values.map(v => low(v.name)));
  return [...p.values.map(v => (v.tunable ? live.get(low(v.name)) : v)).filter(Boolean), ...rows.filter(r => !known.has(low(r.name)))];
}

// what a rule reached from a step (a flow, a script) reads: the same copy as the product that is answering
type Running = { projectId: string; product?: ServedProduct; base: any; words?: string[] };
const running = new AsyncLocalStorage<Running>();
export const answering = <T>(x: Running, fn: () => T): T => running.run(x, fn);
const here = (projectId: string) => { const x = running.getStore(); return x?.product && x.projectId === projectId ? x : null; };
export const approvedHere = (projectId: string): ServedProduct | null => here(projectId)?.product ?? null;
export const approvedCatalogue = (projectId: string): any | null => here(projectId)?.base ?? null;
export const approvedWords = (projectId: string): string[] | null => here(projectId)?.words ?? null;

// ---------------------------------------------------------------- before and after an edit
/** Call it before anything a live product holds is edited (one product, or every product of the project for a reason, a word, a list
 *  or a setting): what callers get now is kept, so the edit waits for approval. */
export async function keepLive(projectId: string, topicId?: string): Promise<void> {
  const on = await required(projectId); const topics = await prisma.topic.findMany({ where: { projectId, deletedAt: null, ...(topicId && { id: topicId }) } });
  const rows = on && topics.length ? await settingRows(projectId) : [];
  for (const t of topics) if (on) await keepRow(t, { rows }); else if (keptOf(t)) await dropCopy(t);
}
/** One product: the row with its copy of what callers get now. look: it is only shown, so a copy that cannot be written is worked out and not kept. */
async function keepRow(t: any, o: { rows?: any[]; look?: boolean } = {}): Promise<any> {
  // an error of the product itself (nothing published, a release that lacks a rule): callers get no answer, so there is nothing to keep
  const plan = async () => { try { return await planOrNull(t); } catch (e) { if (e instanceof AppError) return null; throw e; } };
  let p = await plan();
  if (!p && !keptOf(t)) {
    const { servingPin } = await import('./units.js'); const unit = `product:${label(t)}`;
    for (const e of await prisma.environment.findMany({ where: { projectId: t.projectId } })) if (!p && (e.releaseId || (e.overrides as any)?.units?.[unit]?.releaseId)) p = await servingPin.run({ environment: e.name }, plan);
  }
  const c = p?.product;
  if (c?.unsaved && !o.look) throw new AppError('NOT_KEPT', `The approved content of ${label(t)} could not be kept, so nothing was changed: try again`, 409);
  const row = c?.unsaved ? { ...t, approved: c.whole ?? c } : c && c.rev !== (t.approvedVersion ?? 0) ? await rowOf(t.id) : t;
  // a setting that stops being a live setting keeps the value it has now; one that becomes it is approved in Live settings from now on
  const kept = keptOf(row); if (!kept?.values.length) return row;
  const live = new Map((o.rows ?? await settingRows(t.projectId) as any[]).map((r: any) => [low(r.name), r]));
  // marked live with values nobody approved: those wait for the approval of the product first
  const now = (k: Kept) => k.values.map(v => { const r = live.get(low(v.name)); return !r || !!r.tunable === v.tunable || (r.tunable && !same(r.values, v.values)) ? v : { name: v.name, values: r.values || {}, tunable: !!r.tunable }; });
  if (now(kept).every((v, i) => v === kept.values[i])) return row;
  const shown = { ...row, approved: { ...kept, values: now(kept) } }; if (c?.unsaved) return shown;
  try { await changeCopy(t.id, k => ({ ...k, values: now(k) })); } catch (e) { if (o.look) return shown; throw e; }
  return rowOf(t.id);
}
/** A rule made in a live product with an approved version from the start (a library item): it waits there like one that is moved in. */
export const holdIn = (topicId: string, id: string) => changeCopy(topicId, k => ({ ...k, held: [...new Set([...k.held, id])] }));
/** A rule or flow that callers get, from a live product or from the release of one, is not deleted under it: the product would stop answering,
 *  or answer without it. topicId: its product now, which may not have a copy yet. */
export async function assertNotLive(projectId: string, id: string, topicId?: string | null) {
  if (!(await required(projectId))) return;
  if (topicId) await keepLive(projectId, topicId);
  const topics = await prisma.topic.findMany({ where: { projectId, deletedAt: null } });
  for (const t of topics) { const kept = keptOf(t); const x = kept?.items.find(i => i.id === id);
    if (x && (x.kind === 'flow' || runnable(asApproved(t, kept!))(id))) throw new AppError('IN_USE', `${label(kept!)} answers callers with "${x.name}": take it out of the product and have that approved, then delete it`, 409); }
  const [envs, ops] = await Promise.all([prisma.environment.findMany({ where: { projectId }, select: { overrides: true } }), prisma.apiOperation.findMany({ where: { releaseId: { not: null } }, select: { releaseId: true } })]);
  const pinned = [...envs.flatMap(e => Object.values<any>((e.overrides as any)?.units || {})), ...ops].map(x => x?.releaseId).filter(Boolean) as string[];
  for (const r of pinned.length ? await prisma.release.findMany({ where: { projectId, id: { in: [...new Set(pinned)] } }, select: { name: true, manifest: true } }) : []) {
    const c = (r.manifest as any)?.content; const x = (c?.topics || []).some((t: any) => topics.some(y => y.id === t.id)) && [...(c.rules || []), ...(c.flows || [])].find((i: any) => i.id === id);
    if (x) throw new AppError('IN_USE', `Release ${r.name} is live and holds "${x.name || x.key}": put a release without it live first, then delete it`, 409); }
}
/** A rule or flow moved between products (keepLive ran for both). It goes on where it was approved, at the version that ran there,
 *  and does not start in the other product, until each product is approved. */
export async function moved(item: { kind: 'rule' | 'flow'; id: string }, from: string | null, to: string | null) {
  if (from === to) return;
  const live = item.kind === 'rule' ? await liveVersionOf(item.id) : await prisma.flowVersion.findFirst({ where: { flowId: item.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, select: { version: true } });
  if (from) await changeCopy(from, k => ({ ...k, held: k.held.filter(x => x !== item.id), drafts: k.drafts?.filter(x => x.id !== item.id), items: k.items.map(x => (x.id === item.id && live ? { ...x, pin: live.version } : x)) }));
  if (to) await changeCopy(to, k => (k.items.some(x => x.id === item.id) ? { ...k, items: k.items.map(x => { if (x.id !== item.id) return x; const { pin: _p, ...rest } = x; return rest; }) } : live ? { ...k, held: [...new Set([...k.held, item.id])] } : k));
}

// ---------------------------------------------------------------- what waits for approval
/** What the other products are asked: which settings, reasons, words and lists their copy holds. Without the content, which can be thousands of values. */
type Brief = { product: string | null; values: Value[]; reasons: Set<string>; words: Set<string>; sets: Set<string> };
type Other = { id: string; label: string; products: string[]; kept: Brief | null };
const brief = (k: Kept | null): Brief | null => k && { product: k.product, values: k.values, reasons: new Set(k.reasons.map(r => r.code)), words: new Set(k.lists.words.map(w => w.term)), sets: new Set(Object.keys(k.lists.sets)) };
// every write of a copy has its own number: a copy is read once, not for every screen that shows a product
const briefs = new Map<string, Brief | null>(); const copyKey = (t: any) => `${t.id}:${t.approvedVersion}:${+new Date(t.updatedAt)}`;
async function othersOf(row: any): Promise<Other[]> {
  const rows = await prisma.topic.findMany({ where: { projectId: row.projectId, deletedAt: null, id: { not: row.id } }, select: { id: true, name: true, product: true, approvedVersion: true, updatedAt: true } });
  const got = new Map(rows.map(t => [t.id, briefs.get(copyKey(t))])); const todo = rows.filter(t => got.get(t.id) === undefined).map(t => t.id);
  if (briefs.size > 2000) briefs.clear();
  if (todo.length) for (const t of await prisma.topic.findMany({ where: { id: { in: todo } }, select: { id: true, approved: true, approvedVersion: true, updatedAt: true } })) { const b = brief(keptOf(t)); got.set(t.id, b); briefs.set(copyKey(t), b); }
  return rows.map(t => { const kept = got.get(t.id) ?? null; return { id: t.id, label: label(t), products: [t.product, kept?.product].filter(Boolean) as string[], kept }; });
}
/** The column of another product is approved with that product, unless it is live and does not read the setting. */
type Own = (setting: string, column: string) => boolean;
const ownColumn = (row: { product: string | null }, others: Other[]): Own => (setting, column) => column === row.product || !others.some(o => o.products.includes(column) && (!o.kept || o.kept.values.some(v => low(v.name) === low(setting))));

const layoutOf = (c: ProductContent) => { const ids = new Set(c.items.map(x => x.id)); return staged(c) ? (c.stages as any[]).filter(s => s?.name).map(s => ({ id: String(s.id ?? s.name), name: String(s.name), items: ((s.items || []) as any[]).map(String).filter(i => ids.has(i)) })) : []; };
const valuesOf = (c: ProductContent, own: Own) => c.values.filter(v => !v.tunable).map(v => ({ name: v.name, values: Object.fromEntries(Object.entries(v.values).filter(([p]) => own(v.name, p))) }));
/** The content cut in parts, each with a checksum: an approval covers exactly these. */
function checksOf(c: ProductContent, own: Own): Record<string, string> {
  const h = (v: any) => createHash('sha1').update(text(full(v)) ?? '').digest('hex');
  return Object.fromEntries([['steps', h([c.product ?? c.name, staged(c), layoutOf(c)])], ['settings', h(c.settings)], ...c.items.map(x => [`item ${x.id}`, x.kind]), ...c.reasons.map(r => [`reason ${r.code}`, h(r)]), ...c.lists.words.map(w => [`word ${w.term}`, h(w)]),
    ...Object.entries(c.lists.sets).map(([id, s]) => [`list ${id}`, h(s)]), ...valuesOf(c, own).map(v => [`setting ${low(v.name)}`, h(v)])]);
}

const say = (v: any): string => (v === null || v === undefined || v === '' ? 'nothing' : Array.isArray(v) ? v.map(say).join(', ') || 'nothing' : typeof v === 'object' ? (v.name ? `${v.name}${v.sentAs ? ` (sent as ${v.sentAs})` : ''}` : JSON.stringify(v)) : String(v));
const FIELD: Record<string, string> = { decisionDate: 'Decision date', outputs: 'Words the answer goes into', noReason: 'Answer when no reason fires', outcomes: 'Outcomes' };
/** What approving would change for callers, in plain sentences. */
function sentences(a: ProductContent, b: ProductContent, others: Other[], own: Own): string[] {
  const out: string[] = []; const nameOf = (id: string) => (b.items.find(x => x.id === id) || a.items.find(x => x.id === id))?.name ?? id;
  const also = (uses: (k: Brief) => boolean) => { const l = others.filter(o => o.kept && uses(o.kept)).map(o => o.label); return l.length ? ` (also used by ${l.join(', ')}, approved there on ${l.length > 1 ? 'their' : 'its'} own)` : ''; };
  const fields = (x: any, y: any, keys: string[]) => keys.filter(k => !same(x?.[k], y?.[k])).map(k => `${k} ${say(x?.[k])} → ${say(y?.[k])}`).join(', ');
  if (a.product !== b.product) out.push(`Product name: ${say(a.product)} → ${say(b.product)}`); else if (!a.product && a.name !== b.name) out.push(`Name: ${a.name} → ${b.name}`);
  // steps
  const A = layoutOf(a), B = layoutOf(b); const pairs = new Map<any, any>();
  for (const s of B) { const free = A.filter(x => ![...pairs.values()].includes(x)); const hit = free.find(x => x.id === s.id) || free.find(x => x.name === s.name && !B.some(y => y.id === x.id)); if (hit) pairs.set(s, hit); }
  const inB = (id: string) => B.find(s => s.items.includes(id)), inA = (id: string) => A.find(s => s.items.includes(id));
  for (const s of A) if (![...pairs.values()].includes(s)) out.push(`Step ${s.name} removed${s.items.length ? `: ${s.items.map(i => (inB(i) ? `${nameOf(i)} moved to step ${inB(i)!.name}` : `${nameOf(i)} no longer runs`)).join(', ')}` : ''}`);
  for (const s of B) {
    const was = pairs.get(s); if (!was) { out.push(`Step ${s.name} added${s.items.length ? `: ${s.items.map(nameOf).join(', ')}` : ''}`); continue; }
    if (was.name !== s.name) out.push(`Step ${was.name} renamed to ${s.name}`);
    for (const i of was.items) if (!s.items.includes(i)) out.push(inB(i) ? `Step ${s.name}: ${nameOf(i)} moved to step ${inB(i)!.name}` : `Step ${s.name}: ${nameOf(i)} removed`);
    for (const i of s.items) if (!was.items.includes(i) && !inA(i)) out.push(`Step ${s.name}: ${nameOf(i)} added`);
    if (text(was.items.filter((i: string) => s.items.includes(i))) !== text(s.items.filter((i: string) => was.items.includes(i)))) out.push(`Step ${s.name}: the order is now ${s.items.map(nameOf).join(', ')}`);
  }
  const kept = B.filter(s => pairs.has(s)); if (text(kept.map(s => pairs.get(s).id)) !== text(A.filter(s => kept.some(k => pairs.get(k) === s)).map(s => s.id))) out.push(`Order of the steps: ${B.map(s => s.name).join(', ')}`);
  const loose = (c: ProductContent, l: typeof A) => c.items.filter(x => !l.some(s => s.items.includes(x.id)));
  for (const x of loose(a, A)) if (!b.items.some(y => y.id === x.id)) out.push(`${x.name} removed`);
  for (const x of loose(b, B)) if (!a.items.some(y => y.id === x.id)) out.push(`${x.name} added`);
  if (staged(a) !== staged(b)) out.push(staged(b) ? 'The product runs in steps now' : 'The product has no steps any more: every rule in it runs');
  // settings of the product
  for (const k of KEYS) if (!same(a.settings[k], b.settings[k])) out.push(`${FIELD[k]}: ${k === 'outputs' || k === 'noReason' ? fields(a.settings[k], b.settings[k], [...new Set([...Object.keys(a.settings[k] || {}), ...Object.keys(b.settings[k] || {})])]) : `${say(a.settings[k])} → ${say(b.settings[k])}`}`);
  // reasons, words, lists
  const pair = <T>(xs: T[], ys: T[], key: (x: T) => string) => [...new Set([...xs, ...ys].map(key))].map(k => [k, xs.find(x => key(x) === k), ys.find(y => key(y) === k)] as const).filter(([, x, y]) => !same(x, y));
  for (const [code, x, y] of pair(a.reasons, b.reasons, r => r.code)) out.push(`Reason ${code}${!x ? ` added: outcome ${say(y!.outcome)}` : !y ? ' removed' : `: ${fields(x, y, ['text', 'outcome', 'result', 'priority'])}`}${also(k => k.reasons.has(code))}`);
  const list = (c: ProductContent, w?: Word) => (w?.set ? c.lists.sets[w.set]?.name ?? null : null);
  for (const [term, x, y] of pair(a.lists.words, b.lists.words, w => w.term)) out.push(`Word ${term}${!x ? ' added' : !y ? ' removed' : `: ${[fields(x, y, ['path', 'type']), !same(x.aggregate, y.aggregate) && 'how it is worked out changed', x.set !== y.set && `list ${say(list(a, x))} → ${say(list(b, y))}`].filter(Boolean).join(', ')}`}${also(k => k.words.has(term))}`);
  for (const [id, y] of Object.entries(b.lists.sets)) { const x = a.lists.sets[id]; if (!x || same(x, y)) continue;
    const rows = pair(x.rows || [], y.rows || [], (r: any) => String(r?.code)); const n = (l: number, w: string) => (l ? `${l} value${l > 1 ? 's' : ''} ${w}` : '');
    const parts = [n(rows.filter(r => !r[1]).length, 'added'), n(rows.filter(r => !r[2]).length, 'removed'), n(rows.filter(r => r[1] && r[2]).length, 'changed'), !same(x.groups, y.groups) && 'groups changed', !same(x.columns, y.columns) && 'columns changed', x.name !== y.name && `renamed to ${y.name}`].filter(Boolean);
    out.push(`List ${x.name}: ${parts.join(', ') || 'order of the values changed'}${also(k => k.sets.has(id))}`); }
  // the settings table: the column of this product, and those no other live product answers for
  for (const [name, x, y] of pair(valuesOf(a, own), valuesOf({ ...b, values: b.values.map(v => ({ ...v, tunable: v.tunable && a.values.some(x => low(x.name) === low(v.name) && x.tunable) })) }, own), v => low(v.name))) {
    if (a.values.some(v => low(v.name) === name && v.tunable)) continue;                                  // a live setting: Live settings approves its values
    if (!y) { out.push(`Setting ${x!.name} removed`); continue; }
    for (const p of new Set([...Object.keys(x?.values || {}), ...Object.keys(y.values)])) if (!same(x?.values[p], y.values[p])) out.push(`Setting ${y.name} for ${p}: ${say(x?.values[p])} → ${say(y.values[p])}`);
  }
  // another product name reads another column
  if (a.product !== b.product) for (const v of b.values) { const x = a.product ? v.values[a.product] : null, y = b.product ? v.values[b.product] : null; if (!same(x, y)) out.push(`Setting ${v.name} for this product: ${say(x)} → ${say(y)}`); }
  return out;
}

interface Compared { row: any; kept: Kept | null; off?: boolean; working?: ProductContent; others?: Other[]; own?: Own; changes?: string[]; checks?: Record<string, string> }
/** look: only to show it (see keepRow). The product is given by id, or by its row when that was just read. */
async function compare(topic: string | Record<string, any>, look = false): Promise<Compared> {
  const first: any = typeof topic === 'string' ? await rowOf(topic) : topic; if (!first) throw new NotFoundError('Topic');
  if (!(await required(first.projectId))) return { row: first, kept: null, off: true };
  const row = await keepRow(first, { look }); const copy = keptOf(row); if (!copy) return { row, kept: null };
  const [working, others] = await Promise.all([workingOf(row, copy), othersOf(row)]);
  // a step approved without a version of its own is no change while it is there, nor when it is deleted
  const kept = { ...copy, items: [...copy.items, ...(copy.drafts || []).filter(d => working.items.some(x => x.id === d.id))] }; const own = ownColumn(kept, others);
  const changes = sentences(kept, working, others, own);
  // a release of this product alone is pinned under its name
  if (label(kept) !== label(row)) for (const e of await prisma.environment.findMany({ where: { projectId: row.projectId } })) if ((e.overrides as any)?.units?.[`product:${label(kept)}`]?.releaseId) changes.push(`${e.name}: the release that is live under the name ${label(kept)} no longer answers, the newest approved versions do until a release of ${label(row)} is put live`);
  return { row, kept, working, others, own, changes, checks: checksOf(working, own) };
}

/** Does the product hold changes callers do not get yet, and which. A product that is not live yet, or needs no approval, has none. */
export async function productChanged(topic: string | Record<string, any>): Promise<{ changed: boolean; changes: string[]; version: number | null; approvedAt: string | null; approvedBy: string | null }> {
  const { kept, changes = [] } = await compare(topic, true);
  return { changed: changes.length > 0, changes, version: kept?.version ?? null, approvedAt: kept?.at ?? null, approvedBy: kept?.by ?? null };
}

/** What a review request of a product holds: both sides for the difference, and the checksums the approval is held to. */
export async function snapshotOfProduct(topicId: string): Promise<any> {
  const { row, kept, working, own, changes = [], checks } = await compare(topicId);
  // a new step is often approved right before the product: what its draft brings along is no change since the request
  const later = kept ? checksOf(await workingOf(row, kept, true), own!) : null;
  // a long list travels only when it changed
  const view = (c: ProductContent, o: ProductContent) => ({ name: c.name, product: c.product, steps: layoutOf(c).map(s => ({ name: s.name, items: s.items.map(i => c.items.find(x => x.id === i)!.name) })), items: c.items, settings: c.settings, reasons: c.reasons,
    words: c.lists.words, lists: Object.entries(c.lists.sets).map(([id, s]) => (same(s, o.lists.sets[id]) ? { id, name: s.name, values: s.rows.length } : { id, ...s })), values: c.values });
  return { product: label(row), version: kept?.version ?? null, changes, approved: kept && view(kept, working!), working: kept && view(working!, kept), checks: checks ?? null, later };
}

/** Is the product still what was submitted? What a rule approved since then brought along is approved with that rule. */
export async function productAsAsked(topicId: string, snapshot: any): Promise<boolean> {
  const c = await compare(topicId, true); return !!c.off || (!!c.kept && asAsked(c as any, snapshot));
}
function asAsked(c: { kept: Kept; checks: Record<string, string>; own: Own }, snapshot: any): boolean {
  const asked = snapshot?.checks; if (!asked || typeof asked !== 'object') return false;
  const live = checksOf(c.kept, c.own);
  return Object.keys(asked).every(k => asked[k] === c.checks[k]) && Object.keys(c.checks).every(k => k in asked || c.checks[k] === live[k] || c.checks[k] === snapshot.later?.[k]);
}

/** An approver approved the request: the content it was made for becomes what callers get. */
export async function approveProduct(topicId: string, reviewId: string, user: AuthUser): Promise<void> {
  const r = await prisma.reviewRequest.findUnique({ where: { id: reviewId } });
  if (!r || r.targetType !== 'topic' || r.targetId !== topicId || ['REJECTED', 'WITHDRAWN'].includes(r.status)) throw new NotFoundError('Review');
  const c = await compare(topicId);
  if (c.off || c.kept?.reviewId === reviewId) return;                        // approval is off: the content is live already
  if (!c.kept) throw new AppError('NOT_LIVE', `${label(c.row)} has no approved content yet: approve its rules and flows first`, 409);
  if (!asAsked(c as any, r.snapshot)) throw new AppError('CHANGED_SINCE_REQUEST', `${label(c.row)} changed after this approval was asked for: withdraw the request and submit it again`, 409);
  await approve(c as any, user.email || user.userId, reviewId);
  await (await import('../services/governance.service.js')).audit(c.row.projectId, user, 'product.approve', 'topic', topicId, { name: c.row.name, reviewId, version: c.kept.version + 1, changes: c.changes!.slice(0, 200) });
}

async function approve(c: { row: any; kept: Kept; working: ProductContent; others: Other[]; own: Own }, by: string | null, reviewId?: string) {
  const { row, kept, working, others } = c; const own = ownColumn(working, others);
  // the column of another live product stays as it was approved there
  const values = working.values.map(v => { const was = kept.values.find(x => low(x.name) === low(v.name)); if (!was || v.tunable) return v;
    const cols = [...new Set([...Object.keys(v.values), ...Object.keys(was.values)])]; return { ...v, values: Object.fromEntries(cols.map(p => [p, (own(v.name, p) ? v : was).values[p]]).filter(([, x]) => x !== undefined)) }; });
  const next: Kept = { ...working, ...(await sorted(row, working.items)), values, version: kept.version + 1, at: new Date().toISOString(), by, ...(reviewId && { reviewId }), seen: kept.seen, ...(kept.before && { before: kept.before }) };
  if (!(await save(row, next))) throw new AppError('CHANGED_SINCE_REQUEST', `${label(row)} changed while it was being approved: try again`, 409);
  await shareColumn(working.product, values, others);
}
/** A call may name another product: the column approved for this one is the approved one in the copies of the others too. */
async function shareColumn(mine: string | null, values: Value[], others: Other[]) {
  if (!mine) return;
  for (const o of others) if (o.kept && !o.products.includes(mine) && o.kept.values.some(v => values.some(x => !x.tunable && low(x.name) === low(v.name) && !same(x.values[mine], v.values[mine])))) await changeCopy(o.id, k => ({ ...k, values: k.values.map(v => {
    const x = values.find(y => low(y.name) === low(v.name)); if (!x || x.tunable || v.tunable) return v;
    const { [mine]: _was, ...rest } = v.values; return { ...v, values: mine in x.values ? { ...rest, [mine]: x.values[mine] } : rest }; }) }));
}

/** The products hold what an approval of another kind just wrote (a rollback of the whole project): it is approved content now. */
export async function approveAsIs(topicIds: string[], user: AuthUser): Promise<void> {
  for (const id of topicIds) { const c = await compare(id); if (c.kept && c.changes!.length) await approve(c as any, user.email || user.userId); }
}
