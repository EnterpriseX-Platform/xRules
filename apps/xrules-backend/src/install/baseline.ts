// Moves a database that was made with "prisma db push" over to migrations.
// Such a database has the tables but no list of the migrations it holds, so "prisma migrate deploy" refuses it. Which ones it
// holds is worked out, not guessed: the migrations are run one after the other in an empty schema beside the real one, and after
// each the tables of both are compared. The first step at which they are the same is where this database stands; the migrations
// up to there are written down as done, and "migrate deploy" runs the later ones. The tables themselves are only read.
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export interface Db { query(text: string, values?: unknown[]): Promise<{ rows: any[] }> }
export type Migration = { name: string; sql: string };
/** One line per table column, list of values (enum), index and foreign key: its name, and what it says. */
export type Shape = Map<string, { of: string; says: string }>;

const SCRATCH = 'xrules_baseline_check';
const HISTORY = '_prisma_migrations';
export const quoted = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The migrations of this version, in the order Prisma runs them. */
export function readMigrations(dir: string): Migration[] {
  return readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && existsSync(join(dir, d.name, 'migration.sql'))).map(d => d.name).sort()
    .map(name => ({ name, sql: readFileSync(join(dir, name, 'migration.sql'), 'utf8') }));
}

const withoutComments = (sql: string) => sql.replace(/--[^\n]*/g, '');
/** A migration that names a schema would leave the empty one beside the real tables: it is not run there. */
export const namesSchema = (sql: string) => /(^|[^\w"'])("public"|public)\s*\./i.test(withoutComments(sql));
/** Does it change rows as well? "db push" makes tables and never ran those steps. */
export const changesRows = (sql: string) => /(^|;|\n)\s*(update|insert\s+into|delete\s+from|with)\b/i.test(withoutComments(sql));

/** Rules of the data that schema.prisma cannot say, so a database made with "db push" does not have them. The first was made
 *  without a condition for a while (20261118160000), which is why indexes of these names are never compared. */
const OUTSIDE_SCHEMA = [
  { since: '20261118160000_one_org_per_user', index: 'workspace_members_userId_one_org', on: '"workspace_members" ("userId") WHERE "userId" IS NOT NULL', says: 'an account may be in one organization only' },
  { since: '20261115090000_tenant_integration_hub', index: 'projects_one_integration_per_tenant', on: `"projects" ("workspaceId") WHERE kind = 'INTEGRATION'`, says: 'an organization has one place for integrations' },
];

/** What the tables of a schema look like. Names of the schema itself are left out of it, so two schemas can be compared. */
export async function readShape(db: Db, schema: string): Promise<Shape> {
  await db.query(`SET search_path TO ${quoted(schema)}`);
  const out: Shape = new Map(); const put = (key: string, of: string, says: string) => out.set(key, { of, says });
  const read = async (sql: string) => (await db.query(sql, [schema])).rows;
  for (const r of await read(`SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS needed
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND c.relname <> '${HISTORY}'`))
    put(`column ${r.table}.${r.column}`, `table ${r.table}`, `${r.type}${r.needed ? ' not null' : ''}`);
  // values are compared without their order: ALTER TYPE adds at the end, "db push" writes them as in the schema
  for (const r of await read(`SELECT t.typname AS name, string_agg(e.enumlabel::text, ', ' ORDER BY e.enumlabel::text) AS labels
      FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = $1 GROUP BY t.typname`))
    put(`values of ${r.name}`, `type ${r.name}`, r.labels);
  // an index with a condition is unknown to Prisma: the tables of "db push" do not have it
  for (const r of await read(`SELECT t.relname AS "table", i.relname AS name, x.indisunique AS "unique", x.indisprimary AS "primary", m.amname AS method, x.indoption::text AS options,
      (SELECT string_agg(pg_get_indexdef(x.indexrelid, k, false), ', ' ORDER BY k) FROM generate_series(1, x.indnatts::int) k) AS columns
      FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid JOIN pg_am m ON m.oid = i.relam JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = $1 AND x.indpred IS NULL AND t.relname <> '${HISTORY}'`))
    if (!OUTSIDE_SCHEMA.some(o => o.index === r.name)) put(`index ${r.name}`, `table ${r.table}`, `${r.primary ? 'primary key' : r.unique ? 'unique' : 'index'} on ${r.table} (${r.columns}) ${r.method} ${r.options}`);
  for (const r of await read(`SELECT t.relname AS "table", c.conname AS name, pg_get_constraintdef(c.oid) AS says
      FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = $1 AND c.contype = 'f'`))
    put(`foreign key ${r.table}.${r.name}`, `table ${r.table}`, r.says);
  return out;
}

export type Difference = { what: string; here: string | null; expected: string | null };
export function differences(here: Shape, expected: Shape): Difference[] {
  return [...new Set([...here.keys(), ...expected.keys()])].sort().map(what => ({ what, here: here.get(what)?.says ?? null, expected: expected.get(what)?.says ?? null })).filter(d => d.here !== d.expected);
}

/** Where the database stands: the first step at which its tables are the same (a later step that changes rows only is then run by
 *  "migrate deploy", as it should be). Tables that no step knows are somebody else's and do not count. */
export function findStep(real: Shape, steps: Shape[]): { step: number } | { step: null; nearest: number; differences: Difference[] } {
  const ours = new Set(steps.flatMap(s => [...s.values()].map(v => v.of)));
  const here: Shape = new Map([...real].filter(([, v]) => ours.has(v.of)));
  let nearest = 0; let least: Difference[] | null = null;
  for (let i = 0; i < steps.length; i++) {
    const d = differences(here, steps[i]);
    if (!d.length) return { step: i };
    if (!least || d.length <= least.length) { least = d; nearest = i; }
  }
  return { step: null, nearest, differences: least || [] };
}

/** The tables after each migration, made in an empty schema that is removed again. Every migration is its own transaction, as with
 *  Prisma: a value added to an enum cannot be used in the transaction that added it. */
async function shapesOf(db: Db, migrations: Migration[]): Promise<Shape[]> {
  const bad = migrations.find(m => namesSchema(m.sql));
  if (bad) throw new Error(`The migration ${bad.name} names a schema, so it cannot be tried beside the tables`);
  await db.query(`DROP SCHEMA IF EXISTS ${quoted(SCRATCH)} CASCADE`);           // left by a run that was cut off
  await db.query(`CREATE SCHEMA ${quoted(SCRATCH)}`);
  try {
    const out: Shape[] = [];
    for (const m of migrations) {
      await db.query(`SET search_path TO ${quoted(SCRATCH)}`);
      await db.query(m.sql); out.push(await readShape(db, SCRATCH));
    }
    return out;
  } finally { await db.query(`DROP SCHEMA IF EXISTS ${quoted(SCRATCH)} CASCADE`); }
}

/** new: no tables of ours. pushed: tables without a list of migrations. migrated: "prisma migrate deploy" knows what to do. */
export type State = 'new' | 'pushed' | 'migrated';
export async function stateOf(db: Db, schema: string): Promise<State> {
  const { rows } = await db.query(`SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') AND c.relname::text = ANY($2::text[])`, [schema, [HISTORY, 'users', 'workspaces', 'projects', 'rules']]);
  const names = rows.map(r => String(r.name));
  if (names.includes(HISTORY) && Number((await db.query(`SELECT count(*) AS n FROM ${quoted(schema)}.${quoted(HISTORY)}`)).rows[0]?.n) > 0) return 'migrated';
  return names.some(n => n !== HISTORY) ? 'pushed' : 'new';
}

export type Baseline = { done: string[]; later: string[]; rowsSkipped: string[]; notKept: string[] };

/** Writes the first `count` migrations down as done, all or none: a list that stops half way would make "migrate deploy" try to
 *  create tables that are there. The table is the one Prisma makes; the CI runs Prisma on it afterwards. */
async function writeDown(db: Db, schema: string, done: Migration[]): Promise<string[]> {
  const notKept: string[] = [];
  await db.query(`SET search_path TO ${quoted(schema)}`);
  await db.query('BEGIN');
  try {
    await db.query(`CREATE TABLE IF NOT EXISTS ${quoted(HISTORY)} (
    id                      VARCHAR(36) PRIMARY KEY NOT NULL,
    checksum                VARCHAR(64) NOT NULL,
    finished_at             TIMESTAMPTZ,
    migration_name          VARCHAR(255) NOT NULL,
    logs                    TEXT,
    rolled_back_at          TIMESTAMPTZ,
    started_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
    applied_steps_count     INTEGER NOT NULL DEFAULT 0
)`);
    const from = Date.now() - done.length;
    for (const [i, m] of done.entries()) {
      const at = new Date(from + i);
      await db.query(`INSERT INTO ${quoted(HISTORY)} (id, checksum, migration_name, started_at, finished_at, applied_steps_count) VALUES ($1, $2, $3, $4, $4, 0)`,
        [randomUUID(), createHash('sha256').update(m.sql).digest('hex'), m.name, at]);
    }
    for (const o of OUTSIDE_SCHEMA) {
      if (!done.some(m => m.name === o.since)) continue;                          // its migration still runs
      await db.query('SAVEPOINT one_index');
      try { await db.query(`CREATE UNIQUE INDEX IF NOT EXISTS ${quoted(o.index)} ON ${o.on}`); }
      catch (e: any) { if (e?.code !== '23505') throw e; await db.query('ROLLBACK TO SAVEPOINT one_index'); notKept.push(o.says); }
    }
    await db.query('COMMIT');
  } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
  return notKept;
}

/** Finds the step and, unless `only look`, writes it down. Throws with what differs when no step fits. */
export async function baseline(db: Db, schema: string, migrations: Migration[], onlyLook = false): Promise<Baseline> {
  const real = await readShape(db, schema); const steps = await shapesOf(db, migrations); const at = findStep(real, steps);
  if (at.step === null) {
    const shown = at.differences.slice(0, 40).map(d => `  ${d.what}: here ${d.here ?? 'missing'}, expected ${d.expected ?? 'none'}`);
    throw new Error([`The tables of this database are not those of any version, so nothing was changed. Nearest is the one after ${migrations[at.nearest]?.name ?? 'no migration'}; it differs in:`,
      ...shown, ...(at.differences.length > shown.length ? [`  and ${at.differences.length - shown.length} more`] : [])].join('\n'));
  }
  const done = migrations.slice(0, at.step + 1);
  const notKept = onlyLook ? [] : await writeDown(db, schema, done);
  return { done: done.map(m => m.name), later: migrations.slice(at.step + 1).map(m => m.name), rowsSkipped: done.filter(m => changesRows(m.sql)).map(m => m.name), notKept };
}
