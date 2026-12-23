// npx tsx --test src/lib/work-order.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doWord, inOrder, waited, whyOf } from './work-order';

test('approvals come before data asked for, failing cases and releases; the oldest first within each', () => {
  const r = (key: string, type: string, since?: string) => ({ key, type, since });
  const rows = inOrder([r('rel', 'Release', '2026-01-01'), r('shared', 'Shared rule'), r('case', 'Fix cases', '2026-02-01'), r('new', 'Approve', '2026-03-02'), r('old', 'Sign off', '2026-03-01'), r('data', 'Data', '2026-04-01'), r('undated', 'Approve')]);
  assert.deepEqual(rows.map(x => x.key), ['old', 'new', 'undated', 'data', 'case', 'rel', 'shared']);
});
test('the button is named after what it opens, and the row says why it waits', () => {
  assert.deepEqual(['Approve', 'Sign off', 'Fix cases', 'Release', 'Promote'].map(doWord), ['Review', 'Review', 'Fix cases', 'Release', 'Promote']);
  assert.equal(whyOf({ type: 'Approve', from: 'ann@x.test' }), 'Approval asked by ann@x.test'); assert.equal(whyOf({ type: 'Approve' }), 'Waits for your approval');
  assert.equal(whyOf({ type: 'Release', sub: 'Gold', from: 'bo@x.test' }), 'Gold · Approved by bo@x.test'); assert.equal(whyOf({ type: 'Promote', sub: 'live in QA' }), 'Live in QA');
});
test('waiting is counted in calendar days', () => {
  const now = new Date(2026, 11, 23, 9);
  assert.equal(waited(new Date(2026, 11, 23, 1).toISOString(), now), 'since today'); assert.equal(waited(new Date(2026, 11, 22, 23).toISOString(), now), '1 day');
  assert.equal(waited(new Date(2026, 11, 3).toISOString(), now), '20 days'); assert.equal(waited(undefined, now), ''); assert.equal(waited('nonsense', now), '');
});
