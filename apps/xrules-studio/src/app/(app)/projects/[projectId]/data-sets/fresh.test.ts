// npx tsx --test "src/app/(app)/projects/[projectId]/data-sets/fresh.test.ts"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freshOf } from './fresh';

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000 - 1000).toISOString();

test('a data set says when it was filled, or that it never was', () => {
  assert.deepEqual(freshOf({ active: { at: ago(2) }, latest: { status: 'ACTIVE', at: ago(2) } }), { word: 'Filled 2 hours ago' });
  assert.deepEqual(freshOf({ active: null, latest: null }), { word: 'Never filled' });
});
test('a rejected fill is said, with the age of the rows still in use', () => {
  assert.deepEqual(freshOf({ active: { at: ago(50) }, latest: { status: 'REJECTED', at: ago(3) } }), { word: 'Last fill rejected', note: '3 hours ago, still using the rows filled 2 days ago', failed: true });
  assert.equal(freshOf({ latest: { status: 'REJECTED', at: ago(3) } }).note, '3 hours ago, nothing in use yet');
});
test('a rejected fill older than the one in use is history', () => {
  assert.equal(freshOf({ active: { at: ago(1) }, latest: { status: 'REJECTED', at: ago(3) } }).failed, undefined);
});
