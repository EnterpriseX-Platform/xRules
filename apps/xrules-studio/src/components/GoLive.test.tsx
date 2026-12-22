// npx tsx --test src/components/GoLive.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
Object.assign(globalThis, { React, window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, CustomEvent: dom.window.CustomEvent, Event: dom.window.Event,
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });

test('after Submit for approval the next step of the product and home are read again', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { GoLive } = await import('./GoLive');
  (api as any).post = async () => ({ id: 'r1', projectId: 'p1' });
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { requireApproval: true }); const shows = [['journey', 't1'], ['topic', 't1'], ['home'], ['reviews', 'p1'], ['flow', 'f1']]; shows.forEach(k => qc.setQueryData(k, 1));
  const root = createRoot(document.getElementById('root')!); const press = () => act(async () => { Array.from(document.querySelectorAll('button')).filter(b => b.textContent === 'Submit for approval').pop()!.click(); await new Promise(r => setTimeout(r, 20)); });
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  await act(async () => { root.render(<QueryClientProvider client={qc}><GoLive targetType="decision_flow" targetId="f1" onPublish={() => {}} invalidate={[['flow', 'f1']]} /></QueryClientProvider>); });
  await press(); await press();   // the page's button, then the one of the dialog
  assert.deepEqual(shows.filter(k => !qc.getQueryState(k)?.isInvalidated), []);
});
