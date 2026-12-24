// What leans on what among the rules and flows one person sent for approval: one calls another, or a step reads a word that another step of its
// product works out. Scripts, flows and models do not say which words they work out, so nothing reads them here.
import { prisma } from '../config/database.js';
import { runnable } from './served.js';
import { needsOf } from './topic-run.js';

/** For each of these rules, those among them it reads a word of: steps of one product, as they are worked on. One that no step runs gives its words to nobody. */
export async function wordsRead(ids: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>(); if (ids.length < 2) return out;
  const rows = (await prisma.rule.findMany({ where: { id: { in: ids } }, select: { id: true, topicId: true, status: true, definition: true } })).filter(r => r.topicId && String(r.status) !== 'ARCHIVED');
  const products = [...new Set(rows.map(r => r.topicId!))].filter(t => rows.filter(r => r.topicId === t).length > 1); if (!products.length) return out;
  for (const t of await prisma.topic.findMany({ where: { id: { in: products }, deletedAt: null } })) {
    const runs = runnable(t), steps = rows.filter(r => r.topicId === t.id && runs(r.id)); for (const [id, of] of needsOf(steps.map(r => r.id), steps)) if (of.size) out.set(id, of);
  }
  return out;
}

export type Leaning = { reads: (id: string) => Promise<string[]>; reaches: (from: string, to: string) => Promise<boolean> };
/** callsOf: those of `ids` that one of them calls. reaches: over calls and words together, however far; two that reach each other wait for neither. */
export function leaning(ids: string[], callsOf: (id: string) => Promise<string[]>): Leaning {
  let words: Promise<Map<string, Set<string>>> | undefined; const calls = new Map<string, Promise<string[]>>();
  const reads = async (id: string) => [...((await (words ??= wordsRead(ids))).get(id) ?? [])];
  const called = (id: string) => { let c = calls.get(id); if (!c) calls.set(id, c = callsOf(id)); return c; };
  return { reads, reaches: async (from, to) => {
    const seen = new Set([from]);   // grows while it is walked
    for (const id of seen) for (const next of [...await called(id), ...await reads(id)]) { if (next === to) return true; seen.add(next); }
    return false;
  } };
}
