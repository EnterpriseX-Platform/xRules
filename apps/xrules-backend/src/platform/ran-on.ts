// What decides the result of a test case, as marks that are kept with the result: each rule and flow that runs with what it reads (the
// settings, lists, words and reasons it names), and the product with the order of its steps and its settings. A mark is another one when
// one of them changed, so a result from before a change is not taken for one of the change; what a run does not read is in no mark.
// Everything is read once for a run of many cases, or for a count of them.
import crypto from 'node:crypto';
import { prisma } from '../config/database.js';
import { stable } from '../services/live-version.js';
import { decisionDateIn, usesGroupsOrReasons } from '../services/table-eval.js';
import { draftRuns, itemRuns, uncommented, type Body } from './live-use.js';
import { fillSettings, OF_THIS } from './product-settings.js';
import { raisesNamedOnly } from './raised.js';
import { makes, topicSettings } from './topic-run.js';

export type Marks = Record<string, string>;
/** marks: for a case with this input. asks: the input matters (it may name the product whose settings are read, or its own day). */
export type RanOn = { bodies: Body[]; asks: boolean; marks: (input: any) => Promise<Marks> };
const markOf = (v: any) => crypto.createHash('sha1').update(JSON.stringify(stable(v))).digest('hex').slice(0, 16);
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
async function catalogue(projectId: string) {
  const where = { projectId, deletedAt: null };
  const [reasons, words, sets, settings] = await Promise.all([
    prisma.reasonCode.findMany({ where, select: { code: true, text: true, outcome: true, result: true, priority: true } }), prisma.vocabularyTerm.findMany({ where, select: { term: true, path: true, type: true, aggregate: true, valueSetId: true } }),
    prisma.valueSet.findMany({ where, select: { id: true, groups: true } }), prisma.productSetting.findMany({ where, select: { name: true, values: true } })]);
  const rows = new Map<string, Promise<string>>();   // the values can be thousands: only those of the lists that are read, once
  const rowsOf = (id: string) => { let v = rows.get(id); if (!v) rows.set(id, v = prisma.valueSet.findUnique({ where: { id }, select: { rows: true } }).then(s => markOf(((s?.rows as any[]) || []).map(r => [r?.code, r?.extra ?? null])))); return v; };
  return { reasons: reasons.map(r => ({ code: r.code, text: r.text, by: nameOf(r.code), mark: mark(r) })), all: `all ${markOf(reasons.map(mark).sort())}`,
    words: words.map((w): Word => ({ ...(w as any), byTerm: nameOf(String(w.term ?? '').toLowerCase()), byPath: nameOf(w.path), ...(w.aggregate && { counts: new Texts(textsOf({ content: w.aggregate } as Body).texts) }) })), sets, rowsOf,
    groups: sets.filter(s => words.some(w => w.valueSetId === s.id)).flatMap(s => Object.entries<any>((s.groups as any) || {}).map(([g, values]) => ({ by: nameOf(g), mark: mark(['group', g, markOf((values || []).map(String).sort())]) }))),
    settings: [...settings].sort((a, b) => b.name.length - a.name.length) };   // the longest name first, as a run fills them in
}
type Catalogue = Awaited<ReturnType<typeof catalogue>>;

/** The words, lists and groups that a table or a calculation reads. */
async function listsRead(lines: boolean, texts: Texts[], c: Catalogue): Promise<string[]> {
  const out: string[] = [], seen = new Set<Word>(), all = [...texts];
  // a counted word names other words: all of these grows until nothing is added
  for (const t of all) for (const l of t.fields(c.words)) for (const w of l) if (!seen.has(w)) { seen.add(w); if (w.counts && !lines) all.push(w.counts); }
  for (const w of seen) { if (lines) { out.push(mark(['word', w.path, w.type])); continue; } out.push(mark(['word', w.path, all.some(t => t.fields(c.words)[0].has(w)) && w.term, w.aggregate ?? null])); if (w.valueSetId && c.sets.some(s => s.id === w.valueSetId)) out.push(mark(['list', w.path, await c.rowsOf(w.valueSetId)])); }
  if (!lines && all.some(t => t.groups)) for (const g of c.groups) if (all.some(t => t.names(g.by))) out.push(g.mark);
  return out.sort();
}
/** Is it certain which reasons this raises? Where its reasons are written out; of a flow, a model or a script that works them out nobody knows, so all of the project count. */
function namesItsReasons(b: Body, source: () => string[]): boolean {
  const d: any = b.content; const made = () => makes({ definition: d }).every(n => n !== 'reasons' && n !== 'lines');
  switch (b.type) { case 'SCORECARD': case 'LOOKUP': return true; case 'DECISION_TABLE': return made(); case 'DECISION_TREE': return !!d?.root; case 'FORMULA': return Array.isArray(d?.lines) && made(); case 'SCRIPT': return source().every(raisesNamedOnly); default: return false; }
}

// ---------------------------------------------------------------- a run
const TABLES = new Set(['DECISION_TABLE', 'FORMULA']);
const nameIn = (v: any) => (typeof v?.product === 'string' && v.product.trim() ? (v.product.trim() as string) : null);
/** The products that parts of a request name (the items a For each runs through). */
const productsNamed = (v: any, deep = 0): string[] => (!v || typeof v !== 'object' || deep > 20 ? [] : [nameIn(v), ...Object.values(v).flatMap(x => productsNamed(x, deep + 1))].filter((x): x is string => !!x));
const once = <K, V>(get: (k: K) => V) => { const m = new Map<K, V>(); return (k: K): V => { if (!m.has(k)) m.set(k, get(k)); return m.get(k)!; }; };
/** A table that needs none of the project's lists is worked out without them. cells: with the settings of the product in them. */
const usesLists = (b: Body) => {
  const has = (c: any) => typeof c === 'string' && c.toLowerCase().includes(OF_THIS), rules: any[] = Array.isArray(b.content?.rules) ? b.content.rules : []; const at = (k: string) => [...new Set(rules.flatMap(r => (Array.isArray(r?.[k]) ? r[k] : [])).filter(has))] as string[];
  const plain = usesGroupsOrReasons({ ...b.content, rules: rules.map(r => ({ ...r, ...Object.fromEntries(['inputs', 'outputs'].filter(k => Array.isArray(r?.[k])).map(k => [k, r[k].map((c: any) => (has(c) ? '0' : c))])) })) }), ins = at('inputs'), outs = at('outputs');
  return (cells: Map<string, string>) => plain || usesGroupsOrReasons({ rules: [...ins.map(c => ({ inputs: [cells.get(c) ?? c] })), ...outs.map(c => ({ outputs: [cells.get(c) ?? c] }))] });
};

/** What the cases of a product, a rule or a flow run, as it is now (undefined: another kind of case). of: another composition of the product than its working copy;
 *  a topic in it with the number of a `copy` answers with that approved copy, of which the number stands for the content. */
export async function ranOn(type: string, id: string, of?: Pick<Awaited<ReturnType<typeof draftRuns>>, 'bodies' | 'steps' | 'products'>): Promise<RanOn | undefined> {
  const kind = type === 'topic' || type === 'rule' ? type : type === 'decision_flow' || type === 'flow' ? 'flow' : null; if (!kind) return undefined;
  const { bodies, steps, products } = of ?? (kind === 'topic' ? await draftRuns(id) : await itemRuns(kind, id)); const main = products.find(p => p.topic.id === id)?.topic;
  // a rule that is called by itself reads the settings and the day of the product it belongs to
  const at = [...new Set(bodies.map(b => b.topicId).filter((x): x is string => !!x && !products.some(p => p.topic.id === x)))];
  const topics = new Map<string, any>([...products.map(p => p.topic), ...(at.length ? await prisma.topic.findMany({ where: { id: { in: at } }, select: { id: true, product: true, settings: true } }) : [])].map(t => [t.id, t]));
  const own = (b: Body) => (b.topicId && topics.get(b.topicId)) || null; const dayOf = (t: any) => t?.settings?.decisionDate || null;
  const listsOf = once(catalogue), parts = once(textsOf);
  const asks = bodies.some(b => parts(b).reads) || [...topics.values()].some(dayOf);
  // a script, a flow or a result called "product" may hand another product on than the request names: a rule that is called may then read any column
  const free = bodies.some(b => { if (TABLES.has(b.type)) return makes({ definition: b.content }).includes('product'); const { texts, cells } = parts(b); return [...read(b, texts), ...[...read(b, cells)].map(c => c.split(OF_THIS).join(' '))].some(t => /\bproduct\b/.test(t)); });
  // a raised reason means what the projects of the products that run say it does
  const whose = [...new Set(products.map(p => p.topic.projectId as string))];

  /** What a body reads in any run, worked out once: another product only fills in other settings. */
  const known = once((b: Body) => {
    const { texts, cells, aside } = parts(b), here = listsOf(b.projectId); const base = new Texts(read(b, texts)), vars = new Texts(textsOf({ content: b.vars } as Body).texts); const table = b.type === 'DECISION_TABLE' ? usesLists(b) : null, lines = b.type === 'FORMULA' && Array.isArray(b.content?.lines);
    const used = here.then(c => { let t = JSON.stringify([...cells, ...aside]).toLowerCase(); const l = c.settings.filter(s => { const k = `${s.name}${OF_THIS}`.toLowerCase(); if (!t.includes(k)) return false; t = t.split(k).join(' '); return true; });
      return l.some(s => JSON.stringify(s.values ?? null).toLowerCase().includes(OF_THIS)) ? c.settings : l; });   // a value that names a setting itself
    /** The lists and reasons it names with these settings in its cells. */
    const names = async (filled: string[][]): Promise<any[]> => {
      const all = [base, ...filled.map(l => new Texts(read(b, l)))]; const lists = lines || (table && [...filled, ...(filled.length ? [] : [[]])].some(l => table(new Map(cells.map((c, i) => [c, l[i]]))))); const c = await here;
      const raises = products.length || (table && lists) ? await Promise.all([...new Set([b.projectId, ...whose])].map(listsOf)) : []; const sure = !raises.length || namesItsReasons(b, () => (filled.length ? filled : [[]]).flatMap(l => [...read(b, texts), ...read(b, l)]));
      return [lists ? await listsRead(lines, all, c) : [], raises.flatMap(x => (sure ? x.reasons.filter(r => vars.names(r.by) || all.some(t => t.names(r.by))).map(r => r.mark) : [x.all])).sort()];
    };
    /** For one product; what has no value stops the step. */
    const forOne = once(async (product: string | null): Promise<any> => { let all: string[]; try { all = fillSettings([...cells, ...aside], await used, product); } catch (e: any) { return { missing: String(e?.message || e) }; } return [all, await names([all.slice(0, cells.length)])]; });
    /** For every product with a column of its own, and for none. */
    const forAny = once(async (_: null): Promise<any> => {
      const rows = await used, columns = [...new Set(rows.flatMap(s => Object.keys((s.values as any) || {})))]; const fill = (l: string[], p: string) => { try { return fillSettings(l, rows, p) as string[]; } catch { return null; } };
      return [rows.map(s => [s.name, s.values]), await names(columns.map(p => fill(cells, p) ?? cells.map(c => fill([c], p)?.[0] ?? '')))];
    });
    return { whole: markOf(b.whole), still: once((_: null) => names([])), forOne, forAny };
  });
  const readBy = (b: Body, first: string | null, named: string[]): Promise<any> => {
    const k = known(b); if (!parts(b).reads) return k.still(null); const mine = own(b)?.product || null;
    if (!steps.has(b) && free) return k.forAny(null); return Promise.all((steps.has(b) ? [first ?? mine] : [...new Set([...named, mine])]).map(k.forOne));
  };
  const done = new Map<string, Promise<Marks>>(), hash = once((text: string) => markOf(text));
  const work = async (first: string | null, named: string[], dated: boolean): Promise<Marks> => {
    const out: Marks = {};
    for (const b of bodies) { const day = b.kind === 'rule' && (kind === 'flow' || (kind === 'rule' && steps.has(b) && !dated)) ? dayOf(own(b)) : null; out[keyOf(b)] = hash(JSON.stringify([known(b).whole, await readBy(b, first, named), day])); }
    for (const { topic, items } of products) {
      const { decisionDate, noReason, ...set } = topicSettings(topic); const placed = new Set<string>();
      const order = (Array.isArray(topic.stages) ? topic.stages : []).map((s: any) => ((s?.items || []) as any[]).map(String).filter(i => items.includes(i) && !placed.has(i) && placed.add(i))).filter((s: string[]) => s.length);
      const code = noReason.code ? (await listsOf(topic.projectId)).reasons.find(x => x.code === noReason.code) : null;
      out[productKey(topic.id)] = markOf([order, items.filter(i => !placed.has(i)).sort(), set, noReason, code?.text ?? null, topic === main && dated ? null : decisionDate, ...(topic.copy === undefined ? [] : [topic.copy])]);
    }
    return out;
  };
  return { bodies, asks, marks: input => {
    const first = asks ? nameIn(input) : null, named = asks ? [...new Set(productsNamed(input))].sort() : [], dated = asks && !!decisionDateIn(input); const key = JSON.stringify([first, named, dated]);
    let m = done.get(key); if (!m) done.set(key, m = work(first, named, dated)); return m;
  } };
}
