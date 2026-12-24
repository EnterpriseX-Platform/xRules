// Calls to addresses written by people of an organization (flow boxes, webhooks, connections, alerts, files).
// Every address goes through vet(): the name is resolved once, all its addresses are checked, and the connection is
// made to exactly those. Refused: this server itself, link-local and metadata addresses, multicast, and the
// installation's own services. Private networks are allowed unless XRULES_OUTBOUND_PRIVATE=deny; host names in
// XRULES_OUTBOUND_ALLOW (comma list) are let through. See docs/self-hosting.md.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import tls from 'node:tls';
import zlib from 'node:zlib';
import { pipeline, Readable } from 'node:stream';
import { env } from '../config/env.js';
import { ValidationError } from './errors.js';
import type { TlsSettings } from './tls-settings.js';

type Address = { address: string; family: number };
/** allow: hosts (or addresses) the operator set up for this one use. unknownOk: a name that does not resolve yet is not refused (saving a setting).
 *  tls: certificates of the connection the call goes over, for its own address only. */
export type OutboundOptions = { allow?: Array<string | undefined>; unknownOk?: boolean; tls?: TlsSettings };

const REFUSED = 'This address cannot be called from here';
const refused = () => new ValidationError(REFUSED);
/** Refused for good, so trying again does not help (a name that was not found may be there later). */
export const isRefused = (e: any) => e instanceof ValidationError && e.message === REFUSED;
const unknown = () => new ValidationError('This address was not found');
const production = () => (process.env.NODE_ENV || env.nodeEnv) === 'production';
const bare = (h: string) => h.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
const urlOf = (u: string) => { try { return new URL(u); } catch { return null; } };
const PORTS: Record<string, string> = { 'http:': '80', 'https:': '443', 'postgres:': '5432', 'postgresql:': '5432' };

// ---------------------------------------------------------------- kinds of address
const v4 = (a: string) => a.split('.').reduce((n, p) => n * 256 + Number(p), 0);
const within = (n: number, base: string, bits: number) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4(base) / 2 ** (32 - bits));
const NEVER4: Array<[string, number]> = [['0.0.0.0', 8], ['169.254.0.0', 16], ['192.0.0.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4], ['100.100.100.200', 32], ['168.63.129.16', 32]];
const PRIVATE4: Array<[string, number]> = [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['198.18.0.0', 15]];

/** The eight groups of an IPv6 address. */
function groups(a: string): number[] {
  const s = a.replace(/%.*$/, '').replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_m, p, q, r, t) => `${(p * 256 + +q).toString(16)}:${(r * 256 + +t).toString(16)}`);
  const [head, tail] = s.split('::').map(x => (x ? x.split(':').map(g => parseInt(g, 16)) : []));
  return tail ? [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail] : head;
}
type Kind = 'never' | 'loopback' | 'private' | 'public';
export function kindOf(address: string): Kind {
  if (net.isIPv4(address)) {
    const n = v4(address);
    return within(n, '127.0.0.0', 8) ? 'loopback' : NEVER4.some(([b, l]) => within(n, b, l)) ? 'never' : PRIVATE4.some(([b, l]) => within(n, b, l)) ? 'private' : 'public';
  }
  const g = groups(address);
  if (g.length !== 8 || g.some(x => !(x >= 0 && x <= 0xffff))) return 'never';
  const inner = (i: number) => kindOf([g[i] >> 8, g[i] & 255, g[i + 1] >> 8, g[i + 1] & 255].join('.'));
  if (g.slice(0, 7).every(x => !x) && g[7] <= 1) return g[7] ? 'loopback' : 'never';
  // IPv4 carried inside IPv6: compatible, mapped, translated, NAT64, 6to4; Teredo and local-use NAT64 are not used
  if (g.slice(0, 4).every(x => !x) && ((!g[4] && (!g[5] || g[5] === 0xffff)) || (g[4] === 0xffff && !g[5]))) return inner(6);
  if (g[0] === 0x64 && g[1] === 0xff9b) return g.slice(2, 6).every(x => !x) ? inner(6) : 'never';
  if (g[0] === 0x2002) return inner(1);
  if (g[0] === 0x2001 && !g[1]) return 'never';
  if ((g[0] & 0xffc0) === 0xfe80 || g[0] >= 0xff00) return 'never';
  if ((g[0] === 0xfd00 && g[1] === 0xec2) || (g[0] === 0xfd20 && g[1] === 0xce)) return 'never';   // metadata services
  return (g[0] & 0xfe00) === 0xfc00 || (g[0] & 0xffc0) === 0xfec0 ? 'private' : 'public';
}
/** One spelling per address, so two forms of the same one compare equal. */
const canon = (a: string) => {
  if (net.isIPv4(a)) return a;
  const g = groups(a);
  return g.slice(0, 5).every(x => !x) && g[5] === 0xffff ? [g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.') : g.join(':');
};

// ---------------------------------------------------------------- the installation's own services
type Own = { host: string; port: string; front: boolean };
const SERVICE = /^XRULES_(API|BACKEND|ENGINE|ML|IDENTITY|POSTGRES|WEB|STUDIO)(_SVC)?_SERVICE_HOST$/;   // set by Kubernetes
function ownServices(): Own[] {
  const out: Own[] = [];
  const add = (u: string | undefined, front = false) => { const x = u ? urlOf(u) : null; if (x?.hostname) out.push({ host: bare(x.hostname), port: x.port || PORTS[x.protocol] || '', front }); };
  add(env.engineHubUrl); add(env.databaseUrl); add(process.env.XRULES_ML_URL || 'http://localhost:4600'); add(process.env.SSO_ISSUER, true);
  for (const [k, v] of Object.entries(process.env)) {
    if (!v) continue;
    if (k.endsWith('_URL')) { if (k !== 'NIGHTLY_ALERT_URL') add(v, k.includes('_PUBLIC_')); }           // that one is an outside chat address
    else if (k === 'KUBERNETES_SERVICE_HOST' || SERVICE.test(k)) out.push({ host: bare(v), port: '', front: false });
  }
  return out;
}

const resolve = async (host: string): Promise<Address[]> => {
  const literal = host.replace(/%.*$/, '');
  return net.isIP(literal) ? [{ address: literal, family: net.isIP(literal) }] : dns.promises.lookup(host, { all: true }).catch(() => [] as Address[]);
};
const known = new Map<string, { at: number; addresses: string[] }>();
async function addressesOf(host: string): Promise<string[]> {
  const hit = known.get(host);
  if (hit && Date.now() - hit.at < 30_000) return hit.addresses;
  const addresses = (await resolve(host)).map(a => canon(a.address));
  if (addresses.length) known.set(host, { at: Date.now(), addresses });
  return addresses.length ? addresses : hit?.addresses || [];
}

/** The addresses a connection to this host may use; throws when it may not be called. */
async function vet(name: string, port: string | number, o: OutboundOptions = {}): Promise<Address[]> {
  const host = bare(name);
  if (!host) throw refused();
  const addresses = await resolve(host);
  const allowed = [...(process.env.XRULES_OUTBOUND_ALLOW || '').split(','), ...(o.allow || [])].some(a => a && bare(a) === host);
  if (allowed || !addresses.length) { if (addresses.length || o.unknownOk) return addresses; throw unknown(); }
  const own = ownServices();
  const kinds = addresses.map(a => kindOf(a.address));
  // developing: other programs on this machine may be called, the services of the installation may not
  if (!production() && kinds.every(k => k === 'loopback')) {
    const local = await Promise.all(own.map(async s => s.host === host || (await addressesOf(s.host)).some(a => kindOf(a) === 'loopback')));
    if (own.some((s, i) => local[i] && !s.front && s.port === String(port))) throw refused();
    return addresses;
  }
  if (own.some(s => s.host === host)) throw refused();
  if (kinds.some(k => k === 'never' || k === 'loopback' || (k === 'private' && process.env.XRULES_OUTBOUND_PRIVATE === 'deny'))) throw refused();
  // the same machine under another name; a public host may share its address with others, so there only the bare address counts
  const mine = new Set((await Promise.all(own.filter(s => !s.front).map(s => addressesOf(s.host)))).flat().filter(a => net.isIP(host) || kindOf(a) !== 'public'));
  if (production()) for (const n of Object.values(os.networkInterfaces()).flat()) if (n) mine.add(canon(n.address));
  if (addresses.some(a => mine.has(canon(a.address)))) throw refused();
  return addresses;
}

type Lookup = (host: string, o: any, cb: (...a: any[]) => void) => void;
const answer = (list: Address[], o: any, cb: (...a: any[]) => void) => (o?.all ? cb(null, list) : cb(null, list[0].address, list[0].family));
const pinned = (list: Address[]): Lookup => (_h, o, cb) => answer(list, o, cb);

/** Checks an address before a client that is not fetch uses it: http(s)://…, or tcp://host:port and postgres://… for databases and brokers. */
export async function assertOutbound(url: string, o: OutboundOptions = {}): Promise<void> {
  const u = urlOf(String(url));
  if (!u || !/^(https?|tcp|postgres(ql)?):$/.test(u.protocol)) throw refused();
  await vet(u.hostname, u.port || PORTS[u.protocol] || '', o);
}

// ---------------------------------------------------------------- fetch
const plain = new http.Agent({ keepAlive: true, timeout: 4000 });
const secure = new https.Agent({ keepAlive: true, timeout: 4000 });
/** One agent for each set of certificates, so its connections are kept open too; never shared with calls that do not have them. */
const own = new Map<string, https.Agent>();
function agentOf(t?: TlsSettings): https.Agent {
  if (!t) return secure; const hit = own.get(t.id); if (hit) return hit;
  if (own.size >= 50) own.delete(own.keys().next().value!);                     // calls under way end as they would have; its idle connections close by themselves
  const agent = new https.Agent({ keepAlive: true, timeout: 4000, secureContext: t.context } as https.AgentOptions); own.set(t.id, agent); return agent;
}
const MAX_REDIRECTS = 5;
// ports of mail, shells and the like: fetch refuses them, and so does this
const NOT_WEB = new Set([1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080]);

function send(u: URL, method: string, headers: Headers, body: Buffer | undefined, list: Address[], signal?: AbortSignal | null, certs?: TlsSettings): Promise<http.IncomingMessage> {
  return new Promise((ok, no) => {
    const r = (u.protocol === 'https:' ? https : http).request(u, { method, headers: Object.fromEntries(headers), agent: u.protocol === 'https:' ? agentOf(certs) : plain, lookup: pinned(list) as any, signal: signal ?? undefined }, ok);
    r.setTimeout(300_000, () => r.destroy(new Error('No answer in time')));
    r.on('error', e => no(signal?.aborted ? signal.reason : e));
    r.end(body);
  });
}

function toResponse(r: http.IncomingMessage, method: string): Response {
  const headers = new Headers();
  for (let i = 0; i < r.rawHeaders.length; i += 2) headers.append(r.rawHeaders[i], r.rawHeaders[i + 1]);
  const init = { status: r.statusCode, statusText: r.statusMessage, headers };
  if (method === 'HEAD' || [204, 205, 304].includes(r.statusCode!)) { r.resume(); return new Response(null, init); }
  const enc = String(r.headers['content-encoding'] || '').toLowerCase(); const flush = { flush: zlib.constants.Z_SYNC_FLUSH, finishFlush: zlib.constants.Z_SYNC_FLUSH };
  const unzip = /^(x-)?gzip$/.test(enc) ? zlib.createGunzip(flush) : enc === 'deflate' ? zlib.createInflate(flush) : enc === 'br' ? zlib.createBrotliDecompress() : null;
  return new Response(Readable.toWeb(unzip ? pipeline(r, unzip, () => {}) : r) as any, init);
}

/** fetch for an address written by a user: http and https only, every hop checked, at most five redirects. */
export async function safeFetch(url: string, init: RequestInit = {}, o: OutboundOptions = {}): Promise<Response> {
  let u = urlOf(String(url));
  if (!u || !/^https?:$/.test(u.protocol)) throw refused();
  const req = new Request(u, init); const signal = init.signal;
  let method = req.method; let body = init.body != null ? Buffer.from(await req.arrayBuffer()) : undefined;
  const headers = new Headers(req.headers); let certs = o.tls;
  for (const h of ['content-length', 'transfer-encoding', 'connection', 'upgrade', 'expect']) headers.delete(h);
  for (const [k, v] of [['accept', '*/*'], ['user-agent', 'node'], ['accept-encoding', 'gzip, deflate']]) if (!headers.has(k)) headers.set(k, v);
  for (let hop = 0; ; hop++) {
    if (NOT_WEB.has(Number(u.port))) throw refused();
    const list = await vet(u.hostname, u.port || PORTS[u.protocol], { allow: o.allow });
    signal?.throwIfAborted();
    if (body || ['POST', 'PUT', 'PATCH'].includes(method)) headers.set('content-length', String(body?.length || 0));
    const r = await send(u, method, headers, body, list, signal, certs);
    const to = [301, 302, 303, 307, 308].includes(r.statusCode!) ? r.headers.location : undefined;
    if (!to || req.redirect === 'manual') return toResponse(r, method);
    r.destroy();
    let next: URL | null = null; try { next = new URL(to, u); } catch { /* refused below */ }
    if (!next || !/^https?:$/.test(next.protocol) || req.redirect === 'error' || hop >= MAX_REDIRECTS) throw refused();
    next.username = next.password = '';
    if ((r.statusCode === 303 && method !== 'HEAD') || (r.statusCode! < 303 && method === 'POST')) {
      method = 'GET'; body = undefined;
      for (const h of ['content-length', 'content-type', 'content-encoding', 'content-language', 'content-location']) headers.delete(h);
    }
    if (next.origin !== u.origin) { certs = undefined; for (const h of ['authorization', 'proxy-authorization', 'cookie', 'host']) headers.delete(h); }
    u = next;
  }
}

// ---------------------------------------------------------------- clients that open their own sockets
/** Connection options that check the host at the moment of connecting (a bare address skips the look-up, so it travels as a name). */
function checked(host: string, port: string | number, o?: OutboundOptions) {
  const literal = !!net.isIP(bare(host).replace(/%.*$/, ''));
  const lookup: Lookup = (_h, opts, cb) => { vet(host, port, o).then(list => answer(list, opts, cb), cb); };
  return { port: Number(port) || 0, lookup, host: literal ? 'address' : host, ...(literal && { checkServerIdentity: (_h: string, cert: tls.PeerCertificate) => tls.checkServerIdentity(bare(host), cert) }) };
}
/** Socket for pg (`stream: () => new SafeSocket()`): connects only where vet() allows. */
export class SafeSocket extends net.Socket {
  connect(...a: any[]): this {
    const { host, port } = typeof a[0] === 'object' ? a[0] : { port: a[0], host: a[1] };
    return super.connect(checked(/^\d+$/.test(String(port)) ? String(host || 'localhost') : '', port) as any);
  }
}
/** kafkajs `socketFactory`: the brokers of the settings, and the ones these brokers name. */
export function safeSockets({ host, port, ssl, onConnect }: { host: string; port: number; ssl?: any; onConnect: () => void }): net.Socket {
  const to = checked(host, port) as any;
  const s = ssl ? tls.connect({ ...to, ...(!net.isIP(host) && { servername: host }), ...(typeof ssl === 'object' && ssl) }, onConnect) : net.connect(to, onConnect);
  s.setKeepAlive(true, 60_000);
  return s;
}
/** axios settings: each connection, redirects included, goes only where vet() allows. */
export function safeAgents(o?: OutboundOptions) {
  const over = (agent: any) => { const make = agent.createConnection.bind(agent); agent.createConnection = (c: any, cb: any) => make({ ...c, ...checked(c.host, c.port, o) }, cb); return agent; };
  return { httpAgent: over(new http.Agent()) as http.Agent, httpsAgent: over(new https.Agent()) as https.Agent };
}
