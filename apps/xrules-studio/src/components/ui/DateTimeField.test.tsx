// npx tsx --test src/components/ui/DateTimeField.test.tsx
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' }); const w = dom.window as any;
Object.assign(globalThis, { React, window: w, document: w.document, HTMLElement: w.HTMLElement, Event: w.Event, IS_REACT_ACT_ENVIRONMENT: true });
after(() => dom.window.close());

test('a form hears of a text that is no date, and no more of it once the box is gone', async () => {
  const { createRoot } = await import('react-dom/client'); const { DateTimeField } = await import('./DateTimeField'); let bad = false;
  const root = createRoot(document.getElementById('root')!); const type = (value: string) => act(async () => { const box = document.querySelector('input')!; Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(box, value); box.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await act(async () => { root.render(<DateTimeField value="" onChange={() => {}} onBad={x => { bad = x; }} />); });
  await type('1 March 2027'); assert.equal(bad, true); await type('2027-03-01 09:00'); assert.equal(bad, false); await type(''); assert.equal(bad, false);
  await type('soon'); assert.equal(bad, true); await act(async () => root.unmount()); assert.equal(bad, false);
});
