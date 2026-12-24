// npx tsx --test src/__tests__/review-load.test.ts
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { db, reset } from './fakes.js';
import { byDay, dayIn, dayStart, isReview, reviewOf, reviewSetting } from '../platform/review-load.js';

process.env.DISPLAY_TZ = 'Asia/Bangkok';
beforeEach(reset);

test('the usual words count until outcomes are chosen, then only those', () => {
  assert.ok(isReview('Refer', []) && isReview(' manual review ', []) && !isReview('Approve', []) && !isReview('', []));
  assert.ok(isReview('call customer', ['Call Customer']) && !isReview('Refer', ['Call Customer']));
});
test('a share becomes cases a day and what is too much; nothing is made up without decisions, a usual day or a capacity', () => {
  const set = { outcomes: [], capacity: 120, perDay: 1000 };
  assert.deepEqual(reviewOf({ Approve: 85, Refer: 15 }, 100, set), { cases: 15, share: 0.15, perDay: 150, over: 30 }); assert.equal(reviewOf({ Refer: 1 }, 100, set).over, 0);
  assert.deepEqual(reviewOf({ Refer: 15 }, 100, { ...set, capacity: null }), { cases: 15, share: 0.15, perDay: 150, over: null });
  assert.deepEqual(reviewOf({ Refer: 15 }, 100, { ...set, perDay: null }), { cases: 15, share: 0.15, perDay: null, over: null }); assert.deepEqual(reviewOf(undefined, 0, set), { cases: 0, share: null, perDay: null, over: null });
});
test('a day is a day on the clock of the organization', () => {
  assert.equal(dayIn(new Date('2026-01-31T17:00:00Z')), '2026-02-01'); assert.equal(dayStart(new Date('2026-01-31T17:20:00Z')).toISOString(), '2026-01-31T17:00:00.000Z'); assert.equal(dayStart(new Date('2026-01-31T16:59:00Z')).toISOString(), '2026-01-30T17:00:00.000Z');
  assert.deepEqual(byDay([{ hour: '2026-01-31T17:00:00Z', n: 5, outcomes: { Refer: 2 } }, { hour: '2026-01-31T16:00:00Z', n: 3, outcomes: { Refer: 1 } }, { hour: '2026-01-31T18:00:00Z', n: 1, outcomes: null }], []), [{ day: '2026-01-31', n: 3, cases: 1 }, { day: '2026-02-01', n: 6, cases: 2 }]);
});
test('a run keeps the setting and the usual day: today and days without a decision do not count', async () => {
  const now = new Date('2026-01-31T10:00:00Z'); const hour = (at: string, n: number, topicId = 't1') => db('decisionRollup').push({ topicId, hour: new Date(at), n });
  assert.deepEqual(await reviewSetting('t1', now), { outcomes: [], capacity: null, perDay: null });
  hour('2026-01-31T09:00:00Z', 900); hour('2026-01-30T09:00:00Z', 60); hour('2026-01-30T10:00:00Z', 40); hour('2026-01-20T09:00:00Z', 200); hour('2026-01-10T09:00:00Z', 0); hour('2025-12-01T09:00:00Z', 5000); hour('2026-01-30T09:00:00Z', 7000, 't2');
  db('decisionMonitorProfile').push({ topicId: 't1', reviewOutcomes: ['Refer'], reviewCapacity: 20 }); assert.deepEqual(await reviewSetting('t1', now), { outcomes: ['Refer'], capacity: 20, perDay: 150 });
});
