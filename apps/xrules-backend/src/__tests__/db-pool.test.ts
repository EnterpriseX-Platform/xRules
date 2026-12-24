// npx tsx --test src/__tests__/db-pool.test.ts
// PostgreSQL connections that are used again: one transaction for each use, a lost one is replaced unseen, a busy one is said.
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { pgClient, query, type ResolvedConfig } from '../data/connectors.js';
import { closePools, withConnection } from '../data/pool.js';
import { writeRows } from '../data/writers.js';

let opened: any[] = [], ended = 0, said: string[] = []; let answer: (sql: string, client: any) => any = () => ({ rows: [] });
const P: any = pg.Client.prototype;
mock.method(P, 'connect', function (this: any, cb?: any) { opened.push(this); if (cb) { cb(null); return undefined; } return Promise.resolve(this); } as any);
mock.method(P, 'end', function (cb?: any) { ended++; if (cb) cb(); return Promise.resolve(); } as any);
mock.method(P, 'query', async function (this: any, sql: string) { said.push(sql); return answer(sql, this); } as any);
beforeEach(async () => { await closePools(); opened = []; ended = 0; said = []; answer = () => ({ rows: [{ n: 1 }] }); });
after(async () => { await closePools(); mock.restoreAll(); });

const rc = (cfg: any = {}, o: any = {}): ResolvedConfig => ({ type: 'postgres', env: 'UAT', cfg: { host: 'db.test', user: 'u', password: 'p', ...cfg }, allowedObjects: [], writeTargets: [], ...o }) as any;
const sqlError = (code: string) => Object.assign(new Error('no'), { code, severity: 'ERROR' });

test('two lookups use one connection, each in a transaction of its own', async () => {
  assert.deepEqual(await query(rc(), 'select 1', [], 1, 5000), [{ n: 1 }]); await query(rc(), 'select 1', [], 1, 5000);
  assert.equal(opened.length, 1); assert.equal(ended, 0); const one = said.slice(0, 4); assert.deepEqual([one[0], one[1], one[3]], ['BEGIN READ ONLY', 'SET LOCAL statement_timeout = 5000', 'ROLLBACK']); assert.deepEqual(said.slice(4), one);
  await query(rc({ password: 'other' }), 'select 1'); assert.equal(opened.length, 2, 'other settings, another connection');
});
test('rows are written in one transaction, and taken back when one of them is refused', async () => {
  const to = rc({}, { writeTargets: ['APP.T'] }); assert.equal(await writeRows(to, 'APP.T', [{ a: 1 }, { a: 2 }]), 2); assert.deepEqual([said[0], said.at(-1), said.length], ['BEGIN', 'COMMIT', 3]);
  said = []; answer = sql => { if (/^INSERT/.test(sql)) throw sqlError('23505'); return { rows: [] }; };
  await assert.rejects(writeRows(to, 'APP.T', [{ a: 1 }]), { code: '23505' }); assert.equal(said.at(-1), 'ROLLBACK'); assert.equal(opened.length, 1); assert.equal(ended, 0, 'the database answered: the connection is fine');
});
test('a connection that broke is not used again', async () => {
  answer = sql => { if (/select/.test(sql)) throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }); return { rows: [] }; };
  await assert.rejects(query(rc(), 'select 1'), /ECONNRESET/); assert.equal(ended, 1);
  answer = sql => { if (/select/.test(sql)) throw sqlError('57P01'); if (sql === 'ROLLBACK') throw new Error('Connection terminated'); return { rows: [] }; };
  await assert.rejects(query(rc(), 'select 1'), { code: '57P01' }); assert.deepEqual([opened.length, ended], [2, 2]);
});
test('a connection that is cut while it is in use ends its query, not the server', async () => {
  // an error event that nobody listens to is thrown, here by emit itself
  answer = (sql, c) => { if (/select/.test(sql)) { assert.equal(c.emit('error', new Error('cut')), true); throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }); } return { rows: [] }; };
  await assert.rejects(query(rc(), 'select 1'), /ECONNRESET/); assert.equal(ended, 1);
  assert.equal(pgClient({ host: 'db.test' }).emit('error', new Error('cut')), true, 'one that is not of a pool');
});
test('one that was cut while it lay idle is replaced before anything is asked', async () => {
  await query(rc(), 'select 1'); const first = opened[0]; answer = (_sql, c) => { if (c === first) throw new Error('Connection terminated unexpectedly'); return { rows: [{ n: 2 }] }; };
  assert.deepEqual(await query(rc(), 'select 1'), [{ n: 2 }]); assert.deepEqual([opened.length, ended], [2, 1]);
  answer = () => { throw new Error('Connection terminated unexpectedly'); }; await assert.rejects(query(rc(), 'select 1'), /terminated unexpectedly/); assert.equal(opened.length, 3, 'a new one that fails too is the answer');
});
test('when every connection is in use for too long, that is said', async () => {
  process.env.XRULES_DB_POOL_WAIT_MS = '40'; let free = () => {}; const held = new Promise<void>(ok => { free = ok; }); const awake = setInterval(() => {}, 1000);
  try {
    const one = rc({ poolMax: 1 }); const long = withConnection(one, () => held); await new Promise(r => setImmediate(r));
    await assert.rejects(query(one, 'select 1'), (e: any) => { assert.deepEqual([e.code, e.statusCode, e.message], ['DATABASE_BUSY', 503, 'The database connection is busy']); return true; });
    const waits = query(one, 'select 1'); free(); await long; assert.deepEqual(await waits, [{ n: 1 }]); assert.equal(opened.length, 1);
  } finally { delete process.env.XRULES_DB_POOL_WAIT_MS; clearInterval(awake); free(); }
});
