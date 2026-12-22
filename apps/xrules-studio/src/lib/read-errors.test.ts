// npx tsx --test src/lib/read-errors.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toSay } from './read-errors';

const page = 'Releases  Make release  The release that is live in each environment  Export';
test('what could not be read is said once, in the words of the server', () => {
  assert.deepEqual(toSay([{ message: 'Product not found', status: 404 }, { message: 'Product not found', status: 404 }], ''), ['Product not found']);
  assert.deepEqual(toSay([{ message: 'The database does not answer', status: 500 }, { message: 'Failed to fetch' }], page), ['The database does not answer', 'The server did not answer']);
});
test('a page that says it itself is not repeated, and a missing right is said only where it leaves the page empty', () => {
  assert.deepEqual(toSay([{ message: 'Product not found', status: 404 }], `${page} Product not found`), []);
  assert.deepEqual(toSay([{ message: 'You may not do this here', status: 403 }], page), []);
  assert.deepEqual(toSay([{ message: 'You may not do this here', status: 403 }], ' '), ['You may not do this here']);
  assert.deepEqual(toSay([{ message: 'You may not do this here', status: 403, page: true }], page), ['You may not do this here']);
  assert.deepEqual(toSay([{ message: 'Signed in as someone else', status: 409, code: 'ACCOUNT_CHANGED' }], ''), []);   // has a bar of its own
});
test('a bare "Not found" is said in words a person can use', () => {
  assert.deepEqual(toSay([{ message: 'Not found', status: 404, page: true }], ''), ['This page does not exist, or you cannot open it']);
});
