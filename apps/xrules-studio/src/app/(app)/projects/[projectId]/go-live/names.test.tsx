// npx tsx "src/app/(app)/projects/[projectId]/go-live/names.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import Page from './page';

(globalThis as any).React = React;
const show = (rights: Record<string, string[]>, seed: [any[], any][]) => { const qc = new QueryClient(); const teams = Object.keys(rights).length ? [{ id: 'x', name: 'X', products: [], rights }] : [];
  qc.setQueryData(['tenant'], { role: 'MEMBER', slug: 'acme', promotionPath: [], perms: { admin: false, integrate: false, write: true, approve: false }, access: { teams, rights } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  for (const [k, v] of seed) qc.setQueryData(k, v);
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><PathnameContext.Provider value="/p/p1/go-live"><SearchParamsContext.Provider value={new URLSearchParams()}><QueryClientProvider client={qc}><Page /></QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); qc.clear(); return html; };

test('who releases follows a product whose rules are not theirs to view', () => {
  const names = [{ id: 't1', name: 'Gold', product: 'Gold Card', canView: false }];
  const html = show({ release: ['release'] }, [[['topics', 'p1'], []], [['topics', 'p1', 'names'], names]]); assert.match(html, /Gold Card/); assert.doesNotMatch(html, /No product|cannot view/);
});
test('without a product to show, nobody is sent to a page they cannot open', () => {
  const none: [any[], any][] = [[['topics', 'p1'], []], [['topics', 'p1', 'names'], []]];
  const data = show({ data: ['edit'] }, none); assert.match(data, /Your team cannot view the products of this project/); assert.doesNotMatch(data, /Open products/); assert.match(show({}, none), /Open products/);
});
