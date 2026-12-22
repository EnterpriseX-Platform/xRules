// npx tsx --test src/__tests__/split-pin.test.ts
// A run pinned to a label that is not one of the split's arms goes on, and says so.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCalc } from '../services/execute.service.js';

const arms = [{ label: 'A', percent: 50, sets: { rate: 1 } }, { label: '1.50', percent: 50 }];
const calc = (input: any) => runCalc({ lines: [{ name: 'offer', table: { kind: 'split', key: 'id', arms } }, { name: 'side', expr: 'ASSIGN("test", id, "A", 50, "B", 50)' }] }, { id: 'c1', ...input });
const said = (input: any) => calc(input)._warnings;

test('a label that is an arm, or no pin: nothing to say', () => {
  assert.equal(said({}), undefined); assert.equal(said({ Split: { offer: 'A', test: 'B' } }), undefined); assert.equal(said({ 'Split.offer': '' }), undefined);
  assert.equal(said({ 'Split.offer': '1.50' }), undefined); assert.equal(calc({ 'Split.offer': '1.50' }).offer, '1.50');
});
test('another label: the run keeps it and names the split, the label and the arms', () => {
  const o = calc({ Split: { offer: 'Z', test: 'C' } });
  assert.equal(o.offer, 'Z'); assert.equal(o.side, 'C'); assert.deepEqual(Object.keys(o), ['offer', 'side']);
  assert.deepEqual(o._warnings, [
    { line: 1, word: 'offer', message: 'Split.offer is pinned to "Z", which is not one of its arms (A, 1.50)' },
    { line: 2, word: 'side', message: 'Split.test is pinned to "C", which is not one of its arms (A, B)' }]);
  assert.equal(o._errors, undefined);
});
