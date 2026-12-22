import { test } from "node:test";
import assert from "node:assert/strict";
import bcrypt from "bcryptjs";
import { findAccount, checkPassword, needsCode, refusal } from "../accounts.mjs";
import { signinPage } from "../pages.mjs";

const pw = bcrypt.hashSync("right-password", 4);
const users = [
  { id: "1", email: "Rin@one.example", password: pw, disabled: false, tenants: ["one"], operator: false },
  { id: "2", email: "sam@one.example", password: pw, disabled: false, tenants: ["one"], operator: false },
  { id: "3", email: "sam@two.example", password: pw, disabled: false, tenants: ["two"], operator: true },
  { id: "4", email: "gone@one.example", password: pw, disabled: true, tenants: ["one"], operator: false },
  { id: "5", email: "sso@one.example", password: null, disabled: false, tenants: ["one"], operator: false },
];
// answers the two queries of accounts.mjs from the list above, by what the SQL asks for
const db = { query: async (sql, [typed, tenant]) => {
  if (sql.includes("where lower(email)")) return { rows: users.filter(u => u.email.toLowerCase() === typed.toLowerCase()).slice(0, 1) };
  return { rows: users.filter(u => u.email.toLowerCase().split("@")[0] === typed.toLowerCase() && !u.disabled
    && (!sql.includes('"isSystemAdmin"') || u.operator) && (!sql.includes("workspace_members") || u.tenants.includes(tenant))).slice(0, 2) };
} };

test("an e-mail or a username names the account, in any letter case", async () => {
  assert.equal((await findAccount(db, "rin@ONE.example", "")).id, "1");
  assert.equal((await findAccount(db, "RIN", "")).id, "1");
  assert.equal(await findAccount(db, "nobody", ""), null);
});
test("a username two people have names nobody at the common address, and the right person at their own organization", async () => {
  assert.equal(await findAccount(db, "sam", ""), null);
  assert.equal((await findAccount(db, "sam", "one")).id, "2");
  assert.equal((await findAccount(db, "sam", "admin")).id, "3");
});
test("only the right password of a live account signs in", async () => {
  const id = async (who, p) => (await checkPassword(await findAccount(db, who, ""), p)).id;
  assert.equal(await id("rin", "right-password"), "1");
  assert.equal(await id("rin", "wrong"), null);
  assert.equal(await id("nobody", "right-password"), null);
  assert.equal(await id("gone@one.example", "right-password"), null);
  assert.equal(await id("sso@one.example", ""), null);
});
test("an operator's code is asked for wherever they sign in", () => {
  const ask = (o) => needsCode({ mode: "required", operator: true, enrolled: false, scope: "", ...o });
  assert.equal(ask({}), true); assert.equal(ask({ scope: "one" }), true);
  assert.equal(ask({ operator: false }), false); assert.equal(ask({ mode: "off", scope: "admin" }), false);
  assert.equal(ask({ mode: "optional" }), false); assert.equal(ask({ mode: "optional", enrolled: true }), true);
  assert.equal(ask({ mode: "optional", scope: "admin" }), true);
});
test("one screen holds both fields and one button; a refusal says the same for every reason and escapes what was typed", () => {
  const html = signinPage({ prefix: "/idp", uid: "u", app: "xRules", email: '"><script>', error: refusal("rin") });
  assert.match(html, /name="email"/); assert.match(html, /name="password"/);
  assert.equal(html.match(/<button/g).length, 1); assert.doesNotMatch(html, /<script>|Continue/);
  assert.notEqual(refusal("rin"), refusal("rin@one.example"));
});
