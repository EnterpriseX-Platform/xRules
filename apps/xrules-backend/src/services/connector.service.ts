// Sign-in connector per organization (tenant): people already signed in to an outside portal (an OpenID Connect
// provider such as Keycloak, usually behind an oauth2-proxy gateway) open xRules with that same sign-in.
//  - The portal's access token is taken from the gateway: the forwarded header (X-Forwarded-Access-Token, when xRules
//    sits behind the gateway) or by asking the gateway's sign-in check (oauth2-proxy /oauth2/auth) with the browser's
//    cookies. Either way the token is trusted only on its signature (issuer JWKS), expiry, issuer and an allowed client.
//  - The person is found by e-mail; on first sign-in the account is created when the connector allows it. An account
//    that exists already is never taken in by the connector alone: an administrator of the organization invites it.
//  - Roles/groups in the token are mapped to the organization role (first matching rule wins), kept in step at every
//    sign-in. No matching rule and no default role = refused.
// Stored as system setting `connector.<tenant>` (client secrets are not needed: no code exchange). All values are
// configuration; nothing about a particular customer is in the code. Password sign-in (?local=1) stays for operators.
import crypto from 'node:crypto';
import axios, { type AxiosRequestConfig } from 'axios';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/database.js';
import { ValidationError, NotFoundError } from '../utils/errors.js';
import { assertOutbound, safeAgents } from '../utils/safe-fetch.js';

const ROLES = ['ADMIN', 'INTEGRATOR', 'MEMBER', 'VIEWER'] as const; // OWNER is never handed out by a connector
type Role = typeof ROLES[number];
export type RoleRule = { match: string; role: Role };
export type Connector = {
  enabled: boolean;
  label: string;
  issuer: string;
  jwksUrl: string;
  allowedClients: string[];
  emailClaim: string;
  nameClaim: string;
  rolesClaims: string[];
  /** Optional: the portal's own address that answers the signed-in person's roles when called with the token (Bearer). */
  rolesUrl: string;
  /** Where the roles are in that answer (dotted paths; same reading as the role claims). */
  rolesUrlPaths: string[];
  roleMap: RoleRule[];
  defaultRole: Role | '';
  autoProvision: boolean;
  trustGateway: boolean;
  gatewayAuthUrl: string;
  portalLoginUrl: string;
  atRoot: boolean;
  /** Where the Studio and this API are reached from the browser (empty = the server's XRULES_PUBLIC_URL / XRULES_PUBLIC_API_URL). */
  studioUrl: string;
  apiUrl: string;
  updatedAt?: string;
  updatedBy?: string;
};

const KEY = (t: string) => `connector.${t}`;
const CODE = /^[a-z0-9][a-z0-9-]*$/;
const DEFAULTS: Connector = {
  enabled: false, label: 'Sign in with your organization account', issuer: '', jwksUrl: '', allowedClients: [], emailClaim: 'email',
  nameClaim: 'name', rolesClaims: ['realm_access.roles', 'groups', 'roles'], rolesUrl: '', rolesUrlPaths: ['roles'], roleMap: [], defaultRole: '', autoProvision: false,
  trustGateway: false, gatewayAuthUrl: '', portalLoginUrl: '', atRoot: false, studioUrl: '', apiUrl: '',
};

const list = (v: unknown) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\n]/) : []).map(x => String(x).trim()).filter(Boolean);
const urlOk = (u: string) => !u || /^https?:\/\/[^\s]+$/i.test(u);

export async function get(tenant: string): Promise<Connector | null> {
  if (!CODE.test(tenant || '')) return null;
  const r = await prisma.systemSetting.findUnique({ where: { key: KEY(tenant) } }).catch(() => null);
  return r?.value ? { ...DEFAULTS, ...(r.value as any) } : null;
}

/** The tenant whose connector serves the root address (no tenant in the URL), if one is marked so. */
export async function rootTenant(): Promise<string | null> {
  const rows = await prisma.systemSetting.findMany({ where: { key: { startsWith: 'connector.' } } }).catch(() => []);
  const hit = rows.find(r => (r.value as any)?.enabled && (r.value as any)?.atRoot);
  return hit ? hit.key.slice('connector.'.length) : null;
}

/** Public: does this tenant's sign-in go through the connector? */
export async function publicInfo(tenant?: string) {
  const t = tenant && CODE.test(tenant) ? tenant : await rootTenant();
  const c = t ? await get(t) : null;
  return { enabled: !!(c?.enabled && ready(c)), tenant: c?.enabled ? t : null, label: c?.label || '' };
}
const ready = (c: Connector) => !!(c.issuer && c.jwksUrl && c.allowedClients.length && (c.trustGateway || c.gatewayAuthUrl));

export function normalize(body: any, prev: Connector = DEFAULTS): Connector {
  const s = (k: keyof Connector) => String(body?.[k] ?? (prev as any)[k] ?? '').trim();
  const roleMap: RoleRule[] = (Array.isArray(body?.roleMap) ? body.roleMap : prev.roleMap)
    .map((r: any) => ({ match: String(r?.match || '').trim(), role: String(r?.role || '').toUpperCase() as Role }))
    .filter((r: RoleRule) => r.match);
  for (const r of roleMap) if (!ROLES.includes(r.role)) throw new ValidationError(`Role must be one of ${ROLES.join(', ')}`);
  const defaultRole = s('defaultRole').toUpperCase() as Role | '';
  if (defaultRole && !ROLES.includes(defaultRole as Role)) throw new ValidationError(`Default role must be one of ${ROLES.join(', ')}, or empty`);
  const n: Connector = {
    enabled: !!(body?.enabled ?? prev.enabled), label: s('label').slice(0, 60) || DEFAULTS.label,
    issuer: s('issuer').replace(/\/$/, ''), jwksUrl: s('jwksUrl'),
    allowedClients: body?.allowedClients !== undefined ? list(body.allowedClients) : prev.allowedClients,
    emailClaim: s('emailClaim') || 'email', nameClaim: s('nameClaim') || 'name',
    rolesClaims: body?.rolesClaims !== undefined ? list(body.rolesClaims) : prev.rolesClaims,
    rolesUrl: s('rolesUrl'),
    rolesUrlPaths: body?.rolesUrlPaths !== undefined ? list(body.rolesUrlPaths) : (prev.rolesUrlPaths?.length ? prev.rolesUrlPaths : DEFAULTS.rolesUrlPaths),
    roleMap, defaultRole, autoProvision: !!(body?.autoProvision ?? prev.autoProvision),
    trustGateway: !!(body?.trustGateway ?? prev.trustGateway), gatewayAuthUrl: s('gatewayAuthUrl'), portalLoginUrl: s('portalLoginUrl'),
    atRoot: !!(body?.atRoot ?? prev.atRoot), studioUrl: s('studioUrl').replace(/\/$/, ''), apiUrl: s('apiUrl').replace(/\/$/, ''),
  };
  for (const u of [n.issuer, n.jwksUrl, n.rolesUrl, n.gatewayAuthUrl, n.portalLoginUrl, n.studioUrl, n.apiUrl]) if (!urlOk(u)) throw new ValidationError('Addresses must start with http:// or https://');
  if (n.enabled && !ready(n)) throw new ValidationError('Issuer, keys address (JWKS), at least one allowed client and a way to read the portal sign-in (forwarded header or gateway check) are needed to turn the connector on');
  return n;
}

export async function save(tenant: string, body: any, by: { userId: string; email: string }) {
  const ws = await prisma.workspace.findUnique({ where: { slug: tenant } });
  if (!ws) throw new NotFoundError('Organization');
  const prev = (await get(tenant)) || DEFAULTS;
  const n = { ...normalize(body, prev), updatedAt: new Date().toISOString(), updatedBy: by.email };
  if (n.atRoot) { // only one organization answers at the root address
    const others = await prisma.systemSetting.findMany({ where: { key: { startsWith: 'connector.', not: KEY(tenant) } } });
    for (const o of others) if ((o.value as any)?.atRoot) await prisma.systemSetting.update({ where: { key: o.key }, data: { value: { ...(o.value as any), atRoot: false } } });
  }
  await prisma.systemSetting.upsert({ where: { key: KEY(tenant) }, create: { key: KEY(tenant), value: n as any }, update: { value: n as any } });
  const fields = Object.keys(n).filter(k => !['updatedAt', 'updatedBy'].includes(k) && JSON.stringify((prev as any)[k]) !== JSON.stringify((n as any)[k]));
  if (fields.length) await prisma.auditLog.create({ data: { workspaceId: ws.id, userId: by.userId, action: 'system.connector.update', resource: 'member', resourceId: KEY(tenant), details: { fields } as any } }).catch(() => {});
  return n;
}

// ---- token
/** The portal is often served from the installation's own public address or signs in with the same provider: these are let through. */
export const portalHosts = () => ({ allow: [process.env.XRULES_PUBLIC_URL, process.env.XRULES_PUBLIC_API_URL, process.env.SSO_ISSUER].map(u => { try { return new URL(u || '').hostname; } catch { return undefined; } }) });
async function ask(url: string, o: AxiosRequestConfig) {
  await assertOutbound(url, portalHosts());
  return axios.get(url, { ...o, ...safeAgents(portalHosts()) });
}
const jwksCache = new Map<string, { at: number; keys: any[] }>();
async function keyFor(uri: string, kid?: string) {
  let c = jwksCache.get(uri);
  if (!c || Date.now() - c.at > 10 * 60_000 || (kid && !c.keys.some(k => k.kid === kid))) {
    const { data } = await ask(uri, { timeout: 8000 });
    c = { at: Date.now(), keys: data?.keys || [] }; jwksCache.set(uri, c);
  }
  const jwk = c.keys.find(k => (!kid || k.kid === kid) && (k.use || 'sig') === 'sig' && k.kty === 'RSA');
  if (!jwk) throw new Error('No signing key');
  return crypto.createPublicKey({ key: jwk, format: 'jwk' });
}

/** Claims of a portal token: signature, expiry, issuer, and an allowed client (azp or aud). */
export async function verify(c: Connector, token: string, keyLookup = keyFor): Promise<any> {
  const kid = (jwt.decode(token, { complete: true }) as any)?.header?.kid;
  const claims: any = jwt.verify(token, await keyLookup(c.jwksUrl, kid), { algorithms: ['RS256', 'RS384', 'RS512'], issuer: c.issuer });
  const allowed = c.allowedClients.map(x => x.toLowerCase());
  const aud = (Array.isArray(claims.aud) ? claims.aud : [claims.aud]).filter(Boolean).map((x: string) => String(x).toLowerCase());
  if (!allowed.length || !(allowed.includes(String(claims.azp || '').toLowerCase()) || aud.some((a: string) => allowed.includes(a)))) throw new Error('client not allowed');
  return claims;
}

const at = (o: any, path: string) => path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), o);
/** Role/group names from the claims named (dotted paths); values may be strings, arrays, JSON text, or objects with a name. */
export function rolesOf(claims: any, paths: string[]): string[] {
  const out: string[] = [];
  const take = (v: any): void => {
    if (v == null) return;
    if (Array.isArray(v)) { v.forEach(take); return; }
    if (typeof v === 'string') {
      const t = v.trim(); if (!t) return;
      if (t.startsWith('[') || t.startsWith('{')) { try { take(JSON.parse(t)); return; } catch { /* plain text */ } }
      out.push(t.replace(/^\//, '')); return;
    }
    if (typeof v === 'object') take(v.roleName ?? v.name ?? v.code ?? v.role);
  };
  for (const p of paths) take(at(claims, p));
  return [...new Set(out)].slice(0, 200);
}

/** Roles answered by the portal's roles address for this token (empty when none is set). A failing address refuses
 *  the sign-in rather than signing in with fewer roles. */
export async function rolesFromUrl(c: Pick<Connector, 'rolesUrl' | 'rolesUrlPaths'>, token: string, get = (u: string, h: any) => ask(u, { timeout: 8000, headers: h }).then(r => r.data)): Promise<string[]> {
  if (!c.rolesUrl) return [];
  const data = await get(c.rolesUrl, { Authorization: `Bearer ${token}`, Accept: 'application/json' });
  return rolesOf(data, c.rolesUrlPaths?.length ? c.rolesUrlPaths : ['roles']);
}

/** First rule whose pattern matches one of the roles (case-insensitive; `*` wildcard), else the default role. */
export function mapRole(c: Pick<Connector, 'roleMap' | 'defaultRole'>, roles: string[]): Role | null {
  const lower = roles.map(r => r.toLowerCase());
  for (const r of c.roleMap) {
    const re = new RegExp('^' + r.match.toLowerCase().replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
    if (lower.some(x => re.test(x))) return r.role;
  }
  return c.defaultRole || null;
}

/** The portal's access token for this request: forwarded by the gateway, or asked from its sign-in check with the cookies. */
export async function portalToken(c: Connector, headers: Record<string, any>): Promise<string | null> {
  const fwd = String(headers['x-forwarded-access-token'] || '').trim();
  if (c.trustGateway && fwd) return fwd;
  const cookie = String(headers.cookie || '');
  if (!c.gatewayAuthUrl || !cookie) return null;
  try {
    const r = await ask(c.gatewayAuthUrl, { timeout: 5000, maxRedirects: 0, validateStatus: () => true, headers: { Cookie: cookie } });
    if (r.status < 200 || r.status >= 300) return null;
    return String(r.headers['x-auth-request-access-token'] || '').trim() || null;
  } catch { return null; }
}

/** Sign-in through the connector: returns a one-minute ticket for the Studio, or an error code. */
export async function signIn(tenant: string, headers: Record<string, any>) {
  const c = await get(tenant);
  if (!c?.enabled || !ready(c)) return { error: 'off' };
  const token = await portalToken(c, headers);
  if (!token) return { error: 'no_portal_session', portalLoginUrl: c.portalLoginUrl };
  let claims: any;
  try { claims = await verify(c, token); } catch { return { error: 'failed' }; }
  const email = String(at(claims, c.emailClaim) || claims.email || '').trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+$/.test(email)) return { error: 'no_email' };
  let roles = rolesOf(claims, c.rolesClaims);
  try { roles = [...new Set([...roles, ...(await rolesFromUrl(c, token))])]; } catch { return { error: 'failed' }; }
  const role = mapRole(c, roles);
  const ws = await prisma.workspace.findUnique({ where: { slug: tenant } });
  if (!ws || ws.suspended) return { error: 'off' };
  let user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  if (user?.disabled) return { error: 'disabled', email };
  const member = user ? await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: ws.id, userId: user.id } } }) : null;
  if (!role) {
    await audit(ws.id, user?.id, 'auth.connector.refused', { email, roles, reason: 'no_role' });
    return { error: 'no_role', email };
  }
  if (user && !(await mayEnter(user, ws.id, !!member))) {
    await audit(ws.id, user.id, 'auth.connector.refused', { email, roles, reason: 'existing_account' });
    return { error: 'no_account', email, message: member ? 'This account cannot sign in through the portal. Sign in with your e-mail and password, or ask an administrator for one.' : 'This e-mail already has an account. Ask an administrator of the organization for an invitation.' };
  }
  if (!member && !c.autoProvision) return { error: 'no_account', email };
  if (!user) {
    const name = String(at(claims, c.nameClaim) || claims.name || claims.preferred_username || '').trim() || null;
    user = await prisma.user.create({ data: { email, name, emailVerified: new Date() } });
  }
  if (!member) await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role } });
  else if (member.role !== role && member.role !== 'OWNER') await prisma.workspaceMember.update({ where: { id: member.id }, data: { role } });
  await audit(ws.id, user.id, 'auth.connector.login', { issuer: c.issuer, roles, role, created: !member });
  const ticket = jwt.sign({ u: user.id, g: roles.map(r => r.toLowerCase()), w: ws.id }, env.jwtSecret, { expiresIn: '60s', audience: 'xrules-sso-ticket' });
  return { ticket };
}

/** May the connector of this organization sign in to an account that exists? The portal's word for an e-mail address
 *  counts inside its own organization only: members of it, and accounts without a password that signed in here before. */
async function mayEnter(user: { id: string; password: string | null; isSystemAdmin: boolean }, workspaceId: string, member: boolean) {
  if (user.isSystemAdmin || await prisma.workspaceMember.findFirst({ where: { userId: user.id, NOT: { workspaceId } }, select: { id: true } })) return false;
  if (member) return true;
  return !user.password && !!(await prisma.auditLog.findFirst({ where: { workspaceId, userId: user.id, action: 'auth.connector.login' }, select: { id: true } }));
}

const audit = (workspaceId: string, userId: string | undefined, action: string, details: any) => userId
  ? prisma.auditLog.create({ data: { workspaceId, userId, action, resource: 'member', resourceId: userId, details } }).catch(() => {})
  : Promise.resolve();

/** Browser addresses for this tenant's sign-in: the connector's own, else the server's. */
export async function addressesFor(tenant: string, fallback: { studio: string; api: string }) {
  const c = await get(tenant);
  return { studio: c?.studioUrl || fallback.studio, api: c?.apiUrl || fallback.api };
}
