// npx tsx --test src/lib/pairing.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapOf, rowsOf, samePairs, type FieldMap } from './pairing';

const words = [{ term: 'Age', path: 'age', type: 'number' }, { term: 'Limit', path: 'limit', type: 'money' }, { term: 'Type', path: 'type', type: 'text' }];
const map: FieldMap = { inputs: [{ from: 'type', to: 'App.Type', values: { new: 'N' } }, { from: 'other', to: 'App.Other' }], outputs: [{ to: 'reasons', from: 'Out.Codes' }, { to: 'limit', from: 'Out.Limit' }], stopWhen: { path: 'x', in: ['y'] } };

test('the rows: what is suggested first, then the words without a pair; a choice becomes the field map', () => {
  const rows = rowsOf(words, [{ word: 'limit', legacy: 'Out.Limit', score: 1 }]); assert.deepEqual(rows.map(r => [r.word, r.legacy, r.as, r.suggested]), [['limit', 'Out.Limit', 'in', true], ['age', '', 'in', false], ['type', '', 'in', false]]);
  assert.deepEqual(mapOf([{ ...rows[0], as: 'out' }, { ...rows[1], legacy: 'App.Age' }, rows[2]]), { inputs: [{ from: 'age', to: 'App.Age' }], outputs: [{ to: 'limit', from: 'Out.Limit' }] }); assert.equal(mapOf(rows.slice(1)), null);
});
test('a dropped map keeps what stands beside the names, and what is no word of the project', () => {
  const rows = rowsOf(words, [{ word: 'age', legacy: 'App.Other', score: 1 }], map); assert.deepEqual(rows.map(r => [r.word, r.legacy, r.as]), [['type', 'App.Type', 'in'], ['limit', 'Out.Limit', 'out'], ['age', '', 'in']], 'a name the map uses is not suggested again');
  const same = mapOf(rows, map)!; assert.equal(samePairs(same, map), true); assert.deepEqual(same.inputs![0].values, { new: 'N' }); assert.deepEqual(same.stopWhen, map.stopWhen);
  const other = mapOf(rows.map(r => (r.word === 'type' ? { ...r, legacy: 'App.Kind' } : r)), map)!; assert.deepEqual(other.inputs, [{ from: 'type', to: 'App.Kind' }, { from: 'other', to: 'App.Other' }], 'values of another name are not taken along'); assert.equal(samePairs(other, map), false);
  assert.deepEqual(mapOf(rows.map(r => ({ ...r, legacy: '' })), map)!.outputs, [{ to: 'reasons', from: 'Out.Codes' }]); assert.equal(samePairs(null, undefined), true); assert.equal(samePairs({ inputs: 5 as any }, { outputs: [] }), true);
});
test('a word that is sent and given has a row for each', () => {
  const both = { inputs: [{ from: 'limit', to: 'App.Asked' }], outputs: [{ to: 'limit', from: 'Out.Limit' }] }; const rows = rowsOf(words, [], both); assert.deepEqual(rows.filter(r => r.word === 'limit').map(r => [r.key, r.as]), [['in:0', 'in'], ['out:0', 'out']]); assert.deepEqual(mapOf(rows, both), both);
});
