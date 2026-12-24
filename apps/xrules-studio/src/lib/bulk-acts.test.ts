// npx tsx --test src/lib/bulk-acts.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bulkActs } from './bulk-acts';

test('a viewer, and a person whose role is not known yet, gets no button', () => {
  for (const status of ['RUNNING', 'PAUSED', 'QUEUED', 'COMPLETED']) for (const role of ['VIEWER', undefined, null]) assert.deepEqual(bulkActs({ status, errored: 3 }, role, true), []);
});
test('an editor gets what fits where the run stands', () => {
  const at = (status: string, errored = 0) => bulkActs({ status, errored }, 'EDITOR', false);
  assert.deepEqual([at('RUNNING'), at('PAUSED'), at('QUEUED'), at('COMPLETED'), at('COMPLETED', 2), at('CANCELLED', 2)], [['pause', 'cancel'], ['resume', 'cancel'], ['cancel'], [], ['retry_errors'], []]);
});
test('a run that writes to a table goes on only with the integration right; it can be stopped without', () => {
  const run = (status: string, may: boolean) => bulkActs({ status, errored: 1, source: { writeBack: { table: 't' } } }, 'EDITOR', may);
  assert.deepEqual([run('PAUSED', false), run('PAUSED', true), run('COMPLETED', false), run('COMPLETED', true), run('RUNNING', false)], [['cancel'], ['resume', 'cancel'], [], ['retry_errors'], ['pause', 'cancel']]);
});
test('a run that failed can go on', () => {
  assert.deepEqual(bulkActs({ status: 'FAILED' }, 'EDITOR', false), ['resume']);
  assert.deepEqual(bulkActs({ status: 'FAILED', source: { writeBack: { table: 't' } } }, 'EDITOR', false), []);
});
