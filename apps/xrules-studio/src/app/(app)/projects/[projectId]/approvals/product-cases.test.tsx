// npx tsx "src/app/(app)/projects/[projectId]/approvals/product-cases.test.tsx"   (without --test, which reads the brackets as a pattern)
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

test('a rule without cases of its own: the cases of its product run on the change once, and their count is shown', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: ApprovalsPage } = await import('./page');
  const sent: string[] = []; let ran = false; let done = () => {}; const run = new Promise<void>(r => { done = r; });
  const gate = () => ({ canApprove: ran, blocks: ran ? [] : ['2 of 2 test cases of the product were not run on this change yet'], tests: { total: 2, passed: ran ? 2 : 0, old: ran ? 0 : 2, of: { type: 'topic', id: 't1' } } });
  (api as any).get = async (path: string) => (path.endsWith('/gate') ? gate() : path.includes('/journey/') || path.includes('/topics/') ? null : []);
  (api as any).post = async (path: string) => { sent.push(path); if (path.includes('/target/topic/')) { await run; ran = true; } return {}; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: true } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }); qc.setQueryData(['rule', 'step'], { id: 'step', type: 'SCRIPT', topicId: 't1' });
  qc.setQueryData(['reviews', 'p1'], [{ id: 'r1', targetType: 'rule', targetId: 'step', projectId: 'p1', title: 'Limit', status: 'PENDING', submittedBy: 'ann@example.com', createdAt: '2024-01-01T00:00:00Z', snapshot: { type: 'SCRIPT', definition: { source: 'return 1' }, live: null } }]);
  const root = createRoot(document.getElementById('root')!); const settle = () => act(() => new Promise<void>(r => setTimeout(r, 60)));
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  await act(async () => { root.render(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams('review=r1')}>
    <QueryClientProvider client={qc}><ApprovalsPage /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); }); await settle(); await settle();
  assert.match(document.body.textContent!, /Running the test cases of the product on this change/); assert.equal(document.getElementById('rv-blocks'), null);
  done(); await settle(); await settle();
  assert.match(document.body.textContent!, /test cases of the product pass/); assert.doesNotMatch(document.body.textContent!, /No test cases|Running the test cases/);
  assert.deepEqual(sent.filter(p => p.includes('/target/')), ['/platform/tests/target/rule/step/run', '/platform/tests/target/topic/t1/run']);
});
