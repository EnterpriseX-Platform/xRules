// npx tsx --test src/components/simulation/run-fields.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountOf, badColumn, columnsFrom, numberResults } from './run-fields';

const table = (id: string, ...outputs: any[]) => ({ id, type: 'decision_table', status: 'published', definition: { outputs, rules: [] } });
const calc = (id: string, ...lines: any[]) => ({ id, type: 'formula', status: 'published', definition: { lines } });
const names = (t: any) => numberResults(t).map(x => x.value);

test('the numbers a product works out: the last step first, each once, no texts', () => {
  const topic = { stages: [{ items: ['cap', 'grade'] }, { items: ['line'] }], decisions: [calc('line', { name: 'approved_line', expr: 'x', label: 'approved line' }), calc('cap', { name: 'max_line', expr: 'y' }, { name: 'approved_line', expr: 'z' }),
    table('grade', { name: 'risk_grade', type: 'string' }, { name: 'rate', type: 'number' }, { name: 'factor' }), { ...calc('old', { name: 'gone', expr: '1' }), status: 'archived' }, { id: 'hidden', type: 'formula', status: 'published', definition: null }] };
  assert.deepEqual(numberResults(topic)[0], { value: 'approved_line', label: 'approved line' });
  assert.deepEqual(names(topic), ['approved_line', 'rate', 'factor', 'max_line']); assert.deepEqual(numberResults(undefined), []);
});
test('a scorecard gives its score, a line read from a lookup gives its results', () => {
  assert.deepEqual(names({ decisions: [{ id: 's', type: 'SCORECARD', definition: {} }] }), ['score']);
  assert.deepEqual(names({ decisions: [calc('l', { name: 'found', table: { kind: 'lookup', outputs: ['limit', 'fee'] } })] }), ['found', 'limit', 'fee']);
});
test('the amount is found by its name, and left open when nothing fits', () => {
  const of = (...v: string[]) => amountOf(v.map(value => ({ value, label: value })));
  assert.equal(of('dsr', 'approved_line', 'max_line'), 'approved_line'); assert.equal(of('LineLimit', 'linetotal'), 'linetotal'); assert.equal(of('dsr', 'score'), '');
});
test('the columns of a data set: a case holds them under input, and the bad flag is found by its name', () => {
  const cols = columnsFrom([{ field: 'input.score', distinct: 300 }, { field: 'input.bad_flag', distinct: 2 }, { field: 'bad_flag', distinct: 2 }]);
  assert.deepEqual(cols.map(c => c.name), ['score', 'bad_flag']); assert.equal(badColumn(cols), 'bad_flag');
  assert.equal(badColumn([{ name: 'bad_debt_amount', distinct: 90 }, { name: 'isBad', distinct: 2 }]), 'isBad'); assert.equal(badColumn([{ name: 'badge', distinct: 2 }, { name: 'income', distinct: 2 }]), '');
});
