// npx tsx --test src/components/vocab/SentAgain.test.tsx
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' }); const w = dom.window as any;
Object.assign(globalThis, { React, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });
after(() => dom.window.close());
const settle = () => act(() => new Promise<void>(r => setTimeout(r, 20)));
/** Until it is so, however slow the machine is. */
const until = async (so: () => boolean, what: string) => { for (let i = 0; i < 500 && !so(); i++) await settle(); assert.ok(so(), what); };
const button = (name: string) => Array.from(document.querySelectorAll('button')).reverse().find(b => (b.getAttribute('aria-label') || b.textContent) === name)!;
const press = async (name: string) => { await until(() => !!button(name) && !button(name).disabled, `a button ${name}`); await act(async () => { button(name).click(); }); await settle(); };

test('one waiting product or more, in plain words', async () => {
  const { againText } = await import('./SentAgain');
  assert.equal(againText(['Gold Card']), 'Gold Card waits for approval and uses this. After the change it has to be sent for approval again.');
  assert.equal(againText(['A', 'B', 'C']), 'A, B and C wait for approval and use this. After the change each of them has to be sent for approval again.');
});
test('a reason a waiting product uses: asked before it is saved or removed; without one, or without an answer, it is saved at once', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { ReasonCodes } = await import('./ReasonCodes');
  const sent: [string, any][] = []; let hit: any = [{ id: 't1', name: 'Gold Card' }];
  const row = { id: 'a', code: 'M001', text: 'Too young', outcome: 'Decline', result: null, priority: 1 };
  (api as any).get = async () => [row]; (api as any).post = async (path: string, body: any) => { if (path === '/platform/sent-again') { assert.equal(body.projectId, 'p1'); sent.push([path, body.reasons]); if (hit instanceof Error) throw hit; return hit; } sent.push([path, body]); return {}; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }); qc.setQueryData(['reasons', 'p1'], [row]);
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<SearchParamsContext.Provider value={new URLSearchParams()}><QueryClientProvider client={qc}><ReasonCodes projectId="p1" /></QueryClientProvider></SearchParamsContext.Provider>); });
  const paths = () => sent.splice(0).map(x => x[0]); const calls = (n: number) => until(() => sent.length >= n, `${n} calls`);
  await press('Edit M001'); await press('Save'); await until(() => !!button('Save anyway'), 'the question');
  assert.match(document.body.textContent!, /Gold Card waits for approval and uses this/); assert.deepEqual(sent[0][1], [{ id: 'a', code: 'M001', text: 'Too young', outcome: 'Decline', result: null, priority: 1 }]); assert.deepEqual(paths(), ['/platform/sent-again']);
  await press('Cancel'); assert.deepEqual(paths(), []); assert.ok(button('Save'), 'what was typed is still open');
  await press('Save'); await press('Save anyway'); await calls(2); assert.deepEqual(paths(), ['/platform/sent-again', '/platform/reasons']);
  await press('Remove M001'); await until(() => !!button('Remove anyway'), 'the question'); assert.deepEqual(sent[0][1], [{ id: 'a', removed: true }]); assert.deepEqual(paths(), ['/platform/sent-again']);
  await press('Remove anyway'); await calls(1); assert.deepEqual(paths(), ['/platform/reasons/a/remove']);
  qc.setQueryData(['reasons', 'p1'], [row]); await settle();
  hit = []; await press('Edit M001'); await press('Save'); await calls(2); assert.deepEqual(paths(), ['/platform/sent-again', '/platform/reasons']);
  hit = new Error('no answer'); await press('Edit M001'); await press('Save'); await calls(2); assert.deepEqual(paths(), ['/platform/sent-again', '/platform/reasons']);
});

const lists: [string, string, any, any, () => Promise<React.ComponentType<any>>][] = [
  ['reasons', 'reasons', { id: 'a', code: 'M001', text: 'Too young', outcome: 'Decline', result: null, priority: 1 }, { id: 'b', code: 'M002', text: 'Too old', outcome: 'Decline', result: null, priority: 2 }, async () => (await import('./ReasonCodes')).ReasonCodes],
  ['lists of values', 'value-sets', { id: 'a', name: 'M001', columns: [], rows: [], groups: {}, version: 1 }, { id: 'b', name: 'M002', columns: [], rows: [], groups: {}, version: 1 }, async () => (await import('./ValueSets')).ValueSets],
  ['data', 'vocab', { id: 'a', term: 'M001', path: 'm1', type: 'text', values: [] }, { id: 'b', term: 'M002', path: 'm2', type: 'text', values: [] }, async () => (await import('@/app/(app)/projects/[projectId]/vocabulary/page')).default],
];
for (const [what, key, a, b, load] of lists) test(`${what}: one question at a time, and Cancel keeps what was selected`, async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const Page = await load();
  const asked: any[] = [], removed: string[] = []; let answer: (x: any) => void = () => {};
  (api as any).get = async (p: string) => (/usage/.test(p) ? {} : []); (api as any).del = async (p: string) => { removed.push(p); return {}; };
  (api as any).post = async (p: string, body: any) => { if (p !== '/platform/sent-again') { removed.push(p); return {}; } asked.push(body); return new Promise(r => { answer = r; }); };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }); qc.setQueryData([key, 'p1'], [a, b]);
  document.body.innerHTML = '<div id="root"></div>'; const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<AppRouterContext.Provider value={{ push() {}, replace() {}, prefetch() {} } as any}><PathnameContext.Provider value="/p/p1/vocabulary"><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams()}><QueryClientProvider client={qc}><Page projectId="p1" /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></PathnameContext.Provider></AppRouterContext.Provider>); });
  await press('Remove M001'); await until(() => asked.length === 1, 'the question is asked'); assert.equal(button('Remove M002').disabled, true, 'the next one waits, and shows it');
  await act(async () => { answer([]); }); await until(() => removed.length === 1, 'the first is removed'); await until(() => !button('Remove M002').disabled, 'the next one can go');
  if (key === 'value-sets') return;                                              // no rows are selected in this list
  const box = () => document.querySelector<HTMLElement>('[aria-label="Select M002"]')!; const bar = () => document.querySelector('[role="toolbar"]'); await act(async () => { box().click(); }); await until(() => !!bar(), 'one is selected');
  await press('Remove selected'); await until(() => asked.length === 2, 'the question is asked'); await act(async () => { answer([{ id: 't1', name: 'Gold Card' }]); }); await until(() => !!button('Remove anyway'), 'the question shows');
  await act(async () => { Array.from(document.querySelectorAll('button')).filter(x => x.textContent === 'Cancel').pop()!.click(); }); await until(() => !button('Remove anyway'), 'the question is gone'); assert.match(bar()!.textContent!, /1 selected/); assert.equal(removed.length, 1);
  await press('Remove selected'); await until(() => asked.length === 3, 'asked again'); await act(async () => { answer([{ id: 't1', name: 'Gold Card' }]); }); await press('Remove anyway'); await until(() => removed.length === 2 && !bar(), 'removed, and nothing is selected');
});
