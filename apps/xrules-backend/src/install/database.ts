// The database of an installation, run once before the API starts (docker-compose.production.yml: service "migrate"; Helm and
// k8s: the first container of the API pod). Copies that start together wait for each other, so one of them does the work.
//   node dist/install/database.js migrate            makes the tables, or brings them up to this version
//   node dist/install/database.js baseline           once, for a database made with "prisma db push" (docs/deployment/docker.md)
//   node dist/install/database.js baseline --check   says what baseline would do and writes nothing
// Exit codes: 0 done, 1 failed, 2 wrong use, 3 the database needs baseline first, 4 a new installation without secrets of its own.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { checkSecrets, isOpen, secretText, strictSecrets } from '../config/secrets.js';
import { baseline, readMigrations, stateOf, type Db, type State } from './baseline.js';

const ROOT = resolve(__dirname, '../..');                  // apps/xrules-backend, from src and from dist
const LOCK = 727_073_690;                                  // not the number Prisma takes for itself while it runs
const say = (line: string) => console.log(`[database] ${line}`);
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

/** Prisma's address of the database in the words of the pg driver. sslmode means the same as with Prisma: "require" encrypts and
 *  checks the certificate only with sslaccept=strict; without it encryption is tried first, and a server that has none gets a
 *  plain connection. */
export function addressOf(url: string): { schema: string; attempts: pg.ClientConfig[] } {
  let u: URL; try { u = new URL(url); } catch { throw new Error('DATABASE_URL is not an address of a database'); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error('DATABASE_URL is not an address of a PostgreSQL database');
  const p = u.searchParams; const mode = p.get('sslmode') || 'prefer'; const strict = p.get('sslaccept') === 'strict'; const ca = p.get('sslcert');
  const socket = p.get('host'); const schema = p.get('schema') || 'public';       // all read before the search is emptied, which empties p
  u.search = ''; if (socket) u.searchParams.set('host', socket);
  const plain: pg.ClientConfig = { connectionString: u.toString(), application_name: 'xrules-database', keepAlive: true, connectionTimeoutMillis: 10_000 };
  const tls = (): pg.ClientConfig => ({ ...plain, ssl: { rejectUnauthorized: strict, ...(strict && ca && { ca: readFileSync(resolve(ROOT, 'prisma', ca), 'utf8') }) } });
  return { schema, attempts: mode === 'disable' ? [plain] : mode === 'prefer' ? [tls(), plain] : [tls()] };
}

/** The server is starting or not there yet: worth another try. A wrong password is not. */
const AWAY = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNRESET', 'EHOSTUNREACH', '57P03']);
export const isAway = (e: any): boolean => AWAY.has(e?.code) || (Array.isArray(e?.errors) && e.errors.some(isAway)) || /timeout|terminated unexpectedly/i.test(String(e?.message || ''));

/** The server takes this kind of connection from nobody: worth a try with the other kind. Anything else is the same with both. */
export const otherKind = (e: any): boolean => e?.code === '28000' || /does not support SSL/i.test(String(e?.message || ''));

async function open(attempts: pg.ClientConfig[], waitMs = 120_000): Promise<pg.Client> {
  const until = Date.now() + waitMs; let told = false;
  for (;;) {
    let last: any;
    for (const [i, config] of attempts.entries()) {
      const client = new pg.Client(config); client.on('error', () => {});       // a lost connection shows at the next query
      try { await client.connect(); return client; } catch (e: any) {
        last = e; client.end().catch(() => {});
        if (!otherKind(e) || i === attempts.length - 1) break;
      }
    }
    if (!isAway(last) || Date.now() > until) throw last;
    if (!told) { say('waiting for the database'); told = true; }
    await pause(2000);
  }
}

/** Held by this connection until it closes, so a copy that is stopped lets go of it. */
export async function takeTurn(db: Db, waitMs = 15 * 60_000, step = 2000): Promise<void> {
  const until = Date.now() + waitMs; let told = false;
  while (!(await db.query('SELECT pg_try_advisory_lock($1) AS mine', [LOCK])).rows[0]?.mine) {
    if (Date.now() > until) throw new Error('Another copy has been working on the database for 15 minutes; look at its log first');
    if (!told) { say('another copy is working on the database, waiting for it'); told = true; }
    await pause(step);
  }
}

/** What stands in the way of "migrate", with the exit code; null = go on. A new installation is not made with secrets everybody
 *  can read in this repository; one that has data only gets a warning when it starts, unless XRULES_STRICT_SECRETS is on. */
export function hindrance(state: State, env: Record<string, string | undefined>): { code: number; lines: string[] } | null {
  const known = checkSecrets(env).filter(isOpen);
  if (known.length && (state === 'new' || strictSecrets(env))) return { code: 4, lines: [...known.map(f => secretText(f)), state === 'new' ? 'A new installation needs secrets of its own: ./install.sh makes them, or see docs/self-hosting.md, "Secrets". Nothing was made.' : 'XRULES_STRICT_SECRETS is on. Nothing was changed.'] };
  if (state === 'pushed') return { code: 3, lines: ['This database has tables but no list of its migrations: it was made with "prisma db push".', 'With Docker Compose run ./install.sh: it makes a backup and does what is needed.', 'Elsewhere make a backup, then run once:  node dist/install/database.js baseline', 'See docs/deployment/docker.md, "From db push to migrations". Nothing was changed.'] };
  return null;
}

const prisma = (...args: string[]) => new Promise<number>((done, failed) => {
  const p = spawn(process.execPath, [require.resolve('prisma/build/index.js'), ...args], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CHECKPOINT_DISABLE: '1', PRISMA_HIDE_UPDATE_MESSAGE: '1' } });
  p.on('error', failed); p.on('close', code => done(code ?? 1));
});

async function migrate(db: Db, schema: string): Promise<number> {
  const state = await stateOf(db, schema); const stop = hindrance(state, process.env);
  if (stop) { stop.lines.forEach(say); return stop.code; }
  say(state === 'new' ? 'making the tables' : 'bringing the tables up to this version');
  const code = await prisma('migrate', 'deploy');
  if (code) say('The migrations did not finish; the API must not start on this database. See docs/deployment/docker.md, "When a migration fails".');
  return code;
}

async function base(db: Db, schema: string, onlyLook: boolean): Promise<number> {
  const state = await stateOf(db, schema);
  if (state !== 'pushed') { say(state === 'new' ? 'The database is empty: nothing to do, "migrate" makes the tables' : 'The migrations of this database are already written down: nothing to do'); return 0; }
  say('comparing the tables with every version; they are only read');
  const r = await baseline(db, schema, readMigrations(join(ROOT, 'prisma/migrations')), onlyLook);
  say(`${onlyLook ? 'Would write down' : 'Wrote down'} ${r.done.length} migrations as done, up to ${r.done[r.done.length - 1]}; "migrate" runs ${r.later.length ? `the other ${r.later.length}` : 'nothing more'}`);
  if (r.rowsSkipped.length) { say('"db push" never ran the steps of these that change rows. An installation whose data is older than one of them reads docs/deployment/docker.md, "Steps db push did not run":'); r.rowsSkipped.forEach(n => say(`  ${n}`)); }
  r.notKept.forEach(n => say(`Not kept by the database, because rows are against it: ${n}`));
  return 0;
}

export async function main(args: string[]): Promise<number> {
  const [command, option, ...rest] = args;
  if (!['migrate', 'baseline'].includes(command) || rest.length || (option !== undefined && !(command === 'baseline' && option === '--check'))) { say('use: migrate | baseline [--check]'); return 2; }
  dotenv.config({ path: join(ROOT, '.env') });
  if (!process.env.DATABASE_URL) { say('DATABASE_URL is not set'); return 1; }
  const { schema, attempts } = addressOf(process.env.DATABASE_URL);
  const client = await open(attempts); const db: Db = { query: (text, values) => client.query(text, values as any[] | undefined) };
  try { await takeTurn(db); return command === 'migrate' ? await migrate(db, schema) : await base(db, schema, option === '--check'); } finally { await client.end().catch(() => {}); }
}

if (require.main === module) main(process.argv.slice(2)).then(code => { process.exitCode = code; }, e => { say(String(e?.message || e)); process.exitCode = 1; });
