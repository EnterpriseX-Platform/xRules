// npx tsx "src/app/(app)/projects/[projectId]/approvals/approvals.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, { React, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });

test('with the panel folded the approver reads why Approve is off, and Send back opens the box for the reason', async t => {
  localStorage.setItem('xrules:panel:review', 'closed');   // folded once, on another request
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: ApprovalsPage } = await import('./page');
  const sent: string[] = []; (api as any).get = async () => []; (api as any).post = async (path: string) => { sent.push(path); return {}; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: true } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['reviews', 'p1'], [{ id: 'r1', targetType: 'api_spec', targetId: 's1', projectId: 'p1', title: 'Loan API', status: 'PENDING', submittedBy: 'ann@example.com', createdAt: '2024-01-01T00:00:00Z', snapshot: { operations: [], live: null } }]);
  qc.setQueryData(['review-gate', 'r1', true], { canApprove: false, blocks: ['it changed after it was submitted; withdraw and submit again'] });
  const root = createRoot(document.getElementById('root')!); const settle = () => act(() => new Promise<void>(r => setTimeout(r, 30)));
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  await act(async () => { root.render(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams('review=r1')}>
    <QueryClientProvider client={qc}><ApprovalsPage /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); }); await settle();
  assert.equal(document.getElementById('rv-note'), null);
  assert.equal(document.getElementById('rv-blocks')?.textContent, 'Cannot be approved yet: it changed after it was submitted; withdraw and submit again');
  await act(async () => { Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Send back')!.click(); }); await settle();
  assert.equal(document.activeElement?.id, 'rv-note'); assert.deepEqual(sent, []);
});
