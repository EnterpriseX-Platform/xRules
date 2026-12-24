// npx tsx --test src/components/rule/tableDef.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as t from './tableDef';
import { findTexts, kindIn, linesFromSheet, newColumns, sheetLines, sheetOfLines } from './tableSheet';
import { textHas } from './textHas';

// a rule with everything the table does not show
const full = (): t.TableDef => ({
  hitPolicy: 'FIRST_MATCH', perItem: { list: 'loans[]', rollup: 'first', note: 'kept' }, totals: [{ name: 'all loans' }], future: 1,
  inputs: [{ name: 'income', type: 'number', label: 'monthly income', unit: 'THB' }, { name: 'age', type: 'number' }], outputs: [{ name: 'limit', type: 'number', hint: 'x' }],
  rules: [
    { id: 'a', inputs: ['>= 100', '-'], outputs: [5], reasons: ['M001'], clear: ['all'], decision: 'Refer', annotation: 'why', match: 'any', or: [{ when: { age: '> 60' } }], more: [{ name: 'income', cell: '< 900' }], seq: ['age', 'income'], groups: ['g'] },
    { id: 'b', inputs: ['< 100', '> 20'], outputs: [0] }, { id: 'z', inputs: ['-', '-'], outputs: [1] }],
});
const rest = ({ inputs, outputs, rules, ...x }: t.TableDef) => x;
const lineRest = ({ inputs, outputs, ...x }: t.Line) => x;

test('an edited cell saves everything else the rule held, "Run for each" and unknown settings included', () => {
  const d = full(); const n = t.setCell(d, 0, 'inputs', 1, '> 30');
  assert.deepEqual(n, { ...d, rules: [{ ...d.rules![0], inputs: ['>= 100', '> 30'] }, d.rules![1], d.rules![2]] });
  assert.deepEqual(d, full());   // the definition handed in is not changed
});
test('no edit of the table drops a setting of the rule or of a line', () => {
  const d = full();
  for (const n of [t.addLine(d).def, t.addLine(d, 'else').def, t.copyLine(d, 0), t.removeLines(d, [1]).def, t.addColumn(d, 'inputs'), t.removeColumn(d, 'inputs', 1).def, t.setColumn(d, 'inputs', 0, { type: 'date' })!, t.setLine(d, 0, { annotation: 'x' })]) {
    assert.deepEqual(rest(n), rest(d)); const { annotation, ...a } = lineRest(n.rules![0]); const { annotation: w, ...b } = lineRest(d.rules![0]); void annotation; void w; assert.deepEqual(a, b);
  }
  assert.deepEqual((t.setColumn(d, 'inputs', 0, { type: 'date' })!.inputs)![0], { name: 'income', type: 'date', label: 'monthly income', unit: 'THB' });
});
test('the choice of which line wins is the one in the definition: an edit after it does not bring the old one back', () => {
  const changed = { ...full(), hitPolicy: 'ARRAY' };
  assert.equal(t.setCell(changed, 0, 'outputs', 0, 7).hitPolicy, 'ARRAY'); assert.equal(t.addLine(changed).def.hitPolicy, 'ARRAY');
  assert.equal(t.policyOf({ hitPolicy: 'first' }), 'FIRST_MATCH'); assert.equal(t.policyOf({}), 'STANDARD');
});
test('run for each: changing the list keeps the rest of the setting, "once" takes it away', () => {
  assert.deepEqual(t.setPerItem(full(), 'cards[]').perItem, { list: 'cards[]', rollup: 'first', note: 'kept' });
  const once = t.setPerItem(full(), ''); assert.equal('perItem' in once, false); assert.equal(once.future, 1);
  assert.deepEqual(t.setPerItem({}, 'x[]').perItem, { list: 'x[]', rollup: 'all' });
});
test('a value typed on a line saved with too few cells is kept', () => {
  const n = t.setCell({ inputs: [{ name: 'a' }, { name: 'b' }], outputs: [{ name: 'x' }], rules: [{ inputs: ['> 1'] }] }, 0, 'outputs', 0, 3);
  assert.deepEqual(n.rules![0], { inputs: ['> 1'], outputs: [3] }); assert.deepEqual(t.setCell(n, 0, 'inputs', 1, '= 2').rules![0].inputs, ['> 1', '= 2']);
});
test('a new line goes before the last "Otherwise" line, and a waiting empty line is used first', () => {
  const one = t.addLine(full(), 'line', 'n'); assert.equal(one.at, 2); assert.deepEqual(one.def.rules!.map(r => r.id), ['a', 'b', 'n', 'z']);
  assert.equal(t.addLine(one.def).at, 2); assert.equal(t.addLine(one.def).def.rules!.length, 4);
  // every line that matches: a last line that only adds a reason is a line like any other
  assert.equal(t.addLine({ inputs: [{ name: 'a' }], rules: [{ id: 'q', inputs: ['-'], reasons: ['M1'] }] }).at, 1);
  const e = t.addLine(full(), 'else', 'e'); assert.deepEqual(e.def.rules![3], { id: 'e', inputs: ['_else_', '_else_'], outputs: [null] }); assert.equal(t.addLine(e.def, 'else').at, 3);
});
test('Undo puts lines and columns back and keeps the edits made since', () => {
  const d = full(); const r = t.removeLines(d, [0, 2]); assert.deepEqual(r.def.rules!.map(x => x.id), ['b']);
  const edited = t.setCell(r.def, 0, 'outputs', 0, 9); const back = t.restoreLines(edited, r.gone);
  assert.deepEqual(back.rules!.map(x => x.id), ['a', 'b', 'z']); assert.deepEqual(back.rules![1].outputs, [9]);
  const c = t.removeColumn(d, 'inputs', 0); assert.deepEqual(c.def.rules![1].inputs, ['> 20']);
  assert.deepEqual(t.restoreColumn(c.def, c.gone), d);
  assert.deepEqual(t.restoreColumn(t.addLine(c.def, 'line', 'n').def, c.gone).rules![2].inputs, ['-', '-']);
});
test('a column can take another field, never one that is already there or none', () => {
  const d = full(); assert.equal(t.setColumn(d, 'inputs', 0, { name: 'age' }), null); assert.equal(t.setColumn(d, 'inputs', 0, { name: ' ' }), null);
  const n = t.setColumn(d, 'inputs', 0, { name: 'salary' })!; assert.deepEqual(n.inputs![0], { name: 'salary', type: 'number', unit: 'THB' }); assert.deepEqual(n.rules![0].seq, ['age', 'salary']);
  assert.equal(t.addColumn({ inputs: [{ name: 'input2' }] }, 'inputs').inputs![1].name, 'input3');
});
test('a copied line is its own line', () => {
  const n = t.copyLine(full(), 0, 'c'); assert.equal(n.rules![1].id, 'c'); assert.deepEqual(n.rules![1].reasons, ['M001']); assert.notEqual(n.rules![1].or, n.rules![0].or);
});
test('changed lines: a new column alone changes no line, a reason or a note does', () => {
  const live = full(); assert.equal(t.lineChanges(t.addColumn(live, 'inputs'), live).of.size, 0);
  const d = t.setLine(t.addLine(t.removeLines(live, [1]).def, 'line', 'n').def, 0, { reasons: [] }); const c = t.lineChanges(d, live);
  assert.deepEqual(Array.from(c.of), [[0, 'Changed'], [1, 'New']]); assert.equal(c.removed, 1); assert.equal(t.lineChanges(d, null).of.size, 0);
});
test('lines that got their ids after the live version was made are still the same lines', () => {
  const bare = { ...full(), rules: full().rules!.map(({ id, ...r }) => r) }; const now = t.setLine(full(), 1, { annotation: 'new note' });
  assert.deepEqual(Array.from(t.lineChanges(now, bare).of), [[1, 'Changed']]); assert.equal(t.lineChanges(t.removeLines(full(), [0]).def, bare).removed, 1);
  assert.equal(t.lineChanges(t.removeLines(full(), [0]).def, bare).of.size, 0);
});
test('?line=120 opens the page with line 120', () => {
  const all = Array.from({ length: 250 }, (_, i) => i); assert.equal(t.lineParam('120', 250), 119); assert.equal(t.pageOf(all, 119), 1); assert.equal(t.pageOf(all, 99), 0);
  for (const bad of ['0', '251', 'x', '1.5', '', null]) assert.equal(t.lineParam(bad, 250), null);
  assert.equal(t.pageOf([3, 7], 5), -1);
});
test('Find reads the sentence, the note, the reasons and the stored values', () => {
  const { rules } = full(); const say = ['If income is at least 100', 'If age', 'Otherwise'];
  assert.deepEqual(t.findLines(rules!, 'at least', say), [0]); assert.deepEqual(t.findLines(rules!, 'WHY', say), [0]); assert.deepEqual(t.findLines(rules!, 'm001', say), [0]); assert.deepEqual(t.findLines(rules!, '> 20', say), [1]);
  assert.deepEqual(t.findLines(rules!, '', say, new Map([[2, 1]])), [2]);
});
test('gaps come before repeats, and one repeat is told once', () => {
  const d = { hitPolicy: 'FIRST_MATCH', inputs: [{ name: 'age', type: 'number' }], outputs: [], rules: [{ inputs: ['> 20'] }, { inputs: ['> 20'] }] };
  const f = t.lineFindings(d, x => x, (_, n) => String(n)); assert.equal(f[0].kind, 'gap'); assert.equal(f.filter(x => x.kind === 'overlap').length, 1); assert.deepEqual(f.find(x => x.kind === 'overlap')!.rows, [1, 2]);
  assert.match(t.findingsText(f), /^\d gaps?, 1 overlap$/);
  // every line that matches: repeats are still told
  assert.equal(t.lineFindings({ ...d, hitPolicy: 'STANDARD' }, x => x, () => '').length, 1);
});
test('lines from a sheet keep what the sheet does not hold, and a copied row becomes its own line', () => {
  const o = { label: (p: string) => (p === 'income' ? 'monthly income' : p), terms: [{ term: 'region', path: 'region', type: 'text' }] };
  const r = linesFromSheet(full(), [['No.', 'Monthly income', 'limit', 'region'], [1, '>= 200', 6, 'A'], [1, '>= 300', 7, '']], 'replace', o).def!;
  assert.deepEqual(rest(r), rest(full())); assert.equal(r.rules![0].id, 'a'); assert.notEqual(r.rules![1].id, 'a'); assert.equal(r.rules![0].decision, 'Refer');
  assert.deepEqual(r.rules![0].inputs, ['>= 200', '-', 'A']); assert.deepEqual(r.rules![0].outputs, [6]); assert.equal(r.inputs!.length, 3);
  assert.deepEqual(linesFromSheet(full(), [['colour'], ['red']], 'add', o), { unknown: ['colour'] });
  const add = linesFromSheet(full(), [['age'], ['> 5']], 'add', o).def!; assert.equal(add.rules!.length, 4); assert.deepEqual(add.rules![3].inputs, ['-', '> 5']);
});

// ---- a range of dates: the cell and a further condition on the same word
const dates = (): t.TableDef => ({ hitPolicy: 'FIRST', inputs: [{ name: 'opened', type: 'date' }, { name: 'age', type: 'number' }], outputs: [], rules: [{ id: 'a', inputs: ['>= 20240101', '> 5'], more: [{ name: 'age', cell: '< 9' }, { name: 'opened', cell: '<= 20240630' }] }, { id: 'b', inputs: ['-', '> 1'] }] });
test('a range of dates typed in a cell is two conditions, and typing over it takes both', () => {
  const r = t.setCond(dates(), 1, 0, '>= 20250101', '<= 20250131').rules![1]; assert.deepEqual(r, { id: 'b', inputs: ['>= 20250101', '> 1'], more: [{ name: 'opened', cell: '<= 20250131' }] });
  const n = t.setCond(dates(), 0, 0, '-').rules![0]; assert.deepEqual(n.inputs, ['-', '> 5']); assert.deepEqual(n.more, [{ name: 'age', cell: '< 9' }]);
  assert.deepEqual(t.setCond(dates(), 0, 0, '> 20240301', '< 20240401').rules![0].more, [{ name: 'age', cell: '< 9' }, { name: 'opened', cell: '< 20240401' }]);
  assert.deepEqual(t.setCond(dates(), 0, 1, '> 6').rules![0].more, dates().rules![0].more);   // numbers: each condition is its own
  const any = { ...dates().rules![0], match: 'any' }; assert.equal(t.closesAt(any, dates().inputs![0], any.inputs![0]), -1);
});
test('a date column renamed, removed and put back takes the whole range with it', () => {
  const d = dates(); assert.deepEqual(t.setColumn(d, 'inputs', 0, { name: 'closed' })!.rules![0].more, [{ name: 'age', cell: '< 9' }, { name: 'closed', cell: '<= 20240630' }]);
  const c = t.removeColumn(d, 'inputs', 0); assert.deepEqual(c.def.rules![0].more, [{ name: 'age', cell: '< 9' }]); assert.deepEqual(t.restoreColumn(c.def, c.gone), d);
});
test('a line says beside its cells what else decides it', () => {
  const say = (n: string, c: any) => `${n} ${c}`; const cols = dates().inputs!; const r = dates().rules![0];
  assert.equal(t.alsoWhen(r, cols, say), 'and age < 9'); assert.equal(t.alsoWhen(dates().rules![1], cols, say), '');
  assert.equal(t.alsoWhen({ match: 'any', inputs: ['> 1', '> 2'] }, cols, say), 'any one of the conditions on the left'); assert.equal(t.alsoWhen({ match: 'any', inputs: ['> 1', '-'] }, cols, say), '');
  assert.equal(t.alsoWhen({ match: 'any', inputs: ['> 1', '> 2'], more: [{ name: 'age', cell: '< 3' }], or: [{ when: { age: '1', opened: '2' } }] }, cols, say), 'any one of the conditions on the left; or age < 3; or age 1 and opened 2');
});
test('lines split by a range of dates are not called overlapping', () => {
  const d = { ...dates(), rules: [dates().rules![0], { id: 'c', inputs: ['>= 20240701', '> 5'], more: [{ name: 'opened', cell: '<= 20241231' }] }] }; assert.deepEqual(t.lineFindings(d, n => n, (_, v) => String(v)), []);
});
test('a range of dates goes to Excel whole and comes back as the same two conditions', () => {
  const d = dates(); const o = { label: (p: string) => p, terms: [] }; const sheet = sheetOfLines(d, o.label);
  assert.deepEqual(sheet, [['No.', 'opened', 'age', 'Reasons'], [1, '2024-01-01 to 2024-06-30', '> 5', ''], [2, '-', '> 1', '']]);
  assert.deepEqual(linesFromSheet(d, sheet, 'replace', o).def!.rules, d.rules!.map((r, i) => ({ ...r, outputs: [], reasons: [], ...(i === 0 && { more: r.more }) })));
  const added = linesFromSheet({ ...d, rules: [] }, sheet, 'add', o).def!.rules!; assert.deepEqual(added[0].inputs, ['>= 20240101', '> 5']); assert.deepEqual(added[0].more, [{ name: 'opened', cell: '<= 20240630' }]); assert.equal('more' in added[1], false);
  // another range, or none, replaces the old one with its end; a column the sheet leaves out keeps its range
  const one = (cells: any[][], def = d) => linesFromSheet(def, [['No.', 'opened'], ...cells], 'replace', o).def!.rules![0];
  assert.deepEqual(one([[1, 'over 1/3/2024 to under 1/4/2024']]).more, [{ name: 'age', cell: '< 9' }, { name: 'opened', cell: '< 20240401' }]); assert.deepEqual(one([[1, '-']]).more, [{ name: 'age', cell: '< 9' }]); assert.deepEqual(one([[1, '>= 2025-01-01']]).inputs, ['>= 2025-01-01', '> 5']);
  assert.deepEqual(linesFromSheet(d, [['No.', 'age'], [1, '> 6']], 'replace', o).def!.rules![0], { ...d.rules![0], inputs: ['>= 20240101', '> 6'], outputs: [] });
  // any one condition is enough: such a line cannot hold a range, so the text stays and the table marks it
  const any = { ...d, rules: [{ id: 'a', match: 'any', inputs: ['-', '> 5'] }] }; assert.deepEqual(one([[1, '2024-01-01 to 2024-06-30']], any).inputs, ['2024-01-01 to 2024-06-30', '> 5']); assert.equal('more' in one([[1, '-']], any), false);
  assert.deepEqual(linesFromSheet({ inputs: [{ name: 'x', type: 'number' }] }, [['x'], ['20 to 30']], 'add', o).def!.rules![0].inputs, ['BTW 20 AND 30']);
});

test('a range of dates nobody touched in Excel is the same line, whatever stands after its end', () => {
  const line = { id: 'a', inputs: ['>=20240101', '> 5'], outputs: [], reasons: [], more: [{ name: 'opened', cell: '<= 20240630' }, { name: 'age', cell: '< 9' }] };
  const d = { ...dates(), rules: [line] }; const o = { label: (p: string) => p, terms: [] };
  assert.deepEqual(linesFromSheet(d, sheetOfLines(d, o.label), 'replace', o).def!.rules, [line]);
});
test('a sheet is read as a cell typed in the table is: ranges, lists, "not" and days; what nobody can read is told', () => {
  const o = { label: (p: string) => p, terms: [] }; const def = (type: string, was: any[] = []): t.TableDef => ({ inputs: [{ name: 'x', type }], outputs: [{ name: 'y' }], rules: was.map((c, i) => ({ id: `r${i}`, inputs: [c] })) });
  const read = (type: string, ...cells: any[]) => { const r = linesFromSheet(def(type), [['x'], ...cells.map(c => [c])], 'add', o); return [...r.def!.rules!.map(l => l.inputs![0]), ...(r.unread || [])]; };
  assert.deepEqual(read('number', '18-25', '18 - 25', '18 to 25', '18 – 25', 'over 5 to 10', '1,500', 30, '>= 30', '1, 2', 'any', 'else'), ['BTW 18 AND 25', 'BTW 18 AND 25', 'BTW 18 AND 25', 'BTW 18 AND 25', 'BTW LO 5 AND 10', '= 1500', '30', '>= 30', 'IN 1, 2', '-', '_else_']);
  assert.deepEqual(read('string', '18-25', 'A, B', 'not A', 'contains road', 'empty', 'Gold', 'not null', 'Startsmart', 'C Industries'), ['18-25', 'IN A, B', '!= A', 'C TXT road', 'null', 'Gold', '!null', '= Startsmart', '= C Industries']);
  assert.deepEqual(read('date', new Date(Date.UTC(2026, 0, 31))), ['2026-01-31']);
  assert.deepEqual(read('number', 'about 20'), ['about 20', 'Line 1, x "about 20": Not a number']);
  assert.deepEqual(linesFromSheet(def('string'), [['x', 'y'], ['A', new Date(Date.UTC(2026, 0, 31))]], 'add', o).def!.rules![0].outputs, ['2026-01-31']);
  // a formula and a value that looks like a condition get their "=", a comparison its space
  assert.deepEqual(read('number', '100 * 12', '>=30', '>60'), ['= 100 * 12', '>= 30', '> 60']);
  const named = (...cells: string[]) => linesFromSheet(def('string'), [['x'], ...cells.map(c => [c])], 'add', { ...o, names: () => ({ exact: new Map(['Any', 'Fixed', '> 5 years'].map(v => [v, v] as [string, string])) }) }).def!.rules!.map(l => l.inputs![0]);
  assert.deepEqual(named('Any', 'Fixed', '> 5 years'), ['= Any', 'Fixed', '= > 5 years']);
  assert.deepEqual(linesFromSheet(def('number', ['IN 100, 300']), [['x'], ['100,200']], 'add', o).def!.rules![1].inputs, ['IN 100, 200']);
  // an older value without its "=" comes back from the sheet as the same condition
  assert.deepEqual(sheetOfLines(def('string', ['Not employed', 'A, B', 'Gold', 'IN A, B']), o.label).slice(1).map(r => r[1]), ['= Not employed', '= A, B', 'Gold', 'IN A, B']);
  // the sheet that an older import left as plain text repairs those lines
  assert.deepEqual(linesFromSheet(def('number', ['18-25']), [['No.', 'x'], [1, '18-25']], 'replace', o).def!.rules![0].inputs, ['BTW 18 AND 25']);
  // a condition the sheet did not change stays as it is stored, also one that is not read
  const kept = linesFromSheet(def('number', ['else', 'about 20']), [['No.', 'x'], [1, 'else'], [2, 'about 20']], 'replace', o); assert.deepEqual(kept.def!.rules!.map(r => r.inputs![0]), ['else', 'about 20']); assert.equal(kept.unread, undefined);
});
test('a new column is told apart by what it holds', () => {
  const sheet = [['age', 'opened', 'code', 'job', 'none'], ['18-25', new Date(Date.UTC(2026, 0, 1)), '001', 'Teacher', ''], ['> 60', '2026-02-01', '002', 'Driver', '-']];
  assert.deepEqual(['age', 'opened', 'code', 'job', 'none', 'nowhere'].map(h => kindIn(sheet, h)), ['number', 'date', 'text', 'text', 'text', 'text']);
  const kinds = (...cells: string[]) => kindIn([['x'], ...cells.map(c => [c])], 'x');
  assert.deepEqual([kinds('contains Silom', 'contains Rama'), kinds('IN TH, SG', 'IN US', '-'), kinds('IN 10, 20', '> 5'), kinds('has a value')], ['text', 'text', 'number', 'text']);
  assert.deepEqual([kinds('18-25', 'not empty', '!null', '_else_'), kinds('IN 001, 002'), kinds('100, 001')], ['number', 'text', 'text']);
});
test('contains reads as the server reads it', () => {
  for (const [text, want, hit] of [['12 Moo 3, Sukhumvit Road', 'Sukhumvit', true], ['M011:M012', 'M01', false], ['M002:M003', 'M003', true], ['M002:M003', 'M003 ', true], ['ก1,ข2', 'ก', false], ['M002:M003:M004', 'M003:M004', true]] as [string, string, boolean][]) assert.equal(textHas(text, want), hit, `${text} ${want}`);
});
test('Find takes a date as the table shows it', () => {
  const d = dates(); const texts = findTexts(d, ['one', 'two']); for (const q of ['2024-01-01', '2024-06-30', '2024-01-01 to 2024-06-30', '20240101']) assert.deepEqual(t.findLines(d.rules!, q, texts), [0], q);
  assert.deepEqual(t.findLines(d.rules!, '2024-05-01', texts), []); assert.deepEqual(t.findLines(d.rules!, 'two', texts), [1]);
});
test('no gap between two days that follow each other, and dates read as dates in what is found', () => {
  const of = (type: string | undefined, ...cells: string[]) => t.lineFindings({ hitPolicy: 'FIRST', inputs: [{ name: 'd', type }], outputs: [], rules: cells.map(c => ({ inputs: [c] })) }, n => n, (_, v) => v.toLocaleString('en-US')).map(f => f.text).filter(x => !/not given/.test(x));
  for (const type of ['date', 'string', undefined]) { assert.deepEqual(of(type, '<= 20240630', '>= 20240701'), [], type); assert.deepEqual(of(type, '<= 20240229', '>= 20240301'), []); assert.deepEqual(of(type, '<= 20241231', '>= 20250101'), []); }
  assert.deepEqual(of('date', '<= 20240630', '>= 20240702'), ['No line covers d over 2024-06-30 up to, not including, 2024-07-02']); assert.deepEqual(of('date', '<= 20240630', '> 20240701'), ['No line covers d over 2024-06-30 to 2024-07-01']); assert.deepEqual(of('date', '< 20240630', '> 20240630'), ['No line covers d = 2024-06-30']);
  assert.deepEqual(of('date', '<= 20240630', '>= 20240601'), []);
  assert.deepEqual(of('number', '<= 20240630', '>= 20240701'), ['No line covers d over 20,240,630 up to, not including, 20,240,701']); assert.deepEqual(of('string', '<= 5', '>= 6'), ['No line covers d over 5 up to, not including, 6']);
});
test('a line found stays while it is edited, until the search changes', () => {
  const rules: t.Line[] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]; const held = new Set<string>();
  assert.deepEqual(t.keepFound(rules, [1], held), [1]); assert.deepEqual(t.keepFound(rules, [], held), [1]);
  assert.deepEqual(t.keepFound([rules[1], rules[2]], [1], held), [0, 1]);   // a line above was removed; one that matches now joins
  assert.deepEqual(t.keepFound(rules, [], new Set()), []);
  const d = t.withIds({ hitPolicy: 'X', rules: [{ id: 'a' }, { inputs: ['-'] }] }); assert.equal(d.rules![0].id, 'a'); assert.ok(d.rules![1].id); assert.equal(d.hitPolicy, 'X'); assert.equal(t.withIds(d), d);
});
test('new columns of a sheet can be results, and their numbers are numbers', () => {
  const o = { label: (p: string) => p, terms: [] as any[] }; const empty: t.TableDef = { hitPolicy: 'FIRST', inputs: [], outputs: [], rules: [] };
  const sheet = [['No.', 'Age', 'Grade', 'Rate', 'Reasons'], ['1', '18-25', 'A', '1,250.5', ''], ['2', '> 25', 'B', '7', 'R1']];
  assert.deepEqual(newColumns(empty, sheet, p => p), [{ title: 'Age', side: 'inputs' }, { title: 'Grade', side: 'inputs' }, { title: 'Rate', side: 'outputs' }]);
  // a table with results: what stands after them is one more, what stands before them is a condition
  assert.deepEqual(newColumns(full(), [['income', 'score', 'limit', 'note']], p => p), [{ title: 'score', side: 'inputs' }, { title: 'note', side: 'outputs' }]);
  assert.deepEqual(newColumns(empty, [['Age']], p => p), [{ title: 'Age', side: 'inputs' }]);
  assert.deepEqual([kindIn(sheet, 'Rate', 'outputs'), kindIn([['x'], ['> 5']], 'x', 'outputs'), kindIn([['x'], ['5 to 9']], 'x', 'outputs'), kindIn([['x'], ['001']], 'x', 'outputs')], ['number', 'text', 'text', 'text']);
  const r = linesFromSheet(empty, sheet, 'add', { ...o, made: { Age: 'age', Grade: 'grade', Rate: 'rate' }, kinds: { Age: 'number', Rate: 'number' }, sides: { Rate: 'outputs' } }).def!;
  assert.deepEqual([r.inputs!.map(c => c.name), r.outputs!.map(c => c.name)], [['age', 'grade'], ['rate']]);
  assert.deepEqual(r.rules!.map(l => l.outputs), [[1250.5], [7]]); assert.deepEqual(r.rules![1].reasons, ['R1']);
  // left out: neither a condition nor a result, though its name is known
  const left = linesFromSheet(full(), [['age', 'score'], ['> 5', '9']], 'add', { ...o, terms: [{ term: 'score', path: 'score' }], sides: { score: 'out' } }).def!; assert.equal(left.inputs!.length, 2); assert.equal(left.outputs!.length, 1);
  // a table that has lines: they get the new result, blank, and Undo takes it away again
  const before = full(); const added = linesFromSheet(before, [['income', 'limit', 'score'], ['> 1', '7', '9']], 'add', { ...o, terms: [{ term: 'score', path: 'score', type: 'number' }], sides: { score: 'outputs' } }).def!;
  assert.deepEqual(added.rules!.map(l => l.outputs), [[5, null], [0, null], [1, null], [7, 9]]); assert.deepEqual(t.undoImport(added, before, added, 'add').rules!.map(l => l.outputs), [[5], [0], [1]]);
  assert.deepEqual(t.undoImport(added, before, added, 'add').outputs, before.outputs);
});
test('Undo of an import: added lines go and later edits stay, replaced lines come back', () => {
  const before = full(); const o = { label: (p: string) => p, terms: [{ term: 'score', path: 'score', type: 'number' }] };
  const added = linesFromSheet(before, [['income', 'score', 'limit'], ['> 1', '> 600', 7]], 'add', o).def!; assert.equal(added.rules!.length, 4); assert.equal(added.inputs!.length, 3);
  const back = t.undoImport(t.setCell(added, 1, 'outputs', 0, 99), before, added, 'add'); assert.equal(back.inputs!.length, 2); assert.deepEqual(back.rules!.map(r => r.id), ['a', 'b', 'z']); assert.deepEqual(back.rules![1].outputs, [99]); assert.deepEqual(back.rules![0], before.rules![0]);
  const replaced = linesFromSheet(before, [['income', 'limit'], ['> 1', 7], ['', ''], ['> 2', 8]], 'replace', o).def!; assert.equal(replaced.rules!.length, 2); assert.deepEqual(t.undoImport({ ...replaced, hitPolicy: 'ARRAY' }, before, replaced, 'replace'), { ...before, hitPolicy: 'ARRAY' });
  assert.equal(sheetLines([['income'], ['> 1'], [null], [' '], ['> 2']]).length, 2);
});
test('first match: a ladder of limits is no finding, a line that is never reached is', () => {
  const of = (hitPolicy: string, ...lines: string[][]) => t.lineFindings({ hitPolicy, inputs: [{ name: 'segment', type: 'string' }, { name: 'score', type: 'number' }], outputs: [], rules: lines.map(inputs => ({ inputs })) }, n => n, (_, v) => String(v));
  assert.deepEqual(of('FIRST', ['= NTC', '>= 550'], ['= NTC', '-'], ['-', '>= 720'], ['-', '>= 660'], ['-', '-']), []);
  const f = of('FIRST', ['-', '>= 600'], ['-', '>= 720'], ['-', '-'], ['= NTC', '-']);
  assert.deepEqual(f.map(x => [x.kind, x.rows, x.text]), [['unused', [1, 2], 'Line 2 is never used: line 1 matches first'], ['unused', [3, 4], 'Line 4 is never used: line 3 matches first']]); assert.equal(t.findingsText(f), '2 lines never used');
  assert.equal(of('UNIQUE', ['-', '>= 600'], ['-', '>= 720']).filter(x => x.kind === 'overlap').length, 1);
  assert.deepEqual(of('COLLECT', ['-', '>= 600'], ['-', '>= 720']), []);
});

test('a day in a new result column is a day, not a division', () => {
  const r = linesFromSheet({ hitPolicy: 'FIRST', inputs: [{ name: 'age', type: 'number' }], outputs: [], rules: [] } as any, [['age', 'Until'], ['> 5', '31/12/2026'], ['> 1', '2026-01-31']], 'add', { label: (x: string) => x, terms: [], made: { Until: 'until' }, kinds: { Until: 'date' }, sides: { Until: 'outputs' } }).def!;
  assert.deepEqual(r.rules!.map(l => l.outputs), [['2026-12-31'], ['2026-01-31']]);
  const mixed = linesFromSheet({ hitPolicy: 'FIRST', inputs: [{ name: 'age', type: 'number' }], outputs: [{ name: 'until', type: 'text' }], rules: [] } as any, [['age', 'until'], ['> 5', '31/12/2026'], ['> 1', 'No limit']], 'add', { label: (x: string) => x, terms: [] }).def!;
  assert.deepEqual(mixed.rules!.map(l => l.outputs), [['2026-12-31'], ['No limit']]);
});
