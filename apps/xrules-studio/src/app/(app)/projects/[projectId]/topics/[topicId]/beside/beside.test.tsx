// npx tsx "src/app/(app)/projects/[projectId]/topics/[topicId]/beside/beside.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, { React, self: w, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, FileReader: w.FileReader, File: w.File, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });
const wait = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
const until = async (f: () => any, what: string) => { for (let i = 0; i < 100; i++) { if (f()) return; await wait(); } assert.fail(`${what}: ${(document.body.textContent || '').slice(0, 600)}`); };
const page = () => document.body.textContent || ''; const button = (t: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent === t || b.getAttribute('aria-label') === t) as HTMLButtonElement;
const press = async (t: string) => { const b = button(t); assert.ok(b, `button ${t}`); await act(async () => { b.click(); }); await wait(); };
const drop = async (name: string) => { const i = document.querySelector('input[type=file]') as HTMLInputElement; Object.defineProperty(i, 'files', { value: [new w.File(['x'], name)], configurable: true }); await act(async () => { i.dispatchEvent(new w.Event('change', { bubbles: true })); }); await wait(); };
const frame = (qc: QueryClient, params: any, path: string, el: React.ReactNode) => <AppRouterContext.Provider value={{ replace() {}, push() {}, prefetch() {} } as any}><PathParamsContext.Provider value={params}><PathnameContext.Provider value={path}><SearchParamsContext.Provider value={new URLSearchParams() as any}><QueryClientProvider client={qc}>{el}</QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>;

const run = { startedAt: '2026-12-01T00:00:00Z', endedAt: null, keepDays: 90, pairs: [], ignore: [] };
const totals = { total: 300, same: 280, settled: 3, tofix: 2, failed: 1, open: 14 };
const pattern = { field: 'decision', side: null, theirs: 'Decline', ours: 'Refer', n: 9, open: 9, alone: 7, gap: null };
const row = { id: 'r1', key: 'OLD-1', at: '2026-12-02T00:00:00Z', same: false, diffs: [{ field: 'decision', theirs: 'Decline', ours: 'Refer' }], error: null, verdict: null };
const topic = { id: 't1', name: 'Gold', product: 'Gold Card', decisions: [] };

test('beside the old system: start, what differs, who is right, and nothing to press for a reader', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); const sent: any[] = []; let view: any = { run: null, totals: { ...totals, total: 0 }, days: [], patterns: [], fields: [] };
  (api as any).get = async (u: string) => (u === '/platform/topics/t1' ? topic : /\/rows\/r1/.test(u) ? { ...row, input: { age: 30 }, inputHidden: false, theirs: { decision: 'Decline' }, ours: { decision: 'Refer' }, comparedAt: row.at } : /\/rows/.test(u) ? { total: 1, page: 0, size: 50, rows: [row] } : /^\/shadow/.test(u) ? view : []);
  (api as any).post = async (u: string, b: any) => { sent.push([u, b]); if (/start$/.test(u)) view = { run, totals, days: [{ day: '2026-12-02', ...totals }], patterns: [pattern], fields: [] }; if (/\/file$/.test(u)) return { items: Array.from({ length: 450 }, (_, i) => ({ key: `K${i}`, input: { a: i }, answer: { b: 1 } })) }; if (/\/requests$/.test(u)) return { kept: b.items.length, same: b.items.length - 1, different: 1, failed: 0 }; return u.endsWith('/again') ? { done: 100, same: 90, next: sent.filter(x => x[0] === u).length < 2 ? 'r9' : null } : { settled: 7 }; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 0, retry: false } } }); let root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const show = async (role: string) => { await act(async () => root.unmount()); qc.clear(); root = createRoot(document.getElementById('root')!);
    for (const [k, v] of [[['tenant'], { role: 'MEMBER', slug: 'acme', perms: {}, access: null }], [['project', 'p1'], { id: 'p1', myRole: role }], [['access'], { teams: [] }]] as any[]) { qc.setQueryDefaults(k, { staleTime: Infinity }); qc.setQueryData(k, v); }
    await act(async () => { root.render(frame(qc, { projectId: 'p1', topicId: 't1' }, '/p/p1/topics/t1/beside', <Page />)); }); await until(() => /The old system goes on deciding|What differs/.test(page()), 'the page'); };

  await show('EDITOR'); assert.match(page(), /The old system goes on deciding/); await press('Start');
  const box = (id: string) => document.getElementById(id) as HTMLInputElement; const type = (id: string, v: string) => act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(box(id), v); box(id).dispatchEvent(new w.Event('input', { bubbles: true })); });
  await type('bs-t0', 'RESULT_CD'); await type('bs-o0', 'decision'); await type('bs-v0', 'A = Approve, D = Decline'); assert.ok(box('bs-t1'), 'an empty line for the next name');
  await act(async () => { (Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent === 'Start') as HTMLButtonElement).click(); }); await until(() => sent.length === 1, 'started');
  assert.deepEqual(sent[0], ['/shadow/topics/t1/start', { pairs: [{ theirs: 'RESULT_CD', ours: 'decision', tolerance: undefined, values: { A: 'Approve', D: 'Decline' } }], ignore: [], keepDays: 90 }]);
  await until(() => /What differs/.test(page()), 'running'); assert.match(page(), /300requests93.3%same answer14to look at2to fix3accepted1no decision/); assert.doesNotMatch(page(), /Nothing is left/); await until(() => /decision: Decline → Refer/.test(page()), 'the requests'); assert.equal(document.querySelectorAll('[data-kind=primary]').length, 1);

  // who is right, for all with this one difference
  await press('Who is right about decision: Decline, Refer'); await act(async () => { (Array.from(document.querySelectorAll('[role=menuitem]')).find(b => b.textContent === 'The old system is right') as HTMLButtonElement).click(); }); await wait();
  assert.match(page(), /counts for the 7 open requests/); await press('Save'); await until(() => sent.length === 2, 'settled'); assert.deepEqual(sent[1], ['/shadow/topics/t1/settle', { days: '', pattern: { field: 'decision', side: null, theirs: 'Decline', ours: 'Refer' }, verdict: 'theirs', note: '' }]);
  // one request, then all differences again in parts
  await press('OLD-1'); await until(() => /Answer of the old system/.test(page()), 'the request'); assert.match(page(), /age30/);
  await press('Run differences again'); await until(() => /200 requests run again.*180 give the same answer/.test(page()), 'again'); assert.deepEqual(sent.slice(2).map(x => x[1]), [{ all: false }, { all: false, after: 'r9' }]);

  // a long file goes in parts of 200, and the page says how it went
  await press('Upload old decisions'); await drop('old.xlsx'); await until(() => /450 requests: 447 the same, 3 different/.test(page()), 'the file'); const parts = sent.filter(x => /requests$/.test(x[0])); assert.deepEqual(parts.map(x => x[1].items.length), [200, 200, 50]); assert.equal(parts[2][1].items[49].key, 'K449');

  await show('VIEWER'); assert.match(page(), /What differs/); for (const b of ['Upload old decisions', 'Run differences again', 'Who is right about decision: Decline, Refer']) assert.equal(button(b), undefined, b); assert.equal(document.querySelectorAll('[role=checkbox]').length, 0);
});
