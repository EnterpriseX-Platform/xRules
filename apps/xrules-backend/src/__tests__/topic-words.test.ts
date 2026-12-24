// npx tsx --test src/__tests__/topic-words.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateTable, matchCell } from '../services/table-eval.js';
import { byDependency, needsOf, planKey } from '../platform/topic-run.js';

test('contains / does not contain on lists and text (116)', () => {
  assert.equal(matchCell('C IN Reject', ['Refer', 'Reject']), true);
  assert.equal(matchCell('!C IN Reject', ['Refer', 'Reject']), false);
  assert.equal(matchCell('!C IN Reject', ['Refer']), true);
  assert.equal(matchCell('!C IN Reject', []), true);
  assert.equal(matchCell('C IN reject', ['Reject']), true);
  assert.equal(matchCell('C IN M005', 'M001:M005'), true);
  assert.equal(matchCell('C TXT bank', 'Big Bank Ltd'), true);
  assert.equal(matchCell('!C TXT bank', 'Shop'), true);
  assert.equal(matchCell('C TXT D001', 'D003:D001'), true);
  assert.equal(matchCell('STARTS D0', 'D003'), true);
  assert.equal(matchCell('STARTS D1', 'D003'), false);
  const def = { hitPolicy: 'FIRST_MATCH', inputs: [{ name: 'outcomes so far' }], outputs: [{ name: 'ok' }], rules: [{ inputs: ['!C IN Reject'], outputs: [1] }, { inputs: ['-'], outputs: [0] }] };
  assert.deepEqual(evaluateTable(def, { 'outcomes so far': ['Refer'] }), { ok: 1 });
  assert.deepEqual(evaluateTable(def, { 'outcomes so far': ['Reject'] }), { ok: 0 });
});

test('an empty result cell sets nothing; a word in a result is its value (126)', () => {
  const def = { hitPolicy: 'STANDARD', inputs: [{ name: 'x' }], outputs: [{ name: 'line' }, { name: 'note' }],
    rules: [{ inputs: ['> 0'], outputs: ['existing_line', null] }, { inputs: ['> 5'], outputs: [null, '"big"'] }] };
  const r = evaluateTable(def, { x: 9, existing_line: 3000 });
  assert.deepEqual(r, [{ line: 3000 }, { note: 'big' }]);
});

test('a calculation that reads the word it sets runs after the one that first sets it (127)', () => {
  const a = { id: 'final', definition: { lines: [{ name: 'FinalCreditLine', expr: 'IF(waive, 0, FinalCreditLine)' }] } };
  const b = { id: 'credit', definition: { lines: [{ name: 'FinalCreditLine', expr: 'income * 2' }] } };
  assert.deepEqual(byDependency(['final', 'credit'], [a, b]), ['credit', 'final']);
  assert.deepEqual([...needsOf(['final', 'credit'], [a, b])].map(([id, of]) => [id, [...of]]), [['final', ['credit']], ['credit', []]]);
});

test('the key of a served plan names its release, its product and each version', () => {
  const rule = { definition: {}, ruleVariables: null, inputSchema: null, outputSchema: null };
  const plan: any = { release: { id: 'rel', name: 'R', scope: 'product' }, product: { rev: 'p3' }, rules: { a: { ...rule, version: 2 }, b: rule }, flows: { f: { version: 4 }, g: { graph: {} }, h: {} }, left: [] };
  assert.equal(planKey(plan), 'rel|p3|a@2,b@|f@4,g@release,h@working');
  assert.equal(planKey({ release: null, rules: {}, flows: {}, left: [] }), '|||');
});
