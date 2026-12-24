// The certificates of a connection: a certificate authority of its own (a server inside a company network), and a certificate by
// which this server says who it is. They are part of the encrypted settings: ca, clientCert, privateKey, privateKeyPassphrase, and
// verifyCert. HTTPS always checks the other side. PostgreSQL did not until now: a stored connection goes on as it was and is shown
// as one that does not check, a new one checks unless somebody says otherwise.
import crypto, { X509Certificate } from 'node:crypto';
import fs from 'node:fs';
import tls from 'node:tls';
import { ValidationError } from './errors.js';

/** Ready to use, and by which name to keep an agent for it. No key can be read from it. */
export interface TlsSettings { id: string; context: tls.SecureContext }
type Cfg = Record<string, any>;
const FIELDS = ['ca', 'clientCert', 'privateKey', 'privateKeyPassphrase'] as const;
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
export const yes = (v: unknown) => v === true || v === 'true';

/** The authorities this server trusts already: a list given beside them would replace them. */
let trusted: string[] | null = null;
function roots(): string[] {
  if (trusted) return trusted;
  const all: string[] | undefined = (tls as any).getCACertificates?.('default');              // from Node 22 on
  let extra = ''; if (!all && process.env.NODE_EXTRA_CA_CERTS) try { extra = fs.readFileSync(process.env.NODE_EXTRA_CA_CERTS, 'utf8'); } catch { /* Node said so when it started */ }
  return (trusted = all ?? [...tls.rootCertificates, ...(extra ? [extra] : [])]);
}
const made = new Map<string, TlsSettings>();
/** The certificates of a connection, or nothing when it has none. */
export function tlsOf(cfg: Cfg): TlsSettings | undefined {
  const ca = text(cfg.ca), cert = text(cfg.clientCert), key = text(cfg.privateKey), passphrase = typeof cfg.privateKeyPassphrase === 'string' ? cfg.privateKeyPassphrase : ''; if (!ca && !cert) return undefined;
  const id = crypto.createHash('sha256').update(JSON.stringify([ca, cert, key, passphrase])).digest('hex');
  const hit = made.get(id); if (hit) return hit;
  let context: tls.SecureContext;
  try { context = tls.createSecureContext({ ...(ca && { ca: [...roots(), ca] }), ...(cert && { cert, key, ...(passphrase && { passphrase }) }) }); }
  catch { throw new ValidationError('The certificates of this connection cannot be used: enter them again'); }
  if (made.size >= 50) made.delete(made.keys().next().value!);
  const t = { id, context }; made.set(id, t); return t;
}

// ---------------------------------------------------------------- when they are saved
const BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/g;
/** The same text with the line ends PEM has: pasted from a file of another system, from JSON, or as one line. */
const pem = (v: unknown) => text(v).replace(/(?:\\r)?\\n/g, '\n').replace(/\r\n?/g, '\n').replace(BLOCK, (all, kind, inside: string) =>
  inside.includes(':') ? all : `-----BEGIN ${kind}-----\n${(inside.replace(/\s+/g, '').match(/.{1,64}/g) || []).join('\n')}\n-----END ${kind}-----`).trim();
/** The certificates in a text; none when one of them cannot be read. */
function certificates(s: string): X509Certificate[] { try { return (s.match(BLOCK) || []).map(b => new X509Certificate(b)); } catch { return []; } }

/** One environment's settings with its certificates checked: a mistake is said when it is saved, in words that hold nothing of a key. */
function checked(cfg: Cfg, was: Cfg, now: number): Cfg {
  const out = { ...cfg }; const no = (m: string) => new ValidationError(m);
  for (const f of ['ca', 'clientCert', 'privateKey'] as const) if (out[f] !== undefined && out[f] !== null) { if (typeof out[f] !== 'string') throw no('A certificate or key is given as text (PEM)'); out[f] = pem(out[f]); }
  // the certificate was taken out: its key, which a form cannot show, goes with it
  if (!text(out.clientCert) && text(was.clientCert) && out.privateKey === was.privateKey) { delete out.privateKey; delete out.privateKeyPassphrase; }
  if (FIELDS.every(f => text(out[f]) === text(was[f]))) return out;
  if (text(out.ca) && !certificates(out.ca).length) throw no('The CA certificate is not a PEM certificate');
  const cert = text(out.clientCert), key = text(out.privateKey);
  if (cert && !key) throw no('The client certificate needs its private key'); if (key && !cert) throw no('The private key needs its client certificate');
  if (cert) {
    const [mine] = certificates(cert); if (!mine) throw no('The client certificate is not a PEM certificate');
    if (Date.parse(mine.validTo) < now) throw no(`The client certificate ended on ${new Date(mine.validTo).toISOString().slice(0, 10)}`);
    const passphrase = typeof out.privateKeyPassphrase === 'string' ? out.privateKeyPassphrase : ''; let k: crypto.KeyObject;
    try { k = crypto.createPrivateKey({ key, ...(passphrase && { passphrase }) }); }
    catch { throw no(!/ENCRYPTED/.test(key) ? 'The private key is not a PEM private key' : passphrase ? 'The private key cannot be opened with this passphrase' : 'The private key needs its passphrase'); }
    if (!mine.checkPrivateKey(k)) throw no('The private key does not belong to the client certificate');
  }
  return out;
}
const isObj = (v: any): v is Cfg => !!v && typeof v === 'object' && !Array.isArray(v);
/** Every environment of a configuration, with what fn makes of it. */
const eachEnv = (cfg: any, was: any, fn: (c: Cfg, was: Cfg, env: string) => Cfg): any => {
  if (!isObj(cfg)) return cfg; if (!isObj(cfg.envs)) return fn(cfg, isObj(was) ? was : {}, '');
  return { ...cfg, envs: Object.fromEntries(Object.entries(cfg.envs).map(([e, c]) => [e, isObj(c) ? fn(c, isObj(was?.envs?.[e]) ? was.envs[e] : {}, e) : c])) };
};
/** A configuration as it is stored: certificates checked, and a PostgreSQL connection that starts to use TLS checks the server unless it says not to. */
export function withTls(type: string, cfg: any, was: any = {}, now = Date.now()): any {
  const kind = String(type).toLowerCase(); if (kind !== 'postgres' && kind !== 'http') return cfg;
  return eachEnv(cfg, was, (c, before, env) => {
    try {
      const out = checked(c, before, now);
      if (kind === 'postgres') {
        if (out.url && out.url !== before.url && filesIn(out.url)) throw new ValidationError('The address names certificate files of the server: put the certificates into the connection instead');
        if (!out.url && encrypted(out) && !encrypted(before) && !said(out.verifyCert)) out.verifyCert = true;
      }
      return out;
    } catch (e: any) { throw e instanceof ValidationError && env ? new ValidationError(`${env}: ${e.message}`) : e; }
  });
}

// ---------------------------------------------------------------- PostgreSQL
const params = (url: unknown) => new Map([...new URLSearchParams(String(url ?? '').split('?').slice(1).join('?'))].map(([k, v]) => [k.toLowerCase(), v.toLowerCase()] as const));
/** Settings in an address that make the driver open files of this server. */
const filesIn = (url: unknown) => { const p = params(url); return ['sslcert', 'sslkey', 'sslrootcert', 'sslpassword'].some(k => p.has(k)); };
/** The address without what it says about TLS: that would win over the settings beside it. */
export const withoutTls = (url: string) => { const [head, ...rest] = url.split('?'); const left = rest.join('?').split('&').filter(p => p && ![...new URLSearchParams(p).keys()].some(k => /^(ssl|uselibpqcompat)/i.test(k))); return left.length ? `${head}?${left.join('&')}` : head; };
const said = (v: unknown) => v !== undefined && v !== null && v !== '';
/** Is TLS set beside the address? If not, an address says it itself. */
const encrypted = (cfg: Cfg) => !!text(cfg.ca) || !!text(cfg.clientCert) || (cfg.url ? yes(cfg.verifyCert) : !!cfg.ssl);
const checks = (cfg: Cfg) => (said(cfg.verifyCert) ? yes(cfg.verifyCert) : !!text(cfg.ca) || !!cfg.url);
/** The `ssl` of a PostgreSQL connection. undefined = none; for one with an address: what the address says. */
export function pgTls(cfg: Cfg): tls.ConnectionOptions | undefined {
  if (!encrypted(cfg)) return undefined; const own = tlsOf(cfg);
  return { rejectUnauthorized: checks(cfg), ...(own && { secureContext: own.context }) };
}
/** The environments ('' = settings outside one) in which a PostgreSQL connection is encrypted without knowing who the server is. */
export function uncheckedIn(type: string, cfg: any): string[] {
  if (String(type).toLowerCase() !== 'postgres') return []; const out: string[] = [];
  eachEnv(cfg, {}, (c, _w, env) => {
    const p = params(c.url), mode = p.get('sslmode') || '';
    const address = !!c.url && ([mode, p.get('ssl')].includes('no-verify') || (p.get('uselibpqcompat') === 'true' && ['prefer', 'require'].includes(mode) && !p.has('sslrootcert')));
    if (encrypted(c) ? !checks(c) : address) out.push(env); return c;
  });
  return out;
}
