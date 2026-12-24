// npx tsx --test src/components/topic/Limits.test.tsx
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' }); const w = dom.window as any;
Object.assign(globalThis, { React, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, ResizeObserver: class { observe() {} disconnect() {} }, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });
after(() => dom.window.close());
const settle = () => act(() => new Promise<void>(r => setTimeout(r, 20)));
const until = async (so: () => boolean, what: string) => { for (let i = 0; i < 500 && !so(); i++) await settle(); assert.ok(so(), what); };
const button = (name: string) => Array.from(document.querySelectorAll('button')).reverse().find(b => (b.getAttribute('aria-label') || b.textContent) === name)!;
const press = async (name: string) => { await until(() => !!button(name) && !button(name).disabled, `a button ${name}`); await act(async () => { button(name).click(); }); await settle(); };

test('a limit is tried, saved as it was typed, sent with a reason, and ended after a question', async t => {
  const { createRoot } = await import('react-dom/client'); const { api } = await import('@/lib/api'); const { Limits } = await import('./Limits');
  const live = { name: 'Highest line', when: 'approved_line > 500000', effect: 'record', reason: null, startsAt: '2026-01-01T00:00:30.000Z', owner: 'u1' };
  const row = { id: 'l1', projectId: 'p1', topicId: null, product: null, state: 'Live with changes', live, draft: live, version: 1, ownerName: 'Owner', mayEdit: true, reviewId: null };
  const sent: [string, string, any][] = []; const say = (how: string, answer: any) => async (path: string, body?: any) => { sent.push([how, path, body]); return answer(path); };
  (api as any).get = async (p: string) => (p.startsWith('/limits') ? { rows: [row] } : []); (api as any).patch = say('patch', () => ({ ...row, warnings: [] })); (api as any).del = say('del', () => ({ removed: false, live: true }));
  (api as any).post = say('post', (p: string) => (p === '/limits/try' ? { checked: 40, over: 3, turned: 0, products: [], warnings: ['It always holds'] } : { reviewId: 'r1' }));
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', requireApproval: true, perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  const root = createRoot(document.getElementById('root')!); t.after(async () => { await act(async () => root.unmount()); qc.clear(); });
  await act(async () => { root.render(<QueryClientProvider client={qc}><Limits projectId="p1" /></QueryClientProvider>); });
  await press('Highest line'); await press('Try on live decisions'); await until(() => /3 of the last 40 live decisions broke it/.test(document.body.textContent!), 'what it would have done'); assert.match(document.body.textContent!, /It always holds/);
  assert.deepEqual(sent.splice(0), [['post', '/limits/try', { when: live.when, effect: 'record', reasonCode: null, projectId: 'p1', topicId: null }]]);
  // a start that is no date is not saved as the one before it
  const start = document.getElementById('lim-start') as HTMLInputElement, first = start.value; const type = (value: string) => act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(start, value); start.dispatchEvent(new w.Event('input', { bubbles: true })); });
  await type('next week'); assert.equal(button('Save').disabled, true); await type(first); assert.equal(button('Save').disabled, false);
  await press('Save'); await until(() => sent.length > 0, 'saved'); assert.deepEqual(sent.splice(0), [['patch', '/limits/l1', { when: live.when, effect: 'record', reasonCode: null, name: 'Highest line', startsAt: live.startsAt }]]);
  await press('More for Highest line'); await press('Send for approval'); await press('Send for approval'); await until(() => sent.length > 0, 'sent'); assert.deepEqual(sent.splice(0), [['post', '/limits/l1/submit', {}]]);
  await press('More for Highest line'); await press('End'); assert.deepEqual(sent, []); await press('End'); await until(() => sent.length > 0, 'ended'); assert.deepEqual(sent.splice(0), [['del', '/limits/l1', undefined]]);
});
