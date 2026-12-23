// npx tsx --test src/lib/job-state.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobState, jobTook, jobWhy, jobsInOrder } from './job-state';

test('every state a job can have reads as a plain word', () => {
  assert.deepEqual(['WAITING', 'RUNNING', 'COMPLETED', 'ERROR', 'CANCELLING', 'CANCELLED'].map(s => jobState(s).word), ['Waiting', 'Running', 'Done', 'Failed', 'Stopping', 'Stopped']);
  assert.equal(jobState('PAUSED_BY_HAND').word, 'Paused by hand'); assert.equal(jobState(undefined).word, 'Unknown');
});
test('only a job that has not ended can be stopped', () => {
  assert.deepEqual(['WAITING', 'RUNNING', 'COMPLETED', 'ERROR', 'CANCELLING', 'CANCELLED'].filter(s => jobState(s).open), ['WAITING', 'RUNNING']);
});
test('how long it took is said in seconds, minutes or hours', () => {
  const at = '2026-01-01T00:00:00Z'; const after = (s: number) => new Date(+new Date(at) + s * 1000).toISOString();
  assert.equal(jobTook(at, after(0.4)), 'under 1 s'); assert.equal(jobTook(at, after(42)), '42 s'); assert.equal(jobTook(at, after(125)), '2 min 5 s'); assert.equal(jobTook(at, after(7260)), '2 h 1 min');
  assert.equal(jobTook(null, null), ''); assert.equal(jobTook(at, null, +new Date(after(5))), '5 s');
});
test('a job says why it did not finish, never with a code', () => {
  assert.equal(jobWhy({ state: 'ERROR', statusCode: 'JOB_ERROR', error: 'No answer from the ledger' }), 'No answer from the ledger');
  assert.equal(jobWhy({ state: 'ERROR', statusCode: 'JOB_TIMEOUT', error: null }), 'It took longer than the time allowed');
  assert.equal(jobWhy({ state: 'ERROR', error: { message: 'Refused' } }), 'Refused'); assert.equal(jobWhy({ state: 'ERROR' }), 'The flow stopped without saying why');
  assert.equal(jobWhy({ state: 'CANCELLED', statusCode: 'JOB_USER_CANCELED' }), 'Stopped by a person'); assert.equal(jobWhy({ state: 'COMPLETED', error: 'old' }), '');
});
test('failed jobs come first, then open ones, each as they came', () => {
  assert.deepEqual(jobsInOrder([{ id: 1, state: 'COMPLETED' }, { id: 2, state: 'RUNNING' }, { id: 3, state: 'ERROR' }, { id: 4, state: 'WAITING' }, { id: 5, state: 'ERROR' }]).map(j => j.id), [3, 5, 2, 4, 1]);
});
