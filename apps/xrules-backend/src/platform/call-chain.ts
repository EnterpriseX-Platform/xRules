// Calls between rules, flows and products while one request runs: how deep they may go, and whose they may be.
// The chain lives with the request (AsyncLocalStorage), so it holds through Parallel, For each, sub-flows and scripts.
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '../config/database.js';
import { AppError } from '../utils/errors.js';

type Link = { kind: 'rule' | 'flow' | 'product'; id: string; name: string };
const chain = new AsyncLocalStorage<Link[]>();

/**
 * How many rules, flows and products may call one another in a row. The longest chain the designers lead to is an API flow, its
 * product, a flow step, a rule flow, a script and the rule it calls: 6. 20 leaves room for flows cut into sub-flows and still
 * stops long before memory or the caller's patience ends. Only what calls something else counts, not a table or a calculation.
 */
export const MAX_CALL_DEPTH = 20;

/** Rules or flows that call each other in a circle, or too many in a row: the content has to change, so a step never tries it again. */
export const isCallLoop = (e: any) => e?.code === 'CALL_LOOP' || e?.code === 'CALL_TOO_DEEP';
/** A rule, flow, product or offer set named in the content that this organization does not have. It never says whether another one has it. */
export class UnknownReferenceError extends AppError {
  constructor(what: string, ref: string) { super('UNKNOWN_REFERENCE', `${what} '${ref}' not found in this organization`, 500); }
}

/** Run what this rule, flow or product does, as a link of the chain that led here. */
export function enterCall<T>(link: Link, fn: () => T): T {
  const before = chain.getStore() || [];
  const names = (ls: Link[]) => ls.map(l => l.name).join(' → ');
  const at = link.id ? before.findIndex(l => l.kind === link.kind && l.id === link.id) : -1;
  // refused at the first repeat: with a For each inside, a circle multiplies long before it is deep
  if (at >= 0) throw new AppError('CALL_LOOP', `The ${link.kind} "${link.name}" ends up calling itself: ${names([...before.slice(at), link])}`, 500);
  if (before.length >= MAX_CALL_DEPTH) throw new AppError('CALL_TOO_DEEP', `More than ${MAX_CALL_DEPTH} rules and flows call one another in a row: ${names([...before, link])}`, 500);
  return chain.run([...before, link], fn);
}

const WHAT = { topic: 'Product', model: 'Offer set' } as const;
const known = new Map<string, { at: number; name: string }>();
/** The name of a product or offer set a step names by id, once it is known to belong to the same organization as the caller's project. */
export async function ownItem(kind: keyof typeof WHAT, projectId: string | undefined, id: string): Promise<string> {
  const key = `${projectId}|${kind}|${id}`; const hit = known.get(key);
  if (hit && Date.now() - hit.at < 30_000) return hit.name;
  const row: any = projectId ? await (prisma as any)[kind].findUnique({ where: { id }, select: { projectId: true, name: true } }) : null;
  const org = async (pid: string) => (await prisma.project.findUnique({ where: { id: pid }, select: { workspaceId: true } }))?.workspaceId;
  if (!row || (row.projectId !== projectId && (await org(row.projectId)) !== (await org(projectId!)))) throw new UnknownReferenceError(WHAT[kind], id);
  if (known.size > 5000) known.clear();
  known.set(key, { at: Date.now(), name: row.name });
  return row.name;
}
