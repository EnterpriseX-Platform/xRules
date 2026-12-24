// npx tsx --test src/components/topic/CaseCause.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CauseView } from './CaseCause';

(globalThis as any).React = React;
const change = { action: 'rule.update', by: 'ann@x', at: '2026-12-20T09:00:00Z', projectId: 'p1', item: 'r1', entry: 'a1', more: 0 };
const view = (o: any) => renderToStaticMarkup(<CauseView cause={{ since: '2026-12-12T08:00:00Z', certain: false, items: [], more: 0, ...o }} />);

test('a certain cause names the item and links to its change', () => {
  const html = view({ certain: true, items: [{ kind: 'rule', how: 'changed', name: 'Affordability', change }] });
  assert.match(html, /Certain cause/); assert.match(html, /Rule Affordability/); assert.match(html, /href="\/p\/p1\/audit-trail\?item=r1&amp;entry=a1"[^>]*>ann@x/); assert.doesNotMatch(html, /Likely/);
});
test('without a known change there is no person and no link', () => {
  const html = view({ items: [{ kind: 'day', how: 'changed', from: '2026-12-12', to: '2026-12-24' }], more: 3 }); assert.match(html, /Likely causes/); assert.match(html, /and 3 more/); assert.doesNotMatch(html, /href|Not recorded/);
});
test('nothing that differs is said as well', () => { const html = view({}); assert.match(html, /Nothing it is compared by changed/); assert.doesNotMatch(html, /Certain|Likely|<ul/); });
