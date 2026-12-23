// Runs that reach outside: which steps write to another system or send something, who may start a run that performs them,
// and a simulation, which works everything out and performs none of them.
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '../config/database.js';
import { assertProjectAccess } from '../services/_access.js';
import { ForbiddenError, NotFoundError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';
import type { Run } from './scope.js';

/** What a flow step writes or sends that a run does not take back; null = nothing. */
export function sendsWhat(node: any): string | null {
  const d = node?.data || {}; const k = String(node?.type || d.kind || '').toLowerCase();
  if (k === 'dbwrite') return 'writes to a database';
  if (k === 'dblookup' && d.sql && !/^\s*(select|with)\b/i.test(String(d.sql))) return 'changes a database';
  if (k === 'http' && String(d.method || 'GET').toUpperCase() !== 'GET') return 'sends to another system';
  if ((k === 'notify' || k === 'notifystep') && d.url) return 'sends a message';
  if (k === 'decisionlog' && d.webhook) return 'sends the decision to another system';
  if (k === 'nextbestoffer' && d.record !== false) return 'records the offers it made';
  return null;
}

/** Running a test or a simulation changes no configuration: open to everyone who can open the project of what runs, unless it writes to another system.
 *  live: the run decides as the API does, so what is live counts as well as the draft. sends: asked instead, for a run of something else than these two. */
export async function mayRunTests(type: string, id: string, projectId: string | null | undefined, user: AuthUser, live = false, sends?: () => Promise<boolean>) {
  const own = projectId ?? (type === 'project' ? id : type === 'operation' ? (await prisma.apiOperation.findUnique({ where: { id }, select: { spec: { select: { projectId: true } } } }))?.spec.projectId
    : (await (await import('../services/access.service.js')).areaOf(type === 'flow' ? 'decision_flow' : type, id)).projectId);
  if (!own) throw new NotFoundError('Test');
  await assertProjectAccess(own, user);
  if (await (sends ? sends() : (await import('./testing.js')).testsReachOut(type, id, live))) await assertProjectAccess(own, user, 'write').catch(() => { throw new ForbiddenError('This writes to another system or sends something: it needs the editor role in the project'); });
}
/** Results somebody looks at (what a change does to a product, a check after a sign-off): the runs are real for a person who may start such
 *  a run, and a simulation for anybody else who can open the project. */
export async function lookAt<T>(type: string, id: string, projectId: string, user: AuthUser, left: Set<string>, fn: () => Promise<T>): Promise<T> {
  const real = await mayRunTests(type, id, projectId, user).then(() => true, e => { if (e instanceof ForbiddenError) return false; throw e; });
  return real ? fn() : rehearse(left, fn);
}
/** Many saved cases in one run ask the same as one by one: each thing they test, once. */
export async function mayRunCases(where: { projectId: string } | { suiteIds: { has: string } }, user: AuthUser) {
  const cases = await prisma.testCase.findMany({ where: { ...where, deletedAt: null }, select: { projectId: true, targetType: true, targetId: true, ruleId: true } });
  const targets = new Map(cases.filter(c => c.projectId).map(c => [`${c.projectId}|${c.targetType}|${c.targetId || c.ruleId}`, c]));
  for (const c of targets.values()) await mayRunTests(c.targetType || 'rule', String(c.targetId || c.ruleId || ''), c.projectId, user);
}

// ---------------------------------------------------------------- a simulation
const simulation = new AsyncLocalStorage<Set<string>>();
/** Set for everything a simulation reaches: sub-flows, products and rules called from a script too. */
export const rehearsing = () => !!simulation.getStore();
/** Run fn as a simulation. The steps that were not performed are added to `left`, for the person who reads the result. */
export const rehearse = <T>(left: Set<string>, fn: () => T): T => simulation.run(left, fn);
export function leaveOut(step: string, what: string) { simulation.getStore()?.add(`"${step}" ${what}`); }

/** A compiled product whose decisions are those of a simulation, made for the person who started it. */
export const rehearsed = (c: { decide: (input: any, o?: any) => Promise<any> }, run: Run, left: Set<string>) => ({ decide: (input: any, o?: any) => rehearse(left, () => c.decide(input, { ...o, run })) });
