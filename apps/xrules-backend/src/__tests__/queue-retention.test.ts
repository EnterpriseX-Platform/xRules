// npx tsx --test src/__tests__/queue-retention.test.ts
// What the queue removes: finished jobs after a week, failed ones after 90 days, and never the newest failure of a queue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { reap } from '../platform/queue.js';

test('failed jobs stay 90 days, and the newest failure of each queue stays for good', async () => {
  const sent: string[] = [];
  Object.defineProperty(prisma, '$executeRawUnsafe', { value: async (sql: string) => { sent.push(sql.replace(/\s+/g, ' ')); return 0; }, configurable: true });
  await reap();
  const gone = sent.filter(s => s.startsWith('DELETE')); assert.equal(gone.length, 2);
  const done = gone.find(s => s.includes("'DONE'"))!; assert.match(done, /"doneAt" < now\(\) - interval '7 days'/); assert.equal(done.includes('FAILED'), false);
  const failed = gone.find(s => s.includes("'FAILED'"))!;
  assert.match(failed, /q\."runAt" < now\(\) - interval '90 days'/);                     // a failed job has no doneAt
  assert.match(failed, /EXISTS \(SELECT 1 FROM queue_jobs n WHERE n\.queue = q\.queue AND n\.status='FAILED' AND n\."runAt" > q\."runAt"\)/);
  assert.match(failed, /LIMIT 1000/);
  assert.equal(gone.some(s => /READY|RUNNING/.test(s)), false);
});
