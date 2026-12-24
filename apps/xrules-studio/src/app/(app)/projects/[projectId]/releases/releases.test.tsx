// npx tsx "src/app/(app)/projects/[projectId]/releases/releases.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import Page from './page';
import { checked, people } from './Moves';

(globalThis as any).React = React;
const show = (rights: Record<string, string[]>, seed: [any[], any][]) => { const qc = new QueryClient(); const teams = Object.keys(rights).length ? [{ id: 'x', name: 'X', products: [], rights }] : [];
  qc.setQueryData(['tenant'], { role: 'MEMBER', slug: 'acme', promotionPath: [], perms: { admin: false, integrate: false, write: true, approve: false }, access: { teams, rights } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  for (const [k, v] of seed) qc.setQueryData(k, v);
  const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><PathnameContext.Provider value="/p/p1/releases"><SearchParamsContext.Provider value={new URLSearchParams()}><QueryClientProvider client={qc}><Page /></QueryClientProvider></SearchParamsContext.Provider></PathnameContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); qc.clear(); return html; };

test('who releases sees everything approved by its name, a link only on what may be opened', () => {
  const rule = (id: string, name: string, canView: boolean) => ({ id, name, type: 'formula', status: 'published', version: 1, canView, projectId: 'p1' });
  const html = show({ release: ['release'] }, [[['releases', 'p1'], []], [['environments', 'p1'], []], [['rules', 'p1', 'names'], [rule('a', 'Age', false), rule('b', 'Limit', true)]], [['flows', 'p1', 'names'], []], [['reviews', 'p1'], []]]);
  assert.match(html, /New release/); assert.match(html, /Ready to release \(2\)/); assert.match(html, /Age/); assert.doesNotMatch(html, /\/rules\/a"/); assert.match(html, /\/rules\/b"/);
});
test('with nothing to release, only who may view products is sent to them', () => {
  const empty: [any[], any][] = [[['releases', 'p1'], []], [['environments', 'p1'], []], [['rules', 'p1', 'names'], []], [['flows', 'p1', 'names'], []]];
  assert.doesNotMatch(show({ release: ['release'] }, empty), /Open products/); assert.match(show({ release: ['release'], products: ['view'] }, empty), /Open products/); assert.match(show({}, empty), /Open products/);
});
test('a move says who asked and agreed, and what was checked before it', () => {
  assert.equal(people({ by: 'b@x', requestedBy: 'a@x', approvedBy: 'b@x' }), 'asked by a@x, approved by b@x'); assert.equal(people({ by: 'b@x', requestedBy: null, approvedBy: null }), 'b@x'); assert.equal(people({ by: null, requestedBy: null, approvedBy: null }), '');
  assert.equal(checked({ gate: 'all', products: [{ product: 'Gold Card', checks: 12, passed: 12 }], tests: { total: 5, passed: 5 } }), 'Gold Card 12 of 12 checks · 5 of 5 tests');
  assert.equal(checked({ gate: 'tests', tests: { total: 0, passed: 0 } }), ''); assert.equal(checked({ gate: 'all', ranBefore: true }), 'Ran there before'); assert.equal(checked(null), '');
});
