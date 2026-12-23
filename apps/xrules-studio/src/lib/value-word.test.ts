import test from 'node:test';
import assert from 'node:assert/strict';
import { valueWord } from './kinds';

test('stored codes read as words; what people typed stays as typed', () => {
  assert.equal(valueWord('DECISION_TABLE'), 'Decision table');
  assert.equal(valueWord('FORMULA'), 'Calculation');
  assert.equal(valueWord('draft'), 'Draft');
  assert.equal(valueWord('PUBLISHED'), 'Published');
  assert.equal(valueWord('WAITING_APPROVAL'), 'Waiting approval');
  for (const typed of ['SLA', 'Team-A', 'v2', '—', 'สินเชื่อ']) assert.equal(valueWord(typed), typed);
});
