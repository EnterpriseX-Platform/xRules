// npx tsx "src/app/(app)/settings/tenant/people.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, { React, self: w, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });

test('while the teams give the rights a person has teams only: no list of roles, no Approver tick', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); (api as any).get = async () => [];
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const root = createRoot(document.getElementById('root')!); const settle = () => act(() => new Promise<void>(r => setTimeout(r, 40)));
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const show = async (enabled: boolean) => {
    qc.setQueryData(['tenant'], { role: 'OWNER', slug: 'acme', name: 'Acme', perms: { admin: true } }); qc.setQueryData(['tenant-removed'], []);
    qc.setQueryData(['tenant-members'], [{ userId: 'u1', name: 'Ann', email: 'ann@example.com', role: 'MEMBER' }, { userId: 'u2', name: 'Bo', email: 'bo@example.com', role: 'MEMBER' }]);
    qc.setQueryData(['access'], { enabled, teams: [{ id: 'risk', name: 'Risk', members: ['u1'] }] });
    await act(async () => { root.render(<AppRouterContext.Provider value={{} as any}><PathnameContext.Provider value="/settings/members"><SearchParamsContext.Provider value={new URLSearchParams('person=u1')}><QueryClientProvider client={qc}><Page key={String(enabled)} /></QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></AppRouterContext.Provider>); }); await settle();
    return document.body.textContent || '';
  };
  const roles = await show(false); assert.ok(document.getElementById('p-role')); assert.match(roles, /Also may/);
  const teams = await show(true); assert.equal(document.getElementById('p-role'), null); assert.doesNotMatch(teams, /Also may|Tune live settings/); assert.match(teams, /Runs the organization/); assert.match(teams, /No team, rights as Member/);
});
