// npx tsx --test src/__tests__/ranking.test.ts
// KS, AUC and Gini, worked out in one place for the check before going live and for runs over past rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { goodBad, ksAuc } from '../platform/ranking.js';

/** The same by going over every pair of a good and a bad case. */
const slow = (scores: number[], bad: boolean[]) => {
  const at = [...new Set(scores)], nb = bad.filter(Boolean).length, ng = bad.length - nb; let wins = 0;
  scores.forEach((s, i) => { if (bad[i]) scores.forEach((t, j) => { if (!bad[j]) wins += t > s ? 1 : t === s ? 0.5 : 0; }); });
  const upTo = (x: number, b: boolean) => scores.filter((s, i) => s <= x && bad[i] === b).length; return { ks: Math.max(...at.map(x => Math.abs(upTo(x, true) / nb - upTo(x, false) / ng))), auc: wins / (nb * ng) };
};
test('the quick way gives what going over every pair gives, also where scores are the same', () => {
  let seed = 7; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 40; k++) {
    const n = 5 + Math.floor(random() * 60), few = 1 + Math.floor(random() * 12); const scores = Array.from({ length: n }, () => Math.floor(random() * few)), bad = scores.map(s => random() < 0.5 - s / (few * 4)); bad[0] = true; bad[1] = false;
    const a = ksAuc(scores, bad), b = slow(scores, bad); assert.ok(Math.abs(a.ks! - b.ks) < 1e-12 && Math.abs(a.auc! - b.auc) < 1e-12, JSON.stringify({ scores, bad, a, b }));
  }
});
test('with good or bad cases only there is no value, and nothing hangs on a score that is no number', () => {
  assert.deepEqual(ksAuc([1, 2, 3], [true, true, true]), { ks: null, auc: null }); assert.deepEqual(ksAuc([], []), { ks: null, auc: null }); assert.deepEqual(ksAuc([1, 2], [false, false]), { ks: null, auc: null });
  assert.equal(typeof ksAuc([NaN, 2, NaN], [true, false, false]).auc, 'number');
  assert.deepEqual(ksAuc([1, 1], [true, false]), { ks: 0, auc: 0.5 }, 'one score for all tells nothing apart');
});
test('Gini has a sign, and the bad rate of the approved is counted among the cases that are known', () => {
  const rows = [{ score: 700, bad: false, approved: true }, { score: 650, bad: false, approved: true }, { score: 500, bad: true, approved: false }, { score: null, bad: true, approved: true }];
  assert.deepEqual(goodBad(rows), { known: 4, bads: 2, badRate: 0.5, approved: 3, badApproved: 1, badRateApproved: 1 / 3, scored: 3, ks: 1, auc: 1, gini: 1 });
  assert.equal(goodBad(rows.map(r => ({ ...r, score: r.score && -r.score }))).gini, -1, 'a higher score is the worse one');
  assert.deepEqual(goodBad([{ score: 1, bad: false, approved: null }]), { known: 1, bads: 0, badRate: 0, approved: 0, badApproved: 0, badRateApproved: null, scored: 1, ks: null, auc: null, gini: null });
  assert.equal(goodBad([]).badRate, null);
});
