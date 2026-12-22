// npx tsx --test src/components/topic/ProductNotApproved.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NotApprovedLine, NotApprovedStatus, changesLine } from './ProductNotApproved';

(globalThis as any).React = React;
const status = (approval: any) => renderToStaticMarkup(<NotApprovedStatus approval={approval} projectId="p" onOpen={() => {}} />);

test('a product whose content is approved says nothing', () => {
  assert.equal(status({ changed: false, changes: [] }), ''); assert.equal(status(undefined), ''); assert.equal(renderToStaticMarkup(<NotApprovedLine approval={{ changed: false, changes: [] }} />), '');
});
test('a changed product says so and leads to the Approval step; a sent one to its request', () => {
  assert.match(status({ changed: true, changes: ['A'] }), /<button[^>]*>Changes not approved yet<\/button>/);
  const sent = status({ changed: true, changes: ['A'], review: { id: 'r1', by: 'ann@x.test' } }); assert.match(sent, /approvals\?review=r1/); assert.match(sent, /Waiting for approval, sent by ann@x\.test/); assert.doesNotMatch(sent, /not approved yet/);
});
test('the head names two changes and counts the rest, so it stays one line', () => {
  assert.equal(changesLine(['A', 'B']), 'A · B'); assert.equal(changesLine(['A', 'B', 'C', 'D']), 'A · B · and 2 more');
  assert.match(renderToStaticMarkup(<NotApprovedLine approval={{ changed: true, changes: ['A', 'B', 'C'] }} />), /and 1 more/);
});
