// npx tsx --test src/lib/case-results.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isStale, sortCases, withCase } from './case-results';

test('broken cases first, this rule\'s before the others', () => {
  const cs = [{ id: 'a', lastStatus: 'PASS' }, { id: 'b', lastStatus: 'FAIL' }, { id: 'c', lastStatus: 'ERROR' }, { id: 'd', lastStatus: 'PENDING' }, { id: 'e' }];
  const s = sortCases(cs, c => c.id === 'c' || c.id === 'a');
  assert.deepEqual([s.broken.here, s.broken.other, s.passing.here, s.passing.other, s.waiting].map(x => x.map((c: any) => c.id).join()), ['c', 'b', 'a', '', 'd,e']);
});
test('a result from before the last change is out of date', () => {
  const at = (s: string) => ({ lastResult: { at: s } });
  assert.equal(isStale([at('2026-01-02T00:00:00Z')], '2026-01-01T00:00:00Z'), false); assert.equal(isStale([at('2026-01-02T00:00:00Z'), at('2025-12-31T00:00:00Z')], '2026-01-01T00:00:00Z'), true);
  assert.equal(isStale([{}], '2026-01-01T00:00:00Z'), true); assert.equal(isStale([{}], undefined), false); assert.equal(isStale([], '2026-01-01T00:00:00Z'), false);
});
test('a link to a line keeps the case, other links stay', () => {
  assert.equal(withCase('/t/p/x/rules/r?line=3', 'c1'), '/t/p/x/rules/r?line=3&case=c1'); assert.equal(withCase('/p/x/rules/r', 'c1'), '/p/x/rules/r?case=c1');
  assert.equal(withCase('/p/x/rules/r?case=c2', 'c1'), '/p/x/rules/r?case=c2'); assert.equal(withCase('/p/x/flows/f', 'c1'), '/p/x/flows/f'); assert.equal(withCase('/p/x/why?case=c1', 'c1'), '/p/x/why?case=c1'); assert.equal(withCase('/p/x/rules/r', null), '/p/x/rules/r');
});
