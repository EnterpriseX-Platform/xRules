// npx tsx --test src/__tests__/body-shape.test.ts
// An API that takes its body flat or nested: where each field goes, what is refused, and that an API without the choice is as it was.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, person, reset } from './fakes.js';
import { createBulkRun } from '../platform/bulk.js';
import { invalidateGateway } from '../platform/gateway-flow.js';
import { invalidateArtifacts } from '../platform/runner.js';
import { runCase } from '../platform/testing.js';
import gateway, { invalidateRoutes } from '../routes/gateway.routes.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import { openapi31 } from '../services/apiops.service.js';
import { tryOperation } from '../services/apispecs.service.js';
import { fitBody, keepChoice, shapeOf } from '../utils/body-shape.js';
import { diff } from '../utils/jsonschema.js';

const o = (properties: any, more: any = {}) => ({ type: 'object', properties, ...more }); const S = { type: 'string' }, N = { type: 'number' };
const LOAN = o({ channel: S, Application: o({ Id: S, Age: N }), Applicant: o({ Age: N, Income: N, Address: o({ City: S }), Phones: { type: 'array', items: o({ No: S }) } }) });
const fit = (body: any, params: string[] = [], schema: any = LOAN, comps: any = {}): any => { const r: any = fitBody(shapeOf(schema, comps)!, body, params); return r.problems ? r.problems.map((p: any) => `${p.field} ${p.message}`) : r.body; };

// ---------------------------------------------------------------- the shape
test('dotted names and nested objects arrive the same', () => {
  const want = { channel: 'web', Application: { Id: 'a1' }, Applicant: { Income: 5, Address: { City: 'X' }, Phones: [{ No: '1' }] } };
  const sent = [want, { channel: 'web', 'Application.Id': 'a1', 'Applicant.Income': 5, 'Applicant.Address.City': 'X', 'Applicant.Phones': [{ No: '1' }] },
    { channel: 'web', 'Application.Id': 'a1', Applicant: { Income: 5, 'Address.City': 'X', Phones: [{ No: '1' }] } }, { channel: 'web', Id: 'a1', Income: 5, City: 'X', Phones: [{ No: '1' }] }, { input: { channel: 'web', Id: 'a1', Income: 5, City: 'X', Phones: [{ No: '1' }] } }];
  for (const b of sent) { const before = structuredClone(b); assert.deepEqual(fit(b), want, JSON.stringify(b)); assert.deepEqual(b, before, 'what was sent is not changed'); }
});
test('an API that declares dotted names gets them dotted', () => {
  const flat = o({ 'Application.Id': S, 'Applicant.Age': N }); const want = { 'Application.Id': 'a', 'Applicant.Age': 3 };
  for (const b of [want, { Application: { Id: 'a' }, Applicant: { Age: 3 } }, { Id: 'a', Age: 3 }, { Application: { Id: 'a' }, 'Applicant.Age': 3 }]) assert.deepEqual(fit(b, [], flat), want);
});
test('a name without its object works when one place has it and the body names no object', () => {
  assert.deepEqual(fit({ Age: 3 }), ['Age is in Application and Applicant: write Application.Age or Applicant.Age']);
  assert.deepEqual(fit({ Application: { Id: 'a' }, Income: 5 }), { Application: { Id: 'a' }, Income: 5 }, 'it stays where it was sent'); assert.deepEqual(fit({ 'Application.Id': 'a', Age: 5 }), { Application: { Id: 'a' }, Age: 5 });
  assert.deepEqual(fit({ income: 5 }), { income: 5 }, 'another spelling is another name'); assert.deepEqual(fit({ Id: 'x' }, ['Id']), { Id: 'x' }, 'a name of the path is not a field');
  assert.deepEqual(fit({ Age: 1 }, [], o({ Age: N, Applicant: o({ Age: N }) })), { Age: 1 }, 'the API has the name as it is');
});
test('the same field twice is taken once, with two values it is refused', () => {
  assert.deepEqual(fit({ 'Application.Id': 'a', Application: { Id: 'a' } }), { Application: { Id: 'a' } });
  assert.deepEqual(fit({ 'Application.Id': 'a', Application: { Id: 'b' } }), ['Application.Id was sent twice with different values']);
  assert.deepEqual(fit({ Application: null, 'Application.Id': 'a' }), ['Application.Id was sent twice with different values']);
});
test('values, lists and what is not declared are left as they are', () => {
  assert.deepEqual(fit({ Application: { Id: 7, extra: { a: [1] } }, other: { b: 1 }, 'x.y': 2 }), { Application: { Id: 7, extra: { a: [1] } }, other: { b: 1 }, 'x.y': 2 });
  assert.deepEqual(fit({ Application: {}, Applicant: null }), { Application: {}, Applicant: null }); assert.deepEqual(fit(undefined), {}); assert.deepEqual(fit(null), {}); assert.deepEqual(fit({}), {});
  for (const b of [[1], 'x', 5, true]) assert.deepEqual(fit(b), ['(body) must be an object']);
});
test('the wrapper { input } is opened only when nothing else could be meant', () => {
  assert.deepEqual(fit({ input: { Id: 'a' }, product: 'gold' }, ['product']), { Application: { Id: 'a' }, product: 'gold' });
  assert.deepEqual(fit({ input: { Id: 'a' }, note: 1 }), { input: { Id: 'a' }, note: 1 }); assert.deepEqual(fit({ input: 5 }), { input: 5 }); assert.deepEqual(fit({ input: { x: 1 } }, [], o({ input: o({ x: N }) })), { input: { x: 1 } });
});
test('names of the language do no harm', () => {
  const r = fit(JSON.parse('{"__proto__":{"admin":true},"constructor":{"a":1},"Application":{"__proto__":{"x":1},"Id":"a"},"Application.constructor.name":"y"}'));
  assert.equal(({} as any).admin, undefined); assert.equal(r.admin, undefined); assert.equal(Object.getPrototypeOf(r), Object.prototype); assert.equal(r.Application.x, undefined); assert.equal(r.Application.Id, 'a');
});
test('shared schemas are followed, circles end, a choice between shapes is left alone', () => {
  const comps = { Person: o({ Name: S, Boss: { $ref: '#/components/schemas/Person' } }) }; const schema = o({ who: { $ref: '#/components/schemas/Person' } });
  assert.deepEqual(fit({ 'who.Name': 'a', 'who.Boss': { Name: 'b' } }, [], schema, comps), { who: { Name: 'a', Boss: { Name: 'b' } } });
  assert.equal(shapeOf({ oneOf: [LOAN] }), null); assert.equal(shapeOf(o({})), null); assert.equal(shapeOf(null), null);
  assert.deepEqual(fit({ a: { b: { c: 1 } } }, [], o({ a: o({ b: { oneOf: [o({ c: N }), S] } }) })), { a: { b: { c: 1 } } });
});

// ---------------------------------------------------------------- the choice
const BOTH = { 'x-body': 'flat-or-nested' }; const KEY = 'xr_live_k';
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
function api(requestSchema: any, nodes: any[] = [{ id: 'in', type: 'apiInput' }, { id: 'out', type: 'apiResponse', data: { status: 200, from: 'input.body' } }]) {
  const graph = { nodes, edges: nodes.slice(1).map((n, i) => ({ source: nodes[i].id, target: n.id })) };
  db('flow').push({ id: 'f1', projectId: 'p1', slug: 'f1', alias: null, name: 'f1', kind: 'API', status: 'PUBLISHED', version: 1, graph, topicId: null, tags: [], locked: false, challenger: null, ...at() }); db('flowVersion').push({ id: 'v1', flowId: 'f1', version: 1, status: 'PUBLISHED', graph, ...at() });
  db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', name: 'Loan', slug: 'loan', basePath: 'loan', version: 1, revision: 1, status: 'PUBLISHED', components: {}, ...at() }); db('apiOperation').push({ id: 'o1', specId: 'a1', flowId: 'f1', method: 'POST', path: '/decide', publicPath: '/loan', requestSchema, responseSchema: null, ...at() });
  db('apiKey').push({ id: 'k', keyHash: createHash('sha256').update(KEY).digest('hex'), prefix: 'k', workspaceId: 'ws1', scopes: ['execute'], specIds: ['a1'], operationIds: [], projectIds: [], rateLimitPerMin: 1000, active: true });
}
beforeEach(() => { reset(); invalidateArtifacts(); invalidateRoutes(); invalidateGateway(); forgetApiKeys(); });
const post = (body: any, path = '/demo/loan/v1/decide') => new Promise<{ status: number; body: any }>((resolve, reject) => {
  const req: any = { method: 'POST', url: path, get path() { return this.url; }, headers: { 'x-api-key': KEY }, body, query: {}, ip: '::1', protocol: 'http', get: () => 'x' };
  const res: any = { statusCode: 200, setHeader() {}, getHeader() {}, status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve({ status: this.statusCode, body: b }); return this; } };
  (gateway as any).handle(req, res, (e?: any) => (e ? reject(e) : resolve({ status: 404, body: null })));
});
const NEEDS = { ...LOAN, required: ['Application'] };
test('an API that chose it decides on the declared shape, and records it', async () => {
  api({ ...NEEDS, ...BOTH }); const r = await post({ 'Application.Id': 'a1' }); assert.deepEqual([r.status, r.body], [200, { Application: { Id: 'a1' } }]);
  assert.deepEqual(db('execution').map(e => e.input.body), [{ Application: { Id: 'a1' } }]);
  const no = await post({ Age: 3 }); assert.equal(no.status, 400); assert.deepEqual(no.body.error, { code: 'INVALID_REQUEST', message: 'The request has 1 field error', details: [{ field: 'Age', message: 'is in Application and Applicant: write Application.Age or Applicant.Age', keyword: 'shape' }] });
  assert.match(JSON.stringify((await post({ Income: 3 })).body.error.details), /"field":"Application","message":"is required"/, 'the schema is checked after it');
  const many = await post({ items: [{ Id: 'a' }, { Age: 1 }] }, '/demo/loan/v1/decide/batch'); assert.equal(many.status, 400); assert.equal(many.body.error.details[0].field, 'items[1].Age');
});
test('an API that did not choose it takes the body as it is sent', async () => {
  api(NEEDS); assert.equal((await post({ 'Application.Id': 'a1' })).status, 400); const r = await post({ Application: { Id: 'a1' }, 'Applicant.Age': 3 }); assert.deepEqual(r.body, { Application: { Id: 'a1' }, 'Applicant.Age': 3 });
});
test('in the decision gateway the fields are those of the product asked for', async () => {
  api({ type: 'object', additionalProperties: true, 'x-products': {}, ...BOTH }); const topic = (id: string, product: string, requestSchema: any) => db('topic').push({ id, projectId: 'p1', name: product, product, stages: null, settings: { gateway: { enabled: true, requestSchema } }, deletedAt: null, ...at() });
  topic('t1', 'Loan', LOAN); topic('t2', 'Card', o({ Card: o({ Age: N }) }));
  assert.deepEqual((await post({ product: 'card', Age: 3 })).body, { product: 'card', Card: { Age: 3 } }); assert.equal((await post({ product: 'loan', Age: 3 })).status, 400);
  assert.deepEqual((await post({ product: 'nobody', Age: 3 })).body, { product: 'nobody', Age: 3 }, 'the flow answers for a product that is not there');
});
test('"Try it" takes the body as the API does, and the description says so', async () => {
  api({ ...NEEDS, ...BOTH }); const boss = person('boss', 'ADMIN');
  assert.deepEqual((await tryOperation('o1', { body: { 'Application.Id': 'a1' } }, boss)).body, { Application: { Id: 'a1' } }); assert.equal((await tryOperation('o1', { body: { Age: 3 } }, boss)).status, 400);
  const doc = async () => ((await openapi31({ tenant: 'demo', version: 1 })).paths['/loan'].post.requestBody); const said = await doc();
  assert.equal(said.description, 'Send the fields as shown. Dotted names and nested objects are both accepted.'); assert.doesNotMatch(JSON.stringify(said), /x-body/);
  db('apiOperation')[0].requestSchema = NEEDS; assert.equal('description' in await doc(), false);
});
test('a test case and a run over many rows take the body as the API does', async () => {
  api({ ...NEEDS, ...BOTH }); const boss = person('boss', 'ADMIN');
  const kase = (id: string, body: any, expectations: any[]) => db('testCase').push({ id, projectId: 'p1', name: id, targetType: 'operation', targetId: 'o1', input: { body }, expectations, deletedAt: null, ...at() });
  kase('flat', { 'Application.Id': 'a1' }, [{ kind: 'equals', path: 'Application.Id', value: 'a1' }]); kase('two', { Age: 3 }, [{ kind: 'status', value: 400 }, { kind: 'equals', path: 'error.code', value: 'INVALID_REQUEST' }]);
  for (const id of ['flat', 'two']) assert.equal((await runCase(id, boss)).pass, true, id);
  const run = (rows: any[]) => createBulkRun({ projectId: 'p1', targetType: 'operation', target: 'o1', source: { kind: 'rows', rows } }, boss);
  await run([{ 'Application.Id': 'a1' }, { Id: 'a2' }]); assert.deepEqual(db('bulkRunRow').map(r => r.input), [{ Application: { Id: 'a1' } }, { Application: { Id: 'a2' } }]);
  await assert.rejects(run([{ Id: 'a' }, { Age: 3 }]), /Row 2: Age is in Application and Applicant/); assert.equal(db('bulkRun').length, 1);
  db('apiOperation')[0].requestSchema = NEEDS; db('bulkRunRow').length = 0; await run([{ 'Application.Id': 'a1' }]); assert.deepEqual(db('bulkRunRow').map(r => r.input), [{ 'Application.Id': 'a1' }]);
});
test('the choice is a change of the contract, and a schema that is made again keeps it', () => {
  const words = (a: any, b: any) => diff('POST /loan', { request: a }, { request: b }).map(c => [c.path, c.change, c.breaking]);
  assert.deepEqual(words(LOAN, { ...LOAN, ...BOTH }), [['(body)', 'may be sent flat or nested', false]]); assert.deepEqual(words({ ...LOAN, ...BOTH }, LOAN), [['(body)', 'must be sent in the shape shown', true]]); assert.deepEqual(words({ ...LOAN, ...BOTH }, { ...LOAN, ...BOTH }), []);
  assert.deepEqual(keepChoice({ type: 'object' }, { ...LOAN, ...BOTH }), { type: 'object', ...BOTH }); assert.deepEqual(keepChoice({ type: 'object' }, LOAN), { type: 'object' }); assert.deepEqual(keepChoice({ type: 'object' }, null), { type: 'object' });
});
