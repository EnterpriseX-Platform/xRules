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
import { pgBackend } from "./adapter-pg.mjs";
import { memoryBackend } from "./adapter-memory.mjs";
import { identifyPage, passwordPage, problemPage } from "./pages.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const log = (/** @type {Record<string, unknown>} */ o) => process.stdout.write(JSON.stringify({ t: new Date().toISOString(), ...o }) + "\n");
const need = (/** @type {string} */ k) => {
  const v = (process.env[k] || "").trim();
  if (!v) { log({ level: "error", msg: `${k} is not set` }); process.exit(1); }
  return v;
};

const issuer = need("IDP_ISSUER").replace(/\/$/, "");
const prefix = new URL(issuer).pathname.replace(/\/$/, "");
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

const provider = new Provider(issuer, /** @type {any} */ ({
  adapter: store.adapter,
  clients: CLIENTS,
  jwks: { keys: [jwk] },
  cookies: {
    keys: cookieKeys,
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
const oidc = provider.callback();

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
async function signin(req, res, uid) {
  let details;
  try { details = await provider.interactionDetails(req, res); } catch { send(res, 400, problemPage({ prefix, title: "This sign-in has expired", back: `${origin}/login` })); return; }
  if (details.uid !== uid) { send(res, 400, problemPage({ prefix, title: "This sign-in has expired", back: `${origin}/login` })); return; }
  const client = CLIENTS.find((/** @type {any} */ c) => c.client_id === details.params.client_id);
  const app = client?.client_name || "xRules";
  if (req.method === "GET") {
    const change = new URL(req.url || "/", "http://x").searchParams.get("change");
    send(res, 200, identifyPage({ prefix, uid, app, email: String(change ?? details.params.login_hint ?? "").slice(0, 200) }));
    return;
  }
  if (!sameOrigin(req)) { log({ level: "info", msg: "sign-in refused", reason: "cross_site" }); send(res, 403, problemPage({ prefix, title: "This sign-in was refused", back: `${origin}/login` })); return; }
  const f = await form(req);
  if (f.get("cancel")) { await provider.interactionFinished(req, res, { error: "access_denied", error_description: "cancelled" }, { mergeWithLastSubmission: false }); return; }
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
  const id = r.id && (await person(r.id)) ? r.id : null;
  if (!id) {
    attempts.get(key).push(Date.now());
    log({ level: "info", msg: "sign-in refused", reason: r.id ? "no_account" : r.reason });
    send(res, 401, passwordPage({ prefix, uid, app, email, error: "Wrong e-mail or password" }));
    return;
  }
  attempts.delete(key);
  log({ level: "info", msg: "signed in", client: details.params.client_id });
  await provider.interactionFinished(req, res, { login: { accountId: id, amr: ["pwd"] } }, { mergeWithLastSubmission: false });
}

const CSS = fs.readFileSync(path.join(here, "..", "static", "idp.css"));

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://x");
    if (url.pathname === "/healthz") {
      const ok = await store.ping();
      res.writeHead(ok ? 200 : 503, { "Content-Type": "application/json" }); res.end(JSON.stringify({ status: ok ? "ok" : "store down", store: backend.kind })); return;
    }
    if (oldPrefix && oldPrefix !== prefix && (url.pathname === oldPrefix || url.pathname.startsWith(oldPrefix + "/"))) {
      res.writeHead(308, { Location: `${origin}${prefix}${url.pathname.slice(oldPrefix.length)}${url.search}`, "Cache-Control": "no-store" }); res.end(); return;
    }
    if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) { res.writeHead(404); res.end(); return; }
    const rest = url.pathname.slice(prefix.length) || "/";
    if (rest === "/static/idp.css") { res.writeHead(200, { "Content-Type": "text/css", "Cache-Control": "public, max-age=3600" }); res.end(CSS); return; }
    const m = /^\/signin\/([A-Za-z0-9_-]{10,64})$/.exec(rest);
    if (m && (req.method === "GET" || req.method === "POST")) { await signin(req, res, m[1]); return; }
    if (rest === "/" ) { res.writeHead(303, { Location: `${origin}/login` }); res.end(); return; }
    // the protocol: oidc-provider, mounted under the issuer's path (as Express would: originalUrl kept, url stripped)
    /** @type {any} */ (req).originalUrl = req.url;
    req.url = rest + url.search;
    oidc(req, res);
  } catch (e) {
    log({ level: "error", msg: "request failed", error: e instanceof Error ? e.name : "error" });
    if (!res.headersSent) send(res, 500, problemPage({ prefix, title: "Something went wrong", back: `${origin}/login` }));
  }
});

await migrate();
setInterval(() => { store.sweep().catch(() => {}); }, 15 * 60_000).unref();
const port = Number(process.env.PORT || 4700);
server.listen(port, () => log({ level: "info", msg: "xRules IdP listening", port, issuer, clients: CLIENTS.map((/** @type {any} */ c) => c.client_id) }));
