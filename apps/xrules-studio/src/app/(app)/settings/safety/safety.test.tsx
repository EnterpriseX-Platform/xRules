// npx tsx "src/app/(app)/settings/safety/safety.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

const dom = new JSDOM('<main><div id="root"></div></main>', { url: 'http://localhost/' }); const w = dom.window as any;
w.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollTo = () => {}; w.HTMLElement.prototype.scrollIntoView = () => {};
Object.assign(globalThis, { React, self: w, window: w, document: w.document, localStorage: w.localStorage, HTMLElement: w.HTMLElement, Event: w.Event, CustomEvent: w.CustomEvent, ResizeObserver: class { observe() {} disconnect() {} },
  requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout, IS_REACT_ACT_ENVIRONMENT: true });

test('the days decisions are kept: turning on and shortening are confirmed, keeping longer or all is not', async t => {
  const { createRoot } = await import('react-dom/client'); const { api, tenantApi } = await import('@/lib/api'); const { default: Page } = await import('./page');
  let tenant: any = { role: 'OWNER', slug: 'acme', name: 'Acme', perms: { admin: true }, requireApproval: true, approvalDays: null, keepDecisionsDays: null, decisionsCleanFrom: null }; const sent: any[] = []; const counted: string[] = []; let refuse: string | null = null; let held: any[] = []; let heldAsked = 0;
  (tenantApi as any).current = async () => tenant; (api as any).get = async (u: string) => { if (/audit\/v2\/count/.test(u)) { counted.push(u); return { count: 1234 }; } if (u === '/tenant/decisions-held') { heldAsked++; return held; } return []; };
  (tenantApi as any).update = async (b: any) => { sent.push(b); if (refuse) throw new Error(refuse); tenant = { ...tenant, keepDecisionsDays: b.keepDecisionsDays, decisionsCleanFrom: b.keepDecisionsDays ? new Date(Date.now() + 86_400_000).toISOString() : null }; return tenant; };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } }); let root = createRoot(document.getElementById('root')!);
  t.after(async () => { await act(async () => root.unmount()); qc.clear(); dom.window.close(); });
  const settle = () => act(() => new Promise<void>(r => setTimeout(r, 60)));
  const show = async () => { await act(async () => root.unmount()); qc.clear(); root = createRoot(document.getElementById('root')!);
    await act(async () => { root.render(<AppRouterContext.Provider value={{ push() {}, replace() {}, prefetch() {} } as any}><PathnameContext.Provider value="/settings/safety"><SearchParamsContext.Provider value={new URLSearchParams() as any}><QueryClientProvider client={qc}><Page /></QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></AppRouterContext.Provider>); }); await settle(); };
  const until = async (ok: () => boolean) => { for (let i = 0; i < 50 && !ok(); i++) await settle(); assert.ok(ok()); };
  const box = (id: string) => document.getElementById(id) as HTMLInputElement; const text = () => document.body.textContent || '';
  const type = (id: string, v: string) => act(async () => { Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value')!.set!.call(box(id), v); box(id).dispatchEvent(new w.Event('input', { bubbles: true })); });
  const save = async (days: string) => { await type('keep-days', days); await act(async () => { box('keep-days').closest('form')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
  const change = () => Array.from(document.querySelectorAll('[role=dialog] button')).find(b => b.textContent === 'Change') as HTMLButtonElement;

  await show(); await save('90'); assert.equal(sent.length, 0, 'asked first'); assert.match(text(), /Keep decisions for 90 days\?.*At least 1,234 decisions older than 90 days will be deleted for good, starting in 24 hours/);
  const upTo = Date.parse(decodeURIComponent(counted[0].split('date_lte=')[1])); assert.equal((upTo + 1) % 86_400_000, 0, 'whole days'); assert.ok(Date.now() - upTo >= 90 * 86_400_000);
  assert.equal(change().disabled, true); await type('safety-confirm', 'CHANGE'); await act(async () => { change().click(); }); await settle();
  assert.deepEqual(sent, [{ keepDecisionsDays: 90, confirm: true }]); assert.equal(document.querySelector('[role=dialog]'), null); assert.match(text(), /Decisions older than 90 days are deleted from /);
  await save('365'); assert.deepEqual(sent[1], { keepDecisionsDays: 365 }); await save('30'); assert.match(text(), /Keep decisions for 30 days\?/); assert.equal(sent.length, 2);
  await show(); refuse = 'Decisions are kept for 30 to 3650 days, or for good'; await save('5'); assert.equal(document.querySelector('[role=dialog]'), null); assert.match(document.querySelector('[role=alert]')!.textContent!, /30 to 3650/);
  refuse = null; await save(''); assert.deepEqual(sent.at(-1), { keepDecisionsDays: null }); assert.doesNotMatch(text(), /are deleted from/);

  await type('key-days', '90'); await act(async () => { box('key-days').closest('form')!.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); }); await settle(); assert.deepEqual(sent.at(-1), { apiKeyMaxDays: 90 });
  await save('90 days'); assert.deepEqual(sent.at(-1), { keepDecisionsDays: '90 days' }, 'never sent as no limit');

  heldAsked = 0; tenant = { ...tenant, keepDecisionsDays: 90, decisionsCleanFrom: '2026-01-01T00:00:00.000Z' }; await show(); await until(() => heldAsked > 0); await settle(); assert.doesNotMatch(text(), /simulation still reads/);
  held = [{ id: 'b1', name: 'Lower limit', from: '2025-01-01T00:00:00.000Z', until: '2025-01-08T00:00:00.000Z' }]; await show(); await until(() => /simulation still reads/.test(text())); assert.match(text(), /Some older decisions are kept because a simulation still reads them.*Lower limit: decisions from .*2025.* to .*2025/);
  heldAsked = 0; tenant = { ...tenant, role: 'MEMBER' }; await show(); assert.equal(heldAsked, 0, 'only an administrator may ask'); assert.equal(box('keep-days').disabled, true); assert.equal(Array.from(document.querySelectorAll('button')).some(b => b.textContent === 'Save'), false);
});
