// npx tsx --test src/__tests__/silent-results.test.ts
// Answers that looked right and were not: a text with a comma read as a list, a total over a list read as 0, a deep tree
// without an answer, a list cut short, lines that did not match setting values, and "^" that was no power.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { calcExpr, executeDmnLocally, runCalc, tryLocalExecutor } from '../services/execute.service.js';
import { runFlow } from '../services/flow-runtime.service.js';
import { matchCell, namesMissing, textHas, winsBy, withDecisionDate, TEXT_FUNCS } from '../services/table-eval.js';
import { execSteps, topicSettings } from '../platform/topic-run.js';
import { buildPlan } from '../platform/sim-plan.js';
import { dmn } from '../platform/migrate/dmn.js';

test('contains: a part of a text, an item of a text that lists codes', () => {
  for (const [text, want, hit] of [
    ['12/5 Moo 3, Sukhumvit Road, Bangkok', 'sukhumvit', true], ['Opened: account closed by bank', 'closed', true], ['Bangkok, Thailand', 'Thailand', true], ['https://example.com/loan', 'loan', true], ['a@x.com,b@x.com', 'x.com', true],
    ['M011:M012', 'M01', false], ['M002:M003', 'M003', true], ['BC1,D2', 'C1', false], ['01:02:10', '1', false], ['100, 200', '100', true], ['ก1,ข2', 'ก1', true], ['ก1,ข2', 'ก', false],
    ['M002:M003:M004', 'M003:M004', true], ['1,500 baht', '1,500', true], ['12 Moo 3, Rayong', 'chonburi', false],
  ] as [string, string, boolean][]) {
    assert.equal(matchCell(`C TXT ${want}`, text), hit, `${text} contains ${want}`); assert.equal(matchCell(`!C TXT ${want}`, text), !hit, `${text} does not contain ${want}`);
    assert.equal(textHas(text.toLowerCase(), want.toLowerCase()), hit);
  }
  assert.equal(TEXT_FUNCS.CONTAINS('5 Rama IX Road, Bangkok', 'Rama'), true); assert.equal(TEXT_FUNCS.CONTAINS('M011:M012', 'M01'), false); assert.equal(TEXT_FUNCS.CONTAINS(['A B', 'C'], 'A'), false);
  // data of a fixed width comes with spaces at its end
  assert.equal(TEXT_FUNCS.CONTAINS('M002:M003', 'M003 '), true); assert.equal(TEXT_FUNCS.CONTAINS('9 Rama IX Road, Bangkok', 'Bangkok '), true);
  // "list has" keeps reading items, whatever they hold
  assert.equal(matchCell('C IN Rama', '5 Rama IX Road, Bangkok'), false); assert.equal(matchCell('C IN Bangkok', '5 Rama IX Road, Bangkok'), true); assert.equal(matchCell('C IN reject', ['Reject']), true);
});

const aggs = {
  '@debt': { fn: 'sum', list: 'loans[]', field: 'balance', where: { field: 'loans[].status', cell: '= open' } }, '@worst': { fn: 'max', list: 'loans[]', field: 'late' }, '@count': { fn: 'count', list: 'loans[]' },
  '@big': { fn: 'count', list: 'loans[]', where: { field: 'loans[].balance', cell: '> cut' } }, '@odd': { fn: 'count', list: 'loans[]', where: { field: 'loans[].status', cell: '= GROUP: Nobody' } }, '@paid': { fn: 'sum', list: 'paid[]', field: 'amount' },
};
const words: any = Object.assign([...Object.keys(aggs), 'income', 'cut'], { types: { ...Object.fromEntries(Object.keys(aggs).map(k => [k, 'number'])), income: 'number', cut: 'number' }, project: { aggs, sets: {}, words: [] } });
const loans = [{ balance: 100, status: 'open', late: 5 }, { balance: '2,000', status: 'open', late: 40 }, { balance: 700, status: 'closed', late: 90 }];
const calc = (input: any, ...lines: [string, string][]) => runCalc({ lines: lines.map(([name, expr]) => ({ name, expr })) }, input, words);

test('a calculation works out a total over a list', () => {
  assert.deepEqual({ ...calc({ income: 4200, loans }, ['ratio', '@debt / income * 100'], ['late', '@worst'], ['n', '@count + 1']) }, { ratio: 50, late: 90, n: 4 });
  assert.deepEqual({ ...calc({ income: 1, loans: [] }, ['a', '@debt + 1'], ['b', '@worst + 1'], ['c', 'IF(ISBLANK(@worst), "none", "some")']) }, { a: 1, b: 1, c: 'none' });
});
test('a total is worked out again where a line changes what it reads', () => {
  assert.deepEqual({ ...calc({ loans }, ['cut', '500'], ['a', '@big'], ['cut', '1000'], ['b', '@big']) }, { cut: 1000, a: 2, b: 1 });
  const out = calc({ loans }, ['x', '@paid'], ['paid', 'loans'], ['y', '@paid']); assert.equal(out.x, 0); assert.equal(out.y, 0);
  // a total that counts by another total follows the list of that one
  const two = { '@a': { fn: 'count', list: 'paid[]', where: { field: '@b', cell: '> 0' } }, '@b': { fn: 'count', list: 'loans[]' } };
  const r = runCalc({ lines: [['x', '@a'], ['loans', 'other'], ['y', '@a']].map(([name, expr]) => ({ name, expr })) }, { loans: [], other: [{}], paid: [{}] }, Object.assign(['@a', '@b', 'loans', 'other', 'paid'], { types: { '@a': 'number', '@b': 'number' }, project: { aggs: two, sets: {}, words: [] } }) as any);
  assert.deepEqual([r.x, r.y], [0, 1]);
  let reads = 0; const seen = loans.map(l => Object.defineProperty({ ...l }, 'balance', { get: () => { reads++; return l.balance; }, enumerable: true }));
  calc({ loans: seen, income: 1 }, ['a', '@debt'], ['b', '@debt + 1'], ['c', '@debt + 2']); assert.ok(reads <= seen.length * 2, `read ${reads} times`);
});
test('a total that cannot be worked out is an error of its line, never 0; a field that begins with "@" stays a field', () => {
  const out = calc({ loans }, ['a', '@odd + 1'], ['b', 'a * 2'], ['c', '1 + 1']); assert.match(out._errors.a.error, /The group "Nobody" is not among/); assert.equal(out._errors.b.dependsOn, 'a'); assert.equal(out.c, 2); assert.equal('a' in out, false);
  assert.equal(runCalc({ lines: [{ name: 'a', expr: '@type' }] }, { '@type': 'Loan' }, Object.assign(['@type'], { types: {} }) as any).a, 'Loan');
  const field = Object.assign(['@type'], { types: {}, project: { strict: true, aggs: {}, sets: {}, words: [{ term: 'type', path: '@type' }] } }) as any;
  assert.equal(runCalc({ lines: [{ name: 'a', expr: 'IF(@type = "Loan", 1, 0)' }] }, {}, field).a, 0);
  // told before approval: only names that are totals, and no text in quotes
  assert.deepEqual(namesMissing({ lines: [{ name: 'a', expr: '@odd + 1' }, { name: 'b', expr: '@type' }, { name: 'c', expr: '"GROUP: X"' }] }, words), { groups: ['Nobody'], words: [] });
});
test('the simulation in the engine leaves a calculation with a total to the API', async () => {
  const stub = (model: string, method: string, value: any) => Object.defineProperty((prisma as any)[model], method, { value: async () => value, configurable: true });
  for (const m of ['flow', 'reasonCode', 'valueSet', 'productSetting', 'decisionLimit']) if ((prisma as any)[m]) stub(m, 'findMany', []);
  stub('vocabularyTerm', 'findMany', [{ term: 'total debt', path: '@debt', type: 'number', aggregate: aggs['@debt'] }]);
  for (const expr of ['@debt * 2', 'IF(ISBLANK(@debt), 1, 2)']) {
    stub('rule', 'findMany', [{ id: 'r1', name: 'Ratio', type: 'FORMULA', projectId: 'p', status: 'DRAFT', definition: { lines: [{ name: 'a', expr }] } }]);
    assert.match(String((await buildPlan({ id: 't', projectId: 'p', stages: [], settings: {} }, {}, [{ income: 1 }])).why), /Ratio uses a total over a list/, expr);
  }
});

test('"^" is a power', () => {
  assert.equal(calc({ income: 3 }, ['a', 'income ^ 2']).a, 9); assert.equal(calc({ income: 2 }, ['a', '10 * (1 + income) ^ 3']).a, 270); assert.equal(calc({}, ['a', '"x^2"']).a, 'x^2');
  assert.equal(calc({ income: '012' }, ['a', '/^[0-9]/.test("012")']).a, true);   // the ^ of a pattern stays
  assert.equal(calcExpr('amount ^ 2 >= 9'), 'amount ** 2 >= 9'); assert.equal(calcExpr('code == "a^b"').includes('"a^b"'), true);
  assert.equal(calcExpr('ยอด ^ 2'), 'ยอด ** 2');
  const cell = (c: string, v: any, scope: any = {}) => withDecisionDate(null, () => matchCell(c, v, scope));
  assert.equal(cell('= rate ^ 2', 9, { rate: 3 }), true); assert.equal(cell('!= rate ^ 2', 9, { rate: 3 }), false);
  // a text that holds the sign is still that text, and does not change which line wins
  assert.equal(cell('= m^2', 'm^2'), true); assert.equal(cell('!= m^2', 'm^2'), false);
  for (const d of [{ rules: [{ inputs: ['> 1'], outputs: ['m^2'] }] }, { rules: [{ inputs: ['= income^2'], outputs: [1] }] }]) assert.equal(winsBy({ inputs: [{ name: 'x' }], outputs: [{ name: 'u' }], ...d }), 'FIRST_MATCH');
});

test('a decision tree answers however deep it is', async () => {
  let root: any = { type: 'then', outputs: { grade: 'deep' } }; for (let i = 0; i < 400; i++) root = { type: 'if', conditions: [{ field: 'x', op: '>', value: i }], then: { type: 'then', outputs: { grade: i } }, else: root };
  assert.deepEqual(await tryLocalExecutor({ type: 'DECISION_TREE', definition: { root } }, { x: -1 }, {}), { grade: 'deep' });
});

test('which line wins where nobody chose: what the server does is what the Studio is told', async () => {
  const plain = { inputs: [{ name: 'x' }], outputs: [{ name: 'hit' }], rules: [{ inputs: ['BTW 1 AND 9'], outputs: [1] }, { inputs: ['BTW 5 AND 9'], outputs: [2] }] };
  assert.equal(winsBy(plain), 'FIRST_MATCH'); assert.deepEqual(await tryLocalExecutor({ type: 'DECISION_TABLE', definition: plain }, { x: 6 }, {}), { hit: 1 });
  assert.equal(winsBy({ ...plain, rules: [{ ...plain.rules[0], reasons: ['R1'] }] }), 'STANDARD'); assert.equal(winsBy({ ...plain, hitPolicy: 'ARRAY' }), 'ARRAY');
});

const n = (id: string, type: string, data: any = {}) => ({ id, type, data: { label: id, ...data } }); const e = (source: string, target: string) => ({ id: `${source}-${target}`, source, target });
test('For each never leaves items out: a list longer than it takes is an error', async () => {
  const go = (count: number, data: any = {}) => runFlow({ nodes: [n('in', 'input'), n('fe', 'foreach', { list: 'input.body.items', rule: 'echo', limit: 50, ...data }), n('out', 'output')], edges: [e('in', 'fe'), e('fe', 'out')] } as any, { body: { items: Array.from({ length: count }, (_, i) => i) } }, (async (_: string, p: any) => p.item) as any);
  assert.equal((await go(1500)).results.length, 1500);
  await assert.rejects(go(3, { max: 2 }), /has 3 items, more than the 2 this step takes/);
});

test('"every line with its result" in a product: a line that did not match sets nothing', async () => {
  const definition = { hitPolicy: 'EVALUATE_ALL', inputs: [{ name: 'score' }], outputs: [{ name: 'band' }], rules: [{ inputs: ['>= 700'], outputs: ['High'], reasons: ['R1'] }, { inputs: ['< 700'], outputs: ['Low'] }] };
  const prep: any = { t: { id: 't', projectId: 'p' }, rules: [{ id: 'r', name: 'Band', type: 'DECISION_TABLE', definition }], flows: [], order: ['r'], base: Object.assign([], { project: { aggs: {}, sets: {}, words: [] } }), words: [], plan: null };
  const run = (score: number) => withDecisionDate(null, () => execSteps(prep, { score }, topicSettings({}))) as Promise<any>;
  assert.equal((await run(720)).output.band, 'High'); assert.equal((await run(600)).output.band, 'Low'); assert.deepEqual((await run(600)).output.reasons, []);
  // no line matches: the else line gives its result
  definition.rules = [definition.rules[0], { ...definition.rules[1], inputs: ['= 600'] }, { inputs: ['else'], outputs: ['None'] }];
  assert.equal((await run(500)).output.band, 'None'); assert.equal((await run(720)).output.band, 'High');
});

test('DMN import says where a hit policy changes its meaning', () => {
  const file = (hp: string) => `<definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" name="d"><decision id="a" name="Band"><decisionTable hitPolicy="${hp}"><input label="Score"><inputExpression typeRef="number"><text>Score</text></inputExpression></input><output name="Band" typeRef="string"/><rule><inputEntry><text>&gt; 5</text></inputEntry><outputEntry><text>"A"</text></outputEntry></rule><rule><inputEntry><text>&gt; 7</text></inputEntry><outputEntry><text>"B"</text></outputEntry></rule></decisionTable></decision></definitions>`;
  const notes = (hp: string) => dmn.parse(file(hp)).report.filter(r => r.kind === 'hit policy').map(r => [r.target, r.status]);
  assert.deepEqual(notes('UNIQUE'), [['FIRST', 'partial']]); assert.deepEqual(notes('OUTPUT ORDER'), [['COLLECT', 'partial']]); assert.deepEqual(notes('FIRST'), []);
});

test('a power in a condition finds a word by its name, in any letter case, as the simulation does; the results stay as they are', () => {
  const table = (cell: string) => ({ type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST', inputs: [{ name: 'x' }], outputs: [{ name: 'r' }], rules: [{ inputs: [cell], outputs: ['monthly income'] }] } });
  const words = [{ term: 'monthly income', path: 'monthly_income' }]; const run = (cell: string, x: number) => executeDmnLocally(table(cell), { monthly_income: 3, x }, words);
  assert.deepEqual(run('= Monthly Income ^ 2', 9), { r: 'monthly income' }); assert.equal(run('= Monthly Income ^ 2', 8), null); assert.equal(run('!= Monthly Income ^ 2', 9), null); assert.deepEqual(run('= monthly_income ^ 2', 9), { r: 'monthly income' });
  // a missing field is refused only where a line gets to it
  const two = (cell: string) => ({ type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST', inputs: [{ name: 'x' }, { name: 'b' }], outputs: [{ name: 'r' }], rules: [{ inputs: [cell, '= A'], outputs: ['yes'] }] } });
  assert.equal(executeDmnLocally(two('!= Monthly Income ^ 2'), { monthly_income: 3, x: 9 }, words), null); assert.throws(() => executeDmnLocally(two('= Monthly Income ^ 2'), { monthly_income: 3, x: 9 }, words), /missing field "b"/);
});
