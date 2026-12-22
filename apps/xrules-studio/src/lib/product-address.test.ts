// npx tsx --test src/lib/product-address.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { againstOf, patchQuery, stepOf, testAddress, testPatch } from './product-address';

const at = (q: string) => testAddress(new URLSearchParams(q));

test('old ?step= and ?view= values open the same place', () => {
  for (const [asked, step] of [['outcomes', 'reasons'], ['outcomes-reasons', 'reasons'], ['test', 'cases'], ['tests', 'cases'], ['Cases', 'cases'], ['approvals', 'approval'], ['go-live', 'golive'], ['live', 'golive'], ['release', 'golive'], ['data', 'data'], ['steps', 'steps']])
    assert.equal(stepOf(asked, null, true), step, asked);
  assert.equal(stepOf('', 'approval', true), 'approval');
});
test('without a step: the rules, or the first set-up step of a new product', () => {
  assert.equal(stepOf(null, null, true), 'rules'); assert.equal(stepOf(null, null, false), 'data'); assert.equal(stepOf('nonsense', 'map', true), 'rules');
  assert.equal(stepOf(null, null, true, 'approval'), 'approval'); assert.equal(stepOf('rules', null, true, 'approval'), 'rules'); assert.equal(stepOf(null, null, false, 'approval'), 'data');
  assert.equal(stepOf('details', null, true), 'details'); assert.equal(stepOf('details', null, false), 'steps');
});
test('a patch keeps what it does not name', () => {
  assert.equal(patchQuery('step=cases&failing=1', { case: 'c1' }), 'step=cases&failing=1&case=c1');
  assert.equal(patchQuery('step=cases&failing=1&case=c1', { case: null, failing: '' }), 'step=cases');
});
test('the open case and the filter are read back', () => {
  const a = at('step=cases&case=c9&failing=1');
  assert.equal(a.caseId, 'c9'); assert.equal(a.failing, true); assert.equal(a.compare, '');
  assert.equal(at('failing=0').failing, false);
});
test('What if opens the comparison with the baseline', () => {
  assert.equal(at('step=cases&compare=baseline').compare, 'baseline'); assert.equal(at('step=compare').compare, 'baseline'); assert.equal(at('step=what-if').compare, 'baseline');
  assert.equal(at('step=cases').compare, '');
});
test('compare=live runs one rule against what is live', () => {
  const a = at('compare=live');
  assert.equal(a.compare, 'rule'); assert.equal(a.runNow, true); assert.equal(againstOf(a, 4), 4); assert.equal(againstOf(a, undefined), '');
});
test('the version compared with is never the one that runs', () => {
  assert.equal(againstOf(at('compare=rule&now=4&with=4'), 4), ''); assert.equal(againstOf(at('compare=rule&now=4'), 4), '');
  assert.equal(againstOf(at('compare=rule&with=none'), 4), ''); assert.equal(againstOf(at('compare=rule&now=3&with=draft'), 4), 'draft');
  assert.equal(at('data=bad').data, 'saved'); assert.equal(at('data=vary').data, 'vary'); assert.equal(at('now=x').now, 'draft');
});
test('closing Compare that was opened by its ?step= word stays closed', () => {
  assert.equal(at(testPatch('step=compare', { compare: null })).compare, ''); assert.equal(testPatch('step=compare', { case: 'c1' }), 'step=cases&compare=baseline&case=c1');
  assert.equal(testPatch('step=cases&failing=1', { case: 'c1' }), 'step=cases&failing=1&case=c1'); assert.equal(testPatch('', { compare: 'rule' }), 'compare=rule');
});
