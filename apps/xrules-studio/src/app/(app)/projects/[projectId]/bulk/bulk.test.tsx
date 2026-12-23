// npx tsx "src/app/(app)/projects/[projectId]/bulk/bulk.test.tsx"   (without --test, which reads the brackets as a pattern)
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

test('a backtest reads a query only from connections the person may view; its results may go to any', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); (api as any).get = async () => [];
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }); const conn = (slug: string, name: string, canView: boolean) => ({ id: slug, slug, name, type: 'postgres', status: null, projectId: 'p1', canView });
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['connections', 'p1', 'names'], [conn('core', 'Core bank', false), conn('mart', 'Data mart', true)]);
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const settle = () => act(() => new Promise<void>(r => setTimeout(r, 30))); const buttons = () => Array.from(document.querySelectorAll('button'));
  const press = async (b: Element | undefined | null, what: string) => { assert.ok(b, what); await act(async () => { (b as HTMLElement).click(); }); await settle(); };
  /** The list under a label: opened, read, and closed again unless something in it is picked. */
  const list = (label: string) => Array.from(document.querySelectorAll('div')).find(d => d.textContent === label && d.nextElementSibling)?.nextElementSibling as HTMLElement;
  const pick = async (label: string, option: string) => { await press(list(label)?.querySelector('button'), label); await press(Array.from(list(label).querySelectorAll('button')).slice(1).find(b => b.textContent === option), option); };
  const offered = async (label: string) => { const b = list(label)?.querySelector('button'); await press(b, label); const out = Array.from(list(label).querySelectorAll('button')).slice(1).map(x => x.textContent); await press(b, label); return out; };
  await act(async () => { root.render(<AppRouterContext.Provider value={{ push() {} } as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams() as any}><QueryClientProvider client={qc}><Page /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); }); await settle();
  await press(buttons().find(b => b.textContent === 'New backtest'), 'New backtest'); await pick('Input data', 'Database query'); await pick('Write results to a table', 'Yes');
  assert.deepEqual(await offered('Connection'), ['Data martpostgres']); assert.deepEqual(await offered('Results connection'), ['Core bankpostgres', 'Data martpostgres']);
});
