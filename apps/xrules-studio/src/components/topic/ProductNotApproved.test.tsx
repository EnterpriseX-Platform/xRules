// npx tsx --test src/components/topic/ProductNotApproved.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NotApprovedLine, NotApprovedStatus, changesLine } from './ProductNotApproved';

(globalThis as any).React = React;
const status = (approval: any) => renderToStaticMarkup(<NotApprovedStatus approval={approval} onOpen={() => {}} />);

test('a product whose content is approved says nothing', () => {
  assert.equal(status({ changed: false, changes: [] }), ''); assert.equal(status(undefined), ''); assert.equal(renderToStaticMarkup(<NotApprovedLine approval={{ changed: false, changes: [] }} />), '');
});
test('a changed product says so and leads to the Approval step; a sent one is said under the tabs', () => {
  assert.match(status({ changed: true, changes: ['A'] }), /<button[^>]*>Changes not approved yet<\/button>/);
  assert.equal(status({ changed: true, changes: ['A'], review: { id: 'r1', by: 'ann@x.test' } }), '');
});
test('the head names two changes and counts the rest, so it stays one line', () => {
  assert.equal(changesLine(['A', 'B']), 'A · B'); assert.equal(changesLine(['A', 'B', 'C', 'D']), 'A · B · and 2 more');
  assert.match(renderToStaticMarkup(<NotApprovedLine approval={{ changed: true, changes: ['A', 'B', 'C'] }} />), /and 1 more/);
  assert.match(renderToStaticMarkup(<NotApprovedLine approval={{ changed: true, changes: ['A'] }} onOpen={() => {}} />), /Changes not approved yet<\/button>: A/);
});
