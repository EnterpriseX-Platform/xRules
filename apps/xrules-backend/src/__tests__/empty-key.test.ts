// npx tsx --test src/__tests__/empty-key.test.ts
// Write to database with an empty key: refused when the step says so, before anything is sent, once, and with a 400 when it came with the request.
import { after, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import pg from 'pg';
import { db, reset } from './fakes.js';
import { closePools } from '../data/pool.js';
import { assertKey, isEmpty } from '../platform/empty-key.js';
import { rehearse } from '../platform/reach-out.js';
import { invalidateArtifacts, runArtifact } from '../platform/runner.js';
import gateway, { invalidateRoutes } from '../routes/gateway.routes.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import * as conns from '../services/connections.service.js';

let sql: string[] = []; const P: any = pg.Client.prototype;
mock.method(P, 'connect', ((done?: any) => (done ? done(null) : Promise.resolve())) as any); mock.method(P, 'end', ((done?: any) => { if (done) done(); return Promise.resolve(); }) as any);
mock.method(P, 'query', (async (q: string) => { sql.push(q); return { rows: [] }; }) as any);
after(async () => { await closePools(); mock.restoreAll(); });

const at = () => ({ createdAt: new Date(), updatedAt: new Date() }); const KEY = 'xr_live_k';
function flow(id: string, steps: any[]) {
  const nodes = [{ id: 'in', type: 'apiInput' }, ...steps, { id: 'out', type: 'apiResponse', data: { status: 200, body: { ok: true } } }];
  const graph = { nodes, edges: nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id })) };
  db('flow').push({ id, projectId: 'p1', slug: id, alias: null, name: id, kind: 'API', status: 'PUBLISHED', version: 1, graph, topicId: null, tags: [], locked: false, challenger: null, ...at() }); db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph, ...at() });
}
const write = (o: any = {}) => ({ id: 'w', type: 'dbWrite', data: { label: 'Save the decision', connection: 'core', table: 'APP.T', key: ['app_id'], fields: [{ column: 'app_id', from: 'input.body.Application.Id' }, { column: 'n', value: 1 }], refuseEmptyKey: true, ...o } });
beforeEach(async () => {
  reset(); invalidateArtifacts(); invalidateRoutes(); forgetApiKeys(); await closePools(); sql = [];
  db('connection').push({ id: 'c1', projectId: 'p1', slug: 'core', name: 'Core', type: 'POSTGRES', meta: {}, configEnc: conns.encrypt(JSON.stringify({ host: 'h', writeTargets: ['APP.T'] })), ...at() });
});
const run = (id: string, body: any) => runArtifact('p1', id, { body });

test('empty is nothing, not zero and not false', () => {
  for (const v of [undefined, null, '', '  ', '\t']) assert.equal(isEmpty(v), true); for (const v of [0, false, 'x', {}, []]) assert.equal(isEmpty(v), false);
  assertKey('s', { key: ['a'], fields: [] }, {}); assertKey('s', { refuseEmptyKey: true, fields: [] }, {}); assertKey('s', { refuseEmptyKey: true, key: ['a'] }, { a: 0 });
});
test('a step that refuses an empty key writes nothing and says which field it was', async () => {
  flow('f', [write()]); assert.equal((await run('f', { Application: { Id: 'a1' } })).error, undefined); assert.equal(sql.filter(q => /^INSERT/.test(q)).length, 1);
  sql = []; for (const body of [{}, { Application: { Id: '' } }, { Application: { Id: ' ' } }, { Application: { Id: null } }]) {
    const r = await run('f', body); assert.equal(r.error, '"Application.Id" is empty: it is the key of the row to write'); assert.deepEqual(r.failure, { code: 'EMPTY_KEY', status: 400, details: [{ step: 'Save the decision', message: r.error }] });
  }
  assert.deepEqual(sql, []); const sim = await rehearse(new Set(), () => run('f', {})); assert.equal(sim.failure?.code, 'EMPTY_KEY', 'a simulation says it too');
});
test('a step without the choice writes as before', async () => { flow('f', [write({ refuseEmptyKey: undefined })]); assert.equal((await run('f', {})).error, undefined); assert.equal(sql.filter(q => /^INSERT/.test(q)).length, 1); });
test('a key the flow worked out is a fault of the flow; neither is tried again', async () => {
  const f = (from: string) => write({ fields: [{ column: 'app_id', from }], retries: 3, retryWaitMs: 1 }); flow('own', [f('result.id')]); flow('sent', [f('input.body.id')]);
  const own = await run('own', {}); assert.deepEqual([own.failure?.code, own.failure?.status], ['EMPTY_KEY', undefined]); assert.match(own.error!, /^"result\.id" is empty/);
  for (const r of [own, await run('sent', {})]) assert.equal(r.trace.filter(s => s.status === 'error').length, 1);
});
test('the API answers 400, and the same Idempotency-Key may be sent again', async () => {
  flow('f', [write()]); db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', basePath: 'loan', version: 1, status: 'PUBLISHED' }); db('apiOperation').push({ id: 'o1', specId: 'a1', flowId: 'f', method: 'POST', path: '/decide' });
  db('apiKey').push({ id: 'k', keyHash: createHash('sha256').update(KEY).digest('hex'), prefix: 'k', workspaceId: 'ws1', scopes: ['execute'], specIds: ['a1'], operationIds: [], projectIds: [], rateLimitPerMin: 1000, active: true });
  const post = (body: any) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const req: any = { method: 'POST', url: '/demo/loan/v1/decide', get path() { return this.url; }, headers: { 'x-api-key': KEY, 'idempotency-key': 'once' }, body, query: {}, ip: '::1', protocol: 'http', get: () => 'x' };
    const res: any = { statusCode: 200, setHeader() {}, getHeader() {}, status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve({ status: this.statusCode, body: b }); return this; } };
    (gateway as any).handle(req, res, (e?: any) => (e ? reject(e) : resolve({ status: 404, body: null })));
  });
  const no = await post({}); assert.deepEqual([no.status, no.body.error.code, no.body.error.details[0].step], [400, 'EMPTY_KEY', 'Save the decision']); assert.equal((await post({ Application: { Id: 'a1' } })).status, 200);
});
