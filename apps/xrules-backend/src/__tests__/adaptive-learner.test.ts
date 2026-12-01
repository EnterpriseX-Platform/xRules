// npx tsx --test src/__tests__/adaptive-learner.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auc, binAuc, binOf, emptyState, learn, score, predictorReport, positiveOf, type Predictor } from '../platform/adaptive-learner.js';

const P: Predictor[] = [{ name: 'utilisation', type: 'numeric', cuts: [0.3, 0.7] }, { name: 'segment' }, { name: 'noise', type: 'numeric', cuts: [50] }];

test('bins: numeric ranges, symbols, missing', () => {
  assert.equal(binOf(P[0], { utilisation: 0.1 }), '<0.3');
  assert.equal(binOf(P[0], { utilisation: 0.5 }), '0.3–0.7');
  assert.equal(binOf(P[0], { utilisation: 0.9 }), '≥0.7');
  assert.equal(binOf(P[1], { segment: 'Gold' }), 'Gold');
  assert.equal(binOf(P[1], {}), 'Missing');
  assert.equal(binOf({ name: 'age', path: 'Application.AgeInYear', cuts: [30] }, { 'Application.AgeInYear': 35 }), '≥30');
  assert.equal(binOf({ name: 'age', path: 'Application.AgeInYear', cuts: [30] }, { Application: { AgeInYear: 20 } }), '<30');
});

test('auc of pairs and of bins', () => {
  assert.equal(auc([[0.9, 1], [0.8, 1], [0.2, 0], [0.1, 0]]), 1);
  assert.equal(auc([[0.5, 1], [0.5, 0]]), 0.5);
  assert.equal(auc([[0.5, 1]]), null);
  assert.equal(binAuc({ a: { pos: 10, neg: 0 }, b: { pos: 0, neg: 10 } }), 1);
});

test('learns online: the informative predictor becomes active, propensity separates, AUC rises', () => {
  let s = emptyState(); let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 2000; i++) {
    const u = rnd(); const x = { utilisation: u, segment: rnd() < 0.5 ? 'Gold' : 'Classic', noise: rnd() * 100 };
    s = learn(s, P, x, rnd() < (u > 0.7 ? 0.35 : 0.05));
  }
  const hi = score(s, P, { utilisation: 0.9, segment: 'Gold', noise: 10 }).propensity;
  const lo = score(s, P, { utilisation: 0.1, segment: 'Gold', noise: 10 }).propensity;
  assert.ok(hi > 0.25 && lo < 0.1, `hi ${hi} lo ${lo}`);
  const rep = predictorReport(s, P);
  assert.equal(rep[0].name, 'utilisation'); assert.ok(rep[0].active);
  assert.ok(!rep.find(r => r.name === 'noise')!.active);
  assert.ok((s.curve.at(-1)!.auc ?? 0) > 0.65);
});

test('outcome words', () => {
  assert.equal(positiveOf('Accepted'), true); assert.equal(positiveOf('good'), true);
  assert.equal(positiveOf('rejected'), false); assert.equal(positiveOf('bad'), false); assert.equal(positiveOf('maybe'), null);
});
