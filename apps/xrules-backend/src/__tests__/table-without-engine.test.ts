// A table worked out without the rules engine gives the engine's answer: comparisons, the Else row, the hit policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { executeDmnLocally } from '../services/execute.service.js';

const rows = [
  { id: 'a', inputs: ['>= 650', '<= 40'], outputs: ['A'] },
  { id: 'b', inputs: ['>= 600', '-'], outputs: ['B'] },
  { id: 'e', inputs: ['else', 'else'], outputs: ['D'] },
];
const rule = (hitPolicy?: string) => ({ type: 'DECISION_TABLE', definition: { ...(hitPolicy && { hitPolicy }), inputs: [{ name: 'score', type: 'number' }, { name: 'ratio', type: 'number' }], outputs: [{ name: 'grade', type: 'string' }], rules: rows } });

test('the first matching line answers, not the Else row', () => {
  assert.deepEqual(executeDmnLocally(rule('FIRST'), { score: 700, ratio: 20 }), { grade: 'A' });
  assert.deepEqual(executeDmnLocally(rule('FIRST'), { score: 700, ratio: 60 }), { grade: 'B' });
  assert.deepEqual(executeDmnLocally(rule('FIRST'), { score: 500, ratio: 20 }), { grade: 'D' });
});
test('a table without a hit policy stops at its first line', () => {
  assert.deepEqual(executeDmnLocally(rule(), { score: 700, ratio: 20 }), { grade: 'A' });
});
test('every line with its result marks the lines that match', () => {
  const out = executeDmnLocally(rule('EVALUATE_ALL'), { score: 700, ratio: 60 });
  assert.deepEqual(out.map((r: any) => r._match), [false, true]);
});
test('columns come from the schema when the table lists none', () => {
  const r = { type: 'DECISION_TABLE', inputSchema: { properties: { score: { type: 'number' } } }, outputSchema: { properties: { ok: { type: 'boolean' } } }, definition: { rules: [{ inputs: ['> 60'], outputs: [true] }] } };
  assert.deepEqual(executeDmnLocally(r, { score: 61 }), { ok: true });
});
test('another kind of rule is an error, never a made-up answer', () => {
  assert.throws(() => executeDmnLocally({ type: 'MODEL_CALL', definition: {} }, {}), /rules engine did not answer/);
});
test('a request without one of the columns is refused, as the engine does', () => {
  assert.throws(() => executeDmnLocally(rule('FIRST'), { score: 700 }), /Input is missing field "ratio"/);
});
