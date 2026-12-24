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
const open = async (t: any, project: () => Promise<any>, read: any = {}) => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); const sent: any[] = [];
  (api as any).get = async (u: string) => (u === '/migrate/ai' ? { connected: false } : u === '/migrate/importers' ? [] : project());
  (api as any).post = async (url: string, b: any) => { sent.push([url, b]); return url === '/migrate/pairs' ? { words: [{ term: 'Age', path: 'age', type: 'number' }, { term: 'Limit', path: 'limit', type: 'money' }], pairs: [{ word: 'age', legacy: 'App.Age', score: 1 }] } : url === '/migrate/preview' ? { importer: { key: 'x', name: 'X' }, name: 'policy', summary, report, topics: [{ name: 'policy', steps: [] }], reference: [], ...read } : url === '/migrate/import' ? { projectId: 'p9', topics: [{ topicId: 't8', name: 'policy', rules: 1 }], summary } : compare; };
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
test('an import is signed off for its results; what is returned says what has to change', async t => {
  let signoff: any = null; const project = async () => { const d: any = await imported(); d.topics[1].signoff = signoff; d.topics[1].canSign = true; return d; };
  const sent = await open(t, project); await until(() => /Not signed off/.test(page()), 'no sign-off yet'); assert.ok(button('Download report')); await press('Sign off');
  const box = () => document.querySelector('[role=dialog]') as HTMLElement; const pick = async (says: string) => { await act(async () => { (box().querySelector('button[aria-label^="Decision"]') as HTMLElement).click(); }); await act(async () => { (Array.from(box().querySelectorAll('button')).find(b => b.textContent === says && !b.getAttribute('aria-label')) as HTMLElement).click(); }); };
  const submit = () => Array.from(box().querySelectorAll('button')).find(b => b.textContent === 'Sign off') as HTMLButtonElement; assert.equal(submit().disabled, true, 'nothing is chosen for the person');
  await pick('Returned'); assert.equal(submit().disabled, true, 'a reason is asked'); const note = box().querySelector('textarea')!; await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype, 'value')!.set!.call(note, 'The limit differs'); note.dispatchEvent(new w.Event('input', { bubbles: true })); });
  assert.equal(submit().disabled, false); signoff = { decision: 'returned', note: 'The limit differs', by: 'b@x', at: '2026-01-02T00:00:00Z', current: true }; await act(async () => { submit().click(); }); await until(() => /Returned/.test(page()) && !box(), 'the sign-off is shown');
  assert.deepEqual(sent.at(-1), ['/migrate/topics/t9/signoff', { decision: 'returned', note: 'The limit differs' }]); assert.match(page(), /b@x/);
});
test('a sign-off for other results says so, and who may not sign off has no button', async t => {
  await open(t, async () => { const d: any = await imported(); d.topics[1].signoff = { decision: 'accepted', note: null, by: 'b@x', at: '2026-01-02T00:00:00Z', current: false }; return d; });
  await until(() => /The results changed since the sign-off/.test(page()), 'the sign-off is old'); assert.equal(button('Sign off'), undefined);
});
test('the names of the old system are paired with the words of the project, and the file is read again with the pairs', async t => {
  const sent = await open(t, imported, { fields: [{ path: 'App.Age', type: 'number' }, { path: 'Out.Limit', type: 'number' }], fieldsLeft: 0 }); const previews = () => sent.filter(x => x[0] === '/migrate/preview'); const box = () => document.querySelector('section[aria-label=Fields]')!;
  await until(() => /match in full/.test(page()), 'the comparison'); await press('Import another file'); await drop('more.xml', 'x'); await until(() => /Fields · 1 of 2 paired/.test(page()), 'the pairs'); assert.match(box().textContent || '', /Suggested/); assert.equal(previews()[0][1].fieldMap, undefined, 'a suggestion is not used by itself');
  const limit = box().querySelector('input[aria-label="Legacy name of Limit"]') as HTMLInputElement; await act(async () => { limit.focus(); }); await wait(); const option = Array.from(box().querySelectorAll('[role=option]')).find(o => o.textContent === 'Out.Limit') as HTMLElement; assert.ok(option, 'the names of the file are offered'); await act(async () => { option.click(); }); await wait(200);
  await act(async () => { (box().querySelector('button[aria-label="Limit used as: Input"]') as HTMLElement).click(); }); await act(async () => { (Array.from(box().querySelectorAll('button')).find(b => b.textContent === 'Answer' && !b.getAttribute('aria-label')) as HTMLElement).click(); }); assert.equal(previews().length, 1);
  await press('Use these pairs'); await until(() => previews().length === 2 && button('Use these pairs')?.disabled === true, 'read again'); const map = { inputs: [{ from: 'age', to: 'App.Age' }], outputs: [{ to: 'limit', from: 'Out.Limit' }] }; assert.deepEqual(previews()[1][1].fieldMap, map);
  await press('Add to project'); await until(() => sent.at(-1)[0] === '/migrate/import', 'added'); assert.deepEqual(sent.at(-1)[1].fieldMap, map, 'the import takes the same pairs');
});
