// Some things are not of one area: a missing word is made while writing any rule, a folder holds rules and flows of several
// areas, a saved scenario is tried on all of them. Whoever may change something in one of the areas may change these.
import { ValidationError } from '../utils/errors.js';
import { assertEditItem, assertProjectAccess } from './_access.js';
import { assertTeam, getConfig, type Area } from './access.service.js';
import { assertEditable } from './lock.js';
import { assertNotFrozen } from './freeze.js';
import type { AuthUser } from '../middleware/auth.js';

/** Where rules are written. */
export const RULE_AREAS: Area[] = ['products', 'shared_rules', 'models'];
export const WORK_AREAS: Area[] = [...RULE_AREAS, 'integration'];

/** The project role, then the right to edit in at least one of the areas (an organization's own areas count as the one they stand for). */
export async function assertEditAny(projectId: string, user: AuthUser, areas: Area[]) {
  const p = await assertProjectAccess(projectId, user, 'write');
  const own = (await getConfig(p.workspaceId)).model.areas.filter(a => areas.includes(a.base)).map(a => a.key as Area);
  let why: unknown;
  for (const a of [...areas, ...own]) { try { await assertTeam(user, a, 'edit', { projectId: p.id, workspaceId: p.workspaceId }); return p; } catch (e) { why ||= e; } }
  throw why;
}

/** Asked before a job that writes several things: may this person change this rule now (the right on it, nobody else's lock, no open approval, no freeze)?
 *  updateRule asks the same, but by then the first half of the job would be written. */
export async function assertRuleChange(r: { id: string; projectId: string; locked?: boolean; lockedById?: string | null; reviewState?: string | null }, user: AuthUser) {
  await assertEditItem('rule', r.id, user);
  if (r.locked && r.lockedById !== user.userId) throw new ValidationError('Rule is locked. Unlock it before editing.');
  assertEditable(r, 'This rule');
  await assertNotFrozen(r.projectId, user);
}
