// npx tsx --test src/lib/product-test.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerRows, appliedIn, brokenLines, changedFirst, checksOf, expectedFrom, failingFirst, leafPaths, nextFailing, productFields, readPath, setBy, showValue, sideText, stampOf, stepErrors, stepValues, whyParts, gaveReason, linesFor } from './product-test';

const c = (id: string, lastStatus: string, o: object = {}) => ({ id, name: id, lastStatus, ...o });
const eq = (path: string, value: any) => ({ kind: 'equals', path, value });

test('failing cases come first and keep their order', () => {
  const l = [c('a', 'PASS'), c('b', 'FAIL'), c('d', 'PENDING'), c('e', 'ERROR'), c('f', 'PASS')];
  assert.deepEqual(failingFirst(l).map(x => x.id), ['b', 'e', 'd', 'a', 'f']);
  assert.deepEqual(l.map(x => x.id), ['a', 'b', 'd', 'e', 'f']);
});
test('next and previous failing go round, and stop when there is no other', () => {
  const l = [c('a', 'FAIL'), c('b', 'PASS'), c('d', 'FAIL'), c('e', 'ERROR')];
  assert.equal(nextFailing(l, 'a')?.id, 'd'); assert.equal(nextFailing(l, 'e')?.id, 'a'); assert.equal(nextFailing(l, 'a', true)?.id, 'e'); assert.equal(nextFailing(l, 'd', true)?.id, 'a');
  assert.equal(nextFailing(l, 'b')?.id, 'd'); assert.equal(nextFailing(l, null)?.id, 'a'); assert.equal(nextFailing(l, null, true)?.id, 'e');
  assert.equal(nextFailing([c('a', 'FAIL'), c('b', 'PASS')], 'a'), null); assert.equal(nextFailing([], null), null);
});
test('the failing value is told apart from those that match', () => {
  const x = checksOf(c('a', 'FAIL', { expectations: [eq('outcome', 'Approve'), eq('$.Limit', 500)], lastResult: { checks: [{ ok: true, message: '' }, { ok: false, message: 'm' }, { ok: false, step: 'r1', message: 'Income: broken' }], output: { outcome: 'Approve', Limit: 300 } } }));
  assert.deepEqual(x.matched.map(k => k.path), ['outcome']);
  assert.deepEqual(x.failed, [{ path: 'Limit', expected: 500, got: 300, message: 'm' }, { path: '', message: 'Income: broken', ruleId: 'r1' }]);
});
test('a note is neither a failure nor a value that matches', () => {
  const x = checksOf(c('a', 'PASS', { expectations: [eq('outcome', 'Approve')], lastResult: { checks: [{ ok: true, message: '' }, { ok: true, note: true, step: 'r1', message: 'Income: no value came in' }], output: { outcome: 'Approve' } } }));
  assert.deepEqual(x.failed, []); assert.deepEqual(x.matched.map(k => k.path), ['outcome']); assert.deepEqual(x.notes.map(k => k.message), ['Income: no value came in']);
});
test('a run that stopped is a message, not the first expected value', () => {
  const x = checksOf(c('a', 'ERROR', { expectations: [eq('outcome', 'Approve')], lastResult: { checks: [{ ok: false, message: 'Topic not found' }], output: null } }));
  assert.deepEqual(x.failed, [{ path: '', message: 'Topic not found' }]);
});
test('a case of a recorded decision says which value was wrong, and what came out is not there', () => {
  const run = { recorded: true, checks: [{ ok: true, message: 'outcome' }, { ok: false, message: 'a.Limit' }, { ok: false, message: 'missing E01 at high' }] };
  const mine = checksOf(c('a', 'FAIL', { expectations: [eq('outcome', 'Approve'), eq('a.Limit', 500)], lastResult: run })), other = checksOf({ ...c('a', 'FAIL', { expectations: [], lastResult: { checks: run.checks } }), inputHidden: true });
  assert.deepEqual(mine.failed, [{ path: 'a.Limit', expected: 500, message: '' }, { path: '', message: 'missing E01 at high' }]); assert.deepEqual(other.failed.map(k => [k.path, k.expected]), [['a.Limit', undefined], ['', undefined]]); assert.deepEqual(other.matched.map(k => k.path), ['outcome']); assert.ok(mine.failed.every(k => !('got' in k)), 'that nothing came out is not said');
});
test('a value is found by path, and by a name that has a dot', () => {
  assert.equal(readPath({ a: { b: 1 } }, '$.a.b'), 1); assert.equal(readPath({ 'a.b': 2 }, 'a.b'), 2); assert.equal(readPath(null, 'a'), undefined);
  assert.deepEqual(leafPaths({ a: { b: 1, d: [1] }, e: null }), ['a.b', 'a.d', 'e']); assert.deepEqual(leafPaths({}), []);
});

const trace = [
  { id: 'r1', name: 'Income', output: { Income: 100 } }, { id: 'r2', name: 'Policy', lines: [3], added: ['M01'], output: { reasons: ['M01'] } },
  { id: 'r3', name: 'Line', output: { Limit: 300, Income: 90 } }, { id: 'r4', name: 'Quiet', lines: [], output: {} }, { id: 'r5', name: 'Bad', error: 'stopped' },
];
test('what set a value: the last step that worked it out, or every step behind the outcome', () => {
  assert.deepEqual(setBy(trace, 'Limit').map(t => t.id), ['r3']); assert.deepEqual(setBy(trace, 'Income').map(t => t.id), ['r3']);
  assert.deepEqual(setBy(trace, 'outcome').map(t => t.id), ['r2']); assert.deepEqual(setBy(trace, 'SentAs').map(t => t.id), ['r2']);
  assert.deepEqual(setBy([...trace, { id: 'r6', name: 'Final', decision: 'Refer', output: {} }], 'outcome').map(t => t.id), ['r6']);
  assert.deepEqual(setBy(undefined, 'outcome'), []);
});
test('a value leads to its line: the lines of a table that applied, the line of a calculation that works it out', () => {
  const ds = [{ id: 'r2', definition: { rules: [] } }, { id: 'r3', definition: { lines: [{ name: 'Income' }, { name: 'Limit' }] } }];
  assert.deepEqual(linesFor(trace[1], 'outcome', ds), [3]); assert.deepEqual(linesFor(trace[2], 'Limit', ds), [2]);
  // nothing in the trace says which line: the rule itself is opened, never a guessed line
  assert.deepEqual(linesFor(trace[2], 'Other', ds), []); assert.deepEqual(linesFor(trace[0], 'Income', undefined), []);
});
test('a reason leads to the steps that gave it', () => {
  const t = [...trace, { id: 'r7', name: 'Second', lines: [1], added: ['X9'], output: {} }];
  assert.deepEqual(gaveReason(t, 'X9').map(x => x.id), ['r7']); assert.deepEqual(gaveReason(t, 'M01').map(x => x.id), ['r2']); assert.deepEqual(gaveReason(undefined, 'M01'), []);
});
test('a step that did nothing is known, and a rule that applied', () => {
  const k = { lastResult: { output: { _trace: trace } } };
  assert.equal(appliedIn(k, 'r1'), true); assert.equal(appliedIn(k, 'r2'), true); assert.equal(appliedIn(k, 'r4'), false); assert.equal(appliedIn(k, 'r5'), false); assert.equal(appliedIn(k, 'zz'), false);
  assert.deepEqual(stepValues(trace[2], ['Income']).map(x => x[0]), ['Income', 'Limit']);
});
test('a broken line is named once, and lines that wait for it are not', () => {
  const t = [{ id: 'r1', name: 'Income', lineErrors: { A: { line: 2, error: 'x' }, B: { line: 3, error: 'y', dependsOn: 'A' } } }];
  assert.deepEqual(stepErrors(t).map(e => e.line), [2]);
  assert.equal(brokenLines([{ lastResult: { output: { _trace: t } } }, { lastResult: { output: { _trace: t } } }]).length, 1);
});
test('a case kept from an answer expects every value the server finds again', () => {
  const { expected, left } = expectedFrom({ outcome: 'Approve', reasons: [], reason: null, A: 1, B: { x: 2 }, 'c.d': 3, zero: 0, no: false, _trace: [] });
  assert.deepEqual(expected, { outcome: 'Approve', reasons: [], A: 1, B: { x: 2 }, zero: 0, no: false }); assert.deepEqual(left, ['c.d']);
  assert.deepEqual(expectedFrom(null), { expected: {}, left: [] });
});
test('a product asks for the inputs of all its rules, not for what its rules work out', () => {
  const f = productFields([{ inputs: [{ name: 'salary' }], outputs: ['Income'] }, { inputs: [{ name: 'Income', type: 'number' }, { name: 'age', type: 'number' }], outputs: ['Pass'] }, { inputs: [{ name: 'salary', type: 'number' }], outputs: ['Limit'] }], ['bureau.score', 'Income'], [{ input: { product: 'Gold', bureau: { score: 1 } } }]);
  assert.deepEqual(productFields([{ inputs: [{ name: 'reasons so far' }, { name: 'any:cards[].limit' }], outputs: [] }], ['cards[].limit'], []), []);
  assert.deepEqual(f, [{ name: 'salary', type: 'number' }, { name: 'age', type: 'number' }, { name: 'bureau.score' }, { name: 'product' }]);
});
test('before and after read as one line', () => {
  assert.equal(sideText({ outcome: 'Approve', line: 250000 }, { outcome: 'Refer', line: null }), 'Approve · 250,000');
  assert.equal(sideText({ outcome: 'Refer', line: null, reasons: 'M01:M02' }, { outcome: 'Refer', line: null, reasons: 'M01' }), 'Refer · M01 M02');
  assert.equal(sideText({ outcome: 'Refer', line: null, reasons: '' }, { outcome: 'Refer', line: null, reasons: 'M01' }), 'Refer · no reason');
  assert.deepEqual(whyParts({ raised: ['M01'], noLongerRaised: [], cleared: [], noLongerCleared: ['M9'], words: [{ word: 'Limit', before: 1000, after: null }], error: null }), ['raises M01', 'no longer clears M9', 'Limit 1,000 to —']);
  assert.deepEqual(changedFirst([{ changed: false }, { changed: true }]), { changed: [{ changed: true }], same: [{ changed: false }] });
});
test('answers list the outcome first and no helpers', () => {
  assert.deepEqual(answerRows({ A: 1, _trace: [], reason: 'M', outcome: 'Refer', reasons: ['M'] }).map(r => r[0]), ['outcome', 'reasons', 'A', 'reason']);
  assert.equal(showValue(1234.5), '1,234.5'); assert.equal(showValue([]), '—'); assert.equal(showValue(0), '0'); assert.equal(showValue(false), 'false');
});
test('a stamp changes with what it is made from', () => { assert.equal(stampOf(['a', 1]), stampOf(['a', 1])); assert.notEqual(stampOf(['a', 1]), stampOf(['a', 2])); });
