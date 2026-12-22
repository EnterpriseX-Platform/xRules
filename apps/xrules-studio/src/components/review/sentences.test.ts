// npx tsx --test src/components/review/sentences.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tableSentences } from './sentences';

const label = (p: string) => p;
/** The condition of one line in words. */
const say = (type: string | undefined, cell: any, o: any = {}) => tableSentences({ inputs: [{ name: 'd', type }], outputs: [], rules: [{ inputs: [cell], reasons: ['R1'], ...o }, { inputs: ['-'] }] }, label)[0].replace(/^If /, '').replace(/ then add reason R1$/, '');

test('a date reads as a date, a number as a number', () => {
  for (const type of ['date', 'string', undefined]) assert.equal(say(type, '>= 20240101', { more: [{ name: 'd', cell: '<= 20240630' }] }), 'd is at least 2024-01-01 and d is at most 2024-06-30', type);
  assert.equal(say('date', '= 20240101'), 'd is 2024-01-01'); assert.equal(say('date', 'IN 20240101, 20240201'), 'd is any of 2024-01-01, 2024-02-01'); assert.equal(say('date', '> 180 days ago'), 'd is more than 180 days ago'); assert.equal(say('date', 'WITHIN DAYS 1000'), 'd is within the last 1,000 days');
  assert.equal(say('date', '-', { or: [{ when: { d: '< 20240101' } }] }), 'd is less than 2024-01-01'); assert.equal(say('date', '> 20241399'), 'd is more than 20,241,399');
  assert.equal(say('number', '>= 20240101'), 'd is at least 20,240,101'); assert.equal(say('string', '= 20240101'), 'd is 20,240,101'); assert.equal(say(undefined, '>= 15000'), 'd is at least 15,000');
  assert.equal(tableSentences({ inputs: [], outputs: [{ name: 'due', type: 'date' }, { name: 'limit', type: 'number' }], rules: [{ inputs: [], outputs: [20240131, 20240131] }] }, label)[0], 'Otherwise due = 2024-01-31, limit = 20,240,131');
});
test('a range says which end it includes, and "not between" is not "between"', () => {
  assert.equal(say('number', 'BTW 1000 AND 2000'), 'd is between 1,000 and 2,000'); assert.equal(say('number', 'BTW RO 20 AND 30'), 'd is from 20 to under 30'); assert.equal(say('number', 'BTW LO 20 AND 30'), 'd is over 20 up to 30'); assert.equal(say('number', '!BTW 20 AND 30'), 'd is not between 20 and 30');
  assert.equal(say('date', 'BTW RO 20240101 AND 20240701'), 'd is from 2024-01-01 to under 2024-07-01'); assert.equal(say('number', '-', { more: [{ name: 'd', cell: 'BTW LO 1 AND 2' }] }), 'd is over 1 up to 2');
});
test('other conditions read as before', () => {
  const rows: [any, string][] = [['= Gold', 'd is Gold'], ['!= A', 'd is not A'], ['null', 'd is empty'], ['!null', 'd has a value'], ['= ', 'd is'], ['SINCE MONTHS >= 6', 'd is at least 6 months ago'], ['C TXT nut', 'd contains nut'], [5, 'd is 5']];
  rows.forEach(([cell, text]) => assert.equal(say('string', cell), text)); assert.equal(say('string', '-'), 'Always add reason R1'); assert.equal(say('string', '_else_'), 'Always add reason R1');
  assert.equal(tableSentences({ inputs: [{ name: 'count:Loans[]' }], rules: [{ inputs: ['WHERE code IN 001, 002; COUNT > 0'], reasons: ['R1'] }] }, label)[0], 'If count of Loans where Loans[].code is any of 001, 002 is more than 0 then add reason R1');
});
