// npx tsx --test src/lib/when-words.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { endingOf, timeAgo } from './when-words';

const now = Date.parse('2026-01-31T12:00:00Z'); const at = (ms: number) => new Date(now + ms).toISOString();
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

test('how long ago something happened, in the largest whole unit', () => {
  assert.equal(timeAgo(at(-20_000), now), 'just now'); assert.equal(timeAgo(at(-MIN), now), '1 minute ago'); assert.equal(timeAgo(at(-59 * MIN), now), '59 minutes ago');
  assert.equal(timeAgo(at(-3 * HOUR), now), '3 hours ago'); assert.equal(timeAgo(at(-DAY), now), '1 day ago'); assert.equal(timeAgo(at(-29 * DAY), now), '29 days ago');
});
test('after 30 days the date says more than a count; without a time there is nothing to say', () => {
  assert.match(timeAgo(at(-60 * DAY), now), /2025/); assert.equal(timeAgo(null, now), ''); assert.equal(timeAgo('not a time', now), '');
});
test('an end date says whether somebody has to act', () => {
  assert.deepEqual(endingOf(null, 14, now), { word: 'Never', state: 'never' });
  assert.deepEqual(endingOf(at(-3 * DAY), 14, now), { word: 'Ended 3 days ago', state: 'over' });
  assert.deepEqual(endingOf(at(5 * DAY), 14, now), { word: 'Ends in 5 days', state: 'soon' });
  assert.deepEqual(endingOf(at(5 * HOUR), 14, now), { word: 'Ends in 5 hours', state: 'soon' });
  assert.equal(endingOf(at(40 * DAY), 14, now).state, 'later');
});
