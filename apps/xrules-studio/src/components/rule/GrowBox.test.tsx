// npx tsx --test src/components/rule/GrowBox.test.tsx
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GrowBox } from './GrowBox';

(globalThis as any).React = React;

test('the hidden copy that gives the box its height holds the whole text, with the same size and padding', () => {
  const long = 'IF(monthly income < 30000, 1.5, IF(monthly income < 50000, 3, 5))'; const box = 'min-h-10 pl-2 pr-9 text-[15px]';
  const html = renderToStaticMarkup(<GrowBox value={long} onText={() => {}} box={box} aria-label="Formula 1" />);
  assert.equal(html.split('IF(monthly income &lt; 30000').length, 3); assert.equal(html.split(box).length, 3); assert.match(html, /<textarea[^>]*aria-label="Formula 1"/);
});
test('an empty box is as tall as what it suggests', () => {
  assert.match(renderToStaticMarkup(<GrowBox value="" placeholder="Result" onText={() => {}} />), /data-grow[^>]*>Result </);
});
