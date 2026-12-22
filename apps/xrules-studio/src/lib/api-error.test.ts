// npx tsx --test src/lib/api-error.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { errorText } from './api-error';

test('the sentence of the server is shown as it is', () => {
  const said = 'Loan answers callers with "Limits": take it out of the product and have that approved, then delete it';
  assert.equal(errorText({ success: false, error: { code: 'IN_USE', message: said } }, 409), said);
  assert.equal(errorText({ error: said }, 409), said); assert.equal(errorText({ message: said }, 409), said);
});
test('an answer without words still says something a person can use', () => {
  for (const body of [{}, null, { error: {} }, { error: { message: ' ' } }]) { const t = errorText(body, 409); assert.match(t, /something else uses it/); assert.doesNotMatch(t, /request failed/i); }
  assert.match(errorText({}, 502), /502/);
});
