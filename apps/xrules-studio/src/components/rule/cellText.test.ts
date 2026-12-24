// npx tsx --test src/components/rule/cellText.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { argText, cellArgs, cellShort, cellWrong, compareText, COMPARISONS, date8, exactOf, holdsCodes, isUnfinished, listed, pickedText, readArg, readCond, readList, toRead, type Names } from './cellText';
import { lineWords } from './lineWords';
import { parseCellExpression } from './operators';

const w = lineWords([{ term: 'monthly income', path: 'income' }]);
const col = (kind: Names['kind'], values: string[] = [], more: Names = {}): Names => ({ kind, exact: exactOf(values), has: w.has, toPaths: w.toPaths, ...more });
/** What is stored for a typed text: the cell, the cell and its second condition, or '!' when it is refused. */
const stored = (text: string, n: Names) => { const r = readCond(text, n); return 'problem' in r ? '!' : r.upTo ? `${r.cell} & ${r.upTo}` : r.cell; };
const table = (n: Names, rows: [string, string][]) => rows.forEach(([typed, cell]) => assert.equal(stored(typed, n), cell, `${n.kind}: ${typed}`));

// ---- what is typed against what is stored. Each stored cell was run through the server's matchCell (table-eval.ts).
test('a word with a list of values: a value is that value, whatever it looks like', () => {
  table(col('text', ['Employed', 'Not employed', '10 to 20', 'Bangkok, Thailand', 'Contains nuts', 'Any', 'Empty', 'N/A', 'A+', '100,200', '> 5 years', 'IN stock']), [
    ['Not employed', '= Not employed'], ['10 to 20', '= 10 to 20'], ['Bangkok, Thailand', '= Bangkok, Thailand'], ['Contains nuts', '= Contains nuts'], ['Any', '= Any'], ['Empty', '= Empty'], ['> 5 years', '= > 5 years'], ['IN stock', '= IN stock'],
    ['N/A', '= "N/A"'], ['A+', '= "A+"'], ['100,200', '= 100,200'], ['not Not employed', '!= Not employed'], ['not Employed', '!= Employed'], ['not N/A', '!= "N/A"'], ['any', '-'], ['', '-'], ['empty', 'null'],
    ['Employed, Not employed', 'IN Employed, Not employed'], ['not Employed, A+', '!IN Employed, A+'], ['Employed, Bangkok, Thailand', '!'], ['Other', '= Other']]);
});
test('a list that starts with a value like "Not employed" is a list of values, and so is the value in other capitals', () => {
  const n = col('text', ['Employed', 'Not employed', 'Student', 'Contains nuts', 'None', '10 to 20', 'Any', 'Empty', 'Bangkok, Thailand']);
  table(n, [['Not employed, Student', 'IN Not employed, Student'], ['Not employed, ', 'IN Not employed'], ['not employed, student', 'IN Not employed, Student'], ['Not employed, Retired', 'IN Not employed, Retired'], ['Student, not employed', 'IN Student, Not employed'], ['Contains nuts, None', 'IN Contains nuts, None'], ['10 to 20, None', 'IN 10 to 20, None'],
    ['not employed', '= Not employed'], ['NOT EMPLOYED', '= Not employed'], ['Not Employed', '= Not employed'], ['student', '= Student'], ['bangkok, thailand', '= Bangkok, Thailand'], ['student, bangkok, thailand', '!'], ['not student', '!= Student'], ['not student, none', '!IN Student, None'],
    // as the list of comparisons writes "is not" and "is none of"
    ['not Employed', '!= Employed'], ['not Employed, Student', '!IN Employed, Student'], ['not Not employed, Student', '!IN Not employed, Student'],
    // words of the language, and a value written with its comparison, are taken as they are
    ['any', '-'], ['empty', 'null'], ['not empty', '!null'], ['contains nuts', 'C TXT nuts'], ['= student', '= student'], ['"student"', '= "student"'], ['IN student, None', 'IN student, None']]);
  table(col('text', ['Employed']), [['not employed', '!= Employed']]); table(col('text', ['gold', 'Gold']), [['GOLD', '= GOLD'], ['gold', '= gold']]);
  table(col('number', ['1', '2']), [['1,000', '= 1000'], ['1, 2', 'IN 1, 2']]);
  assert.equal(listed('student ', n), 'Student'); assert.equal(listed('pupil', n), undefined);
  for (const c of ['= student', 'IN student, None', '!IN employed, Student', '!IN Employed, Student', '= Not employed', 'IN Not employed, Student']) { const r = readCond(cellShort(c, n), n); assert.equal('cell' in r && r.cell, c); assert.equal(cellWrong(c, n), '', c); }
});
test('a value picked from the list is that value, and a comparison picked is that comparison', () => {
  const both = col('text', ['employed', 'not employed', 'student']); const is = (l: string) => COMPARISONS.find(c => c.label === l)!;
  assert.equal(pickedText('Not e', 'Not employed', col('text', ['Not employed'])), 'Not employed'); assert.equal(pickedText('Not employed, St', 'Student', both), 'Not employed, Student');
  assert.equal(stored(pickedText('not ', 'employed', both), both), '!= employed'); assert.equal(stored(pickedText('not ', 'student', both), both), '!= student'); assert.equal(stored(pickedText('', 'not employed', both), both), '= not employed');
  assert.equal(stored(compareText(is('is not'), 'employed', '', both), both), '!= employed'); assert.equal(stored(`${compareText(is('is none of'), 'employed', '', both)}student`, both), '!IN employed, student'); assert.equal(stored(`${compareText(is('is any of'), 'employed', '', both)}student`, both), 'IN employed, student');
  assert.equal(compareText(is('is not'), 'student', '', both), 'not student'); assert.equal(compareText(is('is not'), '', '', both), 'not '); assert.equal(compareText(is('is not between'), '1', '2', both), 'not 1 to 2');
  // a condition written with IN takes the names of codes too
  const codes = col('text', ['C1', 'C2'], { show: v => (v === 'C1' ? 'Retail' : v), exact: exactOf(['C1', 'C2'], v => (v === 'C1' ? 'Retail' : v)) }); assert.equal(stored('!IN Retail, C2', codes), '!IN C1, C2');
});
test('the same text typed again over a condition that is marked wrong is read again', () => {
  const was = 'BTW 2024-01-01 AND 2024-06-30', shown = cellShort(was, col('date')), wrong = cellWrong(was, col('date')); assert.notEqual(wrong, '');
  assert.equal(toRead(shown, shown, wrong), true); assert.equal(stored(shown, col('date')), '>= 20240101 & <= 20240630');
  assert.equal(toRead('Gold ', 'Gold', ''), false); assert.equal(toRead('Silver', 'Gold', ''), true); assert.equal(toRead(null, shown, wrong), false);
});
test('a text column', () => {
  table(col('text'), [['Gold', '= Gold'], ['Gold, Silver', 'IN Gold, Silver'], ['in progress', '= in progress'], ['back to school', '= back to school'], ['Grade 1 to 5', '= Grade 1 to 5'], ['001', '= 001'], ['001,002', 'IN 001, 002'], ['100,200', 'IN 100, 200'], ['15,000', '= 15000'], ['100,000', '= 100000'],
    ['N/A', '= "N/A"'], ['Yes - checked', '= "Yes - checked"'], ['Office (north)', '= "Office (north)"'], ['01/02/2024', '= "01/02/2024"'], ['"1,5"', '= "1,5"'], ['= 1,5', '= "1,5"'], ['= a, b', '= a, b'], ['income * 2', '= income * 2'], ['rate * 2', '!'], ['contains nut', 'C TXT nut'], ['starts with ab', 'STARTS ab'],
    ['name of this product', '= name of this product'], ['C IN M1', 'C IN M1'], ['EQ ARR a, b', '!']]);
});
test('a number column', () => {
  table(col('number'), [['30', '= 30'], ['15,000', '= 15000'], ['100,200', '= 100200'], ['100, 200', 'IN 100, 200'], ['1,000, 2,000', 'IN 1000, 2000'], ['1,5', 'IN 1, 5'], ['>=30', '>= 30'], ['≥ 1,500', '>= 1500'], ['> 1,5', '!'], ['> 5o', '!'], ['> 15%', '!'], ['> ', '!'], ['-5 to -1', 'BTW -5 AND -1'],
    ['1,000 to 2,000', 'BTW 1000 AND 2000'], ['20 to under 30', 'BTW RO 20 AND 30'], ['over 20 to 30', 'BTW LO 20 AND 30'], ['not 20 to 30', '!BTW 20 AND 30'], ['over 20 to under 30', '!'], ['30 to 20', '!'], ['1,5 to 3', '!'], ['20 to', '!'], ['20 to abc', '!'],
    ['abc', '!'], ['A, B', '!'], ['income', '!'], ['> monthly income', '> monthly income'], ['> monthly income × 2', '> income * 2'], ['> rate', '!'], ['2024-01-31', '!'], ['> 2024-01-31', '!'], ['BTW low AND high', '!'],
    ['> min RI (own) of this product', '> min RI (own) of this product'], ['min RI of this product', '= min RI of this product'], ['1 to max RI of this product', 'BTW 1 AND max RI of this product']]);
  table(col('number', [], { codes: true }), [['100,200', 'IN 100, 200'], ['15,000', '= 15000'], ['100,000', '= 100000'], ['> 100,200', '> 100200']]);
  assert.equal(holdsCodes(['-', '>= 500', '= 15000']), false); assert.equal(holdsCodes(['IN 100, 300']), true); assert.equal(holdsCodes([], ['001']), true);
});
test('a date column: a range is two conditions, because the server compares "between" as numbers', () => {
  table(col('date'), [['2024-01-01 to 2024-06-30', '>= 20240101 & <= 20240630'], ['1/1/2024 to 30/6/2024', '>= 20240101 & <= 20240630'], ['20240101 to 20240630', '>= 20240101 & <= 20240630'], ['over 2024-01-01 to under 2024-06-30', '> 20240101 & < 20240630'], ['180 days ago to today', '>= 180 days ago & <= today'],
    ['BTW 2024-01-01 AND 2024-06-30', '>= 20240101 & <= 20240630'], ['not 2024-01-01 to 2024-06-30', '!'], ['2024-06-30 to 2024-01-01', '!'], ['2024-01-01 to', '!'], ['2024-01-01 to 2024-02-31', '!'], ['2020 to 2024', '!'],
    ['>= 2024-01-01', '>= 20240101'], ['< 31/12/2024', '< 20241231'], ['> 180 days ago', '> 180 days ago'], ['> 2024-13-01', '!'], ['> 5', '!'], ['2024-01-01', '= 2024-01-01'], ['20240101', '= 20240101'], ['today', '!'], ['soon', '!'], ['WITHIN DAYS 30', 'WITHIN DAYS 30'], ['WITHIN DAYS x', '!'], ['>= TODAY()', '>= TODAY()']]);
  table(col('text'), [['2024-01-01 to 2024-06-30', '>= 20240101 & <= 20240630']]); table(col(undefined), [['2024-01-01 to 2024-06-30', '>= 20240101 & <= 20240630']]);
  assert.equal(date8('2024-02-30'), null); assert.equal(date8('29/02/2024'), '20240229'); assert.equal(date8('5'), null);
});
test('a yes or no column', () => table(col('boolean'), [['yes', '= true'], ['No', '= false'], ['true', '= true'], ['not yes', '!= true'], ['maybe', '!']]));

test('conditions read short in the table', () => {
  const show: [any, string][] = [['-', ''], [null, ''], ['any', ''], ['>= 30', '>= 30'], ['BTW 20 AND 30', '20 to 30'], ['BTW RO 20 AND 30', '20 to under 30'], ['BTW LO 20 AND 30', 'over 20 to 30'], ['!BTW 1 AND 2', 'not 1 to 2'],
    ['= A', 'A'], ['A', 'A'], [5, '5'], ['!= A', 'not A'], ['IN A, B', 'A, B'], ['!IN A,B', 'not A, B'], ['null', 'empty'], ['!null', 'has a value'], ['_else_', 'else'], ['C TXT nut', 'contains nut'], ['WITHIN DAYS 365', 'WITHIN DAYS 365']];
  show.forEach(([cell, text]) => assert.equal(cellShort(cell), text));
  const d = col('date'); assert.equal(cellShort('>= 20240101', d, '<= 20240630'), '2024-01-01 to 2024-06-30'); assert.equal(cellShort('> 20240101', d, '< today'), 'over 2024-01-01 to under today'); assert.equal(cellShort('>= 20240101', d), '>= 2024-01-01');
  assert.equal(cellShort('= "N/A"', col('text')), 'N/A'); assert.equal(cellShort('= Not employed', col('text', ['Not employed'])), 'Not employed'); assert.equal(cellShort('= Not employed', col('text')), '= Not employed');
});
test('what is shown reads back as the same condition or as none, so leaving a cell never changes it', () => {
  const same = (c: any) => { const p = parseCellExpression(c); return JSON.stringify([p.operator, p.args.map(a => String(a).replace(/\s*,\s*/g, ', '))]); };
  const cells = ['IN A', '!IN A', '= in progress', '= IN stock', '= A, B', '= 10 to 20', '= not sure', '= empty', '= any', '= contains x', '= "A, B"', '= ', '> income * 2', 'EQ ARR a,b', '!C IN M1', 'SINCE DAYS > 30', 'WHERE code IN 001, 002; COUNT > 0', 'STARTS ab', 'BTW low AND high', 'BTW 1 AND ', '= 001', '= else', '= -', '= "N/A"', 'BTW 30 AND 20', '= GROUP:High (risk)'];
  for (const n of [{}, col('text'), col('text', ['A', 'B', 'not sure', 'A, B', '10 to 20']), col('number'), col(undefined)]) for (const c of cells) { const r = readCond(cellShort(c, n), n); if ('cell' in r) assert.equal(same(r.cell), same(c), c); else assert.notEqual(cellWrong(c, n), '', c); }
});
test('a stored condition the server does not read as it looks is marked', () => {
  for (const c of ['BTW 2024-01-01 AND 2024-06-30', 'EQ ARR a, b', '= N/A', '> 5o', 'BTW 30 AND 20']) assert.notEqual(cellWrong(c, col(undefined)), '', c);
  for (const c of ['-', '>= 2024-01-01', '>= 20240101', '= Gold', 'IN A, B', '= "N/A"', '> income * 2', '_else_', 'null']) assert.equal(cellWrong(c, col(undefined)), '', c);
});
test('codes show their names and are stored as codes', () => {
  const names = { show: (v: string) => (v === 'C003' ? 'Retail' : v), read: (v: string) => (v === 'Retail' ? 'C003' : v) };
  assert.equal(cellShort('IN C003, C004', names), 'Retail, C004'); assert.equal(stored('Retail', names), '= C003'); assert.equal(stored('not Retail', names), '!= C003');
  const n = col('text', ['C1', 'C2'], { show: v => (v === 'C1' ? 'Not employed' : v), exact: exactOf(['C1', 'C2'], v => (v === 'C1' ? 'Not employed' : v)) }); assert.equal(stored('Not employed', n), '= C1'); assert.equal(cellShort('= C1', n), 'Not employed');
});
test('picking another comparison keeps the values', () => {
  const [a, b] = cellArgs('20 to 30'); const to = (l: string) => stored(COMPARISONS.find(c => c.label === l)!.text(a, b), {});
  assert.equal(to('is over, up to'), 'BTW LO 20 AND 30'); assert.equal(to('is at least'), '>= 20'); assert.equal(to('is empty'), 'null');
  assert.deepEqual(cellArgs('2024-01-01 to 2024-06-30', col('date')), ['2024-01-01', '2024-06-30']); assert.deepEqual(cellArgs('>= 5', {}), ['5', '']);
});
test('results: words are linked, codes keep their zeros, text stays quoted', () => {
  const w = lineWords([{ term: 'monthly income', path: 'income' }], [{ label: 'max loan', path: 'max_loan' }]);
  assert.equal(w.toResult('15,000'), 15000); assert.equal(w.toResult('001'), '"001"'); assert.equal(w.toResult('0'), 0); assert.equal(w.toResult('0.5'), 0.5); assert.equal(w.toResult('true'), true); assert.equal(w.toResult(''), null); assert.equal(w.toResult('1,5'), '1,5'); assert.equal(w.resultKind('1,5'), 'unknown');
  assert.equal(w.toResult('Max loan'), 'max_loan'); assert.equal(w.toResult('monthly income × 2'), 'income * 2'); assert.equal(w.toResult('"Reject"'), '"Reject"');
  assert.equal(w.resultText('max_loan'), 'max loan'); assert.equal(w.resultText('income * 2'), 'monthly income × 2'); assert.equal(w.resultKind('nope'), 'unknown'); assert.equal(w.resultKind('A', 'string'), 'text'); assert.equal(w.resultKind('nope', 'number'), 'unknown'); assert.equal(w.resultKind(3), null);
  assert.equal(w.toPaths('monthly income'), 'monthly income'); assert.equal(w.toPaths('monthly income * 2'), 'income * 2');
  assert.equal(w.toPaths('= Monthly Income ^ 2'), '= income ^ 2'); assert.equal(lineWords([{ term: 'Income', path: 'net' }, { term: 'income', path: 'income' }]).toPaths('Income + income'), 'net + income');
  // a value with brackets or a slash is not a formula, and a longer path is one name
  const n = lineWords([{ term: 'income', path: 'Income.Net' }, { term: 'gross income', path: 'Income.Gross' }]);
  assert.equal(n.toPaths('Self-employed (Income)'), 'Self-employed (Income)'); assert.equal(n.toPaths('> Income.Gross * 2'), '> Income.Gross * 2'); assert.equal(n.toPaths('> Gross Income * 2'), '> Income.Gross * 2'); assert.equal(n.toResult('31/12/2026'), '2026-12-31');
  assert.equal(w.cellWords('> income * 2'), '> monthly income × 2'); assert.equal(w.cellWords('A/B'), 'A/B'); assert.equal(w.cellWords('income'), 'income');
});
test('a comparison picked without a value is not a condition yet', () => {
  for (const x of ['not ', 'contains ', '>= ', ' to ', '20 to ', 'over 20 to', ' to 30', 'not  to ', ' to under ', 'C IN ', '2024-01-01 to ']) { assert.equal(isUnfinished(x), true, x); assert.equal(stored(x, col('text')), '!', x); }
  for (const x of ['', 'empty', 'has a value', 'else', '20 to 30', 'over 1 to 2', 'not Gold', '>= 3', 'Gold', 'back to school', '20 to under 30']) assert.equal(isUnfinished(x), false, x);
});
test('the boxes of a sentence store what the table stores', () => {
  const arg = (op: string, t: string, n: Names) => { const r = readArg(op, t, n); return 'arg' in r ? r.arg : '!'; }; const list = (t: string, n: Names) => { const r = readList(t, { ...n, codes: true }); return 'list' in r ? r.list : '!'; };
  assert.equal(arg('>=', '18,000', col('number')), '18000'); assert.equal(arg('>=', '2024-01-31', col('date')), '20240131'); assert.equal(arg('BTW', '2024-01-31', col('date')), '!'); assert.equal(arg('=', 'N/A', col('text')), '"N/A"'); assert.equal(arg('>', '', col('number')), '!');
  assert.equal(argText('>=', '20240131', col('date')), '2024-01-31'); assert.equal(argText('>=', '20240131', col('number')), '20240131'); assert.equal(argText('=', '"N/A"', col('text')), 'N/A'); assert.equal(argText('=', '"001"', col('text')), '"001"');
  assert.deepEqual(list('100,200', col('number')), ['100', '200']); assert.deepEqual(list('1,000', col('number')), ['1000']); assert.deepEqual(list('A, B', col('text')), ['A', 'B']); assert.equal(list('Bangkok, Thailand', col('text', ['Bangkok, Thailand'])), '!');
});
