// npx tsx --test src/lib/frame-size.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headHeight, panelHeight, isWider, menuStep } from './frame-size';

test('the tallest head decides, rounded down, and a page without a head gives 0', () => {
  assert.equal(headHeight([]), 0); assert.equal(headHeight([104.6]), 104); assert.equal(headHeight([64, 96, 0]), 96);
});
test('the panel ends 24px above the window edge, at rest and once stuck under the head', () => {
  // 1366x768: 602px of work area, head 80px, panel starting 16px under it
  assert.equal(96 + panelHeight({ view: 602, head: 80, top: 96 }), 602 - 24);
  assert.equal(80 + panelHeight({ view: 602, head: 80, top: 80 }), 602 - 24);
  assert.equal(panelHeight({ view: 602, head: 80, top: -900 }), panelHeight({ view: 602, head: 80, top: 80 }));
});
test('a panel that starts low on the page keeps a usable height', () => {
  assert.equal(panelHeight({ view: 602, head: 80, top: 560 }), 240);
});
test('only a table really wider than its box scrolls sideways', () => {
  assert.equal(isWider(1082, 1082), false); assert.equal(isWider(1083, 1082), false); assert.equal(isWider(1090, 1082), true);
});
test('menu keys go round, and other keys do nothing', () => {
  assert.equal(menuStep('ArrowDown', -1, 3), 0); assert.equal(menuStep('ArrowDown', 2, 3), 0); assert.equal(menuStep('ArrowUp', 0, 3), 2); assert.equal(menuStep('ArrowUp', -1, 3), 2);
  assert.equal(menuStep('Home', 2, 3), 0); assert.equal(menuStep('End', 0, 3), 2); assert.equal(menuStep('a', 1, 3), -1); assert.equal(menuStep('ArrowDown', 0, 0), -1);
});
