import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onAddress } from './find-box';

test('the words the box wrote itself come back without touching what was typed since', () => {
  assert.deepEqual(onAddress('inc', ['inc']), { show: null, written: [] });
  assert.deepEqual(onAddress('inc', ['inc', 'income']), { show: null, written: ['income'] });
});
test('a later write that comes back first settles the ones before it', () => {
  assert.deepEqual(onAddress('income', ['inc', 'income']), { show: null, written: [] });
});
test('Back, Forward and links fill or empty the box', () => {
  assert.deepEqual(onAddress('', []), { show: '', written: [] });
  assert.deepEqual(onAddress('age', ['income']), { show: 'age', written: [] });
});
