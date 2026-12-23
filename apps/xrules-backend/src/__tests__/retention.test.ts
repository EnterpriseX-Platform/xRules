// npx tsx --test src/__tests__/retention.test.ts
// Old decision records are removed only when an organization asked for it, after a day of waiting, and never quietly.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as keep from '../platform/retention.js';
import * as monitor from '../platform/decision-monitor.js';
import * as evidence from '../platform/evidence.js';
import * as explore from '../platform/explore.js';
import * as sims from '../platform/simulation.js';
import * as bi from '../services/bi.service.js';
import * as rules from '../services/rules.service.js';
import * as flows from '../services/flows.service.js';
import * as specs from '../services/apispecs.service.js';
import tenantRoutes from '../routes/tenant.routes.js';
import biRoutes from '../routes/bi.routes.js';

let asked: { sql: string; args: any[] }[] = [];
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw']) Object.defineProperty(prisma, k, { value: async (sql: any, ...args: any[]) => { asked.push({ sql: String(sql), args }); return []; }, configurable: true });   // no database is reached
const any: any = prisma; const removeMany = any.execution.deleteMany;

const DAY = 86_400_000; const now = new Date('2026-12-20T10:30:00Z'); const ago = (days: number) => new Date(+now - days * DAY);
let boss: any; let n = 0;
const KEEP = 'decisions-keep:'; let turn = 0;
const setting = (ws = 'ws1') => db('systemSetting').find(s => s.key === KEEP + ws)?.value;
/** The period of an organization with its entry in the change history, as saving it leaves them. */
const set = (keepDays: number | null, o: any = {}, ws = 'ws1') => {
  const value = keepDays ? { keepDays, by: 'boss', at: ago(5).toISOString(), ...o } : {}; const row = db('systemSetting').find(s => s.key === KEEP + ws);
  if (row) row.value = value; else db('systemSetting').push({ key: KEEP + ws, value });
  db('auditLog').push({ id: `set${++turn}`, workspaceId: ws, userId: 'boss', action: 'tenant.decisions_keep', details: { after: keepDays }, createdAt: new Date(+ago(5) + turn) });
};
const add = (id: string, days: number, o: any = {}) => db('execution').push({ id, projectId: 'p1', targetType: 'topic', status: 'SUCCESS', input: { name: 'Somchai' }, output: { outcome: 'Approve' }, createdAt: ago(days), ...o });
const left = () => db('execution').map(e => e.id).sort();
const entries = (action = 'decisions.cleaned') => db('auditLog').filter(a => a.action === action);
const clean = (o: any = {}) => keep.clean({ now, pauseMs: 0, ...o });
const at = () => ({ createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) });
beforeEach(() => { reset(); asked = []; any.execution.deleteMany = removeMany; boss = person('boss', 'OWNER'); process.env.XRULES_REQUIRE_REVIEW = 'false'; });

// ---------------------------------------------------------------- the clean-up
test('off by default: nothing goes, whatever its age', async () => {
  add('old', 4000); await clean(); set(null); await clean(); set(7); await clean(); set(30, { at: 'soon' }); await clean();   // a setting that cannot be read keeps everything
  assert.deepEqual([left(), entries().length], [['old'], 0]);
});
test('finished records older than the period go, of rules, flows and products; the ones of another organization stay', async () => {
  set(30); db('rule').push({ id: 'r1', projectId: 'p1' }, { id: 'rx', projectId: 'x1' }); db('flow').push({ id: 'f1', projectId: 'hub' }); db('project').find(p => p.id === 'p2').deletedAt = new Date();
  add('rule', 40, { ruleId: 'r1', projectId: null, targetType: 'rule' }); add('flow', 45, { flowId: 'f1', projectId: null, targetType: 'operation' }); add('product', 60); add('of a deleted project', 60, { projectId: 'p2', targetType: null });
  add('new', 29); add('running', 60, { status: 'RUNNING' }); add('pending', 60, { status: 'PENDING' }); add('far', 60, { ruleId: 'rx', projectId: null }); add('far product', 60, { projectId: 'x1' });
  await clean(); assert.deepEqual(left(), ['far', 'far product', 'new', 'pending', 'running']);
  const [e] = entries(); assert.equal(entries().length, 1); assert.deepEqual([e.workspaceId, e.userId, e.resource], ['ws1', 'boss', 'member']);
  assert.deepEqual(e.details, { keepDays: 30, before: '2026-11-20T00:00:00.000Z', removed: 4, projects: { p1: 2, p2: 1, hub: 1 }, oldest: ago(60).toISOString(), newest: ago(40).toISOString(), automatic: true });
  assert.doesNotMatch(JSON.stringify(e.details), /Somchai/);
  await clean(); assert.equal(entries().length, 1, 'a pass that removes nothing says nothing');
});
test('a day goes as a whole: the later passes of the day find nothing', async () => {
  set(30); add('same day, earlier', 30.2); add('same day, later', 30.01); add('day before', 30.5);
  await clean(); assert.deepEqual(left(), ['same day, earlier', 'same day, later']); await clean({ now: new Date('2026-12-20T23:00:00Z') }); assert.equal(entries().length, 1);
  await clean({ now: new Date('2026-12-21T00:10:00Z') }); assert.deepEqual([left(), entries().length], [[], 2]);
});
test('nothing goes in the first 24 hours', async () => {
  set(30, { at: ago(0.99).toISOString() }); add('old', 90); await clean(); assert.deepEqual(left(), ['old']);
  set(30, { at: ago(1).toISOString() }); await clean(); assert.deepEqual(left(), []);
});
test('many go in small batches; clearing the setting, or a longer period, stops before the next one', async () => {
  for (const [later, how] of [[null, 'cleared'], [365, 'longer']] as const) {
    db('execution').length = 0; db('auditLog').length = 0; set(30); for (let i = 0; i < 1200; i++) add(`e${i}`, 60 + i / 1000);
    const sizes: number[] = []; any.execution.deleteMany = async (a: any) => { const r = await removeMany(a); sizes.push(r.count); set(later); return r; };
    await clean(); assert.deepEqual([sizes, db('execution').length], [[500], 700], how); assert.equal(entries()[0].details.removed, 500);   // what did go is said
    assert.equal(left().includes('e1199'), false, 'oldest first'); any.execution.deleteMany = removeMany;
  }
});
test('a live decision waits until Monitor has counted it; a test does not', async () => {
  set(30); db('systemSetting').push({ key: monitor.WM_KEY, value: { at: ago(50).toISOString(), id: 'x' } }); add('counted', 51); add('not counted', 49); add('test', 49, { targetType: 'test' }); add('of before', 49, { targetType: null });
  await clean(); assert.deepEqual(left(), ['not counted']);
  db('systemSetting').find(s => s.key === monitor.WM_KEY).value.at = ago(0).toISOString(); await clean(); assert.deepEqual(left(), []);
});
test('what a simulation on past decisions still reads stays until it ends, in every project; the rest goes, and the entry names the simulation', async () => {
  set(30); const run: any = { id: 'b1', name: 'Lower limit', projectId: 'p1', status: 'PAUSED', createdAt: ago(39), source: { kind: 'traffic', days: 20, until: ago(40).toISOString() } }; db('bulkRun').push(run, { id: 'b2', projectId: 'p1', status: 'RUNNING', source: { kind: 'file' } }, { id: 'far', projectId: 'x1', status: 'RUNNING', source: { kind: 'traffic' } });
  db('flow').push({ id: 'hubflow', projectId: 'hub' }); const hub = { projectId: null, flowId: 'hubflow', targetType: 'operation', lineage: { topicId: 't1' } };
  add('read', 50); add('read, answered by an API of another project', 50, hub); add('first one read', 60); add('before', 70); add('before, other project', 70, hub); add('at the end, not read', 40); add('after', 35); add('after, other project', 35, hub);
  await clean(); assert.deepEqual(left(), ['first one read', 'read', 'read, answered by an API of another project']);
  const held = [{ id: 'b1', name: 'Lower limit', from: ago(60).toISOString(), until: ago(40).toISOString() }]; assert.deepEqual([entries()[0].details.removed, entries()[0].details.heldBy], [5, held.map(({ name, ...h }) => h)], 'the history does not name it: not everybody who reads it can open the project'); assert.deepEqual(await keep.heldBy('ws1', now), held);
  run.source = { kind: 'traffic' }; await clean(); assert.equal(left().length, 3, 'one that does not say what it reads holds all'); assert.deepEqual(await keep.heldBy('ws1', now), [{ ...held[0], from: null, until: null }]);
  run.status = 'COMPLETED'; await clean(); assert.deepEqual([left(), entries()[1].details.heldBy, await keep.heldBy('ws1', now)], [[], undefined, []]);
});
test('a simulation that starts during a pass holds what it reads from the next batch on', async () => {
  set(30); for (let i = 0; i < 700; i++) add(`e${i}`, 60 - i / 1000); let batches = 0;
  any.execution.deleteMany = async (a: any) => { if (!batches++) db('bulkRun').push({ id: 'b1', projectId: 'p2', status: 'QUEUED', source: { kind: 'traffic', days: 90, until: ago(0).toISOString() } }); return removeMany(a); };
  await clean(); assert.deepEqual([batches, db('execution').length], [1, 200]);
});
test('a simulation reads the time that is held, whatever the time zone of the database session', async () => {
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', deletedAt: null }); await sims.fields('p1', '', boss, { kind: 'traffic', days: 7, topicId: 't1' });
  const read = asked.filter(a => /FROM executions e/.test(a.sql)); assert.equal(read.length, 2); for (const { sql } of read) assert.match(sql, /e\."createdAt" >= \(\$2::timestamptz AT TIME ZONE 'UTC'\) AND e\."createdAt" < \(\$3::timestamptz AT TIME ZONE 'UTC'\)/);
});
test('the time that goes is what is left beside the held times', () => {
  const d = (n: number) => new Date(n); const h = (from: number, until: number) => ({ from, until });
  assert.deepEqual(keep.spans(d(100), []), [{ lt: d(100) }]); assert.deepEqual(keep.spans(d(100), [h(60, 70), h(20, 40), h(30, 50)]), [{ lt: d(20) }, { gte: d(50), lt: d(60) }, { gte: d(70), lt: d(100) }]);
  assert.deepEqual(keep.spans(d(100), [h(80, 200), h(90, 95)]), [{ lt: d(80) }]); assert.deepEqual(keep.spans(d(100), [h(-Infinity, Infinity)]), []); assert.deepEqual(keep.spans(d(100), [h(150, 200)]), [{ lt: d(100) }]);
});
test('a simulation that ended cannot go on when decisions it reads were removed since, in whichever project; a paused one can', async () => {
  set(30); db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', deletedAt: null }); db('flow').push({ id: 'hubflow', projectId: 'hub' }); add('read', 50, { projectId: null, flowId: 'hubflow', targetType: 'operation', lineage: { topicId: 't1' } }); await clean(); assert.deepEqual(left(), []);
  const run: any = { id: 'b1', targetType: 'simulation', targetId: 't1', projectId: 'p1', status: 'CANCELLED', createdBy: boss.email, createdAt: new Date(Date.now() - 60_000), finishedAt: null, source: { kind: 'traffic', days: 60, until: ago(1).toISOString(), sim: { stream: true, chunks: 1, versions: [1, 2] } } }; db('bulkRun').push(run);
  await assert.rejects(sims.setStatus('b1', 'resume', boss), /were removed since it started/); assert.equal(run.status, 'CANCELLED');
  const goesOn = async (o: any, why: string) => { Object.assign(run, o); await sims.setStatus('b1', 'resume', boss).catch(e => assert.doesNotMatch(e.message, /were removed/)); assert.equal(run.status, 'RUNNING', why); };
  await goesOn({ status: 'PAUSED' }, 'what was removed is not what it reads: that was held'); await goesOn({ status: 'CANCELLED', finishedAt: new Date(Date.now() + 60_000) }, 'nothing was removed since it ended');
});
test('the change history names who set the period, else an owner; with nobody to name nothing goes', async () => {
  set(30, { by: 'gone' }); add('a', 60); await clean(); assert.equal(entries()[0].userId, 'boss');
  add('b', 60); db('workspaceMember').length = 0; const was = console.error; console.error = () => {}; try { await clean(); } finally { console.error = was; } assert.deepEqual(left(), ['b']);
});
test('an entry that could not be written is written by the next pass, with the full count', async () => {
  set(30); add('a', 60); const make = any.auditLog.create; const was = console.error; console.error = () => {};
  any.auditLog.create = async () => { throw new Error('no connection'); }; try { await clean(); } finally { any.auditLog.create = make; console.error = was; } assert.equal(entries().length, 0);
  set(null); await clean(); assert.deepEqual(entries().map(e => e.details.removed), [1], 'also when the setting is off by then');
});
test('the decisions of an experiment stay for its results, without the key of the customer', async () => {
  set(30); db('experiment').push({ id: 'x1', projectId: 'p1' }, { id: 'x2', projectId: 'x1' }); const d = (id: string, days: number, o: any = {}) => db('experimentDecision').push({ id, experimentId: 'x1', executionId: `e-${id}`, arm: 'champion', key: 'C-1', outcome: 'Approve', createdAt: ago(days), ...o });
  d('old', 60); d('before', 60, { executionId: null }); d('new', 5); d('far', 60, { experimentId: 'x2' }); await clean();
  assert.deepEqual(db('experimentDecision').map(x => [x.id, x.executionId, x.key, x.outcome]), [['old', 'removed', null, 'Approve'], ['before', 'removed', null, 'Approve'], ['new', 'e-new', 'C-1', 'Approve'], ['far', 'e-far', 'C-1', 'Approve']]);
  await explore.query({ projectId: 'p1' } as any, boss).catch(() => {}); assert.match(asked.find(a => /experiment_decisions/.test(a.sql))!.sql, /d\."executionId" IS DISTINCT FROM 'removed'/);
});
test('a record goes together with what an experiment of another project keeps of it, also when the pass ends right after', async () => {
  set(30); db('project').sort((a, b) => (a.id === 'hub' ? -1 : b.id === 'hub' ? 1 : 0)); db('flow').push({ id: 'hubflow', projectId: 'hub' }); db('experiment').push({ id: 'x1', projectId: 'p1' });
  add('e1', 60, { projectId: null, flowId: 'hubflow', targetType: 'operation' }); db('experimentDecision').push({ id: 'd1', experimentId: 'x1', executionId: 'e1', key: 'C-1', createdAt: ago(60) });
  any.execution.deleteMany = async (a: any) => { const r = await removeMany(a); set(null); return r; };
  await clean(); assert.deepEqual([left(), db('experimentDecision').map(d => [d.executionId, d.key])], [[], [['removed', null]]]);
});

// ---------------------------------------------------------------- the setting
const call = async (method: string, path: string, user: any, body: any = {}, query: any = {}, routes: any = tenantRoutes): Promise<any> => {
  const route = routes.stack.find((l: any) => l.route?.path === path && l.route.methods[method]).route;
  return new Promise((done, fail) => route.stack.at(-1).handle({ method, user, tenant: user.tenant, body, query, params: {}, headers: {} }, { status() { return this; }, json: (x: any) => done(x.data) }, fail));
};
const refused = (p: Promise<any>, why: RegExp, code: number) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); assert.match(e.message, why); return true; });
const put = (user: any, days: any, o: any = {}) => call('put', '/', user, { keepDecisionsDays: days, ...o });
test('an owner or administrator sets the period, with a confirmation when more goes; each change is in the change history', async () => {
  Object.assign(db('workspace')[0], { plan: 'FREE', _count: {}, createdAt: new Date() });
  const kept = () => setting(); const admin = person('admin', 'ADMIN');
  assert.deepEqual([(await call('get', '/', boss)).keepDecisionsDays, (await call('get', '/', boss)).decisionsCleanFrom], [null, null]);
  for (const bad of [29, 3651, 40.5, 'a year', 0]) await refused(put(boss, bad, { confirm: true }), /30 to 3650 days/, 400);
  await refused(put(person('ann'), 90, { confirm: true }), /owner or admin/, 403); await refused(put({ ...boss, actor: { userId: 'x' } }, 90, { confirm: true }), /your own account/, 403);
  await refused(put(boss, 90), /confirmation/, 428); assert.equal(kept(), undefined);
  const r = await put(boss, '365', { confirm: true, approvalDays: 5 }); assert.equal(r.keepDecisionsDays, 365); assert.ok(Math.abs(Date.parse(r.decisionsCleanFrom) - Date.now() - DAY) < 60_000); assert.deepEqual([kept().by, db('workspace')[0].settings.approvalDays], ['boss', 5]);
  kept().at = ago(100).toISOString(); await refused(put(admin, 90), /confirmation/, 428); await put(admin, 90, { confirm: true }); assert.equal(kept().by, 'admin'); assert.ok(Date.now() - Date.parse(kept().at) < 60_000, 'shortening starts the day of waiting');
  const from = kept().at; await put(boss, 120); assert.deepEqual([kept().keepDays, kept().at], [120, from], 'a longer period does not end the waiting'); await put(boss, 120); await call('put', '/', boss, { currency: 'THB' }); assert.equal(kept().keepDays, 120);
  await put(boss, null); assert.equal((await call('get', '/', boss)).keepDecisionsDays, null);
  assert.deepEqual(entries('tenant.decisions_keep').map(a => [a.userId, a.details.before, a.details.after]), [['boss', null, 365], ['admin', 365, 90], ['boss', 90, 120], ['boss', 120, null]]);
});
test('a save of other settings that was under way does not bring back a period that was cleared', async () => {
  Object.assign(db('workspace')[0], { plan: 'FREE', _count: {}, createdAt: new Date() }); set(30); add('old', 60);
  const read = any.workspace.findUnique; let go = () => {}; const wait = new Promise<void>(r => { go = r; }); let first = true;
  any.workspace.findUnique = async (a: any) => { const w = await read(a); if (first) { first = false; await wait; } return w; };
  try { const slow = call('put', '/', boss, { approvalDays: 7 }); await put(boss, null); go(); assert.equal((await slow).keepDecisionsDays, null); } finally { any.workspace.findUnique = read; }
  assert.equal(db('workspace')[0].settings.approvalDays, 7); await clean(); assert.deepEqual([left(), (await call('get', '/', boss)).keepDecisionsDays], [['old'], null]);
});
test('of two people who change the period at once the second is judged by what the first left', async () => {
  set(365); await assert.rejects(keep.saveKeep(prisma as any, 'ws1', { asked: 90, userId: 'boss' }), /confirmation/); await keep.saveKeep(prisma as any, 'ws1', { asked: null, userId: 'boss' });
  await assert.rejects(keep.saveKeep(prisma as any, 'ws1', { asked: 400, userId: 'boss' }), /confirmation/, 'longer than before, but it was turned off meanwhile'); assert.deepEqual(setting(), {});
});
test('a period the change history does not know removes nothing', async () => {
  set(30); add('old', 60); db('auditLog').find(a => a.action === 'tenant.decisions_keep').details.after = null; const was = console.error; let said = ''; console.error = (...a: any[]) => { said += a.join(' '); };
  try { await clean(); } finally { console.error = was; } assert.deepEqual(left(), ['old']); assert.match(said, /change history does not say the same/);
});
test('the settings page can ask which simulations hold decisions back', async () => {
  const at = (days: number) => new Date(Date.now() - days * DAY).toISOString(); set(30, { at: at(5) }); db('bulkRun').push({ id: 'b1', name: 'Lower limit', projectId: 'p1', status: 'PAUSED', source: { kind: 'traffic', days: 7, until: at(100) } }, { id: 'b2', name: 'Last week', projectId: 'p1', status: 'RUNNING', source: { kind: 'traffic', days: 7, until: at(0) } });
  assert.deepEqual((await call('get', '/decisions-held', boss)).map((h: any) => h.name), ['Lower limit']); await refused(call('get', '/decisions-held', person('ann')), /owner or admin/, 403); set(null); assert.deepEqual(await call('get', '/decisions-held', boss), []);
});
test('the settings page can ask how many decisions are older', async () => {
  add('old', 60); add('new', 5); add('step inside one', 60, { targetType: 'step' }); assert.deepEqual(await call('get', '/audit/v2/count', boss, {}, { date_lte: ago(30).toISOString() }, biRoutes), { count: 1 });
});

// ---------------------------------------------------------------- history that must survive the clean-up
test('changing what Monitor watches counts the last 30 days again and keeps the counts of before', async () => {
  const hour = (days: number) => new Date(Math.floor((Date.now() - days * DAY) / 3_600_000) * 3_600_000);
  const roll = (id: string, days: number) => db('decisionRollup').push({ id, topicId: 't1', projectId: 'p1', hour: hour(days), n: 9, errors: 1, approved: 4, limitSum: 10, limitN: 2, outcomes: { Approve: 4 }, reasons: { M1: 2 }, score: { 1: 9 }, fields: { age: { 0: 9 } } });
  roll('old', 45); roll('recent', 3); await monitor.rebuild('t1');
  const [o] = db('decisionRollup'); assert.deepEqual([db('decisionRollup').length, o.id, o.n, o.approved, o.outcomes, o.reasons, o.score, o.fields], [1, 'old', 9, 4, { Approve: 4 }, { M1: 2 }, {}, {}]);
  assert.deepEqual(asked.find(a => /FROM executions/.test(a.sql))!.args[0], hour(30), 'counted from the hour that was emptied');
});
test('the evidence pack and the report of a scorecard say that decisions of the period were removed', async () => {
  set(30); add('old', 60); db('rule').push({ id: 'card', projectId: 'p1', slug: 'card', name: 'Score', outputSchema: { 'x-contract': { code: 'C' } } });
  const p = { from: ago(90), to: now }; assert.doesNotMatch((await evidence.collect('p1', p)).note, /removed/); assert.equal(((await evidence.validationReport('p1', 'scorecard', 'card', p)) as any).notice, null);
  await clean(); assert.match((await evidence.collect('p1', p)).note, /made before 2026-11-20 have been removed.*The counts for that time are incomplete\./); assert.doesNotMatch((await evidence.collect('p1', { from: ago(20), to: now })).note, /removed/); assert.doesNotMatch((await evidence.collect('p2', p)).note, /removed/);
  db('decisionRollup').push({ topicId: 't1', projectId: 'p1', hour: ago(3), outcomes: { Approve: 2 } }); assert.match((await evidence.collect('p1', p)).note, /The counts for that time are incomplete\./, 'hourly counts of later say nothing about it');
  db('decisionRollup').push({ topicId: 't1', projectId: 'p1', hour: ago(60), outcomes: { Approve: 2 } }); assert.match((await evidence.collect('p1', p)).note, /incomplete: only products of this project are in them, for the hours that Monitor counted/);
  const v: any = await evidence.validationReport('p1', 'scorecard', 'card', p); assert.match(v.notice, /made before 2026-11-20 have been removed/); assert.match(evidence.validationPdf(v).toString('latin1'), /made before 2026-11-20/);
});

// ---------------------------------------------------------------- decisions removed by a person
test('records an administrator deletes are in the change history, without what was in them', async () => {
  add('a', 1); add('b', 1); add('far', 1, { projectId: 'x1' }); db('experimentDecision').push({ id: 'd', experimentId: 'x', executionId: 'a', key: 'C-1' }, { id: 'df', experimentId: 'x', executionId: 'far', key: 'C-2' });
  assert.deepEqual(await bi.deleteAudits(['a', 'b', 'far', 'none'], boss, 'ws1'), { deleted: 2 }); assert.deepEqual(entries('decisions.delete').map(e => [e.userId, e.workspaceId, e.details]), [['boss', 'ws1', { removed: 2, ids: ['a', 'b'] }]]);
  assert.deepEqual(db('experimentDecision').map(d => [d.executionId, d.key]), [['removed', null], ['far', 'C-2']]);
  assert.deepEqual(await bi.deleteAudits(['far'], boss, 'ws1'), { deleted: 0 }); assert.equal(entries('decisions.delete').length, 1); await assert.rejects(bi.deleteAudits(['x'], person('ann'), 'ws1'));
});
test('deleting a rule, a flow, an operation or an API says how many decision records went with it, and forgets them in experiments', async () => {
  const flow = (id: string, o: any = {}) => db('flow').push({ id, projectId: 'p1', slug: id, name: id, kind: 'API', status: 'DRAFT', version: 1, graph: { nodes: [], edges: [] }, tags: [], topicId: null, locked: false, ...at(), ...o });
  db('rule').push({ id: 'r1', projectId: 'p1', slug: 'r1', name: 'Rule', type: 'FORMULA', status: 'DRAFT', version: 1, definition: { lines: [] }, tags: [], topicId: null, locked: false, ...at() }); flow('f1', { kind: 'DECISION' }); flow('o1f'); flow('o2f'); flow('o3f');
  db('apiSpec').push({ id: 's1', projectId: 'p1', workspaceId: 'ws1', name: 'API', slug: 'api', basePath: 'api', version: 1, status: 'DRAFT', ...at() }); for (const i of [1, 2, 3]) db('apiOperation').push({ id: `o${i}`, specId: 's1', method: 'POST', path: `/${i}`, flowId: `o${i}f` });
  for (const [owner, k] of [[{ ruleId: 'r1' }, 3], [{ flowId: 'f1' }, 2], [{ flowId: 'o1f' }, 4], [{ flowId: 'o2f' }, 1], [{ flowId: 'o3f' }, 5]] as [any, number][]) for (let i = 0; i < k; i++) { add(`e${++n}`, 1, { projectId: null, ...owner }); if (!i) db('experimentDecision').push({ id: `d${n}`, experimentId: 'x1', executionId: `e${n}`, key: 'C-1' }); }
  add('stays', 1); db('experimentDecision').push({ id: 'other', experimentId: 'x1', executionId: 'stays', key: 'C-2' });
  await rules.deleteRule('r1', boss); await flows.deleteFlow('f1', boss); await specs.removeOperation('o1', boss); db('apiOperation').splice(0, 1); await specs.remove('s1', boss);
  assert.deepEqual(['rule.delete', 'flow.delete', 'operation.delete', 'api.delete'].map(a => entries(a).map(e => e.details.decisionsRemoved)), [[3], [2], [4], [6]]);
  assert.deepEqual(db('experimentDecision').map(d => [d.executionId, d.key]), [...Array(5).fill(['removed', null]), ['stays', 'C-2']]);
});
test('a copy being shut down starts no new batch', async () => { set(30); add('old', 60); keep.stopCleaner(); await clean(); assert.deepEqual(left(), ['old']); });
