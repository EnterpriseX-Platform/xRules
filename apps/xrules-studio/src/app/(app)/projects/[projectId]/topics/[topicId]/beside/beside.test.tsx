// npx tsx "src/app/(app)/projects/[projectId]/topics/[topicId]/beside/beside.test.tsx"   (without --test, which reads the brackets as a pattern)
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
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  const show = async (role: string) => { await act(async () => root.unmount()); qc.clear(); root = createRoot(document.getElementById('root')!);
    for (const [k, v] of [[['tenant'], { role: 'MEMBER', slug: 'acme', perms: {}, access: null }], [['project', 'p1'], { id: 'p1', myRole: role }], [['access'], { teams: [] }]] as any[]) { qc.setQueryDefaults(k, { staleTime: Infinity }); qc.setQueryData(k, v); }
    await act(async () => { root.render(frame(qc, { projectId: 'p1', topicId: 't1' }, '/p/p1/topics/t1/beside', <Page />)); }); await until(() => /The old system goes on deciding|What differs/.test(page()), 'the page'); };

  await show('EDITOR'); assert.match(page(), /The old system goes on deciding/); await press('Start');
  const box = (id: string) => document.getElementById(id) as HTMLInputElement; const type = (id: string, v: string) => act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(box(id), v); box(id).dispatchEvent(new w.Event('input', { bubbles: true })); });
  await type('bs-t0', 'RESULT_CD'); await type('bs-o0', 'decision'); await type('bs-v0', 'A = Approve, D = Decline'); assert.ok(box('bs-t1'), 'an empty line for the next name');
  await act(async () => { (Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent === 'Start') as HTMLButtonElement).click(); }); await until(() => sent.length === 1, 'started');
  assert.deepEqual(sent[0], ['/shadow/topics/t1/start', { pairs: [{ theirs: 'RESULT_CD', ours: 'decision', tolerance: undefined, values: { A: 'Approve', D: 'Decline' } }], ignore: [], keepDays: 90 }]);
  await until(() => /What differs/.test(page()), 'running'); assert.match(page(), /300 requests, 93\.3% with the same answer/); for (const x of ['To look at (14)', 'To fix (2)', 'Accepted (3)', 'No decision (1)']) assert.ok(page().includes(x), x); assert.match(page(), /What differs/); assert.doesNotMatch(page(), /Nothing is left/); await until(() => /decision: Decline → Refer/.test(page()), 'the requests'); assert.equal(document.querySelectorAll('[data-kind=primary]').length, 1);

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

const overview = (over: any = {}, r: any = run) => ({ run: r, totals: { ...totals, ...over }, days: [{ day: '2026-12-02', ...totals, ...over }], patterns: [], fields: [] });
const type = (id: string, v: string) => act(async () => { const b = document.getElementById(id)!; Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(b, v); b.dispatchEvent(new w.Event('input', { bubbles: true })); });
const inDialog = async (t: string) => { await act(async () => { (Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent === t || b.getAttribute('aria-label') === t) as HTMLButtonElement).click(); }); await wait(); };
const menu = async (t: string) => { await act(async () => { (Array.from(document.querySelectorAll('button[aria-haspopup=menu]'))[0] as HTMLButtonElement).click(); }); await act(async () => { (Array.from(document.querySelectorAll('[role=menuitem]')).find(b => b.textContent === t) as HTMLButtonElement).click(); }); await wait(); };
/** The page with a server made of three functions. `news` is the look every 30 seconds. */
const open = async (t: any, s: { view: () => any; rows?: (page: number) => any; post?: (u: string, b: any) => any }) => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: Page } = await import('./page'); const sent: any[] = []; const asked: string[] = [];
  (api as any).get = async (u: string) => { asked.push(u); return u === '/platform/topics/t1' ? topic : /\/rows/.test(u) ? (s.rows || (() => ({ total: 1, page: 0, size: 50, rows: [row] })))(Number(/page=(\d+)/.exec(u)![1])) : /^\/shadow/.test(u) ? s.view() : []; };
  (api as any).post = (api as any).put = async (u: string, b: any) => { sent.push([u, b]); return s.post ? s.post(u, b) : {}; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } }); const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  for (const [k, v] of [[['tenant'], { role: 'MEMBER', slug: 'acme', perms: {}, access: null }], [['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }], [['access'], { teams: [] }]] as any[]) { qc.setQueryDefaults(k, { staleTime: Infinity }); qc.setQueryData(k, v); }
  await act(async () => { root.render(frame(qc, { projectId: 'p1', topicId: 't1' }, '/p/p1/topics/t1/beside', <Page />)); }); await until(() => /Running since/.test(page()), 'the page');
  return { sent, asked, news: async () => { await act(async () => { await qc.invalidateQueries({ queryKey: ['beside', 't1'] }); }); await wait(); } };
};
const some = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ ...row, id: `r${from + i}`, key: `OLD-${from + i}` }));

test('settling the last page opens the one that is now the last', async t => {
  let left = 70; const s = await open(t, { view: () => overview({ open: left }), rows: p => ({ total: left, page: p, size: 50, rows: some(p * 50, Math.max(0, Math.min(50, left - p * 50))) }), post: () => { left = 50; return { requests: 20 }; } });
  await until(() => /1–50 of 70/.test(page()), 'the first page'); await press('Next'); await until(() => /51–70 of 70/.test(page()), 'the last page');
  await press('Choose OLD-50'); await press('XRules is right'); await inDialog('Save'); await until(() => s.sent.length === 1 && /OLD-49/.test(page()), 'the page before'); assert.doesNotMatch(page(), /Nothing is left/);
});

test('requests that come in are listed with the numbers, and the list stays still while some are being chosen', async t => {
  let n = 0; const s = await open(t, { view: () => overview({ total: 5 + n, same: 5, settled: 0, tofix: 0, failed: 0, open: n }), rows: () => ({ total: n, page: 0, size: 50, rows: some(0, n) }) });
  await until(() => /Nothing is left to look at/.test(page()), 'none yet'); assert.equal(s.asked.filter(u => /rows/.test(u)).length, 1, 'read once');
  n = 2; await s.news(); await until(() => /OLD-1/.test(page()), 'the new ones'); assert.doesNotMatch(page(), /Nothing is left/);
  await press('Choose OLD-1'); n = 3; await s.news(); assert.doesNotMatch(page(), /OLD-2/); await press('Choose OLD-1'); await until(() => /OLD-2/.test(page()), 'when nothing is chosen');
});

test('an upload goes on behind a closed dialog and no second one starts beside it', async t => {
  let go: (() => void)[] = []; const s = await open(t, { view: () => overview(), post: (u, b) => (/file$/.test(u) ? { items: Array.from({ length: 450 }, (_, i) => ({ input: { a: i }, answer: { b: 1 } })) } : new Promise(r => { go.push(() => r({ kept: b.items.length, same: b.items.length, different: 0, failed: 0 })); })) });
  const next = async () => { await until(() => go.length === 1, 'a part is on its way'); await act(async () => { go.splice(0)[0](); }); await wait(); };
  await press('Upload old decisions'); await drop('old.xlsx'); await next(); await until(() => /200 of 450 requests answered/.test(page()), 'under way');
  await inDialog('Close'); await press('Upload old decisions'); assert.match(page(), /200 of 450 requests answered/); assert.doesNotMatch(page(), /Stopped after/);
  await drop('old.xlsx'); assert.equal(s.sent.filter(x => /file$/.test(x[0])).length, 1, 'one upload');
  await inDialog('Close'); await next(); await next(); await press('Upload old decisions'); assert.match(page(), /450 requests: 450 the same/, 'how it went, also when nobody watched');
  await inDialog('Close'); await press('Upload old decisions'); assert.doesNotMatch(page(), /450 the same/); assert.match(page(), /under Decided/);
});

test('a request that is refused is named by its place in the file', async t => {
  await open(t, { view: () => overview(), post: (u, b) => { if (/file$/.test(u)) return { items: Array.from({ length: 450 }, (_, i) => ({ input: { a: i }, answer: {} })) }; if (b.items[0].input.a === 200) throw Object.assign(new Error('Request 50: "answer" is missing'), { status: 400 }); return { kept: b.items.length, same: b.items.length, different: 0, failed: 0 }; } });
  await press('Upload old decisions'); await drop('old.xlsx'); await until(() => /Stopped after 200 of 450/.test(page()), 'stopped'); assert.match(page(), /Request 250: "answer" is missing/);
});

test('a failed look for news leaves what is being typed', async t => {
  let down = false; const s = await open(t, { view: () => { if (down) throw new Error('The server did not answer'); return overview(); } });
  await menu('Names and words'); await type('bs-t0', 'RESULT_CD'); down = true; await s.news(); await until(() => /The server did not answer/.test(page()), 'the failure is said');
  assert.equal((document.getElementById('bs-t0') as HTMLInputElement)?.value, 'RESULT_CD'); assert.match(page(), /What differs|Requests/);
});

test('names and words are saved as written or not at all', async t => {
  const kept = { A: 'Approve, with conditions', 'B=1': 'x' }; const s = await open(t, { view: () => overview({}, { ...run, pairs: [{ theirs: 'RESULT_CD', ours: 'decision', values: kept }] }) });
  await menu('Names and words'); const refused = async (id: string, v: string, why: RegExp) => { await type(id, v); await inDialog('Save'); assert.match(page(), why); assert.equal(s.sent.length, 0); };
  await refused('bs-n1', '5', /Line 2 has no name of the old system/); await type('bs-t1', 'LIMIT');
  await refused('bs-n1', '0,5', /LIMIT: "0,5" is not a number of 0 or more/); await type('bs-n1', '1,000'); await refused('bs-v1', 'A: Approve, D: Decline', /LIMIT: write the words as A = Approve, D = Decline/);
  await type('bs-v1', ''); await inDialog('Save'); await until(() => s.sent.length === 1, 'saved');
  assert.deepEqual(s.sent[0][1].pairs, [{ theirs: 'RESULT_CD', ours: 'decision', tolerance: undefined, values: kept }, { theirs: 'LIMIT', ours: 'LIMIT', tolerance: 1000, values: {} }]);
});

test('test cases made of requests say which personal data stays in them, of the request or of the results', async t => {
  let kept = ['applicant.phone', 'full_name']; const s = await open(t, { view: () => overview(), post: () => ({ created: 1, updated: 0, kept }) }); const add = async () => { await until(() => /OLD-1/.test(page()), 'the requests'); await press('Choose OLD-1'); await press('Add to test cases'); };
  await add(); await until(() => /1 test cases are kept/.test(page()), 'kept'); assert.match(page(), /kept with the product\. Personal data stays in them: applicant\.phone, full_name\. Open Test/); assert.deepEqual(s.sent[0], ['/shadow/topics/t1/cases', { ids: ['r1'] }]);
  kept = []; await add(); await until(() => !/Personal data/.test(page()), 'nothing personal'); assert.match(page(), /kept with the product\. Open Test/);
});

test('how often both agree by result and by rule, and what the old system answers in another way', async t => {
  let baselineAt: string | null = null; const rates = { byField: [{ field: 'limit', total: 200, same: 150 }, { field: 'decision', total: 200, same: 200 }], byRule: [{ ruleId: 'r7', name: 'Pricing', kind: 'rule', total: 200, same: 150 }, { ruleId: null, name: 'No rule gives it', kind: null, total: 200, same: 200 }], counted: 200, moved: 1 };
  const moved = { ...row, id: 'm1', key: 'OLD-9', changes: [{ field: 'limit', was: 5, now: 6 }] }; const s = await open(t, { view: () => ({ ...overview({}, { ...run, baselineAt }), ...rates }), rows: () => ({ total: 1, page: 0, size: 50, rows: [baselineAt ? moved : row] }),
    post: () => ({ baselineAt, requests: 300 }) });
  assert.match(page(), /By result200 of 299 requests/); assert.match(page(), /limit20075\.0%50/); assert.match(page(), /decision200100%0/); assert.match(page(), /Pricing20075\.0%50/); assert.match(page(), /No rule gives it/); assert.equal(document.querySelector('a[href$="/rules/r7"]')?.textContent, 'Pricing'); assert.doesNotMatch(page(), /Old answer changed/);
  await press('limit'); await until(() => /limit differs/.test(page()), 'the requests with that result'); assert.ok(s.asked.some(u => /show=open&page=0&field=limit$/.test(u)));

  await menu('Set baseline'); assert.equal(s.sent.length, 0, 'asked first'); baselineAt = '2026-12-05T00:00:00Z'; await inDialog('Set baseline'); await until(() => /Old answer changed \(1\)/.test(page()), 'the list'); assert.deepEqual(s.sent[0], ['/shadow/topics/t1/baseline', {}]); assert.equal(document.querySelector('[role=dialog]'), null);
  await act(async () => { (Array.from(document.querySelectorAll('button')).find(b => /^Old answer changed/.test(b.textContent || '')) as HTMLButtonElement).click(); }); await until(() => /limit: 5 → 6/.test(page()), 'the change'); assert.match(page(), /Baseline → now/);
});

test('the steps of a request are run when asked for, and say when the answer is another one now', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { Steps } = await import('./Match'); const sent: string[] = [];
  (api as any).post = async (u: string) => { sent.push(u); return { error: null, sameAsKept: false, steps: [{ seq: 1, nodeId: 'r7', kind: 'step', label: 'Pricing step', status: 'ok', output: { limit: 5 } }] }; };
  const qc = new QueryClient(); const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<QueryClientProvider client={qc}><Steps at="/shadow/topics/t1" id="r1" /></QueryClientProvider>); }); assert.equal(sent.length, 0);
  await press('Show steps'); await until(() => /Pricing step/.test(page()), 'the steps'); assert.deepEqual(sent, ['/shadow/topics/t1/rows/r1/trace']); assert.match(page(), /another answer now/);
});
