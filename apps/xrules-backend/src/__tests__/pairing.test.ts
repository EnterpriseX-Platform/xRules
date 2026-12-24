// npx tsx --test src/__tests__/pairing.test.ts
// Words of a project and the names of another system: what is suggested by how a name is written, and what is not.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db, person, reset, setTeams } from './fakes.js';
import { pairs, partsOf, suggestPairs, type LegacyField, type Word } from '../platform/migrate/pairing.js';
import { preview } from '../platform/migrate/index.js';

const word = (path: string, type = 'number', term = path): Word => ({ term, path, type }); const field = (path: string, type: LegacyField['type'] = 'number'): LegacyField => ({ path, type });
const said = (words: Word[], fields: LegacyField[]) => suggestPairs(words, fields).map(p => [p.word, p.legacy]);
beforeEach(reset);

test('a name is read by the parts of its last piece', () => {
  assert.deepEqual(partsOf('App.MonthlyIncome'), ['monthly', 'income']); assert.deepEqual(partsOf('worst_dpd_12m'), partsOf('Bureau.WorstDPD12M')); assert.deepEqual(partsOf('XMLFile-id'), ['xml', 'file', 'id']); assert.deepEqual([partsOf(''), partsOf('...')], [[], []]);
});
test('the same name written another way is a pair; a near one is a weaker pair, a far one none', () => {
  assert.deepEqual(suggestPairs([word('monthly_income'), word('credit_score'), word('region', 'text')], [field('App.Score'), field('App.MONTHLYINCOME'), field('App.Branch', 'text')]), [{ word: 'monthly_income', legacy: 'App.MONTHLYINCOME', score: 1 }, { word: 'credit_score', legacy: 'App.Score', score: 0.667 }]);
  assert.deepEqual(said([word('x1', 'number', 'Monthly income')], [field('App.MonthlyIncome')]), [['x1', 'App.MonthlyIncome']], 'the word as it is said counts as well'); assert.deepEqual(said([], [field('a')]), []); assert.deepEqual(said([word('a')], []), []);
});
test('another type weighs against a pair, where the type says something', () => {
  assert.equal(suggestPairs([word('age')], [field('App.Age', 'text')])[0].score, 0.7); assert.deepEqual(said([word('credit_score')], [field('App.Score', 'text')]), []); assert.equal(suggestPairs([word('blocked', 'boolean')], [field('App.Blocked', 'text')])[0].score, 1);
});
test('two that are equally near get no suggestion, and nothing is used twice', () => {
  assert.deepEqual(said([word('score'), word('age')], [field('App.Score'), field('Calc.Score'), field('App.Age')]), [['age', 'App.Age']]); assert.deepEqual(said([word('home.city', 'text'), word('work.city', 'text')], [field('App.City', 'text')]), []);
  assert.deepEqual(said([word('monthly_income'), word('income')], [field('App.MonthlyIncome'), field('App.OtherIncome')]), [['monthly_income', 'App.MonthlyIncome'], ['income', 'App.OtherIncome']]);
});
test('the names of the sample file and the words of the project', async () => {
  const ann = person('ann'); for (const [term, path, type, projectId, deletedAt] of [['Age', 'age', 'number', 'p1', null], ['Monthly income', 'monthly_income', 'money', 'p1', null], ['Total', '@sum(x)', 'number', 'p1', null], ['Gone', 'score', 'number', 'p1', new Date()], ['Debt', 'monthly_debt', 'money', 'p2', null]] as any[]) db('vocabularyTerm').push({ id: `w-${path}`, term, path, type, projectId, deletedAt, values: [] });
  const text = readFileSync(join(__dirname, '../../../../docs/samples/unsecured-strategy.xml'), 'utf8'); const read: any = await preview({ projectId: 'p1', text, fileName: 'a.xml' }, ann, { id: 'ws1', role: 'MEMBER' }); assert.ok(read.fields.some((f: any) => f.path === 'App.Age' && f.type === 'number')); assert.equal(read.fieldsLeft, 0);
  const x = await pairs({ projectId: 'p1', fields: read.fields }, ann); assert.deepEqual(x.words.map(w => w.path).sort(), ['age', 'monthly_income']); assert.deepEqual(x.pairs.map(p => [p.word, p.legacy]).sort(), [['age', 'App.Age'], ['monthly_income', 'App.MonthlyIncome']]);
  assert.deepEqual((await pairs({ projectId: 'p1', fields: 'x' as any }, ann)).pairs, []); assert.deepEqual((await pairs({ projectId: 'p1', fields: [null, { path: 5 }, { path: 'Age' }, { path: 'Age' }] as any }, ann)).pairs, [{ word: 'age', legacy: 'Age', score: 0.7 }], 'what is no name is left out, and a name without a type is a text');
});
test('only who may change the products of the project is told its words', async () => {
  const no = (p: Promise<any>, status: number[]) => assert.rejects(p, (e: any) => { assert.ok(status.includes(e.statusCode), e.message); return true; });
  await no(pairs({ projectId: 'p1' }, person('vi', 'VIEWER')), [403]); await no(pairs({ projectId: 'x1' }, person('ann')), [403, 404]); await no(pairs({}, person('bo')), [400]);
  setTeams([{ name: 'Risk Modeling', members: ['cy'] }]); await no(pairs({ projectId: 'p1' }, person('cy')), [403]);
});
