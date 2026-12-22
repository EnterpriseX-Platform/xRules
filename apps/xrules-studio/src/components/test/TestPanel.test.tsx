// npx tsx --test src/components/test/TestPanel.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { TestPanel } from './TestPanel';

(globalThis as any).React = React;

/** The Test tab of a scorecard in a product: the scorecard belongs to the models, the cases to the product. */
const tab = (may: { canWrite: boolean; canWriteProduct?: boolean }) => {
  const qc = new QueryClient();
  const c = { id: 'c1', name: 'Good customer', input: {}, expectations: [], lastStatus: 'PASS' };
  qc.setQueryData(['topic-tests', 't1'], [c]); qc.setQueryData(['test-sheet', 'rule', 'r1'], [{ ...c, id: 'c2' }]);
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as any}><QueryClientProvider client={qc}>
    <TestPanel projectId="p1" rule={{ id: 'r1', type: 'SCORECARD', topicId: 't1', definition: {} }} {...may} /></QueryClientProvider></AppRouterContext.Provider>); qc.clear();
  return { product: />Import</.test(html) && /Select all test cases/.test(html), rule: /Import \.xlsx/.test(html) };
};

test('the cases of the product follow the right on the product, the cases of the scorecard the right on the scorecard', () => {
  assert.deepEqual(tab({ canWrite: false, canWriteProduct: true }), { product: true, rule: false });
  assert.deepEqual(tab({ canWrite: true, canWriteProduct: false }), { product: false, rule: true });
  assert.deepEqual(tab({ canWrite: false }), { product: false, rule: false });
});

test('the cases of a product lead to its simulation without going through Compare', () => {
  const qc = new QueryClient(); qc.setQueryData(['topic-tests', 't1'], []);
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as any}><QueryClientProvider client={qc}><TestPanel projectId="p1" topic={{ id: 't1', name: 'Card', decisions: [] }} /></QueryClientProvider></AppRouterContext.Provider>); qc.clear();
  assert.match(html, /href="[^"]*\/p\/p1\/topics\/t1\/simulation"[^>]*>Simulation</);
});
