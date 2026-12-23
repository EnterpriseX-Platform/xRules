// npx tsx "src/app/(app)/projects/import/import.test.tsx"
import { after, test } from 'node:test';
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

after(() => dom.window.close());
const col = (title: string, role: string, sure = true) => ({ title, path: title, role, sure, sample: '1, 2' });
const read = (over: any = {}) => ({ importer: 'excel', importerName: 'Excel', name: 'policy', summary: { mapped: 3, partial: 0, unmapped: 1, tables: 0, kinds: { condition: { mapped: 0, partial: 0, unmapped: 1 } } }, topics: [{ name: 'policy', steps: [{ name: 'Grade', rules: 1 }] }], reference: [], cases: 4,
  report: [{ source: 'Grade!B4: > 30 days', kind: 'condition', target: '-', status: 'unmapped', note: 'not a number' }, { source: 'Grade', kind: 'decision table', target: 'Grade', status: 'mapped' }],
  tables: [{ key: 'Grade!A1', name: 'Grade', sheet: 'Grade', at: 1, lines: 3, hitPolicy: 'FIRST', columns: [col('Score', 'if', false), col('Grade', 'then', false)] }], ...over });

test('a workbook is read when it is dropped; a guess is put right before anything is made', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); const sent: any[] = [];
  (api as any).get = async (u: string) => (u === '/migrate/ai' ? { connected: false } : u === '/migrate/importers' ? [] : { projectId: 'p9', topics: [{ id: 't9', name: 'policy', migration: null, compare: null }] }); (api as any).post = async (url: string, b: any) => { sent.push([url, b]); return url === '/migrate/import' ? { projectId: 'p9', topics: [{ topicId: 't9', name: 'policy', rules: 1 }], summary: read().summary } : read(); };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }); const root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(frame(qc, {}, '/projects/import', <Page />)); }); await wait();
  assert.match(page(), /Import rules/); assert.equal(button('Create project').disabled, true); assert.equal(document.querySelectorAll('[data-kind=primary]').length, 1);
  await drop('policy.xlsx'); await until(() => sent.length === 1 && /Tables · 4 test cases/.test(page()), 'read at once');
  assert.equal(sent[0][0], '/migrate/preview'); assert.equal(sent[0][1].fileName, 'policy.xlsx'); assert.equal(sent[0][1].fieldMap, undefined);
  assert.match(page(), /> 30 days/, 'what was not read is what is shown first'); assert.doesNotMatch(page(), /Nothing unmapped/); assert.doesNotMatch(page(), /tables to read/);
  // the role of a column is told, and the file is read again with it
  const pick = document.querySelector('section[aria-label=Grade] tbody button[aria-label="Score used as: Condition"]') as HTMLButtonElement; assert.match(pick?.textContent || '', /Condition/, 'a role for each column');
  await act(async () => { pick.click(); }); await act(async () => { (Array.from(document.querySelectorAll('section[aria-label=Grade] tbody button')).find(o => o.textContent === 'Note') as HTMLElement).click(); }); await until(() => sent.length === 2, 'read again');
  assert.deepEqual(sent[1][1].fieldMap.tables['Grade!A1'].roles, ['note', null], 'only what the person chose is said; the other column stays a guess');
  const name = Array.from(document.querySelectorAll('input')).find(i => i.type === 'text' || !i.type) as HTMLInputElement; await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(name, 'Lending'); name.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await press('Create project'); await until(() => sent.length === 3, 'made'); assert.equal(sent[2][0], '/migrate/import'); assert.equal(sent[2][1].name, 'Lending'); assert.ok(sent[2][1].fieldMap.tables['Grade!A1']); await until(() => /Open product/.test(page()), 'the product that was made');
});

const open = async (t: any, answer: (b: any) => Promise<any>) => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); const sent: any[] = [];
  (api as any).get = async (u: string) => (u === '/migrate/ai' ? { connected: false } : /projects\/p9/.test(u) ? { projectId: 'p9', topics: [] } : []); (api as any).post = (url: string, b: any) => { sent.push([url, b]); return url === '/migrate/import' ? Promise.resolve({ projectId: 'p9', topics: [], summary: read().summary }) : answer(b); };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }); const root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); }); await act(async () => { root.render(frame(qc, {}, '/projects/import', <Page />)); }); await wait(); return sent;
};
const later = () => { let yes: (v: any) => void = () => {}, no: (e: any) => void = () => {}; const p = new Promise<any>((a, b) => { yes = a; no = b; }); return { p, yes, no }; };
const used = (name: string) => Array.from(document.querySelectorAll('section[aria-label=Grade] tbody button')).find(b => b.getAttribute('aria-label')?.startsWith(`${name} used as`))?.textContent;
const choose = async (name: string, role: string) => { await act(async () => { (Array.from(document.querySelectorAll('section[aria-label=Grade] tbody button')).find(b => b.getAttribute('aria-label')?.startsWith(`${name} used as`)) as HTMLElement).click(); }); await act(async () => { (Array.from(document.querySelectorAll('section[aria-label=Grade] tbody button')).find(o => o.textContent === role && !o.getAttribute('aria-label')) as HTMLElement).click(); }); await wait(); };

test('the message and the tables are those of the file dropped last, whichever is read first', async t => {
  const slow: Record<string, ReturnType<typeof later>> = { 'a.xlsx': later(), 'c.xlsx': later() };
  const sent = await open(t, async b => { if (slow[b.fileName]) return slow[b.fileName].p; if (b.fileName === 'b.xlsx') throw new Error('b.xlsx could not be opened'); return read(); });
  await drop('a.xlsx'); await until(() => sent.length === 1, 'a is sent'); await drop('b.xlsx'); await until(() => /b.xlsx could not be opened/.test(page()), 'b failed');
  await act(async () => { slow['a.xlsx'].yes(read()); }); await wait(); assert.match(page(), /b.xlsx could not be opened/); assert.doesNotMatch(page(), /4 test cases/); assert.equal(button('Create project').disabled, true);
  await drop('c.xlsx'); await until(() => sent.length === 3, 'c is sent'); await drop('d.xlsx'); await until(() => /4 test cases/.test(page()), 'd is read');
  await act(async () => { slow['c.xlsx'].no(new Error('c.xlsx could not be opened')); }); await wait(); assert.doesNotMatch(page(), /could not be opened/); assert.match(page(), /4 test cases/);
});

test('a large file that is still being loaded does not take the place of the one dropped after it', async t => {
  const Real = (globalThis as any).FileReader; (globalThis as any).FileReader = class extends Real { readAsDataURL(f: File) { setTimeout(() => super.readAsDataURL(f), f.name === 'large.xlsx' ? 200 : 0); } }; t.after(() => { (globalThis as any).FileReader = Real; });
  const sent = await open(t, async () => read()); await drop('large.xlsx'); await drop('small.xlsx'); await until(() => /4 test cases/.test(page()), 'small is read'); await wait(300);
  assert.deepEqual(sent.map(x => x[1].fileName), ['small.xlsx']); assert.match(page(), /small.xlsx \(/);
});

test('a change that could not be read is not made; what is on the page is', async t => {
  let down = false; const sent = await open(t, async () => { if (down) throw new Error('The server did not answer'); return read(); });
  await drop('policy.xlsx'); await until(() => /4 test cases/.test(page()), 'read'); down = true;
  await choose('Score', 'Result'); await until(() => /The server did not answer/.test(page()), 'the failure is said'); assert.equal(used('Score'), 'Condition');
  await press('Create project'); await until(() => sent.some(x => x[0] === '/migrate/import'), 'made'); assert.equal(sent.at(-1)[1].fieldMap, undefined, 'the change nobody saw is not taken along');
});

test('a field map counts once the file was read with it', async t => {
  let down = false; const sent = await open(t, async () => { if (down) throw new Error('The server did not answer'); return read({ tables: undefined }); });
  const map = async () => { const i = document.querySelectorAll('input[type=file]')[1]; Object.defineProperty(i, 'files', { value: [new w.File(['{"inputs":[1]}'], 'map.json')], configurable: true }); await act(async () => { i.dispatchEvent(new w.Event('change', { bubbles: true })); }); await wait(); };
  await drop('policy.dmn'); await until(() => /Mapping report/.test(page()), 'read'); down = true; await map(); await until(() => /The server did not answer/.test(page()), 'the failure is said'); assert.doesNotMatch(page(), /Field map: map.json/);
  down = false; await map(); await until(() => /Field map: map.json \(1 inputs/.test(page()), 'read with it'); await press('Create project'); await until(() => sent.at(-1)[0] === '/migrate/import', 'made'); assert.deepEqual(sent.at(-1)[1].fieldMap, { inputs: [1] });
});

test('each column that is chosen is kept beside those chosen before', async t => {
  const sent = await open(t, async () => read()); await drop('policy.xlsx'); await until(() => /4 test cases/.test(page()), 'read');
  await choose('Score', 'Note'); await until(() => sent.length === 2, 'read again'); await choose('Grade', 'Result'); await until(() => sent.length === 3, 'and again');
  assert.deepEqual(sent.slice(1).map(x => x[1].fieldMap.tables['Grade!A1'].roles), [['note', null], ['note', 'then']]);
});
