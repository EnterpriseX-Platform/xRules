// npx tsx --test src/lib/case-cause.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { causeText, causeTitle, changeHref, changeText, earlierText, type CauseItem } from './case-cause';

const when = (at: string) => at.slice(0, 10); const since = '2026-12-12T08:00:00Z';
const item = (kind: string, o: Partial<CauseItem> = {}): CauseItem => ({ kind, how: 'changed', ...o });

test('the title says certain or likely, for one cause or several, and nothing where nothing differs', () => {
  const t = (certain: boolean, n: number, more = 0) => causeTitle({ since, certain, items: Array.from({ length: n }, () => item('rule')), more }, when);
  assert.equal(t(true, 1), 'Certain cause, changed since it passed on 2026-12-12'); assert.equal(t(false, 1), 'Likely cause, changed since it passed on 2026-12-12');
  assert.equal(t(false, 2), 'Likely causes, changed since it passed on 2026-12-12'); assert.equal(t(false, 0), 'Nothing it is compared by changed since it passed on 2026-12-12');
});
test('each part is named by what it is', () => {
  assert.deepEqual([item('rule', { name: 'Affordability' }), item('setting', { name: 'max DSR' }), item('word', { name: 'income' }), item('product', { name: 'Loan', aspect: 'steps' }), item('product', { name: 'Loan', aspect: 'day' }), item('product', { name: 'Loan', how: 'new' }), item('reasons'), item('input')].map(x => causeText(x)),
    ['Rule Affordability', 'Setting max DSR', 'Data field income', 'Steps of Loan', 'Decision date of Loan', 'Product Loan runs now', 'Reasons of the project', 'Input of the case']);
  assert.equal(causeText(item('expected', { names: ['outcome', 'line'] }), p => p.toUpperCase()), 'Expected values: OUTCOME, LINE'); assert.equal(causeText(item('expected', { names: ['outcome'] })), 'Expected value: outcome');
  assert.equal(causeText(item('day', { from: '2026-12-12', to: '2026-12-24' })), 'Day it was decided for: 2026-12-12, now 2026-12-24'); assert.equal(causeText(item('program', { from: '1.4.0', to: '1.5.0' })), 'Version of the program: 1.4.0, now 1.5.0');
});
test('what came or went says so', () => {
  assert.deepEqual([item('rule', { name: 'A', how: 'new' }), item('flow', { name: 'B', how: 'gone' }), item('limit', { name: 'C', how: 'new' }), item('list', { name: 'D', how: 'new' }), item('missing', { name: 'e', aspect: 'rule', how: 'new' }), item('missing', { name: 'e', aspect: 'flow', how: 'gone' })].map(x => causeText(x)),
    ['Rule A runs now', 'Flow B no longer runs', 'Limit C holds now', 'List D is read now', 'Rule "e" is not found', 'Flow "e" is found now']);
});
test('an item that may not be opened has no name', () => assert.equal(causeText(item('rule', { hidden: true, name: 'SECRET' })), 'Rule you may not open'));
test('who, when, and a link to that change', () => {
  const c = { action: 'rule.update', by: 'ann@x', at: '2026-12-20T09:00:00Z', projectId: 'p1', item: 'r 1', entry: 'a1', more: 2 };
  assert.equal(changeText(c, when), 'ann@x, 2026-12-20'); assert.equal(changeText({ ...c, by: null }, when), 'Not recorded, 2026-12-20'); assert.equal(changeHref(c), '/p/p1/audit-trail?item=r%201&entry=a1');
  assert.deepEqual([2, 1, 0].map(more => earlierText({ ...c, more })), ['2 earlier changes', '1 earlier change', '']);
});
