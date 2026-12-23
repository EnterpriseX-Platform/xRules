// npx tsx --test src/lib/one-open.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
Object.assign(globalThis, { React, self: dom.window, window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });

test('opening the menu drawer closes the project menu, so neither lies over the other', async t => {
  const { createRoot } = await import('react-dom/client'); const { useOneOpen } = await import('./one-open');
  const Pop = ({ name }: { name: string }) => { const [open, setOpen] = React.useState(false); useOneOpen(name, open, () => setOpen(false)); return <button id={name} aria-expanded={open} onClick={() => setOpen(o => !o)} />; };
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); dom.window.close(); });
  await act(async () => { root.render(<><Pop name="menu" /><Pop name="project" /></>); });
  const press = (id: string) => act(async () => { document.getElementById(id)!.click(); }); const open = () => ['menu', 'project'].filter(id => document.getElementById(id)!.getAttribute('aria-expanded') === 'true');
  await press('project'); assert.deepEqual(open(), ['project']);
  await press('menu'); assert.deepEqual(open(), ['menu']);
  await press('menu'); assert.deepEqual(open(), []);
});
