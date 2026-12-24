// npx tsx --test src/lib/segments.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conditionWords, draftOf, rulesOf, sampleSaid, withOp, type SegRule } from './segments';

const rules: SegRule[] = [{ field: 'age', op: 'gte', value: 20 }, { field: 'tier', op: 'in', value: ['Gold', 'Black, metal'] }, { field: 'opened', op: 'between', value: ['2026-01-01', '2026-02-01'] }, { field: 'existing', op: 'eq', value: true }, { field: 'phone', op: 'empty' }];
test('a condition reads as a sentence', () => {
  assert.equal(conditionWords(rules, f => (f === 'age' ? 'Age of applicant' : f)), 'Age of applicant at least 20 and tier is one of Gold, Black, metal and opened from 2026-01-01 up to 2026-02-01 and existing is yes and phone is blank');
  assert.equal(conditionWords([{ field: 'x', op: 'notin', value: [1, 2, 3, 4, 5, 6, 7000] }]), 'x is none of 1, 2, 3, 4, 5 and 2 more'); assert.equal(conditionWords([{ field: 'amount', op: 'gt', value: 150000 }]), 'amount more than 150,000'); assert.equal(conditionWords([]), '');
});
test('what is not touched goes back as it was, also a value with a comma and one that is a yes', () => {
  const drafts = rules.map(draftOf); assert.deepEqual(rulesOf(drafts, rules), rules); assert.equal(drafts[1].a, 'Gold\nBlack, metal'); assert.deepEqual([drafts[2].a, drafts[2].b], ['2026-01-01', '2026-02-01']);
  assert.deepEqual(rulesOf([{ ...drafts[0], a: ' 25 ' }, { ...drafts[1], a: 'Gold\n\n Silver ' }], rules), [{ field: 'age', op: 'gte', value: '25' }, { field: 'tier', op: 'in', value: ['Gold', 'Silver'] }]);
});
test('nothing is sent while something is missing', () => {
  for (const d of [draftOf(), { field: 'a', op: 'eq', a: ' ', b: '' }, { field: '', op: 'filled', a: '', b: '' }, { field: 'a', op: 'between', a: '1', b: '' }, { field: 'a', op: 'in', a: '\n', b: '' }]) assert.equal(rulesOf([d]), null, JSON.stringify(d));
  assert.equal(rulesOf([]), null); assert.deepEqual(rulesOf([{ field: ' a ', op: 'filled', a: 'left over', b: '' }]), [{ field: 'a', op: 'filled' }]);
});
test('a list that becomes one value keeps no line break, and a list put aside comes back', () => {
  const list = { field: 'tier', op: 'in', a: '\nGold\nBlack', b: '' }; for (const op of ['eq', 'gt', 'between']) assert.equal(withOp(list, op).a, 'Gold', op);
  assert.equal(withOp(withOp(list, 'empty'), 'eq').a, 'Gold'); assert.equal(withOp(withOp(list, 'empty'), 'notin').a, list.a); assert.deepEqual(withOp({ field: 'a', op: 'eq', a: '5', b: '' }, 'in'), { field: 'a', op: 'in', a: '5', b: '' });
});
test('a sample says how many rows it took', () => {
  assert.equal(sampleSaid({ name: 'Young', rows: 1200, found: 1200, more: false }), 'Saved Young with 1,200 rows'); assert.equal(sampleSaid({ name: 'Young', rows: 100, found: 3000, more: false }), 'Saved Young with 100 rows of 3,000'); assert.equal(sampleSaid({ name: 'Young', rows: 100, found: 300, more: true }), 'Saved Young with 100 rows of more than 100');
});
