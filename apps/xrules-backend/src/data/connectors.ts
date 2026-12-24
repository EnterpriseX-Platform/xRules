// Data Layer connectors: read data from external sources for Data Flows and Enrichment.
//
// A Connection's decrypted config is either a single config object, or
//   { envs: { UAT: {...}, PROD: {...} }, allowedObjects: ["SCHEMA.VIEW", ...] }
// The environment used comes from XRULES_ENV (default "UAT"), so the same connection
// slug points at UAT data on UAT and PROD data on PROD.
//
// Connectors are READ-ONLY by design: only SELECT/WITH statements are accepted, the
// SQL is checked against allowedObjects, and `test()` verifies the account itself
// cannot write (privilege check), so a misconfigured write-capable account is refused.
import pg from 'pg';
import { ValidationError } from '../utils/errors.js';
import { assertOutbound, safeFetch, SafeSocket } from '../utils/safe-fetch.js';
import { pgTls, tlsOf, withoutTls, type TlsSettings } from '../utils/tls-settings.js';
import { withConnection } from './pool.js';

export type ConnType = 'oracle' | 'postgres' | 'mysql' | 'http' | 'redis' | 'kafka' | 's3';

export interface ResolvedConfig {
  env: string;
  type: ConnType;
  cfg: Record<string, any>;
  allowedObjects: string[];
  /** tables this connection may write to (decision results, published rule bundles); empty = read-only */
  writeTargets: string[];
}

export const currentEnv = () => (process.env.XRULES_ENV || 'UAT').toUpperCase();

export function resolveConfig(type: string, raw: any, env = currentEnv()): ResolvedConfig {
  const t = String(type).toLowerCase() as ConnType;
  const allowedObjects: string[] = (raw?.allowedObjects || []).map((s: string) => String(s).trim().toUpperCase()).filter(Boolean);
  let cfg = raw;
  if (raw && typeof raw === 'object' && raw.envs) {
    cfg = raw.envs[env] ?? raw.envs[env.toLowerCase()];
    if (!cfg) throw new Error(`Connection has no settings for environment ${env}`);
  }
  const writeTargets: string[] = (raw?.writeTargets || []).map((s: string) => String(s).trim().toUpperCase()).filter(Boolean);
  cfg = { ...(cfg || {}) };
  // a password can be held in the API's environment instead of the stored config (only XRULES_CONN_* names)
  if (cfg.passwordEnv) {
    const n = String(cfg.passwordEnv);
    if (!/^XRULES_CONN_[A-Z0-9_]+$/.test(n)) throw new Error('passwordEnv must name an XRULES_CONN_* variable');
    if (process.env[n] === undefined) throw new Error(`Environment variable ${n} is not set on this server`);
    cfg.password = process.env[n];
  }
  return { env, type: t, cfg, allowedObjects, writeTargets };
}

// ---------------------------------------------------------------- SQL guard
const WRITE_RE = /\b(insert|update|delete|merge|drop|alter|create|truncate|grant|revoke|commit|rollback|execute|exec|call|begin|declare|lock)\b/i;

export function assertReadOnlySql(sql: string, allowedObjects: string[]) {
  const s = sql.trim().replace(/;+\s*$/, '');
  if (s.includes(';')) throw new Error('Only one SQL statement is allowed');
  if (!/^(select|with)\b/i.test(s)) throw new Error('Only SELECT queries are allowed');
  const noStrings = s.replace(/'([^']|'')*'/g, "''");
  if (WRITE_RE.test(noStrings)) throw new Error('Query contains a statement that is not allowed in a read-only source');
  if (allowedObjects.length) {
    // every object after FROM / JOIN must be on the allow list
    const used = [...noStrings.matchAll(/\b(?:from|join)\s+([A-Za-z0-9_$#."]+)/gi)].map(m => m[1].replace(/"/g, '').toUpperCase());
    const ctes = new Set([...noStrings.matchAll(/\b([A-Za-z0-9_]+)\s+as\s*\(/gi)].map(m => m[1].toUpperCase()));
    for (const o of used) {
      if (o === 'DUAL' || ctes.has(o) || o.startsWith('(')) continue;
      const bare = o.split('.').pop()!;
      const ok = allowedObjects.some(a => a === o || a.split('.').pop() === bare);
      if (!ok) throw new Error(`Object ${o} is not in this connection's allowed objects`);
    }
  }
  return s;
}

// ---------------------------------------------------------------- drivers
type Row = Record<string, any>;

/** Hosts (host:port) an Oracle connect string leads to: Easy Connect or a full descriptor, its proxy included. */
export function oracleHosts(connectString: string): string[] {
  const s = String(connectString).replace(/\s+/g, ''); const strip = (h: string) => h.replace(/^["']|["']$/g, '');
  const out = [...s.matchAll(/https_proxy=([^)&]+)/gi)].map(m => strip(m[1]));
  if (s.startsWith('(')) {
    const hosts = [...s.matchAll(/\(host=([^)]*)\)/gi)].map(m => strip(m[1]));
    if (!hosts.length || hosts.length !== (s.match(/host=/gi) || []).length) throw new ValidationError('The Oracle connect string has no host');
    return [...out, ...hosts];
  }
  const list = s.replace(/\?.*$/, '').replace(/^([a-z0-9]+:)?\/\//i, '').split('/')[0].split(/[,;]/).filter(Boolean);
  if (!list.length || !list.every(h => /^(\[[0-9a-f:.]+\]|[a-z0-9._-]+)(:\d*)?(:(dedicated|shared|pooled))?$/i.test(h))) throw new ValidationError('The Oracle connect string has no host');
  return [...out, ...list.map(h => h.replace(/:(dedicated|shared|pooled)$/i, '').replace(/:$/, ''))];
}
export async function oracleConn(cfg: any) {
  const oracledb: any = (await import('oracledb')).default;
  oracledb.outFormat = oracledb.OUT_FORMAT_OBJECT;
  const connectString = cfg.connectString || `${cfg.host}:${cfg.port || 1521}/${cfg.serviceName || cfg.service || cfg.database}`;
  for (const h of oracleHosts(connectString)) await assertOutbound(`tcp://${h}`);
  return oracledb.getConnection({ user: cfg.user, password: cfg.password, connectString });
}

/** What the driver needs to connect, for one connection and for a pool of them. */
export function pgOptions(cfg: any): pg.ClientConfig {
  const stream: any = () => new SafeSocket(); const ssl = pgTls(cfg);
  if (cfg.url) return ssl ? { connectionString: withoutTls(String(cfg.url)), stream, ssl } : { connectionString: cfg.url, stream };
  return { stream, host: cfg.host, port: Number(cfg.port || 5432), user: cfg.user, password: cfg.password, database: cfg.database, ssl };
}
/** One connection of its own. When it is cut its next query says so; an error nobody listens to would end the process. */
export const pgClient = (cfg: any) => { const c = new pg.Client(pgOptions(cfg)); c.on('error', () => {}); return c; };

function normalizeRow(r: Row): Row {
  // Oracle returns UPPERCASE column names; keep them but also expose lowercase/camel-insensitive access via map step.
  const out: Row = {};
  for (const [k, v] of Object.entries(r)) out[k] = v instanceof Date ? v.toISOString() : (typeof v === 'bigint' ? Number(v) : v);
  return out;
}

/** timeoutMs stops the statement on the database side (Oracle call timeout / Postgres statement_timeout). */
export async function query(rc: ResolvedConfig, sql: string, params: any[] | Record<string, any> = [], limit?: number, timeoutMs?: number): Promise<Row[]> {
  const safe = assertReadOnlySql(sql, rc.allowedObjects);
  if (rc.type === 'oracle') {
    const c = await oracleConn(rc.cfg);
    try {
      if (timeoutMs) (c as any).callTimeout = Math.max(1000, Math.floor(timeoutMs));
      const r = await c.execute(safe, params, { maxRows: limit || 0 });
      return (r.rows || []).map(normalizeRow);
    } finally { await c.close(); }
  }
  if (rc.type === 'postgres') {
    return withConnection(rc, async c => {
      if (timeoutMs) await c.query(`SET LOCAL statement_timeout = ${Math.max(1000, Math.floor(Number(timeoutMs)))}`);
      const r = await c.query(limit ? `SELECT * FROM (${safe}) q LIMIT ${Number(limit)}` : safe, Array.isArray(params) ? params : Object.values(params));
      return r.rows.map(normalizeRow);
    });
  }
  throw new Error(`SQL source is not supported for ${rc.type} connections`);
}

/** A large SELECT read in pages through a server-side cursor (Postgres) or a result set (Oracle): never the whole result in memory.
 *  onPage returns false to stop early. */
export async function queryPages(rc: ResolvedConfig, sql: string, params: any[] = [], pageSize: number, onPage: (rows: Row[]) => Promise<boolean | void>): Promise<number> {
  const safe = assertReadOnlySql(sql, rc.allowedObjects);
  let n = 0;
  if (rc.type === 'postgres') {
    const c = pgClient(rc.cfg);
    await c.connect();
    try {
      await c.query('BEGIN READ ONLY');
      await c.query(`DECLARE xr_pages NO SCROLL CURSOR FOR ${safe}`, params);
      for (;;) {
        const r = await c.query(`FETCH ${Math.max(1, Math.floor(pageSize))} FROM xr_pages`);
        if (!r.rows.length) break;
        n += r.rows.length;
        if ((await onPage(r.rows.map(normalizeRow))) === false) break;
      }
      await c.query('ROLLBACK');
      return n;
    } finally { await c.end(); }
  }
  if (rc.type === 'oracle') {
    const c = await oracleConn(rc.cfg);
    try {
      const r: any = await c.execute(safe, params, { resultSet: true, fetchArraySize: Math.min(pageSize, 10_000) });
      try {
        for (;;) {
          const rows = await r.resultSet.getRows(pageSize);
          if (!rows.length) break;
          n += rows.length;
          if ((await onPage(rows.map(normalizeRow))) === false) break;
        }
      } finally { await r.resultSet.close(); }
      return n;
    } finally { await c.close(); }
  }
  throw new Error(`SQL source is not supported for ${rc.type} connections`);
}

const sameOrigin = (a: string, b: string) => { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } };
export async function httpGet(rc: ResolvedConfig, path: string, opts: { method?: string; body?: any; headers?: any; itemsPath?: string } = {}): Promise<any> {
  const base = String(rc.cfg.baseUrl || rc.cfg.url || '').replace(/\/$/, '');
  const url = /^https?:/i.test(path) ? path : `${base}${path.startsWith('/') ? '' : '/'}${path}`;
  const headers: any = { Accept: 'application/json', ...(rc.cfg.headers || {}), ...(opts.headers || {}) };
  if (rc.cfg.token) headers.Authorization = `Bearer ${rc.cfg.token}`;
  const res = await safeFetch(url, { method: opts.method || 'GET', headers, body: opts.body ? JSON.stringify(opts.body) : undefined, signal: AbortSignal.timeout(Number(rc.cfg.timeoutMs || 30000)) }, { tls: sameOrigin(url, base) ? tlsOf(rc.cfg) : undefined });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const ct = res.headers.get('content-type') || '';
  return ct.includes('json') ? res.json() : Buffer.from(await res.arrayBuffer());
}

/**
 * What a flow step sends over an http connection. The step gives a path below the connection's address, never an address of its own, and
 * cannot replace a header the connection sets. `shown` is what an error may name: that path, without its query string. No error holds
 * a value of the connection.
 */
export function httpRequest(rc: ResolvedConfig, path: string, own: Record<string, any> = {}): { url: string; headers: Headers; shown: string; tls?: TlsSettings } {
  const fault = (m: string) => Object.assign(new ValidationError(m), { callerText: 'a connection this step uses is not set up' });
  if (rc.type !== 'http') throw fault('Call API needs an HTTP connection');
  let base: URL; try { base = new URL(String(rc.cfg.baseUrl || rc.cfg.url || '')); } catch { throw fault('The connection of this step has no address'); }
  if (!/^https?:$/.test(base.protocol)) throw fault('The connection of this step has no web address');
  const p = path.trim(); const [way, query = ''] = p.replace(/#.*$/s, '').split(/\?(.*)/s);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(p) || /^\/\//.test(p) || /[\\\x00-\x1f]/.test(p) || way.split('/').some(x => /^(\.|%2e){1,2}$/i.test(x)))
    throw new ValidationError("The path of a step that uses a connection stays below the connection's address");
  const root = base.pathname.replace(/\/+$/, ''); const below = way.replace(/^\//, '');
  const url = new URL(`${base.origin}${below ? `${root}/${below}` : base.pathname}`);
  url.search = [base.search.slice(1), query].filter(Boolean).join('&');
  const headers = new Headers({ accept: 'application/json', 'content-type': 'application/json' });
  const set = (k: string, v: any, what: string) => { try { headers.set(k, String(v)); } catch { throw what === 'step' ? new ValidationError(`The header '${k}' cannot be sent`) : fault(`The connection of this step has a header that cannot be sent`); } };
  for (const [k, v] of Object.entries(own)) if (v != null && k.toLowerCase() !== 'host') set(k, v, 'step');
  if (base.username || base.password) { let pair = `${base.username}:${base.password}`; try { pair = decodeURIComponent(pair); } catch { /* as it is written */ } set('authorization', `Basic ${Buffer.from(pair).toString('base64')}`, 'connection'); }
  for (const [k, v] of Object.entries(rc.cfg.headers || {})) if (v != null) set(k, v, 'connection');
  if (rc.cfg.token) set('authorization', `Bearer ${rc.cfg.token}`, 'connection');
  let certs: TlsSettings | undefined; try { certs = tlsOf(rc.cfg); } catch (e: any) { throw fault(e.message); }
  return { url: url.href, headers, shown: `/${below}`, ...(certs && { tls: certs }) };
}

// ---------------------------------------------------------------- test + read-only verification
export interface TestResult {
  ok: boolean; env: string; ms: number; error?: string;
  readOnly?: { verified: boolean; problems: string[] };
}

const ORACLE_WRITE_PRIVS = ['CREATE TABLE', 'CREATE ANY TABLE', 'INSERT ANY TABLE', 'UPDATE ANY TABLE', 'DELETE ANY TABLE', 'DROP ANY TABLE', 'ALTER ANY TABLE', 'DBA'];

export async function test(rc: ResolvedConfig): Promise<TestResult> {
  const t0 = Date.now();
  try {
    if (rc.type === 'oracle') {
      const c = await oracleConn(rc.cfg);
      try {
        await c.execute('SELECT 1 FROM DUAL');
        const problems: string[] = [];
        const sp = await c.execute('SELECT PRIVILEGE FROM SESSION_PRIVS');
        for (const r of sp.rows as any[]) if (ORACLE_WRITE_PRIVS.includes(r.PRIVILEGE)) problems.push(`account has system privilege ${r.PRIVILEGE}`);
        const own = await c.execute("SELECT COUNT(*) N FROM USER_OBJECTS WHERE OBJECT_TYPE IN ('TABLE','VIEW')");
        if ((own.rows as any[])[0].N > 0) problems.push('account owns tables or views (it could write to them)');
        const tp = await c.execute("SELECT TABLE_SCHEMA || '.' || TABLE_NAME OBJ, PRIVILEGE FROM ALL_TAB_PRIVS WHERE GRANTEE IN (USER, 'PUBLIC') AND PRIVILEGE IN ('INSERT','UPDATE','DELETE','ALTER') AND ROWNUM <= 20");
        for (const r of tp.rows as any[]) if (r.OBJ && !String(r.OBJ).startsWith('SYS.')) problems.push(`${r.PRIVILEGE} on ${r.OBJ}`);
        return { ok: true, env: rc.env, ms: Date.now() - t0, readOnly: { verified: problems.length === 0, problems } };
      } finally { await c.close(); }
    }
    if (rc.type === 'postgres') {
      const c = pgClient(rc.cfg);
      await c.connect();
      try {
        await c.query('SELECT 1');
        const problems: string[] = [];
        const su = await c.query('SELECT rolsuper, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user');
        if (su.rows[0]?.rolsuper) problems.push('account is a superuser');
        const w = await c.query(`SELECT table_schema || '.' || table_name AS obj, privilege_type FROM information_schema.role_table_grants
          WHERE grantee = current_user AND privilege_type IN ('INSERT','UPDATE','DELETE','TRUNCATE') LIMIT 20`);
        const isTarget = (o: string) => rc.writeTargets.some(t => t === String(o).toUpperCase());
        for (const r of w.rows) if (!isTarget(r.obj)) problems.push(`${r.privilege_type} on ${r.obj}`);
        const cs = await c.query(`SELECT nspname FROM pg_namespace WHERE has_schema_privilege(current_user, nspname, 'CREATE') AND nspname NOT LIKE 'pg_%' AND nspname <> 'information_schema'`);
        for (const r of cs.rows) problems.push(`CREATE on schema ${r.nspname}`);
        return { ok: true, env: rc.env, ms: Date.now() - t0, readOnly: { verified: problems.length === 0, problems } };
      } finally { await c.end(); }
    }
    if (rc.type === 'kafka') {
      for (const b of String(rc.cfg.brokers || '').split(/[,\s]+/).filter(Boolean)) await assertOutbound(`tcp://${b}`);
      const { kafkaProbe } = await import('../platform/events.js');
      await kafkaProbe(rc.cfg);
      return { ok: true, env: rc.env, ms: Date.now() - t0, readOnly: { verified: true, problems: [] } };
    }
    if (rc.type === 'http') {
      await httpGet(rc, rc.cfg.healthPath || '/');
      return { ok: true, env: rc.env, ms: Date.now() - t0, readOnly: { verified: true, problems: [] } };
    }
    return { ok: false, env: rc.env, ms: Date.now() - t0, error: `Testing ${rc.type} connections is not supported yet` };
  } catch (e: any) {
    return { ok: false, env: rc.env, ms: Date.now() - t0, error: e?.message || String(e) };
  }
}
