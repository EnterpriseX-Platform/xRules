// npx tsx --test src/lib/focus-rules.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdTab, isField, openedByKey } from './focus-rules';

test('Tab goes round inside a dialog and is left to the browser in between', () => {
  // three stops: on the first, in the middle, on the last
  assert.deepEqual([holdTab(0, 2, false), holdTab(1, 1, false), holdTab(2, 0, false)], [null, null, 'first']);
  assert.deepEqual([holdTab(0, 2, true), holdTab(1, 1, true), holdTab(2, 0, true)], ['last', null, null]);
  assert.deepEqual([holdTab(0, 0, false), holdTab(0, 0, true)], ['first', 'last']);                     // the focus is on the page behind
});
test('a dialog starts at a field to fill in, not at a button or a drop zone', () => {
  assert.ok(isField('INPUT', 'text') && isField('INPUT') && isField('input', 'checkbox') && isField('TEXTAREA') && isField('SELECT'));
  assert.ok(!isField('BUTTON', 'button') && !isField('INPUT', 'file') && !isField('INPUT', 'hidden') && !isField('A'));
});
test('the focus follows an item into the panel only when Enter or Space opened it', () => {
  assert.equal(openedByKey({ key: 'Enter', at: 1000 }, 1100, false), true); assert.equal(openedByKey({ key: ' ', at: 1000 }, 1100, false), true);
  assert.equal(openedByKey(null, 1100, false), false);                                                  // a click
  assert.equal(openedByKey({ key: 'ArrowDown', at: 1000 }, 1100, false), false);
  assert.equal(openedByKey({ key: 'Enter', at: 1000 }, 1100, true), false);                             // Enter in the search box
  assert.equal(openedByKey({ key: 'Enter', at: 1000 }, 9000, false), false);                            // the item came with the answer of a run
});
