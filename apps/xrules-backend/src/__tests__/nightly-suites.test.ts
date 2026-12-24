// npx tsx --test src/__tests__/nightly-suites.test.ts
// A case that cannot run is a failed case of its suite; the suites after it run too, and the alert looks at finished runs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { startWorkers } from '../platform/queue.js';
import { runSuite } from '../platform/testing.js';
import { evaluateAll } from '../platform/monitor.js';

let ready: any[] = [], dead: any[] = [];
Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (sql: string) => (sql.includes('ANY($2') ? ready.splice(0) : sql.includes('GREATEST') ? dead.splice(0) : []), configurable: true });
Object.defineProperty(prisma, '$executeRawUnsafe', { value: async () => 0, configurable: true });
const timers: Record<number, () => void> = {}; const set = globalThis.setInterval;
globalThis.setInterval = ((run: () => void, ms: number) => { timers[ms] = run; return { unref() {} }; }) as any; startWorkers(); globalThis.setInterval = set;
const until = async (is: () => boolean) => { for (let i = 0; i < 500 && !is(); i++) await new Promise(r => setTimeout(r, 10)); assert.ok(is(), 'it did not end'); };
beforeEach(() => {
  reset(); ready = []; dead = [];
  for (const id of ['a', 'b']) db('testSuite').push({ id, projectId: 'p1', name: id, deletedAt: null });
  const one = (id: string, o: any = {}) => db('testCase').push({ id, name: id, projectId: 'p1', targetType: 'operation', targetId: 'removed', ruleId: null, input: {}, expectations: [], suiteIds: ['a'], deletedAt: null, ...o });
  one('c1'); one('c2', { deletedAt: new Date() });
});

test('a case whose operation is gone fails with its reason; a removed case is not run', async () => {
  const r: any = await runSuite('a', null); assert.deepEqual([r.status, r.failed, r.totalRows], ['FAILED', 1, 1]); assert.match(r.coverage.results[0].checks[0].message, /Operation/);
});
test('the suites after it run as well', async () => {
  const j = { id: 'j1', queue: 'tests.nightly', payload: {}, attempts: 1, maxAttempts: 5, status: 'RUNNING' }; db('queueJob').push(j); ready.push({ ...j }); timers[1000]();
  await until(() => db('queueJob')[0].status !== 'RUNNING'); assert.equal(db('queueJob')[0].status, 'DONE'); assert.deepEqual(db('testRun').map(r => [r.testSuiteId, r.status]), [['a', 'FAILED'], ['b', 'SUCCESS']]);
});
test('a nightly job that is given up leaves no run open', async () => {
  db('testRun').push({ id: 'r1', testSuiteId: 'a', status: 'RUNNING' }); const j = { id: 'j2', queue: 'tests.nightly', payload: {}, status: 'RUNNING' }; db('queueJob').push(j); dead.push({ ...j });
  timers[60_000](); await until(() => db('queueJob')[0].status === 'FAILED'); assert.equal(db('testRun')[0].status, 'FAILED');
});
test('the alert asks for finished runs only', async () => {
  const t = prisma.testRun as any, find = t.findMany; let asked: any; t.findMany = async (a: any) => { asked = a; return []; };
  try { db('alertRule').push({ id: 'al', name: 'Nightly tests failed', enabled: true, metric: 'nightly_tests_failed', projectId: 'hub', threshold: 1, windowMin: 1440, channels: [] }); await evaluateAll(); } finally { t.findMany = find; }
  assert.deepEqual(asked.where.status, { in: ['SUCCESS', 'FAILED'] });
});
