// npx tsx "src/app/(app)/projects/[projectId]/library/library.test.tsx"   (without --test, which reads the brackets as a pattern)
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
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><PathnameContext.Provider value="/p/p1/library"><SearchParamsContext.Provider value={new URLSearchParams()}><QueryClientProvider client={qc}><Page /></QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); qc.clear(); return html; };

test('a shared rule of another team is counted, the rest is listed with its hidden users', () => {
  const mine = { id: 'a', name: 'Age', type: 'FORMULA', version: 1, latest: 1, status: 'published', lines: 2, users: [], usersHidden: 2 };
  const html = show({ shared_rules: ['view'] }, [[['library', 'p1'], [mine, { id: 'b', name: 'Fraud list', type: 'FORMULA', version: 1, latest: 1, status: 'published', canView: false }]]]);
  assert.match(html, /Age/); assert.doesNotMatch(html, /Fraud list/); assert.match(html, /and 1 more you cannot view/); assert.match(html, /2 you cannot view/); assert.doesNotMatch(html, /No product uses it/);
});
