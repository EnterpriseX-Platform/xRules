// Test cases and data sets that hold recorded live decisions: the request of a real applicant and what was answered to it.
// Who reads one is asked as for the decision itself: View on the product and the right to see the inputs of its decisions (services/access.service.ts,
// inputsVisible), whenever it is read, not only when it is made. Everybody else sees that a case is there and whether it passes, and no value of it.
// They stay in this installation: a bundle, git, a release and a copy of the product leave them out. How they are made: decision-sets.ts; how they go again: decision-cleanup.ts.
import type { Prisma } from '@prisma/client';
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import { stable } from '../services/live-version.js';
import { inputsVisible } from '../services/access.service.js';
import { mayViewIds } from '../services/view.js';

/** What a case made from a decision carries (TestCase.source). */
export interface CaseSource { kind: 'decision'; executionId: string; /** when the decision was made */ at: string }
/** What a data set with such rows carries (Dataset.origin). kind made: its rows were made up from others that are decisions.
 *  snapshotId: the rows that are the decisions themselves; made: the snapshots made up from decisions of a time, by id; with: products beside topicId whose decisions are in it. */
export interface Span { topics: string[]; oldest: string; newest: string }
export interface SetOrigin { kind: 'decisions' | 'made'; topicId: string; with?: string[]; snapshotId?: string; oldest?: string | null; newest?: string | null; made?: Record<string, Span>; [more: string]: any }

/** The key of a row: the time of the decision comes first, so rows go by their age, and its id, so one goes by itself (decision-cleanup.ts). */
export const rowKey = (e: { id: string; createdAt: Date }) => `${e.createdAt.toISOString()}|${e.id}`;

export const fromDecision = (c: { source?: unknown } | null | undefined): boolean => (c?.source as any)?.kind === 'decision';
/** Without the cases made from decisions: for all that leaves the installation or is copied to another product. */
export const withoutDecisions = <T>(cases: T[]): T[] => cases.filter(c => !fromDecision(c as any));
export const originOf = (d: { origin?: unknown } | null | undefined): SetOrigin | null => { const o = d?.origin as any; return (o?.kind === 'decisions' || o?.kind === 'made') && o.topicId ? o : null; };
export const productsOf = (o: SetOrigin): string[] => [...new Set([o.topicId, ...(o.with || [])].map(String))];
/** A data set, read to change what it says about itself, and held until the transaction ends: that is written back whole, and two copies of the server may do so at once. null = it is gone. */
export async function holdSet(tx: Prisma.TransactionClient, id: string) {
  if (!(await tx.dataset.updateMany({ where: { id }, data: { updatedAt: new Date() } })).count) return null;
  return tx.dataset.findUnique({ where: { id }, select: { id: true, projectId: true, name: true, origin: true, activeSnapshotId: true } });
}
export const changeOriginIn = async (tx: Prisma.TransactionClient, id: string, to: (was: SetOrigin | null) => SetOrigin) => { const d = await holdSet(tx, id); if (d) await tx.dataset.update({ where: { id }, data: { origin: to(originOf(d)) as any } }); };
export const changeOrigin = (id: string, to: (was: SetOrigin | null) => SetOrigin) => prisma.$transaction(tx => changeOriginIn(tx, id, to));
/** The cases of a product that were made from decisions. Prisma where. */
export const DECISION_CASES = (topicId: string) => ({ targetType: 'topic', targetId: topicId, source: { path: ['kind'], equals: 'decision' } });

/** Of these products, those whose recorded decisions the person may read. Nobody (a run of the server) reads none. */
export async function readable(topicIds: string[], user?: AuthUser | null): Promise<Set<string>> {
  const ids = [...new Set(topicIds)]; if (!user?.userId || !ids.length) return new Set();
  const may = await mayViewIds('topic', ids, user); const out = new Set<string>();
  for (const id of ids) if (may(id) && await inputsVisible(user, { lineage: { topicId: id } })) out.add(id);
  return out;
}
/** Of these data sets, those with rows of decisions the person may not read (services/view.ts, mayView: every reader of a data set asks there). */
export async function closedSets(ids: string[], user: AuthUser): Promise<string[]> {
  const sets = (await prisma.dataset.findMany({ where: { id: { in: ids } }, select: { id: true, origin: true } })).map(d => ({ id: d.id, of: originOf(d) })).filter(d => d.of);
  const open = await readable(sets.flatMap(d => productsOf(d.of!)), user);
  return sets.filter(d => !productsOf(d.of!).every(t => open.has(t))).map(d => d.id);
}

// ---------------------------------------------------------------- a case as somebody else sees it
type Case = { targetId?: string | null; source?: unknown };
/** Which of these cases the person may open: every one, but those made from decisions they may not read. */
export async function openTo(cases: Case[], user?: AuthUser | null): Promise<(c: Case) => boolean> {
  const mine = cases.filter(fromDecision); const open = mine.length ? await readable(mine.map(c => String(c.targetId)), user) : null;
  return c => !fromDecision(c) || open!.has(String(c.targetId));
}
const CODES = /^(?:(?:has|missing|no|should not have) [\w.-]+(?: at \w+)?|status \d+ \(expected [^)]*\)|\d+ ms \(max [^)]*\))$/;
/** A check without the values it compared: the word, the step, or that there was no answer. */
export function bareCheck(c: any): any {
  const m = String(c?.message ?? ''); const cut = (at: number) => (at > 0 ? m.slice(0, at) : null);
  const message = (c?.step ? cut(m.indexOf(': ')) : / \(expected [\s\S]*\)$/.test(m) ? cut(m.indexOf(' = ')) : null) ?? (CODES.test(m) ? m : 'Could not run');
  return { ok: !!c?.ok, message, ...(c?.note && { note: true }), ...(c?.step && { step: c.step }), ...(c?.word && { word: c.word }) };
}
/** The result of a run of a case without a value of the request or the answer: what is kept in the history, sent back and shown to people who may not read decisions. */
export const bareResult = (r: any) => ({ id: r.id, name: r.name, pass: r.pass, recorded: true, ...(r.at && { at: r.at }), ...(r.status !== undefined && { status: r.status }), ...(r.ms !== undefined && { ms: r.ms }), checks: (r.checks || []).map(bareCheck) });
/** The case itself, for somebody who may not read the decision it was made from. */
const closed = <T extends Case>(c: T): T => { const { input: _i, expected: _e, lastResult, ...rest } = c as any; return { ...rest, input: {}, expectations: [], inputHidden: true,
  lastResult: lastResult ? { at: lastResult.at, status: lastResult.status, ms: lastResult.ms, checks: (lastResult.checks || []).map(bareCheck) } : null }; };
/** Without what is kept for case-changes.ts: the parts a case ran on name items of other projects, and the last pass holds what it expected then. */
export function withoutParts<T>(c: T): T {
  const { lastPass: _pass, ...rest } = c as any; if (!rest.lastResult?.parts && !rest.lastResult?.app) return rest;
  const { parts: _parts, app: _app, ...lastResult } = rest.lastResult; return { ...rest, lastResult };
}
/** For every answer that holds cases. */
export async function casesSeen<T extends Case>(cases: T[], user?: AuthUser | null): Promise<T[]> { const may = await openTo(cases, user); return cases.map(c => withoutParts(may(c) ? c : closed(c))); }

/** A case saved with exactly the request of a case made from a decision (a copy of it, a sheet that was read in again) holds the same applicant: it gets the same mark. */
export async function markFor(targetType: string, targetId: string): Promise<(input: any) => CaseSource | undefined> {
  if (targetType !== 'topic') return () => undefined; const key = (x: any) => JSON.stringify(stable(x ?? {}));
  const of = new Map((await prisma.testCase.findMany({ where: DECISION_CASES(targetId), select: { input: true, source: true } })).map(c => [key(c.input), c.source as unknown as CaseSource]));
  return input => (of.size ? of.get(key(input)) : undefined);
}
