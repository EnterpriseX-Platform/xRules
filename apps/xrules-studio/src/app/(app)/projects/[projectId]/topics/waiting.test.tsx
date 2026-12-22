// npx tsx "src/app/(app)/projects/[projectId]/topics/waiting.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { waitsOnKey } from '@/components/PendingLock';
import TopicPage from './[topicId]/page';

(globalThis as any).React = React; (globalThis as any).localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
const review = { id: 'r1', by: 'ann@example.com', at: '2024-01-01T00:00:00Z' };
function page(step: string, waits: boolean) {
  const qc = new QueryClient(); const rule = { id: 'k', kind: 'rule', name: 'Age', type: 'DECISION_TABLE', status: 'draft', definition: { inputs: [], outputs: [], rules: [] }, tests: { total: 0, pass: 0, run: 0 } };
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['topic', 't1'], { id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 'a', name: 'Policy', items: ['k'] }], settings: {}, outcomes: [], decisions: [rule], updatedAt: '1',
    approval: { changed: true, changes: ['Steps changed'], review: waits ? review : null } });
  qc.setQueryData(waitsOnKey('topic', 't1'), { ...review, signOff: false, waitingOn: 'Policy Approver', mayWithdraw: true });
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as any}><PathnameContext.Provider value="/p/p1/topics/t1"><PathParamsContext.Provider value={{ projectId: 'p1', topicId: 't1' }}><SearchParamsContext.Provider value={new URLSearchParams(`step=${step}`)}>
    <QueryClientProvider client={qc}><TopicPage /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></PathnameContext.Provider></AppRouterContext.Provider>); qc.clear(); return html;
}
const times = (s: string, re: RegExp) => (s.match(re) || []).length;

test('a product that waits says so once, with who has to act and the request, and offers no change of its rules and steps', () => {
  const open = page('rules', false), locked = page('rules', true);
  for (const word of [/>Add rule</, /Add step/, /Changes not approved yet/]) { assert.match(open, word); assert.doesNotMatch(locked, word); }
  assert.doesNotMatch(open, /pending-lock/); assert.equal(times(locked, /[Ww]aiting for approval/g), 1); assert.equal(times(locked, /Waiting on/g), 1);
  assert.match(locked, /Policy Approver/); assert.match(locked, /approvals\?review=r1/); assert.match(locked, /Withdraw to edit/); assert.match(locked, />Age</);
});
test('its settings are shown, not edited, while it waits', () => {
  assert.match(page('details', false), /id="tp-asof"/); const locked = page('details', true); assert.doesNotMatch(locked, /id="tp-asof"/); assert.match(locked, /Gold Card/);
});
