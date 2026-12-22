// npx tsx --test src/lib/ml-settings.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { settingError, parseSearch } from './ml-settings';

const depth = { type: 'int', min: 1, max: 100, default: 8 };
test('a setting outside its type or range says what to enter', () => {
  for (const v of ['abc', '', '-3', '2.5', '0', '101', 'NaN', '1_0', null, undefined, true]) assert.equal(settingError(v, depth), 'Enter a whole number from 1 to 100', String(v));
  for (const v of ['8', 8, '1e1', ' 5 ']) assert.equal(settingError(v, depth), null);
  assert.equal(settingError('-1', { type: 'float', min: 0 }), 'Enter a number, 0 or more');
});
test('values to try are checked one by one', () => {
  const P = { max_depth: depth };
  assert.deepEqual(parseSearch('', P, 'Decision tree'), { values: null, error: null });
  assert.deepEqual(parseSearch('{ "max_depth": [3, 6] }', P, 'Decision tree'), { values: { max_depth: [3, 6] }, error: null });
  assert.match(parseSearch('{ max_depth: 3', P, 'Decision tree').error!, /^Not readable/);
  assert.match(parseSearch('{ "max_depth": [3, "abc"] }', P, 'Decision tree').error!, /whole number from 1 to 100 \(got "abc"\)/);
  assert.match(parseSearch('{ "depth": [3] }', P, 'Decision tree').error!, /no parameter depth/);
  assert.match(parseSearch('{ "max_depth": 3 }', P, 'Decision tree').error!, /list of values/);
});
