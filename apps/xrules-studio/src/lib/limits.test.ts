// npx tsx --test src/lib/limits.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentOf, effectWords, limitActs, limitName, limitTone, localTime, triedWords, type LimitContent } from './limits';

const c = (o: Partial<LimitContent> = {}): LimitContent => ({ name: 'Highest line', when: 'approved_line > 500000', effect: 'record', reason: null, startsAt: null, owner: 'u1', ...o });
const stops = c({ effect: 'enforce', reason: { code: 'M900', text: 'Over the limit', outcome: 'Refer' } });

test('the change that waits is shown before what is live', () => {
  assert.equal(limitName({ live: c(), draft: c({ name: 'New name' }) }), 'New name'); assert.equal(contentOf({ live: stops, draft: null }).effect, 'enforce');
  assert.equal(effectWords(c()), 'Is recorded'); assert.equal(effectWords(stops), 'Changes the decision to Refer · M900'); assert.equal(limitTone('Live'), 'pass'); assert.equal(limitTone('Draft'), 'draft');
});
test('what can be done: a new one is removed, a live one ends, one that waits stays as it is', () => {
  const l = (o: object) => ({ state: 'Draft', draft: null, live: null, mayEdit: true, ...o });
  assert.deepEqual(limitActs(l({ draft: c() })), { edit: true, send: true, discard: false, end: 'Remove' }); assert.deepEqual(limitActs(l({ state: 'Live', live: c() })), { edit: true, send: false, discard: false, end: 'End' });
  assert.deepEqual(limitActs(l({ state: 'Live with changes', live: c(), draft: stops })), { edit: true, send: true, discard: true, end: 'End' }); assert.equal(limitActs(l({ state: 'Ended', live: c({ retired: true }) })).end, 'Remove');
  assert.deepEqual(limitActs(l({ state: 'Draft', live: c({ retired: true }), draft: c() })), { edit: true, send: true, discard: true, end: 'Remove' });
  for (const x of [l({ state: 'Waiting', draft: c() }), l({ draft: c(), mayEdit: false })]) assert.deepEqual(limitActs(x), { edit: false, send: false, discard: false, end: null });
});
test('what it would have done lately, and nothing made up when no decision could be checked', () => {
  assert.equal(triedWords({ checked: 1200, over: 12, turned: 7 }, 'record'), '12 of the last 1,200 live decisions broke it'); assert.equal(triedWords({ checked: 1200, over: 12, turned: 7 }, 'enforce'), '12 of the last 1,200 live decisions broke it, 7 would have been changed');
  assert.equal(triedWords({ checked: 0, over: 0, turned: 0 }, 'enforce'), 'No live decision of the last 30 days could be checked');
  assert.equal(triedWords({ checked: 5, over: 1, turned: 1, failed: 2 }, 'enforce'), '1 of the last 5 live decisions broke it, 1 would have been changed. In 2 it could not be worked out: they would have got no decision');
  assert.equal(triedWords({ checked: 0, over: 0, turned: 0, failed: 3 }, 'record'), 'No live decision of the last 30 days could be checked. In 3 it could not be worked out');
});
test('a moment goes to the date field and back', () => { const iso = '2026-02-01T08:30:00.000Z'; assert.equal(new Date(localTime(iso)).toISOString(), iso); assert.equal(localTime(null), ''); assert.equal(localTime('never'), ''); });
