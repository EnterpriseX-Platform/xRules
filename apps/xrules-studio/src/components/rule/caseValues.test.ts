// npx tsx --test src/components/rule/caseValues.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { caseLines, caseValues, pickCase, readPath, withValues, type TestCase } from './caseValues';

const run = (id: string, status: string, trace: any[]): TestCase => ({ id, name: id, input: { income: 10, applicant: { age: 30 } }, lastStatus: status, lastResult: { output: { _trace: trace } } });
const step = (id: string, output: any, o = {}) => ({ id, output, ...o });

test('a calculation sees what was sent and what the steps before it worked out, not its own or later results', () => {
  const c = run('c', 'PASS', [step('r1', { debt: 4, _errors: {} }), step('r2', { ratio: 0.4 }, { lines: [2, 3] }), step('r3', { limit: 9 })]);
  assert.deepEqual(caseValues(c, 'r2'), { income: 10, applicant: { age: 30 }, debt: 4 }); assert.deepEqual(caseLines(c, 'r2'), [2, 3]);
  assert.deepEqual(caseValues(c, 'other'), { income: 10, applicant: { age: 30 } }); assert.deepEqual(caseValues(undefined, 'r2'), {}); assert.deepEqual(caseLines(null, 'r2'), []);
});
test('the case in the address wins, then a failing case of this rule, then any case of it', () => {
  const cs = [run('a', 'FAIL', [step('x', {})]), run('b', 'PASS', [step('r', {})]), run('c', 'ERROR', [step('r', {})])];
  assert.equal(pickCase(cs, 'a', 'r')!.id, 'a'); assert.equal(pickCase(cs, null, 'r')!.id, 'c'); assert.equal(pickCase(cs, 'gone', 'r')!.id, 'c'); assert.equal(pickCase(cs.slice(0, 2), null, 'r')!.id, 'b');
  assert.equal(pickCase(cs, null, 'none')!.id, 'a'); assert.equal(pickCase([], null, 'r'), undefined); assert.equal(pickCase([{ ...cs[0], _removed: true }], 'a', 'r'), undefined);
});
test('a field is read by its own name first, then along its path', () => {
  assert.equal(readPath({ 'a.b': 1, a: { b: 2 } }, 'a.b'), 1); assert.equal(readPath({ a: { b: 2 } }, 'a.b'), 2); assert.equal(readPath({ a: null }, 'a.b'), undefined); assert.equal(readPath(undefined, 'a'), undefined);
});
test('a value typed over a case changes only that value, and not the case', () => {
  const base = { income: 10, applicant: { age: 30, job: 'x' }, loans: [{ a: 1 }] }; const v = withValues(base, { 'applicant.age': 40, 'loans.a': 2, fresh: 1 });
  assert.deepEqual(v.applicant, { age: 40, job: 'x' }); assert.deepEqual(v.loans, [{ a: 1 }]); assert.equal(v['loans.a'], 2); assert.equal(v.fresh, 1); assert.equal(v.income, 10);
  assert.equal(base.applicant.age, 30); assert.equal(withValues(base, null), base);
});
