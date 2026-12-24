// npx tsx "src/app/(app)/projects/[projectId]/approvals/versions.test.tsx"   (without --test, which reads the brackets as a pattern)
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

test('a model version opens with its figures beside the live ones, and a rule says that approving is going live', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: ApprovalsPage } = await import('./page');
  (api as any).get = async (p: string) => (p.startsWith('/platform/journey/') ? { served: { by: 'approval' } } : []); const sent: string[] = []; (api as any).post = async (p: string) => { sent.push(p); return {}; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const base = { projectId: 'p1', status: 'PENDING', submittedBy: 'ann@example.com', createdAt: '2024-01-01T00:00:00Z' };
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: true } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['reviews', 'p1'], [{ ...base, id: 'm', targetType: 'model_version', targetId: 'v2', title: 'Risk version 2', due: '2024-01-02T00:00:00Z', hasEvidence: true, snapshot: { modelId: 'mo', version: 2, liveVersion: 1, metrics: { auc: 0.75 }, liveMetrics: { auc: 0.7 } }, evidence: { readsChanged: ['List Provinces changed'] } },
    { ...base, id: 'r', targetType: 'rule', targetId: 'r1', title: 'Age', snapshot: { type: 'DECISION_TABLE', definition: {} } },
    { ...base, id: 'g', targetType: 'release_promote', targetId: 'rel', title: 'R2 to UAT', snapshot: { stage: 'UAT', release: 'R2' }, evidence: { tests: { total: 5, passed: 5 }, checks: { at: '2024-01-01T00:00:00Z', gate: 'all', products: [{ product: 'Gold Card', checks: 12, passed: 12 }], tests: { total: 5, passed: 5 } } } }]);
  for (const id of ['m', 'r', 'g']) qc.setQueryData(['review-gate', id, true], { canApprove: true, blocks: [] });
  qc.setQueryData(['rule', 'r1'], { id: 'r1', name: 'Age', type: 'DECISION_TABLE', topicId: 't1', topic: { id: 't1' } });
  const root = createRoot(document.getElementById('root')!); const settle = () => act(() => new Promise<void>(r => setTimeout(r, 60)));
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const open = async (q: string) => { await act(async () => { root.render(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams(q)}>
    <QueryClientProvider client={qc}><ApprovalsPage key={q} /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); }); await settle(); return document.body.textContent || ''; };
  const list = await open('tab=all'); assert.match(list, /Due/); assert.match(list, /overdue/); assert.match(list, /Attached/); assert.match(list, /Model version/);
  await open('review=g'); assert.match(document.querySelector('[data-testid="go-live-checks"]')?.textContent || '', /^Gold Card 12 of 12 checks · 5 of 5 tests/, 'what was checked is read before the move is approved');
  const m = await open('review=m'); assert.match(m, /AUC/); assert.match(m, /0\.75/); assert.match(m, /Also taken alongList Provinces changed/); assert.match(m, /Approve and put live/); assert.match(m, /Open the model/); assert.deepEqual(sent, [], 'no test run for a version');
  assert.match(await open('review=r'), /Approve and go live/);
});
