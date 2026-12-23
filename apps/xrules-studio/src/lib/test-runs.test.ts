// npx tsx --test src/lib/test-runs.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchQuery } from './address';
import { casesHref, failingWithoutRun, fieldsOff, openRun, runBefore, runsShown, sinceBefore, sinceText, type CaseRun } from './test-runs';

const run = (id: string, targetId: string, passes: Record<string, boolean> | null, o: Partial<CaseRun> = {}): CaseRun => {
  const rs = passes && Object.entries(passes).map(([k, pass]) => ({ id: k, name: `Case ${k}`, pass })); const failed = rs ? rs.filter(r => !r.pass).length : 0;
  return { id, targetType: 'topic', targetId, projectId: 'p', name: targetId, createdAt: '', total: rs?.length || 0, passed: (rs?.length || 0) - failed, failed, ...(rs ? { results: rs } : {}), ...o };
};
// newest first, as the server sends them
const now = run('n', 'gold', { a: false, b: false, c: true, d: false }), was = run('w', 'gold', { a: true, b: false, c: false }), other = run('o', 'silver', { a: true });
const all = [now, other, was];

test('one row per product, its latest run, or every run', () => {
  assert.deepEqual(runsShown(all, '', false).map(r => r.id), ['n', 'o']); assert.deepEqual(runsShown(all, '', true).map(r => r.id), ['n', 'o', 'w']); assert.deepEqual(runsShown(all, 'rule', false), []);
});
test('broken, still failing, new and fixed cases are told apart', () => {
  assert.equal(runBefore(all, now), was); assert.equal(runBefore(all, was), undefined);
  const s = sinceBefore(now, was)!;
  assert.deepEqual([s.broken, s.still, s.fresh, s.fixed].map(l => l.map(x => x.id)), [['a'], ['b'], ['d'], ['c']]);
  assert.equal(sinceText(s, was), '1 broken · 1 new failing · 1 fixed'); assert.equal(sinceText(null, undefined), 'First run'); assert.equal(sinceText(sinceBefore(other, other), other), 'No change');
  assert.equal(sinceBefore(now, run('x', 'gold', null)), null);
});
test('a case opens its own Test tab with that case open', () => {
  assert.equal(casesHref(now, 'q', 'a'), '/p/p/topics/gold?step=cases&case=a&failing=1'); assert.equal(casesHref({ ...now, targetType: 'rule', projectId: undefined }, 'q', 'a'), '/p/q/rules/gold/tests?case=a&failing=1');
  assert.equal(casesHref(now, 'q'), '/p/p/topics/gold?step=cases&failing=1'); assert.equal(casesHref(other, 'q'), '/p/p/topics/silver?step=cases');
});
test('the open run: the first failing by name, the one in the address, or none', () => {
  const amber = run('z', 'amber', { a: false }); const list = [now, other, amber];
  assert.equal(openRun(list, '')?.id, 'z'); assert.equal(openRun(list, 'topic:silver')?.id, 'o'); assert.equal(openRun(list, 'n')?.id, 'n'); assert.equal(openRun(list, 'none'), null);
  assert.equal(openRun(list, 'topic:gone')?.id, 'z'); assert.equal(openRun([other], ''), null);
});
test('fields that do not match, worst first', () => assert.deepEqual(fieldsOff({ a: [3, 3], b: [2, 3], c: [0, 3] }).map(x => x[0]), ['c', 'b']));
test('changing the address keeps the other keys', () => {
  assert.equal(patchQuery('tests.sort=When&open=a', { open: 'topic:b', kind: null }), 'tests.sort=When&open=topic%3Ab'); assert.equal(patchQuery('open=a', { open: '' }), '');
});
test('a product whose saved cases fail is listed though nobody ran them together', () => {
  const t = (id: string, pass: number, ran = 2) => ({ id, name: id, tests: { total: 2, pass, run: ran } });
  const found = failingWithoutRun([t('gold', 0), t('bronze', 0), t('iron', 2), t('tin', 0, 0)], all);
  assert.deepEqual(found.map(r => [r.targetId, r.failed, r.total]), [['bronze', 2, 2]]);
});
