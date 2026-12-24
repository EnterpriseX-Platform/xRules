// npx tsx --test src/components/api/BodyChoice.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { takesBoth, withChoice } from './BodyChoice';

test('the choice is one word in the request schema, and leaves the rest as it is', () => {
  const s = { type: 'object', properties: {} }; const both = withChoice(s, true);
  assert.deepEqual(both, { ...s, 'x-body': 'flat-or-nested' }); assert.equal(takesBoth(both), true); assert.deepEqual(withChoice(both, false), s); assert.deepEqual(s, { type: 'object', properties: {} });
  assert.equal(takesBoth(undefined), false); assert.deepEqual(withChoice(undefined, false), {});
});
