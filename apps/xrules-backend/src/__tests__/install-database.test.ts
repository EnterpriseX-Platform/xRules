// npx tsx --test src/__tests__/install-database.test.ts
// The step that makes the tables of an installation, and the way over for a database made with "prisma db push". What Postgres and
// Prisma do with it is tried on a real database in the workflow "Packaged install".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { baseline, changesRows, differences, findStep, namesSchema, quoted, readMigrations, stateOf, type Db, type Shape } from '../install/baseline.js';
import { addressOf, hindrance, isAway, main, otherKind, takeTurn } from '../install/database.js';

const shape = (o: Record<string, string>): Shape => new Map(Object.entries(o).map(([k, says]) => [k, { of: `table ${k.split(' ')[1].split('.')[0]}`, says }]));
const S1 = { 'column a.id': 'text not null' }; const S2 = { ...S1, 'column a.name': 'text' }; const S3 = { ...S2, 'column b.id': 'text not null' };

test('the step is the first one with the same tables; tables of somebody else do not count', () => {
  const steps = [S1, S2, S2, S3].map(shape);                                    // the third changed rows only
  assert.deepEqual(findStep(shape(S1), steps), { step: 0 }); assert.deepEqual(findStep(shape(S2), steps), { step: 1 }); assert.deepEqual(findStep(shape(S3), steps), { step: 3 });
  assert.deepEqual(findStep(shape({ ...S2, 'column theirs.id': 'integer' }), steps), { step: 1 });
});
test('no step fits: the nearest is told with what differs, and nothing is guessed', () => {
  const at = findStep(shape({ ...S3, 'column b.id': 'integer', 'column a.extra': 'text' }), [S1, S2, S3].map(shape));
  assert.ok(at.step === null); assert.equal(at.nearest, 2);
  assert.deepEqual(at.differences, [{ what: 'column a.extra', here: 'text', expected: null }, { what: 'column b.id', here: 'integer', expected: 'text not null' }]);
  assert.equal(findStep(shape(S1), []).step, null); assert.deepEqual(differences(shape(S2), shape(S2)), []);
});

const all = readMigrations(join(__dirname, '../../prisma/migrations'));
test('every migration can be tried in an empty schema: none names one, none needs to stand outside a transaction', () => {
  assert.equal(all[0].name, '000_baseline'); assert.deepEqual(all.map(m => m.name), all.map(m => m.name).sort());
  for (const m of all) { assert.ok(!namesSchema(m.sql), m.name); assert.doesNotMatch(m.sql.replace(/--[^\n]*/g, ''), /\bconcurrently\b|^\s*(commit|begin)\s*;/im, m.name); }
  assert.ok(namesSchema('ALTER TABLE "public"."rules" ADD x int') && namesSchema('update public.rules set x = 1')); assert.ok(!namesSchema('-- public.rules\nSELECT 1') && !namesSchema('ALTER TABLE "publications" ADD x int'));
});
test('a step that changes rows is told from one that makes tables', () => {
  const rows = new Set(all.filter(m => changesRows(m.sql)).map(m => m.name));
  for (const n of ['20261201150000_cases_on_their_rule', '20261202020000_tags_collections_views', '20261222090000_served_versions', '20261222100000_product_approved_copy', '20261201235000_dedupe_alert_events']) assert.ok(rows.has(n), n);
  assert.ok(!rows.has('000_baseline') && !rows.has('20261202010000_deleted_items'));
  assert.ok(!changesRows('ALTER TABLE a ADD CONSTRAINT f FOREIGN KEY (x) REFERENCES b(id) ON DELETE CASCADE ON UPDATE CASCADE;\n-- UPDATE a SET x = 1'));
});

/** A database that answers the questions of readShape from lists; `real` are the tables, each migration adds one column. */
function fake(o: { real: string[]; names?: string[]; history?: number; dupes?: boolean; failInsert?: boolean }) {
  const log: string[] = []; const inserted: any[][] = []; let path = ''; let made: string[] = [];
  const db: Db = { query: async (text, values) => {
    const t = text.trim(); log.push(t.split('\n')[0].slice(0, 90));
    const set = t.match(/^SET search_path TO "(.+)"$/); if (set) path = set[1];
    if (/^DROP SCHEMA/.test(t)) made = [];
    const add = t.match(/^ADD (\w+)$/); if (add) { assert.equal(path, 'xrules_baseline_check'); made.push(add[1]); }
    if (o.dupes && /^CREATE UNIQUE INDEX/.test(t)) throw Object.assign(new Error('could not create unique index'), { code: '23505' });
    if (/^INSERT INTO/.test(t)) { if (o.failInsert && inserted.length) throw new Error('disk full'); inserted.push(values as any[]); }
    if (/FROM pg_attribute/.test(t)) return { rows: (values![0] === 'xrules_baseline_check' ? made : o.real).map(column => ({ table: 'rules', column, type: 'text', needed: false })) };
    if (/^SELECT c\.relname AS name/.test(t)) return { rows: (o.names || []).map(name => ({ name })) };
    if (/^SELECT count/.test(t)) return { rows: [{ n: String(o.history ?? 0) }] };
    return { rows: [] };
  } };
  return { db, log, inserted };
}
const steps = [{ name: '1_first', sql: 'ADD one' }, { name: '2_second', sql: 'ADD two' }, { name: '3_third', sql: 'ADD three' }];

test('baseline writes down the migrations the database holds, all in one transaction, and leaves the rest to migrate', async () => {
  const f = fake({ real: ['one', 'two'] }); const r = await baseline(f.db, 'public', steps);
  assert.deepEqual([r.done, r.later], [['1_first', '2_second'], ['3_third']]); assert.deepEqual(f.inserted.map(v => v[2]), ['1_first', '2_second']);
  for (const v of f.inserted) assert.match(v[1], /^[0-9a-f]{64}$/); assert.ok(+f.inserted[0][3] < +f.inserted[1][3]);
  assert.ok(f.log.indexOf('BEGIN') < f.log.findIndex(l => l.startsWith('CREATE TABLE IF NOT EXISTS "_prisma_migrations"')) && f.log[f.log.length - 1] === 'COMMIT');
  const gone = f.log.lastIndexOf('DROP SCHEMA IF EXISTS "xrules_baseline_check" CASCADE'); assert.ok(gone > 0 && gone < f.log.indexOf('BEGIN'));   // the empty schema is gone before anything is written
});
test('only looking, and a database that fits nowhere, write nothing', async () => {
  const look = fake({ real: ['one'] }); assert.deepEqual((await baseline(look.db, 'public', steps, true)).done, ['1_first']); assert.ok(!look.log.includes('BEGIN'));
  const other = fake({ real: ['one', 'mine'] }); await assert.rejects(baseline(other.db, 'public', steps), /not those of any version[^]*column rules\.mine: here text, expected none/); assert.ok(!other.log.includes('BEGIN'));
  const bad = fake({ real: ['one'] }); await assert.rejects(baseline(bad.db, 'public', [{ name: 'x', sql: 'ALTER TABLE public.a ADD b int' }]), /names a schema/); assert.ok(!bad.log.some(l => l.startsWith('CREATE SCHEMA')));
});
test('a list of migrations is never left half written', async () => {
  const f = fake({ real: ['one', 'two'], failInsert: true }); await assert.rejects(baseline(f.db, 'public', steps), /disk full/); assert.equal(f.log[f.log.length - 1], 'ROLLBACK'); assert.ok(!f.log.includes('COMMIT'));
});
test('rules of the data that schema.prisma cannot say are made, or told where rows are against them', async () => {
  const mine = [{ name: '20261115090000_tenant_integration_hub', sql: 'ADD one' }, { name: '20261118160000_one_org_per_user', sql: 'ADD two' }];
  const f = fake({ real: ['one', 'two'] }); assert.deepEqual((await baseline(f.db, 'public', mine)).notKept, []); assert.equal(f.log.filter(l => l.startsWith('CREATE UNIQUE INDEX')).length, 2);
  const first = fake({ real: ['one'] }); await baseline(first.db, 'public', mine); assert.equal(first.log.filter(l => l.startsWith('CREATE UNIQUE INDEX')).length, 1);   // the other one comes with its migration
  const d = fake({ real: ['one', 'two'], dupes: true }); assert.equal((await baseline(d.db, 'public', mine)).notKept.length, 2); assert.equal(d.log.filter(l => l.startsWith('ROLLBACK TO')).length, 2); assert.equal(d.log[d.log.length - 1], 'COMMIT');
});

test('new, pushed or migrated', async () => {
  const at = (names: string[], history?: number) => stateOf(fake({ real: [], names, history }).db, 'public');
  assert.equal(await at([]), 'new'); assert.equal(await at(['rules', 'users']), 'pushed'); assert.equal(await at(['_prisma_migrations', 'rules'], 3), 'migrated');
  assert.equal(await at(['_prisma_migrations', 'rules'], 0), 'pushed'); assert.equal(await at(['_prisma_migrations'], 0), 'new');
});
test('a new installation is not made with published secrets; one with data goes on, unless it asked to be strict', () => {
  const weak = { NODE_ENV: 'production', JWT_SECRET: 'xrules-shared-secret-key-change-in-production-min32', CONNECTION_ENC_KEY: 'a'.repeat(40) };
  assert.equal(hindrance('new', weak)!.code, 4); assert.match(hindrance('new', weak)!.lines[0], /^JWT_SECRET is a value published/); assert.equal(hindrance('migrated', weak), null);
  assert.equal(hindrance('migrated', { ...weak, XRULES_STRICT_SECRETS: 'true' })!.code, 4); assert.equal(hindrance('new', { ...weak, JWT_SECRET: 'b'.repeat(40) }), null);
  assert.equal(hindrance('new', { ...weak, JWT_SECRET: 'short but mine' }), null); assert.equal(hindrance('new', { JWT_SECRET: '' }), null);   // development
  assert.equal(hindrance('pushed', weak)!.code, 3); assert.match(hindrance('pushed', weak)!.lines.join(' '), /database\.js baseline/);
});
test('the address of the database: schema and encryption as Prisma reads them', () => {
  const a = addressOf('postgresql://u:p%40ss@db:5433/x?schema=mine&connection_limit=5'); assert.equal(a.schema, 'mine'); assert.equal(a.attempts.length, 2);
  assert.equal(a.attempts[0].connectionString, 'postgresql://u:p%40ss@db:5433/x'); assert.deepEqual(a.attempts.map(c => c.ssl), [{ rejectUnauthorized: false }, undefined]);   // encrypted first, as Prisma does
  assert.deepEqual(addressOf('postgres://u:p@db/x?sslmode=require').attempts.map(c => c.ssl), [{ rejectUnauthorized: false }]); assert.deepEqual(addressOf('postgres://u:p@db/x?sslmode=require&sslaccept=strict').attempts.map(c => c.ssl), [{ rejectUnauthorized: true }]);
  assert.deepEqual(addressOf('postgres://u:p@db/x?sslmode=disable').attempts.map(c => c.ssl), [undefined]); assert.equal(addressOf('postgres://u:p@db/x').schema, 'public');
  assert.match(String(addressOf('postgresql://u:p@localhost/x?host=/var/run/postgresql').attempts[0].connectionString), /\?host=/);
  for (const url of ['mysql://db/x', 'nonsense']) assert.throws(() => addressOf(url), e => e instanceof Error && !e.message.includes(url));
});
test('a server that is starting is waited for, a wrong password is not', () => {
  for (const e of [{ code: 'ECONNREFUSED' }, { code: '57P03' }, { errors: [{ code: 'ECONNREFUSED' }] }, { message: 'Connection terminated due to connection timeout' }]) assert.ok(isAway(e)); for (const e of [{ code: '28P01' }, { code: '3D000' }, new Error('x'), undefined]) assert.ok(!isAway(e));
});
test('the other kind of connection is tried only where the server refuses this kind', () => {
  assert.ok(otherKind(new Error('The server does not support SSL connections')) && otherKind({ code: '28000' }));
  for (const e of [{ code: '28P01' }, { code: 'ECONNREFUSED' }, new Error('self-signed certificate'), undefined]) assert.ok(!otherKind(e));
});
test('copies wait for their turn', async () => {
  let asked = 0; await takeTurn({ query: async () => ({ rows: [{ mine: ++asked === 3 }] }) }, 1000, 1); assert.equal(asked, 3);
  await assert.rejects(takeTurn({ query: async () => ({ rows: [{ mine: false }] }) }, 5, 1), /Another copy/);
});
test('a wrong command does nothing', async () => { for (const a of [[], ['reset'], ['migrate', '--check'], ['baseline', '--force'], ['baseline', '--check', 'x']]) assert.equal(await main(a), 2); assert.equal(quoted('a"b'), '"a""b"'); });
