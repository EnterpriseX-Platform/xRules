// npx tsx --test src/__tests__/decision-record.test.ts
// Every live decision leaves one record: a product called by its id, a flow, a list of inputs. It can be named afterwards, every
// page that reads decisions counts it once, and a record that cannot be written never costs the caller the answer.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { invalidateArtifacts } from '../platform/runner.js';
import { forgetApiKeys } from '../services/apikeys.service.js';
import { decide as decideFromData } from '../platform/integration.js';
import { recordOutcomes } from '../platform/decision-monitor.js';
import { traffic, overview, decisions, evaluateAll } from '../platform/monitor.js';
import * as explore from '../platform/explore.js';
import * as experiments from '../platform/experiments.js';
import { DECISIONS, ofProjects, productIn, recordDecision } from '../platform/decision-record.js';
import { listExecutions } from '../services/executions.service.js';
import publicExecute from '../routes/publicExecute.routes.js';
import publicTenant from '../routes/publicTenant.routes.js';
import { decideRoutes } from '../routes/experiments.routes.js';

let asked: { sql: string; args: any[] }[] = []; let answer: (sql: string) => any[] = () => [];
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async (sql: any, ...args: any[]) => { if (typeof sql === 'string') asked.push({ sql, args }); return typeof sql === 'string' ? answer(sql) : []; }, configurable: true });   // no database is reached
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) || 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
function script(id: string, source: string, o: any = {}) {
  const definition = { source };
  db('rule').push({ id, projectId: 'p1', slug: id, alias: null, name: id, type: 'SCRIPT', status: 'PUBLISHED', version: 3, tags: [], topicId: null, definition, ...at(), ...o });
  db('ruleVersion').push({ id: `v-${id}`, ruleId: id, version: 3, status: 'PUBLISHED', definition });
}
const topic = (id: string, o: any = {}) => db('topic').push({ id, projectId: 'p1', name: `Name of ${id}`, product: null, shape: 'questions', stages: null, settings: null, deletedAt: null, ...at(), ...o });
function flow(id: string, steps: any[], o: any = {}) {
  const ids = ['in', ...steps.map((_, i) => `s${i}`), 'out'];
  const graph = { nodes: [{ id: 'in', type: 'input' }, ...steps.map((s, i) => ({ id: `s${i}`, ...s })), { id: 'out', type: 'output' }], edges: ids.slice(1).map((t, i) => ({ source: ids[i], target: t })) };
  db('flow').push({ id, projectId: 'p1', slug: id, alias: null, name: id, kind: 'DECISION', status: 'PUBLISHED', version: 1, graph, topicId: null, tags: [], locked: false, challenger: null, ...at(), ...o });
  db('flowVersion').push({ id: `v-${id}`, flowId: id, version: 1, status: 'PUBLISHED', graph });
}
function key(id: string, o: any = {}) {
  const raw = `xr_live_${id}`;
  db('apiKey').push({ id, keyHash: createHash('sha256').update(raw).digest('hex'), prefix: id, workspaceId: 'ws1', scopes: ['execute'], specIds: [], operationIds: [], projectIds: [], rateLimitPerMin: 100, active: true, ...o });
  return raw;
}
type Answer = { status: number; body: any; headers: Record<string, string> };
function call(router: any, url: string, o: { key?: string; body?: any; headers?: any; method?: string } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    const req: any = { method: o.method || 'POST', url, get path() { return this.url; }, headers: { 'x-api-key': o.key, 'user-agent': 'core/1', ...o.headers }, body: o.body ?? {}, query: {}, ip: '10.0.0.9', protocol: 'http', get: () => 'x' };
    const res: any = { statusCode: 200, setHeader: (k: string, v: any) => { headers[k.toLowerCase()] = String(v); }, getHeader: (k: string) => headers[k.toLowerCase()],
      status(s: number) { this.statusCode = s; return this; }, json(b: any) { resolve({ status: this.statusCode, body: b, headers }); return this; } };
    router.handle(req, res, (e?: any) => (e?.statusCode ? resolve({ status: e.statusCode, body: { error: { code: e.code, message: e.message } }, headers }) : reject(e || new Error('no answer'))));
  });
}
const rows = () => db('execution');
const quiet = async <T>(fn: () => Promise<T>): Promise<{ out: T; said: string }> => { const was = console.error; const said: string[] = []; console.error = (...a: any[]) => { said.push(a.join(' ')); }; try { return { out: await fn(), said: said.join('\n') }; } finally { console.error = was; } };

beforeEach(() => {
  reset(); asked = []; answer = () => []; invalidateArtifacts(); forgetApiKeys(); experiments.forget();
  topic('t1'); script('r1', 'return { grade: input.age > 20 ? "A" : "B", limit: 100 }', { topicId: 't1' });
});

// ---------------------------------------------------------------- the row
test('a product decided by its id keeps one record, which the answer names; the answer itself is as before', async () => {
  const k = key('core'); const r = await call(decideRoutes, '/topics/t1/decide', { key: k, body: { input: { age: 30 } }, headers: { 'x-request-id': 'req-7' } });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.success, true); assert.equal(r.body.data.grade, 'A'); assert.equal(r.body.data._experiment, null); assert.equal('execution_id' in r.body.data, false);
  assert.equal(rows().length, 1); const e = rows()[0];
  assert.deepEqual([r.body.execution_id, r.headers['x-execution-id'], r.headers['x-request-id']], [e.id, e.id, 'req-7']);
  assert.deepEqual([e.projectId, e.targetType, e.status, e.apiKeyId, e.requestId, e.ipAddress, e.userAgent], ['p1', 'topic', 'SUCCESS', 'core', 'req-7', '10.0.0.9', 'core/1']);
  assert.deepEqual(e.input, { age: 30 }); assert.equal(e.output.grade, 'A'); assert.equal(e.lineage.topicId, 't1'); assert.deepEqual(e.lineage.versions, { r1: 3 }); assert.equal(typeof e.duration, 'number');
});
test('one step by step trace or its summary, never the values of a sampled-out run', async () => {
  const k = key('core'); for (let i = 0; i < 40; i++) await call(decideRoutes, '/topics/t1/decide', { key: k, body: { input: { age: 30, secretField: 'S-9' } } });
  const out = rows().filter(e => !e.traceFull); assert.ok(out.length > 10); assert.equal(JSON.stringify(out.map(e => e.trace)).includes('S-9'), false); assert.ok(Array.isArray(out[0].trace.summary));
});
test('a refused decision keeps its one record, and its id stands in the header', async () => {
  topic('t2'); script('r2', 'return {}', { topicId: 't2', status: 'DRAFT' }); db('ruleVersion').length = 0; const r = await call(decideRoutes, '/topics/t2/decide', { key: key('core'), body: { input: {} } });
  assert.notEqual(r.status, 200); assert.equal(rows().length, 1); assert.deepEqual([rows()[0].status, rows()[0].id], ['FAILED', r.headers['x-execution-id']]); assert.ok(rows()[0].error);
});
test('a record that cannot be written costs nobody the answer; the log says so without the input', async () => {
  const table = (prisma as any).execution; const create = table.create; table.create = async () => { throw Object.assign(new Error('disk full: age 31337'), { code: 'P1001' }); };
  try {
    const { out: r, said } = await quiet(() => call(decideRoutes, '/topics/t1/decide', { key: key('core'), body: { input: { age: 31337 } } }));
    assert.equal(r.status, 200); assert.equal(r.body.data.grade, 'A'); assert.equal('execution_id' in r.body, false); assert.equal(r.headers['x-execution-id'], undefined);
    assert.match(said, /not recorded/); assert.match(said, /P1001/); assert.equal(said.includes('31337'), false);
  } finally { table.create = create; }
});
test('decided from a database: kept under the trace id that is written back', async () => {
  const ann = person('ann', 'ADMIN', { project: 'ADMIN' }); const r: any = await decideFromData('t1', { input: { age: 5 } }, ann);
  assert.equal(r.output.grade, 'B'); assert.equal(rows().length, 1); assert.deepEqual([rows()[0].requestId, rows()[0].id], [r.traceId, r.executionId]);
});
test('while an experiment runs the decision names its side, and the two rows are known as one', async () => {
  topic('t3'); script('r3', 'return { grade: "A" }', { topicId: 't3' });
  db('experiment').push({ id: 'e1', projectId: 'p1', topicId: 't3', name: 'N', status: 'RUNNING', percent: 100, salt: 's', stickyBy: null, settings: null, deletedAt: null, changes: { r3: { name: 'r3', type: 'SCRIPT', champion: {}, challenger: { source: 'return { grade: "C" }' } } }, ...at() });
  const r = await call(decideRoutes, '/topics/t3/decide', { key: key('core'), body: { input: { age: 30 } } }); await new Promise(x => setImmediate(x));
  assert.equal(r.body.data.grade, 'C'); assert.equal(rows().length, 1); assert.deepEqual([rows()[0].lineage.arm, rows()[0].lineage.experimentId, rows()[0].lineage.versions], ['challenger', 'e1', undefined]);
  assert.deepEqual(db('experimentDecision').map(d => [d.executionId, d.arm]), [[r.body.execution_id, 'challenger']]);
});
test('a list of inputs is a row for each and one call; a flow by its name is one decision, the rule it calls a part of it', async () => {
  const k = key('core'); script('alone', 'return { ok: true }');
  await call(publicExecute, '/rules/alone/batch-execute', { key: k, body: { inputs: [{ a: 1 }, { a: 2 }, { a: 3 }] }, headers: { 'x-audit': 'true' } });
  assert.equal(rows().length, 3); assert.equal(new Set(rows().map(e => e.lineage.call)).size, 1); assert.ok(rows()[0].lineage.call); assert.deepEqual(rows().map(e => e.targetType), ['rule', 'rule', 'rule']);
  rows().length = 0; flow('f1', [{ type: 'ruleCall', data: { ruleSlug: 'alone', outputAs: 'got' } }]);
  const r = await call(publicExecute, '/flows/f1/execute', { key: k, body: {}, headers: { 'x-audit': 'true' } });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(rows().map(e => [e.flowId ?? e.ruleId, e.targetType]), [['alone', 'step'], ['f1', 'decision_flow']]);
});
test('the product a flow decided for is found in a flow it calls, with the side that answered', () => {
  const step = (output: any, children?: any[]) => ({ nodeId: 's', kind: 'k', label: 'l', status: 'ok', ms: 1, output, children }) as any;
  assert.deepEqual(productIn([step({}), step({}, [step({ topicId: 't9', arm: 'champion' })])]), { topicId: 't9', arm: 'champion' }); assert.deepEqual(productIn([step({})]), {}); assert.deepEqual(productIn(undefined), {});
});

// ---------------------------------------------------------------- who sees it
test('the limits a product broke inside a flow, and the one that changed the decision, come with it', () => {
  const step = (output: any) => ({ seq: 1, nodeId: 'p', kind: 'topicCall', name: 'p', status: 'ok', output }) as any;
  assert.deepEqual(productIn([step({ topicId: 't9', limits: ['l1', 'l2'], turnedBy: 'l2' })]), { topicId: 't9', limits: ['l1', 'l2'], turnedBy: 'l2' }); assert.deepEqual(productIn([step({ topicId: 't9', limits: [] })]), { topicId: 't9' });
});
test('a flow cannot say by itself which limits were broken', async () => {
  script('says', 'return { limits: ["x"], turnedBy: "x", by: "core" }'); flow('f2', [{ type: 'ruleCall', data: { ruleSlug: 'says', outputAs: 'lineage' } }]);
  const r = await call(publicExecute, '/flows/f2/execute', { key: key('core'), body: {}, headers: { 'x-audit': 'true' } }); assert.equal(r.status, 200, JSON.stringify(r.body));
  const { lineage } = rows().find(e => e.flowId === 'f2'); assert.deepEqual([lineage.by, lineage.limits, lineage.turnedBy], ['core', undefined, undefined]);
});
test('the key that decided reads it back; other keys, other projects and other organizations find nothing', async () => {
  const k = key('core'); const id = (await call(decideRoutes, '/topics/t1/decide', { key: k, body: { input: { age: 30 } } })).body.execution_id; db('workspace').find(w => w.id === 'ws1').slug = 'bank-one';
  const real = 'c' + 'a'.repeat(24); rows()[0].id = real;                       // the public address takes ids of the usual shape only
  const read = async (raw: string, slug = 'bank-one') => (await call(publicTenant, `/${slug}/v1/decisions/${real}`, { key: raw, method: 'GET' })).status;
  assert.ok(id); assert.equal(await read(k), 200); assert.equal(await read(key('other')), 404); assert.equal(await read(key('reader', { scopes: ['read'] })), 200);
  assert.equal(await read(key('loans', { scopes: ['read'], projectIds: ['p2'] })), 404); assert.equal(await read(key('api', { scopes: ['read'], specIds: ['s'] })), 404);
  db('workspace').find(w => w.id === 'ws2').slug = 'bank-two'; assert.notEqual(await read(key('foreign', { workspaceId: 'ws2', scopes: ['read'] }), 'bank-two'), 200);
});
test('the list of calls shows it by the name of the product, and leaves out the scorecard that answered inside it', async () => {
  const ann = person('ann', 'ADMIN', { project: 'ADMIN' }); await recordDecision({ topicId: 't1', projectId: 'p1', input: {}, ms: 4, output: { outcome: 'Approve' } });
  db('execution').push({ id: 'sc', ruleId: 'r1', projectId: 'p1', targetType: 'scorecard', status: 'SUCCESS', ...at() }, { id: 'old', projectId: 'p1', targetType: null, status: 'SUCCESS', ...at() }, { id: 'far', projectId: 'x1', targetType: 'topic', status: 'SUCCESS', ...at() });
  const count = await prisma.execution.count({ where: { AND: [...DECISIONS.AND, { OR: [{ projectId: { in: ['p1'] } }] }] } }); assert.equal(count, 2);   // a row of before names no target and stays
  assert.deepEqual(ofProjects(['p1']).OR.length, 3);
  const list = async (values?: string[]) => (await listExecutions({ project_id: 'p1', ...(values && { f: JSON.stringify([{ col: 'From', values }]) }) }, ann)).data.map((x: any) => `${x.ruleName}: ${x.source}`).sort();
  db('execution').push({ id: 'tried', ruleId: 'r1', projectId: 'p1', targetType: 'test', status: 'SUCCESS', ...at() });
  const all = await list(); assert.ok(all.includes('Name of t1: Direct call')); assert.equal(all.length, 3);
  assert.deepEqual([await list(['Direct call']), await list(['Test']), await list(['Not recorded'])], [['Name of t1: Direct call'], ['Flow: Test'], ['Flow: Not recorded']]);
});
test('the export for reports has rules, flows and products, of the projects a person can open', async () => {
  const bi = await import('../services/bi.service.js'); db('project').find(p => p.id === 'p2').visibility = 'PRIVATE'; const eve = person('eve'), ann = person('ann', 'ADMIN'); flow('f1', []);
  const add = (id: string, o: any) => db('execution').push({ id, status: 'SUCCESS', input: { id }, output: {}, ...at(), ...o });
  add('a', { projectId: 'p1', targetType: 'topic', lineage: { topicId: 't1' } }); add('b', { flowId: 'f1', projectId: 'p1', targetType: 'decision_flow' }); add('c', { ruleId: 'r1', projectId: 'p1' }); add('d', { projectId: 'p2', targetType: 'topic' }); add('e', { projectId: 'x1', targetType: 'topic' }); add('s', { projectId: 'p1', targetType: 'step' });
  const ids = async (u: any) => (await bi.listAudits({ workspaceId: 'ws1', tenant: u.tenant }, u)).data.map((x: any) => x.id).sort();
  assert.deepEqual([await ids(eve), await ids(ann)], [['a', 'b', 'c'], ['a', 'b', 'c', 'd']]); assert.deepEqual(await bi.countAudits({ workspaceId: 'ws1', tenant: eve.tenant }, eve), { count: 3 });
  assert.equal((await bi.listAudits({ workspaceId: 'ws1', tenant: ann.tenant }, ann)).data.find((x: any) => x.id === 'a').product.name, 'Name of t1');
  assert.deepEqual(await bi.deleteAudits(['a', 'e'], ann, 'ws1'), { deleted: 1 });
});
test('My work names failed calls of a product, and no failed test', async () => {
  const { home } = await import('../platform/home.js'); const ann = person('ann', 'ADMIN', { project: 'ADMIN' }); const add = (id: string, o: any) => db('execution').push({ id, status: 'FAILED', error: 'no', projectId: 'p1', ...at(), ...o });
  add('live', { targetType: 'topic', lineage: { topicId: 't1' } }); add('tried', { targetType: 'test', ruleId: 'r1' }); add('part', { targetType: 'step', ruleId: 'r1' });
  assert.deepEqual(((await home(ann)) as any).apiErrors.map((e: any) => [e.id, e.name, e.kind, e.targetId]), [['live', 'Name of t1', 'product', 't1']]);
});

// ---------------------------------------------------------------- outcomes
test('an outcome finds the decision by its id or its request id; the items of a batch only by their own', async () => {
  db('monitorProfile').push({ topicId: 't1', projectId: 'p1' }); const base = { at: new Date(), input: {}, output: {}, topic: 't1', ws: 'ws1', project: 'p1', op: null, spec: null };
  answer = sql => (/FROM executions/.test(sql) ? [{ ...base, id: 'd1', req: 'q1', call: null }, { ...base, id: 'd2', req: 'q2', call: 'c1' }, { ...base, id: 'd3', req: 'q3', call: null, ws: 'ws2' }] : []);
  const r = await recordOutcomes('ws1', ['d1', 'q1', 'd2', 'q2', 'd3', 'q3'].map(decisionId => ({ decisionId, outcome: 'Paid' })));
  assert.deepEqual(r.results.map(x => x.status), ['stored', 'stored', 'stored', 'not_found', 'not_found', 'not_found']);
  assert.match(asked.find(a => /FROM executions/.test(a.sql))!.sql, /COALESCE\(f\."projectId", e\."projectId"\)/);
});

// ---------------------------------------------------------------- counting
/** Every $n of a statement has its value and every value is used: a statement that asks for one more never runs. */
const fits = () => { for (const { sql, args } of asked) { const used = new Set(Array.from(sql.matchAll(/\$(\d+)/g), m => Number(m[1]))); assert.deepEqual([...used].sort((a, b) => a - b), args.map((_, i) => i + 1), sql); } };
test('Overview counts what API traffic draws: published operations and direct calls alike', async () => {
  const ann = person('ann', 'ADMIN', { project: 'ADMIN' });
  answer = sql => (/date_trunc/.test(sql) ? [{ t: new Date(), calls: 60, errors: 0, p95: 9 }, { t: new Date(), calls: 5, errors: 1, p95: 9 }] : /c\.target AS id/.test(sql) ? [{ kind: 'topic', id: 't1', name: 'Name of t1', projectId: 'p1', calls: 60, errors: 30, p95: 9 }] : /AS n FROM c/.test(sql) ? [{ n: 13 }] : []);
  const t: any = await traffic('p1', ann); assert.deepEqual([t.direct[0].name, t.direct[0].calls], ['Name of t1', 60]);
  const o: any = await overview('p1', ann); assert.deepEqual([o.callsToday, o.callsYesterday], [65, 13]); assert.deepEqual(o.slowOrFailing.map((x: any) => x.name), ['Name of t1']);
  await decisions('p1', ann); fits();
  const calls = asked.filter(a => /lineage->>'call'/.test(a.sql)); assert.ok(calls.length >= 5); for (const a of calls) assert.match(a.sql, /COALESCE\(s\."projectId", r\."projectId", f\."projectId", e\."projectId"\) = ANY\(\$1\)/);
});
test('the alerts on errors and time watch every project of the organization and hand the database a list', async () => {
  db('alertRule').push({ id: 'a1', projectId: 'hub', name: 'Errors', metric: 'error_rate', threshold: 0.05, windowMin: 5, enabled: true, channels: [], createdAt: new Date() }, { id: 'a2', projectId: 'p2', name: 'Slow', metric: 'p95_ms', threshold: 3000, windowMin: 5, enabled: true, channels: [], createdAt: new Date() });
  answer = sql => (/AS n, count/.test(sql) ? [{ n: 10, err: 6, p95: 10 }] : []);
  await evaluateAll();
  assert.deepEqual(asked.filter(a => /AS n, count/.test(a.sql)).map(a => a.args[0]), [['p1', 'p2', 'hub'], ['p2']]);
  assert.deepEqual(db('alertEvent').map(e => [e.ruleId, e.message]), [['a1', '6 errors in 10 calls']]);
});
test('Explore shows a decision once: not again for its experiment, nor for a scorecard inside it', async () => {
  const ann = person('ann', 'ADMIN', { project: 'ADMIN' }); await explore.query({ projectId: 'p1' } as any, ann).catch(() => {});
  const q = asked.find(a => /experiment_decisions/.test(a.sql)); assert.ok(q); assert.match(q!.sql, /NOT EXISTS \(SELECT 1 FROM executions k WHERE k\.id = d\."executionId"\)/); assert.match(q!.sql, /NOT IN \('scorecard', 'step', 'test'\)/);
});
