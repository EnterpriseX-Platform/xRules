// npx tsx --test src/__tests__/date-words.test.ts
// Data fields of type date in formulas: 20250301 is a day in a table too, and two blank dates give blank. The engine: src/sim/expr.rs, src/sim/table.rs.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, reset } from './fakes.js';
import { dateWords } from '../services/date-words.js';
import { runCalc } from '../services/execute.service.js';
import { evaluateTable } from '../services/table-eval.js';
import { buildPlan } from '../platform/sim-plan.js';

beforeEach(() => reset());
const g = (w: string) => `__get(${JSON.stringify(w)})`, d = (w: string) => `__date(${JSON.stringify(w)})`; const isDate = (w: string) => ['x', 'y'].includes(w);

test('"-" of two dates is written as the days between them, and only there', () => {
  const x = g('x'), y = g('y'), n = g('n');
  for (const [code, want] of [
    [`${x} - ${y}`, `__days(${x}, ${y})`], [`(${x} - ${y}) * 10`, `(__days(${x}, ${y})) * 10`], [`IF(${x} - ${y} > 5, 1, 0)`, `IF(__days(${x}, ${y}) > 5, 1, 0)`],
    [`(${x} - ${y}) + (${y} - ${x})`, `(__days(${x}, ${y})) + (__days(${y}, ${x}))`], [`MAX(${x} - ${y}, ${y} - ${x})`, `MAX(__days(${x}, ${y}), __days(${y}, ${x}))`],
    [`${x} - ${y} - ${n}`, `__days(${x}, ${y}) - ${n}`], [`DATE(${n}) - DATE(${x})`, `__days(DATE(${n}), DATE(${x}))`],
  ]) assert.equal(dateWords(code, isDate), want, code);
  for (const code of [`${x} - ${n}`, `${n} - ${x}`, `${x} - ${y} * 2`, `2 * ${x} - ${y}`, `${n} - ${x} - ${y}`, `${n} + ${x} - ${y}`, `${x} - ${y} ** 2`, `${n} - 1`, '"x - y"', x]) assert.equal(dateWords(code, isDate), code, code);
  assert.equal(dateWords(`${x} - ${y}`, () => false), `${x} - ${y}`);
});
test('in a cell of a table the date itself is read as it was sent', () => {
  assert.equal(dateWords(`${g('x')} - ${g('y')}`, isDate, true), `__days(${d('x')}, ${d('y')})`); assert.equal(dateWords(`IF(${g('n')} > 1, ${g('x')}, 0)`, isDate, true), `IF(${g('n')} > 1, ${d('x')}, 0)`);
  assert.equal(dateWords(g('n'), isDate, true), g('n'));
  // two texts would be joined where numbers were added
  for (const code of [`${g('x')} + 1`, `1 + ${g('x')}`]) assert.equal(dateWords(code, isDate, true), code); assert.equal(dateWords(`(${g('x')} - ${g('y')}) + 1`, isDate, true), `(__days(${d('x')}, ${d('y')})) + 1`);
});

const dates = Object.assign(['x', 'y'], { types: { x: 'date', y: 'date' } });
const calc = (expr: string, data: any, words: any = []) => runCalc({ lines: [{ name: 'r', expr }] }, data, words).r;
test('two blank dates give blank; fields that are no dates stay as they were', () => {
  for (const none of [null, undefined, '']) for (const f of ['x - y', '(x - y) * 10', 'DATE(x) - DATE(y)']) assert.ok(Number.isNaN(calc(f, { x: none, y: none }, dates)), `${f} of ${none}`);   // 0 until now
  assert.equal(calc('x - y', { x: null, y: null }), 0); assert.ok(Number.isNaN(calc('DATE(x) - DATE(y)', { x: null, y: null })));
  assert.equal(calc('x - y', { x: '20250301', y: '20250201' }, dates), 28); assert.equal(calc('x - y', { x: 20250301, y: 20250201 }, dates), 28);
  assert.equal(calc('x - y', { x: 20250301, y: 20250201 }), 100);
});
test('the blank days of a calculation are blank for ISBLANK', () => {
  const r = (data: any) => runCalc({ lines: [{ name: 'gap', expr: 'x - y' }, { name: 'none', expr: 'ISBLANK(gap)' }] }, data, dates as any).none;
  assert.equal(r({ x: null, y: null }), true); assert.equal(r({ x: '20250301', y: '20250201' }), false);
});
test('any other result that is no number is not blank, as approved rules were answered before', () => {
  const lines = [{ name: 'DTI', expr: 'debt / income' }, { name: 'none', expr: 'ISBLANK(DTI)' }]; for (const data of [{ debt: 0, income: 0 }, { debt: null, income: null }]) assert.equal(runCalc({ lines }, data).none, false);
  // a line of the same name that is no longer about dates
  assert.equal(runCalc({ lines: [{ name: 'r', expr: 'x - y' }, { name: 'r', expr: '0 / 0' }, { name: 'none', expr: 'ISBLANK(r)' }] }, {}, dates as any).none, false);
  const empty = { hitPolicy: 'FIRST', inputs: [{ name: 'DTI' }], outputs: [{ name: 'hit' }], rules: [{ inputs: ['NULL'], outputs: [1] }, { inputs: ['!NULL'], outputs: [2] }] };
  assert.deepEqual([NaN, null, 0].map(DTI => evaluateTable(empty, { DTI })?.hit), [2, 1, 2]);
});

const cat = (types?: any): any => Object.assign([], { project: { aggs: {}, sets: {}, words: [{ term: 'due date', path: 'Due_date' }, { term: 'paid date', path: 'Paid_date' }], ...(types && { types }) } });
const typed = cat({ Due_date: 'date', Paid_date: 'date' });
test('a condition compares with a date field by day, however the two are spelled', () => {
  const def = { hitPolicy: 'FIRST', inputs: [{ name: 'applied' }], outputs: [{ name: 'hit' }], rules: [{ inputs: ['> due date'], outputs: [1] }, { inputs: ['else'], outputs: [0] }] };
  const hit = (applied: any, Due_date: any, c: any) => evaluateTable(def, { applied, Due_date }, c).hit;
  for (const [applied, due, want, was] of [['2025-04-01', '20250301', 1, 0], ['1/4/2025', '20250301', 1, 0], ['20250401', '2025-03-01', 1, 0], ['2025-02-01', '20250301', 0, 0], ['20250401', '20250301', 1, 1], ['20250401', null, 0, undefined]] as any[]) {
    assert.equal(hit(applied, due, typed), want, `${applied} after ${due}`); if (was !== undefined) assert.equal(hit(applied, due, cat()), was, `${applied} after ${due}, no type`);
  }
});
test('a result works with date fields by day, and a copy of one keeps its text', () => {
  const out = (cell: string, data: any, c: any) => evaluateTable({ hitPolicy: 'FIRST', inputs: [{ name: 'a' }], outputs: [{ name: 'r' }], rules: [{ inputs: ['-'], outputs: [cell] }] }, { a: 1, ...data }, c).r;
  const sent = { Paid_date: '20250301', Due_date: '20250201' };
  assert.equal(out('paid date - due date', sent, typed), 28); assert.equal(out('paid date - due date', sent, cat()), 100);
  assert.equal(out('paid date', sent, typed), '20250301'); assert.equal(out('paid date', sent, cat()), 20250301);
  assert.equal(out('paid date - due date', { Paid_date: null, Due_date: null }, typed), null);
  for (const c of [typed, cat()]) assert.equal(out('paid date + 1', sent, c), 20250302);   // no day, but the number it was before there were types
});

test('a plan for the engine carries the same formulas, and only where there are dates', async () => {
  const add = (id: string, type: string, definition: any) => db('rule').push({ id, slug: id, projectId: 'p1', topicId: 't1', name: id, type, status: 'DRAFT', version: 1, tags: [], definition, ruleVariables: null, inputSchema: null, outputSchema: null, createdAt: new Date(), updatedAt: new Date() });
  const steps = async (type: string) => {
    db('rule').length = 0; db('vocabularyTerm').length = 0;
    for (const path of ['paid', 'due']) db('vocabularyTerm').push({ id: path, projectId: 'p1', term: path, path, type, deletedAt: null, aggregate: null, valueSetId: null });
    add('late', 'FORMULA', { lines: [{ name: 'gap', expr: 'paid - due' }] });
    add('band', 'DECISION_TABLE', { hitPolicy: 'FIRST_MATCH', inputs: [{ name: 'applied' }], outputs: [{ name: 'days' }], rules: [{ inputs: ['> due'], outputs: ['paid - due'] }] });
    const { plan, why } = await buildPlan({ id: 't1', projectId: 'p1', stages: [], settings: {} }, {}, [{ applied: '2025-04-01', paid: '20250301', due: '20250201' }]); assert.equal(why, undefined);
    const of = (name: string) => plan.steps.find((s: any) => s.name === name); return [of('late').lines[0].code, of('band').formulas.due, of('band').results['paid - due'].code];
  };
  assert.deepEqual(await steps('date'), ['__days(__get("paid"), __get("due"))', '__date("due")', '__days(__date("paid"), __date("due"))']);
  const { now } = Date; Date.now = () => now() + 11_000;   // the words of a project are read again after 10 s
  try { assert.deepEqual(await steps('text'), ['__get("paid") - __get("due")', '__get("due")', '__get("paid") - __get("due")']); } finally { Date.now = now; }
});
