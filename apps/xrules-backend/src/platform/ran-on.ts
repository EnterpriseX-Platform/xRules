// What decides the result of a test case, as marks that are kept with the result: each rule and flow that runs with what it reads (the
// settings, lists, words and reasons it names), and the product with the order of its steps and its settings. A mark is another one when
// one of them changed, so a result from before a change is not taken for one of the change; what a run does not read is in no mark.
// Everything is read once for a run of many cases, or for a count of them.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { stable } from '../services/live-version.js';
import { decisionDateIn, toDate, usesGroupsOrReasons } from '../services/table-eval.js';
import { inForce, spanOf } from '../services/effective.js';
import { bodyKey, draftRuns, graphOf, itemRuns, uncommented, type Body } from './live-use.js';
import { dayIn, zoneOf } from './decision-day.js';
import type { Catalogue as Content } from './product-live.js';
import { fillSettings, OF_THIS, valueFor } from './product-settings.js';
import { onlyParts, partKey, readsDay, settingsNamed, type Kept, type Parts } from './case-parts.js';
import { raisesNamedOnly } from './raised.js';
import { makes, topicSettings } from './topic-run.js';
import { enforcedMark } from './limits-run.js';
import { limitsFor } from './limits.js';
import { resolveRef } from './scope.js';

export type Marks = Record<string, string>;
/** marks: for a case with this input. asks: the input matters (it may name the product whose settings are read, or its own day). parts: the same, part by part (case-parts.ts). */
export type RanOn = { bodies: Body[]; asks: boolean; marks: (input: any) => Promise<Marks>; parts: (input: any) => Promise<Kept> };
export const markOf = (v: any) => crypto.createHash('sha1').update(JSON.stringify(stable(v))).digest('hex').slice(0, 16);
/** A flow that is called runs its published copy, one that is tested its working copy: two marks. */
export const keyOf = (b: Body) => (b.called ? `${b.id}|called` : b.id);
export const productKey = (topicId: string) => `topic:${topicId}`;

// ---------------------------------------------------------------- the names in a definition
const SAID = new Set(['note', 'notes', 'label', 'description', 'comment']);     // for people: no run reads them
const joins = (a: string | undefined, b: string) => !!a && /\w/.test(a) && /\w/.test(b);
/** What a text can be found by: its words, and the signs of other alphabets two by two. */
function pieces(t: string, put: (piece: string, at: number) => void) {
  for (const m of t.matchAll(/\w+/g)) put(m[0], m.index!);
  if (/[^\x00-\x7f]{2}/.test(t)) for (let i = 0; i + 1 < t.length; i++) if (t.charCodeAt(i) > 127 && t.charCodeAt(i + 1) > 127) put(t.slice(i, i + 2), i);
}
type Name = { n: string; by: [string, number][] };
const nameOf = (v: any): Name => { const n = String(v ?? '').trim(), by: Name['by'] = []; pieces(n, (p, at) => by.push([p, at])); return { n, by }; };
/** Texts in which many names are looked up: every piece is noted once with its places, so a name costs a look at the rarest of its pieces. */
class Texts {
  private t: string; private at = new Map<string, number[]>(); readonly groups: boolean;
  constructor(lines: Iterable<string>) { this.t = [...lines].join('\n'); this.groups = /GROUP:/i.test(this.t); pieces(this.t, (p, i) => { const l = this.at.get(p); if (l) l.push(i); else this.at.set(p, [i]); }); }
  /** Does it hold this name, as a word of its own: R1 is not named by R10. */
  names({ n, by }: Name): boolean {
    if (!n) return false; let least: number[] | undefined, off = 0; for (const [p, o] of by) { const l = this.at.get(p); if (!l) return false; if (!least || l.length < least.length) { least = l; off = o; } }
    const fits = (i: number) => i >= 0 && this.t.startsWith(n, i) && !joins(this.t[i - 1], n[0]) && !joins(this.t[i + n.length], n[n.length - 1]); if (least) return least.some(i => fits(i - off));
    for (let i = this.t.indexOf(n); i >= 0; i = this.t.indexOf(n, i + 1)) if (fits(i)) return true; return false;
  }
  private any?: Texts; get anyCase() { return (this.any ??= new Texts([this.t.toLowerCase()])); }
  private hits = new Map<Word[], [Set<Word>, Set<Word>]>();
  /** The data fields it names by their term, in capitals or not, and by their path. */
  fields(words: Word[]) { let h = this.hits.get(words); if (!h) this.hits.set(words, h = [new Set(words.filter(w => this.anyCase.names(w.byTerm))), new Set(words.filter(w => this.names(w.byPath)))]); return h; }
}

/** The texts of a definition, each once, and those in which a setting stands (cells; aside: in a note, which is filled in as well but not read). */
function textsOf(b: Body) {
  const all = new Set<string>(), notes = new Set<string>(); const go = (x: any, to: Set<string>): void => { if (Array.isArray(x)) for (const y of x) go(y, to); else if (x && typeof x === 'object') for (const k of Object.keys(x)) { const at = SAID.has(k) ? notes : to; at.add(k); go(x[k], at); } else if (x !== null && x !== undefined) to.add(String(x)); };
  if (b.type === 'SCRIPT') { all.add(String(b.content?.source ?? '')); const { source: _read, ...rest } = b.content ?? {}; go(rest, notes); } else go(b.content, all);
  const has = (l: Set<string>) => [...l].filter(x => /of this product/i.test(x) && x.toLowerCase().includes(OF_THIS)); const cells = has(all), aside = has(notes); const reads = [...cells, ...aside].some(x => x.includes(OF_THIS));
  if (reads) for (const c of cells) all.delete(c); return { texts: all, cells: reads ? cells : [], aside: reads ? aside : [], reads };
}
const read = (b: Body, lines: Iterable<string>) => (b.type === 'SCRIPT' ? [...lines].map(uncommented) : lines);

// ---------------------------------------------------------------- the lists of a project
type Word = { term: string; path: string; type: string; aggregate: any; valueSetId: string | null; byTerm: Name; byPath: Name; counts?: Texts };
const mark = (v: any) => JSON.stringify(stable(v));
type Rows = { reasons: { code: string; text: any; outcome: any; result: any; priority: any }[]; words: { term: any; path: string; type: any; aggregate: any; valueSetId: string | null }[]; sets: { id: string; groups: any; rows?: any[] }[]; settings: { name: string; values: any }[] };
async function rowsNow(projectId: string): Promise<Rows> {
  const where = { projectId, deletedAt: null };
  const [reasons, words, sets, settings] = await Promise.all([
    prisma.reasonCode.findMany({ where, select: { code: true, text: true, outcome: true, result: true, priority: true } }), prisma.vocabularyTerm.findMany({ where, select: { term: true, path: true, type: true, aggregate: true, valueSetId: true } }),
    prisma.valueSet.findMany({ where, select: { id: true, groups: true } }), prisma.productSetting.findMany({ where, select: { name: true, values: true } })]);
  return { reasons, words, sets, settings } as Rows;
}
/** The same of an approved copy, which a product answers with. A live setting has an approval of its own, so its value is the one of now. */
async function rowsKept(projectId: string, { reasons, lists, values }: Content): Promise<Rows> {
  const now = values.some(v => v.tunable) ? new Map((await prisma.productSetting.findMany({ where: { projectId, deletedAt: null }, select: { name: true, values: true } })).map(s => [s.name.trim().toLowerCase(), s.values])) : null;
  return { reasons: reasons.map(({ code, text, outcome, result, priority }) => ({ code, text, outcome, result: result ?? null, priority })), words: lists.words.map(w => ({ term: w.term, path: w.path, type: w.type, aggregate: w.aggregate ?? null, valueSetId: w.set ?? null })),
    sets: Object.entries(lists.sets).map(([id, s]) => ({ id, groups: s.groups, rows: s.rows })), settings: values.map(v => ({ name: v.name, values: v.tunable ? now!.get(v.name.trim().toLowerCase()) ?? null : v.values })) };
}
async function catalogue(projectId: string, kept?: Content) {
  const { reasons, words, sets, settings } = await (kept ? rowsKept(projectId, kept) : rowsNow(projectId));
  const rows = new Map<string, Promise<string>>();   // the values can be thousands: only those of the lists that are read, once
  const rowsOf = (id: string) => { let v = rows.get(id); if (!v) rows.set(id, v = Promise.resolve(sets.find(s => s.id === id)?.rows ?? prisma.valueSet.findUnique({ where: { id }, select: { rows: true } }).then(s => (s?.rows as any[]) || [])).then(l => markOf(l.map(r => [r?.code, r?.extra ?? null])))); return v; };
  // which part a mark belongs to, and the mark of that part where it is not the text itself; what the names of the project stand for
  const parts = new Map<string, [key: string, mark?: string]>(), names = once((_: null) => markOf([words.map(w => mark([w.term, w.path, w.valueSetId])).sort(), reasons.map(r => r.code).sort(), settings.map(s => s.name).sort(), sets.map(s => mark([s.id, Object.keys((s.groups as any) || {}).sort()])).sort()]));
  for (const r of reasons) parts.set(mark(r), [partKey('reason', projectId, r.code)]);
  return { projectId, parts, names, reasons: reasons.map(r => ({ code: r.code, text: r.text, by: nameOf(r.code), mark: mark(r) })), all: `all ${markOf(reasons.map(mark).sort())}`,
    words: words.map((w): Word => ({ ...(w as any), type: String(w.type ?? '').trim().toLowerCase(), byTerm: nameOf(String(w.term ?? '').toLowerCase()), byPath: nameOf(w.path), ...(w.aggregate && { counts: new Texts(textsOf({ content: w.aggregate } as Body).texts) }) })), sets, rowsOf,
    groups: sets.filter(s => words.some(w => w.valueSetId === s.id)).flatMap(s => Object.entries<any>((s.groups as any) || {}).map(([g, values]) => { const m = mark(['group', g, markOf((values || []).map(String).sort())]); parts.set(m, [partKey('list', projectId, s.id, `group ${g}`)]); return { by: nameOf(g), mark: m }; })),
    settings: [...settings].sort((a, b) => b.name.length - a.name.length) };   // the longest name first, as a run fills them in
}
type Catalogue = Awaited<ReturnType<typeof catalogue>>;

/** The words, lists and groups that a table or a calculation reads. */
async function listsRead(lines: boolean, texts: Texts[], c: Catalogue): Promise<string[]> {
  const out: string[] = [], seen = new Set<Word>(), all = [...texts]; const put = (m: string, key: string, of?: string) => { out.push(m); c.parts.set(m, [key, of]); }, word = (w: Word, aspect: string) => partKey('word', c.projectId, w.path, `${aspect} ${lines ? 'line' : 'table'}`);
  // a counted word names other words: all of these grows until nothing is added
  for (const t of all) for (const l of t.fields(c.words)) for (const w of l) if (!seen.has(w)) { seen.add(w); if (w.counts) all.push(w.counts); }
  const totals = lines && [...seen].some(w => w.counts);   // a calculation reads the lists and groups only through its totals
  for (const w of seen) {
    if (lines) { put(mark(['word', w.path, w.type]), word(w, 'type')); if (!totals) continue; }
    const term = all.some(t => t.fields(c.words)[0].has(w)) && w.term; put(mark(['word', w.path, term, w.aggregate ?? null, ...(!lines && w.type === 'date' ? [w.type] : [])]), word(w, term ? 'name' : 'path'));
    if (w.valueSetId && c.sets.some(s => s.id === w.valueSetId)) { const rows = await c.rowsOf(w.valueSetId); put(mark(['list', w.path, rows]), partKey('list', c.projectId, w.valueSetId), rows); }
  }
  if ((!lines || totals) && all.some(t => t.groups)) for (const g of c.groups) if (all.some(t => t.names(g.by))) out.push(g.mark);
  return out.sort();
}
/** The parts these marks are of. What the names of that project stand for goes with them, also where none was read: a name nothing had before may be read now. */
const namedIn = (c: Catalogue, marks: string[]): Parts => Object.fromEntries([[partKey('names', c.projectId, ''), c.names(null)], ...marks.map(m => { const [key, of] = c.parts.get(m) ?? [partKey('reasons', c.projectId, '')]; return [key, of ?? markOf(m)]; })]);
/** Is it certain which reasons this raises? Where its reasons are written out; of a flow, a model or a script that works them out nobody knows, so all of the project count. */
function namesItsReasons(b: Body, source: () => string[]): boolean {
  const d: any = b.content; const made = () => makes({ definition: d }).every(n => n !== 'reasons' && n !== 'lines');
  switch (b.type) { case 'SCORECARD': case 'LOOKUP': return true; case 'DECISION_TABLE': return made(); case 'DECISION_TREE': return !!d?.root; case 'FORMULA': return Array.isArray(d?.lines) && made(); case 'SCRIPT': return source().every(raisesNamedOnly); default: return false; }
}

// ---------------------------------------------------------------- the models and offers that answer for it
/** What a rule or a step asks a model or an offer set for: the version of the model that answers now (another one can go live at any time), and the offers. */
export const answersFor = async (b: Body): Promise<string[]> => (await answering(b)).map(x => x.mark);
/** The same with the id of the model or offer set each mark is of; the name, where nothing has it. */
async function answering(b: Body): Promise<{ id: string; mark: string }[]> {
  const d: any = b.content, graph = graphOf(b), out: { id: string; mark: string }[] = []; const own = { workspace: { projects: { some: { id: b.projectId } } } };
  const kindOf = (n: any) => String(n?.type || n?.data?.kind || '').toLowerCase(); const offers = b.type === 'NEXT_BEST_OFFER' ? [d?.setId] : (graph?.nodes ?? []).filter((n: any) => kindOf(n) === 'nextbestoffer').map((n: any) => n.data?.setId);
  for (const id of [...new Set(offers.filter(Boolean).map(String))] as string[]) {
    const set = await prisma.model.findFirst({ where: { id, project: own }, select: { config: true } }), ids = [...new Set(((set?.config as any)?.offers || []).map((o: any) => o?.modelId).filter(Boolean).map(String))] as string[];
    const live = ids.length ? await prisma.modelVersion.findMany({ where: { modelId: { in: ids }, status: 'PUBLISHED' }, select: { id: true } }) : []; out.push({ id, mark: markOf([set?.config ?? null, live.map(v => v.id).sort()]) });
  }
  const asked = b.type === 'MODEL_CALL' ? [{ ref: d?.model, version: d?.version }] : (graph?.nodes ?? []).filter((n: any) => kindOf(n) === 'model').map((n: any) => ({ ref: n.data?.model, version: undefined }));
  for (const { ref, version } of asked) if (ref) {
    const which = { OR: [{ id: String(ref) }, { slug: String(ref) }] }, select = { id: true, config: true }; const m = await prisma.model.findFirst({ where: { projectId: b.projectId, ...which }, select }) ?? await prisma.model.findFirst({ where: { ...which, project: own }, select });
    const v = m && await prisma.modelVersion.findFirst({ where: { modelId: m.id, ...(version ? { version: Number(version) } : { status: 'PUBLISHED' }) }, select: { id: true } }); out.push({ id: m?.id ?? String(ref), mark: `${ref} ${v?.id ?? 'none'} ${markOf((m?.config as any)?.inputMap ?? null)}` });
  }
  return out;
}

// ---------------------------------------------------------------- a run
/** The lines and the rule that hold for some days only; dates nobody can read stop the run itself, here they are none. */
const datesOf = (b: Body): any[] => (b.kind !== 'rule' ? [] : [b.content, ...(Array.isArray(b.content?.rules) ? b.content.rules : [])].filter(x => { try { return spanOf(x).some(d => d !== null); } catch { return false; } }));
const TABLES = new Set(['DECISION_TABLE', 'FORMULA']);
const nameIn = (v: any) => (typeof v?.product === 'string' && v.product.trim() ? (v.product.trim() as string) : null);
/** The products that parts of a request name (the items a For each runs through). */
const productsNamed = (v: any, deep = 0): string[] => (!v || typeof v !== 'object' || deep > 20 ? [] : [nameIn(v), ...Object.values(v).flatMap(x => productsNamed(x, deep + 1))].filter((x): x is string => !!x));
const once = <K, V>(get: (k: K) => V) => { const m = new Map<K, V>(); return (k: K): V => { if (!m.has(k)) m.set(k, get(k)); return m.get(k)!; }; };
const hasSetting = (c: any) => typeof c === 'string' && c.toLowerCase().includes(OF_THIS), linesOf = (b: Body): any[] => (Array.isArray(b.content?.rules) ? b.content.rules : []);
/** A table with a number where a setting stands. */
const unset = (b: Body) => ({ ...b.content, rules: linesOf(b).map(r => ({ ...r, ...Object.fromEntries(['inputs', 'outputs'].filter(k => Array.isArray(r?.[k])).map(k => [k, r[k].map((c: any) => (hasSetting(c) ? '0' : c))])) })) });
/** A table that needs none of the project's lists is worked out without them. cells: with the settings of the product in them. */
const usesLists = (b: Body) => {
  const rules = linesOf(b); const at = (k: string) => [...new Set(rules.flatMap(r => (Array.isArray(r?.[k]) ? r[k] : [])).filter(hasSetting))] as string[];
  const plain = usesGroupsOrReasons(unset(b)), ins = at('inputs'), outs = at('outputs');
  return (cells: Map<string, string>) => plain || usesGroupsOrReasons({ rules: [...ins.map(c => ({ inputs: [cells.get(c) ?? c] })), ...outs.map(c => ({ outputs: [cells.get(c) ?? c] }))] });
};

/** What the cases of a product, a rule or a flow run, as it is now (undefined: another kind of case). of: another composition of the product than its working copy;
 *  a topic in it with a `copy` answers with that approved copy. reads: what each of these reads in it. The marks are then those of a
 *  run on the same content, wherever that came from. */
/** The approved content that is read in place of the rows of the project (null: these rows): by the steps of a product, and by a rule or flow called while it answers. */
export type ReadsIn = { product: (topicId: string) => Content | null; called: (b: Body, topicId: string) => Promise<Content | null> };
export async function ranOn(type: string, id: string, of?: Pick<Awaited<ReturnType<typeof draftRuns>>, 'bodies' | 'steps' | 'products' | 'missing' | 'calls'> & { reads?: ReadsIn }): Promise<RanOn | undefined> {
  const kind = type === 'topic' || type === 'rule' ? type : type === 'decision_flow' || type === 'flow' ? 'flow' : null; if (!kind) return undefined; const from = new Date().toISOString();
  const { bodies, steps, products, missing, calls } = of ?? (kind === 'topic' ? await draftRuns(id) : await itemRuns(kind, id)); const main = products.find(p => p.topic.id === id)?.topic;
  // a rule that is called by itself reads the settings and the day of the product it belongs to
  const at = [...new Set(bodies.map(b => b.topicId).filter((x): x is string => !!x && !products.some(p => p.topic.id === x)))];
  const topics = new Map<string, any>([...products.map(p => p.topic), ...(at.length ? await prisma.topic.findMany({ where: { id: { in: at } }, select: { id: true, product: true, settings: true } }) : [])].map(t => [t.id, t]));
  const own = (b: Body) => (b.topicId && topics.get(b.topicId)) || null;
  // the field the day is read from is in the marks only when a product names one: results from before there was one keep their marks
  const dayOf = (t: any) => { const { decisionDate, decisionDateField } = t?.settings || {}; return decisionDateField ? [decisionDate || null, decisionDateField] : decisionDate || null; };
  const rows = once((p: string) => catalogue(p)), kept = once((c: Content) => once((p: string) => catalogue(p, c))); const listsOf = (p: string, c?: Content | null) => (c ? kept(c)(p) : rows(p)), parts = once(textsOf);
  const asks = bodies.some(b => parts(b).reads) || [...topics.values()].some(dayOf) || bodies.some(b => datesOf(b).length);
  // a case without a day of its own is decided today: when a line starts or ends, its result is one of before
  const now = once(async (projectId: string) => dayIn(await zoneOf(projectId)).getTime());
  const onNow = async (b: Body, given: boolean) => { const l = datesOf(b); if (!l.length || given || dayOf(main ?? own(b))) return []; const day = await now(b.projectId); return [{ on: l.map(x => (inForce(x, day) ? 1 : 0)).join('') }]; };
  // a script, a flow or a result called "product" may hand another product on than the request names: a rule that is called may then read any column
  const free = bodies.some(b => { if (TABLES.has(b.type)) return makes({ definition: b.content }).includes('product'); const { texts, cells } = parts(b); return [...read(b, texts), ...[...read(b, cells)].map(c => c.split(OF_THIS).join(' '))].some(t => /\bproduct\b/.test(t)); });
  // the products that each of these runs in: as a step, or called by one. A raised reason means what that product says it does; whatever passes the reasons of a
  // product that is decided with on is a flow or a script, for which all reasons of its own product count
  type In = { topic: any | null; called: boolean }; const runsIn = new Map<string, In[]>(); const note = (k: string, topic: any, called: boolean) => { const l = runsIn.get(k); if (!l) runsIn.set(k, [{ topic, called }]); else if (l.some(x => x.topic === topic && x.called === called)) return false; else l.push({ topic, called }); return true; };
  const walk = (topic: any, first: Body[]) => { const queue = first.map(bodyKey); for (const k of queue) note(k, topic, false); for (let k = queue.shift(); k; k = queue.shift()) for (const x of calls.get(k) ?? []) if (note(x, topic, true)) queue.push(x); };
  walk(main ?? null, [...steps]); for (const p of products) if (p.topic !== main) walk(p.topic, bodies.filter(b => !b.called && p.items.includes(b.id)));

  // the parts of what a body reads, by the very answer that is in its mark: the two are never of different moments
  const readAs = new WeakMap<object, () => Parts>(); const noted = <T extends object>(x: T, get: () => Parts): T => { readAs.set(x, get); return x; };
  const partsIn = (x: any): Parts => { const get = x && typeof x === 'object' ? readAs.get(x) : undefined; if (get) return get(); return Object.assign({}, ...(Array.isArray(x) ? x : Array.isArray(x?.in) ? x.in.map((y: any) => y[1]) : []).map(partsIn)); };
  /** What a body reads in any run, worked out once: another product only fills in other settings. */
  const known = once((b: Body) => ({ whole: markOf(b.whole), in: once((here: Promise<Catalogue>) => once((other: Promise<Catalogue> | null) => readsFrom(b, here, other))) }));
  const readsFrom = (b: Body, here: Promise<Catalogue>, other: Promise<Catalogue> | null) => {
    const { texts, cells, aside } = parts(b); const base = new Texts(read(b, texts)), vars = new Texts(textsOf({ content: b.vars } as Body).texts); const table = b.type === 'DECISION_TABLE' ? usesLists(b) : null, lines = b.type === 'FORMULA' && Array.isArray(b.content?.lines);
    const used = here.then(c => { let t = JSON.stringify([...cells, ...aside]).toLowerCase(); const l = c.settings.filter(s => { const k = `${s.name}${OF_THIS}`.toLowerCase(); if (!t.includes(k)) return false; t = t.split(k).join(' '); return true; });
      return l.some(s => JSON.stringify(s.values ?? null).toLowerCase().includes(OF_THIS)) ? c.settings : l; });   // a value that names a setting itself
    /** The lists and reasons it names with these settings in its cells. */
    const names = async (filled: string[][]): Promise<any[]> => {
      const all = [base, ...filled.map(l => new Texts(read(b, l)))]; const lists = lines || (table && [...filled, ...(filled.length ? [] : [[]])].some(l => table(new Map(cells.map((c, i) => [c, l[i]]))))); const c = await here;
      const raises = products.length || (table && lists) ? await Promise.all(other ? [here, other] : [here]) : []; const sure = !raises.length || namesItsReasons(b, () => (filled.length ? filled : [[]]).flatMap(l => [...read(b, texts), ...read(b, l)]));
      const listed = lists ? await listsRead(lines, all, c) : [], reasons = raises.map(x => (sure ? x.reasons.filter(r => vars.names(r.by) || all.some(t => t.names(r.by))).map(r => r.mark).sort() : [x.all]));
      return noted([listed, reasons], () => Object.assign({}, namedIn(c, listed), ...raises.map((x, i) => namedIn(x, reasons[i]))));
    };
    /** The settings in its cells, each with its value for this product (undefined: for all of them). */
    const settingParts = (c: Catalogue, product?: string | null): Parts => {
      const l = settingsNamed([...cells, ...aside], c.settings);
      return { ...namedIn(c, []), ...Object.fromEntries(l.map(s => [partKey('setting', c.projectId, s.name, product), markOf((product === undefined ? s.values : valueFor(s.values, product)) ?? null)])) };
    };
    /** For one product; what has no value stops the step. */
    const forOne = once(async (product: string | null): Promise<any> => {
      const c = await here; let all: string[]; try { all = fillSettings([...cells, ...aside], await used, product); } catch (e: any) { return noted({ missing: String(e?.message || e) }, () => settingParts(c, product)); }
      const named = await names([all.slice(0, cells.length)]); return noted([all, named], () => ({ ...partsIn(named), ...settingParts(c, product) }));
    });
    /** For every product with a column of its own, and for none. */
    const forAny = once(async (_: null): Promise<any> => {
      const rows = await used, columns = [...new Set(rows.flatMap(s => Object.keys((s.values as any) || {})))]; const fill = (l: string[], p: string) => { try { return fillSettings(l, rows, p) as string[]; } catch { return null; } };
      const c = await here, named = await names(columns.map(p => fill(cells, p) ?? cells.map(c => fill([c], p)?.[0] ?? ''))); return noted([rows.map(s => [s.name, s.values]), named], () => ({ ...partsIn(named), ...settingParts(c) }));
    });
    return { still: once((_: null) => names([])), forOne, forAny };
  };
  /** What it reads, for each product that it runs in: once where that is the same for all of them, else with the product. */
  const readBy = async (b: Body, first: string | null, named: string[]): Promise<any> => {
    const l = await Promise.all((runsIn.get(bodyKey(b)) ?? [{ topic: main ?? null, called: true }]).map(async ({ topic, called }): Promise<[string, any]> => {
      const content = !topic || !of?.reads ? null : called ? await of.reads.called(b, topic.id) : of.reads.product(topic.id), other = topic && topic.projectId !== b.projectId ? listsOf(topic.projectId, of?.reads?.product(topic.id)) : null;
      return [`${topic?.id ?? ''} ${called ? 'called' : 'step'}`, await readOf(b, known(b).in(listsOf(b.projectId, content))(other), first, named)]; }));
    return new Set(l.map(([, x]) => mark(x))).size === 1 ? l[0][1] : { in: l.sort(([x], [y]) => (x < y ? -1 : 1)) };
  };
  const readOf = (b: Body, k: ReturnType<typeof readsFrom>, first: string | null, named: string[]): Promise<any> => {
    if (!parts(b).reads) return k.still(null); const mine = own(b)?.product || null;
    if (!steps.has(b) && free) return k.forAny(null); return Promise.all((steps.has(b) ? [first ?? mine] : [...new Set([...named, mine])]).map(k.forOne));
  };
  const others = once(answering);
  // in the mark of a product only when there are any: without them every result keeps the mark it has
  const limitsOn = once(async (t: any) => enforcedMark(await limitsFor(t.projectId, t.id)));
  /** The steps of a product in their order, those that stand in none, and its settings without the day. */
  const madeOf = (topic: any, items: string[]) => {
    const { decisionDate: _d, decisionDateField: _f, noReason, ...set } = topicSettings(topic); const placed = new Set<string>();
    const order = (Array.isArray(topic.stages) ? topic.stages : []).map((s: any) => ((s?.items || []) as any[]).map(String).filter(i => items.includes(i) && !placed.has(i) && placed.add(i))).filter((s: string[]) => s.length);
    return { order, rest: items.filter(i => !placed.has(i)).sort(), set, noReason };
  };
  const done = new Map<string, Promise<Marks>>(), hash = once((text: string) => markOf(text));
  const work = async (first: string | null, named: string[], dated: boolean): Promise<Marks> => {
    const out: Marks = {}; for (const k of missing) out[`missing:${k}`] = 'none';
    for (const b of bodies) { const day = b.kind === 'rule' && (kind === 'flow' || (kind === 'rule' && steps.has(b) && !dated)) ? dayOf(own(b)) : null; const by = (await others(b)).map(x => x.mark); out[keyOf(b)] = hash(JSON.stringify([known(b).whole, await readBy(b, first, named), day, ...(by.length ? [by] : []), ...await onNow(b, dated)])); }
    for (const { topic, items } of products) {
      const { order, rest, set, noReason } = madeOf(topic, items); const limits = await limitsOn(topic); const code = noReason.code ? (await listsOf(topic.projectId, of?.reads?.product(topic.id))).reasons.find(x => x.code === noReason.code) : null;
      out[productKey(topic.id)] = markOf([order, rest, set, noReason, code?.text ?? null, topic === main && dated ? null : dayOf(topic), ...(limits.length ? [limits] : [])]);
    }
    return out;
  };
  /** The rows a step looks up: a snapshot goes live without anything of the flow changing. In no mark: a result is not old by it. */
  const lookedUp = once(async (b: Body): Promise<Parts> => {
    const out: Parts = {}; for (const ref of new Set<string>((graphOf(b)?.nodes ?? []).map((n: any) => n?.data?.dataset).filter(Boolean).map(String))) {
      const d: any = await resolveRef('dataset', b.projectId, ref).catch(() => null); if (d) out[partKey('dataset', d.projectId, d.id)] = markOf(d.activeSnapshotId ?? +new Date(d.updatedAt ?? 0)); else out[partKey('missing', b.projectId, ref, 'dataset')] = 'none';
    }
    return out;
  });
  const partDone = new Map<string, Promise<Kept>>();
  const partWork = async (first: string | null, named: string[], dated: boolean, marks: Marks): Promise<Kept> => {
    const out: Parts = {}; let day: string | null = null; const undated = (t: any) => !dated && !dayOf(t), today = async (projectId: string) => { day ??= String(await now(projectId)); };
    for (const k of missing) { const [projectId, what, ...ref] = k.split('|'); out[partKey('missing', projectId, ref.join('|'), what)] = 'none'; }
    for (const b of bodies) {
      out[partKey(b.kind, b.projectId, b.id, b.called && 'live')] = known(b).whole; const reads = await readBy(b, first, named), mine = own(b); Object.assign(out, partsIn(reads), await lookedUp(b));
      for (const x of await others(b)) out[partKey('model', b.projectId, x.id)] = markOf(x.mark);
      const [held] = await onNow(b, dated); if (held) out[partKey('lines', b.projectId, b.id)] = held.on;
      if (b.kind === 'rule' && mine && (kind === 'flow' || (kind === 'rule' && steps.has(b) && !dated))) out[partKey('product', b.projectId, mine.id, 'day')] = markOf(dayOf(mine));
      if (undated(main ?? mine) && readsDay(b.content, b.vars, reads)) await today(b.projectId);
    }
    for (const { topic, items } of products) {
      const { order, rest, set, noReason } = madeOf(topic, items), at = (aspect: string) => partKey('product', topic.projectId, topic.id, aspect); out[at('steps')] = markOf([order, rest]); out[at('settings')] = markOf([set, noReason]); if (topic !== main || !dated) out[at('day')] = markOf(dayOf(topic));
      if (noReason.code) { const code = (await listsOf(topic.projectId, of?.reads?.product(topic.id))).reasons.find(x => x.code === noReason.code); out[partKey('reason', topic.projectId, noReason.code, 'text')] = markOf(code?.text ?? null); }
      const limits = await limitsOn(topic); for (const [limit, ...held] of limits) out[partKey('limit', topic.projectId, String(limit))] = markOf(held);
      if (limits.length && undated(main ?? topic) && readsDay(limits)) await today(topic.projectId);
    }
    if (day !== null) out[partKey('day', '', '')] = day;
    return { from, all: !missing.length && bodies.every(b => onlyParts(b, b.type === 'DECISION_TABLE' ? unset(b) : null)), whole: markOf(marks), marks: out };
  };
  const askedOf = (input: any): [first: string | null, named: string[], dated: boolean] => [asks ? nameIn(input) : null, asks ? [...new Set(productsNamed(input))].sort() : [], asks && !!decisionDateIn(input)];
  const marks = (input: any) => { const by = askedOf(input), key = JSON.stringify(by); let m = done.get(key); if (!m) done.set(key, m = work(...by)); return m; };
  // whether a case names a day matters to the parts also where no mark asks for it. One that nobody can read is decided today (decision-day.ts), which no part says
  const partsFor = async (input: any): Promise<Kept> => {
    const [first, named] = askedOf(input), given = decisionDateIn(input), by: [string | null, string[], boolean] = [first, named, !!given], key = JSON.stringify(by); let p = partDone.get(key); if (!p) partDone.set(key, p = marks(input).then(m => partWork(...by, m)));
    const kept = await p; return given && !toDate(given) ? { ...kept, all: false } : kept;
  };
  return { bodies, asks, marks, parts: partsFor };
}
