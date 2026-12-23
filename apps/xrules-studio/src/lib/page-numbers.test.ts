import test from 'node:test';
import assert from 'node:assert/strict';
import { pageNumbers } from './page-numbers';

test('every page while they fit, then the first, the last and those around the open one', () => {
  assert.deepEqual(pageNumbers(1, 1), [1]);
  assert.deepEqual(pageNumbers(3, 7), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(pageNumbers(1, 21), [1, 2, 3, 4, 5, null, 21]);
  assert.deepEqual(pageNumbers(10, 21), [1, null, 9, 10, 11, null, 21]);
  assert.deepEqual(pageNumbers(21, 21), [1, null, 17, 18, 19, 20, 21]);
});
test('the open page is always there, once, and the row never grows past nine places', () => {
  for (let pages = 1; pages <= 40; pages++) for (let p = 1; p <= pages; p++) {
    const xs = pageNumbers(p, pages);
    assert.equal(xs.filter(x => x === p).length, 1); assert.ok(xs.length <= 9);
  }
});
