// npx tsx --test src/__tests__/drift.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreOf, inputOf, psi, cutFrom, binOf, binLabels, answer, flatten, addDecision, emptyRollup, mergeRollup, isBad, pickKeyFields, verdict } from '../platform/drift.js';

test('PSI is 0 for the same shape and grows with a shift', () => {
  assert.equal(psi({ a: 50, b: 50 }, { a: 500, b: 500 }), 0);
  const small = psi({ a: 55, b: 45 }, { a: 50, b: 50 })!;
  const big = psi({ a: 90, b: 10 }, { a: 50, b: 50 })!;
  assert.ok(small < 0.1 && big > 0.25, `${small} ${big}`);
  // textbook value: (0.9-0.5)ln(0.9/0.5) + (0.1-0.5)ln(0.1/0.5)
  assert.ok(Math.abs(big - (0.4 * Math.log(1.8) + -0.4 * Math.log(0.2))) < 1e-3);
  assert.equal(psi({}, { a: 1 }), null);
  assert.equal(verdict(0.05), 'Stable'); assert.equal(verdict(0.2), 'Watch'); assert.equal(verdict(0.3), 'Shifted');
});

test('numeric cut points are deciles, values fall in the right bin, labels in words', () => {
  const cut = cutFrom(Array.from({ length: 100 }, (_, i) => i))!;
  assert.equal(cut.kind, 'num');
  assert.equal(binOf(cut, -5), '0'); assert.equal(binOf(cut, 99), String((cut as any).edges.length));
  assert.equal(binOf(cut, null), 'missing'); assert.equal(binOf(cut, 'abc'), 'other'); assert.equal(binOf(cut, '50'), binOf(cut, 50));
  assert.equal(binLabels(cut).length, (cut as any).edges.length + 1);
  const cat = cutFrom(['Thai', 'Thai', 'Other', 'Thai'])!;
  assert.equal(cat.kind, 'cat'); assert.equal(binOf(cat, 'Thai'), 'Thai'); assert.equal(binOf(cat, 'Lao'), 'other');
});

test('reads the gateway envelope, an API response and a topic run alike', () => {
  const env = answer({ outcome: 'Approve', reasons: [{ code: 'M009' }], outputs: { final_score: 900 } });
  assert.equal(env.outcome, 'Approve'); assert.deepEqual(env.reasons, ['M009']); assert.equal(env.get('final_score'), 900);
  const api = answer({ __apiResponse: true, body: { outcome: 'Reject', reasons: ['R1'] } });
  assert.equal(api.outcome, 'Reject'); assert.deepEqual(api.reasons, ['R1']);
  assert.deepEqual(inputOf({ params: {}, query: {}, body: { A: 1 } }), { A: 1 }); assert.deepEqual(inputOf({ A: 1 }), { A: 1 });
  assert.deepEqual(flatten({ A: { b: 1, c: { d: 'x' } }, _t: 1, arr: [1] }), { 'A.b': 1, 'A.c.d': 'x' });
});

test('a rollup counts approvals, limits, reasons, score and field bins, and merges', () => {
  const p = { scoreField: 's', limitField: 'l', approveOutcomes: ['Approve'], keyFields: ['A.age'], cuts: { __score: { kind: 'num' as const, edges: [500] }, 'A.age': { kind: 'num' as const, edges: [30] } } };
  const r = emptyRollup();
  addDecision(r, p, { params: {}, query: {}, body: { A: { age: 25 } } }, { outcome: 'Approve', reasons: [], outputs: { s: 600, l: 1000 } }, false);
  addDecision(r, p, { 'A.age': 40 }, { outcome: 'Reject', reasons: ['X'], outputs: { s: 400, l: 0 } }, false);
  addDecision(r, p, {}, null, true);
  assert.deepEqual({ n: r.n, e: r.errors, a: r.approved, ls: r.limitSum, ln: r.limitN }, { n: 3, e: 1, a: 1, ls: 1000, ln: 2 });
  assert.deepEqual(r.score, { 1: 1, 0: 1 }); assert.deepEqual(r.fields['A.age'], { 0: 1, 1: 1 }); assert.deepEqual(r.reasons, { '(none)': 1, X: 1 });
  const m = mergeRollup(emptyRollup(), r); mergeRollup(m, r);
  assert.equal(m.n, 6); assert.equal(m.fields['A.age']['1'], 2);
});

test('outcome words and key fields', () => {
  assert.ok(isBad('Default') && isBad('bad') && isBad('DPD90+') && !isBad('Good') && !isBad('repaid') && isBad('x', true));
  const k = pickKeyFields([{ id: 'a1', 'A.age': 30, 'A.nat': 'Thai' }, { id: 'a2', 'A.age': 40, 'A.nat': 'Lao' }, { id: 'a3', 'A.age': 50, 'A.nat': 'Thai' }, { id: 'a4', 'A.age': 60, 'A.nat': 'Thai' }]);
  assert.deepEqual(k, ['A.age', 'A.nat']);
});

test('score: the word the decision answers, else the field the caller sent', () => {
  const sent = { params: {}, query: {}, body: { credit_score: 640 } };
  assert.equal(scoreOf('credit_score', sent, { outcome: 'Approve', outputs: {} }), 640);
  assert.equal(scoreOf('credit_score', sent, { outcome: 'Approve', outputs: { credit_score: 700 } }), 700);
  const r = emptyRollup();
  addDecision(r, { scoreField: 'credit_score', limitField: null, approveOutcomes: ['Approve'], keyFields: [], cuts: { __score: { kind: 'num', edges: [600, 700] } as any } }, sent, { outcome: 'Approve' }, false);
  assert.deepEqual(Object.values(r.score), [1]); assert.equal(binOf({ kind: 'num', edges: [600, 700] } as any, 640), Object.keys(r.score)[0]);
});
