// npx tsx "src/app/(app)/projects/[projectId]/go-live/go-live.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, { React, self: w, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });

const check = (suite: string, team: string) => ({ key: `t1:${suite}`, artifact: 't1', artifactType: 'topic', artifactName: 'Gold', team, suite, blocking: true, ok: false, lines: [{ ok: false, name: `${suite} fails` }] });
const limit = (key: string, name: string, o: any) => ({ key, suite: 'Performance', name, kind: 'number', unit: 'ms', standard: 500, max: null, value: null, team: 'Ops', mine: true, ...o });
const gate = (mine: boolean) => ({ projectId: 'p1', product: 'Gold Card', artifacts: [{ id: 't1', type: 'topic', name: 'Gold' }], lastRun: { at: '2026-01-01T00:00:00Z', by: 'ann@x', rerun: [] }, results: [check('Performance', 'Ops'), check('Rollback drill', 'Ops')], checks: 2, passed: 0, blockingFailed: 2, myTeams: mine ? ['Ops'] : [],
  limits: [limit('p95Ms', 'p95 of the cases, at most', { mine }), limit('loadErrorRate', 'Errors in the load test, at most', { mine, unit: '%', standard: 0.01, max: 1, value: 0.02 }), limit('ksMin', 'KS, at least', { mine: false })] });

test('recording and thresholds are there for the team of the product, and nobody else', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); const sent: any[] = [];
  (api as any).get = async () => []; (api as any).post = async (url: string, b: any) => { sent.push([url, b]); return gate(true); };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }); const root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const show = async (mine: boolean, query = '') => {
    qc.setQueryData(['tenant'], { role: 'MEMBER', slug: 'acme', perms: {}, access: { teams: [{ id: 'ops', name: 'Ops', products: mine ? [] : ['Silver Card'], rights: { release: ['release'] } }] } });
    qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }); qc.setQueryData(['access'], { teams: [] }); qc.setQueryData(['topics', 'p1'], [{ product: 'Gold Card' }]); qc.setQueryData(['gate', 'p1', 'Gold Card'], gate(mine));
    await act(async () => { root.render(<AppRouterContext.Provider value={{ replace() {}, push() {}, prefetch() {} } as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><PathnameContext.Provider value="/p/p1/go-live"><SearchParamsContext.Provider value={new URLSearchParams(query)}><QueryClientProvider client={qc}><Page key={`${mine}${query}`} /></QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); });
    return document.body.textContent || '';
  };
  assert.match(await show(true), /Record load test.*Record drill/); const other = await show(false); assert.match(other, /Performance fails/); assert.doesNotMatch(other, /Record load test|Record drill/);
  assert.doesNotMatch(await show(false, 'show=thresholds'), /at most/); assert.equal(document.querySelectorAll('input[id^=gl-limit]').length, 0);
  const s = await show(true, 'show=thresholds'); assert.match(s, /Thresholds/); assert.match(s, /CheckValueUnit/); assert.doesNotMatch(s, /KS, at least/);
  const box = document.getElementById('gl-limit-loadErrorRate') as HTMLInputElement; assert.equal(box.value, '2'); assert.equal((document.getElementById('gl-limit-p95Ms') as HTMLInputElement).value, '500');
  assert.ok(document.querySelectorAll('[data-kind=primary]').length <= 1);
  const type = (v: string) => act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(box, v); box.dispatchEvent(new w.Event('input', { bubbles: true })); });
  const save = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Save') as HTMLButtonElement; assert.equal(save().disabled, true);
  await type('200'); assert.equal(save().disabled, true); assert.match(document.body.textContent || '', /a number from 0 to 100/);
  await type('5'); await act(async () => { save().click(); });
  assert.deepEqual(sent, [['/platform/gate/record', { projectId: 'p1', product: 'Gold Card', kind: 'config', values: { loadErrorRate: 0.05 } }]]);
});
