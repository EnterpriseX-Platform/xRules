// The limits every decision of a product, or of all products of a project, must keep (platform/limits.ts keeps and approves them). Here they are
// applied to one answer, after its last step: no step can clear or replace what they do. A limit that is only recorded leaves the answer as it is;
// one that is enforced can only make it stricter. The engine does the same on the same rows (apps/xrules-engine/src/sim/limits.rs).
import { getter } from '../services/expr.js';
import type { runCalc } from '../services/execute.service.js';
import type { OutcomeRow, sentAs } from './topic-run.js';

export type LimitReason = { code: string; text: string; outcome: string; result: string | null; priority: number };
/** What the condition reads, kept with the approved content: a data field that changes later changes no limit. words: the data paths and results
 *  it names; types: of those that are data fields; blanks: those it asks ISBLANK of; totals, groups: how the totals over lists are worked out. */
export type Reads = { words: string[]; types: Record<string, string>; blanks: string[]; totals?: Record<string, any>; groups?: Record<string, string[]> };
export type LimitContent = {
  name: string; /** true = the limit is broken */ when: string; effect: 'record' | 'enforce';
  /** copied from the catalogue when it was saved */ reason: LimitReason | null;
  /** a moment; null = from the approval */ startsAt: string | null; /** user id */ owner: string; reads: Reads; /** a request to end it, and then the record of its end */ retired?: true;
};
export type Limit = { id: string } & LimitContent;

export const inForce = (l: Pick<Limit, 'startsAt' | 'retired'>, now = new Date()) => !l.retired && (!l.startsAt || +new Date(l.startsAt) <= +now);

// ---------------------------------------------------------------- how strict an outcome is
export const REVIEW = ['refer', 'referred', 'review', 'manual', 'manual review', 'pending'];
const DECLINE = ['decline', 'declined', 'reject', 'rejected', 'refuse', 'refused', 'deny', 'denied', 'cancel', 'canceled', 'cancelled', 'block', 'blocked', 'fail', 'failed', 'not approved'];
const APPROVE = ['approve', 'approved', 'accept', 'accepted', 'pass', 'passed'];
const word = (v: any) => String(v ?? '').trim().toLowerCase();
/** 1: a person looks at it, 2: declined. An outcome that is not in here can be an approval by another name, so a limit may change it.
 *  A product that sends an outcome of its own as one of these words says what it means. */
export function ranksOf(outcomes: OutcomeRow[] | null | undefined): Record<string, number> {
  const ranks: Record<string, number> = Object.fromEntries([...REVIEW.map(w => [w, 1]), ...DECLINE.map(w => [w, 2])]);
  for (const o of outcomes || []) { const r = ranks[word(o.sentAs)]; if (r && !(word(o.name) in ranks) && !APPROVE.includes(word(o.name))) ranks[word(o.name)] = r; }
  return ranks;
}
export const isApproval = (outcome: any, usual?: any) => !word(outcome) || APPROVE.includes(word(outcome)) || (usual !== undefined && word(outcome) === word(usual) && !(word(outcome) in ranksOf(null)));
/** Outcomes nobody can place: an enforced limit changes them, also when they decline. */
export const unplaced = (outcomes: OutcomeRow[] | null | undefined): string[] => { const ranks = ranksOf(outcomes); return (outcomes || []).map(o => o.name).filter(n => !(word(n) in ranks) && !APPROVE.includes(word(n))); };

// ---------------------------------------------------------------- one answer
const LINE = '__limit';
const blank = (v: any) => v === undefined || v === null || v === '' || Number.isNaN(v);
/** The words of a limit that a step works out: without a value the limit is not looked at, because a number that was not given reads as 0.
 *  One that is asked about with ISBLANK is the business of the condition. */
export const needsOf = (l: Pick<Limit, 'reads'>, made: Iterable<string> = []): string[] => { const by = new Set(made); return l.reads.words.filter(w => !l.reads.blanks.includes(w) && (by.has(w) || !(w in l.reads.types))); };
const lists = new WeakMap<object, string[]>();
/** The words as a calculation takes them, with their types and the totals. only: no word is taken from the request, whose keys the caller chooses. */
export function wordsOf(l: Pick<Limit, 'reads'>): string[] {
  let w = lists.get(l.reads);
  if (!w) {
    const { words, types, totals, groups } = l.reads; const sets = groups ? { '': { name: '', rows: [], columns: [], groups } } : {};
    lists.set(l.reads, w = Object.assign([...words], { only: true, types, ...(totals && { project: { words: [], types, aggs: totals, sets } }) }));
  }
  return w;
}
const saysYes = (v: any): boolean | null => (typeof v === 'boolean' ? v : v === null || v === undefined ? false : typeof v === 'number' ? !!v : null);

/** The limits on one answer. ctx: the request and what the steps worked out; final: the answer; made: the words the steps work out.
 *  countOnly: an answer that was given already is counted, never changed. */
export function applyLimits(limits: Limit[], run: { ctx: any; final: any; set: { outcomes: OutcomeRow[] | null; outputs: Record<'result' | 'decision' | 'reasons' | 'reasonText', string | null> }; made?: Iterable<string>; now?: Date; countOnly?: boolean }, by: { runCalc: typeof runCalc; sentAs: typeof sentAs }): { output: any; trace: any | null } {
  const { final, set } = run; const on = limits.length ? limits.filter(l => inForce(l, run.now)) : limits; if (!on.length) return { output: final, trace: null };
  const scope = { ...run.ctx, ...final }, read = getter(scope); const broke: Limit[] = [], errors: string[] = [], warnings: { line: number; word: string; message: string }[] = [];
  for (const l of on) {
    if (needsOf(l, run.made).some(w => blank(read(w)))) continue;
    const r = by.runCalc({ lines: [{ name: LINE, expr: l.when }] }, scope, wordsOf(l)); const failed = r._errors?.[LINE]?.error; const yes = failed ? null : saysYes(r[LINE]);
    if (yes) broke.push(l);
    if (yes !== null) continue;
    const message = `the limit "${l.name}" can't be worked out: ${failed || 'its condition gives no yes or no'}`;
    if (l.effect === 'enforce') errors.push(message); else warnings.push({ line: 0, word: '', message });
  }
  if (run.countOnly || !(broke.length || errors.length || warnings.length)) return { output: final, trace: broke.length ? entry(broke) : null };
  const ranks = ranksOf(set.outcomes), rank = (l: Limit) => ranks[word(l.reason!.outcome)] ?? 2;
  const enforced = broke.filter(l => l.effect === 'enforce' && l.reason);
  const top = [...enforced].sort((a, b) => rank(b) - rank(a) || a.reason!.priority - b.reason!.priority || (a.id < b.id ? -1 : 1))[0];
  const turned = top && rank(top) > (ranks[word(final.outcome)] ?? 0) && word(top.reason!.outcome) !== word(final.outcome) ? top : null;
  const was: string[] = Array.isArray(final.reasons) ? final.reasons : []; const added = [...new Set(enforced.map(l => l.reason!.code))].filter(c => !was.includes(c));
  const output = { ...final };
  if (added.length) { output.reasons = [...was, ...added]; if (set.outputs.reasons) output[set.outputs.reasons] = output.reasons; }
  if (turned) {
    const r = turned.reason!; Object.assign(output, { outcome: r.outcome, reason: r.code, reasonText: r.text, decisionResult: r.result || by.sentAs(set.outcomes, r.outcome) });
    // also where a step set the word itself: what other systems read must say the same
    if (set.outputs.result) output[set.outputs.result] = output.decisionResult;
    if (set.outputs.decision) output[set.outputs.decision] = output.outcome;
    if (set.outputs.reasonText) output[set.outputs.reasonText] = output.reasonText;
  }
  return { output, trace: { ...entry(broke), ...(turned && { turned: turned.id, decision: output.outcome }), ...(added.length && { added }), ...(errors.length && { error: errors.join('; ') }), ...(warnings.length && { warnings }) } };
}
const entry = (broke: Limit[]) => ({ id: 'limits', name: 'Limits', limits: broke.map(l => ({ id: l.id, name: l.name, effect: l.effect })) });

/** Which limits a decision broke, and the one that changed it: read from its steps, for the record of the call. The answer never says it. */
export function limitsIn(trace: any[] | undefined): { limits?: string[]; turnedBy?: string } {
  const x = (trace || []).find(t => t?.id === 'limits' && Array.isArray(t.limits)); if (!x?.limits.length) return {};
  return { limits: x.limits.map((l: any) => String(l.id)), ...(x.turned && { turnedBy: String(x.turned) }) };
}
/** What an answer depends on, for whoever compares answers: the enforced limits in force. Nothing when there are none. */
export const enforcedMark = (limits: Limit[], now = new Date()): any[] => limits.filter(l => l.effect === 'enforce' && inForce(l, now)).map(l => [l.id, l.when, l.reason, l.reads]).sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1));
