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
  assert.ok(bodies.length); assert.ok(bodies.every(b => b.unasked === true), 'a run nobody asked for says so'); assert.equal(bodies[0].request, type === 'topic' ? true : undefined);
  assert.match(document.getElementById('rv-blocks')!.textContent!, new RegExp(block)); assert.equal(button()?.textContent, `Run the test cases${of ? ' of the product' : ''}, which write to or call another system`); assert.match(document.body.textContent!, /0 of 2 test cases/);
  const before = sent.filter(p => p.includes('/target/')).length; await act(async () => button()!.click()); await settle(); assert.equal(button(), undefined, 'not twice'); assert.match(document.body.textContent!, /Running/); await finish();
  assert.equal(sent.filter(p => p.includes('/target/')).length, before + 1); assert.equal(bodies.at(-1).unasked, undefined); assert.equal(bodies.at(-1).request, type === 'topic' ? true : undefined);
  assert.equal(document.getElementById('rv-blocks'), null); assert.equal(button(), undefined); assert.match(document.body.textContent!, of ? /test cases of the product pass/ : /test cases pass/);
});

test('who may only read has no button for a run that writes or sends', async t => {
  const { bodies } = await open(t, { of: { type: 'topic', id: 't1' } }, '2 of 2 test cases of the product were not run on this change yet', '/target/topic/', { type: 'topic', asks: 'reader' });
  assert.equal(button(), undefined); assert.ok(bodies.every(b => b.unasked)); assert.match(document.getElementById('rv-blocks')!.textContent!, /not run on this change yet/); assert.doesNotMatch(document.body.textContent!, /could not be run/);
});
