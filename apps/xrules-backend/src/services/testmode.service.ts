// Testing aids for non-production installations: "Testing mode" and "Act as".
//
// Tenant settings (owner sets them; ignored where XRULES_ENV is PROD/PRODUCTION; default ON where XRULES_ENV is QA):
//   settings.testingMode          – tenant owners/admins and System Administrators may do every action in every
//                                   area, including approving their own requests; each bypass is audited.
//   settings.allowActAs           – owners/admins may switch the session to another tenant user (POST /auth/act-as).
//   settings.actAsApprovalsCount  – approvals done while acting count (default ON); OFF refuses them.
// Every audit row written during a request carries details.actAs / details.testingMode (see config/database.ts).
import { AsyncLocalStorage } from 'node:async_hooks';
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';

export interface Actor { userId: string; email: string }
interface Ctx { actor?: Actor; selfApproved?: string[] }
export const requestCtx = new AsyncLocalStorage<Ctx>();

export const isProd = () => ['PROD', 'PRODUCTION'].includes((process.env.XRULES_ENV || 'UAT').toUpperCase());

export interface TestFlags { testingMode: boolean; allowActAs: boolean; actAsApprovalsCount: boolean }
export async function flags(workspaceId: string): Promise<TestFlags> {
  if (isProd()) return { testingMode: false, allowActAs: false, actAsApprovalsCount: false };
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const s: any = w?.settings || {};
  // the QA installation starts with both on (owners can turn them off); every other environment starts with them off
  const dflt = (process.env.XRULES_ENV || '').toUpperCase() === 'QA';
  const on = (v: any) => v === undefined ? dflt : !!v;
  return { testingMode: on(s.testingMode), allowActAs: on(s.allowActAs), actAsApprovalsCount: s.actAsApprovalsCount !== false };
}

/** Tenant owner/admin or System Administrator (never while acting as someone else). */
export async function isAdminIn(workspaceId: string, userId: string) {
  const [m, u] = await Promise.all([
    prisma.workspaceMember.findFirst({ where: { workspaceId, userId }, select: { role: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { isSystemAdmin: true } }),
  ]);
  return !!m && (m.role === 'OWNER' || m.role === 'ADMIN' || !!u?.isSystemAdmin);
}

/** True when testing mode lets this admin skip a permission or separation-of-duty check. */
export async function adminBypass(user: AuthUser, workspaceId: string | null | undefined): Promise<boolean> {
  if (!workspaceId || isProd() || (user as any).actor) return false;
  if (!(await flags(workspaceId)).testingMode) return false;
  return isAdminIn(workspaceId, user.userId);
}

/** Record that a check was skipped; the next audit rows of this request say "self-approved in testing mode". */
export function noteBypass(what: string) {
  const c = requestCtx.getStore();
  if (c) (c.selfApproved ||= []).includes(what) || c.selfApproved!.push(what);
}

/** Separation of duties: true when the check may be skipped (testing-mode admin), and notes it. */
export async function sodBypass(user: AuthUser, workspaceId: string | null | undefined, what: string) {
  const ok = await adminBypass(user, workspaceId);
  if (ok) noteBypass(what);
  return ok;
}

/** Approvals done via act-as: refused when the tenant turned "act-as approvals count" off. */
export async function assertActAsApprovalAllowed(user: AuthUser, workspaceId: string | null | undefined) {
  const actor = (user as any).actor as Actor | undefined;
  if (!actor || !workspaceId) return;
  if (!(await flags(workspaceId)).actAsApprovalsCount) {
    const { ForbiddenError } = await import('../utils/errors.js');
    throw new ForbiddenError(`Approvals done via act-as do not count in this tenant (acting by ${actor.email})`);
  }
}

/** Fields added to every audit row written inside the current request. */
export function auditTags(): Record<string, any> | null {
  const c = requestCtx.getStore();
  if (!c || (!c.actor && !c.selfApproved?.length)) return null;
  return {
    ...(c.actor ? { actAs: { by: c.actor.email, byUserId: c.actor.userId } } : {}),
    ...(c.selfApproved?.length ? { testingMode: 'self-approved in testing mode', bypassed: c.selfApproved } : {}),
  };
}
