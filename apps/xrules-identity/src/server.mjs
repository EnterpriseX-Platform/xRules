// @ts-check
/**
 * xRules IdP: the OpenID Connect provider of an xRules installation (oidc-provider, OpenID certified). It signs in
 * the same accounts as the Studio (the users table: e-mail and bcrypt password) and tells the apps who the person is
 * and which teams they are in. Its protocol and its one sign-in page live under the issuer's path on the Studio's
 * host (QA: https://xrules.oneweb.tech/idp; the old /xrules-idp answers 308 to it, IDP_OLD_PREFIX).
 *
 * Environment (secrets come from the Secret xrules-idp, generated at deploy time and never printed):
 *   IDP_ISSUER            https://xrules.oneweb.tech/idp
 *   IDP_OLD_PREFIX        /xrules-idp (an earlier path, redirected; empty = none)
 *   DATABASE_URL          the xRules database (users, workspaces); the IdP store is its own schema xrules_identity
 *   IDP_SIGNING_KEY       RSA private key, PEM (RS256 id_tokens)
 *   IDP_COOKIE_KEYS       cookie signing keys, comma separated, newest first
 *   IDP_STORE_KEY         64 hex characters: the AES-256-GCM key of the stored payloads (comma separated for rotation)
 *   IDP_CLIENTS           JSON array of clients, or the single Studio client from:
 *   IDP_CLIENT_ID         xrules-studio
 *   IDP_CLIENT_SECRET     its secret (the Studio API has the same value as SSO_CLIENT_SECRET)
 *   IDP_REDIRECT_URIS     comma separated; default <issuer origin>/_studio/auth/sso/callback (and the old /xrules-api one for 90 days)
 *   IDP_STORE             postgres (default) or memory (one replica, a restart forgets every sign-in)
 *   PORT                  4700
 */
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Provider from "oidc-provider";
import pg from "pg";
import bcrypt from "bcryptjs";
import { createStore } from "./store.mjs";
import * as totp from "./totp.mjs";
import { pgBackend } from "./adapter-pg.mjs";
import { memoryBackend } from "./adapter-memory.mjs";
import { identifyPage, passwordPage, problemPage, codePage, enrolPage, setupPage } from "./pages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const log = (/** @type {Record<string, unknown>} */ o) => process.stdout.write(JSON.stringify({ t: new Date().toISOString(), ...o }) + "\n");
const need = (/** @type {string} */ k) => {
  const v = (process.env[k] || "").trim();
  if (!v) { log({ level: "error", msg: `${k} is not set` }); process.exit(1); }
  return v;
};

const issuer = need("IDP_ISSUER").replace(/\/$/, "");
const basePrefix = new URL(issuer).pathname.replace(/\/$/, "");
// operator sign-in codes: required | optional | off; production is always required
const OPERATOR_2FA = /^prod/i.test(process.env.XRULES_ENV || process.env.IDP_ENV || "") ? "required"
  : (["required", "optional", "off"].includes(String(process.env.OPERATOR_2FA || "").toLowerCase()) ? String(process.env.OPERATOR_2FA).toLowerCase() : "required");
const origin = new URL(issuer).origin;
const oldPrefix = (process.env.IDP_OLD_PREFIX ?? "/xrules-idp").replace(/\/$/, "");
const secure = issuer.startsWith("https://");

// ---- keys
const signing = crypto.createPrivateKey(need("IDP_SIGNING_KEY").replace(/\\n/g, "\n"));
const jwk = /** @type {any} */ (signing.export({ format: "jwk" }));
jwk.kid = crypto.createHash("sha256").update(JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n })).digest("base64url").slice(0, 16);
jwk.use = "sig"; jwk.alg = "RS256";
const cookieKeys = need("IDP_COOKIE_KEYS").split(",").map(s => s.trim()).filter(Boolean);
const storeKeys = need("IDP_STORE_KEY").split(",").map(s => Buffer.from(s.trim(), "hex"));

// ---- the xRules database
const db = new pg.Pool({ connectionString: need("DATABASE_URL"), max: 5, application_name: "xrules-identity", statement_timeout: 5000 });
db.on("error", () => log({ level: "warn", msg: "a database connection was lost" }));

async function migrate() {
  const sql = fs.readFileSync(path.join(here, "..", "migrations", "001_store.sql"), "utf8");
  await db.query(sql);
}

const backend = (process.env.IDP_STORE || "postgres") === "memory" ? memoryBackend() : pgBackend({ pool: db, log });
if (backend.kind === "memory") log({ level: "warn", msg: "IDP_STORE=memory: one replica only, a restart forgets every sign-in" });
const store = createStore({ backend, keys: storeKeys, log });

// ---- accounts: xRules users, their organization role and their teams (Settings › Teams)
/** @param {string} id */
async function person(id) {
  const { rows } = await db.query(`select id, email, name, disabled from users where id = $1`, [id]);
  const u = rows[0];
  if (!u || u.disabled) return null;
  const m = await db.query(
    `select m.role, w.slug, w.settings from workspace_members m join workspaces w on w.id = m."workspaceId"
      where m."userId" = $1 and not w.suspended order by m."createdAt" asc`, [id]);
  const roles = [...new Set(m.rows.map(r => String(r.role)))];
  const teams = new Set();
  for (const r of m.rows) {
    const a = r.settings?.access;
    if (!a?.enabled || !Array.isArray(a.teams)) continue;
    for (const t of a.teams) if (Array.isArray(t?.members) && t.members.includes(id) && t.name) teams.add(String(t.name));
  }
  return { id: u.id, email: u.email, name: u.name || u.email, roles, orgRole: m.rows[0] ? String(m.rows[0].role) : null, groups: [...teams] };
}

const DUMMY = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);
/** @param {string} email @param {string} password @returns {Promise<{ id: string | null, reason?: string }>} the user id, or why not (logged, never shown) */
async function checkPassword(email, password) {
  const { rows } = await db.query(`select id, password, disabled from users where lower(email) = lower($1) limit 1`, [email]);
  const u = rows[0];
  // compare against a dummy hash when there is no user, so the answer takes the same time
  const ok = await bcrypt.compare(password, u?.password || DUMMY);
  if (!u) return { id: null, reason: "unknown_user" };
  if (!u.password) return { id: null, reason: "no_password_set" };
  if (!ok) return { id: null, reason: "wrong_password" };
  if (u.disabled) return { id: null, reason: "disabled" };
  return { id: u.id };
}

// ---- clients
function clients() {
  if (process.env.IDP_CLIENTS) return JSON.parse(process.env.IDP_CLIENTS);
  const redirects = (process.env.IDP_REDIRECT_URIS || `${origin}/_studio/auth/sso/callback,${origin}/xrules-api/auth/sso/callback`).split(",").map(s => s.trim()).filter(Boolean);
  return [{
    client_id: process.env.IDP_CLIENT_ID || "xrules-studio",
    client_secret: need("IDP_CLIENT_SECRET"),
    client_name: "xRules Studio",
    redirect_uris: redirects,
    post_logout_redirect_uris: [`${origin}/login`],
    grant_types: ["authorization_code"],
    response_types: ["code"],
    token_endpoint_auth_method: "client_secret_basic",
    scope: "openid profile email roles",
  }];
}
const CLIENTS = clients();
const SCOPES = ["openid", "profile", "email", "roles"];
const CLAIMS = { openid: ["sub"], profile: ["name"], email: ["email", "email_verified"], roles: ["groups", "roles", "org_role"] };

// ---- one OpenID provider per sign-in place: /idp (any user), /{tenant}/idp (that tenant's members, issuer per tenant),
// /admin/idp (platform operators). Same keys, store and client; created on first use.
/** @param {string} scope "" | tenant code | "admin" */
function makeProvider(scope) {
  const prefix = scope ? `/${scope}/idp` : basePrefix;
  const iss = `${origin}${prefix}`;
  const provider = new Provider(iss, /** @type {any} */ ({
  adapter: store.adapter,
  clients: CLIENTS,
  jwks: { keys: [jwk] },
  cookies: {
    keys: cookieKeys,
    // each sign-in place keeps its own session: a tenant sign-in never counts at another tenant or at /admin/idp
    names: { session: `_session${scope ? "_" + scope : ""}`, interaction: `_interaction${scope ? "_" + scope : ""}`, resume: `_interaction_resume${scope ? "_" + scope : ""}` },
    long: { httpOnly: true, sameSite: "lax", secure },
    short: { httpOnly: true, sameSite: "lax", secure },
  },
  routes: { authorization: "/auth", token: "/token", userinfo: "/me", jwks: "/jwks", end_session: "/session/end" },
  responseTypes: ["code"],
  pkce: { required: () => true },
  scopes: SCOPES,
  claims: CLAIMS,
  conformIdTokenClaims: false,
  clientBasedCORS: () => false,
  clientAuthMethods: ["client_secret_basic"],
  enabledJWA: { idTokenSigningAlgValues: ["RS256"] },
  features: {
    devInteractions: { enabled: false },
    rpInitiatedLogout: { enabled: true, logoutSource: async (/** @type {any} */ ctx, /** @type {string} */ form) => { ctx.body = problemPage({ prefix, title: "Signing out", form }); } },
    revocation: { enabled: false },
    introspection: { enabled: false },
    registration: { enabled: false },
    claimsParameter: { enabled: true },
    userinfo: { enabled: true },
  },
  ttl: { AccessToken: 600, AuthorizationCode: 60, IdToken: 600, Interaction: 900, Session: 12 * 3600, Grant: 12 * 3600 },
  interactions: { url: (/** @type {any} */ _ctx, /** @type {any} */ i) => `${prefix}/signin/${i.uid}` },
  findAccount: async (/** @type {any} */ _ctx, /** @type {string} */ id) => {
    const p = await person(id);
    if (!p) return undefined;
    return {
      accountId: p.id,
      claims: async () => ({ sub: p.id, name: p.name, email: p.email, email_verified: true, groups: p.groups, roles: p.roles, org_role: p.orgRole }),
    };
  },
  // first-party clients only: no consent step, the grant holds every scope and claim the client lists
  async loadExistingGrant(/** @type {any} */ ctx) {
    const accountId = ctx.oidc.session.accountId;
    if (!accountId) return undefined;
    const clientId = ctx.oidc.client.clientId;
    const existing = ctx.oidc.session.grantIdFor(clientId);
    if (existing) {
      const g = await ctx.oidc.provider.Grant.find(existing);
      if (g && g.accountId === accountId) return g;
    }
    const g = new ctx.oidc.provider.Grant({ clientId, accountId });
    g.addOIDCScope(String(ctx.oidc.client.scope || SCOPES.join(" ")));
    g.addOIDCClaims(Object.values(CLAIMS).flat());
    await g.save();
    return g;
  },
  renderError: async (/** @type {any} */ ctx, /** @type {any} */ out) => {
    ctx.type = "html";
    ctx.body = problemPage({ prefix, title: out?.error === "server_error" ? "Something went wrong" : "This sign-in link is not valid", back: `${origin}/login` });
  },
}));
  provider.proxy = true;
for (const ev of ["server_error", "authorization.error", "grant.error"]) {
  /** @type {any} */ (provider).on(ev, (/** @type {any} */ ...a) => { const e = a.find(x => x instanceof Error); log({ level: "warn", msg: `oidc ${ev}`, error: e?.name, code: e?.error }); });
}
  return { provider, oidc: provider.callback(), prefix, issuer: iss, scope };
}
/** @type {Map<string, any>} */
const providers = new Map();
/** @param {string} scope */
async function providerFor(scope) {
  if (providers.has(scope)) return providers.get(scope);
  if (scope && scope !== "admin") {
    const { rows } = await db.query(`select 1 from workspaces where slug = $1 and not suspended`, [scope]);
    if (!rows.length) return null;
  }
  const p = makeProvider(scope); providers.set(scope, p); return p;
}
/** May this account sign in here? (tenant: a member; admin: a platform operator) @param {string} scope @param {string} id */
async function allowedIn(scope, id) {
  if (!scope) return true;
  if (scope === "admin") { const { rows } = await db.query(`select 1 from users where id = $1 and "isSystemAdmin"`, [id]); return rows.length > 0; }
  const { rows } = await db.query(`select 1 from workspace_members m join workspaces w on w.id = m."workspaceId" where m."userId" = $1 and w.slug = $2`, [id, scope]);
  return rows.length > 0;
}


// ---- the sign-in page
/** @param {http.IncomingMessage} req */
async function form(req) {
  let body = "";
  for await (const c of req) { body += c; if (body.length > 16_384) throw new Error("too large"); }
  return new URLSearchParams(body);
}
/** @param {http.ServerResponse} res @param {number} status @param {string} html */
function send(res, status, html) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "same-origin", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": `default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self' ${origin}; frame-ancestors 'none'; base-uri 'none'`,
  });
  res.end(html);
}
/** Same-origin POST only (the form sits behind the interaction cookie, which is SameSite=Lax). @param {http.IncomingMessage} req */
// Origin is "null" on a form POST from a page with Referrer-Policy no-referrer, so Sec-Fetch-Site decides when sent
const sameOrigin = (req) => { const o = req.headers.origin; const s = req.headers["sec-fetch-site"]; if (s) return s === "same-origin" && (!o || o === "null" || o === origin); return !o || o === origin; };

const attempts = new Map();
/** at most 10 failed tries per address and e-mail in 10 minutes @param {string} key */
function limited(key) {
  const now = Date.now(); const a = (attempts.get(key) || []).filter((/** @type {number} */ t) => now - t < 600_000);
  attempts.set(key, a); return a.length >= 10;
}

/** @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {string} uid */
async function signin(req, res, uid, P) {
  const { provider, prefix, scope } = P;
  let details;
  try { details = await provider.interactionDetails(req, res); } catch { send(res, 400, problemPage({ prefix, title: "This sign-in has expired", back: `${origin}/login` })); return; }
  if (details.uid !== uid) { send(res, 400, problemPage({ prefix, title: "This sign-in has expired", back: `${origin}/login` })); return; }
  const client = CLIENTS.find((/** @type {any} */ c) => c.client_id === details.params.client_id);
  const app = client?.client_name || "xRules";
  if (req.method === "GET") {
    const change = new URL(req.url || "/", "http://x").searchParams.get("change");
    const hint = String(details.params.login_hint ?? "").slice(0, 200);
    // an e-mail already given (the root page's e-mail step) goes straight to the password; Change shows step 1 again
    if (change == null && /^[^\s@]+@[^\s@]+$/.test(hint)) { send(res, 200, passwordPage({ prefix, uid, app, email: hint })); return; }
    send(res, 200, identifyPage({ prefix, uid, app, email: String(change ?? hint).slice(0, 200) }));
    return;
  }
  if (!sameOrigin(req)) { log({ level: "info", msg: "sign-in refused", reason: "cross_site" }); send(res, 403, problemPage({ prefix, title: "This sign-in was refused", back: `${origin}/login` })); return; }
  const f = await form(req);
  if (f.get("cancel")) { await provider.interactionFinished(req, res, { error: "access_denied", error_description: "cancelled" }, { mergeWithLastSubmission: false }); return; }
  if (scope === "admin" && (f.get("step") === "code" || f.get("step") === "enrol" || f.get("step") === "skip")) { await secondStep(req, res, P, uid, details, f); return; }
  const email = String(f.get("email") || "").trim().slice(0, 200);
  // step 1: any well-formed e-mail goes on to the password, so the page never tells which accounts exist
  if (f.get("step") === "identify") {
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) { send(res, 400, identifyPage({ prefix, uid, app, email, error: "Enter your e-mail address" })); return; }
    send(res, 200, passwordPage({ prefix, uid, app, email }));
    return;
  }
  const password = String(f.get("password") || "");
  if (!email) { send(res, 400, identifyPage({ prefix, uid, app })); return; }
  const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
  const key = `${ip}|${email.toLowerCase()}`;
  if (limited(key)) { log({ level: "info", msg: "sign-in refused", reason: "rate_limited" }); send(res, 429, passwordPage({ prefix, uid, app, email, error: "Too many tries, wait a few minutes" })); return; }
  const r = password ? await checkPassword(email, password) : { id: null, reason: "no_password" };
  const id = r.id && (await person(r.id)) && (await allowedIn(scope, r.id)) ? r.id : null;
  if (!id) {
    attempts.get(key).push(Date.now());
    log({ level: "info", msg: "sign-in refused", reason: r.id ? "no_account" : r.reason });
    send(res, 401, passwordPage({ prefix, uid, app, email, error: "Wrong e-mail or password" }));
    return;
  }
  attempts.delete(key);
  // platform operators: a code from an authenticator app as well (OPERATOR_2FA: required | optional | off).
  // An unconfirmed key is never stored: each setup screen shows a new one until a code confirms it.
  if (scope === "admin" && OPERATOR_2FA !== "off") {
    const secret = await totpSecret(id);
    const pending = totp.seal(sealKey, { uid, id, email, exp: Date.now() + 5 * 60_000, ...(secret ? {} : { enrol: totp.newSecret() }) });
    if (secret) { send(res, 200, codePage({ prefix, uid, pending, email })); return; }
    const p = totp.unseal(sealKey, pending);
    send(res, 200, enrolPage({ prefix, uid, pending, email, secret: p.enrol, uri: totp.otpauth(p.enrol, email), canSkip: OPERATOR_2FA === "optional" })); return;
  }
  log({ level: "info", msg: "signed in", client: details.params.client_id });
  await provider.interactionFinished(req, res, { login: { accountId: id, amr: ["pwd"] } }, { mergeWithLastSubmission: false });
}

/** Step 3 for operators: check the code (or confirm enrolment), then finish. */
async function secondStep(req, res, P, uid, details, f) {
  const { provider, prefix } = P;
  const p = totp.unseal(sealKey, String(f.get("pending") || ""));
  if (!p || p.uid !== uid || p.exp < Date.now()) { send(res, 400, problemPage({ prefix, title: "This sign-in has expired", back: `${origin}/admin/idp` })); return; }
  const key = `totp|${p.id}`;
  if (limited(key)) { send(res, 429, problemPage({ prefix, title: "Too many tries, wait a few minutes", back: `${origin}/admin/idp` })); return; }
  const given = String(f.get("code") || "");
  if (f.get("step") === "skip") {
    if (OPERATOR_2FA !== "optional" || !p.enrol) { send(res, 403, problemPage({ prefix, title: "Sign-in codes are required", back: `${origin}/admin/idp` })); return; }
    log({ level: "info", msg: "operator skipped sign-in codes" });
    await provider.interactionFinished(req, res, { login: { accountId: p.id, amr: ["pwd"] } }, { mergeWithLastSubmission: false });
    return;
  }
  if (f.get("step") === "enrol") {
    if (!p.enrol || !totp.verify(p.enrol, given)) { attempts.get(key).push(Date.now()); send(res, 401, enrolPage({ prefix, uid, pending: String(f.get("pending")), email: p.email, secret: p.enrol, uri: totp.otpauth(p.enrol, p.email), error: "That code is not right" })); return; }
    await saveTotpSecret(p.id, p.enrol);
    log({ level: "info", msg: "operator enrolled sign-in codes" });
  } else {
    const secret = await totpSecret(p.id);
    if (!secret || !totp.verify(secret, given)) { attempts.get(key).push(Date.now()); send(res, 401, codePage({ prefix, uid, pending: String(f.get("pending")), email: p.email, error: "That code is not right" })); return; }
  }
  attempts.delete(key);
  log({ level: "info", msg: "signed in", client: details.params.client_id, amr: "pwd+otp" });
  await provider.interactionFinished(req, res, { login: { accountId: p.id, amr: ["pwd", "otp"] } }, { mergeWithLastSubmission: false });
}

// operator code secrets: sealed with the store key, kept in system_settings (key operator-totp:<user id>)
const sealKey = crypto.createHash("sha256").update(storeKeys[0]).update("operator-totp").digest();
/** @param {string} id */
async function totpSecret(id) {
  const { rows } = await db.query(`select value from system_settings where key = $1`, [`operator-totp:${id}`]);
  const v = rows[0]?.value; return v?.sealed ? totp.unseal(sealKey, v.sealed)?.secret || null : null;
}
/** @param {string} id @param {string} secret */
async function saveTotpSecret(id, secret) {
  await db.query(`insert into system_settings (key, value, "updatedAt") values ($1, $2, now()) on conflict (key) do update set value = excluded.value, "updatedAt" = now()`,
    [`operator-totp:${id}`, JSON.stringify({ sealed: totp.seal(sealKey, { secret }), at: new Date().toISOString() })]);
}

// one-time setup links (made by /admin › Operators): system_settings key operator-setup:<sha256 of token>
/** @param {http.IncomingMessage} req @param {http.ServerResponse} res @param {any} P @param {string} token */
async function setup(req, res, P, token) {
  const { prefix } = P;
  const k = `operator-setup:${crypto.createHash("sha256").update(token).digest("hex")}`;
  const { rows } = await db.query(`select value from system_settings where key = $1`, [k]);
  const v = rows[0]?.value;
  const u = v && Date.parse(v.expiresAt) > Date.now() ? (await db.query(`select id, email from users where id = $1`, [v.userId])).rows[0] : null;
  if (!u) { send(res, 400, problemPage({ prefix, title: "This setup link is not valid any more", back: `${origin}/admin/idp` })); return; }
  if (req.method === "GET") { send(res, 200, setupPage({ prefix, token, email: u.email })); return; }
  if (!sameOrigin(req)) { send(res, 403, problemPage({ prefix, title: "This request was refused", back: `${origin}/admin/idp` })); return; }
  const f = await form(req);
  const pw = String(f.get("password") || ""); const again = String(f.get("again") || "");
  if (pw.length < 12) { send(res, 400, setupPage({ prefix, token, email: u.email, error: "At least 12 characters" })); return; }
  if (pw !== again) { send(res, 400, setupPage({ prefix, token, email: u.email, error: "The two passwords are not the same" })); return; }
  await db.query(`update users set password = $1 where id = $2`, [await bcrypt.hash(pw, 10), u.id]);
  await db.query(`delete from system_settings where key = $1`, [k]);
  log({ level: "info", msg: "operator set a password with a setup link" });
  res.writeHead(303, { Location: `${origin}/admin/idp?login_hint=${encodeURIComponent(u.email)}`, "Cache-Control": "no-store" }); res.end();
}

const CSS = fs.readFileSync(path.join(here, "..", "static", "idp.css"));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://x");
    if (url.pathname === "/healthz") {
      const ok = await store.ping();
      res.writeHead(ok ? 200 : 503, { "Content-Type": "application/json" }); res.end(JSON.stringify({ status: ok ? "ok" : "store down", store: backend.kind })); return;
    }
    if (oldPrefix && oldPrefix !== basePrefix && (url.pathname === oldPrefix || url.pathname.startsWith(oldPrefix + "/"))) {
      res.writeHead(308, { Location: `${origin}${basePrefix}${url.pathname.slice(oldPrefix.length)}${url.search}`, "Cache-Control": "no-store" }); res.end(); return;
    }
    // /idp, /{tenant}/idp, /admin/idp
    const pm = /^(?:\/([a-z0-9][a-z0-9-]*))?\/idp(?=\/|$)/.exec(url.pathname);
    if (!pm || (basePrefix !== "/idp" && !pm[1] && url.pathname !== basePrefix && !url.pathname.startsWith(basePrefix + "/"))) { res.writeHead(404); res.end(); return; }
    const P = await providerFor(pm[1] || "");
    if (!P) { res.writeHead(404); res.end(); return; }
    const { prefix, oidc } = P;
    const rest = url.pathname.slice(prefix.length) || "/";
    if (rest === "/static/idp.css") { res.writeHead(200, { "Content-Type": "text/css", "Cache-Control": "public, max-age=3600" }); res.end(CSS); return; }
    const m = /^\/signin\/([A-Za-z0-9_-]{10,64})$/.exec(rest);
    if (m && (req.method === "GET" || req.method === "POST")) { await signin(req, res, m[1], P); return; }
    const su = /^\/setup\/([A-Za-z0-9_-]{32,64})$/.exec(rest);
    if (su && pm[1] === "admin" && (req.method === "GET" || req.method === "POST")) { await setup(req, res, P, su[1]); return; }
    if (rest === "/") {
      // /{tenant}/idp starts the Studio's sign-in against this place (next and login_hint passed on)
      const q = new URLSearchParams();
      for (const k of ["next", "login_hint"]) { const v = url.searchParams.get(k); if (v) q.set(k, v.slice(0, 300)); }
      if (pm[1]) q.set("tenant", pm[1]);
      res.writeHead(303, { Location: `${origin}/_studio/auth/sso/start?${q}`, "Cache-Control": "no-store" }); res.end(); return;
    }
    // the protocol: oidc-provider, mounted under the issuer's path (as Express would: originalUrl kept, url stripped)
    /** @type {any} */ (req).originalUrl = req.url;
    req.url = rest + url.search;
    oidc(req, res);
  } catch (e) {
    log({ level: "error", msg: "request failed", error: e instanceof Error ? e.name : "error" });
    if (!res.headersSent) send(res, 500, problemPage({ prefix: basePrefix, title: "Something went wrong", back: `${origin}/login` }));
  }
});

await migrate();
setInterval(() => { store.sweep().catch(() => {}); }, 15 * 60_000).unref();
const port = Number(process.env.PORT || 4700);
server.listen(port, () => log({ level: "info", msg: "xRules IdP listening", port, issuer, perTenant: true, clients: CLIENTS.map((/** @type {any} */ c) => c.client_id) }));
