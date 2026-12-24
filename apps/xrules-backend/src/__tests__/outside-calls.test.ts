// npx tsx --test src/__tests__/outside-calls.test.ts
// Calls to other systems with a price: what a run made, left out and found kept, how that is kept with the run and shown on API traffic;
// and a Call API step that goes over a connection of the project.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { httpRequest } from '../data/connectors.js';
import { clean } from '../platform/kept-values.js';
import { traffic } from '../platform/monitor.js';
import { counting, forgetCurrencies, leftOut, noCalls, priceOf } from '../platform/outside-calls.js';
import { rehearse } from '../platform/reach-out.js';
import { invalidateArtifacts, runArtifact } from '../platform/runner.js';
import { callerText } from '../platform/served.js';
import * as conns from '../services/connections.service.js';
import { runFlow } from '../services/flow-runtime.service.js';

let asked: { sql: string; args: any[] }[] = []; let answer: (sql: string) => any[] = () => [];
Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (sql: string, ...args: any[]) => { asked.push({ sql, args }); return answer(sql); }, configurable: true });

let server: Server; let at = ''; let got: { method: string; url: string; headers: any }[] = []; let failures = 0;
before(async () => {
  server = createServer((q, r) => {
    got.push({ method: String(q.method), url: String(q.url), headers: q.headers });
    if (q.url!.includes('/flaky') && failures-- > 0) { r.statusCode = 503; r.end('{}'); return; }
    if (q.url!.includes('/down')) { r.statusCode = 500; r.end('{}'); return; }
    if (q.url!.includes('/moved')) { r.statusCode = 302; r.setHeader('location', '/ok'); r.end(); return; }
    r.setHeader('content-type', 'application/json'); r.end('{"score":700}');
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok)); at = `http://127.0.0.1:${(server.address() as any).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

/** steps by id; lines as "a>b" or "a:handle>b" */
const graph = (steps: Record<string, any>, ...lines: string[]): any => ({
  nodes: Object.entries(steps).map(([id, s]) => ({ id, data: {}, ...s })),
  edges: lines.map(l => { const [from, target] = l.split('>'); const [source, sourceHandle] = from.split(':'); return { source, target, ...(sourceHandle && { sourceHandle }) }; }),
});
const ask = (price: any, path = '/ok', o: any = {}) => ({ type: 'http', data: { url: `${at}${path}`, price, outputAs: 'got', ...o } });
const IN = { type: 'input' }; const OUT = { type: 'output' };
const YOUNG = { type: 'condition', data: { branches: [{ id: 'no', condition: 'input.age < 20' }] } };
const none = async () => null;
async function count(g: any, input: any = {}) {
  const s = noCalls(); let error: string | undefined; let out: any;
  try { out = await counting(s, () => runFlow(g, input, none, { projectId: 'p1' })); } catch (e: any) { error = e.message; }
  return { ...s, out, error };
}
const figures = (c: any) => [c.made, c.avoided, c.reused, c.cost, c.saved];

let seq = 0;
function flow(slug: string, g: any, o: any = {}) {
  const f = { id: `c${String(++seq).padStart(24, 'x')}`, projectId: 'p1', topicId: null, name: slug, slug, alias: null, kind: 'DECISION', status: 'PUBLISHED', version: 1, graph: g, challenger: null, createdAt: new Date(), ...o };
  db('flow').push(f); db('flowVersion').push({ id: `v-${f.id}`, flowId: f.id, version: 1, status: 'PUBLISHED', graph: g });
  return f;
}
const connection = (slug: string, cfg: any, o: any = {}) => db('connection').push({ id: `cn-${slug}`, projectId: 'p1', slug, name: slug, type: 'HTTP', meta: {}, configEnc: conns.encrypt(JSON.stringify(cfg)), createdAt: new Date(), updatedAt: new Date(), ...o });
const record = { targetType: 'decision_flow' };
const kept = () => db('execution').map(e => e.lineage);

beforeEach(() => {
  reset(); invalidateArtifacts(); forgetCurrencies(); asked = []; answer = () => []; got = []; failures = 0;
  db('workspace').find(w => w.id === 'ws1').settings = { currency: 'EUR' };
});

// ---------------------------------------------------------------- counting
test('only a call, data set lookup or database lookup with a real price is counted', () => {
  assert.equal(priceOf({ type: 'http', data: { url: 'x', price: '2.5' } }), 2.5); assert.equal(priceOf({ type: 'lookup', data: { dataset: 'd', price: 1 } }), 1);
  assert.equal(priceOf({ type: 'dblookup', data: { connection: 'c', sql: 'select 1', price: 3 } }), 3); assert.equal(priceOf({ data: { kind: 'HTTP', connection: 'c', price: 4 } }), 4);
  for (const price of [undefined, null, '', ' ', 0, -1, 'x', NaN, Infinity, true]) assert.equal(priceOf({ type: 'http', data: { url: 'x', price } }), 0, String(price));
  assert.equal(priceOf({ type: 'notify', data: { url: 'x', price: 5 } }), 0); assert.equal(priceOf({ type: 'dblookup', data: { optional: true, price: 5 } }), 0, 'not set up: it calls nothing');
});
test('a request answered before the call avoids it, one that needs it pays for it', async () => {
  const g = graph({ in: IN, c: YOUNG, bureau: ask(12.5), out: OUT }, 'in>c', 'c:no>out', 'c:else>bureau', 'bureau>out');
  assert.deepEqual(figures(await count(g, { age: 18 })), [0, 1, 0, 0, 12.5]); assert.equal(got.length, 0);
  assert.deepEqual(figures(await count(g, { age: 30 })), [1, 0, 0, 12.5, 0]); assert.equal(got.length, 1);
});
test('a second try is a second call; an address that is refused is none', async () => {
  failures = 1; assert.deepEqual(figures(await count(graph({ in: IN, b: ask(2, '/flaky', { retries: 2, retryWaitMs: 1 }), out: OUT }, 'in>b', 'b>out'))), [2, 0, 0, 4, 0]);
  const r = await count(graph({ in: IN, b: { type: 'http', data: { url: 'http://169.254.169.254/x', price: 2 } }, out: OUT }, 'in>b', 'b>out'));
  assert.match(r.error!, /cannot be called/); assert.deepEqual(figures(r), [0, 0, 0, 0, 0]);
});
test('a result found kept is avoided and reused', async () => {
  const g = graph({ in: IN, look: { type: 'cache', data: { key: 'bureau-{{input.id}}', outputAs: 'got' } }, bureau: ask(10), keep: { type: 'cache', data: { mode: 'set', key: 'bureau-{{input.id}}', from: 'got' } }, out: OUT },
    'in>look', 'look:hit>out', 'look:miss>bureau', 'bureau>keep', 'keep>out');
  assert.deepEqual(figures(await count(g, { id: 'reuse-1' })), [1, 0, 0, 10, 0]);
  const again = await count(g, { id: 'reuse-1' }); assert.deepEqual(figures(again), [0, 1, 1, 0, 10]); assert.deepEqual(again.out.got, { score: 700 }); assert.equal(got.length, 1);
});
test('what a call keeps is read by every copy of the server, stored encrypted, until its time is over', async () => {
  const g = graph({ in: IN, look: { type: 'cache', data: { key: 'bureau-{{input.id}}', outputAs: 'got' } }, bureau: ask(10), keep: { type: 'cache', data: { mode: 'set', key: 'bureau-{{input.id}}', from: 'got', ttlSeconds: 60 } }, out: OUT },
    'in>look', 'look:hit>out', 'look:miss>bureau', 'bureau>keep', 'keep>out');
  await count(g, { id: 'shared-1' }); const [row] = db('keptValue'); assert.equal(db('keptValue').length, 1); assert.doesNotMatch(JSON.stringify(row), /700|shared-1/);
  assert.ok(Math.abs(+row.expiresAt - Date.now() - 60_000) < 5_000);
  const calls = got.length; assert.deepEqual((await count(g, { id: 'shared-1' })).out.got, { score: 700 }); assert.equal(got.length, calls);
  row.expiresAt = new Date(Date.now() - 1); await count(g, { id: 'shared-1' }); assert.equal(got.length, calls + 1, 'asked again');
  assert.equal(db('keptValue').length, 1); db('keptValue')[0].expiresAt = new Date(Date.now() - 1); await clean(); assert.equal(db('keptValue').length, 0);
  await rehearse(new Set(), () => count(g, { id: 'shared-2' })); assert.equal(db('keptValue').length, 0, 'a simulation leaves nothing');
});
test('a store that cannot be reached does not fail the decision', async () => {
  const table = prisma.keptValue; const down = async () => { throw new Error('connection lost'); }; Object.defineProperty(prisma, 'keptValue', { value: { upsert: down, findUnique: down }, configurable: true });
  const said = console.error; console.error = () => {};
  try {
    const g = graph({ in: IN, look: { type: 'cache', data: { key: 'k-{{input.id}}', outputAs: 'got' } }, bureau: ask(10), keep: { type: 'cache', data: { mode: 'set', key: 'k-{{input.id}}', from: 'got' } }, out: OUT },
      'in>look', 'look:hit>out', 'look:miss>bureau', 'bureau>keep', 'keep>out');
    assert.deepEqual(figures(await count(g, { id: 'down-1' })), [1, 0, 0, 10, 0]); assert.deepEqual(figures(await count(g, { id: 'down-1' })), [0, 1, 1, 0, 10]);
  } finally { console.error = said; Object.defineProperty(prisma, 'keptValue', { value: table, configurable: true }); }
});
test('a run that failed, or refused the request, saved nothing', async () => {
  const failed = await count(graph({ in: IN, a: ask(3, '/down'), b: ask(5), out: OUT }, 'in>a', 'a>b', 'b>out')); assert.match(failed.error!, /answered 500/); assert.deepEqual(figures(failed), [1, 0, 0, 3, 0]);
  const g = graph({ in: IN, c: YOUNG, no: { type: 'stop', data: { status: 400, body: { error: 'x' } } }, b: ask(5), out: OUT }, 'in>c', 'c:no>no', 'c:else>b', 'b>out');
  assert.deepEqual(figures(await count(g, { age: 18 })), [0, 0, 0, 0, 0]);
});
test('of two suppliers only one counts, and a stand-in that was not needed is no saving', async () => {
  const either = graph({ in: IN, c: YOUNG, a: ask(10), b: ask(20), out: OUT }, 'in>c', 'c:no>a', 'c:else>b', 'a>out', 'b>out');
  assert.deepEqual(figures(await count(either, { age: 18 })), [1, 0, 0, 10, 0]); assert.deepEqual(leftOut(either, { reached: new Set(['in']), failed: new Set(), hits: new Set(), made: 0, cost: 0 }).avoided, ['b']);
  const standIn = (path: string) => graph({ in: IN, a: ask(10, path), z: ask(5), b: ask(20), out: OUT }, 'in>a', 'a>z', 'z>out', 'a:error>b', 'b>out');
  assert.deepEqual(figures(await count(standIn('/ok'))), [2, 0, 0, 15, 0]);
  assert.deepEqual(figures(await count(standIn('/down'))), [2, 0, 0, 30, 0], 'z was not reached because a failed');
});
test('every line of a Parallel counts', async () => {
  const g = graph({ in: IN, c: YOUNG, p: { type: 'parallel' }, a: ask(10), b: ask(20, '/ok', { outputAs: 'more' }), j: { type: 'join' }, out: OUT }, 'in>c', 'c:no>out', 'c:else>p', 'p>a', 'p>b', 'a>j', 'b>j', 'j>out');
  assert.deepEqual(figures(await count(g, { age: 18 })), [0, 2, 0, 0, 30]); assert.deepEqual(figures(await count(g, { age: 30 })), [2, 0, 0, 30, 0]);
});
test('a step left out of a simulation is neither made nor avoided', async () => {
  const s = noCalls(); const g = graph({ in: IN, a: ask(10, '/ok', { method: 'POST' }), out: OUT }, 'in>a', 'a>out');
  await rehearse(new Set(), () => counting(s, () => runFlow(g, {}, none, { projectId: 'p1' }))); assert.deepEqual(figures(s), [0, 0, 0, 0, 0]); assert.equal(got.length, 0);
});
test('a data set lookup counts, and a circle in the drawing does not hang the counting', async () => {
  db('dataset').push({ id: 'ds', projectId: 'p1', slug: 'rates', name: 'rates', activeSnapshotId: 'sn', rowCount: 1, piiFields: [], createdAt: new Date(), updatedAt: new Date() });
  db('datasetSnapshot').push({ id: 'sn', datasetId: 'ds', status: 'ACTIVE', rowCount: 1, createdAt: new Date() }); db('datasetRow').push({ id: 'r', snapshotId: 'sn', idx: 0, key: 'A', data: { rate: 3 } });
  const r = await count(graph({ in: IN, l: { type: 'lookup', data: { dataset: 'rates', key: ['{{input.code}}'], price: 1.5, outputAs: 'rate' } }, out: { type: 'output', data: { pick: 'rate' } } }, 'in>l', 'l>out'), { code: 'A' });
  assert.deepEqual(r.out, { rate: 3 }); assert.deepEqual(figures(r), [1, 0, 0, 1.5, 0]);
  const round = graph({ in: IN, c: YOUNG, a: ask(10), out: OUT }, 'in>c', 'c:no>out', 'c:else>a', 'a>c'); assert.deepEqual(figures(await count(round, { age: 18 })), [0, 1, 0, 0, 10]);
});

// ---------------------------------------------------------------- with the run
test('the sums are kept with the run, sub-flows included, in the money of the organization', async () => {
  flow('sub', graph({ in: IN, b: ask(4), out: OUT }, 'in>b', 'b>out'));
  const main = flow('main', graph({ in: IN, s: { type: 'callDecisionFlow', data: { flow: 'sub' } }, c: YOUNG, b: ask(10), out: OUT }, 'in>s', 's>c', 'c:no>out', 'c:else>b', 'b>out'));
  const r = await runArtifact('p1', main.id, { age: 18 }, { record }); const want = { made: 1, avoided: 1, reused: 0, cost: 4, saved: 10, currency: 'EUR' };
  assert.equal(r.error, undefined); assert.deepEqual(r.calls, want); assert.equal(kept().length, 1); assert.deepEqual(kept()[0].calls, want);
  db('workspace').find(w => w.id === 'ws1').settings = {}; forgetCurrencies();
  assert.equal((await runArtifact('p1', main.id, { age: 18 }, { record })).calls!.currency, '');
});
test('without a price nothing is counted, and an answer cannot say what it cost', async () => {
  const lie = { type: 'output', data: { return: { lineage: { calls: { made: 0, avoided: 999, saved: 1e9 }, datasets: { d: 'v1' } } } } };
  const free = flow('free', graph({ in: IN, b: ask(undefined), out: lie }, 'in>b', 'b>out')); const r = await runArtifact('p1', free.id, {}, { record });
  assert.equal('calls' in r, false); assert.deepEqual(kept()[0], { datasets: { d: 'v1' } });
  const paid = flow('paid', graph({ in: IN, b: ask(2), out: lie }, 'in>b', 'b>out')); await runArtifact('p1', paid.id, {}, { record });
  assert.deepEqual(kept()[1].calls, { made: 1, avoided: 0, reused: 0, cost: 2, saved: 0, currency: 'EUR' });
});
test('a request answered before the Product decision belongs to the product the flow is for', async () => {
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', product: 'Loan', shape: 'questions', stages: null, settings: null, deletedAt: null }, { id: 'far', projectId: 'x1', name: 'Far', deletedAt: null });
  const early = (price: any, topicId: string) => graph({ in: IN, c: YOUNG, b: ask(price), t: { type: 'topicCall', data: { topicId } }, out: OUT }, 'in>c', 'c:no>out', 'c:else>b', 'b>t', 't>out');
  for (const [slug, price, id] of [['one', 5, 't1'], ['two', undefined, 't1'], ['three', 5, 'far']] as const) await runArtifact('p1', flow(slug, early(price, id)).id, { age: 18 }, { record });
  assert.deepEqual(kept().map(l => l?.topicId), ['t1', undefined, undefined]); assert.equal(kept()[1], undefined, 'a flow without prices is kept as before');
});

// ---------------------------------------------------------------- over a connection
const TOKEN = 'token-nobody-may-see';
test('Call API over a connection: the address and the token come from it, what the flow puts in stays one piece of the path', async () => {
  connection('core', { baseUrl: `${at}/v1/`, token: TOKEN, headers: { 'X-Client': 'one' } }); const trace: any[] = [];
  const step = ask(1, '', { connection: 'core', url: '/customers/{{input.id}}?full=1', headers: { Authorization: 'mine', 'x-client': 'two', Host: 'elsewhere.example', 'x-more': 'yes' } });
  const out = await runFlow(graph({ in: IN, a: step, out: OUT }, 'in>a', 'a>out'), { id: 'a/../b?x=1#c' }, none, { projectId: 'p1', trace });
  assert.deepEqual(out.got, { score: 700 }); assert.equal(got[0].url, '/v1/customers/a%2F..%2Fb%3Fx%3D1%23c?full=1');
  assert.equal(got[0].headers.authorization, `Bearer ${TOKEN}`); assert.equal(got[0].headers['x-client'], 'one'); assert.equal(got[0].headers['x-more'], 'yes'); assert.ok(at.endsWith(got[0].headers.host));
  assert.doesNotMatch(JSON.stringify(trace), new RegExp(TOKEN));
});
test('an error of such a step names the path only; a redirect is not followed', async () => {
  connection('core', { baseUrl: `${at}/v1`, token: TOKEN }); const trace: any[] = [];
  const one = (url: string) => runFlow(graph({ in: IN, a: ask(1, '', { connection: 'core', url }), out: OUT }, 'in>a', 'a>out'), { id: '77' }, none, { projectId: 'p1', trace }).then(() => null, (e: any) => e);
  const down = await one('/down?citizen={{input.id}}'); assert.equal(down.message, "HTTP step 'a': GET /down answered 500");
  assert.match((await one('/moved')).message, /answered 302/); assert.deepEqual(got.map(g => g.url), ['/v1/down?citizen=77', '/v1/moved']);
  assert.doesNotMatch(JSON.stringify(trace) + down.message, new RegExp(TOKEN));
});
test('a step cannot leave the address of its connection, and the connection is one of its own project', async () => {
  const rc = (cfg: any, type: any = 'http') => ({ env: 'UAT', type, cfg, allowedObjects: [], writeTargets: [] }); const base = rc({ baseUrl: 'https://api.example/v1', token: TOKEN });
  for (const path of ['https://elsewhere.example/x', 'http://api.example/x', '//elsewhere.example/x', '../admin', '/a/../../admin', '/a/%2e%2E/admin', '/a/.\t./admin', '\\\\elsewhere.example', '/a\\..\\..\\admin']) assert.throws(() => httpRequest(base, path), /stays below/, path);
  assert.equal(httpRequest(base, 'items:batch').url, 'https://api.example/v1/items:batch'); assert.equal(httpRequest(base, '').url, 'https://api.example/v1'); assert.equal(httpRequest(base, '/@elsewhere.example/x').url, 'https://api.example/v1/@elsewhere.example/x');
  const signed = httpRequest(rc({ baseUrl: 'https://ann:p%40ss@api.example/v1?key=k1' }), '/a?b=2'); assert.equal(signed.url, 'https://api.example/v1/a?key=k1&b=2'); assert.equal(signed.headers.get('authorization'), `Basic ${Buffer.from('ann:p@ss').toString('base64')}`); assert.equal(signed.shown, '/a');
  for (const bad of [rc({}), rc({ baseUrl: 'ftp://x/' }), rc({ host: 'h' }, 'postgres'), rc({ baseUrl: 'https://api.example', token: `${TOKEN}\n` , headers: { 'x-a': `${TOKEN}\u0100` } })])
    assert.throws(() => httpRequest(bad, '/a'), (e: any) => callerText(e) === 'a connection this step uses is not set up' && !e.message.includes(TOKEN));
  connection('theirs', { baseUrl: at, token: TOKEN }, { projectId: 'p2' });
  await assert.rejects(runFlow(graph({ in: IN, a: ask(1, '', { connection: 'theirs', url: '/ok' }), out: OUT }, 'in>a', 'a>out'), {}, none, { projectId: 'p1' }), /Connection 'theirs'/); assert.equal(got.length, 0);
});

// ---------------------------------------------------------------- API traffic
test('API traffic: what the calls of an API cost and saved, only for what the person may see', async () => {
  const ann = person('ann', 'ADMIN', { project: 'ADMIN' }); const sums = { calls: 9, made: 4, avoided: 5, reused: 2, cost: 40, saved: 50, currency: 'EUR' };
  answer = sql => (/c\.saved/.test(sql) ? [{ op: 'o1', kind: null, target: null, ...sums }, { op: 'gone', kind: null, target: null, ...sums }, { op: null, kind: 'decision_flow', target: 'f1', ...sums }]
    : /SELECT o\.id, o\.method/.test(sql) ? [{ id: 'o1', method: 'POST', path: '/x', spec: 'Decisions', basePath: 'decisions', version: 1, tenant: 'demo', calls: 9, errors: 0 }]
    : /c\.target AS id/.test(sql) ? [{ kind: 'decision_flow', id: 'f1', name: 'Loan flow', projectId: 'p1', calls: 9, errors: 0 }] : []);
  const t: any = await traffic('p1', ann);
  assert.deepEqual(t.outside, [{ ...sums, id: 'o1', kind: 'operation', method: 'POST', path: '/x', spec: 'Decisions', basePath: 'decisions', version: 1, tenant: 'demo' }, { ...sums, id: 'f1', kind: 'decision_flow', name: 'Loan flow', projectId: 'p1' }]);
  for (const { sql, args } of asked) assert.deepEqual([...new Set(Array.from(sql.matchAll(/\$(\d+)/g), m => Number(m[1])))].sort(), args.map((_, i) => i + 1));
  assert.match(asked.find(a => /c\.saved/.test(a.sql))!.sql, /jsonb_typeof\(e\.lineage->'calls'->'made'\) = 'number'/);
});
