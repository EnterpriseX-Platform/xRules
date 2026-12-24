// PostgreSQL connections that are used again: a lookup in a decision no longer pays for connecting and signing in each time.
// Every use is one transaction, so nothing of it carries over to the next. One pool for each set of settings, in each copy of the
// API and in each thread of a batch: 3 copies with 10 connections can open 30.
import crypto from 'node:crypto';
import pg from 'pg';
import { AppError } from '../utils/errors.js';
import { pgOptions, type ResolvedConfig } from './connectors.js';

const UNUSED_MS = 5 * 60_000, POOLS = 50, BEGIN_MS = 5000;
const within = (v: unknown) => { const n = Math.floor(Number(v)); return n >= 1 ? Math.min(n, 50) : 0; };
interface Kept { pool: pg.Pool; users: number; at: number }
const pools = new Map<string, Kept>(); let timer: NodeJS.Timeout | null = null;

function poolFor(cfg: Record<string, any>): Kept {
  const id = crypto.createHash('sha256').update(JSON.stringify(cfg)).digest('hex'); const hit = pools.get(id); if (hit) return hit;   // other settings, another pool
  tidy(1);
  const pool = new pg.Pool({ ...pgOptions(cfg), keepAlive: true, keepAliveInitialDelayMillis: 10_000, max: within(cfg.poolMax) || within(process.env.XRULES_DB_POOL_MAX) || 10, connectionTimeoutMillis: Number(process.env.XRULES_DB_POOL_WAIT_MS) || 10_000, idleTimeoutMillis: 30_000, maxLifetimeSeconds: 1800, allowExitOnIdle: true });
  pool.on('error', e => console.warn('[database] an idle connection was lost:', e.message));   // without this the process would end
  // the pool listens to a connection only while it lies idle; one that is cut while it is in use is told by its query as well
  pool.on('connect', c => { c.on('error', () => {}); });
  const kept = { pool, users: 0, at: Date.now() }; pools.set(id, kept);
  if (!timer) { timer = setInterval(() => tidy(), 60_000); timer.unref?.(); }
  return kept;
}
/** Closes the pools nobody used for a while, and the longest unused beyond 50. One in use is left alone. */
function tidy(more = 0) {
  const free = [...pools].filter(([, p]) => !p.users).sort((a, b) => a[1].at - b[1].at); let over = pools.size + more - POOLS;
  for (const [id, p] of free) if (Date.now() - p.at > UNUSED_MS || over > 0) { pools.delete(id); over--; p.pool.end().catch(() => {}); }
  if (!pools.size && timer) { clearInterval(timer); timer = null; }
}

/** An answer of the database (it has a five-character code), so the connection itself is fine. */
const answered = (e: any) => /^[0-9A-Z]{5}$/.test(String(e?.code || '')) && !!e?.severity;
/** Runs work inside one transaction on a connection of the pool: committed when `write`, else read only and taken back. */
export async function withConnection<T>(rc: ResolvedConfig, work: (c: pg.ClientBase) => Promise<T>, write = false): Promise<T> {
  const p = poolFor(rc.cfg); p.users++;
  try {
    const c = await begun(p.pool, write ? 'BEGIN' : 'BEGIN READ ONLY');
    let gone = true;
    try { const out = await work(c); await c.query(write ? 'COMMIT' : 'ROLLBACK'); gone = false; return out; }
    catch (e) { if (answered(e)) gone = await c.query('ROLLBACK').then(() => false, () => true); throw e; }
    finally { c.release(gone); }                                                // a connection that failed, or may still be in the middle of something, is not used again
  } finally { p.users--; p.at = Date.now(); }
}
/** The first words on a connection that lay idle: nobody may be there to answer, and the system would wait for minutes. */
async function soon<T>(p: Promise<T>): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  try { return await Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error('The database did not answer')), BEGIN_MS); })]); } finally { clearTimeout(t); }
}
/** A connection with its transaction open. One that was cut while it lay idle shows it here, before anything was asked: the next one is taken. */
async function begun(pool: pg.Pool, begin: string): Promise<pg.PoolClient> {
  for (let left = pool.idleCount; ; left--) {
    const c = await pool.connect().catch((e: any) => { throw /timeout exceeded when trying to connect/i.test(String(e?.message)) ? new AppError('DATABASE_BUSY', 'The database connection is busy', 503) : e; });
    try { await soon(c.query(begin)); return c; } catch (e) { c.release(true); if (left <= 0) throw e; }
  }
}
/** When the server stops, after its last request. Work still going on in the background is not waited for longer than a moment. */
export async function closePools() {
  if (timer) clearInterval(timer); timer = null; const all = [...pools.values()]; pools.clear();
  await Promise.race([Promise.all(all.map(p => p.pool.end().catch(() => {}))), new Promise<void>(ok => { setTimeout(ok, 2000).unref(); })]);
}
