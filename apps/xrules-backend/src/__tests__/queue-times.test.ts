// npx tsx --test src/__tests__/queue-times.test.ts
// The lock of a job is renewed while it runs, by the clock of the database; when a job is due is compared in UTC.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { keepAlive, registerHandler, startWorkers } from '../platform/queue.js';

const set = globalThis.setInterval, clear = globalThis.clearInterval; const timers: any[] = []; const sent: any[] = []; const asked: string[] = []; let ready: any[] = [];
const hold = () => {
  timers.length = 0; sent.length = 0; asked.length = 0;
  globalThis.setInterval = ((run: () => void, ms: number) => { const t = { run, ms, on: true, unref() {} }; timers.push(t); return t; }) as any;
  globalThis.clearInterval = ((t: any) => { if (t) t.on = false; }) as any;
};
afterEach(() => { globalThis.setInterval = set; globalThis.clearInterval = clear; });
Object.defineProperty(prisma, '$executeRawUnsafe', { value: async (...a: any[]) => { sent.push(a); return 1; }, configurable: true });
Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (sql: string) => { asked.push(sql.replace(/\s+/g, ' ')); return ready.splice(0); }, configurable: true });
Object.defineProperty(prisma, 'queueJob', { value: { update: async () => ({}) }, configurable: true });

test('the lock is renewed every minute with the clock of the database, until the job ends', () => {
  hold(); const end = keepAlive('j1'); assert.equal(timers[0].ms, 60_000); timers[0].run();
  assert.deepEqual(sent, [['UPDATE queue_jobs SET "lockedAt" = now() WHERE id = $1', 'j1']]);
  end(); assert.equal(timers[0].on, false);
});
test('a worker keeps the lock of what it runs, and asks in UTC what is due', async () => {
  hold(); let during: any; const lock = () => timers.filter(t => t.ms === 60_000).at(-1);
  registerHandler('times.test', async () => { during = lock().on; });
  startWorkers(); const before = timers.length; ready = [{ id: 'j2', queue: 'times.test', payload: {}, attempts: 1, maxAttempts: 5 }];
  timers.find(t => t.ms === 1000).run();
  for (let i = 0; i < 50; i++) await new Promise(r => setImmediate(r));
  assert.equal(timers.length, before + 1); assert.equal(during, true); assert.equal(lock().on, false);
  assert.match(asked[0], /"runAt" <= \(now\(\) AT TIME ZONE 'UTC'\)/);
});
