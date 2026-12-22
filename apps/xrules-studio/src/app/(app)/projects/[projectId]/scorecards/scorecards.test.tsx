// npx tsx "src/app/(app)/projects/[projectId]/scorecards/scorecards.test.tsx"   (without --test, which reads the brackets as a pattern)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ScorecardsPage from './page';

(globalThis as any).React = React;
test('with no scorecard yet, New scorecard is offered only to whoever may make one', () => {
  const page = (rights: string[]) => { const qc = new QueryClient();
    qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false }, access: { teams: [{ id: 'x', name: 'X', products: [], rights: { models: rights, products: ['view', 'edit'] } }], rights: { models: rights } } });
    qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' }); qc.setQueryData(['scorecards', 'p1'], []); qc.setQueryData(['rules', 'p1', 'scorecards'], []);
    const html = renderToStaticMarkup(<AppRouterContext.Provider value={{} as any}><PathParamsContext.Provider value={{ projectId: 'p1' }}><SearchParamsContext.Provider value={new URLSearchParams()}><QueryClientProvider client={qc}><ScorecardsPage /></QueryClientProvider></SearchParamsContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider>); qc.clear(); return html; };
  assert.match(page(['view', 'edit']), /rules\?new=1&amp;type=SCORECARD[^>]*>New scorecard</);
  const no = page(['view']); assert.match(no, /No scorecards yet/); assert.doesNotMatch(no, /New scorecard/);
});
