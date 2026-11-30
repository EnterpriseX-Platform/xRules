// npx tsx --test src/__tests__/rule-tables.test.ts
// The same fixture runs in the Rust engine (apps/xrules-engine/src/engines/rules/tables.rs): both must agree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evalTable, rangeProblems, tableProblems, condText } from '../services/rule-tables.js';
import { getter } from '../services/expr.js';

const fx = JSON.parse(readFileSync(resolve(process.cwd(), '../xrules-engine/tests/fixtures/rule_tables.json'), 'utf8'));

test('shared fixture: every case works out as the Rust engine does', () => {
  for (const c of fx.cases) {
    const r = evalTable(fx.tables[c.table], getter(c.input), c.name);
    assert.deepEqual(r.value, c.value, `${c.table} ${JSON.stringify(c.input)}`);
    assert.deepEqual(r.outputs, c.outputs, `${c.table} outputs ${JSON.stringify(c.input)}`);
    if (c.reasons) assert.deepEqual(r.reasons, c.reasons);
  }
});

test('a table line in a calculation, used by the next formula line', async () => {
  const { runCalc } = await import('../services/execute.service.js');
  const def = { lines: [
    { name: 'mue', table: fx.tables.grid },
    { name: 'group_line', expr: 'FinalIncome * mue' },
  ] };
  const out = runCalc(def, { yrs: 8, FinalIncome: 40000 });
  assert.equal(out.mue, 9); assert.equal(out.group_line, 360000);
  const many = runCalc({ lines: [{ name: 'app_band', table: fx.tables.lookup_first }] }, { pc: 1, final_score: 700 });
  assert.equal(many.app_band, 10); assert.equal(many.band_text, 'A');
});

test('gaps and overlaps in plain words', () => {
  assert.deepEqual(rangeProblems([{ hi: 10 }, { lo: 10, hi: 20 }, { lo: 20 }]), []);
  const p = rangeProblems([{ hi: 10, hiInc: true }, { lo: 10, hi: 20 }, { lo: 25 }]);
  assert.match(p[0], /Lines 1 and 2 overlap.*10/);
  assert.match(p[1], /Nothing covers 20 to 25/);
  assert.deepEqual(rangeProblems([{ lo: 0, hi: 10 }], false), ['Nothing covers values under 0', 'Nothing covers values from 10']);
  assert.deepEqual(rangeProblems([{ lo: 0, hi: 10 }], true), []);
  assert.deepEqual(tableProblems(fx.tables.grid), []);
  assert.equal(condText({ lo: 5200, loInc: false, hi: 8800, hiInc: true }), 'over 5,200 to 8,800');
});


test('policy words: contains, is any of, within N days, days since, count / any / every … where', async () => {
  const { evaluateTable, withDecisionDate } = await import('../services/table-eval.js');
  const app = { Application: { DeviateCode: 'D001:D004', Gender: 'Female' }, Last: '20251101',
    InternalRecord: { EverRejectCode: '001:004:002', EverRejectDate: '20250101:20251101:20251120' },
    Loans: [{ kind: 'card', opened: '20200101', amount: 5000 }, { kind: 'loan', opened: '20251001', amount: 9000 }] };
  const one = (name: string, cell: string) => withDecisionDate('2025-11-26', () => evaluateTable({ hitPolicy: 'FIRST_MATCH', inputs: [{ name }], outputs: [{ name: 'hit' }], rules: [{ inputs: [cell], outputs: [1] }, { inputs: ['else'], outputs: [0] }] }, app)).hit;
  assert.equal(one('Application.DeviateCode', 'C TXT D004'), 1);
  assert.equal(one('Application.DeviateCode', 'C TXT D002'), 0);
  assert.equal(one('Application.Gender', 'IN Male, Female'), 1);
  assert.equal(one('Last', 'WITHIN 30 DAYS'), 1);
  assert.equal(one('Last', 'WITHIN 20 DAYS'), 0);
  assert.equal(one('Last', 'WITHIN DAYS 30'), 1);
  assert.equal(one('Last', 'SINCE DAYS > 20'), 1);
  assert.equal(one('Last', 'SINCE MONTHS >= 1'), 0);
  const pairs = 'count:InternalRecord.EverRejectCode+InternalRecord.EverRejectDate';
  assert.equal(one(pairs, 'WHERE EverRejectCode IN 001, 004; EverRejectDate WITHIN 45 DAYS; COUNT > 0'), 1);
  assert.equal(one(pairs, 'WHERE EverRejectCode IN 001; EverRejectDate WITHIN 365 DAYS; COUNT >= 1'), 1);
  assert.equal(one(pairs, 'WHERE EverRejectCode IN 002; EverRejectDate WITHIN 5 DAYS; COUNT > 0'), 0);
  assert.equal(one(pairs, '>= 3'), 1);
  assert.equal(one('any:Loans[]', 'WHERE kind = loan; opened WITHIN 90 DAYS'), 1);
  assert.equal(one('all:Loans[]', 'WHERE amount > 4000'), 1);
  assert.equal(one('all:Loans[]', 'WHERE kind = card'), 0);
  assert.equal(one('count:Loans[]', 'WHERE amount > 4000; COUNT = 2'), 1);
});
