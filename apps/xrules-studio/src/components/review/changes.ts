// What a request changes, line by line: every kind of rule, flow, API, release and live setting read as lines in words, then
// the old and the new line paired in one row. A line is found again by its id, else by its content, else by its place.
// Rule of this file: a difference is never dropped. What the words of a line do not say is added to the line.
import { tableSentences, rowSentence } from './sentences';
import { noteOf } from '../rule/calcLines';
import { formatCellExpression } from '../rule/operators';
import { wordsInline } from '@/lib/formulaWords';
import { condText, isAnyCond, tableSummary, valText, type RuleTable } from '@/lib/ruleTables';

type Label = (path: string) => string;
export interface Item {
  /** ways to find the same line on the other side, best first */ keys: string[];
  /** its number, for lines that have one */ no?: string;
  /** what the line belongs to, for lines without a number: a step, an operation, a setting */ where?: string;
  text: string;
  /** what is compared */ raw: any;
  /** the parts of raw that the text already says */ said?: string[];
  /** its place matters: moving it is a change */ ordered?: boolean;
  /** found by its key only: another key is another line */ own?: boolean;
  /** not a line of the rule: a setting, a column, a field of the schema */ minor?: boolean;
  code?: boolean; depth?: number;
}
export type RowKind = 'changed' | 'new' | 'removed' | 'moved' | 'same';
export interface Row { key: string; kind: RowKind; no?: string; oldNo?: string; moved?: boolean; where?: string; before: string | null; after: string | null; code?: boolean; depth?: number; minor?: boolean }

export interface Content { definition?: any; graph?: any; operations?: any[]; ruleVariables?: any; inputSchema?: any; outputSchema?: any }

// ---------------------------------------------------------------------------------------------- compare and words
const empty = (v: any) => v === undefined || v === null || v === '' || (Array.isArray(v) ? !v.length : typeof v === 'object' && !Object.keys(v).length);
/** Same content, whatever the order of the keys; an empty value and a missing one are the same. */
const tidy = (v: any): any => (Array.isArray(v) ? v.map(tidy) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, tidy(v[k])] as const).filter(([, x]) => !empty(x))) : v ?? null);
export const canon = (v: any): string => JSON.stringify(tidy(v));
export const say = (v: any): string => (empty(v) ? '—' : v === true ? 'yes' : v === false ? 'no' : typeof v === 'number' ? v.toLocaleString('en-US', { maximumFractionDigits: 10 }) : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** hitPolicy → Hit policy */
export const nameOf = (k: string) => { const s = String(k).replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/_/g, ' ').trim(); return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s; };

/** Every value of an object as "path: value" lines; a list of named things is read by name, so adding one does not shift the rest. */
export function flatten(v: any, skip: string[] = [], path = ''): { path: string; value: any }[] {
  if (empty(v)) return [];
  if (Array.isArray(v)) {
    if (v.every(x => x === null || typeof x !== 'object')) return [{ path, value: v.map(say).join(', ') }];
    const ids = v.map(x => (x && typeof x === 'object' ? x.name ?? x.id ?? x.key : undefined)); const named = ids.every(x => typeof x === 'string' || typeof x === 'number') && new Set(ids).size === ids.length;
    return v.flatMap((x, i) => { const at = `${path ? `${path} › ` : ''}${named ? ids[i] : i + 1}`; const inner = flatten(x, [], at); return inner.length ? inner : [{ path: at, value: say(x) }]; });
  }
  if (typeof v === 'object') return Object.keys(v).filter(k => path || !skip.includes(k)).flatMap(k => flatten(v[k], [], path ? `${path} › ${k}` : k));
  return [{ path, value: v }];
}
const fieldItems = (v: any, key: string, where: string | undefined, skip: string[] = []): Item[] => flatten(v, skip).map(f => { // a schema reads by its fields: "properties" says nothing to a person
  const name = f.path.replace(/(^| › )properties › /g, '$1').split(' › ').map((p, i) => (i ? p : nameOf(p))).join(' › ');
  return { keys: [`${key}:${f.path}`], where, text: name ? `${name}: ${say(f.value)}` : say(f.value), raw: { path: f.path, value: f.value }, said: ['path', 'value'], own: true }; });
const minor = (xs: Item[]): Item[] => xs.map(x => ({ ...x, minor: true }));

// ---------------------------------------------------------------------------------------------- lines of one rule
const typeOf = (type: string | null | undefined, d: any): string => { const t = String(type || '').toUpperCase();
  return t && t !== 'FLOW' ? t : Array.isArray(d?.rules) ? 'DECISION_TABLE' : Array.isArray(d?.lines) ? 'FORMULA' : d?.attributes ? 'SCORECARD' : d?.root ? 'DECISION_TREE' : d?.primaryKey ? 'LOOKUP' : typeof d?.source === 'string' ? 'SCRIPT' : t; };

/** The note of a line under one name: it is kept as `annotation`, by some imports as `note`. */
const noted = ({ annotation, note, ...x }: any): any => ([annotation, note].every(v => empty(v) || typeof v === 'string') ? { ...x, note: noteOf({ annotation, note }) } : { ...x, annotation, note });
function tableLines(d: any, label: Label): Item[] {
  const text = tableSentences(d, label); const cols = (side: 'inputs' | 'outputs') => ((d?.[side] || []) as any[]).map(c => String(c?.name ?? ''));
  // cells by the name of their column, so a column put elsewhere is not a change of every line; "-" is the same as nothing
  const cells = (names: string[], xs: any[], any: boolean) => Object.fromEntries(names.map((n, i) => [n, any && /^\s*(-|any)?\s*$/i.test(String(xs?.[i] ?? '')) ? null : xs?.[i]]));
  return ((d?.rules || []) as any[]).map((r, i) => { const { id, inputs, outputs, ...rest } = r || {};
    return { keys: id ? [`id:${id}`] : [], no: String(i + 1), text: text[i], ordered: true, said: ['inputs', 'outputs', 'or', 'match', 'more', 'reasons', 'clear', 'decision', 'validFrom', 'validTo'],
      raw: { ...noted(rest), inputs: cells(cols('inputs'), inputs, true), outputs: cells(cols('outputs'), outputs, false) } }; });
}

/** A calculation line that is a table: one line for the table, then one for each of its rows. */
function tableOfLine(t: RuleTable, name: string, no: string, key: string, label: Label): Item[] {
  const row = (i: number | string, id: string | undefined, text: string, raw: any, said: string[]): Item => ({ keys: id ? [`${key}/${id}`] : [], no: `${no}.${i}`, text: `${name}: ${text}`, raw, said, ordered: t.kind !== 'grid' });
  if (t.kind === 'points') { let n = 0; return (t.attrs || []).flatMap(a => (a.bins || []).map(b => { const { id, ...raw } = b; return row(++n, id, `${label(a.word)} ${isAnyCond(b.when) ? 'any value' : condText(b.when)} gives ${say(b.points)} points${b.reason ? `, reason ${b.reason}` : ''}`, { word: a.word, ...raw }, ['word', 'when', 'points', 'reason']); })); }
  if (t.kind === 'lookup') {
    const outs = t.outputs?.length ? t.outputs : [name]; const then = (v: any[]) => outs.map((o, i) => `${o === name ? 'result' : label(o)} = ${valText(v?.[i] ?? null) || '—'}`).join(', ');
    return [...(t.rows || []).map((r, i) => { const { id, ...raw } = r; const when = (t.inputs || []).map((w, k) => (isAnyCond(r.when?.[k]) ? '' : `${label(w)} ${condText(r.when[k])}`)).filter(Boolean).join(' and ');
      return row(i + 1, id, `${when ? `if ${when} then` : 'always'} ${then(r.then)}`, raw, ['when', 'then']); }),
      ...(t.otherwise?.length ? [{ ...row('otherwise', 'otherwise', `otherwise ${then(t.otherwise)}`, { otherwise: t.otherwise }, ['otherwise']), no: no }] : [])];
  }
  if (t.kind === 'grid') return [...(t.rows || []).map((r, i) => row(i + 1, undefined, `${label(t.row)} ${condText(r)}: ${(t.cols || []).map((c, k) => `${label(t.col)} ${condText(c)} = ${valText(t.values?.[i]?.[k]) || '—'}`).join(', ')}`, { r, cols: t.cols, values: t.values?.[i] }, ['r', 'cols', 'values'])),
    ...(t.otherwise !== undefined && t.otherwise !== null ? [{ ...row('otherwise', 'otherwise', `otherwise ${valText(t.otherwise)}`, { otherwise: t.otherwise }, ['otherwise']), no: no }] : [])];
  // the name of a side is what callers get back, so it finds the side again
  return (t.arms || []).map((a, i) => { const { id, ...raw } = a; const sets = Object.entries(a.sets || {}).map(([w, v]) => `${label(w)} = ${valText(v) || '—'}`).join(', ');
    return row(i + 1, a.label || id, `${a.label} gets ${say(a.percent)}%${sets ? `, sets ${sets}` : ''}`, raw, ['label', 'percent', 'sets']); });
}
function calcLines(d: any, label: Label): Item[] {
  return ((d?.lines || []) as any[]).flatMap((l, i) => {
    const { id, table, ...own } = l || {}; const rest = noted(own); const no = String(i + 1); const name = label(String(l?.name || '')) || `Line ${no}`; const keys = [id && `id:${id}`, l?.name && `name:${l.name}`].filter(Boolean) as string[];
    if (!table?.kind) return [{ keys, no, text: `${name} = ${wordsInline(String(l?.expr ?? ''), label) || '—'}`, raw: rest, said: ['name', 'expr'], ordered: true }];
    // the rows are lines of their own; what is left of the table is said by its line
    const t: any = table; const head = { ...rest, kind: t.kind, base: t.base, inputs: t.inputs, outputs: t.outputs, policy: t.policy, row: t.row, col: t.col, key: t.key, seed: t.seed };
    return [{ keys, no, text: `${name} = ${tableSummary(t, label)}`, raw: head, said: ['name', 'kind'], ordered: true }, ...tableOfLine(t, name, no, keys[0] || no, label)];
  });
}

const MATCH: Record<string, (v: any) => string> = { eq: v => `is ${say(v)}`, lt: v => `is under ${say(v)}`, lte: v => `is up to ${say(v)}`, gt: v => `is over ${say(v)}`, gte: v => `is at least ${say(v)}`, btw: v => `is ${say(v?.[0])} to ${say(v?.[1])}`, in: v => `is any of ${(v || []).map(say).join(', ')}` };
function scoreLines(d: any, label: Label): Item[] {
  let n = 0;
  return [...((d?.attributes || []) as any[]).flatMap(a => ((a?.bands || []) as any[]).map(b => { const m = b?.match || {}; const k = Object.keys(MATCH).find(x => x in m);
    return { keys: [], no: String(++n), text: `${label(String(a.name || ''))} ${k ? MATCH[k](m[k]) : 'any value'}: ${say(b?.points)} points`, raw: { name: a.name, ...b }, said: ['name', 'match', 'points'], ordered: true } as Item; })),
    ...((d?.thresholds || []) as any[]).map(t => ({ keys: [], no: String(++n), text: `Score of ${say(t?.score)} or more: ${say(t?.decision)}`, raw: { threshold: true, ...t }, said: ['threshold', 'score', 'decision'] } as Item))];
}

function lookupLines(d: any, label: Label): Item[] {
  const pk = String(d?.primaryKey || 'id');
  return ((d?.rows || []) as any[]).map((r, i) => ({ keys: [`pk:${say(r?.[pk])}`], no: String(i + 1), text: `${label(pk)} ${say(r?.[pk])}: ${Object.keys(r || {}).filter(k => k !== pk && k !== '_id').map(k => `${label(k)} = ${say(r[k])}`).join(', ') || '—'}`, raw: r, said: Object.keys(r || {}), own: true }));
}

const codeLines = (src: any): Item[] => String(src ?? '').split('\n').map((t, i) => ({ keys: [], no: String(i + 1), text: t.trimEnd(), raw: t.trimEnd(), code: true, ordered: true })).filter(x => x.text.trim());

function treeLines(root: any, label: Label): Item[] {
  const out: Item[] = [];
  const all = (cs: any[]) => { const xs = (cs || []).filter(c => c?.field); if (!xs.length) return '';
    const t = rowSentence({ inputs: xs.map(c => ({ name: c.field })), outputs: [] }, { inputs: xs.map(c => formatCellExpression(String(c.op || '='), [c.value, c.value2])) }, label, false).replace(/^If /, '').replace(/ then nothing$/, ''); return /^Always/.test(t) ? 'any value' : t; };
  const walk = (n: any, depth: number, lead: 'If' | 'Then' | 'Otherwise') => {
    if (!n) return;
    const add = (text: string, raw: any, said: string[]) => out.push({ keys: [], no: String(out.length + 1), text, raw: { lead, depth, ...raw }, said: ['lead', 'depth', ...said], depth, ordered: true });
    if (n.type === 'if' || n.conditions) {
      const { then, else: other, type: _t, ...raw } = n; const main = [all(n.conditions), ...((n.orGroups || []) as any[]).map(all)].filter(Boolean);
      add(`${lead === 'If' ? 'If' : `${lead} if`} ${main.length > 1 ? main.map(x => `(${x})`).join(' or ') : main[0] || 'no condition'}`, raw, ['conditions', 'orGroups']);
      walk(then, depth + 1, 'Then'); walk(other, depth + 1, 'Otherwise');
    } else { const { type: _t, ...raw } = n; add(`${lead === 'If' ? 'Always' : lead} ${Object.entries(n.outputs || {}).map(([k, v]) => `${label(k)} = ${say(v)}`).join(', ') || 'nothing'}`, raw, ['outputs']); }
  };
  walk(root, 0, 'If'); return out;
}

// ---------------------------------------------------------------------------------------------- flows and APIs
const LOOKS = ['position', 'positionAbsolute', 'measured', 'selected', 'dragging', 'width', 'height', 'style', 'zIndex'];
/** A flow: each box, each of its settings, and which box follows which. Where a box stands on the canvas is not a change. */
export function flowLines(graph: any, prefix = '', at = ''): Item[] {
  const nodes: any[] = graph?.nodes || [], edges: any[] = graph?.edges || []; const title = (n: any) => String(n?.data?.label || n?.data?.title || nameOf(n?.type || n?.id || 'step')); const name = new Map(nodes.map(n => [n.id, title(n)]));
  const where = (s: string) => (at ? `${at} · ${s}` : s);
  return [...nodes.flatMap(n => [{ keys: [`${prefix}box:${n.id}`], where: where(title(n)), text: `Step "${title(n)}" (${nameOf(n.type || '').toLowerCase() || 'step'})`, raw: { type: n.type, title: title(n), parent: n.parentId ?? n.parentNode }, said: ['type', 'title'], own: true } as Item,
    ...fieldItems(n.data, `${prefix}box:${n.id}`, where(title(n)), ['label', 'title', 'kind', ...LOOKS])]),
    ...edges.map(e => { const via = e.sourceHandle && !/^(out|source|right|bottom|left|top|[rlbt])$/i.test(e.sourceHandle) ? ` when ${e.label || e.sourceHandle}` : '';
      return { keys: [`${prefix}way:${e.source}>${e.sourceHandle || ''}>${e.target}>${e.targetHandle || ''}`], where: where('Order'), text: `${name.get(e.source) || e.source} goes to ${name.get(e.target) || e.target}${via}`, raw: { from: e.source, to: e.target, data: e.data }, said: ['from', 'to'], own: true } as Item; })];
}
function apiLines(ops: any[]): Item[] {
  return (ops || []).flatMap(o => { const at = `${String(o?.method || '').toUpperCase()} ${o?.path || ''}`.trim(); const key = `op:${at}:`;
    return [{ keys: [key], where: at, text: `Operation ${at}`, raw: { at }, said: ['at'], own: true } as Item, ...fieldItems(o, key, at, ['method', 'path', 'graph', 'id']), ...flowLines(o?.graph, key, at)]; });
}

// ---------------------------------------------------------------------------------------------- everything of one thing
const LINES: Record<string, string[]> = { DECISION_TABLE: ['rules', 'inputs', 'outputs'], FORMULA: ['lines'], SCORECARD: ['attributes', 'thresholds'], LOOKUP: ['rows'], DECISION_TREE: ['root'], SCRIPT: ['source'], AI_AGENT: ['prompt'] };
/** All of a rule, flow or API as lines: its lines first, then what else goes live with it (settings, variables, schemas). */
export function linesOf(type: string | null | undefined, c: Content, label: Label): Item[] {
  if (c.operations) return apiLines(c.operations);
  if (c.graph) return flowLines(c.graph);
  const d = c.definition || {}; const t = typeOf(type, d); let own = LINES[t] || [];
  let lines: Item[] = [];
  if (t === 'DECISION_TABLE') lines = [...tableLines(d, label), ...(['inputs', 'outputs'] as const).flatMap(side => ((d[side] || []) as any[]).flatMap(col => minor(fieldItems(col, `col:${side}:${col?.name}`, `Column ${label(String(col?.name || ''))}`, ['name', 'id']))))];
  else if (t === 'FORMULA' && Array.isArray(d.lines)) lines = calcLines(d, label);
  else if (t === 'SCORECARD' && (d.attributes || d.thresholds)) lines = scoreLines(d, label);
  else if (t === 'LOOKUP' && d.rows) lines = lookupLines(d, label);
  else if (t === 'DECISION_TREE' && d.root) lines = treeLines(d.root, label);
  else if (t === 'AI_AGENT') lines = codeLines(d.prompt).map(x => ({ ...x, code: false }));
  else if (typeof d.source === 'string') { lines = codeLines(d.source); own = ['source']; }
  else if (d.graph?.nodes || d.nodes) { lines = flowLines(d.graph?.nodes ? d.graph : d); own = d.graph?.nodes ? ['graph'] : ['nodes', 'edges', 'viewport']; }
  else own = [];
  return [...lines, ...minor([...fieldItems(d, 'def', 'Setting', own), ...fieldItems(c.ruleVariables, 'var', 'Variable'), ...fieldItems(c.inputSchema, 'in', 'Input'), ...fieldItems(c.outputSchema, 'out', 'Output')])];
}

// ---------------------------------------------------------------------------------------------- pairing
// a literal with the flag "u" is refused for the build target; made here, it reads letters of every script all the same
const WORD = new RegExp('[\\p{L}\\p{N}_.,%]+', 'gu'), PIECE = new RegExp('\\s+|[\\p{L}\\p{N}_]+(?:[.,]\\p{N}+)*%?|[^\\s\\p{L}\\p{N}_]', 'gu');
const words = (s: string) => s.toLowerCase().match(WORD) || [];
/** How much two lines have in common, 0 to 1. */
export function likeness(a: string, b: string): number {
  const x = words(a), y = words(b); if (!x.length || !y.length) return 0;
  const left = new Map<string, number>(); x.forEach(w => left.set(w, (left.get(w) || 0) + 1)); let n = 0;
  y.forEach(w => { const k = left.get(w) || 0; if (k > 0) { n++; left.set(w, k - 1); } }); return (2 * n) / (x.length + y.length);
}
/** The largest set of positions that kept their order: every other matched line was moved. */
function kept(xs: number[]): Set<number> {
  const tails: number[] = []; const prev = new Array<number>(xs.length).fill(-1);
  xs.forEach((v, i) => { let lo = 0, hi = tails.length; while (lo < hi) { const m = (lo + hi) >> 1; if (xs[tails[m]] < v) lo = m + 1; else hi = m; } if (lo) prev[i] = tails[lo - 1]; tails[lo] = i; });
  const out = new Set<number>(); for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i); return out;
}
/** Old and new lines that stand at the same place, paired so that the most alike come together, in order. */
function pairRun(a: { t: string; i: number }[], b: { t: string; i: number }[], room: number): [number, number][] {
  if (a.length === b.length) return a.map((x, k) => [x.i, b[k].i]);
  if (a.length * b.length > Math.min(40_000, room)) return a.slice(0, Math.min(a.length, b.length)).map((x, k) => [x.i, b[k].i]);
  const best = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  const like = a.map(x => b.map(y => { const l = likeness(x.t, y.t); return l >= 0.3 ? l : -1; }));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], like[i][j] > 0 ? like[i][j] + best[i + 1][j + 1] : 0);
  const out: [number, number][] = []; let i = 0, j = 0;
  while (i < a.length && j < b.length) { if (like[i][j] > 0 && best[i][j] === like[i][j] + best[i + 1][j + 1]) { out.push([a[i].i, b[j].i]); i++; j++; } else if (best[i][j] === best[i + 1][j]) i++; else j++; }
  return out;
}

const more = (raw: any, keys: string[]) => keys.map(k => `${nameOf(k)}: ${say(raw?.[k])}`).join(' · ');
const isObj = (v: any) => !!v && typeof v === 'object' && !Array.isArray(v);
/** The words of both sides, with every difference the sentence leaves out added to it. */
function texts(a: Item, b: Item): [string, string] {
  if (!isObj(a.raw) || !isObj(b.raw)) return [a.text, b.text];
  const said = new Set([...(a.said || []), ...(b.said || [])]);
  const differ = Array.from(new Set([...Object.keys(a.raw), ...Object.keys(b.raw)])).filter(k => canon(a.raw[k]) !== canon(b.raw[k]));
  let add = differ.filter(k => !said.has(k)); if (!add.length && a.text === b.text) add = differ;
  if (!add.length) return [a.text, b.text];
  const x = more(a.raw, add), y = more(b.raw, add);
  // 600 against "600": it reads the same and is not
  return a.text === b.text && x === y ? [`${a.text} · ${JSON.stringify(add.map(k => a.raw[k]))}`, `${b.text} · ${JSON.stringify(add.map(k => b.raw[k]))}`] : [`${a.text} · ${x}`, `${b.text} · ${y}`];
}
const alone = (x: Item) => { const add = isObj(x.raw) ? Object.keys(x.raw).filter(k => !(x.said || []).includes(k) && !empty(x.raw[k])) : []; return add.length ? `${x.text} · ${more(x.raw, add)}` : x.text; };

/** One row per line, in the order after approval; a removed line stands where it was. */
export function pairLines(old: Item[], now: Item[]): Row[] {
  const from = new Array<number>(now.length).fill(-1); const to = new Array<number>(old.length).fill(-1);
  const join = (i: number, j: number) => { to[i] = j; from[j] = i; };
  // 1. the same id, then the same name, when it is there once on each side
  const index = (xs: Item[]) => { const m = new Map<string, number>(); xs.forEach((x, i) => x.keys.forEach(k => m.set(k, m.has(k) ? -1 : i))); return m; };
  const oldAt = index(old), nowAt = index(now);
  for (const best of [true, false]) now.forEach((x, j) => (best ? x.keys.slice(0, 1) : x.keys).forEach(k => { const i = oldAt.get(k) ?? -1; if (i >= 0 && nowAt.get(k) === j && to[i] < 0 && from[j] < 0) join(i, j); }));
  // 2. exactly the same content
  const same = new Map<string, number[]>(); old.forEach((x, i) => { if (to[i] < 0 && !x.own) { const c = canon(x.raw); const q = same.get(c); if (q) q.push(i); else same.set(c, [i]); } });
  now.forEach((x, j) => { if (from[j] >= 0 || x.own) return; const q = same.get(canon(x.raw)); if (q?.length) join(q.shift()!, j); });
  // 3. the same place between two lines already found; a line with a name of its own is never paired with another name
    const runs = (xs: Item[], done: number[]) => { const out: { before: number; after: number; at: number[] }[] = []; let cur: number[] = []; let before = -1;
    xs.forEach((x, i) => { if (done[i] < 0) { if (!x.own) cur.push(i); } else { if (cur.length) out.push({ before, after: done[i], at: cur }); cur = []; before = done[i]; } }); if (cur.length) out.push({ before, after: -1, at: cur }); return out; };
  const oldRuns = runs(old, to), newRuns = runs(now, from); const used = new Set<number>(); let room = 200_000;   // comparisons left for the whole table: after that, line by line in place
  for (const n of newRuns) {
    // n.before and n.after are old lines; the old run between the same two has them as neighbours
    const k = oldRuns.findIndex((o, i) => !used.has(i) && ((o.at[0] - 1 === n.before && n.before >= 0) || (n.before < 0 && o.before < 0) || (n.after >= 0 && o.at[o.at.length - 1] + 1 === n.after) || (n.after < 0 && o.after < 0)));
    if (k < 0) continue; used.add(k);
    const a = oldRuns[k].at, b = n.at; pairRun(a.map(i => ({ t: old[i].text, i })), b.map(i => ({ t: now[i].text, i })), room).forEach(([i, j]) => join(i, j));
    if (a.length !== b.length && a.length * b.length <= Math.min(40_000, room)) room -= a.length * b.length;
  }
  // 4. rows, with the lines that changed place among the ones that kept their order
  const matched = now.map((x, j) => j).filter(j => from[j] >= 0 && now[j].ordered); const stay = kept(matched.map(j => from[j])); const moved = new Set(matched.filter((_, k) => !stay.has(k)));
  const rows: Row[] = []; const gone = new Map<number, number[]>(); let last = -1;
  old.forEach((_, i) => { if (to[i] >= 0) last = i; else { const q = gone.get(last); if (q) q.push(i); else gone.set(last, [i]); } });
  const drop = (after: number) => (gone.get(after) || []).forEach(i => rows.push({ key: `o${i}`, kind: 'removed', no: old[i].no, oldNo: old[i].no, where: old[i].where, before: alone(old[i]), after: null, code: old[i].code, depth: old[i].depth, minor: old[i].minor }));
  drop(-1);
  now.forEach((x, j) => {
    const o = from[j] >= 0 ? old[from[j]] : null; const base = { key: `n${j}`, no: x.no, where: x.where, code: x.code, depth: x.depth, minor: x.minor };
    if (!o) rows.push({ ...base, kind: 'new', before: null, after: alone(x) });
    else { const equal = canon(o.raw) === canon(x.raw); const [before, after] = equal ? [x.text, x.text] : texts(o, x); const m = moved.has(j); rows.push({ ...base, oldNo: o.no, kind: equal ? (m ? 'moved' : 'same') : 'changed', ...(m && { moved: true }), before, after }); drop(from[j]); }
  });
  return rows;
}

export type Side = 'compared' | 'first' | 'unknown';
export interface Change { state: Side; rows: Row[] }
/** live: its content; null = never live; undefined = not known (the request does not hold it). */
export function changeOf(type: string | null | undefined, live: Content | null | undefined, now: Content, label: Label): Change {
  // what one side does not say cannot be compared: an older request, or a version list without variables and schemas
  const both: Content = { ...now }; const was: Content = { ...(live || {}) };
  if (live) for (const k of ['ruleVariables', 'inputSchema', 'outputSchema'] as const) if (!(k in live) || !(k in now)) { delete both[k]; delete was[k]; }
  const lines = linesOf(type, both, label);
  if (!live) return { state: live === null ? 'first' : 'unknown', rows: pairLines([], lines) };
  return { state: 'compared', rows: pairLines(linesOf(type, was, label), lines) };
}

/** "3 changed · 1 new", the words above the table and beside the name of a rule. */
export function countWords(rows: Row[]): string {
  const n = (k: RowKind) => rows.filter(r => r.kind === k).length;
  return ([[n('changed'), 'changed'], [n('new'), 'new'], [n('removed'), 'removed'], [n('moved'), 'moved']] as [number, string][]).filter(([c]) => c).map(([c, w]) => `${c.toLocaleString('en-US')} ${w}`).join(' · ');
}

// ---------------------------------------------------------------------------------------------- what a request keeps with it
const KIND: Record<string, string> = { valueSets: 'List of values', words: 'Data', reasonCodes: 'Reason', productSettings: 'Setting', topics: 'Product', rules: 'Rule', flows: 'Flow', apis: 'API', testCases: 'Test case', connections: 'Connection' };
/** The change list of a release, a roll back or a live setting, as rows of the same table. */
export function listedRows(list: any[], label: Label): Row[] {
  const part = (v: any, full: boolean): string | null => { if (v === undefined) return null; if (!isObj(v)) return say(v);
    const xs = Object.entries(v).filter(([, x]) => !full || !empty(x)).map(([k, x]) => (k === 'expr' ? wordsInline(String(x ?? ''), label) || '—' : `${nameOf(k)}: ${Array.isArray(x) && x.every(y => !isObj(y)) ? x.map(y => say(y)).join(', ') : say(x)}`)); return xs.join(' · ') || '—'; };
  return (list || []).map((d, i) => {
    const change = String(d?.change || 'changed'); const kind: RowKind = change === 'added' ? 'new' : change === 'removed' ? 'removed' : 'changed';
    const name = d?.object ? `${nameOf(d.object)} ${d.name}` : d?.kind ? `${KIND[d.kind] || nameOf(d.kind)} ${d.key ?? d.name ?? ''}`.trim() : [d?.name, d?.product].filter(Boolean).join(' · ') || 'Change';
    const lead = d?.label ? `${d.label}: ` : ''; const from = part(d?.from, kind !== 'changed'), to = part(d?.to, kind !== 'changed');
    // only which thing changed is kept: say that, never an empty pair
    const bare = `${d?.label || name}${d?.fields?.length ? `: ${d.fields.map((f: any) => nameOf(String(f)).toLowerCase()).join(', ')}` : ''}`;
    return { key: `l${i}`, kind, where: `${name}${d?.line ? `, line ${d.line}` : ''}`, before: kind === 'new' ? null : from !== null ? lead + from : kind === 'removed' ? bare : '—', after: kind === 'removed' ? null : to !== null ? lead + to : kind === 'new' ? bare : `${bare} changed` };
  });
}

/** What a roll back changes, as the server lists it ({ rules, flows, settings }, each with added, removed and changed), in the form listedRows reads. */
export function rollbackList(c: any): any[] | null {
  if (!isObj(c) || !['rules', 'flows', 'settings'].some(k => isObj(c[k]))) return null;
  const v = (x: any) => (x === null || x === undefined ? 'Another version' : `Version ${x}`);
  return ([['rules', 'rules'], ['flows', 'flows'], ['settings', 'productSettings']] as const).flatMap(([k, kind]) => { const g = c[k] || {}; const one = (x: any) => ({ kind, key: x?.name ?? x?.key });
    return [...((g.changed || []) as any[]).flatMap((x): any[] => (k === 'settings' ? ((x?.values || []) as any[]).map(y => ({ ...one(x), change: 'changed', label: y?.product || undefined, from: y?.from ?? null, to: y?.to ?? null })) : [{ ...one(x), change: 'changed', from: v(x?.from), to: v(x?.to) }])),
      ...((g.added || []) as any[]).map(x => ({ ...one(x), change: 'added' })), ...((g.removed || []) as any[]).map(x => ({ ...one(x), change: 'removed' }))]; });
}

export interface ProductChange { /** what changes for callers, one plain sentence each */ sentences: string[]; /** the lists and words a sentence only counts, line by line */ details: { key: string; title: string; change: Change }[] }
/** A request of a product (its steps, settings, reasons, words and lists): the server's own sentences, and what they leave out. null: it holds none. */
export function productChange(snap: any): ProductChange | null {
  if (!Array.isArray(snap?.changes) || !snap.changes.every((x: any) => typeof x === 'string')) return null;
  const a = snap.approved || {}, b = snap.working || {}; const details: ProductChange['details'] = [];
  const add = (key: string, title: string, old: Item[], now: Item[]) => { const rows = pairLines(old, now); if (rows.some(r => r.kind !== 'same')) details.push({ key, title, change: { state: 'compared', rows } }); };
  const values = (rows: any): Item[] => ((Array.isArray(rows) ? rows : []) as any[]).map(r => { const { code, ...rest } = isObj(r) ? r : { code: r } as any;
    return { keys: [`code:${say(code)}`], where: say(code), text: flatten(rest).map(f => `${nameOf(f.path)}: ${say(f.value)}`).join(' · ') || say(code), raw: { code, ...rest }, said: ['code', ...Object.keys(rest)], own: true }; });
  // a list travels with its values only when it changed
  for (const y of (b.lists || []) as any[]) { const x = ((a.lists || []) as any[]).find(l => l.id === y.id); if (!x || !Array.isArray(x.rows) || !Array.isArray(y.rows)) continue;
    add(`list:${y.id}`, `List ${y.name}`, [...values(x.rows), ...fieldItems(x.groups, 'group', 'Group'), ...fieldItems(x.columns, 'columns', 'Columns')], [...values(y.rows), ...fieldItems(y.groups, 'group', 'Group'), ...fieldItems(y.columns, 'columns', 'Columns')]); }
  for (const y of (b.words || []) as any[]) { const x = ((a.words || []) as any[]).find(w => w.term === y.term); if (x && canon(x.aggregate) !== canon(y.aggregate)) add(`word:${y.term}`, `How ${y.term} is worked out`, fieldItems(x.aggregate, 'agg', undefined), fieldItems(y.aggregate, 'agg', undefined)); }
  return { sentences: snap.changes, details };
}

// ---------------------------------------------------------------------------------------------- the words that differ
export interface Bit { text: string; diff: boolean }
/** Both texts cut into the words they share and the words that differ. */
export function wordDiff(a: string, b: string): [Bit[], Bit[]] {
  const cut = (s: string) => s.match(PIECE) || []; const x = cut(a), y = cut(b);
  if (a === b) return [[{ text: a, diff: false }], [{ text: b, diff: false }]];
  if (x.length * y.length > 250_000) return [[{ text: a, diff: true }], [{ text: b, diff: true }]];
  const L = Array.from({ length: x.length + 1 }, () => new Uint16Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const dx = x.map(() => true), dy = y.map(() => true); let i = 0, j = 0;
  while (i < x.length && j < y.length) { if (x[i] === y[j]) { dx[i++] = false; dy[j++] = false; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
  const bits = (t: string[], d: boolean[]) => { const out: Bit[] = [];
    // a space between two marked words is marked with them, and never on its own
    t.forEach((w, k) => { const on = /^\s+$/.test(w) ? !!d[k - 1] && !!d[k + 1] : d[k]; const p = out[out.length - 1]; if (p && p.diff === on) p.text += w; else out.push({ text: w, diff: on }); }); return out; };
  return [bits(x, dx), bits(y, dy)];
}
