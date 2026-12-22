// npx tsx --test src/lib/suggest.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingName, putField, rankName, suggest, take, type Offer } from './suggest';

const f = (label: string, insert = label): Offer => ({ label, insert, kind: 'Field' });
const fn = (label: string, name: string): Offer => ({ label, insert: `${name}(`, kind: 'Function', also: name });
const all = [f('monthly income'), f('monthly payment'), f('income'), f('income total'), f('terms and conditions'), fn('Lowest', 'MIN'), fn('Round', 'ROUND'), f('minimum age')];
const names = (text: string, at = text.length) => suggest(text, at, all)?.items.map(o => o.label) || [];

test('the same order as the list of the sentence editor: exact, starts with, a word inside starts with, anywhere', () => {
  assert.deepEqual(['income', 'incomes', 'monthly income', 'xincome', 'age'].map(l => rankName('income', l)), [0, 1, 2, 3, 9]);
});
test('while a name is typed the fields and functions that fit are offered, the closest first', () => {
  assert.deepEqual(names('inc'), ['income', 'income total', 'monthly income']);
  assert.deepEqual(names('min'), ['Lowest', 'minimum age']);              // MIN is what the function is called in a formula
  assert.deepEqual(names('income ÷ monthly p'), ['monthly payment']);      // a name with a space is read as one name
  assert.deepEqual(names('if monthly i'), ['monthly income']);             // a word of the language before it is no part of it
  assert.deepEqual(names('ROUND(terms and c'), ['terms and conditions']);
});
test('nothing is offered for one letter, a number, quoted text, a word of the language or a finished name', () => {
  for (const t of ['', 'm', '100', 'income + 20', '"mon', 'if', 'income ≥ 5 and', 'income + ', 'zzz']) assert.equal(suggest(t, t.length, all), null, t);
  // a finished name that begins another one is offered with nothing chosen, so Enter still ends the line
  assert.deepEqual(suggest('income', 6, all), { from: 0, hi: -1, items: [all[3]] });
  assert.equal(suggest('monthly income', 14, all), null);
});
test('taking one replaces what was typed of it, and the caret stands after it', () => {
  const s = suggest('2 × mon + 1', 7, all)!;
  assert.deepEqual(take('2 × mon + 1', 7, s, s.items[0]), { text: '2 × monthly income + 1', at: 18 });
  const r = suggest('rou', 3, all)!; assert.deepEqual(take('rou', 3, r, r.items[0]), { text: 'ROUND(', at: 6 });
  // the caret in the middle of a word: its rest goes too
  const m = suggest('monthly pay', 9, all)!; assert.deepEqual(take('monthly pay', 9, m, m.items.find(o => o.label === 'monthly payment')!), { text: 'monthly payment', at: 15 });
});
test('a name that is no data yet is told apart, so it can be asked for', () => {
  assert.equal(missingName('income + spouse salary', 22, all), 'spouse salary'); assert.equal(missingName('income + inc', 12, all), ''); assert.equal(missingName('income + 20', 11, all), ''); assert.equal(missingName('if sp', 5, all), '');
});

test('the field that was asked for takes the place of what the line holds of its name, also when a known word is part of it', () => {
  assert.equal(putField('spouse Applicant.Income + 1', 'spouse Applicant.Income', 'Spouse.Income'), 'Spouse.Income + 1');
  assert.equal(putField('2 * rate + "rate"', 'rate', 'Loan.Rate'), '2 * Loan.Rate + "rate"'); assert.equal(putField('interate + rate', 'rate', 'Loan.Rate'), 'interate + Loan.Rate');
  assert.equal(putField('a + 1', 'gone', 'X.Y'), 'a + 1'); assert.equal(putField('rate + 1', 'rate', '$&'), '$& + 1');
});
