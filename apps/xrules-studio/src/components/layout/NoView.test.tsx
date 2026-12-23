// npx tsx --test src/components/layout/NoView.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ViewGate, notYours } from './NoView';

(globalThis as any).React = React;
const open = (path: string, teams: any[]) => { const qc = new QueryClient(); qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false }, access: { teams, rights: teams[0]?.rights || {} } });
  const html = renderToStaticMarkup(<PathnameContext.Provider value={path}><QueryClientProvider client={qc}><ViewGate><p>The list</p></ViewGate></QueryClientProvider></PathnameContext.Provider>); qc.clear(); return html; };
const data = [{ id: 't', name: 'Data', products: [], rights: { data: ['edit'] } }];

test('a page opened by its address says that the team cannot view it, instead of an empty list', () => {
  const html = open('/p/cards/topics', data); assert.match(html, /<h1[^>]*>Your team cannot view products</); assert.match(html, /href="\/my-work"/); assert.doesNotMatch(html, /The list/);
  assert.match(open('/p/cards/data-sets', data), /The list/); assert.match(open('/p/cards/topics', []), /The list/);
});
test('only the refusal of View is said this way', () => {
  assert.equal(notYours(Object.assign(new Error('Your team cannot view this rule'), { status: 403 })), 'Your team cannot view this rule');
  assert.equal(notYours(Object.assign(new Error('No access to this project'), { status: 403 })), null); assert.equal(notYours(Object.assign(new Error('Rule not found'), { status: 404 })), null); assert.equal(notYours(null), null);
});
