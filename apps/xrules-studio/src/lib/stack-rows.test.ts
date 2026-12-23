// npx tsx --test src/lib/stack-rows.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { nameCells, needsName } from './stack-rows';

const table = (html: string) => new JSDOM(`<table>${html}</table>`).window.document.querySelector('table')! as HTMLTableElement;

test('names only the columns whose values do not say what they are', () => {
  assert.equal(needsName('Status'), false); assert.equal(needsName(''), false); assert.equal(needsName('Failed'), true);
});
test('gives each cell its column name and marks the empty ones', () => {
  const t = table('<thead><tr><th>Rule</th><th>Type</th><th>Failed</th><th>Tags</th><th></th></tr></thead><tbody><tr><td>Income</td><td>Table</td><td>3</td><td>—</td><td><button></button></td></tr></tbody>');
  nameCells(t); const [name, type, failed, tags, act] = Array.from(t.tBodies[0].rows[0].cells);
  assert.equal(failed.dataset.of, 'Failed'); assert.equal(type.dataset.of, undefined);
  assert.deepEqual([name, tags, act].map(c => c.hasAttribute('data-none')), [false, true, false]);
});
test('leaves a row with other cells than the head alone', () => {
  const t = table('<thead><tr><th>Rule</th><th>Failed</th></tr></thead><tbody><tr><td colspan="2">Group</td></tr></tbody>');
  nameCells(t); assert.equal(t.querySelector('td')!.dataset.of, undefined);
});
