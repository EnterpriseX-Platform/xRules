// What callers get from a product is its approved content. Rules and flows have versions; what the product itself holds
// (its steps, its settings, the reasons, words, lists and settings-table values its rules use) is kept here as one approved
// copy on the topic (topics.approved). A served decision reads the copy, the Studio reads the live rows, and an approval of
// the product (review request with targetType 'topic') makes the live rows the next copy.
// - A live product without a copy gets one from what is live, when it answers a caller or right before the first edit.
// - A rule or flow that is approved later brings along what it newly uses: its own approval covers that.
// - A rule that is called from a step (a script, a rule flow, a flow; also one of another project) has its own approval, so what
//   it reads is kept with its version (rule_versions.reads) when it is approved, else at the first call or right before the first edit.
//   What the product's own copy holds counts first: an edit that waits for the product does not go live with a rule.
// - A reason that neither the copy nor a called rule was approved with is unknown to callers, whatever the live rows say.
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
const KEYS = ['decisionDate', 'decisionDateField', 'outputs', 'noReason', 'outcomes'] as const;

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
export type ServedProduct = ProductContent & { at?: string; rev: number; held: string[]; unsaved?: boolean; whole?: ServedProduct };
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

export type Catalogue = Pick<ProductContent, 'reasons' | 'lists' | 'values'>;
const liveRows = (projectId: string) => { const where = { projectId, deletedAt: null }; return Promise.all([
  prisma.reasonCode.findMany({ where, select: { id: true, code: true, text: true, outcome: true, result: true, priority: true } }),
  prisma.vocabularyTerm.findMany({ where, select: { id: true, term: true, path: true, type: true, aggregate: true, valueSetId: true } }),
  prisma.valueSet.findMany({ where, select: { id: true, name: true, groups: true, columns: true } }),
  prisma.productSetting.findMany({ where, select: { name: true, values: true, tunable: true } }),
]); };
/** The live reasons, words, lists and settings-table rows a product uses; what `known` holds counts as used. */
async function gather(projectId: string, settings: any, use: Use, known?: Catalogue, from = liveRows(projectId)): Promise<Catalogue> {
  const [reasons, terms, sets, values] = await from;
  const setOf = (id: any) => (id ? (sets as any[]).find(s => s.id === id) : undefined);
  const kept = { reasons: new Set(known?.reasons.map(r => r.code)), words: new Set(known?.lists.words.map(w => w.term)), values: new Set(known?.values.map(v => low(v.name))) };
  // an aggregate names other words: read again until nothing is added. "in group X" looks through every list, so a group counts too
  let t = use.text; const words = new Set<any>();
  for (let more = true; more;) {
    more = false;
    for (const w of terms as any[]) if (!words.has(w) && (use.all || kept.words.has(w.term) || (w.path && w.path === settings?.decisionDateField) || names(t, w.path) || names(t, w.term) || Object.keys((setOf(w.valueSetId)?.groups as any) || {}).some(g => names(t, g)))) {
      words.add(w); if (w.aggregate) { t += JSON.stringify(w.aggregate).toLowerCase(); more = true; }
    }
  }
  const used = [...words].map((w): Word => ({ term: String(w.term || ''), path: String(w.path || ''), type: low(w.type), aggregate: w.aggregate ?? null, set: setOf(w.valueSetId) ? w.valueSetId : null }));
  // the values can be thousands: only those of the lists in use are read
  const ids = [...new Set(used.map(w => w.set).filter(Boolean) as string[])]; const rows = new Map(ids.length ? (await prisma.valueSet.findMany({ where: { id: { in: ids } }, select: { id: true, rows: true } })).map(s => [s.id, (s.rows as any[]) || []]) : []);
  const read = settingsIn(use.text, (values as any[]).map(v => low(v.name)));
  return {
    reasons: (reasons as any[]).filter(r => use.all || kept.reasons.has(r.code) || r.code === settings?.noReason?.code || names(use.text, r.code)).map(r => ({ code: r.code, text: r.text, outcome: r.outcome, result: r.result ?? null, priority: r.priority })),
    lists: { words: used, sets: Object.fromEntries(ids.map(id => { const s = setOf(id)!; return [id, { name: s.name, rows: s.rows ?? rows.get(id) ?? [], groups: s.groups || {}, columns: s.columns || [] }]; })) },
    values: (values as any[]).filter(v => use.all || kept.values.has(low(v.name)) || read.has(low(v.name))).map(v => ({ name: v.name, values: v.values || {}, tunable: !!v.tunable })),
  };
}

/** What the first does not hold comes from the second: a reason, a word, the list of a word, a group of a list, the value of a product.
 *  What the first holds stays. own: the columns that may be filled in. called: for one run, so a name may stand for two words. */
function filled(a: Catalogue, b: Catalogue, o: { own?: Own; called?: boolean } = {}): Catalogue {
  const words = [...a.lists.words.map(w => (w.set ? w : { ...w, set: b.lists.words.find(x => x.path === w.path)?.set ?? null })),
    ...b.lists.words.filter(w => !a.lists.words.some(x => x.term === w.term && (!o.called || x.path === w.path))).map(w => { const x = a.lists.words.find(k => k.path === w.path); return x ? { ...x, term: w.term, set: x.set ?? w.set } : w; })];
  const sets = Object.fromEntries(Object.entries({ ...b.lists.sets, ...a.lists.sets }).filter(([id]) => id in a.lists.sets || words.some(w => w.set === id)).map(([id, s]) => [id, a.lists.sets[id] && b.lists.sets[id] ? { ...s, groups: { ...b.lists.sets[id].groups, ...s.groups } } : s]));
  const empty = (v: any) => v === undefined || v === null || v === '';
  const more = (v: Value) => { const x = v.tunable ? null : b.values.find(y => low(y.name) === low(v.name)); return Object.fromEntries(Object.entries(x?.values || {}).filter(([p, y]) => !empty(y) && empty(v.values[p]) && (!o.own || o.own(v.name, p)))); };
  return { reasons: [...a.reasons, ...b.reasons.filter(r => !a.reasons.some(x => x.code === r.code))], lists: { words, sets },
    values: [...a.values.map(v => ({ ...v, values: { ...v.values, ...more(v) } })), ...b.values.filter(v => !a.values.some(x => low(x.name) === low(v.name)))] };
}

const staged = (t: any) => t.shape === 'steps' && Array.isArray(t.stages) && t.stages.length > 0;
/** The rules and flows of the product as it is being worked on. A new rule of a product without steps, and a new flow, start to
 *  run with their own approval, so they are no change of the product; one that was published elsewhere and moved in is. */
async function itemsNow(row: any, part: (id: string) => boolean): Promise<(Item & { type: string })[]> {
  const where = { topicId: row.id, projectId: row.projectId, status: { not: 'ARCHIVED' as any } }; const runs = runnable(row);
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
  const where = { topicId: row.id, projectId: row.projectId, status: 'ARCHIVED' as any }, select = { id: true } as const;
  const [rules, flows] = await Promise.all([prisma.rule.findMany({ where, select }), prisma.flow.findMany({ where, select })]);
  const away = [...rules.map(x => ({ id: x.id, kind: 'rule' as const })), ...flows.map(x => ({ id: x.id, kind: 'flow' as const }))]; const v = await versionsOf([...all, ...away]);
  const live = (x: Item) => v.has(x.id) || runs(x.id);
  return { items: all.filter(live), drafts: all.filter(x => !live(x)), held: away.filter(x => v.has(x.id) && !all.some(i => i.id === x.id)).map(x => x.id) };
}

/** The content the product would have when it is approved now. drafts: with what the open drafts of its rules use as well. from: the reasons, words and lists to read instead of the live ones. */
async function workingOf(row: any, kept: Kept, drafts = false, from?: ReturnType<typeof liveRows>): Promise<ProductContent> {
  const items = await itemsNow(row, id => kept.items.some(x => x.id === id) || kept.held.includes(id)); const rules = items.filter(x => x.kind === 'rule');
  const last = [...(await versionsOf(rules))].map(([ruleId, version]) => ({ ruleId, version }));
  const live = new Map(last.length ? (await prisma.ruleVersion.findMany({ where: { OR: last }, select: { ruleId: true, definition: true } })).map(v => [v.ruleId, v.definition as any]) : []);
  const defs = rules.map(x => ({ type: x.type, definition: live.get(x.id) }));
  if (drafts) defs.push(...(await prisma.rule.findMany({ where: { id: { in: rules.map(x => x.id) } }, select: { type: true, definition: true } })).map(r => ({ type: String(r.type), definition: r.definition as any })));
  return contentOf(row, items, await gather(row.projectId, settingsOf(row), useOf(defs, items.some(x => x.kind === 'flow')), kept, from));
}

// ---------------------------------------------------------------- serving
const tagsOf = (plan: ServedPlan) => ({ rules: Object.entries(plan.rules).map(([id, r]) => [id, `${id}@${r.version ?? plan.release?.id ?? ''}`]), flows: Object.entries(plan.flows).map(([id, f]) => [id, `${id}@${f.version ?? plan.release?.id ?? ''}`]) });

/** The approved copy a served plan answers with (called by servedPlan): made from what is live the first time, and with what a rule
 *  approved since then brings along. foreign: items of the copy that belong to another project, which go out of it.
 *  null = the copy was written by someone else meanwhile: work the plan out again. */
export async function contentFor(row: any, plan: ServedPlan, defs: Defs, foreign: string[] = []): Promise<ServedProduct | null> {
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
    if (!rules.length && !flows.length && !joins.length && !foreign.length) return { ...kept, rev: row.approvedVersion ?? 0 };
    next = { ...kept, seen: [...kept.seen, ...rules.map(x => x[1]), ...flows.map(x => x[1])].slice(-1000),
      items: [...kept.items.filter(x => !foreign.includes(x.id)), ...joins.map(x => ({ ...x, name: defs.find(d => d.id === x.id)?.name ?? x.id }))], drafts: (kept.drafts || []).filter(d => !joins.some(x => x.id === d.id)),
      ...(await withReads(row, kept, rules.map(([id]) => def(id)), !!flows.length)) };
  }
  let unsaved = false as boolean;
  if (!(await save(row, next).catch(() => { unsaved = true; return true; }))) return null;
  if (!kept && !unsaved) await othersOf(row).then(o => shareColumn(next.product, next.values, o)).catch(() => {});
  return { ...next, rev: (row.approvedVersion ?? 0) + 1, ...(unsaved && { unsaved }) };
}

/** The copy with what these rules and flows read when they are approved: only what it does not hold yet, since a changed row waits for the approval of
 *  the product. Of a column the copy leaves empty the rule brings the value, not the one of another live product. */
async function withReads(row: any, kept: Kept, rules: { type: string; definition: any }[], flows: boolean): Promise<Catalogue> {
  const got = await gather(row.projectId, kept.settings, useOf(rules, flows)); const own = got.values.some(v => kept.values.some(x => low(x.name) === low(v.name))) ? ownColumn(kept, await othersOf(row)) : undefined;
  return filled(kept, got, { own });
}
/** What callers would get of a live product when these rules and flows are approved and the product itself is not. Nothing is written. */
export async function approvedWith(row: any, items: { kind: string; type: string; content: any }[]): Promise<ServedProduct> {
  const kept = keptOf(row)!, rules = items.filter(x => x.kind === 'rule'); return { ...kept, ...(items.length ? await withReads(row, kept, rules.map(x => ({ type: x.type, definition: x.content })), rules.length < items.length) : {}), rev: row.approvedVersion ?? 0 };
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

// ---------------------------------------------------------------- what a called rule reads
/** at: when the version was approved. */
type Reads = Catalogue & { at: string };
type Version = { id: string; at: string; kept: Date | null; /** of a rule that is tested as it was sent: what its approval would keep */ reads?: Reads };
const scorecardAt = (v: any) => (v.changeStats && typeof v.changeStats === 'object' ? v.changeStats.approvedAt : null);
/** What served.ts puts on a rule that runs an approved version. */
export const versionTag = (v: any): Version => ({ id: v.id, at: new Date(scorecardAt(v) || v.createdAt || 0).toISOString(), kept: v.readsAt ?? null });

/** What rules read, from the live rows. */
async function readNow(projectId: string, defs: { type: string; definition: any }[], from = liveRows(projectId)): Promise<Catalogue> {
  const use = useOf(defs, false); const got = await gather(projectId, null, { ...use, all: false }, undefined, from);
  // a script can raise any reason; its words and lists are read by the rules it calls
  if (use.all) got.reasons = (await from)[0].map(({ id: _id, ...r }) => ({ ...r, result: r.result ?? null }));
  return got;
}
/** What a version reads that has nothing kept yet. No approver was asked about its lists (a split, a library item, a version from before this
 *  was kept): what the version before it was approved with stays, and the live rows give only what that one did not read. */
async function firstReads(projectId: string, v: { ruleId: string; version: number; type: string; definition: any; at: string }, from?: ReturnType<typeof liveRows>): Promise<Reads> {
  const [now, was] = await Promise.all([readNow(projectId, [v], from), prisma.ruleVersion.findFirst({ where: { ruleId: v.ruleId, status: 'PUBLISHED', version: { lt: v.version } }, orderBy: { version: 'desc' }, select: { reads: true, readsAt: true } })]);
  return { ...(was?.readsAt ? filled(was.reads as any, now) : now), at: v.at };
}
/** Kept once: whoever writes first wins, because an edit waits until its own keeping is done. */
async function keepOne(id: string, reads: Reads): Promise<{ reads: Reads; kept: Date }> {
  const kept = new Date(); const { count } = await prisma.ruleVersion.updateMany({ where: { id, readsAt: null }, data: { reads, readsAt: kept } as any }); if (count) return { reads, kept };
  const v = await prisma.ruleVersion.findUnique({ where: { id }, select: { reads: true, readsAt: true } }); return v?.readsAt ? { reads: v.reads as any, kept: v.readsAt } : { reads, kept };
}
/** Kept content is remembered under its time, so changed content gets a later one. */
const later = (was: Date | null) => new Date(Math.max(Date.now(), was ? +new Date(was) + 1 : 0));
type LiveVersion = { id: string; ruleId: string; version: number; readsAt: Date | null; type: string; reads?: Reads };
const liveVersions = async (projectId: string): Promise<LiveVersion[]> => {
  const rules = await prisma.rule.findMany({ where: { projectId }, select: { id: true, type: true } }); if (!rules.length) return [];
  const rows = await prisma.ruleVersion.findMany({ where: { ruleId: { in: rules.map(r => r.id) }, status: 'PUBLISHED' }, orderBy: { version: 'desc' }, distinct: ['ruleId'], select: { id: true, ruleId: true, version: true, readsAt: true } });
  const first = new Map<string, (typeof rows)[number]>(); for (const v of rows) if (!first.has(v.ruleId)) first.set(v.ruleId, v);
  return [...first.values()].map(v => ({ ...v, type: String(rules.find(r => r.id === v.ruleId)!.type) }));
};
/** Every live version of the project has what it reads. look: for a run, which goes on when it cannot be written. */
async function keepReads(projectId: string, look = false): Promise<LiveVersion[]> {
  const live = await liveVersions(projectId); const todo = live.filter(v => !v.readsAt);
  if (todo.length) {
    const from = liveRows(projectId); const rows = await prisma.ruleVersion.findMany({ where: { id: { in: todo.map(v => v.id) } }, select: { id: true, definition: true, createdAt: true, changeStats: true } });
    for (const r of rows) { const v = todo.find(x => x.id === r.id)!; const reads = await firstReads(projectId, { ...v, definition: r.definition, at: versionTag(r).at }, from);
      try { const x = await keepOne(r.id, reads); v.readsAt = x.kept; v.reads = x.reads; } catch (e) { if (!look) throw e; v.reads = reads; } }
  }
  return live;
}
type Slim = { at: string; words: { path: string; type: string }[]; values: Value[] };
const slims = new Map<string, Slim>();                                         // without the lists, which can be long
/** What the live versions read, without the lists: read from the database once for each write. */
async function slimReads(live: LiveVersion[]): Promise<Map<string, Slim>> {
  const slim = (r: Reads): Slim => ({ at: r.at, words: r.lists.words.map(w => ({ path: w.path, type: w.type })), values: r.values });
  const key = (v: LiveVersion) => `${v.id}@${+new Date(v.readsAt ?? 0)}`; const got = new Map<string, Slim>();
  for (const v of live) { const x = v.reads ? slim(v.reads) : slims.get(key(v)); if (x) got.set(v.id, x); }
  const todo = live.filter(v => !got.has(v.id));
  for (let i = 0; i < todo.length; i += 50) for (const r of await prisma.ruleVersion.findMany({ where: { id: { in: todo.slice(i, i + 50).map(v => v.id) } }, select: { id: true, reads: true } })) got.set(r.id, slim(r.reads as any));
  if (slims.size > 5000) slims.clear(); for (const v of live) if (v.readsAt && got.has(v.id)) slims.set(key(v), got.get(v.id)!);
  return got;
}
/** Kept settings follow the live mark of the row: one that stops being a live setting keeps the value it has now, one that becomes it is approved
 *  in Live settings from now on, unless it holds a value nobody approved: that one waits for the next approval first. */
const followed = (values: Value[], live: Map<string, any>): Value[] => values.map(v => { const r = live.get(low(v.name)); return !r || !!r.tunable === v.tunable || (r.tunable && !same(r.values, v.values)) ? v : { name: v.name, values: r.values || {}, tunable: !!r.tunable }; });
async function followMarks(projectId: string, live: LiveVersion[]) {
  const rows = new Map((await settingRows(projectId)).map(r => [low(r.name), r])); if (!rows.size) return;
  const slim = await slimReads(live);
  for (const v of live) { const was = slim.get(v.id)?.values || []; const values = followed(was, rows); if (values.every((x, i) => x === was[i])) continue;
    const full = await prisma.ruleVersion.findUnique({ where: { id: v.id }, select: { reads: true } });
    await prisma.ruleVersion.updateMany({ where: { id: v.id, readsAt: v.readsAt }, data: { reads: { ...(full!.reads as any), values }, readsAt: later(v.readsAt) } as any }); }
}
/** An approver approved these rules (each on its own, or all of them with a rollback): what they read now is approved with them, also when the
 *  rule itself did not change and no version was made. */
export async function readAgain(ruleIds: string | string[]): Promise<void> {
  const from = new Map<string, ReturnType<typeof liveRows>>();
  for (const r of await prisma.rule.findMany({ where: { id: { in: [ruleIds].flat() } }, select: { id: true, projectId: true, type: true } })) {
    const v = await liveVersionOf(r.id); if (!v || !(await required(r.projectId))) continue; if (!from.has(r.projectId)) from.set(r.projectId, liveRows(r.projectId));
    const reads: Reads = { ...(await readNow(r.projectId, [{ type: String(r.type), definition: v.definition }], from.get(r.projectId))), at: new Date().toISOString() };
    await prisma.ruleVersion.update({ where: { id: v.id }, data: { reads, readsAt: later(v.readsAt) } as any });
  }
}

const asContent = (c: Catalogue): ProductContent => ({ name: '', product: null, shape: 'questions', stages: null, settings: {}, items: [], reasons: c.reasons, lists: c.lists, values: c.values });
const every: Own = () => true;
/** What an approval of this rule takes along: how the reasons, words, lists and settings it reads changed since it was last approved, in plain
 *  sentences, and a checksum of all it reads. null: the project works without approval. */
export async function readsOfRequest(ruleId: string): Promise<{ changes: string[]; mark: string } | null> {
  const r = await prisma.rule.findUnique({ where: { id: ruleId }, select: { id: true, projectId: true, type: true, definition: true } }); if (!r || !(await required(r.projectId))) return null;
  const def = { type: String(r.type), definition: r.definition }; const from = liveRows(r.projectId); const [now, v] = await Promise.all([readNow(r.projectId, [def], from), liveVersionOf(ruleId)]);
  const mark = createHash('sha1').update(text(checksOf(asContent(now), every))).digest('hex'); if (!v) return { changes: [], mark };
  const was: Catalogue = v.readsAt ? v.reads : await firstReads(r.projectId, { ...def, ruleId, version: v.version, definition: v.definition, at: '' }, from);
  // what the rule does not read any more is no change; what it still names and is gone, is
  const use = useOf([def], false); const read = settingsIn(use.text, was.values.map(x => low(x.name)));
  const before: Catalogue = { reasons: was.reasons.filter(x => use.all || now.reasons.some(y => y.code === x.code) || names(use.text, x.code)),
    lists: { sets: was.lists.sets, words: was.lists.words.filter(w => now.lists.words.some(x => x.term === w.term) || names(use.text, w.path) || names(use.text, w.term)) },
    values: was.values.filter(x => read.has(low(x.name)) || now.values.some(y => low(y.name) === low(x.name))) };
  return { changes: sentences(asContent(before), asContent(now), [], every), mark };
}
/** The approver saw what the rule read when the approval was asked for: anything else is a new request. */
export async function assertReadsAsAsked(ruleId: string, name: string, snapshot: any): Promise<void> {
  const now = snapshot?.readsMark ? await readsOfRequest(ruleId) : null;
  if (now && now.mark !== snapshot.readsMark) throw new AppError('CHANGED_SINCE_REQUEST', `The lists, reasons or settings that ${name} reads changed after this approval was asked for: withdraw the request and submit it again`, 409);
}

/** What these definitions (of a challenger) read and the approved content of the product does not hold: only that, with sentences for the approver. null = nothing. */
export async function readsBeyond(projectId: string, p: ProductContent, defs: { type: string; definition: any }[]): Promise<{ reads: Catalogue; changes: string[] } | null> {
  const all = filled(p, await readNow(projectId, defs), { own: (_setting, column) => column === p.product });
  const sets = Object.fromEntries(Object.entries(all.lists.sets).flatMap(([id, s]): [string, List][] => { const x = p.lists.sets[id]; if (!x) return [[id, s]];
    const groups = Object.fromEntries(Object.entries(s.groups).filter(([g]) => !(g in x.groups))); return Object.keys(groups).length ? [[id, { ...x, rows: [], groups }]] : []; }));
  const reads: Catalogue = { reasons: all.reasons.filter(r => !p.reasons.some(x => x.code === r.code)), values: all.values.filter(v => !p.values.some(x => low(x.name) === low(v.name) && same(x, v))),
    lists: { sets, words: all.lists.words.filter(w => w.set && w.set in sets || !p.lists.words.some(x => x.term === w.term && x.set === w.set)) } };
  if (!reads.reasons.length && !reads.values.length && !reads.lists.words.length && !Object.keys(sets).length) return null;
  return { reads, changes: sentences(p, { ...p, ...all }, [], every) };
}
/** The plan with content that was approved together with a challenger; what the product holds itself stays. */
export const bringing = (plan: ServedPlan, reads?: Catalogue | null): ServedPlan => (plan.product && reads ? { ...plan, product: { ...plan.product, ...filled(plan.product, reads) } } : plan);

// kept content only changes together with readsAt, which every call reads with its version: remembered under both
const keptReads = new Map<string, Promise<Reads>>();
function readsOf(rule: any): Promise<Reads> {
  const { id, at, kept, reads: given }: Version = rule.approval; if (given) return Promise.resolve(given);
  if (!kept) return firstReads(rule.projectId, { ruleId: rule.id, version: rule.version, type: String(rule.type), definition: rule.definition, at }).then(reads => keepOne(id, reads).then(x => x.reads, () => reads));
  const key = `${id}@${+new Date(kept)}`; let v = keptReads.get(key); if (v) return v;
  v = prisma.ruleVersion.findUniqueOrThrow({ where: { id }, select: { reads: true } }).then(x => x.reads as any); if (keptReads.size >= 200) keptReads.clear();
  keptReads.set(key, v); v.catch(() => keptReads.delete(key)); return v;
}
/** What was approved with this version of a rule. */
export const readsWith = async (b: { id: string; projectId: string; type: string }, v: any): Promise<Catalogue> => (v.readsAt && v.reads ? v.reads as Reads : readsOf({ id: b.id, projectId: b.projectId, type: b.type, version: v.version, definition: v.definition, approval: versionTag(v) }));
/** What the approval of these rules, as they were sent, would keep with each of them: the version it would make, for a run before that. */
export async function readsAsSent(rules: { id: string; projectId: string; type: string; content: any }[]): Promise<Map<string, { id: string; readsAt: Date; reads: Reads }>> {
  const from = new Map<string, ReturnType<typeof liveRows>>(), now = new Date(); return new Map(await Promise.all(rules.map(async r => { if (!from.has(r.projectId)) from.set(r.projectId, liveRows(r.projectId));
    return [r.id, { id: `sent:${r.id}`, readsAt: now, reads: { ...(await readNow(r.projectId, [{ type: r.type, definition: r.content }], from.get(r.projectId))), at: now.toISOString() } }] as const; })));
}
/** The live rows as such a content; the values of its lists, which can be thousands, are left out (the marks of a result read them where they count). */
export async function liveContent(projectId: string): Promise<Catalogue> {
  const [reasons, terms, sets, values] = await liveRows(projectId) as any[][]; const has = new Set(sets.map(s => s.id));
  return { reasons, values: values.map(v => ({ name: v.name, values: v.values || {}, tunable: !!v.tunable })), lists: { words: terms.map(w => ({ term: String(w.term || ''), path: String(w.path || ''), type: low(w.type), aggregate: w.aggregate ?? null, set: has.has(w.valueSetId) ? w.valueSetId : null })),
    sets: Object.fromEntries(sets.map(s => [s.id, { name: s.name, groups: s.groups || {}, columns: s.columns || [] } as any])) } };
}
/** What a called rule reads while a product answers with this content (calledWith): the content, and what was approved with the version of the rule where the content lacks
 *  it. The content itself comes back where it lacks nothing, and one object for all rules that bring the same: what is worked out for one of them holds for all. */
export function calledContent(p: Catalogue): (reads: Catalogue) => Catalogue {
  const codes = new Set(p.reasons.map(r => r.code)), key = (w: { term: string; path: string }) => `${w.term}\n${w.path}`, words = new Set(p.lists.words.map(key)), listed = new Map(p.lists.words.map(w => [w.path, !!w.set] as const)); for (const w of p.lists.words) if (!w.set) listed.set(w.path, false);
  const values = new Map(p.values.map(v => [low(v.name), v])), empty = (v: any) => v === undefined || v === null || v === '', made = new Map<string, Catalogue>();
  return reads => {
    const more = [reads.reasons.filter(r => !codes.has(r.code)), reads.lists.words.filter(w => !words.has(key(w)) || (w.set && listed.get(w.path) === false)), Object.entries(reads.lists.sets).flatMap(([id, s]) => { const x = p.lists.sets[id]; return x ? Object.entries(s.groups).filter(([g]) => !(g in x.groups)).map(g => [id, g]) : []; }),
      reads.values.filter(v => { const x = values.get(low(v.name)); return !x || (!x.tunable && !v.tunable && Object.entries(v.values).some(([c, y]) => !empty(y) && empty(x.values[c]))); })];
    if (!more.some(l => l.length)) return p; const k = text([more, more[1].length ? reads.lists.sets : null]); let c = made.get(k); if (!c) made.set(k, c = filled(p, reads, { called: true })); return c;
  };
}
type Called = Catalogue & { base: any; paths: string[]; brings: Reason[] };
const built = new WeakMap<object, Map<string, Promise<Called>>>();
/** What a rule reads that is called while a product answers. Of the product's own project its approved copy counts, and what was approved with the
 *  version of the rule fills in what the copy lacks; a rule of another project reads only what was approved with it. null = no such call. */
export async function calledWith(rule: any): Promise<Called | null> {
  const x = running.getStore(); const v: Version | undefined = rule?.approval; if (!x?.product || !v) return null;
  const p = x.product; let m = built.get(p); if (!m) built.set(p, m = new Map());
  const key = `${v.id}@${v.kept ? +new Date(v.kept) : ''}`; let c = m.get(key);
  if (!c) { c = readsOf(rule).then(r => { const mine = x.projectId === rule.projectId; const got: Catalogue = mine ? filled(p, r, { called: true }) : { reasons: r.reasons, lists: r.lists, values: r.values };
    const { base, words } = catalogueOf(got as any); return { ...got, base, paths: words, brings: mine ? r.reasons.filter(y => !p.reasons.some(z => z.code === y.code)) : [] }; }); m.set(key, c); c.catch(() => m!.delete(key)); }
  const out = await c; for (const r of out.brings) x.brought?.set(r.code, r); return out;
}
/** A reason the product's copy does not hold, as approved with the rule that was called in this run. */
export const broughtReason = (code: string): Reason | undefined => running.getStore()?.brought?.get(code);

/** The words the rules a flow or a script calls may name, beyond the copy: as approved with those rules, the last approval first. Their reasons
 *  come with the rule that is called (broughtReason). null = every step tells what it uses, and calls nothing. */
type Beside = { words: { path: string; type: string }[] };
export const callsOthers = (rules: { type: any }[], flows: any[]) => useOf(rules.map(r => ({ type: r.type, definition: null })), flows.length > 0).all;
export async function besideCopy(projectId: string): Promise<Beside> {
  const got = await slimReads(await keepReads(projectId, true)); const words = new Map<string, { path: string; type: string }>();
  for (const x of [...got.values()].sort((a, b) => b.at.localeCompare(a.at))) for (const w of x.words) if (!words.has(w.path)) words.set(w.path, w);
  return { words: [...words.values()] };
}
/** The reason catalogue with the words and lists of the project, as execute.service.ts › reasonCatalogue gives it, and the word paths: of the
 *  product, and (called) those the rules it calls read. */
export function catalogueOf(p: ProductContent, beside?: Beside | null): { base: any; words: string[]; called?: string[] } {
  const project = { strict: true, aggs: {} as Record<string, any>, sets: {} as Record<string, any>, words: p.lists.words.map(w => ({ term: w.term, path: w.path })), types: Object.fromEntries(p.lists.words.map(w => [w.path, String(w.type || '').toLowerCase()])) };
  for (const w of p.lists.words) { if (w.aggregate) project.aggs[w.path] = w.aggregate; const s = w.set && p.lists.sets[w.set]; if (s) project.sets[w.path] = s; }
  const pathsOf = (ws: { path: string; type: string }[]) => Object.assign(ws.map(w => w.path), { project, types: Object.fromEntries(ws.map(w => [w.path, w.type])) });
  return { base: Object.assign(p.reasons.map(r => ({ ...r })), { project }), words: pathsOf(p.lists.words), ...(beside && { called: pathsOf([...p.lists.words, ...beside.words.filter(w => !p.lists.words.some(x => x.path === w.path))]) }) };
}

/** The settings-table rows a run reads: the approved ones. A live setting (tunable) has its own approval, so its value is the live one. */
export async function settingRows(projectId: string, p?: Pick<ProductContent, 'values'> | null): Promise<{ name: string; values: any }[]> {
  if (p && !p.values.some(v => v.tunable)) return p.values;
  const rows: any[] = await prisma.productSetting.findMany({ where: { projectId, deletedAt: null }, select: { name: true, values: true, tunable: true } });
  if (!p) return rows;
  const live = new Map(rows.map(r => [low(r.name), r]));
  return p.values.map(v => (v.tunable ? live.get(low(v.name)) : v)).filter(Boolean);
}

// what a rule reached from a step (a flow, a script) reads: the same copy as the product that is answering
type Running = { projectId: string; product?: ServedProduct; base: any; words?: string[]; brought?: Map<string, Reason> };
const running = new AsyncLocalStorage<Running>();
export const answering = <T>(x: Running, fn: () => T): T => running.run({ ...x, brought: new Map() }, fn);
const here = (projectId: string) => { const x = running.getStore(); return x?.product && x.projectId === projectId ? x : null; };
export const approvedHere = (projectId: string): ServedProduct | null => here(projectId)?.product ?? null;
export const approvedCatalogue = (projectId: string): any | null => here(projectId)?.base ?? null;
export const approvedWords = (projectId: string): string[] | null => here(projectId)?.words ?? null;

// ---------------------------------------------------------------- before and after an edit
/** Call it before anything a live product holds is edited (one product, or every product of the project for a reason, a word, a list
 *  or a setting): what callers get now is kept, so the edit waits for approval. */
export async function keepLive(projectId: string, topicId?: string): Promise<void> {
  const on = await required(projectId); const topics = await prisma.topic.findMany({ where: { projectId, deletedAt: null, ...(topicId && { id: topicId }) } });
  // what the approved rules read, for the products that call them. Without approval every edit is live: nothing old may come back later
  if (!topicId) { if (on) await followMarks(projectId, await keepReads(projectId)); else await prisma.ruleVersion.updateMany({ where: { ruleId: { in: (await prisma.rule.findMany({ where: { projectId }, select: { id: true } })).map(r => r.id) }, readsAt: { not: null } }, data: { readsAt: null } }); }
  const rows = on && topics.length ? await settingRows(projectId) : [];
  for (const t of topics) if (on) await keepRow(t, { rows }); else if (keptOf(t)) await dropCopy(t);
}
/** One product: the row with its copy of what callers get now. look: it is only shown, so a copy that cannot be written is worked out and not kept. */
async function keepRow(t: any, o: { rows?: any[]; look?: boolean } = {}): Promise<any> {
  // an error of the product itself (nothing published, a release that lacks a rule): callers get no answer, so there is nothing to keep
  // (somebody else writing the copy at this moment is none of those: an edit waits for it)
  const plan = async () => { try { return await planOrNull(t); } catch (e) { if (e instanceof AppError && (o.look || e.code !== 'CONFLICT')) return null; throw e; } };
  let p = await plan();
  if (!p && !keptOf(t)) {
    const { servingPin } = await import('./units.js'); const unit = `product:${label(t)}`;
    for (const e of await prisma.environment.findMany({ where: { projectId: t.projectId } })) if (!p && (e.releaseId || (e.overrides as any)?.units?.[unit]?.releaseId)) p = await servingPin.run({ environment: e.name }, plan);
  }
  const c = p?.product;
  if (c?.unsaved && !o.look) throw new AppError('NOT_KEPT', `The approved content of ${label(t)} could not be kept, so nothing was changed: try again`, 409);
  const row = c?.unsaved ? { ...t, approved: c.whole ?? c } : c && c.rev !== (t.approvedVersion ?? 0) ? await rowOf(t.id) : t;
  const kept = keptOf(row); if (!kept?.values.length) return row;
  const live = new Map((o.rows ?? await settingRows(t.projectId) as any[]).map((r: any) => [low(r.name), r]));
  const now = (k: Kept) => followed(k.values, live);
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
  const pinned = [...envs.flatMap(e => Object.values<any>((e.overrides as any)?.units || {})).flatMap(u => [u, u?.canary]), ...ops].map(x => x?.releaseId).filter(Boolean) as string[];
  for (const r of pinned.length ? await prisma.release.findMany({ where: { projectId, id: { in: [...new Set(pinned)] } }, select: { name: true, manifest: true } }) : []) {
    const c = (r.manifest as any)?.content; const x = (c?.topics || []).some((t: any) => topics.some(y => y.id === t.id)) && [...(c.rules || []), ...(c.flows || [])].find((i: any) => i.id === id);
    if (x) throw new AppError('IN_USE', `Release ${r.name} is live and holds "${x.name || x.key}": put a release without it live first, then delete it`, 409); }
  const { assertNotCalled, inTrash } = await import('./live-use.js');
  for (const t of await inTrash([projectId])) { const x = keptOf(t)?.items.find(i => i.id === id);
    if (x) throw new AppError('IN_USE', `${label(keptOf(t)!)} is in Deleted items and needs "${x.name}" to answer again: bring the product back and have it approved without it, then delete it`, 409); }
  // called by name from a step, a script or a flow, also in another project
  await assertNotCalled(projectId, (await prisma.flow.findUnique({ where: { id }, select: { id: true } })) ? 'flow' : 'rule', id, 'delete');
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
const FIELD: Record<string, string> = { decisionDate: 'Decision date', decisionDateField: 'Decision date from', outputs: 'Data the answer goes into', noReason: 'Answer when no reason fires', outcomes: 'Outcomes' };
/** What approving would change for callers, in plain sentences. */
function sentences(a: ProductContent, b: ProductContent, others: Other[], own: Own): string[] {
  const out: string[] = []; const nameOf = (id: string) => (b.items.find(x => x.id === id) || a.items.find(x => x.id === id))?.name ?? id;
  const also = (uses: (k: Brief) => boolean) => { const l = others.filter(o => o.kept && uses(o.kept)).map(o => o.label); return l.length ? ` (also used by ${l.join(', ')}, approved there on ${l.length > 1 ? 'their' : 'its'} own)` : ''; };
  const fields = (x: any, y: any, keys: string[]) => keys.filter(k => !same(x?.[k], y?.[k])).map(k => `${k} ${say(x?.[k])} → ${say(y?.[k])}`).join(', ');
  if (a.product !== b.product) out.push(`Product: ${say(a.product)} → ${say(b.product)}`); else if (!a.product && a.name !== b.name) out.push(`Name: ${a.name} → ${b.name}`);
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
  for (const [term, x, y] of pair(a.lists.words, b.lists.words, w => w.term)) out.push(`Data field ${term}${!x ? ' added' : !y ? ' removed' : `: ${[fields(x, y, ['path', 'type']), !same(x.aggregate, y.aggregate) && 'how it is worked out changed', x.set !== y.set && `list ${say(list(a, x))} → ${say(list(b, y))}`].filter(Boolean).join(', ')}`}${also(k => k.words.has(term))}`);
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
  const first: any = typeof topic === 'string' ? await rowOf(topic) : topic; if (!first) throw new NotFoundError('Product');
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

/** For the answer of a save: the live products with changes nobody approved yet, whether this save made them or an earlier one. null = none. */
export async function keptNote(projectId: string): Promise<string | null> {
  if (!(await required(projectId))) return null; const named: string[] = [];
  // the save is done: a sentence that cannot be worked out never makes it look failed
  try { for (const t of await prisma.topic.findMany({ where: { projectId, deletedAt: null } })) { const c = await compare(t, true); if (c.kept && c.changes!.length) named.push(label(c.kept)); } } catch { return null; }
  return named.length ? `Saved. Callers of ${named.join(', ')} keep the approved content until ${named.length > 1 ? 'their' : 'its'} changes are approved` : null;
}

/** What a script or a step graph calls by name. A script that works a name out may mean any text in it. */
function calledNames(b: { type: string; definition: any }): { kind: 'rule' | 'flow'; ref: string }[] {
  const d: any = b.definition; const of = (kind: 'rule' | 'flow', refs: any[]) => [...new Set(refs.filter(x => x && typeof x === 'string'))].map(ref => ({ kind, ref: ref as string }));
  if (d?.source !== undefined) { const code = String(d.source); const plain = [...code.matchAll(/\bsolve\s*\(\s*(["'`])([\w\-/]+)\1/g)].map(m => m[2]); const uses = (code.match(/\bsolve\b/g) || []).length;
    return of('rule', uses > plain.length ? [...code.matchAll(/["'`]([\w\-/]+)["'`]/g)].map(m => m[1]) : plain); }
  const steps = ((d?.graph || d)?.nodes || []).map((n: any) => n?.data || {});
  return [...of('rule', steps.flatMap((x: any) => [x.rule, x.ruleSlug, x.slug, ...(Array.isArray(x.rules) ? x.rules : [])])), ...of('flow', steps.flatMap((x: any) => [x.flow, x.flowSlug]))];
}
/**
 * The groups and counted words that conditions of a product name and no list or word holds, one plain sentence each: of its working rules, and of the
 * approved rules they call. Once approved, a call that gets to such a condition stops; without approval the condition never matches.
 */
export async function namesNotHeld(projectId: string, topicId: string): Promise<string[]> {
  const row = await prisma.topic.findFirst({ where: { id: topicId, projectId, deletedAt: null }, select: { shape: true, stages: true } }); if (!row) return [];
  const { resolveRef } = await import('./scope.js'); const { namesMissing } = await import('../services/table-eval.js');
  const where = { topicId, projectId, status: { not: 'ARCHIVED' as any } }; const runs = runnable(row);
  type Body = { id: string; name: string; type: string; projectId: string; definition: any; reads?: Catalogue };
  const [rules, flows] = await Promise.all([prisma.rule.findMany({ where, select: { id: true, name: true, type: true, projectId: true, definition: true } }), prisma.flow.findMany({ where, select: { id: true, name: true, projectId: true, graph: true } })]);
  const queue: Body[] = [...rules.filter(r => runs(r.id)).map(r => ({ ...r, type: String(r.type) })), ...flows.map(f => ({ id: f.id, name: f.name, projectId: f.projectId, type: 'FLOW', definition: f.graph }))];
  const seen = new Set(queue.map(b => b.id)), out = new Set<string>(), bases = new Map<string, Promise<any>>();
  // the groups are enough: the values of the lists can be thousands
  const held = (pid: string) => { let b = bases.get(pid); if (!b) bases.set(pid, b = liveRows(pid).then(([, terms, sets]) => ({ project: { aggs: Object.fromEntries(terms.filter(w => w.aggregate).map(w => [w.path, w.aggregate])), sets: Object.fromEntries(terms.flatMap(w => { const s = sets.find(x => x.id === w.valueSetId); return s ? [[w.path, { groups: s.groups || {} }]] : []; })) } }))); return b; };
  for (let b = queue.shift(); b; b = queue.shift()) {
    if ((b.type === 'DECISION_TABLE' || b.type === 'FORMULA') && /GROUP:|@/i.test(JSON.stringify(b.definition ?? null))) {
      const m = namesMissing(b.definition, await held(b.projectId)); const kept = b.reads && namesMissing(b.definition, catalogueOf(asContent(b.reads)).base);
      for (const g of m.groups) if (!kept || kept.groups.includes(g)) out.add(`"${b.name}" uses the group "${g}", which is in none of the lists`);
      for (const w of m.words) if (!kept || kept.words.includes(w)) out.add(`"${b.name}" counts with the data field "${w}", which does not exist`);
    }
    if (TELLS.has(b.type)) continue;
    for (const { kind, ref } of calledNames(b)) {
      const x: any = await resolveRef<any>(kind, b.projectId, ref).catch(() => null); if (!x || seen.has(x.id)) continue; seen.add(x.id);
      const v: any = kind === 'rule' ? await liveVersionOf(x.id) : await prisma.flowVersion.findFirst({ where: { flowId: x.id, status: 'PUBLISHED' }, orderBy: { version: 'desc' } });
      queue.push({ id: x.id, name: x.name, projectId: x.projectId, type: kind === 'rule' ? String(x.type) : 'FLOW', definition: (kind === 'rule' ? v?.definition : v?.graph) ?? x.definition ?? x.graph, ...(v?.readsAt && { reads: v.reads }) });
    }
  }
  return [...out];
}

/** What a review request of a product holds: both sides for the difference, and the checksums the approval is held to. look: only to show it, so it does not fail when the copy cannot be written. */
export async function snapshotOfProduct(topicId: string, look = false): Promise<any> {
  const { row, kept, working, own, changes = [], checks } = await compare(topicId, look);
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

/** A row of the reasons, words or lists as a save is about to leave it: found by its id, else by its code or name. null = removed. */
export type Edit = { id?: string; now: Record<string, any> | null };
const edited = (rows: any[], edits: Edit[] = [], key: string) => edits.reduce((out, e) => {
  const i = out.findIndex(r => (e.id ? r.id === e.id : r[key] === e.now?.[key]));
  return e.now === null ? out.filter((_, k) => k !== i) : i < 0 ? [...out, e.now] : out.map((r, k) => (k === i ? { ...r, ...e.now } : r));
}, rows);
/** The products that wait for approval and have to be sent again once these edits are saved: the request no longer holds what the product reads.
 *  Worked out as the approval itself checks it (asAsked); nothing is written, and nobody is stopped from saving. */
export async function sentAgainAfter(projectId: string, edits: { reasons?: Edit[]; words?: Edit[]; lists?: Edit[] }): Promise<{ id: string; name: string }[]> {
  const asked = await prisma.reviewRequest.findMany({ where: { projectId, targetType: 'topic', status: 'PENDING' }, orderBy: { createdAt: 'desc' }, select: { targetId: true, snapshot: true } });
  if (!asked.length) return [];
  const [reasons, words, lists, values] = await liveRows(projectId); const out: { id: string; name: string }[] = [];
  const from = Promise.resolve([edited(reasons, edits.reasons, 'code'), edited(words, edits.words, 'term'), edited(lists, edits.lists, 'name'), values]) as ReturnType<typeof liveRows>;
  for (const [i, q] of asked.entries()) {
    const t = asked.findIndex(x => x.targetId === q.targetId) === i ? await rowOf(q.targetId) : null; if (!t) continue;
    const again = async () => { const c = await compare(t, true); if (!c.kept) return false;
      const checks = checksOf(await workingOf(c.row, keptOf(c.row)!, false, from), c.own!); return text(checks) !== text(c.checks) && !asAsked({ kept: c.kept, checks, own: c.own! }, q.snapshot); };
    if (await again().catch(() => true)) out.push({ id: t.id, name: t.name });                       // a product that cannot be worked out is named: better once too often than never
  }
  return out;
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
  const { row, kept, working, others } = c; const own = ownColumn(working, others); const gateway = await import('./gateway-flow.js');
  await gateway.noteAddress(row.id);                                          // callers go on using the address of the name before
  // the column of another live product stays as it was approved there
  const values = working.values.map(v => { const was = kept.values.find(x => low(x.name) === low(v.name)); if (!was || v.tunable) return v;
    const cols = [...new Set([...Object.keys(v.values), ...Object.keys(was.values)])]; return { ...v, values: Object.fromEntries(cols.map(p => [p, (own(v.name, p) ? v : was).values[p]]).filter(([, x]) => x !== undefined)) }; });
  const next: Kept = { ...working, ...(await sorted(row, working.items)), values, version: kept.version + 1, at: new Date().toISOString(), by, ...(reviewId && { reviewId }), seen: kept.seen, ...(kept.before && { before: kept.before }) };
  if (!(await save(row, next))) throw new AppError('CHANGED_SINCE_REQUEST', `${label(row)} changed while it was being approved: try again`, 409);
  await shareColumn(working.product, values, others);
  gateway.invalidateGateway();                     // an approved name is an address of the gateway at once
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
