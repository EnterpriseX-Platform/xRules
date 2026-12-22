// npm test -- model.test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
Object.assign(globalThis, { React, self: w, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });

test('a ready version is sent for approval from the page, and only buttons that work show', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: ModelPage } = await import('./page');
  const v = { id: 'v2', version: 2, status: 'ready', config: { algorithm: 'logistic', dataset: 'loans' }, report: null, trainedAt: null, signOff: null, publishBlocks: ['you are not an approver of models here'], maySignOff: false, maySend: false, review: null, sentBack: null };
  let rows: any[] = []; const TAB = 'VersionsVersions';   // a tab draws its name twice: the bold one holds the width
  const sent: any[] = []; (api as any).post = async (p: string, b: any) => { sent.push([p, b]); rows = [{ ...v, review: { id: 'r1', waitsFor: 'signoff' } }]; return { id: 'r1', projectId: 'p1' }; };
  (api as any).get = async (p: string) => (p.endsWith('/versions') ? rows : p === '/models/m1' ? { id: 'm1', name: 'Risk', type: 'ml', config: {} } : []);
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', requireApproval: true, perms: { admin: false, integrate: false, write: true, approve: true } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const buttons = () => Array.from(document.querySelectorAll('button')).map(b => b.textContent || ''); const press = (name: string) => act(async () => { Array.from(document.querySelectorAll('button')).filter(b => b.textContent === name).pop()!.click(); });
  const until = async (ok: () => boolean, what: string) => { for (let i = 0; i < 500 && !ok(); i++) await act(() => new Promise<void>(r => setTimeout(r, 10))); assert.ok(ok(), what); };
  const show = async (x: any) => { rows = [{ ...v, ...x }]; await act(async () => { qc.removeQueries({ queryKey: ['model-versions'] }); root.render(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1', modelId: 'm1' }}><SearchParamsContext.Provider value={new URLSearchParams()}>
    <QueryClientProvider client={qc}><ModelPage key={JSON.stringify(x)} /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); });
    await until(() => buttons().includes(TAB) && /1 version/.test(document.body.textContent || ''), 'the page is read'); await press(TAB); await until(() => /v2/.test(document.body.textContent || ''), 'the version shows'); };

  await show({ publishBlocks: ['you made this version, so someone else publishes it', 'Validation has not signed off'] });   // the maker, with the right to validate as well
  assert.deepEqual(buttons().filter(b => /^(Sign off|Publish|Send version)/.test(b)), [], 'nothing the server refuses');
  await show({ maySignOff: true, publishBlocks: ['Validation has not signed off'] }); assert.deepEqual(buttons().filter(b => /^(Sign off|Publish|Send version)/.test(b)), ['Sign off']);
  await show({ publishBlocks: [] }); assert.ok(buttons().includes('Publish'));
  await show({ sentBack: { by: 'val@example.com', note: 'too few rows' } }); assert.match(document.body.textContent!, /Sent back by val@example\.com: too few rows/);

  // who makes models but does not approve them reads why a version cannot be sent, and nothing about approving
  const tenant = qc.getQueryData(['tenant']) as any; await act(async () => { qc.setQueryData(['tenant'], { ...tenant, access: { teams: [{ id: 'r', name: 'Risk Modeling', products: [], projects: [], rights: { models: ['view', 'edit', 'submit'] } }] } }); });
  await show({ sendBlock: 'Evaluation gate: auc 0.6 is below 0.8', publishBlocks: ['you are not an approver of models here', 'Evaluation gate: auc 0.6 is below 0.8'] });
  assert.match(document.body.textContent!, /Cannot be sent for approval yet: Evaluation gate: auc 0\.6 is below 0\.8/); assert.doesNotMatch(document.body.textContent!, /not an approver/); assert.ok(!buttons().some(b => /^Send version/.test(b)));

  await show({ maySend: true }); const name = 'Send version 2 for approval'; await press(name); await press(name);   // the page's button, then the one of the dialog
  await until(() => /Waiting for Model Validation/.test(document.body.textContent || ''), 'the version says who it waits for');
  assert.deepEqual(sent, [['/platform/reviews', { targetType: 'model_version', targetId: 'v2' }]]); assert.ok(!buttons().includes(name)); assert.ok(document.querySelector('a[href$="/approvals?review=r1"]'));
});
