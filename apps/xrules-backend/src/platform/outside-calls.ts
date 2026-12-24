// Calls to other systems that cost money. A Call API, Data set lookup or Database lookup step may carry a price per call. Every run
// then counts the priced calls it made and the ones it could leave out: the answer was found before them (avoided), or their result was
// still kept from an earlier request (reused, a part of avoided). The sums are kept with the run as lineage.calls, in the money of that day:
// a price changed later does not rewrite them. A flow without a price is not counted at all.
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '../config/database.js';
import { ownItem } from './call-chain.js';

export interface OutsideCalls { made: number; avoided: number; reused: number; cost: number; saved: number; currency: string }
type Sums = Omit<OutsideCalls, 'currency'>;
type Graph = { nodes: Array<{ id: string; type?: string; data?: any }>; edges: Array<{ source: string; target: string; sourceHandle?: string }> };

const kindOf = (n: any) => String(n?.type || n?.data?.kind || '').toLowerCase();
/** What one call of this step costs; 0 = it has no price, or it is not set up and calls nothing. */
export function priceOf(n: any): number {
  const d = n?.data || {}; const k = kindOf(n);
  if (!(k === 'http' ? d.url || d.connection : k === 'lookup' ? d.dataset : k === 'dblookup' && d.connection && d.sql)) return 0;
  const p = typeof d.price === 'number' || (typeof d.price === 'string' && d.price.trim()) ? Number(d.price) : 0;
  return Number.isFinite(p) && p > 0 ? p : 0;
}

// ---------------------------------------------------------------- one run of one graph
/** What a run of one graph did: the steps it came to, the ones that took their "if it fails" line, the values it found kept, and the priced calls it sent (a second try is a second call). */
export interface Tally { reached: Set<string>; failed: Set<string>; hits: Set<string>; made: number; cost: number }
/** Counts one call that is about to be sent. The answer takes it back, for a call that never left. */
export function bought(t: Tally | undefined, node: any): () => void {
  const price = t ? priceOf(node) : 0; if (!t || !price) return () => {};
  t.made++; t.cost += price;
  return () => { t.made--; t.cost -= price; };
}

const PICKS = new Set(['condition', 'branch', 'switch', 'split', 'cache']);
/** The priced steps a run did not come to on one way through the graph, and those of them a kept value stood in for. */
export function leftOut(graph: Graph, t: Tally): { avoided: string[]; reused: string[] } {
  const nodes = new Map(graph.nodes.map(n => [n.id, n]));
  const lines = new Map<string, Array<{ to: string; by?: string }>>();
  // a line for "if it fails" that was not needed is no saving, and neither is what a failed step kept the run from
  for (const e of graph.edges) if (e.sourceHandle !== 'error' && !t.failed.has(e.source)) lines.set(e.source, [...(lines.get(e.source) || []), { to: e.target, by: e.sourceHandle }]);
  const price = (id: string) => priceOf(nodes.get(id));
  const known = new Map<string, Set<string>>(); const open = new Set<string>();
  // one way through: every line of a Parallel; of the lines a step chooses from, the one with the most calls made, then the dearest,
  // so that of two suppliers only one counts
  const way = (id: string): Set<string> => {
    const seen = known.get(id); if (seen) return seen;
    const node = nodes.get(id); if (!node || open.has(id)) return new Set();
    open.add(id);
    const k = kindOf(node); const next = lines.get(id) || [];
    const ways = (k === 'parallel' || k === 'fanout' || PICKS.has(k) ? next : next.slice(0, 1)).map(l => way(l.to));
    const rank = (w: Set<string>) => { let made = 0, cost = 0; for (const x of w) { if (t.reached.has(x)) made++; cost += price(x); } return [made, cost]; };
    const best = !PICKS.has(k) ? new Set(ways.flatMap(w => [...w])) : ways.reduce<Set<string>>((a, b) => { const [ma, ca] = rank(a), [mb, cb] = rank(b); return mb > ma || (mb === ma && cb > ca) ? b : a; }, new Set());
    const out = price(id) ? new Set([id, ...best]) : best;
    open.delete(id); known.set(id, out); return out;
  };
  const start = graph.nodes.find(n => ['input', 'apiinput', 'trigger'].includes(kindOf(n)));
  const avoided = start ? [...way(start.id)].filter(id => !t.reached.has(id)) : [];
  const after = (id: string, by: string) => { const got = new Set<string>(); const todo = (lines.get(id) || []).filter(l => l.by === by).map(l => l.to); while (todo.length) { const x = todo.pop()!; if (got.has(x)) continue; got.add(x); for (const l of lines.get(x) || []) todo.push(l.to); } return got; };
  const kept = new Set<string>();
  for (const id of avoided.length ? t.hits : []) { const hit = after(id, 'hit'); for (const x of after(id, 'miss')) if (!hit.has(x)) kept.add(x); }
  return { avoided, reused: avoided.filter(id => kept.has(id)) };
}

// ---------------------------------------------------------------- a run with everything it calls
const sums = new AsyncLocalStorage<Sums>();
const KEYS = ['made', 'avoided', 'reused', 'cost', 'saved'] as const;
export const noCalls = (): Sums => ({ made: 0, avoided: 0, reused: 0, cost: 0, saved: 0 });
/** Counts what fn calls, its sub-flows, products and rules included, into these sums. */
export const counting = <T>(into: Sums, fn: () => T): T => sums.run(into, fn);

/** Runs one graph. Only a graph with a price, inside a run that counts, gets a tally. */
export async function tallied<T>(graph: Graph, run: (t?: Tally) => Promise<T>): Promise<T> {
  const into = sums.getStore();
  if (!into || !Array.isArray(graph?.nodes) || !Array.isArray(graph.edges) || !graph.nodes.some(n => priceOf(n))) return run();
  const t: Tally = { reached: new Set(), failed: new Set(), hits: new Set(), made: 0, cost: 0 };
  let answered = false;
  try {
    const out: any = await run(t);
    answered = !(out?.__apiResponse && out.status >= 400);   // a request that was refused saved nobody a call
    return out;
  } finally {
    into.made += t.made; into.cost += t.cost;
    if (answered) {
      const { avoided, reused } = leftOut(graph, t); const nodes = new Map(graph.nodes.map(n => [n.id, n]));
      into.avoided += avoided.length; into.reused += reused.length; into.saved += avoided.reduce((s, id) => s + priceOf(nodes.get(id)), 0);
    }
  }
}

const CURRENCY_MS = 60_000;
const currencies = new Map<string, { at: number; v: string }>();
export const forgetCurrencies = () => currencies.clear();
async function currencyOf(projectId: string): Promise<string> {
  const c = currencies.get(projectId); if (c && Date.now() - c.at < CURRENCY_MS) return c.v;
  const p: any = await prisma.project.findFirst({ where: { id: projectId }, select: { workspace: { select: { settings: true } } } }).catch(() => null);
  const v = String(p?.workspace?.settings?.currency || '');
  if (currencies.size > 5000) currencies.clear();
  if (p) currencies.set(projectId, { at: Date.now(), v });
  return v;
}
const money = (x: number) => Math.round(x * 1e6) / 1e6;
/** The sums of a finished run, handed on to the run it is a part of; undefined when no priced call was made or left out. */
export async function countedCalls(of: Sums, projectId: string): Promise<OutsideCalls | undefined> {
  if (!of.made && !of.avoided) return undefined;
  const up = sums.getStore(); if (up && up !== of) for (const k of KEYS) up[k] += of[k];
  return { ...of, cost: money(of.cost), saved: money(of.saved), currency: await currencyOf(projectId) };
}

/** The product a flow is there for, when it names exactly one: a request answered before its Product decision still belongs to it. */
export async function productOfFlow(projectId: string, graph: any): Promise<string | undefined> {
  const ids = new Set<string>();
  for (const n of graph?.nodes || []) { const k = kindOf(n); const d = n?.data || {}; if (k === 'topiccall' || (k === 'decisionengine' && !['rules', 'scorecard'].includes(d.mode))) ids.add(String(d.topicId || d.topic || '')); }
  const [id] = ids; if (ids.size !== 1 || !id) return undefined;
  return ownItem('topic', projectId, id).then(() => id, () => undefined);
}
