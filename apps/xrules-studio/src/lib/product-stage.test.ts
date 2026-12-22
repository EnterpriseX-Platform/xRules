// npx tsx --test src/lib/product-stage.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveNote, listStage, stageOf, startStep } from './product-stage';

test('four stages, the one the product stands at, and the step each leads to', () => {
  assert.deepEqual(['draft', 'testing', 'review', 'approved', 'released', 'live'].map(k => stageOf(k)), ['Draft', 'Test', 'Approval', 'Live', 'Live', 'Live']);
});
test('what callers get is said in words that hold: at once, from a release, or not yet', () => {
  const j = (key: string, by: string, o: any = {}) => ({ state: { key, label: '', live: o.live ?? true, environment: null, liveIn: null, waitingOn: null }, served: { by, release: by === 'release' ? { id: 'r', name: 'R1' } : null, environment: 'PROD' } }) as any;
  assert.equal(liveNote(j('live', 'approval')), 'Callers get each approval at once'); assert.equal(liveNote(j('live', 'release')), 'Release R1 in PROD');
  assert.equal(liveNote(j('approved', 'release')), 'Callers in PROD get release R1, made before the last approval'); assert.equal(liveNote(j('approved', 'release', { live: false })), 'Not in release R1, which is live in PROD');
  assert.equal(liveNote(j('draft', 'approval')), 'Callers get the last approved version'); assert.equal(liveNote(j('testing', 'release')), 'Callers in PROD get release R1');
  assert.equal(liveNote(j('draft', 'approval', { live: false })), ''); assert.equal(liveNote({ state: { key: 'live' } } as any), '');   // an older server
});
test('a product opens where the person of that team works', () => {
  const may = (...xs: string[]) => (area: string, act: string) => xs.includes(`${area}:${act}`);
  assert.equal(startStep(may('products:edit', 'products:approve', 'release:release')), 'rules'); assert.equal(startStep(may('products:approve', 'release:approve')), 'approval');
  assert.equal(startStep(may('products:validate')), 'cases'); assert.equal(startStep(may('models:validate')), 'cases'); assert.equal(startStep(may('release:release')), 'golive'); assert.equal(startStep(may()), 'rules');
});
test('the list says the state of the product page, and without it no more than it knows', () => {
  assert.deepEqual(listStage({ inReview: 0, live: 2, decisions: 2 }, { state: { key: 'live', label: 'Live in PROD', live: true } }), { tone: 'pass', words: 'Live in PROD' });
  assert.deepEqual(listStage({ inReview: 0, live: 2, decisions: 2 }, { state: { key: 'draft', label: 'Draft', live: true } }), { tone: 'draft', words: 'Draft, an earlier version is live' });
  assert.deepEqual(listStage({ inReview: 0, live: 1, decisions: 2 }), { tone: 'draft', words: 'Draft' }); assert.deepEqual(listStage({ inReview: 0, live: 2, decisions: 2 }), { tone: 'pass', words: 'Approved' }); assert.equal(listStage({ inReview: 1, live: 1, decisions: 2 }).words, 'In review');
});
