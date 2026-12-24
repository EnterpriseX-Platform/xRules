// npx tsx --test src/lib/run-stats.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pointsText, statsText } from './run-stats';

test('what a run says about who turned bad, without what is not known', () => {
  const s = { known: 1240, badRate: 0.05, badRateApproved: 0.031, ks: 0.42, gini: 0.55, expected: 0.028, gap: 0.003 };
  assert.equal(statsText(s), 'KS 0.42 · Gini 0.55 · Bad rate of approved 3.1% · Expected 2.8%, gap +0.3 points · 1,240 known outcomes');
  assert.equal(statsText({ ...s, ks: null, gini: null, expected: null, gap: null }), 'Bad rate of approved 3.1% · 1,240 known outcomes');
  assert.deepEqual([0.003, -0.01, -0.0001, 0].map(pointsText), ['+0.3 points', '-1.0 points', '0.0 points', '0.0 points']);
});
