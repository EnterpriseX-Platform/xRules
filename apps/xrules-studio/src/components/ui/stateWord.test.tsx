// npx tsx --test src/components/ui/stateWord.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReleaseState, stateWord } from './Pill';

(globalThis as any).React = React;
test('a state is a word people use, not the code that is stored', () => {
  assert.deepEqual(['training', 'ready', 'published', 'failed', 'retired', 'PENDING', 'WITHDRAWN', 'waiting for approval', ''].map(stateWord), ['Training', 'Ready', 'Live', 'Failed', 'Retired', 'Waiting for approval', 'Withdrawn', 'Waiting for approval', '—']);
});
test('an approved release is not called live', () => { assert.match(renderToStaticMarkup(<ReleaseState status="approved" />), />Approved</); assert.match(renderToStaticMarkup(<ReleaseState status="revoked" />), />Revoked</); });
