// npx tsx --test src/lib/rule-lines.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cannotView, findInRule, givesText, lineCount, marked, numbersOf, parseFind, productGroups, searchLines } from './rule-lines';

const label = (p: string) => ({ income: 'monthly income', limit: 'credit line' } as Record<string, string>)[p] || p;
const table = { id: 'r1', name: 'Minimum income', type: 'DECISION_TABLE', kind: 'rule', definition: { inputs: [{ name: 'income' }, { name: 'job' }], outputs: [{ name: 'limit' }],
  rules: [{ id: 'a15000', inputs: ['>= 15000', '-'], outputs: [40000] }, { id: 'b', inputs: ['< 15000', 'IN 001, 002'], outputs: [null], reasons: ['M005'] }, { id: 'c', inputs: ['-', '-'], outputs: [0] }] } };
const calc = { id: 'r2', name: 'Debt ratio', type: 'FORMULA', kind: 'rule', definition: { lines: [{ name: 'dsr', expr: 'IF(income>30000,0.4,0.5)' },
  { name: 'limit', table: { kind: 'lookup', inputs: ['income'], rows: [{ when: [{ lo: 15000, hi: 30000 }], then: [2] }, { when: [{ lo: 30000 }], then: [5] }] } }] } };

test('a number is compared as a number, in every way it is written', () => {
  for (const q of ['15000', '15,000', ' 15000 ']) assert.deepEqual(findInRule(table, q, label)?.lines.map(l => l.n), [1, 2]);
  assert.equal(findInRule(table, '1500', label), null, 'part of a number is not that number');
  assert.equal(findInRule(table, '150000', label), null);
  assert.deepEqual(findInRule(calc, '0.4', label)?.lines.map(l => l.n), [1]);
  assert.deepEqual(findInRule(calc, '40%', label)?.lines.map(l => l.n), [1], '40% is stored as 0.4');
});
test('a code with a leading zero is text; an id is never a hit', () => {
  assert.deepEqual(findInRule(table, '001', label)?.lines.map(l => l.n), [2]);
  assert.equal(findInRule(table, '1', label), null);
  assert.equal(findInRule(table, 'a15000', label), null);
  assert.deepEqual(numbersOf('>= 15,000'), [15000]); assert.deepEqual(numbersOf('IN 100,200'), [100, 200]); assert.deepEqual(numbersOf('MIN(x1,100,200)'), [100, 200]);
});
test('a field is found by its name and by its path, only on the lines that use it', () => {
  assert.deepEqual(findInRule(table, 'monthly inc', label)?.lines.map(l => l.n), [1, 2]);
  assert.deepEqual(findInRule(table, 'job', label)?.lines.map(l => l.n), [2]);
  assert.equal(findInRule(calc, 'DEBT', label)?.byName, true);
  assert.equal(findInRule(table, 'credit line', label)?.byName, true, 'what the rule gives counts as the rule');
  assert.equal(findInRule(table, '   ', label), null);
});
test('a row of a table inside a calculation is listed with the number of its line', () => {
  const f = findInRule(calc, '30000', label);
  assert.deepEqual(f?.lines.map(l => l.n), [1, 2, 2]); assert.match(f!.lines[1].text, /credit line: monthly income 15,000 to under 30,000 gives 2/);
  assert.equal(searchLines(calc, label).length, 3);
});
test('kinds without lines are still found', () => {
  assert.equal(findInRule({ name: 'T', type: 'DECISION_TREE', definition: { root: { conditions: [{ field: 'age', op: '>=', value: 21 }] } } }, '21', label)?.inside, true);
  assert.equal(findInRule({ name: 'S', type: 'FLOW', kind: 'flow', graph: { nodes: [{ position: { x: 21 }, data: { budget: 500 } }] } }, '21', label), null);
  assert.equal(findInRule({ name: 'S', type: 'SCORECARD', definition: { attributes: [{ name: 'income', bands: [{ match: { btw: [10, 20] }, points: 35 }] }] } }, '35', label)?.lines[0].text, 'monthly income 10 to 20 gives 35 points');
  assert.equal(findInRule({ name: 'X', type: 'SCRIPT' }, '35', label), null);
});
test('the matching part is marked, the text is kept whole', () => {
  const m = marked('income is at least 15,000, else 1,500', '15000');
  assert.deepEqual(m.filter(x => x.hit).map(x => x.t), ['15,000']); assert.equal(m.map(x => x.t).join(''), 'income is at least 15,000, else 1,500');
  assert.deepEqual(marked('Income (net)', 'income (').filter(x => x.hit).map(x => x.t), ['Income (']);
  assert.deepEqual(parseFind('  '), { text: '', nums: [] });
});
test('rules are numbered in the order they run; a rule in no step comes last', () => {
  const ds = [{ id: 'x' }, { id: 'y' }, { id: 'z' }];
  const g = productGroups({ shape: 'steps', stages: [{ id: 's1', name: 'Policy', items: ['y', 'gone'] }, { id: 's2', name: 'Final', items: ['x', 'y'] }] }, ds);
  assert.deepEqual(g.map(x => [x.title, x.boxes.map(b => `${b.n}${b.d.id}`).join()]), [['1 · Policy', '1y'], ['2 · Final', '2x'], ['Not in a step', '3z']]);
  assert.deepEqual(productGroups({ shape: 'questions' }, [{ id: 'q', question: 'amount' }]).map(x => x.boxes.length), [0, 1, 0]);
});
test('what a rule gives', () => {
  assert.equal(givesText(table, label), 'credit line, reasons'); assert.equal(givesText(calc, label), 'credit line, dsr'); assert.equal(givesText({ type: 'SCRIPT' }, label), '');
});
test('a rule the team may not view has no lines to count, rather than none', () => {
  const hidden = { id: 's', name: 'Income score', type: 'DECISION_TABLE', kind: 'rule', definition: null, canView: false };
  assert.equal(lineCount(hidden), null); assert.equal(lineCount({ ...hidden, canView: true, definition: { rules: [] } }), 0); assert.equal(givesText(hidden, label), '');
  assert.equal(cannotView({ type: 'SCORECARD' }), 'Your team cannot view this scorecard'); assert.equal(findInRule(hidden, 'income', label)?.byName, true);
});
