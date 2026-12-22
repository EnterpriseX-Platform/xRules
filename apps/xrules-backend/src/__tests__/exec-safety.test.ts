// npx tsx --test src/__tests__/exec-safety.test.ts
// Calls between rules, flows and products stay inside the organization, end when they go round in a circle, and count against
// the key's calls a minute on every public route.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { enterCall, MAX_CALL_DEPTH } from '../platform/call-chain.js';
import { invalidateArtifacts, runArtifact } from '../platform/runner.js';
import { inMode } from '../platform/served.js';
import { callRule, executeRule, runRuleAs } from '../services/execute.service.js';
import { evalExpression, runScripting } from '../services/sandbox.service.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import publicExecute from '../routes/publicExecute.routes.js';
import publicTenant from '../routes/publicTenant.routes.js';
import gateway, { invalidateRoutes } from '../routes/gateway.routes.js';
import { createHash } from 'node:crypto';

const sys = { userId: '__system__', email: 's', tenantId: '*' } as any;
let n = 0;
/** ids look like the real ones (25 letters and digits), because the old look-up treated those differently */
const newId = () => `c${String(++n).padStart(24, 'x')}`;
/** A published rule. In project x1 it belongs to the other organization. */
function rule(slug: string, type: string, definition: any, o: any = {}) {
  const r = { id: newId(), projectId: 'p1', topicId: null, name: slug, slug, alias: null, type, status: 'PUBLISHED', version: 1, definition, createdAt: new Date(1_700_000_000_000 + n), ...o };
  db('rule').push(r); db('ruleVersion').push({ id: `v-${r.id}`, ruleId: r.id, version: 1, status: 'PUBLISHED', definition });
  return r;
}
const says = (slug: string, text: string, o: any = {}) => rule(slug, 'SCRIPT', { source: `return ${JSON.stringify(text)}` }, o);
const calls = (slug: string, ref: string, o: any = {}) => rule(slug, 'SCRIPT', { source: `return await DR.solve(${JSON.stringify(ref)}, input)` }, o);
/** A published flow: input, the steps in a row, output. */
function flow(slug: string, steps: any[], o: any = {}) {
  const ids = ['in', ...steps.map((_, i) => `s${i}`), 'out'];
  const graph = o.graph || { nodes: [{ id: 'in', type: 'input' }, ...steps.map((s, i) => ({ id: `s${i}`, ...s })), { id: 'out', type: 'output' }], edges: ids.slice(1).map((t, i) => ({ source: ids[i], target: t })) };
  const f = { id: newId(), projectId: 'p1', topicId: null, name: slug, slug, alias: null, kind: 'DECISION', status: 'PUBLISHED', version: 1, graph, createdAt: new Date(1_700_000_000_000 + n), ...o };
  db('flow').push(f); db('flowVersion').push({ id: `v-${f.id}`, flowId: f.id, version: 1, status: 'PUBLISHED', graph });
  return f;
}
const ruleStep = (ref: string) => ({ type: 'ruleCall', data: { ruleSlug: ref, outputAs: 'got' } });
const flowStep = (ref: string) => ({ type: 'callDecisionFlow', data: { flow: ref, outputAs: 'sub' } });
const run = async (r: any, input: any = { a: 1 }) => ((await executeRule(r.id, input, {}, sys)) as any).output;
const NOT_HERE = /not found in this organization$/;

function key(id: string, o: any = {}) {
  const raw = `xr_live_${id}`;
  db('apiKey').push({ id, keyHash: createHash('sha256').update(raw).digest('hex'), prefix: id, workspaceId: 'ws1', scopes: ['execute'], specIds: [], operationIds: [], projectIds: [], rateLimitPerMin: 2, active: true, ...o });
  return raw;
}
/** One request straight into a router: no server. `next` without an error = the router had no answer. */
function call(router: any, url: string, o: { key?: string; body?: any; into?: any } = {}): Promise<{ status: number; body: any; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    const req: any = { method: 'POST', url, get path() { return this.url; }, headers: { ...(o.key && { 'x-api-key': o.key }) }, body: o.body ?? {}, query: {}, ip: '::1', protocol: 'http', get: () => 'x' };
    const res: any = { statusCode: 200, setHeader: (k: string, v: any) => { headers[k.toLowerCase()] = String(v); }, getHeader: (k: string) => headers[k.toLowerCase()],
      status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve({ status: this.statusCode, body: b, headers }); return this; } };
    const done = (e?: any) => (e ? (e.statusCode ? resolve({ status: e.statusCode, body: { error: { code: e.code, message: e.message } }, headers }) : reject(e))
      // the tenant router hands a rule's name on to /api/v1 (index.ts mounts both)
      : o.into && req.url.startsWith('/v1/') ? (req.url = req.url.slice(3), o.into.handle(req, res, (e2: any) => done(e2 || new Error('no answer')))) : resolve({ status: 0, body: null, headers }));
    router.handle(req, res, done);
  });
}

beforeEach(() => { reset(); invalidateArtifacts(); invalidateRoutes(); forgetApiKeys(); });

// ---------------------------------------------------------------- 1. inside the organization
test('a script reaches rules of its own organization only: by id, slug or alias', async () => {
  const other = says('limit', 'theirs', { projectId: 'x1', alias: 'cap' });
  for (const ref of ['limit', 'cap', other.id]) await assert.rejects(run(calls(`by-${ref}`, ref)), (e: any) => e.code === 'UNKNOWN_REFERENCE' && e.message === `Rule '${ref}' not found in this organization`, ref);
  // the same words for a name nobody has: the answer does not tell which it is
  await assert.rejects(run(calls('by-nobody', 'nobody')), (e: any) => e.message === "Rule 'nobody' not found in this organization");
});

test('own project first, then the rest of the organization; a name two other projects use is refused', async () => {
  says('limit', 'theirs', { projectId: 'x1' });
  says('limit', 'loans', { projectId: 'p2' });
  assert.equal(await run(calls('a', 'limit')), 'loans', 'another project of the organization');
  says('limit', 'cards');
  assert.equal(await run(calls('b', 'limit')), 'cards', 'the own project wins');
  assert.equal(await run(calls('c', 'p2/limit')), 'loans', 'a project named');
  says('fee', 'one', { projectId: 'p2' }); says('fee', 'two', { projectId: 'hub' });
  await assert.rejects(run(calls('d', 'fee')), /more than one project/);
  await assert.rejects(run(calls('e', 'x1/limit')), NOT_HERE);
});

test('a nested call is looked up from the project of the rule that makes it, not from where the request started', async () => {
  says('limit', 'cards'); says('limit', 'loans', { projectId: 'p2' });
  calls('inner', 'limit', { projectId: 'p2' });
  assert.equal(await run(calls('outer', 'inner')), 'loans');
});

test('rule flows and flows: a rule of another organization is not reached', async () => {
  const other = says('limit', 'theirs', { projectId: 'x1' });
  for (const ref of ['limit', other.id]) {
    const g = { nodes: [{ id: 'in', type: 'input' }, { id: 's', ...ruleStep(ref) }, { id: 'out', type: 'output' }], edges: [{ source: 'in', target: 's' }, { source: 's', target: 'out' }] };
    await assert.rejects(run(rule(`rf-${ref}`, 'RULE_FLOW', { graph: g })), NOT_HERE);
    assert.match((await runArtifact('p1', flow(`f-${ref}`, [ruleStep(ref)]).id, {})).error!, NOT_HERE);
  }
  const theirs = flow('their-flow', [], { projectId: 'x1' });
  for (const ref of ['their-flow', theirs.id]) assert.equal((await runArtifact('p1', flow(`g-${ref}`, [flowStep(ref)]).id, {})).error, `Flow '${ref}' not found in this organization`);
});

test('a product or an offer set of another organization, named by id, is not decided', async () => {
  db('topic').push({ id: 'their-product', projectId: 'x1', name: 'Theirs', deletedAt: null }, { id: 'loans', projectId: 'p2', name: 'Loan', shape: 'questions', stages: null, settings: null, deletedAt: null });
  db('model').push({ id: 'their-offers', projectId: 'x1', name: 'Theirs', config: { kind: 'nbo', offers: [] } }, { id: 'our-offers', projectId: 'p2', name: 'Ours', config: { kind: 'nbo', offers: [] } });
  const one = async (step: any) => (await runArtifact('p1', flow(`f${n}`, [step]).id, { items: [1] }, { draft: true })).error;
  assert.equal(await one({ type: 'topicCall', data: { topicId: 'their-product' } }), "Product 'their-product' not found in this organization");
  assert.equal(await one({ type: 'forEach', data: { topicId: 'their-product', list: 'input.items', onItemError: 'stop' } }), "Product 'their-product' not found in this organization");
  assert.equal(await one({ type: 'topicCall', data: { topicId: 'loans' } }), undefined, 'another project of the organization');
  assert.equal(await one({ type: 'nextBestOffer', data: { setId: 'their-offers' } }), "Offer set 'their-offers' not found in this organization");
  assert.equal(await one({ type: 'nextBestOffer', data: { setId: 'our-offers', record: false } }), undefined);
  await assert.rejects(run(rule('nbo', 'NEXT_BEST_OFFER', { setId: 'their-offers' })), NOT_HERE);
  assert.equal(db('adaptiveDecision').length, 0, 'nothing written to the other organization');
});

test('a person runs rules of their organization and of projects they can open', async () => {
  const ann = person('ann'); const other = says('limit', 'theirs', { projectId: 'x1' }); const mine = says('limit', 'cards');
  assert.equal((await runRuleAs('limit', { a: 1 }, {}, ann) as any).output, 'cards');
  assert.equal((await runRuleAs(mine.id, { a: 1 }, {}, ann, 'p1') as any).output, 'cards');
  await assert.rejects(runRuleAs(other.id, { a: 1 }, {}, ann), /Rule not found/);
  await assert.rejects(executeRule(other.id, { a: 1 }, {}, ann), /Rule not found/);
  db('project').find(p => p.id === 'p2').visibility = 'PRIVATE';
  await assert.rejects(runRuleAs(says('closed', 'secret', { projectId: 'p2' }).id, { a: 1 }, {}, ann), /not found/);
});

test('a request cannot hand over a rule of its own making as context', async () => {
  const ann = person('ann'); const mine = says('limit', 'cards');
  const made = { id: 'x', type: 'SCRIPT', projectId: 'x1', project: { workspaceId: 'ws1' }, definition: { source: 'return "made up"' } };
  assert.equal((await runRuleAs(mine.id, { a: 1 }, { __rule: made, __definition: made.definition }, ann) as any).output, 'cards');
});

// ---------------------------------------------------------------- 2. circles and depth
const round = async (f: any) => { const t0 = Date.now(); const r = await runArtifact('p1', f.id, { items: [1, 2, 3] }); assert.ok(Date.now() - t0 < 30_000, 'ends'); return r; };

test('rules that call each other in a circle: one clean error that names the chain', async () => {
  calls('b', 'c'); calls('c', 'a'); const a = calls('a', 'b');
  await assert.rejects(run(a), (e: any) => e.code === 'CALL_LOOP' && e.message === 'The rule "a" ends up calling itself: a → b → c → a');
  await assert.rejects(run(calls('self', 'self')), /"self" ends up calling itself: self → self/);
});

test('a circle through flows, sub-flows, Parallel and For each ends too', async () => {
  const g = { nodes: [{ id: 'in', type: 'input' }, { id: 's', ...ruleStep('script') }, { id: 'out', type: 'output' }], edges: [{ source: 'in', target: 's' }, { source: 's', target: 'out' }] };
  rule('rule-flow', 'RULE_FLOW', { graph: g }); calls('script', 'rule-flow');
  assert.match((await round(flow('top', [ruleStep('rule-flow')]))).error!, /"rule-flow" ends up calling itself: rule-flow → script → rule-flow/);
  flow('one', [flowStep('two')]); const two = flow('two', [flowStep('one')]);
  assert.match((await round(two)).error!, /"two" ends up calling itself: two → one → two/);
  assert.match((await round(flow('each', [{ type: 'forEach', data: { flow: 'each', list: 'input.items', max: 1000 } }]))).error!, /"each" ends up calling itself: each → each/);
  const par = { nodes: [{ id: 'in', type: 'input' }, { id: 'p', type: 'parallel', data: {} }, { id: 'l', ...flowStep('par') }, { id: 'r', ...flowStep('par') }, { id: 'j', type: 'join', data: { onError: 'stop' } }, { id: 'out', type: 'output' }],
    edges: [{ source: 'in', target: 'p' }, { source: 'p', target: 'l' }, { source: 'p', target: 'r' }, { source: 'l', target: 'j' }, { source: 'r', target: 'j' }, { source: 'j', target: 'out' }] };
  assert.match((await round(flow('par', [], { graph: par }))).error!, /"par" ends up calling itself: par → par/);
});

test('a product whose own flow decides the product again ends with an error', async () => {
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', product: 'Loan', shape: 'questions', stages: null, settings: null, deletedAt: null });
  flow('inside', [{ type: 'topicCall', data: { topicId: 't1', cacheMs: 0 } }], { topicId: 't1' });
  const r = await runArtifact('p1', flow('api', [{ type: 'topicCall', data: { topicId: 't1', cacheMs: 0 } }]).id, {}, { draft: true });
  assert.match(JSON.stringify(r.trace) + r.error, /The product \\"Loan\\" ends up calling itself: Loan → inside → Loan/);
});

test('a line of a Parallel that leads back to the Parallel does not start it again without end', async () => {
  const graph = { nodes: [{ id: 'in', type: 'input' }, { id: 'p', type: 'parallel', data: {} }, { id: 'a', type: 'setValues', data: { fields: [{ name: 'x', value: 1 }] } }], edges: [{ source: 'in', target: 'p' }, { source: 'p', target: 'a' }, { source: 'a', target: 'p' }] };
  const out: any = await runFlow(graph, {}, async () => null, { projectId: 'p1' });
  assert.match(out.parallel.errors[0].message, /cycle at node 'p'/);
});

test('the same rule may be called many times side by side; a long chain is refused at the limit and names its links', async () => {
  says('leaf', 'ok');
  assert.equal(await run(rule('many', 'SCRIPT', { source: 'const r = []; for (let i = 0; i < 50; i++) r.push(await DR.solve("leaf", input)); return r.filter(x => x === "ok").length' })), 50);
  const chainOf = (len: number) => { const p = `c${len}-`; for (let i = 1; i < len; i++) calls(`${p}${i}`, i + 1 < len ? `${p}${i + 1}` : 'leaf'); return db('rule').find(r => r.slug === `${p}1`); };
  assert.equal(await run(chainOf(MAX_CALL_DEPTH)), 'ok');
  await assert.rejects(run(chainOf(MAX_CALL_DEPTH + 1)), (e: any) => e.code === 'CALL_TOO_DEEP' && e.message.startsWith(`More than ${MAX_CALL_DEPTH} rules and flows`) && /c21-1 → c21-2/.test(e.message));
  assert.equal(enterCall({ kind: 'rule', id: 'a', name: 'a' }, () => 1), 1, 'nothing is left over for the next request');
});

test('a circle is not tried again, and other failing steps only a few times', async () => {
  let times = 0;
  const g = (retries: number) => ({ nodes: [{ id: 'in', type: 'input' }, { id: 's', type: 'ruleCall', data: { ruleSlug: 'x', retries, retryWaitMs: 1 } }], edges: [{ source: 'in', target: 's' }] });
  await assert.rejects(runFlow(g(1e9), {}, async () => { times++; throw new Error('down'); }), /down/);
  assert.equal(times, 11);
  const me = flow('me', [{ ...flowStep('me'), data: { flow: 'me', retries: 5, retryWaitMs: 1 } }]);
  assert.equal((await round(me)).trace.filter(t => t.kind === 'calldecisionflow').length, 1);
});

test('a flow cut off half-way is an error, not an answer', async () => {
  const f = (len: number) => runFlow({ nodes: Array.from({ length: len }, (_, i) => ({ id: `n${i}`, type: i ? 'assign' : 'input' })), edges: Array.from({ length: len - 1 }, (_, i) => ({ source: `n${i}`, target: `n${i + 1}` })) }, {}, async () => null);
  await f(200); await assert.rejects(f(201), /more than 200 steps/);
  await assert.rejects(runFlow({ nodes: [{ id: 'in', type: 'input' }, { id: 'e', type: 'forEach', data: { flow: 'x', list: 'input.items' } }], edges: [{ source: 'in', target: 'e' }] }, { items: [1] }, async () => null), /not available here/);
});

// ---------------------------------------------------------------- 4. time
test('a script is stopped: a loop, an answer that never comes, calls without end', async () => {
  await assert.rejects(runScripting({ source: 'while (true) {}', timeoutMs: 50 }, {}), /ran longer than 0.1 seconds/);
  await assert.rejects(runScripting({ source: 'await new Promise(() => {})' }, {}, {}, undefined, 60), /did not finish in 0.1 seconds/);
  let made = 0; const solve = async () => { made++; await new Promise(r => setTimeout(r, 2)); return 1; };
  await assert.rejects(runScripting({ source: 'while (true) { try { await DR.solve("x") } catch {} }' }, {}, {}, solve, 60), /did not finish/);
  const then = made; await new Promise(r => setTimeout(r, 30)); assert.ok(made <= then + 1, 'no more calls once it was stopped');
  await assert.rejects(runScripting({ source: 'throw new TypeError("no rate")' }, {}), (e: any) => e instanceof Error && e.message === 'no rate');
  assert.equal(await runScripting({ source: 'return input.a', timeoutMs: 0 }, { a: 5 }), 5);
});

test('a formula with a loop in it is stopped, also when it ran before; others give the same answers', () => {
  const sum = '(function () { let s = 0; for (let i = 0; i < n || n < 0; i++) s += i; return s; })()';
  assert.equal(evalExpression(sum, { n: 4 }), 6);
  assert.throws(() => evalExpression(sum, { n: -1 }), /The formula ran longer than 1 seconds/);
  assert.equal(evalExpression('purpose === "loan for a car" ? 1 : 2', { purpose: 'loan for a car' }), 1);
});

// ---------------------------------------------------------------- 1 and 3. public routes
test('/api/v1: rules and flows of another organization are not found, whatever name is used', async () => {
  const k = key('k1', { rateLimitPerMin: 100 });
  const other = says('limit', 'theirs', { projectId: 'x1', alias: 'cap' }); const theirFlow = flow('their-flow', [], { projectId: 'x1' });
  for (const ref of [other.id, 'limit', 'cap', 'nobody']) for (const path of [`/rules/${ref}/execute`, `/rules/${ref}/v/1/execute`]) assert.deepEqual([(await call(publicExecute, path, { key: k, body: { input: {} } })).status, path], [404, path]);
  for (const ref of [theirFlow.id, 'their-flow']) assert.equal((await call(publicExecute, `/flows/${ref}/execute`, { key: k })).body.error.message, 'Flow not found');
  says('limit', 'loans', { projectId: 'p2' });
  assert.equal((await call(publicExecute, '/rules/limit/execute', { key: k, body: { input: { a: 1 } } })).body.output, 'loans');
  // a step that names their rule by id: it used to run
  flow('ours', [ruleStep(other.id)]);
  assert.deepEqual((await call(publicExecute, '/flows/ours/execute', { key: k })).body.error, { code: 'UNKNOWN_REFERENCE', message: `Rule '${other.id}' not found in this organization` });
  flow('sub', [ruleStep('limit')]); flow('with-sub', [flowStep('sub')]);
  assert.equal((await call(publicExecute, '/flows/with-sub/execute', { key: k })).body.output.sub.got, 'loans', 'a flow step works here as it does behind the gateway');
  const p1 = key('k2', { projectIds: ['p1'] });
  assert.equal((await call(publicExecute, '/rules/limit/execute', { key: p1, body: { input: {} } })).status, 404, 'a key for one project does not reach the others');
});

test('a key limited to chosen REST APIs calls no rule, version, flow or score directly', async () => {
  const r = says('limit', 'cards'); flow('f', []);
  for (const o of [{ specIds: ['s'] }, { operationIds: ['o'] }]) {
    const k = key(`k-${Object.keys(o)[0]}`, o);
    for (const path of [`/rules/${r.id}/execute`, `/rules/${r.id}/v/1/execute`, `/rules/${r.id}/batch-execute`, '/flows/f/execute']) assert.equal((await call(publicExecute, path, { key: k, body: { input: {} } })).body.error.code, 'KEY_LIMITED_TO_APIS', path);
    assert.equal((await call(publicTenant, '/demo/v1/scores/x', { key: k })).body.error.code, 'KEY_LIMITED_TO_APIS');
  }
});

test('the calls a minute of a key hold on every public route, together', async () => {
  const r = says('limit', 'cards'); flow('f', []);
  const paths: [any, string, any][] = [[publicExecute, `/rules/${r.id}/execute`, { input: {} }], [publicExecute, `/rules/${r.id}/v/1/execute`, { input: {} }], [publicExecute, `/rules/${r.id}/batch-execute`, { inputs: [{}, {}, {}] }],
    [publicExecute, '/flows/f/execute', {}], [publicTenant, '/demo/v1/scores/none', {}], [publicTenant, '/demo/v1/predictions/none', { rows: [{}] }]];
  for (const [i, [router, path, body]] of paths.entries()) {
    const k = key(`rate-${i}`);                                               // 2 a minute
    const first = await call(router, path, { key: k, body });
    assert.notEqual(first.status, 429); assert.equal(first.headers['ratelimit-limit'], '2', path); assert.equal(first.headers['ratelimit-remaining'], '1', `${path}: a list of inputs is one call`);
    assert.equal(first.headers['x-ratelimit-remaining'], '1'); assert.equal(first.headers['retry-after'], undefined);
    // the second call goes another way: one count per key, not per route
    await call(publicExecute, '/flows/f/execute', { key: k });
    const third = await call(router, path, { key: k, body });
    assert.equal(third.status, 429, path); assert.equal(third.body.error.code, 'RATE_LIMITED');
    assert.ok(Number(third.headers['retry-after']) >= 1 && Number(third.headers['retry-after']) <= 60); assert.equal(third.headers['ratelimit-remaining'], '0');
  }
  const free = key('no-limit-set', { rateLimitPerMin: null });
  assert.equal((await call(publicExecute, '/flows/f/execute', { key: free })).headers['ratelimit-limit'], '600', 'the default that was there');
});

test('a call that passes two routers counts once, and a name is only told to a key', async () => {
  const find = prisma.rule.findFirst;                                         // the in-memory database has no filter on versions, nor on a project's organization by its code
  Object.assign(prisma.rule, { findFirst: (a: any) => { const { versions, ...where } = a.where || {}; if (versions) where.project = { workspaceId: 'ws1' }; return (find as any)({ ...a, where }); } });
  try {
    says('limit', 'cards'); const k = key('twice');
    const go = (name = 'limit', by: string | undefined = k) => call(publicTenant, `/demo/v1/decisions/${name}`, { key: by, body: { input: { a: 1 } }, into: publicExecute });
    const a = await go(); assert.equal(a.body.output, 'cards'); assert.equal(a.headers['ratelimit-remaining'], '1');
    assert.equal((await go()).status, 200); assert.equal((await go()).status, 429);
    const [there, not] = [await go('limit', ''), await go('nobody', '')];
    assert.deepEqual([there.status, not.status], [401, 401]);
  } finally { Object.assign(prisma.rule, { findFirst: find }); }
});

test('the gateway counts once too; an operation with its own limit tells about the one that ends first', async () => {
  const f = flow('op', [{ type: 'setValues', data: { fields: [{ name: 'x', value: 1 }] } }]);
  db('apiSpec').push({ id: 'spec', projectId: 'p1', workspaceId: 'ws1', basePath: 'loan', version: 1, status: 'PUBLISHED' });
  db('apiOperation').push({ id: 'op1', specId: 'spec', flowId: f.id, method: 'POST', path: '/decide', rateLimitPerMin: 1 });
  const k = key('gw', { specIds: ['spec'], rateLimitPerMin: 50 });
  const a = await call(gateway, '/demo/loan/v1/decide', { key: k, body: {} });
  assert.equal(a.status, 200); assert.deepEqual([a.headers['ratelimit-limit'], a.headers['ratelimit-remaining']], ['1', '0']);
  const b = await call(gateway, '/demo/loan/v1/decide', { key: k, body: {} });
  assert.equal(b.status, 429); assert.ok(b.headers['retry-after']);
  db('apiOperation')[0].rateLimitPerMin = null; invalidateRoutes();
  assert.equal((await call(gateway, '/demo/loan/v1/decide', { key: k, body: {} })).headers['ratelimit-remaining'], '48');
});

test('batch-execute takes { inputs } and answers in their order', async () => {
  const r = rule('double', 'FORMULA', { source: 'n * 2' }); const k = key('b');
  assert.deepEqual((await call(publicExecute, `/rules/${r.id}/batch-execute`, { key: k, body: { inputs: [{ n: 1 }, { n: 5 }] } })).body.map((x: any) => x.output), [2, 10]);
  assert.equal((await call(publicExecute, `/rules/${r.id}/batch-execute`, { key: k, body: { n: 1 } })).status, 400);
});

test('served runs still run published versions when a script calls on', async () => {
  const leaf = says('limit', 'published'); leaf.definition = { source: 'return "draft"' };
  const top = calls('top', 'limit');
  assert.equal(await inMode('served', () => run(top)), 'published'); assert.equal(await run(top), 'draft');
  assert.equal(await inMode('served', () => callRule('p1', 'limit', {})), 'published');
});
