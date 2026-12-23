// npx tsx "src/app/(app)/projects/[projectId]/approvals/product-cases.test.tsx"   (without --test, which reads the brackets as a pattern)
import { after, test } from 'node:test';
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

after(() => dom.window.close());
/** Opens the request on a rule whose cases, at `of` or its own, are old until they ran a second time for the page. */
async function open(t: any, tests: any, block: string, from: string, o: { type?: string; asks?: 'editor' | 'reader' } = {}) {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: ApprovalsPage } = await import('./page');
  document.body.innerHTML = '<main><div id="root"></div></main>'; const type = o.type || 'rule', sent: string[] = [], bodies: any[] = []; let ran = false; let done = () => {}; const run = new Promise<void>(r => { done = r; });
  const gate = () => ({ canApprove: ran, blocks: ran ? [] : [block], tests: { total: 2, passed: ran ? 2 : 0, old: ran ? 0 : 2, ...tests } });
  (api as any).get = async (path: string) => (path.endsWith('/gate') ? gate() : path.includes('/journey/') || path.includes('/topics/') ? null : path.endsWith(`/target/${type}/step`) && !tests.of ? ['a', 'b'].map(id => ({ id, name: `case ${id}`, lastStatus: ran ? 'PASS' : 'FAIL' })) : []);
  (api as any).post = async (path: string, body: any) => { sent.push(path); if (path.includes('/target/')) bodies.push(body);
    // the server starts no run by itself that writes or sends: it answers that somebody has to ask for it
    if (o.asks && path.includes(from)) { if (body.unasked) return { asks: true, mayRun: o.asks === 'editor', total: 0, passed: 0, results: [] }; await run; ran = true; return {}; }
    if (path.includes(from) && sent.filter(p => p.includes('/target/')).length === 2) { await run; ran = true; } return {}; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: true } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }); qc.setQueryData([type === 'decision_flow' ? 'flow' : 'rule', 'step'], { id: 'step', type: 'SCRIPT', topicId: 't1' });
  qc.setQueryData(['reviews', 'p1'], [{ id: 'r1', targetType: type, targetId: type === 'topic' ? 't1' : 'step', projectId: 'p1', title: 'Limit', status: 'PENDING', submittedBy: 'ann@example.com', createdAt: '2024-01-01T00:00:00Z', snapshot: { type: 'SCRIPT', definition: { source: 'return 1' }, live: null } }]);
  const root = createRoot(document.getElementById('root')!); const settle = () => act(() => new Promise<void>(r => setTimeout(r, 60)));
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams('review=r1')}>
    <QueryClientProvider client={qc}><ApprovalsPage /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); }); await settle(); await settle();
  return { sent, bodies, settle, finish: async () => { done(); await settle(); await settle(); } };
}

test('a rule without cases of its own: the cases of its product run on the change once, and their count is shown', async t => {
  const { sent, finish } = await open(t, { of: { type: 'topic', id: 't1' } }, '2 of 2 test cases of the product were not run on this change yet', '/target/topic/');
  assert.match(document.body.textContent!, /Running the test cases of the product on this change/); assert.equal(document.getElementById('rv-blocks'), null);
  await finish();
  assert.match(document.body.textContent!, /test cases of the product pass/); assert.doesNotMatch(document.body.textContent!, /No test cases|Running the test cases/);
  assert.deepEqual(sent.filter(p => p.includes('/target/')), ['/platform/tests/target/rule/step/run', '/platform/tests/target/topic/t1/run']);
});

test('cases of its own that are old by the time the gate is read run once more by themselves', async t => {
  const { sent, finish } = await open(t, {}, '2 of 2 test cases have to be run once more: their results may be from before the last change', '/target/rule/');
  assert.match(document.body.textContent!, /Running test cases on this change/); assert.doesNotMatch(document.body.textContent!, /case a/); assert.equal(document.getElementById('rv-blocks'), null);
  await finish();
  assert.match(document.body.textContent!, /test cases pass/); assert.doesNotMatch(document.body.textContent!, /Running test cases|run once more/);
  assert.deepEqual(sent.filter(p => p.includes('/target/')), ['/platform/tests/target/rule/step/run', '/platform/tests/target/rule/step/run']);
});

const button = () => Array.from(document.querySelectorAll('button')).find(b => /^Run the test cases/.test(b.textContent!));
for (const [type, of, from] of [['rule', true, '/target/topic/'], ['decision_flow', false, '/target/decision_flow/'], ['topic', true, '/target/topic/']] as const) test(`cases that write or send do not run on opening the request of a ${type}: a button runs them once`, async t => {
  const block = of ? '2 of 2 test cases of the product were not run on this change yet' : '2 of 2 test cases have to be run once more: their results may be from before the last change';
  const { sent, bodies, settle, finish } = await open(t, of ? { of: { type: 'topic', id: 't1' } } : {}, block, from, { type, asks: 'editor' }); await settle();
  assert.ok(bodies.length); assert.ok(bodies.every(b => b.unasked === true), 'a run nobody asked for says so'); assert.ok(bodies.every(b => b.request === 'r1'), 'on what goes live with this request');
  assert.match(document.getElementById('rv-blocks')!.textContent!, new RegExp(block)); assert.equal(button()?.textContent, `Run the test cases${of ? ' of the product' : ''}, which write to or call another system`); assert.match(document.body.textContent!, /0 of 2 test cases/);
  const before = sent.filter(p => p.includes('/target/')).length; await act(async () => button()!.click()); await settle(); assert.equal(button(), undefined, 'not twice'); assert.match(document.body.textContent!, /Running/); await finish();
  assert.equal(sent.filter(p => p.includes('/target/')).length, before + 1); assert.equal(bodies.at(-1).unasked, undefined); assert.equal(bodies.at(-1).request, 'r1');
  assert.equal(document.getElementById('rv-blocks'), null); assert.equal(button(), undefined); assert.match(document.body.textContent!, of ? /test cases of the product pass/ : /test cases pass/);
});

test('who may only read has no button for a run that writes or sends', async t => {
  const { bodies } = await open(t, { of: { type: 'topic', id: 't1' } }, '2 of 2 test cases of the product were not run on this change yet', '/target/topic/', { type: 'topic', asks: 'reader' });
  assert.equal(button(), undefined); assert.ok(bodies.every(b => b.unasked)); assert.match(document.getElementById('rv-blocks')!.textContent!, /not run on this change yet/); assert.doesNotMatch(document.body.textContent!, /could not be run/);
});

test('the cases that fail are the ones the server names, not those that fail on the draft of a colleague', async t => {
  const { settle } = await open(t, { old: 0, passed: 1, fails: ['b'] }, 'without the draft of "Rates", which is no part of this request, 1 of 2 test cases fail', '/never/'); await settle();
  const listed = Array.from(document.querySelectorAll('li')).map(l => l.textContent); assert.ok(listed.includes('case b')); assert.ok(!listed.includes('case a')); assert.match(document.body.textContent!, /1 of 2 test cases pass/); assert.match(document.getElementById('rv-blocks')!.textContent!, /without the draft of "Rates"/);
});

/** The list of requests, or one that was decided. */
async function page(t: any, reviews: any[], query: string, o: { get?: (path: string) => any; post?: (path: string) => any } = {}) {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { default: ApprovalsPage } = await import('./page'); document.body.innerHTML = '<main><div id="root"></div></main>';
  (api as any).get = async (path: string) => o.get?.(path) ?? (path.includes('/journey/') || path.includes('/topics/') ? null : []); (api as any).post = async (path: string) => o.post?.(path) ?? {};
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } }); qc.setQueryData(['tenant'], { role: 'ADMIN', perms: { admin: true, integrate: true, write: true, approve: true } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }); qc.setQueryData(['rule', 'step'], { id: 'step', type: 'SCRIPT', topicId: 't1' });
  qc.setQueryData(['reviews', 'p1'], reviews.map(r => ({ targetType: 'rule', targetId: 'step', projectId: 'p1', title: r.id, status: 'PENDING', submittedBy: 'ann@example.com', createdAt: '2024-01-01T00:00:00Z', snapshot: { type: 'SCRIPT', definition: { source: 'return 1' }, live: null }, ...r })));
  const root = createRoot(document.getElementById('root')!); const settle = () => act(() => new Promise<void>(r => setTimeout(r, 60))); t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<AppRouterContext.Provider value={{ push() {}, replace() {} } as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams(query)}><QueryClientProvider client={qc}><ApprovalsPage /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); }); await settle(); await settle();
  return { settle };
}
test('a decided request shows the count it was approved on, not how the cases come out now', async t => {
  const get = (path: string) => (path.endsWith('/target/rule/step') ? ['a', 'b'].map(id => ({ id, name: `case ${id}`, lastStatus: 'FAIL' })) : undefined); const decided = { id: 'r1', status: 'APPROVED', reviewedBy: 'bob@example.com', decidedAt: '2024-01-02T00:00:00Z' };
  await page(t, [{ ...decided, evidence: { counted: { total: 2, passed: 2 } } }], 'review=r1&tab=decided', { get }); assert.match(document.body.textContent!, /2 of 2 test cases pass|2\/2 test cases pass|All 2 test cases pass/); assert.doesNotMatch(document.body.textContent!, /case a/);
  await page(t, [decided], 'review=r1&tab=decided', { get }); assert.match(document.body.textContent!, /No test results were kept/); assert.doesNotMatch(document.body.textContent!, /case a|0 of 2/);
});
test('of several approved at once, one that waits for another of them is approved after it', async t => {
  const done: string[] = [], asked: string[] = []; const { settle } = await page(t, ['caller', 'called', 'never'].map(id => ({ id, targetId: id })), '', { post: path => { const id = path.split('/').at(-2)!; asked.push(id); if (id === 'never' || (id === 'caller' && !done.includes('called'))) throw new Error('Cannot approve: it calls "x", which waits for approval too: approve that one first'); done.push(id); return {}; } });
  await act(async () => { (document.querySelector('[aria-label="Select this page"]') as any).click(); }); await settle(); const go = Array.from(document.querySelectorAll('button')).find(b => /Approve selected/.test(b.textContent!)); assert.ok(go, document.body.textContent!.slice(0, 400)); await act(async () => { go!.click(); }); await settle(); await settle();
  assert.deepEqual(done, ['called', 'caller']); assert.equal(asked.filter(x => x === 'never').length, 3);
});
