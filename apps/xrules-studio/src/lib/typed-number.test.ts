// npx tsx --test src/lib/typed-number.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { typedNumber } from './typed-number';

test('a number is sent as one, and what is no number is never sent as nothing', () => {
  assert.deepEqual(['90', ' 7 ', '0', '1.5'].map(typedNumber), [90, 7, 0, 1.5]);
  for (const text of ['90 days', '1e999', 'never']) assert.equal(JSON.stringify({ days: typedNumber(` ${text} `) }), JSON.stringify({ days: text }));
});
