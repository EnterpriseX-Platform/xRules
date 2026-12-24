// npx tsx --test src/components/review/ChangedLines.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChangedLines } from './ChangedLines';
import type { Row } from './changes';

(globalThis as any).React = React;
const view = (n: number) => renderToStaticMarkup(<ChangedLines sides={['Now', 'After import']} parts={[{ key: 'k', change: { state: 'compared', rows: Array.from({ length: n }, (_, i): Row => ({ key: `n${i}`, kind: 'new', no: String(i + 1), before: null, after: `line ${i + 1}` })) } }]} />);
test('a long list is drawn in parts, under the names of its two sides', () => {
  const html = view(20_000); assert.equal(html.split('<ins').length - 1, 200); assert.match(html, /Show 1,000 more of 20,000/); assert.match(html, /After import/);
  assert.match(view(900), /Show all 900/); assert.match(view(0), /No line differs</);
});
