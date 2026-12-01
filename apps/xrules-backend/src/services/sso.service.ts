// Single sign-on through an OpenID Connect provider (the built-in xRules IdP at /idp, or any OIDC IdP such as AD FS or Keycloak): code flow with PKCE,
// client_secret_basic, id_token checked against the provider's JWKS. Users are matched by e-mail (no account is
// created); the provider's groups/roles ride on the xRules token as `groups`, which Teams match against "AD groups".
// Configuration: system setting `sso` (Settings › Identity provider; the client secret is stored encrypted and never
// sent back), else the environment: SSO_ISSUER, SSO_CLIENT_ID, SSO_CLIENT_SECRET, SSO_LABEL, SSO_SCOPES, SSO_GROUPS_CLAIM.
import crypto from 'node:crypto';
import axios from 'axios';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { ValidationError } from '../utils/errors.js';
import { encrypt, decrypt } from './connections.service.js';
import { issueTokens } from './auth.service.js';

const KEY = 'sso';
type Stored = { enabled: boolean; label: string; issuer: string; clientId: string; secretEnc?: string | null; secretLast4?: string | null; scopes: string; groupsClaim: string; updatedAt?: string; updatedBy?: string };
export type SsoConfig = { source: 'settings' | 'environment'; enabled: boolean; label: string; issuer: string; clientId: string; clientSecret: string; scopes: string; groupsClaim: string };

const DEF_SCOPES = 'openid profile email roles';
const DEF_CLAIM = 'groups';

async function stored(): Promise<Stored | null> {
  const r = await prisma.systemSetting.findUnique({ where: { key: KEY } }).catch(() => null);
  return (r?.value as any) || null;
}

function fromEnv(): SsoConfig | null {
  const issuer = (process.env.SSO_ISSUER || '').trim();
  if (!issuer || !process.env.SSO_CLIENT_ID) return null;
  return { source: 'environment', enabled: process.env.SSO_ENABLED !== 'false', label: process.env.SSO_LABEL || 'Sign in with SSO', issuer: issuer.replace(/\/$/, ''),
    clientId: process.env.SSO_CLIENT_ID, clientSecret: process.env.SSO_CLIENT_SECRET || '', scopes: process.env.SSO_SCOPES || DEF_SCOPES, groupsClaim: process.env.SSO_GROUPS_CLAIM || DEF_CLAIM };
}

export async function config(): Promise<SsoConfig | null> {
  const s = await stored();
  if (s?.issuer && s.clientId) return { source: 'settings', enabled: !!s.enabled, label: s.label || 'Sign in with SSO', issuer: s.issuer, clientId: s.clientId,
    clientSecret: s.secretEnc ? decrypt(s.secretEnc) : '', scopes: s.scopes || DEF_SCOPES, groupsClaim: s.groupsClaim || DEF_CLAIM };
  return fromEnv();
}

/** Where the provider sends the browser back, and where the Studio lives. */
export function addresses() {
  const api = (process.env.XRULES_PUBLIC_API_URL || `http://localhost:${env.port}`).replace(/\/$/, '');
  const studio = (process.env.XRULES_PUBLIC_URL || (process.env.XRULES_PUBLIC_API_URL ? new URL(api).origin : 'http://localhost:3000')).replace(/\/$/, '');
  return { redirectUri: `${api}/auth/sso/callback`, studio, cookiePath: `${new URL(api).pathname.replace(/\/$/, '')}/auth/sso` };
}

/** Public: whether the login page shows the button. */
export async function publicInfo() {
  const c = await config();
  return { enabled: !!(c?.enabled && c.clientSecret), label: c?.label || '' };
}

/** Settings view (no secret). */
export async function view() {
  const s = await stored(); const e = fromEnv(); const a = addresses(); const c = await config();
  return {
    effective: { on: !!(c?.enabled && c.clientSecret), source: c?.source || null, issuer: c?.issuer || '', clientId: c?.clientId || '', label: c?.label || '' },
    enabled: !!s?.enabled, label: s?.label || 'Sign in with SSO', issuer: s?.issuer || '', clientId: s?.clientId || '', scopes: s?.scopes || DEF_SCOPES, groupsClaim: s?.groupsClaim || DEF_CLAIM,
    secret: s?.secretEnc ? `set · ${s.secretLast4 || '****'}` : 'not set', updatedAt: s?.updatedAt || null, updatedBy: s?.updatedBy || null,
    environment: e ? { issuer: e.issuer, clientId: e.clientId, secretSet: !!e.clientSecret } : null,
    redirectUri: a.redirectUri, postLogoutUri: `${a.studio}/login`,
  };
}

export async function save(body: any, userId: string, email: string) {
  const prev = await stored();
  const issuer = String(body?.issuer ?? prev?.issuer ?? '').trim().replace(/\/$/, '');
  if (issuer && !/^https:\/\/[^\s]+$/i.test(issuer) && !/^http:\/\/localhost/i.test(issuer)) throw new ValidationError('Issuer must start with https://');
  const n: Stored = {
    enabled: !!(body?.enabled ?? prev?.enabled), label: String(body?.label ?? prev?.label ?? '').trim().slice(0, 60) || 'Sign in with SSO', issuer,
    clientId: String(body?.clientId ?? prev?.clientId ?? '').trim(), scopes: String(body?.scopes ?? prev?.scopes ?? DEF_SCOPES).trim() || DEF_SCOPES,
    groupsClaim: String(body?.groupsClaim ?? prev?.groupsClaim ?? DEF_CLAIM).trim() || DEF_CLAIM, secretEnc: prev?.secretEnc ?? null, secretLast4: prev?.secretLast4 ?? null,
  };
  if (!n.scopes.split(/\s+/).includes('openid')) n.scopes = `openid ${n.scopes}`;
  if (typeof body?.clientSecret === 'string' && body.clientSecret.trim()) { n.secretEnc = encrypt(body.clientSecret.trim()); n.secretLast4 = body.clientSecret.trim().slice(-4); }
  if (body?.clearSecret) { n.secretEnc = null; n.secretLast4 = null; }
  if (n.enabled && (!n.issuer || !n.clientId || !n.secretEnc)) throw new ValidationError('Issuer, client ID and client secret are needed to turn sign-in on');
  const fields = ['enabled', 'label', 'issuer', 'clientId', 'scopes', 'groupsClaim'].filter(k => (prev as any)?.[k] !== (n as any)[k]);
  const secret = n.secretEnc !== (prev?.secretEnc ?? null) ? (n.secretEnc ? 'replaced' : 'cleared') : null;
  n.updatedAt = new Date().toISOString(); n.updatedBy = email;
  await prisma.systemSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: n as any }, update: { value: n as any } });
  const ws = await wsOf(userId);
  if (ws && (fields.length || secret)) await prisma.auditLog.create({ data: { workspaceId: ws, userId, action: 'system.sso.update', resource: 'member', resourceId: KEY, details: { fields, ...(secret && { clientSecret: secret }) } as any } }).catch(() => {});
  if (n.issuer) discovery.delete(n.issuer);
  return view();
}

const wsOf = async (userId: string) => (await prisma.workspaceMember.findFirst({ where: { userId }, select: { workspaceId: true }, orderBy: { createdAt: 'asc' } }))?.workspaceId;

// ---- protocol
const discovery = new Map<string, { at: number; doc: any }>();
async function discover(issuer: string) {
  const hit = discovery.get(issuer);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.doc;
  const { data } = await axios.get(`${issuer}/.well-known/openid-configuration`, { timeout: 8000 });
  if (String(data?.issuer).replace(/\/$/, '') !== issuer) throw new Error('Issuer in discovery does not match');
  discovery.set(issuer, { at: Date.now(), doc: data });
  return data;
}
const jwksCache = new Map<string, { at: number; keys: any[] }>();
async function keyFor(uri: string, kid?: string) {
  let c = jwksCache.get(uri);
  if (!c || Date.now() - c.at > 10 * 60_000 || (kid && !c.keys.some(k => k.kid === kid))) {
    const { data } = await axios.get(uri, { timeout: 8000 });
    c = { at: Date.now(), keys: data?.keys || [] }; jwksCache.set(uri, c);
  }
  const jwk = c.keys.find(k => (!kid || k.kid === kid) && (k.use || 'sig') === 'sig' && k.kty === 'RSA');
  if (!jwk) throw new Error('No signing key');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

const b64u = (b: Buffer) => b.toString('base64url');
const STATE_COOKIE = 'xr_sso';

/** Start: the provider's authorize address, and the cookie that binds the answer to this browser. */
/** The built-in IdP has one issuer per sign-in place: /{tenant}/idp, /admin/idp (an outside IdP keeps its one issuer). */
export function issuerFor(base: string, tenant?: string) {
  if (!tenant || !/^[a-z0-9][a-z0-9-]*$/.test(tenant)) return base;
  try { const u = new URL(base); if (u.pathname.replace(/\/$/, '') !== '/idp') return base; return `${u.origin}/${tenant}/idp`; } catch { return base; }
}

export async function start(next?: string, loginHint?: string, tenant?: string) {
  const c = await config();
  if (!c?.enabled || !c.clientSecret) throw new ValidationError('Single sign-on is not set up');
  const iss = issuerFor(c.issuer, tenant);
  const d = await discover(iss); const a = addresses();
  const verifier = b64u(crypto.randomBytes(32)); const state = b64u(crypto.randomBytes(16)); const nonce = b64u(crypto.randomBytes(16));
  const safeNext = next && /^\/(?!\/)[^\s]*$/.test(next) ? next : '';
  const q = new URLSearchParams({ response_type: 'code', client_id: c.clientId, redirect_uri: a.redirectUri, scope: c.scopes, state, nonce,
    code_challenge: b64u(crypto.createHash('sha256').update(verifier).digest()), code_challenge_method: 'S256' });
  if (loginHint && /^[^\s@]+@[^\s@]+$/.test(loginHint)) q.set('login_hint', loginHint);
  const cookie = jwt.sign({ s: state, n: nonce, v: verifier, x: safeNext, i: iss, t: iss !== c.issuer ? tenant : undefined }, env.jwtSecret, { expiresIn: '10m', audience: 'xrules-sso-state' });
  return { url: `${d.authorization_endpoint}?${q}`, cookie: `${STATE_COOKIE}=${cookie}; Path=${a.cookiePath}; HttpOnly; SameSite=Lax; Max-Age=600${a.redirectUri.startsWith('https') ? '; Secure' : ''}`, clear: clearCookie() };
}
/** The IdP's end-session address (client_id + post_logout_redirect_uri = the Studio's /login), or /login without SSO. */
export async function logoutUrl() {
  const c = await config(); const a = addresses();
  if (!c?.enabled || !c.clientSecret) return `${a.studio}/login`;
  const d = await discover(c.issuer);
  if (!d.end_session_endpoint) return `${a.studio}/login`;
  return `${d.end_session_endpoint}?${new URLSearchParams({ client_id: c.clientId, post_logout_redirect_uri: `${a.studio}/login` })}`;
}
export function clearCookie() { const a = addresses(); return `${STATE_COOKIE}=; Path=${a.cookiePath}; HttpOnly; SameSite=Lax; Max-Age=0`; }

function readCookie(header: string | undefined) {
  const m = (header || '').split(/;\s*/).find(p => p.startsWith(`${STATE_COOKIE}=`));
  return m ? m.slice(STATE_COOKIE.length + 1) : '';
}

const lower = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' && v ? [v] : []).map(x => String(x)).filter(Boolean);

/** Callback: swap the code, check the id_token, find the user by e-mail; returns a one-minute ticket for the Studio. */
export async function callback(q: { code?: string; state?: string; error?: string }, cookieHeader?: string) {
  if (q.error) return { error: q.error === 'access_denied' ? 'denied' : 'failed' };
  let st: any;
  try { st = jwt.verify(readCookie(cookieHeader), env.jwtSecret, { audience: 'xrules-sso-state' }); } catch { return { error: 'expired' }; }
  if (!q.code || !q.state || q.state !== st.s) return { error: 'expired' };
  const c = await config();
  if (!c?.enabled || !c.clientSecret) return { error: 'off' };
  // the issuer this sign-in started at (per tenant, or /admin/idp); only the built-in IdP's own places are accepted
  const iss = st.i && issuerFor(c.issuer, st.t) === st.i ? st.i : c.issuer;
  const d = await discover(iss); const a = addresses();
  let tok: any;
  try {
    const { data } = await axios.post(d.token_endpoint, new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: a.redirectUri, code_verifier: st.v }).toString(),
      { timeout: 10000, headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(c.clientId)}:${encodeURIComponent(c.clientSecret)}`).toString('base64') } });
    tok = data;
  } catch { return { error: 'failed' }; }
  let claims: any;
  try {
    const kid = (jwt.decode(tok.id_token, { complete: true }) as any)?.header?.kid;
    claims = jwt.verify(tok.id_token, await keyFor(d.jwks_uri, kid), { algorithms: ['RS256'], issuer: iss, audience: c.clientId });
    if (claims.nonce !== st.n) throw new Error('nonce');
  } catch { return { error: 'failed' }; }
  // claims may come only from userinfo for some providers
  if ((!claims.email || !(c.groupsClaim in claims)) && d.userinfo_endpoint && tok.access_token) {
    try { const { data } = await axios.get(d.userinfo_endpoint, { timeout: 8000, headers: { Authorization: `Bearer ${tok.access_token}` } }); if (data?.sub === claims.sub) claims = { ...data, ...claims }; } catch { /* id_token is enough */ }
  }
  const email = String(claims.email || '').trim();
  if (!email) return { error: 'no_email' };
  const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  if (!user) return { error: 'no_account', email };
  if (user.disabled) return { error: 'disabled', email };
  // signed in at a tenant's IdP: only that tenant's members; at /admin/idp: only platform operators
  if (st.t === 'admin' && !user.isSystemAdmin) return { error: 'no_account', email };
  if (st.t && st.t !== 'admin' && !(await prisma.workspaceMember.findFirst({ where: { userId: user.id, workspace: { slug: st.t } } }))) return { error: 'no_account', email };
  const groups = [...new Set([...lower(claims[c.groupsClaim]), ...(c.groupsClaim === 'groups' ? [...lower(claims.roles), ...lower(claims.org_role)] : [])])].slice(0, 200);
  const ws = await wsOf(user.id);
  if (ws) await prisma.auditLog.create({ data: { workspaceId: ws, userId: user.id, action: 'auth.sso.login', resource: 'member', resourceId: user.id, details: { issuer: iss, groups } as any } }).catch(() => {});
  const ticket = jwt.sign({ u: user.id, g: groups }, env.jwtSecret, { expiresIn: '60s', audience: 'xrules-sso-ticket' });
  return { ticket, next: st.x as string };
}

/** The Studio swaps the ticket for xRules tokens (the same shape as /auth/login). */
export async function exchange(ticket: string) {
  let t: any;
  try { t = jwt.verify(ticket, env.jwtSecret, { audience: 'xrules-sso-ticket' }); } catch { throw new ValidationError('Sign-in expired, try again'); }
  return issueTokens(t.u, { groups: t.g || [], sso: true });
}
