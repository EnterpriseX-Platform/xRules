// npx tsx "src/app/(app)/projects/[projectId]/apis/[specId]/try.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, { React, self: w, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });

test('a try says when the published version answered, and has a trace only when there is one', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); (api as any).get = async () => []; let answer: any; (api as any).post = async () => answer;
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['spec', 'a1'], { id: 'a1', projectId: 'p1', name: 'Loans', basePath: 'loans', version: 1, url: '/acme/loans/v1', status: 'draft', revision: 1, reviewState: 'NONE', operations: [{ id: 'o1', method: 'POST', path: '/decide' }] });
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const page = () => document.body.textContent || ''; /* a tab holds its name twice, for its width */ const press = async (what: string) => { const b = Array.from(document.querySelectorAll('button,a')).find(x => [what, what + what].includes(x.textContent || '')) as HTMLElement; assert.ok(b, what); await act(async () => { b.click(); }); await act(() => new Promise<void>(r => setTimeout(r, 40))); };
  await act(async () => { root.render(<AppRouterContext.Provider value={{ push() {} } as any}><PathParamsContext.Provider value={{ projectId: 'p1', specId: 'a1' }}><SearchParamsContext.Provider value={new URLSearchParams() as any}><QueryClientProvider client={qc}><Page /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); });
  await press('Test'); assert.doesNotMatch(page(), /draft answered|published version answered|latest draft/i, 'nobody has answered yet');
  const send = async (a: any) => { answer = { status: 200, body: { from: 'LIVE' }, ms: 3, ...a }; await press('Send'); assert.match(page(), /"from": "LIVE"/); return page(); };
  const live = await send({ published: true }); assert.match(live, /The published version answered, not the draft/); assert.doesNotMatch(live, /What each step did|No full trace|latest draft answered/);
  const steps = await send({ trace: [{ seq: 1, nodeId: 's', kind: 'transform', label: 'Work it out', status: 'ok', ms: 1 }] }); assert.match(steps, /What each step did.*Work it out/); assert.match(steps, /The latest draft answered/); assert.doesNotMatch(steps, /published version answered/);
  const first = await send({ published: false }); assert.doesNotMatch(first, /What each step did|published version answered/); assert.match(first, /The latest draft answered/, 'nothing is published yet: the draft answered');
});
