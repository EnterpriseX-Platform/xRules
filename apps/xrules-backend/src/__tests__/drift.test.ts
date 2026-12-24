// npx tsx --test src/__tests__/drift.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreOf, inputOf, psi, cutFrom, binOf, binLabels, answer, flatten, addDecision, emptyRollup, emptyCuts, ANY_LIMIT, COUNT_MAPS, mergeRollup, isBad, pickKeyFields, verdict, isIdentifier, carryRates, outcomeWord, outcomeLines } from '../platform/drift.js';

test('PSI is 0 for the same shape and grows with a shift', () => {
  assert.equal(psi({ a: 50, b: 50 }, { a: 500, b: 500 }), 0);
  const small = psi({ a: 55, b: 45 }, { a: 50, b: 50 })!;
  const big = psi({ a: 90, b: 10 }, { a: 50, b: 50 })!;
  assert.ok(small < 0.1 && big > 0.25, `${small} ${big}`);
  // textbook value: (0.9-0.5)ln(0.9/0.5) + (0.1-0.5)ln(0.1/0.5)
  assert.ok(Math.abs(big - (0.4 * Math.log(1.8) + -0.4 * Math.log(0.2))) < 1e-3);
  assert.equal(psi({}, { a: 1 }), null);
  assert.equal(verdict(0.3, true), 'Few decisions'); assert.equal(verdict(null, true), 'No data');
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

test('a broken limit is counted by its id, and a decision that broke two of them is one decision', () => {
  const p = { scoreField: null, limitField: null, approveOutcomes: ['Approve'], keyFields: [], cuts: {} }; const r = emptyRollup();
  addDecision(r, p, {}, { outcome: 'Approve' }, false, ['a', 'b']); addDecision(r, p, {}, { outcome: 'Approve' }, false, ['a']); addDecision(r, p, {}, { outcome: 'Approve' }, false); addDecision(r, p, {}, null, true, ['a']);
  assert.deepEqual(r.limits, { a: 2, b: 1, [ANY_LIMIT]: 2 });
});

test('every map of a rollup is added, at any depth; nothing is shared with what was added', () => {
  const part: any = { n: 1, limitSum: '2.5', updatedAt: new Date(), ...Object.fromEntries(COUNT_MAPS.map(k => [k, { x: 1 }])), fields: { age: { 0: 1 } }, segments: { s: { n: 1, approved: 1 } } };
  const m = mergeRollup(mergeRollup(emptyRollup(), part), part);
  assert.deepEqual(m, { n: 2, errors: 0, approved: 0, limitSum: 5, limitN: 0, outcomes: { x: 2 }, reasons: { x: 2 }, score: { x: 2 }, fields: { age: { 0: 2 } }, limits: { x: 2 }, segments: { s: { n: 2, approved: 2 } } });
  assert.deepEqual([part.outcomes, part.fields, part.segments], [{ x: 1 }, { age: { 0: 1 } }, { s: { n: 1, approved: 1 } }]);
  // figures kept before a map was there
  assert.deepEqual(mergeRollup(emptyRollup(), { n: 3, score: { 1: 3 } }), { ...emptyRollup(), n: 3, score: { 1: 3 } });
  assert.deepEqual(emptyCuts(), { score: {}, fields: {} });
});

test('outcome words and key fields', () => {
  assert.ok(isBad('Default') && isBad('bad') && isBad('DPD90+') && !isBad('Good') && !isBad('repaid') && isBad('x', true));
  const k = pickKeyFields([{ id: 'a1', 'A.age': 30, 'A.nat': 'Thai' }, { id: 'a2', 'A.age': 40, 'A.nat': 'Lao' }, { id: 'a3', 'A.age': 50, 'A.nat': 'Thai' }, { id: 'a4', 'A.age': 60, 'A.nat': 'Thai' }]);
  assert.deepEqual(k, ['A.age', 'A.nat']);
});

test('what names one case is not watched: by its name, or because every text is another one', () => {
  for (const k of ['application_id', 'loan.contract_no', 'account_number', 'branch_ref', 'customerId', 'contractNo', 'id', 'A.requestId']) assert.ok(isIdentifier(k), k);
  for (const k of ['age', 'grid', 'paid', 'casino', 'number_of_cars', 'credit_score', 'worst_dpd_12m']) assert.ok(!isIdentifier(k), k);
  const rows = Array.from({ length: 8 }, (_, i) => ({ application_id: `UL-${i}`, account_no: 1000 + i, plate: `AB ${i}`, income: 1000 * i, kind: i % 2 ? 'new' : 'old' }));
  assert.deepEqual(pickKeyFields(rows), ['income', 'kind']);
});

test('expected rates go along to new bands, and a band with a part nobody gave a rate for has none', () => {
  const from = { kind: 'num' as const, edges: [10, 20] }, to = { kind: 'num' as const, edges: [15] };
  assert.deepEqual(carryRates([5, 12, 17, 25], from, to, { 0: 0.3, 1: 0.1, 2: 0.02 }), { 0: 0.2, 1: 0.06 });
  assert.deepEqual(carryRates([5, 12, 17, 25, null], from, to, { 0: 0.3, 1: 0.1 }), { 0: 0.2 });
});

test('a list of outcomes: the columns by their names, and what nobody knows as good or bad is said', () => {
  assert.deepEqual(['Default', 'paid off', 'non-default', '90 DPD', ''].map(outcomeWord), [true, false, false, null, null]);
  const lines = outcomeLines([[], ['Decision number', 'Outcome', 'Bad', 'Outcome date'], ['d1', 'Good', null, { date: '2026-11-30' }], [], ['d2', '90 DPD', 'Y'], ['d3', '90 DPD'], [null, 'good'], ['d4'], [77, null, 'no']]);
  assert.deepEqual(lines.map(l => [l.row, l.key, l.outcome, l.bad, l.date, l.why]), [[3, 'd1', 'Good', false, '2026-11-30', undefined], [5, 'd2', '90 DPD', true, undefined, undefined],
    [6, 'd3', '90 DPD', false, undefined, '"90 DPD" is not known as good or bad'], [7, '', 'good', false, undefined, 'No decision is named'], [8, 'd4', 'good', false, undefined, 'No outcome'], [9, '77', 'good', false, undefined, undefined]]);
  assert.equal(outcomeLines([['Application ID', 'Status'], ['UL-1', 'bad']], 'loan.application_id')[0].key, 'UL-1');
  assert.throws(() => outcomeLines([['Name', 'Outcome'], ['x', 'good']], 'application_id'), /no column "application_id"/); assert.throws(() => outcomeLines([['Decision ID'], ['x']]), /no column "Outcome" or "Bad"/); assert.throws(() => outcomeLines([[], [null]]), /empty/);
});

test('score: the word the decision answers, else the field the caller sent', () => {
  const sent = { params: {}, query: {}, body: { credit_score: 640 } };
  assert.equal(scoreOf('credit_score', sent, { outcome: 'Approve', outputs: {} }), 640);
  assert.equal(scoreOf('credit_score', sent, { outcome: 'Approve', outputs: { credit_score: 700 } }), 700);
  const r = emptyRollup();
  addDecision(r, { scoreField: 'credit_score', limitField: null, approveOutcomes: ['Approve'], keyFields: [], cuts: { __score: { kind: 'num', edges: [600, 700] } as any } }, sent, { outcome: 'Approve' }, false);
  assert.deepEqual(Object.values(r.score), [1]); assert.equal(binOf({ kind: 'num', edges: [600, 700] } as any, 640), Object.keys(r.score)[0]);
});
