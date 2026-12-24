// npx tsx --test src/components/segments/Segments.test.tsx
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
const type = async (id: string, value: string) => { const el = document.getElementById(id) as HTMLInputElement; await act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new w.Event('input', { bubbles: true })); }); };
const cells = () => Array.from(document.querySelectorAll('tbody tr')).map(r => Array.from(r.children).map(c => c.textContent));

async function show(t: any, children: React.ReactNode, qc = new QueryClient()) {
  const { createRoot } = await import('react-dom/client'); const root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); }); await act(async () => { root.render(<QueryClientProvider client={qc}>{children}</QueryClientProvider>); });
}

test('a segment is edited with its untouched conditions as they were, and deleted after a question', async t => {
  const { api } = await import('@/lib/api'); const { SegmentList } = await import('./Segments'); const sent: [string, string, any][] = [];
  const row = { id: 's1', name: 'Young', rules: [{ field: 'age', op: 'lt', value: 30 }, { field: 'existing', op: 'eq', value: true }], updatedAt: '2026-01-01T00:00:00.000Z' };
  (api as any).get = async (p: string) => (p.startsWith('/platform/segments') ? [row] : []); (api as any).patch = async (p: string, b: any) => { sent.push(['patch', p, b]); return row; }; (api as any).del = async (p: string) => { sent.push(['del', p, undefined]); return {}; };
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(['tenant'], { role: 'MEMBER', requireApproval: true, perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  await show(t, <SegmentList projectId="p1" head={h => <>{h.primary}</>} />, qc);
  await until(() => /age less than 30 and existing is yes/.test(document.body.textContent!), 'the condition in words'); assert.ok(button('Add segment'));
  await press('Young'); await type('sg-name', 'Under 25'); await type('sg-a-0', '25'); await press('Save'); await until(() => sent.length > 0, 'saved');
  assert.deepEqual(sent.splice(0), [['patch', '/platform/segments/s1', { name: 'Under 25', rules: [{ field: 'age', op: 'lt', value: '25' }, row.rules[1]] }]]);
  await press('More for Young'); await press('Delete'); assert.deepEqual(sent, []); await press('Delete'); await until(() => sent.length > 0, 'deleted'); assert.deepEqual(sent, [['del', '/platform/segments/s1', undefined]]);
});

test('the figures of a run: in the segment and outside it for each version, and nothing where they are too few', async t => {
  const { RunSegments } = await import('./Segments');
  const run = { lineField: 'limit', summary: { versions: [{ label: 'v1' }, { label: 'v2' }], segments: [{ field: 'channel', rows: [{ value: 'web', n: 5, rates: [1, 1] }] },
    { field: 'segment:s1', name: 'Young', rows: [{ value: 'Young', n: 1200, rates: [0.5, 0.25], avgLines: [1000, null] }, { value: 'All others', n: 10, rates: [1, 0], avgLines: [5, 6] }] }, { field: 'segment:s2', name: 'Rare', rows: [], few: true }] } };
  await show(t, <RunSegments run={run} />);
  assert.deepEqual(cells(), [['Young', '1,200', '50.0%', '1,000', '25.0%', '—'], ['Not in Young', '10', '100.0%', '5', '0.0%', '6'], ['Rare', 'Too few to show', '', '', '', '']]);
});

test('the live figures say what is not counted yet and what is too few', async t => {
  const { LiveSegments } = await import('./Segments'); const none = { n: null, share: null, approvalRate: null, avgLimit: null, errors: null, base: null, since: null, few: false };
  await show(t, <LiveSegments rows={[{ id: 'a', name: 'Young', n: 40, share: 0.4, approvalRate: 0.5, avgLimit: 2000, errors: 0, base: { n: 10, share: 0.1, approvalRate: 0.6, avgLimit: 1, errors: 0 }, since: null, few: false }, { ...none, id: 'b', name: 'New' }, { ...none, id: 'c', name: 'Rare', few: true }]} />);
  assert.deepEqual(cells(), [['Young', '40', '40.0%', '10.0%', '50.0%', '60.0%', '2,000'], ['NewNot counted yet', '—', '—', '—', '—', '—', '—'], ['RareToo few to show', '—', '—', '—', '—', '—', '—']]);
});
