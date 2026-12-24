// npx tsx --test src/components/pipeline/OutsideCalls.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setAppLocale } from '@/lib/locale';
import { callsLine, callTotals, money, priceFrom, PriceField } from './OutsideCalls';
import { InputMap, shownValue, valueFrom } from './InputMap';

(globalThis as any).React = React;
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

test('what a run made, avoided, reused, cost and saved, in one line', () => {
  assert.equal(callsLine({ made: 1, avoided: 2, reused: 1, cost: 12.5, saved: 25, currency: 'EUR' }), '1 made · 2 avoided, 1 of them reused · cost 12.50 EUR · saved 25 EUR');
  assert.equal(callsLine({ made: 0, avoided: 1, reused: 0, cost: 0, saved: 0.005, currency: '' }), '0 made · 1 avoided · cost 0 · saved 0.005'); assert.equal(money(1234.5, 'EUR'), '1,234.50 EUR');
});
test('two currencies are never added up', () => {
  const row = (currency: string, cost: number) => ({ made: 1, avoided: 1, reused: 0, cost, saved: 2, currency });
  assert.deepEqual(callTotals([row('EUR', 1), row('USD', 5), row('EUR', 2)]).map(t => [t.currency, t.made, t.cost, t.saved]), [['EUR', 2, 3, 4], ['USD', 1, 5, 2]]);
});
test('a price is a number of 0 or more; nothing and 0 are no price', () => {
  assert.deepEqual(['12.5', '1,200', '12.', '', '0', '-1', 'x'].map(priceFrom), [12.5, 1200, 12, undefined, undefined, null, null]);
  setAppLocale(null, 'EUR'); const html = renderToStaticMarkup(<PriceField value={3} onChange={() => {}} />); setAppLocale(null, '');
  assert.match(html, /Price per call \(EUR\)/); assert.match(html, /value="3"/);
});
test('a value reads and is typed without braces, and comes back as it was', () => {
  for (const [kept, shown] of [['{{input.body.income}}', 'body.income'], ['{{input.params.id}}', 'params.id'], ['{{bureau.score}}', 'bureau.score'], ['{{input.income}}', 'input.income'], ['THB', '"THB"'], ['{{a.b}}-{{c}}', '"{{a.b}}-{{c}}"'], [5, '5'], [true, 'true']] as const) {
    assert.equal(shownValue(kept), shown); assert.deepEqual(valueFrom(shown), kept);
  }
  assert.equal(valueFrom('  '), undefined); assert.equal(valueFrom('bodyType.x'), '{{bodyType.x}}'); assert.equal(valueFrom('{{input.body.x}}'), '{{input.body.x}}'); assert.equal(valueFrom('"half'), '{{"half}}');
});
test('the fields of a rule or a product, and the ones that are not known to it', () => {
  const show = (d: any) => <InputMap d={d} set={() => {}} inputs={[{ name: 'income' }]} to="product" asItIs="The request body as it is" from="input.body." />;
  assert.equal(text(show({})), 'Send to the product The request body as it is');
  const html = renderToStaticMarkup(show({ inputMap: { income: '{{input.body.salary}}', score: '{{bureau.score}}' } }));
  assert.match(html, /aria-label="Value for income"[^>]*value="body\.salary"/); assert.match(html, /aria-label="Value for score"[^>]*value="bureau\.score"/); assert.match(html, /aria-label="Remove score"/); assert.doesNotMatch(html, /aria-label="Remove income"/);
});
