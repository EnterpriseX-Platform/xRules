// npx tsx --test src/lib/expr.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileExpr, dateDays, days, minus, minusCalls } from './expr';

const data: Record<string, any> = { p: '2025-03-01', u: '2025-02-01', a: 7, b: 3 };
const run = (s: string) => new Function('__get', 'IF', '__minus', `return (${minusCalls(compileExpr(s, Object.keys(data), ['IF']))})`)((k: string) => data[k], (c: any, a: any, b: any) => (c ? a : b), minus);

test('the preview counts days between two dates in every form, as the server does', () => {
  for (const [f, want] of [['p - u', 28], ['(p - u) * 10', 280], ['(p - u) + (p - u)', 56], ['(p - u) / 7', 4], ['IF(p - u > 5, 1, 0)', 1], ['if p - u > 5 then p - u else 0', 28], ['(if a > 5 then p else u) - u', 28], ['-(p - u)', -28]] as [string, any][]) assert.equal(run(f), want, f);
});
test('numbers, signs, powers, texts and patterns stay as they were', () => {
  for (const [f, want] of [['a - b - 1', 3], ['a - b * 2 + 1', 2], ['a & b - 1', 2], ['2 - -3', 5], ['1e-3 - 1', -0.999], ['(a - 1) ^ 2 - 3', 33], ['"x - y"', 'x - y'], ['/^[0-9]/.test("7")', true]] as [string, any][]) assert.equal(run(f), want, f);
  assert.equal(minus('99999999', '1'), 99999998); assert.ok(Number.isNaN(minus('2025-02-30', '2025-02-01'))); assert.ok(Number.isNaN(minus('20250301', null)));
});
test('two blank dates give blank, as on the server', () => {
  const isDate = (w: string) => ['p', 'u'].includes(w); const code = (s: string) => dateDays(compileExpr(s, Object.keys(data), ['DATE']), isDate);
  assert.equal(code('p - u'), '__days(__get("p"), __get("u"))'); assert.equal(code('(p - u) * 10'), '(__days(__get("p"), __get("u"))) * 10'); assert.equal(code('DATE(a) - DATE(b)'), '__days(DATE(__get("a")), DATE(__get("b")))');
  for (const f of ['p - a', 'a - b', 'p - u * 2', 'a - p - u']) assert.equal(code(f), compileExpr(f, Object.keys(data), ['DATE']), f);
  assert.equal(minusCalls(code('p - u')), code('p - u')); assert.equal(days('20250301', '2025-02-01'), 28); assert.equal(days(7, 3), 4);
  for (const none of [null, undefined, '']) assert.ok(Number.isNaN(days(none, none)));
});
test('a formula that is not finished or has a stray bracket is still an error', () => {
  for (const f of ['p -', '(p - u', 'p - u)', 'p - * u', 'a--b']) assert.throws(() => run(f), SyntaxError, f);
});
