// What decides the result of a test case, as marks that are kept with the result: each rule and flow that runs with what it reads (the
// settings, lists, words and reasons it names), and the product with the order of its steps and its settings. A mark is another one when
// one of them changed, so a result from before a change is not taken for one of the change; what a run does not read is in no mark.
// Everything is read once for a run of many cases, or for a count of them.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { stable } from '../services/live-version.js';
import { decisionDateIn, usesGroupsOrReasons } from '../services/table-eval.js';
import { uncommented, type Body } from './live-use.js';

export type Marks = Record<string, string>;
/** marks: for a case with this input. asks: the input matters (it may name the product whose settings are read, or its own day). */
export type RanOn = { bodies: Body[]; asks: boolean; marks: (input: any) => Promise<Marks> };
const markOf = (v: any) => crypto.createHash('sha1').update(JSON.stringify(stable(v))).digest('hex').slice(0, 16);
/** A flow that is called runs its published copy, one that is tested its working copy: two marks. */
export const keyOf = (b: Body) => (b.called ? `${b.id}|called` : b.id);
export const productKey = (topicId: string) => `topic:${topicId}`;

// ---------------------------------------------------------------- the names in a definition
const SAID = new Set(['note', 'notes', 'label', 'description', 'comment']);     // for people: no run reads them
/** Every text and field name in it, one on a line. */
function textsIn(v: any): string {
  const out: string[] = []; const go = (x: any): void => { if (Array.isArray(x)) x.forEach(go); else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) { if (SAID.has(k)) continue; out.push(k); go(y); } else if (x !== null && x !== undefined) out.push(String(x)); };
  go(v); return out.join('\n');
}
type Named = (name: any, anyCase?: boolean) => boolean;
/** Does a text hold this name, as a word of its own: R1 is not named by R10. */
function namesIn(text: string): Named {
  const side = (t: string) => ({ t, words: new Set(t.split(/\W+/)) }); const as = side(text), low = side(text.toLowerCase());
  return (name, anyCase) => {
    const n = anyCase ? String(name ?? '').trim().toLowerCase() : String(name ?? '').trim(), { t, words } = anyCase ? low : as; if (!n) return false; if (/^\w+$/.test(n)) return words.has(n);
    const joins = (a: string | undefined, b: string) => !!a && /\w/.test(a) && /\w/.test(b); for (let i = t.indexOf(n); i >= 0; i = t.indexOf(n, i + 1)) if (!joins(t[i - 1], n[0]) && !joins(t[i + n.length], n[n.length - 1])) return true;
    return false;
  };
}

// ---------------------------------------------------------------- the lists of a project
async function catalogue(projectId: string) {
  const where = { projectId, deletedAt: null };
  const [reasons, words, sets, settings] = await Promise.all([
    prisma.reasonCode.findMany({ where, select: { code: true, text: true, outcome: true, result: true, priority: true } }), prisma.vocabularyTerm.findMany({ where, select: { term: true, path: true, type: true, aggregate: true, valueSetId: true } }),
    prisma.valueSet.findMany({ where, select: { id: true, groups: true } }), prisma.productSetting.findMany({ where, select: { name: true, values: true } })]);
  const rows = new Map<string, Promise<any>>();   // the values can be thousands: only those of the lists that are read
  const rowsOf = (id: string) => { let v = rows.get(id); if (!v) rows.set(id, v = prisma.valueSet.findUnique({ where: { id }, select: { rows: true } }).then(s => ((s?.rows as any[]) || []).map(r => [r?.code, r?.extra ?? null]))); return v; };
  return { reasons, words, sets, rowsOf, settings: [...settings].sort((a, b) => b.name.length - a.name.length) };   // the longest name first, as a run fills them in
}
type Catalogue = Awaited<ReturnType<typeof catalogue>>;

/** The words, lists and groups that a table or a calculation reads. A table that needs none of them is worked out without. */
async function listsRead(type: string, def: any, c: Catalogue): Promise<any[]> {
  const lines = type === 'FORMULA' && Array.isArray(def?.lines); if (!lines && !(type === 'DECISION_TABLE' && usesGroupsOrReasons(def))) return [];
  const texts = [textsIn(def)], named = [namesIn(texts[0])], out: any[] = [], read = new Set<any>();
  // a counted word names other words: looked at again until nothing is added
  for (let more = true; more;) { more = false; for (const w of c.words) { if (read.has(w)) continue; const byTerm = named.some(n => n(w.term, true)); if (!byTerm && !named.some(n => n(w.path))) continue; read.add(w);
    if (lines) { out.push(['word', w.path, w.type]); continue; } out.push(['word', w.path, byTerm && w.term, w.aggregate ?? null]);
    if (w.aggregate) { texts.push(textsIn(w.aggregate)); named.push(namesIn(texts[texts.length - 1])); more = true; }
    if (w.valueSetId && c.sets.some(s => s.id === w.valueSetId)) out.push(['list', w.path, await c.rowsOf(w.valueSetId)]); } }
  if (!lines && texts.some(t => /GROUP:/i.test(t))) for (const s of c.sets) if (c.words.some(w => w.valueSetId === s.id)) for (const [g, values] of Object.entries<any>((s.groups as any) || {})) if (named.some(n => n(g))) out.push(['group', g, (values || []).map(String).sort()]);
  return out.map(x => JSON.stringify(stable(x))).sort();
}
const saidIn = (b: Body, def: any) => (b.type === 'SCRIPT' ? uncommented(String(def?.source ?? '')) : textsIn(def));
/** The reasons a step may raise: the codes it names. A script or a flow that gives reasons and names none makes them up as it runs: then all count. */
function reasonsRead(b: Body, def: any, from: Catalogue[]): any[] {
  const text = `${saidIn(b, def)}\n${textsIn(b.vars)}`, named = namesIn(text); const all = from.flatMap(c => c.reasons); const hit = all.filter(r => named(r.code));
  return (hit.length || !['SCRIPT', 'RULE_FLOW', 'FLOW', 'AI_AGENT'].includes(b.type) || !/\breasons\b(?! so far)/i.test(text) ? hit : all).map(r => JSON.stringify(stable(r))).sort();
}

// ---------------------------------------------------------------- a run
const TABLES = new Set(['DECISION_TABLE', 'FORMULA']);
const nameIn = (v: any) => (typeof v?.product === 'string' && v.product.trim() ? (v.product.trim() as string) : null);
/** The products that parts of a request name (the items a For each runs through). */
const productsNamed = (v: any, deep = 0): string[] => (!v || typeof v !== 'object' || deep > 20 ? [] : [nameIn(v), ...Object.values(v).flatMap(x => productsNamed(x, deep + 1))].filter((x): x is string => !!x));

/** What the cases of a product, a rule or a flow run, as it is now (undefined: another kind of case). */
export async function ranOn(type: string, id: string): Promise<RanOn | undefined> {
  const kind = type === 'topic' || type === 'rule' ? type : type === 'decision_flow' || type === 'flow' ? 'flow' : null; if (!kind) return undefined;
  const { draftRuns, itemRuns } = await import('./live-use.js'); const { OF_THIS, fillSettings } = await import('./product-settings.js'); const { makes, topicSettings } = await import('./topic-run.js');
  const { bodies, steps, products } = kind === 'topic' ? await draftRuns(id) : await itemRuns(kind, id); const main = products.find(p => p.topic.id === id)?.topic;
  // a rule that is called by itself reads the settings and the day of the product it belongs to
  const at = [...new Set(bodies.map(b => b.topicId).filter((x): x is string => !!x && !products.some(p => p.topic.id === x)))];
  const topics = new Map<string, any>([...products.map(p => p.topic), ...(at.length ? await prisma.topic.findMany({ where: { id: { in: at } }, select: { id: true, product: true, settings: true } }) : [])].map(t => [t.id, t]));
  const own = (b: Body) => (b.topicId && topics.get(b.topicId)) || null; const dayOf = (t: any) => t?.settings?.decisionDate || null;
  const lists = new Map<string, Promise<Catalogue>>(); const listsOf = (p: string) => { let v = lists.get(p); if (!v) lists.set(p, v = catalogue(p)); return v; };
  const reads = new Map(bodies.map(b => [b, JSON.stringify(b.content ?? null).includes(OF_THIS)])); const asks = [...reads.values()].some(Boolean) || [...topics.values()].some(dayOf);
  // a script, a flow or a result called "product" may hand another product on than the request names: a rule that is called may then read any column
  const free = bodies.some(b => (TABLES.has(b.type) ? makes({ definition: b.content }).includes('product') : /\bproduct\b/.test(saidIn(b, b.content).split(OF_THIS).join(' '))));
  /** The content as it runs: with the settings of the product it runs for. */
  const forms = async (b: Body, first: string | null, named: string[]): Promise<{ defs: any[]; also?: any[] }> => {
    if (!reads.get(b)) return { defs: [b.content] }; const { settings } = await listsOf(b.projectId); const mine = own(b)?.product || null;
    const filled = (p: string | null) => { try { return fillSettings(b.content, settings, p); } catch (e: any) { return { missing: String(e?.message || e) }; } };
    if (steps.has(b)) return { defs: [filled(first ?? mine)] }; if (!free) return { defs: [...new Set([...named, mine])].map(filled) };
    let t = JSON.stringify(b.content).toLowerCase(); const also: any[] = []; for (const s of settings) { const k = `${s.name}${OF_THIS}`.toLowerCase(); if (t.includes(k)) { also.push([s.name.toLowerCase(), s.values]); t = t.split(k).join(' '); } }
    return { defs: [b.content], also };
  };
  const still = new Map<Body, Promise<any[]>>();
  const readBy = async (b: Body, defs: any[]) => {
    // in a product the reasons of its own project say what a raised one means
    const here = await listsOf(b.projectId), from = products.length ? [here, ...(main && main.projectId !== b.projectId ? [await listsOf(main.projectId)] : [])] : [here];
    return Promise.all(defs.map(async d => [await listsRead(b.type, d, here), products.length || (b.type === 'DECISION_TABLE' && usesGroupsOrReasons(d)) ? reasonsRead(b, d, from) : []]));
  };
  const done = new Map<string, Promise<Marks>>();
  const work = async (first: string | null, named: string[], dated: boolean): Promise<Marks> => {
    const out: Marks = {};
    for (const b of bodies) {
      const { defs, also } = await forms(b, first, named); let r = reads.get(b) ? undefined : still.get(b); if (!r) { r = readBy(b, defs); if (!reads.get(b)) still.set(b, r); }
      const day = b.kind === 'rule' && (kind === 'flow' || (kind === 'rule' && steps.has(b) && !dated)) ? dayOf(own(b)) : null;
      out[keyOf(b)] = markOf([b.whole, reads.get(b) ? defs : null, also ?? null, await r, day]);
    }
    for (const { topic, items } of products) {
      const { decisionDate, noReason, ...set } = topicSettings(topic); const placed = new Set<string>();
      const order = (Array.isArray(topic.stages) ? topic.stages : []).map((s: any) => ((s?.items || []) as any[]).map(String).filter(i => items.includes(i) && !placed.has(i) && placed.add(i))).filter((s: string[]) => s.length);
      const code = noReason.code ? (await listsOf(topic.projectId)).reasons.find(x => x.code === noReason.code) : null;
      out[productKey(topic.id)] = markOf([order, items.filter(i => !placed.has(i)).sort(), set, noReason, code?.text ?? null, topic === main && dated ? null : decisionDate]);
    }
    return out;
  };
  return { bodies, asks, marks: input => {
    const first = asks ? nameIn(input) : null, named = asks ? [...new Set(productsNamed(input))].sort() : [], dated = asks && !!decisionDateIn(input); const key = JSON.stringify([first, named, dated]);
    let m = done.get(key); if (!m) done.set(key, m = work(first, named, dated)); return m;
  } };
}
