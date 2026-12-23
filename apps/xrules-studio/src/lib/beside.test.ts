import { test } from 'node:test';
import assert from 'node:assert/strict';
import { example, inFile, readTolerance, readWords, said, sayDiffs, sayPattern, share, show, wordsText } from './beside';

test('numbers and words of the page beside the old system', () => {
  assert.equal(share(9999, 10000), '99.9%'); assert.equal(share(10, 10), '100%'); assert.equal(share(0, 0), '—'); assert.equal(share(1, 3), '33.3%');
  assert.deepEqual([show(null), show(true), show(50000), show(['A', 'B']), show({ a: 1 })], ['blank', 'Yes', '50,000', 'A, B', '{"a":1}']);
  assert.equal(sayDiffs([1, 2, 3, 4].map(i => ({ field: `f${i}`, theirs: i, ours: null }))), 'f1: 1 → blank · f2: 2 → blank · f3: 3 → blank · 1 more');
  const p = { field: 'line', n: 3, open: 3, alone: 3 }; assert.deepEqual(sayPattern({ ...p, side: 'higher', theirs: null, ours: null, gap: 1234.567 }), ['a number', 'higher, 1,234.57 on average']); assert.deepEqual(sayPattern({ ...p, side: null, theirs: 'true', ours: null, gap: null }), ['Yes', 'blank']);
  assert.deepEqual(readWords('A = Approve, D=Decline,'), { A: 'Approve', D: 'Decline' }); assert.equal(wordsText({ A: 'Approve', D: 'Decline' }), 'A = Approve, D = Decline'); assert.deepEqual(readWords(wordsText({ A: 'b c' })), { A: 'b c' });
  assert.equal(said('theirs'), 'To fix in XRules'); assert.equal(said(null), '');
  const e = JSON.parse(example([{ path: 'applicant.income', type: 'number' }, { path: 'applicant.age', type: 'number' }, { path: 'segment' }], [])); assert.deepEqual(e.items[0].input, { applicant: { income: 0, age: 0 }, segment: '' }); assert.deepEqual(e.items[0].answer, { decision: '' });
});

test('words and tolerances are read in full or not at all', () => {
  assert.deepEqual(readWords('A = Approve, with conditions, D = Decline'), { A: 'Approve, with conditions', D: 'Decline' }); assert.deepEqual(readWords('A = Approve, x'), { A: 'Approve, x' }); assert.deepEqual(readWords('A = x = 1, B ='), { A: 'x = 1', B: '' });
  assert.deepEqual(readWords(' '), {}); for (const t of ['A: Approve, D: Decline', 'x, A = Approve', '= Approve']) assert.equal(readWords(t), null, t);
  assert.deepEqual(['', ' 5 ', '0.5', '1,000', '1,234,567.5'].map(readTolerance), [0, 5, 0.5, 1000, 1234567.5]); for (const t of ['0,5', 'ten', '-1', '5%', '1,00']) assert.equal(readTolerance(t), null, t);
});

test('a request is numbered as in the file, not as in the part that was sent', () => {
  assert.equal(inFile('Request 150: "answer" is missing', 600, 200), 'Request 750: "answer" is missing'); assert.equal(inFile('"answer" is missing', 200, 1), 'Request 201: "answer" is missing'); assert.equal(inFile('Choose a file', 200, 200), 'Choose a file');
});
