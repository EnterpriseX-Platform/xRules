// npx tsx --test src/__tests__/text-words.test.ts
// A word declared as text keeps its text when copied or handed to a text function; in arithmetic it still counts as a number.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCalc } from '../services/execute.service.js';

const words = Object.assign(['App.phone no', 'phone', 'rate', 'n', 'codes', 'plain'], { types: { 'App.phone no': 'text', phone: 'text', rate: 'text', codes: 'text', cut: 'text', n: 'number' } });
const input = { App: { 'phone no': '1.50' }, phone: '123,456', rate: '1.50', codes: '100,200', cut: '2', n: '1,600', plain: '1,600' };
const run = (...lines: [string, string][]) => runCalc({ lines: lines.map(([name, expr]) => ({ name, expr })) }, input, words as any);
const one = (e: string) => run(['r', e]).r;

test('copied: the text as it was sent', () => {
  assert.equal(one('phone'), '123,456'); assert.equal(one('rate'), '1.50'); assert.equal(one('(rate)'), '1.50'); assert.equal(one('App.phone no'), '1.50');
  assert.equal(one('n'), 1600); assert.equal(one('plain'), 1600);   // number words and words of no known type as before
});
test('handed to a text function: the text as it was sent', () => {
  assert.equal(one('LEN(phone)'), 7); assert.equal(one('LEFT(phone, 5)'), '123,4'); assert.equal(one('RIGHT(rate, 2)'), '50'); assert.equal(one('MID(phone, 4, 1)'), ',');
  assert.equal(one('CONTAINS(codes, "100")'), true); assert.equal(one('STARTSWITH(rate, "1.5")'), true); assert.equal(one('ENDSWITH("x1.50", rate)'), true);
  assert.equal(one('LEN(TRIM(App.phone no))'), 4); assert.equal(one('TEXT(rate)'), '1.50'); assert.equal(one('ITEM(codes, 2, ",")'), '200');
  assert.equal(one('ANY_PAIR("100:300", "20240101:20240101", codes)'), true);
  assert.equal(one('LEFT(phone, cut)'), '12');
  assert.equal(one('IF(LEN(rate) = 4, "(a, b", "c")'), '(a, b');
});
test('arithmetic and comparisons: a number, as before', () => {
  assert.equal(one('phone + 1'), 123457); assert.equal(one('rate * 2'), 3); assert.equal(one('rate = 1.5'), true); assert.equal(one('phone > 1000'), true);
  assert.equal(one('MAX(phone, 5)'), 123456); assert.equal(one('LEN(phone + 1)'), 6);
});
test('a copy goes on as the word it was copied from', () => {
  assert.deepEqual({ ...run(['a', 'rate'], ['b', 'a + 1'], ['c', 'a'], ['d', 'LEN(c)']) }, { a: '1.50', b: 2.5, c: '1.50', d: 4 });
  assert.deepEqual({ ...run(['a', 'rate'], ['a', 'a + 1'], ['b', 'a + 1']) }, { a: 2.5, b: 3.5 });
});
