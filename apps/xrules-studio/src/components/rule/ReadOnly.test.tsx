// npx tsx --test src/components/rule/ReadOnly.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Locked, ReadOnly, useReadOnly } from './ReadOnly';

(globalThis as any).React = React;
const Flag = () => <i>{String(useReadOnly())}</i>;
const off = (html: string) => /<fieldset disabled=""/.test(html);

test('a read-only body turns every field off; an editable one does not', () => {
  assert.equal(off(renderToStaticMarkup(<ReadOnly when><input /></ReadOnly>)), true);
  assert.equal(off(renderToStaticMarkup(<ReadOnly when={false}><input /></ReadOnly>)), false);
});
test('with fields={false} only the Locked part is off, and what is inside knows it is read-only', () => {
  const html = renderToStaticMarkup(<ReadOnly when fields={false}><button>Close</button><Flag /><Locked><input /></Locked></ReadOnly>);
  assert.ok(html.indexOf('Close') < html.indexOf('<fieldset disabled')); assert.match(html, /<i>true<\/i>/);
});
test('an editable part inside a read-only page stays read-only', () => {
  assert.equal(off(renderToStaticMarkup(<ReadOnly when fields={false}><ReadOnly when={false}><input /></ReadOnly></ReadOnly>)), true);
});
