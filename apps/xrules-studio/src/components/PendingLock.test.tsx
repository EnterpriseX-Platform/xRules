// npx tsx --test src/components/PendingLock.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PendingLock, waitsOnKey } from './PendingLock';
import { showsLive } from '@/lib/after-live';

(globalThis as any).React = React;
const html = (w: any) => { const qc = new QueryClient(); qc.setQueryData(waitsOnKey('topic', 't1'), w && { id: 'r1', by: 'ann@example.com', at: '2024-01-01', signOff: false, waitingOn: 'Policy Approver', mayWithdraw: false, ...w });
  const out = renderToStaticMarkup(<QueryClientProvider client={qc}><PendingLock projectId="p1" targetType="topic" targetId="t1" /></QueryClientProvider>); qc.clear(); return out; };
const text = (w: any) => html(w).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/ ,/g, ',').trim();

test('it names who has to act and leads to the request', () => {
  assert.equal(text({}), 'Locked · waiting for approval Waiting on Policy Approver, sent by ann@example.com Open the request');
  assert.match(html({}), /href="\/p\/p1\/approvals\?review=r1"/); assert.match(text({ waitingOn: 'you' }), /Your turn, sent by/);
  assert.match(text({ waitingOn: 'Validation', signOff: true }), /Waiting on Validation to sign off/);
});
test('changed since it was sent: whoever sent it has to send it again, and nobody else is told that it is their turn', () => {
  assert.match(text({ changed: true, waitingOn: 'ann@example.com' }), /approval Changed since it was sent\. Waiting on ann@example\.com to withdraw it and send it again Open the request$/);
  assert.match(text({ changed: true, waitingOn: 'you', mayWithdraw: true }), /Your turn to withdraw it and send it again Open the request Withdraw to edit$/);
});
test('Withdraw to edit only for whom the server lets do it; before the answer it only says that it is locked', () => {
  assert.match(text({ mayWithdraw: true }), /Withdraw to edit$/); assert.doesNotMatch(text({}), /Withdraw/); assert.equal(text(null), 'Locked · waiting for approval');
});
test('a decision or a withdrawal anywhere makes the line read again', () => { assert.equal(showsLive(waitsOnKey('rule', 'x')), true); });
