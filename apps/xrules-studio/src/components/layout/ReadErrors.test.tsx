// npx tsx --test src/components/layout/ReadErrors.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act, useRef } from 'react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
Object.assign(globalThis, { React, window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
const wait = (ms = 120) => act(async () => { await new Promise(r => setTimeout(r, ms)); });

test('a page that waits long for its data says so', async t => {
  const { createRoot } = await import('react-dom/client'); const { ReadErrors } = await import('./ReadErrors');
  let give!: (v: string) => void; const read = () => new Promise<string>(r => { give = r; });
  function Page() { const { data } = useQuery({ queryKey: ['slow'], queryFn: read }); return data ? <h1>{data}</h1> : null; }
  function Shell() { const box = useRef<HTMLElement>(null); return <main ref={box}><ReadErrors page={box} /><Page /></main>; }
  const qc = new QueryClient(); const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<QueryClientProvider client={qc}><Shell /></QueryClientProvider>); }); await wait(1000);
  assert.equal(document.querySelector('[role=status]'), null); await wait(2200);
  assert.equal(document.querySelector('[role=status]')!.textContent, 'Still loading');
  await act(async () => give('Gold card')); await wait(700);
  assert.equal(document.querySelector('main')!.textContent, 'Gold card');
});
test('a page whose data cannot be read says why, and Try again reads it', async t => {
  const { createRoot } = await import('react-dom/client'); const { ReadErrors } = await import('./ReadErrors');
  let ok = false; const read = async () => { if (ok) return 'Gold card'; throw Object.assign(new Error('Product not found'), { status: 404 }); };
  function Page() { const { data } = useQuery({ queryKey: ['topic', 't1'], queryFn: read }); useQuery({ queryKey: ['extra'], queryFn: async () => { throw new Error('Not needed'); }, retry: false }); return data ? <h1>{data}</h1> : null; }
  function Shell() { const box = useRef<HTMLElement>(null); return <main ref={box}><ReadErrors page={box} /><Page /></main>; }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: () => false } } });
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  await act(async () => { root.render(<QueryClientProvider client={qc}><Shell /></QueryClientProvider>); }); await wait();
  assert.equal(document.querySelector('[role=alert]')!.textContent, 'Product not foundTry again');
  ok = true; await act(async () => { document.querySelector('button')!.click(); }); await wait();
  assert.equal(document.querySelector('[role=alert]'), null); assert.equal(document.querySelector('h1')!.textContent, 'Gold card');
});
