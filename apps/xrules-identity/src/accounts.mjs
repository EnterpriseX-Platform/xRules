// @ts-check
// Which xRules account a typed username or e-mail names, and whether the password is right.
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

const DUMMY = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);
/** @typedef {{ query: (sql: string, args: any[]) => Promise<{ rows: any[] }> }} Db */

/**
 * A full e-mail names one account. A username is the part before the @, and names an account only when exactly one
 * account of this sign-in place has it (scope: "" every account, "admin" operators, else that tenant's members).
 * @param {Db} db @param {string} typed @param {string} scope
 */
export async function findAccount(db, typed, scope) {
  if (typed.includes("@")) return (await db.query(`select id, email, password, disabled from users where lower(email) = lower($1) limit 1`, [typed])).rows[0] || null;
  const here = !scope ? "" : scope === "admin" ? ` and "isSystemAdmin"`
    : ` and exists (select 1 from workspace_members m join workspaces w on w.id = m."workspaceId" where m."userId" = users.id and w.slug = $2)`;
  const { rows } = await db.query(`select id, email, password, disabled from users where split_part(lower(email), '@', 1) = lower($1) and not disabled${here} limit 2`,
    !scope || scope === "admin" ? [typed] : [typed, scope]);
  return rows.length === 1 ? rows[0] : null;
}

/** The user id, or why not (logged, never shown). @param {any} account @param {string} password @returns {Promise<{ id: string | null, reason?: string }>} */
export async function checkPassword(account, password) {
  // compare against a dummy hash when there is no account, so the answer takes the same time
  const ok = await bcrypt.compare(password, account?.password || DUMMY);
  if (!account) return { id: null, reason: "unknown_user" };
  if (!account.password) return { id: null, reason: "no_password_set" };
  if (!ok) return { id: null, reason: "wrong_password" };
  if (account.disabled) return { id: null, reason: "disabled" };
  return { id: account.id };
}

/**
 * Does this sign-in need the operator's authenticator code? Wherever an operator signs in, not only at /admin/idp:
 * required = always; optional = once set up, and the setup screen is offered at /admin/idp only.
 * @param {{ mode: string, operator: boolean, enrolled: boolean, scope: string }} o
 */
export function needsCode({ mode, operator, enrolled, scope }) {
  if (!operator || mode === "off") return false;
  return mode === "required" || enrolled || scope === "admin";
}

/** The one line shown for a refused sign-in: the same for every reason. @param {string} typed */
export const refusal = (typed) => typed && !typed.includes("@") ? "Username or password is incorrect. Try your full e-mail." : "Username or password is incorrect.";
