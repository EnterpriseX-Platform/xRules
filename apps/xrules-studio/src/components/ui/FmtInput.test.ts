// npx tsx --test src/components/ui/FmtInput.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fmtNum, typedText } from './FmtInput';

test('commas leave a number and stay in text', () => {
  for (const [typed, kept] of [['15,000', '15000'], ['-1,500.5', '-1500.5'], [' 1,', '1'], ['', ''], ['Bangkok, Thailand', 'Bangkok, Thailand'], ['"A, B"', '"A, B"'], ['MIN(1, income)', 'MIN(1, income)']]) assert.equal(typedText(typed), kept);
  assert.equal(fmtNum('15000'), '15,000'); assert.equal(fmtNum('2024-01-31'), '2024-01-31');
});
