// npx tsx "src/app/(app)/projects/import/report.test.tsx"
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

// the page opened from a product: the project and the product are in the address
const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/projects/import?project=p9&product=t9' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, { React, self: w, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, FileReader: w.FileReader, File: w.File, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });
const wait = (ms = 30) => act(async () => { await new Promise(r => setTimeout(r, ms)); });
const page = () => document.body.textContent || '';
const until = async (f: () => any, what: string) => { for (let i = 0; i < 100; i++) { if (f()) return; await wait(); } assert.fail(`${what}: ${page().slice(0, 600)}`); };
// a tab holds its text twice: the bold one keeps the width
const button = (t: string) => Array.from(document.querySelectorAll('button')).find(b => b.textContent === t || b.textContent === t + t) as HTMLButtonElement | undefined;
const press = async (t: string) => { const b = button(t); assert.ok(b, `button ${t}`); await act(async () => { b!.click(); }); await wait(); };
const drop = async (name: string, text: string) => { const i = document.querySelector('input[type=file]') as HTMLInputElement; Object.defineProperty(i, 'files', { value: [new w.File([text], name)], configurable: true }); await act(async () => { i.dispatchEvent(new w.Event('change', { bubbles: true })); }); await wait(); };
after(() => dom.window.close());

const summary = { mapped: 1, partial: 0, unmapped: 0, tables: 0, kinds: {} };
const report = [{ source: 'Cut-off', kind: 'decision table', target: 'Cut-off', status: 'mapped' }];
const compare = { cases: 2, casesAllPass: 1, checks: 4, pass: 3, ms: 10, left: 5, byField: { outcome: { pass: 1, total: 2 } }, groups: { all: { cases: 2, allPass: 1, checks: 4, pass: 3 } },
  byRule: [{ ruleId: 'r1', name: 'Cut-off', kind: 'rule', cases: 2, checks: 4, pass: 3, failed: 1, lines: [{ line: 3, differences: 1 }] }], byReason: [{ code: 'R7', both: 1, onlyOld: 1, onlyNew: 0, rule: 'Cut-off' }],
  skipped: [{ what: 'function Letter', cases: 1, times: 2 }], rows: [{ name: 'case A', checks: 2, pass: 1, diffs: [{ field: 'outcome', got: 'Approve', want: 'Decline' }] }, { name: 'case B', checks: 2, pass: 2, diffs: [] }] };
const open = async (t: any, project: () => Promise<any>) => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); const sent: any[] = [];
  (api as any).get = async (u: string) => (u === '/migrate/ai' ? { connected: false } : u === '/migrate/importers' ? [] : project());
  (api as any).post = async (url: string, b: any) => { sent.push([url, b]); return url === '/migrate/preview' ? { importer: { key: 'x', name: 'X' }, name: 'policy', summary, report, topics: [{ name: 'policy', steps: [] }], reference: [] } : url === '/migrate/import' ? { projectId: 'p9', topics: [{ topicId: 't8', name: 'policy', rules: 1 }], summary } : compare; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }); const root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<AppRouterContext.Provider value={{ replace() {}, push() {}, prefetch() {} } as any}><PathParamsContext.Provider value={{}}><PathnameContext.Provider value="/projects/import"><SearchParamsContext.Provider value={new URLSearchParams() as any}><QueryClientProvider client={qc}><Page /></QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); });
  await wait(); return sent;
};
const imported = async () => ({ projectId: 'p9', topics: [{ id: 't1', name: 'Card', migration: null, compare: null }, { id: 't9', name: 'Loan', migration: { file: 'loan.xml', at: '2026-01-01', summary, report }, compare }] });

test('the report of the product in the address: what differs, by rule and by reason, and what is not run', async t => {
  await open(t, imported); await until(() => /1 of 2 cases match in full/.test(page()), 'the comparison');
  assert.ok(page().indexOf('Loan') < page().indexOf('Card'), 'the product that was asked for comes first'); assert.match(page(), /5 more cases in the file were not run/); assert.match(page(), /function Letter/); assert.equal(button('Create project'), undefined);
  assert.match(page(), /case A/); assert.doesNotMatch(page(), /case B/); await press('By rule'); assert.match(page(), /failed in 1 case/); assert.match(page(), /3 \(1\)/); await press('By reason'); assert.match(page(), /R7/);
});
test('old cases are kept only when that is ticked; another file goes into the same project', async t => {
  const sent = await open(t, imported); await until(() => /match in full/.test(page()), 'the comparison');
  await drop('old.json', '[{"name":"a"}]'); await until(() => sent.length === 1, 'the cases are sent'); assert.deepEqual(sent[0], ['/migrate/topics/t9/compare', { keep: false, cases: [{ name: 'a' }] }]);
  await press('Import another file'); await drop('more.xml', 'x'); await until(() => sent.length === 2 && button('Add to project')?.disabled === false, 'the file is read'); assert.equal(sent[1][0], '/migrate/preview'); assert.equal(sent[1][1].projectId, 'p9');
  await press('Add to project'); await until(() => sent.length === 3, 'added'); assert.equal(sent[2][0], '/migrate/import'); assert.equal(sent[2][1].projectId, 'p9');
});
test('a project that cannot be read says so', async t => {
  await open(t, async () => { throw new Error('Project not found'); }); await until(() => /Project not found/.test(page()), 'the reason');
});
