// npx tsx --test src/__tests__/given-up-jobs.test.ts
// A job that is not tried again ends what a person looks at: the run, the simulation, the model version.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { startWorkers, STOPPED } from '../platform/queue.js';
import * as bulk from '../platform/bulk.js';
import '../platform/simulation.js';
import '../platform/ml.js';
import '../platform/triggers.js';

let ready: any[] = [], dead: any[] = [], n = 0;
Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (sql: string) => (sql.includes('ANY($2') ? ready.splice(0) : sql.includes('GREATEST') ? dead.splice(0) : []), configurable: true });
Object.defineProperty(prisma, '$executeRawUnsafe', { value: async () => 0, configurable: true });
// the timers of the workers are held, so that a test says when they look
const timers: Record<number, () => void> = {}; const set = globalThis.setInterval;
globalThis.setInterval = ((run: () => void, ms: number) => { timers[ms] = run; return { unref() {} }; }) as any; startWorkers(); globalThis.setInterval = set;
beforeEach(() => { reset(); ready = []; dead = []; });

const until = async (is: () => boolean) => { for (let i = 0; i < 500 && !is(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(is(), 'it did not end'); };
const add = (queue: string, payload: any, attempts: number, maxAttempts: number) => { const j = { id: `j${++n}`, queue, payload, attempts, maxAttempts, status: 'RUNNING' }; db('queueJob').push(j); return j; };
const stateOf = (id: string) => db('queueJob').find(j => j.id === id);
const work = async (queue: string, payload: any, attempts: number, maxAttempts: number) => { const j = add(queue, payload, attempts, maxAttempts); ready.push({ ...j }); timers[1000](); await until(() => stateOf(j.id).status !== 'RUNNING'); return stateOf(j.id); };
const run = (o: any = {}) => { const r = { id: 'b1', projectId: 'p1', targetType: 'rule', targetId: 'r1', name: 'Run', status: 'RUNNING', source: { kind: 'rows' }, summary: null, total: 2, processed: 0, concurrency: 1, createdBy: 'ann@x', createdAt: new Date(), startedAt: new Date(), finishedAt: null, ...o }; db('bulkRun').push(r); return r; };
const row = (id = 'b1') => db('bulkRun').find(r => r.id === id);

test('a bulk run ends as failed with its last attempt, says why, and can go on', async () => {
  const t = prisma.bulkRunRow as any, find = t.findMany; t.findMany = async () => { throw new Error('The database did not answer'); };
  try {
    run(); const ann = person('ann', 'OWNER');
    assert.equal((await work('bulk.run', { runId: 'b1' }, 1, 5)).status, 'READY'); assert.equal(row().status, 'RUNNING');
    assert.equal((await work('bulk.run', { runId: 'b1' }, 5, 5)).status, 'FAILED');
    assert.deepEqual([row().status, row().summary.error, !!row().finishedAt], ['FAILED', 'The database did not answer', true]);
    const before = db('queueJob').length; await bulk.setStatus('b1', 'resume', ann);
    assert.deepEqual([row().status, row().finishedAt, db('queueJob').length], ['RUNNING', null, before + 1]);
  } finally { t.findMany = find; }
});
test('a job whose server stopped each time ends its run, its simulation and its model version', async () => {
  run(); run({ id: 's1', targetType: 'simulation', targetId: 't1', source: { sim: {} } }); db('modelVersion').push({ id: 'v1', status: 'TRAINING' });
  const jobs = [add('bulk.run', { runId: 'b1' }, 5, 5), add('sim.chunk', { runId: 's1', chunk: 1 }, 3, 3), add('ml.train', { versionId: 'v1' }, 5, 5)]; dead.push(...jobs);
  timers[60_000](); await until(() => jobs.every(j => stateOf(j.id).status === 'FAILED'));
  assert.deepEqual([row().status, row().summary.error], ['FAILED', STOPPED]); assert.deepEqual([row('s1').status, row('s1').summary.error], ['FAILED', `Chunk 2: ${STOPPED}`]);
  assert.deepEqual([db('modelVersion')[0].status, db('modelVersion')[0].error], ['FAILED', STOPPED]);
});
test('a run somebody paused or cancelled keeps its state', async () => {
  run({ status: 'PAUSED' }); const j = add('bulk.run', { runId: 'b1' }, 5, 5); dead.push(j); timers[60_000](); await until(() => stateOf(j.id).status === 'FAILED'); assert.equal(row().status, 'PAUSED');
});
test('a run that goes on closes the job it had before, so that this one does not end it later', async () => {
  run({ status: 'PAUSED' }); const old = add('bulk.run', { runId: 'b1' }, 5, 5), other = add('bulk.run', { runId: 'b2' }, 5, 5);
  await bulk.setStatus('b1', 'resume', person('ann', 'OWNER')); assert.deepEqual([stateOf(old.id).status, stateOf(other.id).status, row().status], ['DONE', 'RUNNING', 'RUNNING']);
  assert.equal(db('queueJob').filter(j => j.payload.runId === 'b1' && j.status !== 'DONE').length, 1);
});
test('a failed batch that writes to a table without a key does not start again: its rows would be there twice', async () => {
  const at = (key?: string[]) => ({ status: 'FAILED', targetType: 'topic', targetId: 't1', processed: 5000, source: { kind: 'sql', batch: {}, writeBack: { connection: 'c', table: 'results', columns: {}, ...(key && { key }) } } });
  run(at()); await assert.rejects(bulk.setStatus('b1', 'resume', person('ann', 'OWNER')), /no key columns/); assert.deepEqual([row().status, db('queueJob').length], ['FAILED', 0]);
});
test('what people read names no host and no user; the job keeps the whole error', async () => {
  const t = prisma.bulkRunRow as any, find = t.findMany; t.findMany = async () => { throw Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' }); };
  try { run(); const j = await work('bulk.run', { runId: 'b1' }, 5, 5); assert.match(j.lastError, /10\.0\.0\.5/); assert.equal(row().summary.error, 'a service or database this step uses did not answer'); } finally { t.findMany = find; }
});
test('a product batch that goes on is not tried again by itself: each try starts at its first row', async () => {
  run({ status: 'FAILED', targetType: 'topic', targetId: 't1', source: { kind: 'sql', batch: {} } }); await bulk.setStatus('b1', 'resume', person('ann', 'OWNER'));
  assert.equal(row().status, 'RUNNING'); assert.deepEqual(db('queueJob').map(j => [j.queue, j.maxAttempts]), [['bulk.run', 1]]);
});

const scheduled = (at: string) => { db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold', settings: {}, deletedAt: null }); return run({ id: 's1', targetType: 'simulation', targetId: 't1', name: 'Gold', status: 'COMPLETED', source: { kind: 'dataset', dataset: 'gone', sim: { versions: [{ ref: 'draft', label: 'Draft' }], schedule: { every: 'day', next: at, by: 'ann@x' } } } }); };
test('a scheduled simulation that did not start is booked again for the next day, and the team is told once', async () => {
  const at = new Date().toISOString(); scheduled(at); const j = await work('sim.rerun', { runId: 's1', at }, 2, 2); assert.equal(j.status, 'FAILED');
  const s = row('s1').source.sim.schedule; assert.ok(+new Date(s.next) > Date.now() + 23 * 3_600_000); assert.ok(s.error); assert.equal(s.every, 'day');
  const next = db('queueJob').filter(x => x.queue === 'sim.rerun' && x.id !== j.id); assert.deepEqual(next.map(x => x.payload), [{ runId: 's1', at: s.next }]);
  const notes = db('monitorNotification'); assert.equal(notes.length, 1); assert.equal(notes[0].href, '/p/p1/simulations/s1?topic=t1'); assert.match(notes[0].title, /did not start: Gold/);
});
test('a schedule that was turned off is not booked again and nobody is told', async () => {
  scheduled(new Date(0).toISOString()); const j = await work('sim.rerun', { runId: 's1', at: new Date().toISOString() }, 2, 2); assert.equal(j.status, 'DONE');
  assert.equal(db('queueJob').length, 1); assert.equal(db('monitorNotification').length, 0);
});
test('a run that a schedule started and that failed is told; one that a person started is not', async () => {
  scheduled(new Date().toISOString()).source.sim.schedule = { every: 'day', next: 'x', by: 'ann@x', last: 'auto' } as any;
  for (const id of ['auto', 'mine']) run({ id, targetType: 'simulation', targetId: 't1', name: id, source: { sim: {} } });
  const jobs = ['auto', 'mine'].map(id => add('sim.chunk', { runId: id, chunk: 0 }, 3, 3)); dead.push(...jobs); timers[60_000](); await until(() => jobs.every(j => stateOf(j.id).status === 'FAILED'));
  assert.deepEqual(db('monitorNotification').map(x => x.title), ['Scheduled simulation failed: auto']); assert.equal(row('mine').status, 'FAILED');
});

test('a sync that was cut off is closed when its job is tried again', async () => {
  db('flow').push({ id: 'f1', projectId: 'p1', slug: 'rates', kind: 'DATA', version: 1, graph: { nodes: [{ id: 'n1', type: 'trigger' }], edges: [] } });
  const j = add('trigger.run', { flowId: 'f1', reason: 'schedule' }, 2, 5); db('job').push({ id: 'old', flowId: 'f1', state: 'RUNNING', correlationId: j.id }, { id: 'other', flowId: 'f1', state: 'RUNNING', correlationId: null });
  ready.push({ ...j }); timers[1000](); await until(() => stateOf(j.id).status !== 'RUNNING'); assert.equal(stateOf(j.id).status, 'DONE');
  const [old, other, now] = db('job'); assert.deepEqual([old.state, old.error, other.state, now.state, now.correlationId], ['ERROR', STOPPED, 'RUNNING', 'COMPLETED', j.id]);
});
test('a trigger whose server stopped each time is told to the address in its settings', async () => {
  db('flow').push({ id: 'f2', projectId: 'p1', slug: 'send', kind: 'TRIGGER', version: 1, schedule: { notifyUrl: 'https://team.example/hook' }, graph: { nodes: [], edges: [] } });
  const j = add('trigger.run', { flowId: 'f2', reason: 'schedule' }, 5, 5); dead.push(j); timers[60_000](); await until(() => stateOf(j.id).status === 'FAILED');
  assert.deepEqual(db('outbox').map(o => [o.target, o.payload]), [['https://team.example/hook', { event: 'trigger.failed', flow: 'send', error: STOPPED }]]);
});
