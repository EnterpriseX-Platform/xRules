// npx tsx --test src/lib/bundle-import.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leavable, toImport, whyNot } from './bundle-import';

const row = (o: any) => ({ kind: 'rules', key: 'age', change: 'added', ...o });
test('any row that would be written can be left out, a new one as well', () => {
  for (const change of ['added', 'changed', 'conflict']) assert.equal(leavable(row({ change })), true); assert.equal(leavable(row({ change: 'unchanged' })), false); assert.equal(leavable(row({ change: 'not imported' })), false);
  for (const o of [{ locked: true }, { waiting: true }, { blocked: 'You may not edit data' }]) assert.equal(leavable(row(o)), false);
});
test('a row the import cannot write says why', () => {
  assert.equal(whyNot(row({ blocked: 'You may not edit data' })), 'You may not edit data'); assert.equal(whyNot(row({ blocked: true, note: 'Locked' })), 'You may not change this here'); assert.equal(whyNot(row({})), '');
});
test('the import is offered while something is left to write', () => {
  assert.equal(toImport([row({}), row({ key: 'b', blocked: 'No' })], new Set()).length, 1); assert.equal(toImport([row({})], new Set(['rules:age'])).length, 0);
});
