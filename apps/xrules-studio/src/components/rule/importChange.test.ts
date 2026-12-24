// npx tsx --test src/components/rule/importChange.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wordDiff } from '../review/changes';
import { importChange, importKinds, importWords } from './importChange';
import { linesFromSheet, sheetOfLines } from './tableSheet';
import type { TableDef } from './tableDef';

const x = (p: string) => p; const o = { label: x, terms: [{ term: 'score', path: 'score', type: 'number' }] };
const table = (): TableDef => ({ hitPolicy: 'FIRST_MATCH', inputs: [{ name: 'income', type: 'number' }, { name: 'age', type: 'number' }], outputs: [{ name: 'limit', type: 'number' }],
  rules: [{ id: 'a', inputs: ['>= 100', '-'], outputs: [5], clear: ['all'] }, { id: 'b', inputs: ['< 100', '> 20'], outputs: [0] }, { id: 'c', inputs: ['< 50', '-'], outputs: [2] }, { id: 'z', inputs: ['-', '-'], outputs: [1] }] });
const after = (sheet: any[][], mode: 'add' | 'replace') => importChange(table(), linesFromSheet(table(), sheet, mode, o).def!, x);

test('replace with line numbers: changed, new, removed and unchanged, with the old and the new value', () => {
  const s = sheetOfLines(table(), x); const c = after([s[0], s[1], [2, '< 100', '> 25', 0, ''], ['', '< 10', '-', 3, ''], s[4]], 'replace');
  assert.deepEqual(c.rows.map(r => r.kind), ['same', 'changed', 'removed', 'new', 'same']); assert.equal(importWords(c), '1 changed · 1 new · 1 removed · 2 unchanged'); assert.deepEqual(importKinds(c), ['changed', 'new', 'removed']);
  const [was, now] = wordDiff(c.rows[1].before!, c.rows[1].after!).map(bits => bits.filter(b => b.diff).map(b => b.text)); assert.deepEqual([was, now], [['20'], ['25']]);
});
test('add: the lines that are there stay unchanged, also beside a new column, which is no line', () => {
  const c = after([['income', 'score', 'limit'], ['> 1', '> 600', 7]], 'add');
  assert.equal(importWords(c), '1 new · 4 unchanged'); assert.ok(c.rows.some(r => r.where === 'Column score' && r.kind === 'new'));
});
test('replace without line numbers: same content, then same place; what the sheet cannot hold is shown as lost', () => {
  const s = sheetOfLines(table(), x).map(r => r.slice(1)); s[2] = ['< 100', '> 25', 0, '']; const c = after(s, 'replace');
  assert.deepEqual(c.rows.map(r => r.kind), ['changed', 'changed', 'same', 'same']); assert.match(c.rows[0].before!, /clear all/); assert.doesNotMatch(c.rows[0].after!, /clear all/);
});
test('the same sheet back changes nothing', () => { const c = after(sheetOfLines(table(), x), 'replace'); assert.equal(importWords(c), '4 unchanged'); assert.deepEqual(importKinds(c), []); });
test('columns known by an id only are told apart', () => {
  const d = (first: string): TableDef => ({ inputs: [{ id: 'income' }, { id: 'age' }], outputs: [], rules: [{ id: 'a', inputs: [first, '> 5'] }] });
  assert.deepEqual(importKinds(importChange(d('> 1'), d('> 2'), x)), ['changed']);
});
test('20,000 lines are compared in time, both ways, also when the stretches of a sheet without numbers have another length', () => {
  const d: TableDef = { inputs: [{ name: 'income', type: 'number' }], outputs: [{ name: 'limit', type: 'number' }], rules: Array.from({ length: 20_000 }, (_, i) => ({ id: `r${i}`, inputs: [`>= ${i}`], outputs: [i] })) };
  const rows = d.rules!.flatMap((r, i) => (i % 200 === 1 ? [] : [[r.inputs![0], i % 200 ? i + 0.5 : i]]));
  for (const mode of ['add', 'replace'] as const) {
    const next = linesFromSheet(d, [['income', 'limit'], ...rows], mode, o).def!; const t = performance.now(); const c = importChange(d, next, x); const ms = performance.now() - t; console.log(`# ${mode}: ${ms.toFixed(0)} ms`);
    assert.ok(ms < 5000, `${ms.toFixed(0)} ms`); assert.equal(c.rows.filter(r => r.kind === (mode === 'add' ? 'new' : 'removed') && !r.minor).length, mode === 'add' ? rows.length : 100);
  }
});
