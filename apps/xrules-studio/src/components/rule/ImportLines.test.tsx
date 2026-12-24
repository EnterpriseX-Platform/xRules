// npx tsx --test src/components/rule/ImportLines.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
Object.assign(globalThis, { React, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, IS_REACT_ACT_ENVIRONMENT: true });

test('the changes are shown first; new data is made and the lines come in with the last button only', async t => {
  const { createRoot } = await import('react-dom/client'); const { ImportLines } = await import('./ImportLines');
  const asked: string[] = [], done: any[] = []; const root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); dom.window.close(); });
  const def = { inputs: [{ name: 'income', type: 'number' }], outputs: [{ name: 'limit', type: 'number' }], rules: [{ id: 'a', inputs: ['>= 100'], outputs: [5] }] };
  await act(async () => { root.render(<ImportLines def={def} label={p => p} toPaths={v => v} terms={[]} onAddTerm={async name => { asked.push(name); return `app.${name}`; }} onDone={d => done.push(d)} onClose={() => {}} />); });
  const press = async (name: string) => { const b = Array.from(document.querySelectorAll('button')).find(x => x.textContent === name); assert.ok(b, name); await act(async () => { b!.click(); }); await act(() => new Promise<void>(r => setTimeout(r, 60))); };
  const marks = (tag: string) => Array.from(document.querySelectorAll(tag)).map(e => e.textContent).join('|');
  const box = document.querySelector('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'No.\tincome\tregion\tlimit\n1\t>= 200\tA\t5'); box.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await press('Replace the line'); await press('Show the changes');
  assert.deepEqual([asked, done], [[], []]); assert.match(document.body.textContent!, /1 changed/); assert.match(document.body.textContent!, /Now.*After import/);
  assert.match(marks('del'), /100/); assert.match(marks('ins'), /200/);
  await press('Replace with 1 line'); assert.deepEqual(asked, ['region']); assert.equal(done.length, 1); assert.equal(done[0].inputs[1].name, 'app.region'); assert.deepEqual(done[0].rules[0].inputs, ['>= 200', 'A']);
});
