// npx tsx --test src/__tests__/excel-import.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { workbookText, isWorkbook, excel, readCondition, readResult, casesFrom, dateOf, type ExcelPlan } from '../platform/migrate/excel.js';
import { db, person, reset } from './fakes.js';
import { IMPORTERS, preview, importFile, getPath, onItsDay, casesIn } from '../platform/migrate/index.js';
import { readFile, start } from '../platform/shadow.js';
import { evaluateTable, matchCell, resultValue } from '../services/table-eval.js';

const book = async (sheets: Record<string, any[][]>, more?: (wb: ExcelJS.Workbook) => void) => { const wb = new ExcelJS.Workbook(); for (const [n, rows] of Object.entries(sheets)) { const ws = wb.addWorksheet(n); rows.forEach(r => ws.addRow(r)); } more?.(wb); return Buffer.from(await wb.xlsx.writeBuffer()); };
const plan = async (sheets: Record<string, any[][]>, opts: any = {}, more?: (wb: ExcelJS.Workbook) => void) => excel.parse(await workbookText(await book(sheets, more), 'x.xlsx'), opts) as ExcelPlan;
const defs = (p: ExcelPlan) => p.topics.flatMap(t => t.steps.map(s => s.rules[0]));
const cell = (t: any, words = new Map<string, string>()) => { const r = readCondition(t, words); return r.wrong ? `!! ${r.wrong}` : r.cell + (r.upTo ? ` & ${r.upTo}` : ''); };

test('conditions as people type them', () => {
  const want: [any, string][] = [
    ['', '-'], [null, '-'], ['-', '-'], ['Any', '-'], ['ทั้งหมด', '-'], [650, '= 650'], [true, '= true'], ['Gold', '= Gold'], ['>= 650', '>= 650'], ['≥650', '>= 650'], ['< 1,000,000', '< 1000000'], ['<>Gold', '!= Gold'], ['not Gold', '!= Gold'], ['Not employed', '!= employed'],
    ['18-65', 'BTW 18 AND 65'], ['18 – 65', 'BTW 18 AND 65'], ['18 to 65', 'BTW 18 AND 65'], ['18 ถึง 65', 'BTW 18 AND 65'], ['20 to under 30', 'BTW RO 20 AND 30'], ['over 20 to 30', 'BTW LO 20 AND 30'], ['[18..65)', 'BTW RO 18 AND 65'], ['(0..100]', 'BTW LO 0 AND 100'], ['-10 to -5', 'BTW -10 AND -5'],
    ['>= 600 and < 700', 'BTW RO 600 AND 700'], ['>600, <=700', 'BTW LO 600 AND 700'], ['> 600 and < 700', '> 600 & < 700'], ['10,000 - 20,000', 'BTW 10000 AND 20000'], ['30%-40%', 'BTW 0.3 AND 0.4'], ['<= 40%', '<= 0.4'],
    ['A, B', 'IN A, B'], ['A; B; C', 'IN A, B, C'], ['not A, B', '!IN A, B'], ['1,234', '= 1234'], ['1, 2, 3', 'IN 1, 2, 3'], ['blank', 'null'], ['not blank', '!null'], ['ไม่เกิน 30', '<= 30'], ['ตั้งแต่ 20', '>= 20'], ['มากกว่า 5', '> 5'], ['less than 5', '< 5'], ['at least 5', '>= 5'],
    ['Island', '= Island'], ['Overdraft', '= Overdraft'], ['India', '= India'], ['Maximum plan', '= Maximum plan'], ['New-Card', '= New-Card'], ['A-1', '= A-1'], ['"A, B"', '= "A, B"'],
    ['01/02/2025 - 28/02/2025', '>= 2025-02-01 & <= 2025-02-28'], ['>= 2025-01-01', '>= 2025-01-01'], ['1/1/2568', '= 2025-01-01'], [{ date: '2025-01-05' }, '= 2025-01-05'],
  ];
  const odd = want.filter(([t, w]) => cell(t) !== w).map(([t, w]) => `${JSON.stringify(t)}: ${cell(t)} instead of ${w}`);
  assert.deepEqual(odd, []);
  for (const t of ['> 30 days', '65-18', '>=', '< A and > B']) assert.match(cell(t), /^!!/, t);
  assert.equal(readCondition({ date: '2025-01-05' }, new Map(), true).wrong?.startsWith('Excel turned this cell into the date'), true);
  const w = new Map([['income', 'Income'], ['existing debt', 'Existing_debt']]);
  assert.equal(cell('> Income', w), '> Income'); assert.equal(cell('<= Income * 0.4 - Existing debt', w), '<= Income * 0.4 - Existing_debt'); assert.equal(cell('<= 40% x Income', w), '<= 0.4 * Income');
  assert.equal(readResult('Income x 5', w).value, 'Income * 5'); assert.equal(readResult('Income', w).value, '"Income"'); assert.equal(readResult('Refer to branch', w).value, 'Refer to branch'); assert.equal(readResult('007', w).value, '007'); assert.equal(readResult('yes', w).value, 'yes'); assert.equal(readResult('1,000', w).value, 1000);
  assert.equal(dateOf('31/02/2025'), '');
});

test('IF and THEN above the columns, a title, notes, merged cells and an else line', async () => {
  const p = await plan({ Eligibility: [['Who may apply'], ['', 'IF', '', 'THEN', '', ''], ['No.', 'Segment', 'Monthly income [applicant.income]', 'Decision', 'Limit', 'Remark'], [1, 'Salary', '>= 30,000', 'Approve', 50000, 'usual'], [2, '', '15,000 - 29,999', 'Refer', 0, ''], [3, 'Else', '', 'Decline', 0, '']] }, {}, wb => { const ws = wb.worksheets[0]; ws.mergeCells('B2:C2'); ws.mergeCells('B4:B5'); });
  const [r] = defs(p); assert.equal(r.name, 'Who may apply'); assert.equal(p.report.filter(x => x.status !== 'mapped').length, 0, JSON.stringify(p.report));
  assert.deepEqual(r.definition.inputs, [{ name: 'Segment', label: 'Segment', type: 'string' }, { name: 'applicant.income', label: 'Monthly income', type: 'number' }]);
  assert.deepEqual(r.definition.outputs.map((o: any) => [o.name, o.type]), [['Decision', 'string'], ['Limit', 'number']]);
  assert.deepEqual(r.definition.rules, [{ id: 'r1', inputs: ['= Salary', '>= 30000'], outputs: ['Approve', 50000], note: 'usual', decision: 'Approve' }, { id: 'r2', inputs: ['= Salary', 'BTW 15000 AND 29999'], outputs: ['Refer', 0], decision: 'Refer' }, { id: 'r3', inputs: ['_else_', '_else_'], outputs: ['Decline', 0], decision: 'Decline' }]);
  const ask = (input: any) => (evaluateTable(r.definition, input) as any); const flat = (x: any) => JSON.stringify(x);
  assert.match(flat(ask({ Segment: 'Salary', applicant: { income: 40000 } })), /Approve/); assert.match(flat(ask({ Segment: 'Salary', applicant: { income: 20000 } })), /Refer/); assert.match(flat(ask({ Segment: 'Other', applicant: { income: 90000 } })), /Decline/);
});

test('without IF and THEN the results are guessed, said, and can be put right', async () => {
  const sheets = { Rates: [['Grade', 'Tenor', 'Rate', 'Fee'], ['A', '<= 12', 0.1, 100], ['A', '> 12', 0.12, 100], ['B', '', 0.2, 200]] };
  const p = await plan(sheets); assert.deepEqual(p.tables[0].columns.map((c: any) => [c.role, c.sure]), [['if', false], ['if', false], ['then', false], ['then', false]]);
  const said = p.report.find(r => r.kind === 'decision table')!; assert.equal(said.status, 'partial'); assert.match(said.note!, /Taken as results: Rate, Fee/);
  const q = await plan(sheets, { fieldMap: { tables: { [p.tables[0].key]: { roles: ['if', 'if', 'then', 'skip'], hitPolicy: 'collect' } } } });
  assert.deepEqual(defs(q)[0].definition.outputs.map((o: any) => o.name), ['Rate']); assert.equal(defs(q)[0].definition.hitPolicy, 'COLLECT'); assert.equal(q.report.find(r => r.kind === 'decision table')!.status, 'mapped');
  const arrows = await plan({ T: [['Age', '=> Result'], ['> 20', 'ok']] }); assert.equal(arrows.tables[0].columns[1].role, 'then'); assert.equal(arrows.tables[0].columns[1].title, 'Result'); assert.equal(arrows.tables[0].columns[1].sure, true);
  const lines = await plan({ T: [['Rule', 'Grade', 'Limit asked', 'Decision', 'Line'], ['R1', 'A', '', 'Approve', 200], ['R2', 'B', '> 5', 'Refer', 0]] }); assert.deepEqual(lines.tables[0].columns.map((c: any) => c.role), ['note', 'if', 'if', 'then', 'then'], 'a credit line is a result'); assert.equal(defs(lines)[0].definition.rules[0].note, 'R1');
  const plainOnes = await plan({ T: [['Code', 'Name'], ['A', 'x'], ['B', 'y']] }); assert.deepEqual(plainOnes.tables[0].columns.map((c: any) => c.role), ['if', 'then']);
});

test('several tables: order by what they use, two on one sheet, texts beside them, test cases', async () => {
  const p = await plan({
    Notes: [['Policy of the retail team']],
    Final: [['IF', 'THEN'], ['Grade', 'Decision'], ['A, B', 'Approve'], ['C', 'Decline']],
    Scores: [['Grade table'], ['IF', 'THEN'], ['Score', 'Grade'], ['>= 700', 'A'], ['600 to under 700', 'B'], ['< 600', 'C'], [], ['Fee table'], ['Hit policy: Collect'], ['IF', 'THEN'], ['Channel', 'Fee'], ['Web', 10], ['', 5]],
    'Test cases': [['Case', 'Score', 'Channel', 'Expected Decision', 'Expected Grade'], ['good', 710, 'Web', 'Approve', 'A'], ['bad', 500, 'Shop', 'Decline', 'C']],
  }, { name: 'Retail' });
  assert.deepEqual(p.topics.map(t => t.name), ['Retail']); const names = p.topics[0].steps.map(s => s.name); assert.ok(names.indexOf('Grade table') < names.indexOf('Final'), names.join()); assert.equal(names.length, 3);
  assert.equal(defs(p).find(r => r.name === 'Fee table')!.definition.hitPolicy, 'COLLECT');
  assert.deepEqual(p.cases, [{ name: 'good', input: { Score: 710, Channel: 'Web' }, expected: { Decision: 'Approve', Grade: 'A' } }, { name: 'bad', input: { Score: 500, Channel: 'Shop' }, expected: { Decision: 'Decline', Grade: 'C' } }]);
  assert.ok(p.report.some(r => r.source.includes('Notes') && r.status === 'unmapped')); assert.deepEqual(p.words!.map(w => [w.path, w.type]).sort(), [['Channel', 'text'], ['Decision', 'text'], ['Fee', 'number'], ['Grade', 'text'], ['Score', 'number']]);
});

test('what cannot be read is said with its cell, and never dropped without a word', async () => {
  const p = await plan({ T: [['IF', 'IF', 'THEN'], ['Days late', 'Bucket', 'Action'], ['> 30 days', '= X', 'Call'], [new Date(Date.UTC(2025, 0, 5)), '', 'Letter'], ['1-5', '', { formula: 'A1&"x"', result: 'SMS' }], ['', '', 'Nothing'], ['6-9', '', 'Never']] });
  const by = (s: string) => p.report.find(r => r.source.startsWith(s)); assert.equal(by('T!A3')?.status, 'unmapped'); assert.match(by('T!A3')!.note!, /not a number/); assert.match(by('T!C5')!.note!, /formula/);
  assert.match(by('T!A4')?.note || '', /turned this cell into the date/); assert.match(p.report.find(r => r.kind === 'line')!.note!, /1 below it never answer/);
  assert.equal(p.report.filter(r => r.status === 'unmapped').length, 2, JSON.stringify(p.report));
  const none = await plan({ T: [['only a text']] }); assert.equal(none.topics.length, 0); await assert.rejects(workbookText(Buffer.from('PK\u0003\u0004 no'), 'x.xlsx'), /could not be opened/);
});

test('csv, Thai titles, and finding the importer', async () => {
  const txt = await workbookText(Buffer.from('\ufeffเงื่อนไข,เงื่อนไข,ผลลัพธ์\nอายุ,กลุ่มลูกค้า,ผลการพิจารณา\n20 ถึง 60,พนักงาน,ผ่าน\nอื่นๆ,,ไม่ผ่าน\n'), 'กฎ.csv'); assert.equal(IMPORTERS.find(i => i.detect(txt, 'กฎ.csv'))?.key, 'excel');
  const p = excel.parse(txt) as ExcelPlan; const d = defs(p)[0].definition; assert.deepEqual(d.inputs.map((c: any) => c.name), ['อายุ', 'กลุ่มลูกค้า']); assert.deepEqual(d.rules.map((r: any) => r.inputs), [['BTW 20 AND 60', '= พนักงาน'], ['_else_', '_else_']]);
  assert.match(JSON.stringify(evaluateTable(d, { 'อายุ': 30, 'กลุ่มลูกค้า': 'พนักงาน' })), /"ผ่าน"/); assert.match(JSON.stringify(evaluateTable(d, { 'อายุ': 70, 'กลุ่มลูกค้า': 'พนักงาน' })), /ไม่ผ่าน/);
  assert.equal(isWorkbook(Buffer.from('<definitions/>'), 'a.dmn'), false); assert.equal(isWorkbook(await book({ a: [[1]] }), 'noname'), true);
  assert.deepEqual(casesFrom(await workbookText(Buffer.from('Age,Expected limit\n30,"1,000"\n'), 'c.csv')), [{ name: 'Case 1', input: { Age: 30 }, expected: { limit: 1000 }, counted: true }]); await assert.rejects(async () => casesFrom(await workbookText(Buffer.from('a,b\n1,2\n'), 'c.csv')), /No test cases/);
});

test('the outcome of the product comes from the last table that decides; a reserved name keeps its own value', async () => {
  const p = await plan({ Pre: [['IF', 'THEN'], ['Age', 'Result'], ['< 20', 'Decline'], ['Else', 'Go on']], End: [['IF', 'THEN'], ['Result', 'outcome'], ['Decline', 'Decline'], ['Go on', 'Approve']] });
  const [pre, end] = defs(p); assert.deepEqual(pre.definition.rules.map((r: any) => r.decision), [undefined, undefined], 'only the last one speaks for the product');
  assert.deepEqual(end.definition.rules.map((r: any) => r.decision), ['Decline', 'Approve']); assert.equal(end.definition.outputs[0].name, 'Outcome', '"outcome" is the product\'s own word');
  assert.ok(p.report.some(r => r.kind === 'outcome of the product' && r.status === 'mapped'));
  const none = await plan({ T: [['IF', 'THEN'], ['Age', 'Fee'], ['< 20', 10], ['Else', 20]] });
  assert.ok(none.report.some(r => r.kind === 'outcome of the product' && r.status === 'partial'), 'a workbook without a decision says every request counts as approved');
});

test('a title cannot reach outside the data of a case, and a file that unpacks to gigabytes is not opened', async () => {
  const p = await plan({ Cases: [['Case', 'Age [__proto__.polluted]', '__proto__', 'Expected Result'], ['a', 1, 2, 'x']], T: [['IF', 'THEN'], ['Age', 'Result'], ['< 20', 'x']] });
  assert.equal(({} as any).polluted, undefined); assert.equal(p.cases.length, 1); assert.equal(Object.getPrototypeOf(p.cases[0].input), Object.prototype);
  const buf = await book({ T: [['Age', 'Result'], ['< 20', 'x']] }); const at = buf.indexOf('PK\x01\x02', 0, 'latin1'); assert.ok(at > 0); buf.writeUInt32LE(3_000_000_000, at + 24);
  await assert.rejects(workbookText(buf, 'x.xlsx'), /too large/);
});

/** The steps one after the other, each with the results of those before it. */
const answer = (p: ExcelPlan, input: any): any => defs(p).reduce((o, r) => ({ ...o, ...(evaluateTable(r.definition, o) as any) }), { ...input });
const rowOf = (p: ExcelPlan, s: string, status?: string) => p.report.find(r => r.source.startsWith(s) && (!status || r.status === status));
const asked = (t: string, words = new Map<string, string>(), dates = new Set<string>()) => { const r = readCondition(t, words, false, dates); return r.wrong ? `!! ${r.wrong}` : r.cell + (r.upTo ? ` & ${r.upTo}` : ''); };

test('a text with signs in it is found by the table engine as it is written', () => {
  for (const t of ['A+', 'AA+', 'Owner/Partner', 'Condo (new)', 'Home loan - refinance', 'x - y', 'Proof of income (new)', '5"', "O'Neil", 'New-Card', '7-Eleven', 'เงินเดือน/ค่าจ้าง']) {
    const r = readCondition(t); assert.equal(r.wrong, undefined, t); assert.equal(matchCell(r.cell, t), true, `${r.cell} finds ${t}`); assert.equal(matchCell(r.cell, 'other'), false, r.cell);
    const n = readCondition(`<> ${t}`); assert.equal(matchCell(n.cell, t), false, `${n.cell} leaves out ${t}`); assert.equal(matchCell(n.cell, 'other'), true, n.cell);
  }
  assert.match(readCondition('Owner/Partner').note!, /Owner, Partner/, 'the other reading is said'); assert.equal(asked('Under review, Over limit'), 'IN Under review, Over limit');
});

test('open ranges, choices and turned conditions in the words people use', () => {
  const want: [string, string][] = [
    ['700+', '>= 700'], ['700 or more', '>= 700'], ['65 and above', '>= 65'], ['30 or less', '<= 30'], ['30,000 ขึ้นไป', '>= 30000'], ['30,000 บาทลงมา', '<= 30000'], ['[18..]', '>= 18'], ['18 - max', '>= 18'],
    ['[10,000..20,000]', 'BTW 10000 AND 20000'], ['[10,000, 20,000]', 'BTW 10000 AND 20000'], ['10,000 บาท - 20,000 บาท', 'BTW 10000 AND 20000'], ['30-40%', 'BTW 0.3 AND 0.4'], ['๑๘-๖๐', 'BTW 18 AND 60'], ['ประเภท ๑', '= ประเภท ๑'], ['18\u221265', 'BTW 18 AND 65'],
    ['at least 600 and less than 700', 'BTW RO 600 AND 700'], ['มากกว่า 20 แต่ไม่เกิน 30', 'BTW LO 20 AND 30'], ['ตั้งแต่ 20 แต่ไม่ถึง 30', 'BTW RO 20 AND 30'], ['>= 600\n< 700', 'BTW RO 600 AND 700'],
    ['not over 30', '<= 30'], ['<> 18-65', '!BTW 18 AND 65'], ['not between 18 and 65', '!BTW 18 AND 65'], ['= 18-65', 'BTW 18 AND 65'],
    ['A\nB', 'IN A, B'], ['Gold or Platinum', 'IN Gold, Platinum'], ['not in A, B', '!IN A, B'], ['not A, not B', '!IN A, B'], ["in ('A', 'B')", 'IN A, B'], ['1,000, 2,000', 'IN 1000, 2000'], ['TRUE', '= true'], ['31 ม.ค. 2568', '= 2025-01-31'], ['>= today', '>= today'],
  ];
  assert.deepEqual(want.filter(([t, w]) => asked(t) !== w).map(([t, w]) => `${t}: ${asked(t)} instead of ${w}`), []);
  // what is left as a text and looks like something else is named
  for (const t of ['20-30 ปี', '1-3 years', '10k-20k', '10k', '700 -', 'between 18 and sixty', '600 <= score < 700', '18-25, 40-50', '31/01/68', 'B or better', '✓', 'TBD', '< 20 or > 60', '"A, B", C']) assert.match(asked(t), /^!!/, t);
  assert.match(readCondition('Gold or Platinum').note!, /one of/); assert.match(readCondition('A\nB').note!, /each line/); assert.match(readCondition('12 months').note!, /exactly "12 months"/);
});

test('columns in a comparison: Thai names, days, shares of a column', () => {
  const w = new Map([['income', 'Income'], ['รายได้', 'รายได้'], ['start date', 'Start_date']]), d = new Set(['Start_date']); const holds = (t: string, v: any, data: any) => matchCell(readCondition(t, w, false, d).cell, v, data);
  assert.equal(holds('> รายได้', 5, { 'รายได้': 3 }), true); assert.equal(holds('> รายได้', 2, { 'รายได้': 3 }), false);
  assert.equal(holds('> Start date', '2025-02-01', { Start_date: '2025-01-01' }), true); assert.equal(holds('> Start date', '2024-02-01', { Start_date: '2025-01-01' }), false); assert.match(asked('> Start date + 30', w, d), /^!!.*cannot be worked out/);
  assert.equal(holds('<= 40% of income', 400, { Income: 1000 }), true); assert.equal(holds('<= 5 times income', 5001, { Income: 1000 }), false); assert.deepEqual(readCondition('<= 5 x Income', w).uses, ['Income']);
});

test('a result that names a column or looks like arithmetic stays the text it is', async () => {
  const p = await plan({ T: [['IF', 'THEN', 'THEN', 'THEN'], ['Income', 'Decision', 'Message', 'Hours'], ['< 15000', 'Decline', 'Income too low', '24/7'], ['Else', 'Approve', 'Income - "checked"', '']] });
  assert.deepEqual([answer(p, { Income: 1000 }), answer(p, { Income: 20000 })].map(o => [o.Message, o.Hours, o.setDecision]), [['Income too low', '24/7', 'Decline'], ['Income - "checked"', undefined, 'Approve']]);
  const th = await plan({ T: [['เงื่อนไข', 'ผลลัพธ์', 'ผลลัพธ์'], ['รายได้', 'ผลการพิจารณา', 'เหตุผล'], ['< 15000', 'ไม่ผ่าน - A', 'รายได้ต่ำกว่าเกณฑ์'], ['Else', 'ผ่าน', '']] }); assert.equal(answer(th, { 'รายได้': 1 })['เหตุผล'], 'รายได้ต่ำกว่าเกณฑ์'); assert.equal(answer(th, { 'รายได้': 1 }).setDecision, 'ไม่ผ่าน - A');
  assert.equal(resultValue(readResult('31/01/2568').value, {}), '2025-01-31', 'a day is not a division'); assert.equal(readResult('5-10').note, 'kept as the text "5-10"');
});

test('a table runs after the tables it is compared with or worked out from', async () => {
  const p = await plan({ T: [['IF', 'THEN'], ['Amount', 'Decision'], ['> Max limit', 'Decline'], ['Else', 'Approve'], [], ['IF', 'THEN'], ['Score', 'Max limit'], ['>= 700', 'Income * Multiplier'], ['Else', 0], [], ['IF', 'IF', 'THEN'], ['Grade', 'Income', 'Multiplier'], ['A', '', 5], ['Else', '', 2]] });
  assert.deepEqual(defs(p).map(r => r.definition.outputs[0].name), ['Multiplier', 'Max_limit', 'Decision']); const ask = (Amount: number) => answer(p, { Amount, Score: 720, Grade: 'A', Income: 1000 }).Decision;
  assert.deepEqual([ask(6000), ask(4000)], ['Decline', 'Approve']); assert.equal(p.report.some(r => r.kind === 'order of steps'), false);
  const lacking = await plan({ T: [['IF', 'THEN', 'THEN'], ['Score', 'Limit', 'Note'], ['> 5', 'Salary * Score', 'Owner/Partner'], ['Else', 0, '']] }); assert.match(rowOf(lacking, 'T!B3')!.note!, /"Salary" is not the name of a column/); assert.equal(rowOf(lacking, 'T!C3'), undefined);
  const between = await plan({ A: [['IF', 'THEN'], ['Amount', 'Decision'], ['Min limit to Max limit', 'Approve'], ['Else', 'Refer']], B: [['IF', 'THEN', 'THEN'], ['Score', 'Min limit', 'Max limit'], ['> 5', 10, 20], ['Else', 0, 0]] }); assert.deepEqual([5, 15, 25].map(Amount => answer(between, { Amount, Score: 9 }).Decision), ['Refer', 'Approve', 'Refer']);
  const equal = await plan({ T: [['IF', 'THEN'], ['Kind', 'Decision'], ['= Grade', 'x'], ['Else', 'y']], G: [['IF', 'THEN'], ['Score', 'Grade'], ['> 5', 'A']] }); assert.deepEqual(defs(equal).map(r => r.name), ['T', 'G'], 'a text that is also the name of a column'); assert.match(rowOf(equal, 'T!A3')!.note!, /not with the column/);
});

test('one column under two spellings is one value, in every table and in the test cases', async () => {
  const p = await plan({ T: [['IF', 'THEN'], ['Income', 'Risk grade'], ['> 5', 'A'], ['Else', 'B'], [], ['IF', 'IF', 'THEN', 'THEN'], ['Risk Grade', 'INCOME', 'Decision', 'Limit'], ['A', '', 'Approve', 100], ['Else', '', 'Decline', 0]], I: [['IF', 'THEN'], ['Income [applicant.income]', 'Band'], ['> 5', 'x'], ['Else', 'y']], 'Test cases': [['Case', 'income', 'Expected limit'], ['a', 10, 100]] });
  assert.deepEqual(p.cases, [{ name: 'a', input: { applicant: { income: 10 } }, expected: { Limit: 100 } }]); assert.equal(answer(p, p.cases[0].input).Limit, 100); assert.deepEqual(defs(p)[1].definition.inputs.map((c: any) => c.name), ['Risk_grade', 'applicant.income']); assert.equal(rowOf(p, 'Test cases, row 1: Expected'), undefined);
  assert.deepEqual(defs(await plan({ T: [['IF', 'IF', 'THEN'], ['Max. limit', 'Rate 1.5', 'D.O.B.'], ['> 5', 1, 'x']] }))[0].definition.inputs.map((c: any) => c.name), ['Max_limit', 'Rate_1_5']);
});

test('a decision table is not taken for test cases by the name of a column or a sheet', async () => {
  const p = await plan({ 'Special cases': [['IF', 'THEN'], ['Segment', 'Decision'], ['VIP', 'Approve'], ['Else', 'Refer']], EL: [['IF', 'IF', 'THEN'], ['Segment', 'Expected loss', 'Decision'], ['VIP', '< 5', 'Approve'], ['Else', '', 'Decline']], Expiry: [['Segment', 'Exp date', 'Decision'], ['VIP', '>= today', 'Approve'], ['Else', '', 'Decline']], Plain: [['Segment', 'Expected loss', 'Class'], ['A', 'Low', 'x']], Test: [['IF', 'THEN'], ['Age', 'Result'], ['< 20', 'x']] });
  assert.equal(p.cases.length, 0); assert.deepEqual(p.tables.map(t => t.name), ['Special cases', 'EL', 'Expiry', 'Plain', 'Test']);
  const other = await plan({ T: [['IF', 'THEN'], ['Segment', 'Limit'], ['A', 1]], S: [['Segment', 'Expected loss'], ['A', 5]] }); assert.match(rowOf(other, 'S, row 1: Expected loss')!.note!, /write IF and THEN/);
});

test('old decisions: when each was decided, which names only count, what cannot be read stops the file', async () => {
  const from = async (rows: any[][]) => casesFrom(await workbookText(await book({ S: rows }), 'x.xlsx'));
  assert.deepEqual(await from([['No.', 'Age', 'Decided at', 'Expected limit'], [1, 30, new Date(Date.UTC(2025, 0, 5, 9, 30)), 10], [2, '40%', '5/1/2568 14:05', '1,000'], [3, '007', '2025-01-05', 0]]), [
    { name: '1', input: { Age: 30 }, expected: { limit: 10 }, counted: true, at: '2025-01-05T09:30:00' }, { name: '2', input: { Age: 0.4 }, expected: { limit: 1000 }, counted: true, at: '2025-01-05T14:05:00' }, { name: '3', input: { Age: '007' }, expected: { limit: 0 }, counted: true, at: '2025-01-05' }]);
  const named = await from([['Case', 'Decision date', 'Expected x'], ['A-77', '2025-01-05', 1], ['', '2025-01-06', 1]]); assert.deepEqual(named.map(c => [c.name, c.counted, c.at, c.input]), [['A-77', undefined, undefined, { Decision_date: '2025-01-05' }], ['Case 2', true, undefined, { Decision_date: '2025-01-06' }]]);
  assert.equal((await from([['INPUT', 'RESULTS'], ['Income band', 'Limit'], ['10,000-20,000', 5]]))[0].expected.Limit, 5, 'the answers stand under Results');
  await assert.rejects(from([['Age', 'Decided', 'Expected x'], [1, 'soon', 1]]), /S!B2: soon: it is not a time/); await assert.rejects(from([['Age', 'Expected x'], [{ error: '#N/A' }, 1]]), /S!A2.*#N\/A/);
});

test('correcting one column leaves the others guessed', async () => {
  const sheets = { T: [['No', 'Age', 'Income', 'Grade', 'Limit'], [1, '> 20', '> 5', 'A', 100], [2, '', '> 1', 'B', 50]] }; const tell = async (roles: any) => plan(sheets, { fieldMap: { tables: { 'T!1': { roles } } } });
  const p = await tell([null, null, 'note', null, null]); assert.deepEqual(p.tables[0].columns.map((c: any) => [c.role, c.sure]), [['note', true], ['if', false], ['note', true], ['then', false], ['then', false]]); assert.equal(rowOf(p, 'T, row 1')!.status, 'partial');
  const all = await tell(['note', 'if', 'if', 'then', 'then']); assert.equal(all.tables[0].columns.every((c: any) => c.sure), true); assert.equal(rowOf(all, 'T, row 1')!.status, 'mapped');
});

test('no title of a column reaches outside the data of a case', () => {
  const read = (title: string) => excel.parse(JSON.stringify({ workbook: [{ name: 'Cases', rows: [['Income', title, 'Expected limit'], [10, 'yes', 5]] }] })) as ExcelPlan;
  for (const t of ['a.__proto__.polluted', '__proto__.polluted', 'Term [a.__proto__.polluted]', 'x.constructor.prototype.polluted', 'toString.polluted']) { const p = read(t); assert.equal(({} as any).polluted, undefined, t); assert.equal((Object.prototype.toString as any).polluted, undefined, t); assert.equal(p.cases[0].input.Income, 10); }
});

/** A workbook with one merged area, written straight into the file: the library would make every cell of it. */
async function merged(area: string) {
  const zip = await JSZip.loadAsync(await book({ T: [['Age', 'Result'], ['< 20', 'x']] })), at = 'xl/worksheets/sheet1.xml'; const xml = await zip.file(at)!.async('string');
  zip.file(at, xml.replace('</sheetData>', `</sheetData><mergeCells count="1"><mergeCell ref="${area}"/></mergeCells>`)); return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
test('a workbook is measured before it is opened, whatever it says of itself', async () => {
  const wide = await book({ T: [['Age', 'Result'], ['< 20', 'x']] }); const at = wide.indexOf('PK\x01\x02', 0, 'latin1'); assert.match(await workbookText(wide, 'x.xlsx'), /< 20/);
  wide.writeUInt32LE(wide.readUInt32LE(at + 42) + 1, at + 42); await assert.rejects(workbookText(wide, 'x.xlsx'), /could not be opened/, 'a part that is not where the list says');
  await assert.rejects(workbookText(await merged('A5:CV5000'), 'x.xlsx'), /too large/, 'cells that are only merged count too');
  await assert.rejects(workbookText(Buffer.from('a,b\n' + ',,,,\n'.repeat(60_000)), 'x.csv'), /too large/); await assert.rejects(workbookText(await book({ T: [['Age', 'Result'], ['< 20', 'x'], ...Array(41_000).fill([]), ['far', 'away']] }), 'x.xlsx'), /has a value in A41003/);
});

test('a table of 20,000 lines is read whole', async () => {
  const lines = Array.from({ length: 19_990 }, (_, i) => [`B${i}`, `>= ${i % 900}`, i % 100]); const t = performance.now();
  const p = await plan({ Rates: [['IF', 'IF', 'THEN'], ['Branch', 'Score', 'Rate'], ...lines] }); const ms = performance.now() - t; console.log(`# 20,000 lines from Excel: ${ms.toFixed(0)} ms`);
  assert.equal(p.tables[0].lines, lines.length); assert.equal(answer(p, { Branch: 'B19989', Score: 900 }).Rate, 89); assert.ok(ms < 30_000, `${ms.toFixed(0)} ms`);
});

test('odd workbooks: tables beside and under each other, two rows of names, grids, hidden rows', async () => {
  const beside = await plan({ S: [['Rate table', '', '', 'Fee table'], ['Score', 'Rate', '', 'Tenor', 'Fee'], ['700+', 0.1, '', '<= 12', 100], ['600-699', 0.2, '', '> 12', 200], ['< 600', 0.3]] });
  assert.deepEqual(beside.tables.map(t => [t.key, t.name]), [['S!2', 'Rate table'], ['S!D2', 'Fee table']]); assert.deepEqual([answer(beside, { Score: 650, Tenor: 24 })].map(o => [o.Rate, o.Fee]), [[0.2, 200]]);
  const under = await plan({ T: [['Grades'], ['U', 'IF', 'THEN'], ['No', 'Score', 'Grade'], [1, '>= 700', 'Low Risk'], [2, 'Else', 'High'], ['Decision'], ['F', 'IF', 'IF', 'THEN'], ['No', 'Grade', 'Bureau', 'Decision'], [1, 'Low risk', 'N', 'Approve'], [2, 'High', 'Else', 'Decline']] });
  assert.deepEqual(under.tables.map(t => [t.name, t.lines]), [['Grades', 2], ['Decision', 2]]); assert.match(rowOf(under, 'T!B9')!.note!, /gives "Low Risk"/); assert.match(rowOf(under, 'T!C10')!.note!, /any value/); assert.match(rowOf(under, 'Decision', 'partial')!.note!, /no line answers counts as approved/);
  const two = await plan({ T: [['Applicant', 'Applicant', 'Loan', 'Decision'], ['Age', 'Income', 'Amount', 'Decision'], ['20-60', '>= 15,000', '<= 1,000,000', 'Approve'], ['Else', 'Else', 'Else', 'Decline']] }, {}, wb => { wb.worksheets[0].mergeCells('A1:B1'); wb.worksheets[0].mergeCells('D1:D2'); }); assert.deepEqual([{ Age: 30, Income: 20000, Amount: 5 }, { Age: 70 }].map(i => answer(two, i).Decision), ['Approve', 'Decline']);
  const grid = await plan({ T: [['Score', '<=70%', '70%-80%'], ['>= 700', 0.05, 0.06]] }); assert.equal(grid.topics.length, 0); assert.match(rowOf(grid, 'T, row 1')!.note!, /grid/);
  const page = await plan({ T: [['IF', 'THEN'], ['Score', 'Decision'], ['>= 700', 'Approve'], ['IF', 'THEN'], ['Score', 'Decision'], ['Else', 'Decline']] }, {}, wb => { wb.worksheets[0].getRow(3).hidden = true; }); assert.equal(page.tables.length, 1); assert.equal(answer(page, { Score: 1 }).Decision, 'Decline'); assert.match(rowOf(page, 'T: row 3')!.note!, /hidden/);
  const plainHeads = await plan({ T: [['Criteria', 'Result'], ['> 700', 'Approve'], ['Else', 'Decline']] }); assert.deepEqual([plainHeads.tables[0].lines, plainHeads.tables[0].columns[0].title], [2, 'Criteria'], 'the first line is not lost');
});

test('odd cells are named: errors, columns without a name, blanks under a value, texts among numbers, days Excel made', async () => {
  const p = await plan({ T: [['Policy', '', '', '', 'v2.1'], ['IF', 'IF', 'THEN'], ['Score', 'Job', 'Limit'], ['>= 700', 'Employed', 5000, 'by risk'], ['', 'Not employed', 'manual'], ['12 pts', { formula: 'X9', result: { error: '#REF!' } }, 0], ['No hit', 'Self\nOther', 1], ['Else', '', ''], ['Else', '', 3]] });
  const said: [string, RegExp][] = [['T, row 1: v2.1', /not part of a table/], ['T!D4', /has no name/], ['T!A5', /merge the cells/], ['T!B5', /every value but "Employed"/], ['T!C5', /text among numbers/], ['T!A6', /stands among numbers/], ['T!B6', /error #REF!/], ['T!A7', /exactly "No hit"/], ['T!B7', /each line/], ['Policy, row 8', /no result/], ['T, row 9', /second line/]];
  for (const [at, why] of said) assert.match(rowOf(p, at)?.note || `nothing is said of ${at}`, why); assert.equal(defs(p)[0].definition.rules[1].inputs[1], '!= Employed', 'written as the other lines write it');
  const dpd = await plan({ T: [['IF', 'THEN'], ['Days past due', 'Bucket'], [new Date(Date.UTC(2025, 0, 5)), 'X']] }, {}, wb => { wb.worksheets[0].getCell('A3').numFmt = 'd-mmm'; }); assert.match(rowOf(dpd, 'T!A3')!.note!, /turned this cell into the date/);
  const ends = await plan({ T: [['Min score', 'Max score', 'Grade'], [700, 850, 'A'], [600, 699, 'B']] }); assert.match(rowOf(ends, 'T: Min score, Max score')!.note!, /two ends of a range/);
  const yes = await plan({ A: [['IF', 'THEN'], ['Age', 'Eligible'], ['20-60', true], ['Else', false]], B: [['IF', 'THEN'], ['Eligible', 'Decision'], ['Yes', 'Approve'], ['Else', 'Decline']] }); assert.match(rowOf(yes, 'B!A3')!.note!, /no line of "A" gives "Yes"/);
  const blank = await plan({ T: [['IF', 'THEN'], ['Score', 'Grade'], ['> 5', { formula: 'UPPER("a")', result: 'A' }], [{ formula: 'IF(1,"","")', result: '' }, { formula: 'IF(1,"","")', result: '' }]] }); assert.equal(defs(blank)[0].definition.rules.length, 1, 'a formula that shows nothing is an empty cell');
});

test('csv as Excel writes it on a Thai computer, and with other separators', async () => {
  const thai = Buffer.from([...'เงื่อนไข;ผลลัพธ์\r\nอายุ;ผล\r\n๑๘ - ๖๐;ผ่าน\r\nอื่นๆ;ไม่ผ่าน\r\n'].map(c => (c.charCodeAt(0) > 0xe00 ? c.charCodeAt(0) - 0xe00 + 0xa0 : c.charCodeAt(0))));
  const p = excel.parse(await workbookText(thai, 'a.csv')) as ExcelPlan; assert.deepEqual([30, 80].map(n => answer(p, { 'อายุ': n })['ผล']), ['ผ่าน', 'ไม่ผ่าน']);
  const q = excel.parse(await workbookText(Buffer.from('sep=;\nIF;THEN\nLTV;Rate\n70%-80%;1\n> 80%;2\n'), 'a.csv')) as ExcelPlan; assert.deepEqual([0.75, 0.9].map(LTV => answer(q, { LTV }).Rate), [1, 2]);
});

test('a file is read only for those who may import, four at a time, and leaves no empty project', async () => {
  reset(); const who = (id: string, role: string) => { const u = person(id, role); return [u, { id: 'ws1', role }] as [any, any]; }; const file = async (rows: any[][]) => ({ fileName: 'x.xlsx', base64: (await book({ T: rows })).toString('base64') });
  const good = await file([['Age', 'Decision'], ['< 20', 'Decline'], ['Else', 'Approve']]), empty = await file([['only a text']]); const code = (n: number) => (e: any) => { assert.equal(e.statusCode ?? e.status, n, e.stack); return true; };
  const [viewer, vt] = who('v', 'VIEWER'), [member, mt] = who('m', 'MEMBER');
  await assert.rejects(preview(good, viewer, vt), code(403)); await assert.rejects(importFile(good, viewer, vt), code(403)); assert.ok(await preview(good, member, mt));
  const many = await Promise.allSettled([1, 2, 3, 4, 5].map(() => preview(good, member, mt))); assert.deepEqual(many.map(x => x.status), ['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled', 'rejected'], 'the right file after two wrong ones is read'); assert.equal((many[4] as any).reason.statusCode ?? (many[4] as any).reason.status, 429); assert.ok(await preview(good, member, mt), 'the line is free again');
  const had = db('project').length; await assert.rejects(importFile(empty, member, mt), /No decision table/); assert.equal(db('project').length, had, 'no project is made');
});

test('old decisions are compared by the name in either spelling, on the day they were made', () => {
  assert.equal(getPath({ Limit: 5 }, 'limit'), 5); assert.equal(getPath({ Limit: 5, LIMIT: 6 }, 'limit'), undefined, 'two of them: neither is meant'); assert.equal(getPath({ a: { b: 0 } }, 'a.b'), 0); assert.equal(getPath({ 'a.b': 1 }, 'a.b'), 1); assert.equal(getPath({}, 'toString'), undefined);
  assert.equal((onItsDay({ input: { x: 1 }, expected: {}, at: '2025-01-05T14:05:00' }).input as any)._decisionDate, '2025-01-05'); const own = { input: { _decisionDate: '2024-01-01' }, expected: {}, at: '2025-01-05' }; assert.equal(onItsDay(own), own); const none = { input: { x: 1 }, expected: {} }; assert.equal(onItsDay(none), none);
});

// ---- from the file to the table engine: what is read decides as the workbook says, or its cell is named
type Made = { v: any; f?: string };
const made = (v: any, f?: string): Made => ({ v, f }), formula = (result: any, f?: string): Made => made({ formula: 'C9-C9', result }, f), at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(Date.UTC(y, m - 1, d, h, min));
const isMade = (c: any): c is Made => !!c && typeof c === 'object' && 'v' in c;
/** A workbook in which a cell may carry a number format. */
const planOf = (rows: any[][], more?: (ws: ExcelJS.Worksheet) => void) => plan({ T: rows.map(r => r.map(c => (isMade(c) ? c.v : c))) }, {}, wb => { const ws = wb.worksheets[0]; rows.forEach((r, i) => r.forEach((c, j) => { if (isMade(c) && c.f) ws.getCell(i + 1, j + 1).numFmt = c.f; })); more?.(ws); });
const saidOf = (p: ExcelPlan, s: string) => p.report.filter(r => r.source.startsWith(s) && r.status !== 'mapped').map(r => r.note).join('; ');
const show = (c: any) => JSON.stringify(isMade(c) ? c.v : c);

test('a formula worth 0 or FALSE is a value: in a condition, a result and an expected answer', async () => {
  const p = await plan({ T: [['IF', 'IF', 'THEN', 'THEN'], ['Score', 'Defaults', 'Decision', 'Fee'], [6, { formula: 'C9-C9', result: 0 }, 'Approve', { formula: 'C9-C9', result: 0 }], [7, { formula: 'A1=2', result: false }, 'Refer', { formula: 'A1=2', result: false }], ['Else', '', 'Decline', 5]], 'Test cases': [['Case', 'Score', 'Defaults', 'Expected fee'], ['a', 6, { formula: 'B1-B1', result: 0 }, { formula: 'B1-B1', result: 0 }], ['b', 7, { formula: 'A1=2', result: false }, { formula: 'A1=2', result: false }]] });
  assert.deepEqual([[6, 0], [6, 3], [7, false], [7, true]].map(([Score, Defaults]) => { const o = answer(p, { Score, Defaults }); return [o.Decision, o.Fee]; }), [['Approve', 0], ['Decline', 5], ['Refer', false], ['Decline', 5]]);
  assert.deepEqual(p.cases.map(c => [c.input, c.expected]), [[{ Score: 6, Defaults: 0 }, { Fee: 0 }], [{ Score: 7, Defaults: false }, { Fee: false }]]); assert.match(saidOf(p, 'T!B3'), /value of a formula/);
});

test('a formula with functions typed as a result is worked out, or its cell is named', async () => {
  const from = async (c: any) => { const p = await planOf([['IF', 'IF', 'IF', 'THEN', 'THEN'], ['Income', 'Grade', 'Start date', 'Limit', 'Decision'], ['> 5', '', '', c, 'x'], ['Else', '', '', '', 'y']]); return { got: answer(p, { Income: 20000, Grade: 'A', Start_date: '2025-01-01' }).Limit, note: saidOf(p, 'T!D3') }; };
  const want: [any, any][] = [['MIN(Income * 5, 50000)', 50000], ['=min(Income*5,50000)', 50000], ['ROUND(Income * 0.4, 0)', 8000], ['IF(Income > 30000, 5, 1)', 1], ['IF(Grade = "A", "High", "Low")', 'High'], ['5000 + MIN(Income, 3000)', 8000], ['MAX(Income * 10%, 1000)', 2000], ['MIN(5 x Income; 50000)', 50000], ['IF(AND(Income > 5, Grade = "A"), 3, 4)', 3], ['if Income > 5 then 3 else 1', 3], ['DAYS(Start date, "2025-01-31")', 30], ['LEFT(Grade, 1)', 'A'], ['Income + 5,000', 25000], ['DATE(2025,1,31)', '2025-01-31'], ['5 percent', 0.05], ['ร้อยละ 5', 0.05], ['€1,000', 1000], ['Condo (new)', 'Condo (new)'], ['“Income”', 'Income'], [formula(0.1 + 0.2), 0.3], [made(42, '00000'), '00042'], [made(1.5, '[h]:mm'), '36:00'], [formula(at(2025, 1, 5), 'yyyy-mm-dd'), '2025-01-05']];
  const odd: string[] = []; for (const [c, w] of want) { const { got } = await from(c); if (got !== w) odd.push(`${show(c)}: ${JSON.stringify(got)} instead of ${JSON.stringify(w)}`); } assert.deepEqual(odd, []);
  const silent: string[] = []; for (const c of ['MIN(Income * 5, 50,000)', 'MIN(Salary, 5)', 'VLOOKUP(Grade, Rates, 2)', 'ABS(Income)', 'IF(Income > 5, 3)', 'IF(Grade = A, 5, 1)', 'MIN(Start date, 5)', 'TODAY() - 30', 'SUM(Income, 5) / 0', 'TEXT(Income, "0.00")', 'Income ^ 2', 'max 5x Income', 'Jan 2025', 'same as above', 'today', '10K', '(500)', made(at(2025, 1, 5, 9, 30), 'd/m/yyyy h:mm'), formula({ error: '#N/A' })]) if (!(await from(c)).note) silent.push(show(c)); assert.deepEqual(silent, []);
  const p = await plan({ A: [['IF', 'THEN'], ['Amount', 'Decision'], ['> Max limit', 'Decline'], ['Else', 'Approve']], B: [['IF', 'IF', 'THEN'], ['Score', 'Income', 'Max limit'], ['> 5', '> 0', 'MIN(Income * Multiplier, 5000)'], ['Else', '', 0]], C: [['IF', 'THEN'], ['Grade', 'Multiplier'], ['A', 5], ['Else', 2]] });
  assert.deepEqual(['A', 'B'].map(Grade => answer(p, { Amount: 4000, Score: 9, Income: 1000, Grade }).Decision), ['Approve', 'Decline'], 'the columns a function uses are worked out before it');
});

test('a column under IF is a condition whatever its name, and what is taken for a note is said', async () => {
  const line = await plan({ T: [['IF', 'IF', 'THEN'], ['Line', 'Score', 'Decision'], ['Home', '> 5', 'Approve'], ['Car', '> 6', 'Decline']] }); assert.equal(answer(line, { Line: 'Car', Score: 7 }).Decision, 'Decline'); assert.equal(answer(line, { Line: 'Car', Score: 6 }).Decision, undefined); assert.match(saidOf(line, 'T, row 2'), /Taken as conditions: Line/);
  for (const title of ['Reference', 'Description']) { const p = await plan({ T: [['IF', 'IF', 'IF', 'THEN'], ['No.', title, 'Score', 'Decision'], [1, 'MLR', '> 5', 'Approve'], [2, 'MRR', '> 5', 'Decline']] }); assert.equal(answer(p, { [title]: 'MRR', Score: 9 }).Decision, 'Decline', title); assert.equal(p.tables[0].columns[0].role, 'note', '1, 2 number the lines'); assert.equal(p.tables[0].columns[0].sure, true); }
  const remark = await plan({ T: [['IF', 'IF', 'THEN'], ['Score', 'Remarks', 'Decision'], ['> 5', 'VIP', 'Approve']] }); assert.match(saidOf(remark, 'T, row 2'), /Taken as notes, which decide nothing: Remarks/);
  const arrow = await plan({ T: [['Reference', 'Score', '=> Decision'], ['MLR', '> 5', 'Approve']] }); assert.match(saidOf(arrow, 'T, row 1'), /Taken as notes.*Reference/);
});

/** a cell, the title of its column, values it finds, values it does not, other data */
type Ask = [any, string, any[], any[], any?];
async function wrongOnes(asks: Ask[]) {
  const odd: string[] = []; for (const [c, title, yes, no, data] of asks) {
    const p = await planOf([['IF', 'IF', 'THEN'], [title, title === 'Income' ? 'Other' : 'Income', 'Decision'], [c, '', 'hit'], ['Else', '', 'miss']]); const path = p.tables[0].columns[0].path, hits = (v: any) => answer(p, { ...data, [path]: v }).Decision === 'hit';
    for (const v of yes) if (!hits(v)) odd.push(`${show(c)} leaves out ${v}`); for (const v of no) if (hits(v)) odd.push(`${show(c)} takes ${v}`);
  } return odd;
}
test('equal to, and ranges of days, as the table engine finds them', async () => {
  for (const [t, v] of [['Equal to Gold', 'Gold'], ['is equal to 5', 5], ['equals 5', 5]] as [string, any][]) { assert.equal(matchCell(readCondition(t).cell, v), true, t); assert.equal(matchCell(readCondition(t).cell, 'to Gold'), false, t); }
  assert.deepEqual(await wrongOnes(['2025-01-01 to 2025-12-31', '2025-01-01 - 2025-12-31', '2025-01-01-2025-12-31', '[2025-01-01 to 2025-12-31]', '[2025-01-01..2025-12-31]', '2025-01-01 ถึง 2025-12-31', 'between 2025-01-01 and 2025-12-31', '01/01/2025 - 31/12/2025', '1 ม.ค. 2568 - 31 ธ.ค. 2568', 'Jan 1, 2025 to Dec 31, 2025'].map((t): Ask => [t, 'Open date', ['2025-01-01', '2025-05-01', '2025-12-31'], ['2024-12-31', '2026-01-01']])), []);
});

test('many more ways to write a condition decide as they read', async () => {
  assert.deepEqual(await wrongOnes([
    ['is at least 5', 'Score', [5], [4]], ['greater than or equal to 5', 'Score', [5], [4]], ['fewer than 5', 'Score', [4], [5]], ['5 to <9', 'Score', [5], [9]], ['from 5 up to 9', 'Score', [9], [10]], ['up to and including 9', 'Score', [9], [10]], ['20 ขึ้นไป แต่ไม่เกิน 60', 'อายุ', [20, 60], [61]], ['> = 5', 'Score', [5], [4]],
    ['does not equal Gold', 'Segment', ['x'], ['Gold']], ['!Gold', 'Segment', ['x'], ['Gold']], ['A, B and C', 'Segment', ['B', 'C'], ['D']], ['neither A nor B', 'Segment', ['x'], ['A', 'B']], ['<> A and <> B', 'Segment', ['x'], ['A', 'B']], ['“A”, “B”', 'Segment', ['A'], ['x']], ["'Gold'", 'Segment', ['Gold'], ['x']], ['begins with 66', 'Phone', ['661'], ['166']], ['Any other', 'Segment', ['x'], []],
    ['฿15,000', 'Income', [15000], [15]], ['15,000 บาท', 'Income', [15000], [15]], ['> €15,000', 'Income', [16000], [15000]], ['£5 - £10', 'Income', [7], [11]], ['40 percent', 'LTV', [0.4], [40]], ['ไม่เกินร้อยละ 40', 'LTV', [0.4], [0.5]], ['+5%', 'Rate', [0.05], [5]], [made(0.4, '0%'), 'LTV', [0.4], [40]],
    ['on or after 2025-01-01', 'Open date', ['2025-01-01'], ['2024-12-31']], ['until 31/12/2025', 'Open date', ['2025-12-31'], ['2026-01-01']], ['2025/01/31', 'Open date', ['2025-01-31'], ['2025-02-01']], ['ก่อน 1/1/2568', 'Open date', ['2024-12-31'], ['2025-01-01']], ['> DATE(2025,1,31)', 'Open date', ['2025-02-01'], ['2025-01-31']], ['>= ADD_DAYS(TODAY(), -30)', 'Open date', ['2099-01-01'], ['2020-01-01']],
    [formula(0.1 + 0.2), 'LTV', [0.3], [0.4]], [formula('>= 5'), 'Score', [5], [4]], [formula(at(2025, 1, 5), 'yyyy-mm-dd'), 'Open date', ['2025-01-05'], ['2025-01-06']], [made(700, '">="0'), 'Score', [700, 800], [600]], [made(30, '0 \\d\\a\\y\\s'), 'Age', [30], [31]],
    ['>= MIN(Income, 5000)', 'Score', [5000], [10], { Income: 9000 }], ['<= ROUND(Income * 0.4, 0)', 'Score', [400], [401], { Income: 1000 }], ['MIN(Income, 5)', 'Score', [5], [6], { Income: 9 }], ['> Income + 5,000', 'Score', [7000], [5500], { Income: 1000 }], ['IF(Income > 5, "A", "B")', 'Segment', ['A'], ['B'], { Income: 9 }],
  ]), []);
});

test('what cannot be told for sure is named with its cell', async () => {
  const silent: string[] = []; for (const [c, title] of [['Jan 2025', 'Open date'], ['31 ม.ค. 68', 'Open date'], ['12/31/2025 - 1/1/2026', 'Open date'], ['5-Jan', 'Bucket'], ['yesterday', 'Open date'], ['09:00-17:00', 'Hour'], [made(at(2025, 1, 5, 14, 30), 'yyyy-mm-dd hh:mm'), 'Open date'], ['1000,000', 'Income'], ['15.000,50', 'Income'], ['15 000', 'Income'], ['(500)', 'Income'], ['1 million', 'Income'], ['100,200,300', 'Code'], ['5 & 6', 'Score'], ['5/6', 'Score'], ['~5', 'Score'], ['Gold*', 'Segment'], ['A to C', 'Segment'], ['C1 - C3', 'Segment'], ['Gold and Platinum', 'Segment'], ['พนักงานและข้าราชการ', 'อาชีพ'], ['N/A', 'Segment'], ['ไม่ระบุ', 'เพศ'], ['None', 'Segment'], ['Gold or blank', 'Segment'], ['ends with 9', 'Phone'], ['ditto', 'Segment'], ['Mon-Fri', 'Day'], ['Income', 'Score'], ['> Income + 5%', 'Score'], ['>= TODAY() - 30', 'Open date'], ['>= ABS(Income)', 'Score'], ['AND(Score > 5, Income > 3)', 'Score'], ['#FIELD!', 'Score'], ['not not not not not A', 'Segment']] as [any, string][]) {
    const p = await planOf([['IF', 'IF', 'THEN'], [title, title === 'Income' ? 'Other' : 'Income', 'Decision'], [c, '', 'hit'], ['Else', '', 'miss']]); if (!saidOf(p, 'T!A3')) silent.push(show(c));
  } assert.deepEqual(silent, []);
});

test('tables that may mean something else: merged and crossed-out cells, mixed percentages, lines under Else, AND and OR above the columns', async () => {
  const wide = await planOf([['IF', 'IF', 'THEN'], ['Score', 'Income', 'Decision'], ['>= 700', '', 'Approve'], ['Else', '', 'Decline']], ws => { ws.mergeCells('A3:B3'); ws.mergeCells('A4:B4'); ws.getCell('C4').font = { strike: true }; }); assert.match(saidOf(wide, 'T!B3'), /merged over several columns/); assert.equal(saidOf(wide, 'T!B4'), ''); assert.match(saidOf(wide, 'T: C4'), /crossed out/);
  const mixed = await planOf([['IF', 'THEN'], ['LTV', 'Rate'], ['<= 40%', 1], ['> 80', 3]]); assert.match(saidOf(mixed, 'T!A4'), /are percentages/);
  const under = await planOf([['IF', 'THEN'], ['Score', 'Limit'], ['> 5', 10], ['Else', 5], ['> 3', 7]]); assert.match(saidOf(under, 'T, row 4'), /after the 1 below it/);
  const and = await planOf([['IF', 'AND', 'THEN'], ['Score', 'Grade', 'Decision'], ['> 5', 'A', 'Approve'], ['Else', '', 'Decline']]); assert.deepEqual(['A', 'B'].map(Grade => answer(and, { Score: 6, Grade }).Decision), ['Approve', 'Decline']);
  const or = await planOf([['IF', 'OR', 'THEN'], ['Score', 'Grade', 'Decision'], ['> 5', 'A', 'Approve']]); assert.equal(or.topics.length, 0); assert.match(saidOf(or, 'T, row 1'), /"OR" above a column is not read/);
  await assert.rejects(async () => casesFrom(await workbookText(await book({ S: [['Open date', 'Expected x'], ['12/31/2025', 1]] }), 'x.xlsx')), /S!A2.*not a day/);
});

// ---- a column that decides nothing is named, and so is a text that may be more than a text
/** One condition in the column `title`, other lines below it, and the answer for each value. */
async function decide(c: any, title: string, values: any[], ...more: any[]) { const p = await planOf([['IF', 'THEN'], [title, 'Decision'], [c, 'hit'], ...more.map(m => [m, 'other']), ['Else', 'miss']]); return values.map(v => answer(p, { [p.tables[0].columns[0].path]: v }).Decision).join(); }

test('"Line" with 1, 2, 3 beside another condition is a condition; what is left out under IF or THEN is named', async () => {
  const p = await plan({ T: [['IF', 'IF', 'THEN'], ['Score', 'Line', 'Decision'], ['> 5', 1, 'Approve'], ['> 5', 2, 'Decline'], ['Else', '', 'Refer']] }); assert.deepEqual([1, 2, 3].map(Line => answer(p, { Score: 7, Line }).Decision), ['Approve', 'Decline', 'Refer']); assert.match(saidOf(p, 'T, row 2'), /Taken as conditions: Line/);
  const q = await plan({ T: [['IF', 'IF', 'THEN'], ['Score', 'Rule', 'Rate'], ['> 5', 1, 10], ['> 5', 2, 20], ['> 5', 3, 30]] }); assert.equal(answer(q, { Score: 7, Rule: 3 }).Rate, 30);
  const one = await plan({ T: [['IF', 'IF', 'THEN'], ['Score', 'ID', 'Decision'], ['> 5', 1, 'Approve'], ['Else', '', 'Refer']] }); assert.equal(answer(one, { Score: 7, ID: 2 }).Decision, 'Refer');
  const first = await plan({ T: [['IF', 'IF', 'THEN'], ['Line', 'Score', 'Decision'], [1, '> 5', 'Approve'], [2, '> 3', 'Decline']] }); assert.equal(first.tables[0].columns[0].role, 'note'); assert.match(saidOf(first, 'T, row 2'), /Taken as notes, which decide nothing: Line/);
  const plainly = await plan({ T: [['IF', 'IF', 'THEN', 'THEN'], ['No.', 'Score', 'Decision', 'Remark'], [1, '> 5', 'Approve', 'x'], [2, '> 3', 'Decline', 'y']] }); for (const [n, why] of [['No.', /numbers the lines/], ['Remark', /kept as a note/]] as const) assert.match(rowOf(plainly, `T, row 2: ${n}`)?.note || '', why); assert.equal(plainly.report.some(r => r.kind === 'column' && r.status !== 'mapped'), false);
});

test('more words for "equal to or above", "at least:", "one of:" and "all but" decide as they read', async () => {
  for (const c of ['is equal to or greater than 600', 'equal to or above 600', 'equal to or over 600', 'equal or greater than 600', 'greater or equal to 600', 'Min. 600', 'at least: 600', 'เท่ากับหรือมากกว่า 600']) assert.equal(await decide(c, 'Score', [600, 700, 500]), 'hit,hit,miss', c);
  for (const c of ['equal to or less than 600', 'equal to or below 600', 'max. 600', 'not more than: 600']) assert.equal(await decide(c, 'Score', [600, 700, 500]), 'hit,miss,hit', c); assert.equal(await decide('exactly 600', 'Score', [600, 700]), 'hit,miss'); assert.equal(await decide('min .5', 'Score', [0.5, 0.4]), 'hit,miss');
  for (const c of ['one of: Gold, Silver', 'in: Gold, Silver', 'any one of Gold, Silver', 'either: Gold, Silver']) assert.equal(await decide(c, 'Segment', ['Gold', 'Silver', 'x']), 'hit,hit,miss', c); assert.equal(await decide('exactly Gold', 'Segment', ['Gold', 'x']), 'hit,miss'); assert.equal(await decide('In progress, Done', 'Status', ['In progress', 'Done', 'progress']), 'hit,hit,miss');
  for (const c of ['all but Gold', 'everything except Gold', 'any but Gold', 'anything except Gold', 'not equals to Gold', 'anything other than Gold']) assert.equal(await decide(c, 'Segment', ['Gold', 'x']), 'miss,hit', c);
  assert.match(readCondition('equal to or like Gold').wrong || '', /not read/);
});

test('a formula that was never worked out is named, also in a file whose other formulas have values; an empty text is empty', async () => {
  const p = await plan({ T: [['IF', 'IF', 'THEN'], ['Score', 'Defaults', 'Limit'], [formula(6).v, 0, formula(100).v], ['> 5', { formula: 'Lists!A1' }, { formula: 'Lists!A2' }], ['> 1', { formula: 'IF(1,"","")', result: '' }, 5]] }, {}, wb => { wb.worksheets[0].getCell('B5').numFmt = 'yyyy-mm-dd'; });
  assert.match(rowOf(p, 'T!B4', 'unmapped')?.note || '', /has no kept value/); assert.match(rowOf(p, 'T!C4', 'unmapped')?.note || '', /has no kept value/); assert.equal(rowOf(p, 'T!B5'), undefined);
  await assert.rejects(async () => casesFrom(await workbookText(await book({ S: [['Age', 'Income', 'Expected x'], [formula(5).v, { formula: 'B9' }, 1]] }), 'x.xlsx')), /S!B2.*no kept value/);
});

test('a year in a column of days is its days, and another number there is named', async () => {
  assert.equal(await decide('before 2024', 'Open date', ['2023-05-01', '2024-01-01', '2025-01-01'], '2024-01-01 to 2024-12-31'), 'hit,other,miss'); assert.equal(await decide('after 2020', 'Open date', ['2020-05-01', '2021-01-01']), 'miss,hit'); assert.equal(await decide(2024, 'Open date', ['2024-05-01', '2025-05-01']), 'hit,miss');
  assert.equal(await decide('2023 - 2024', 'Open date', ['2022-12-31', '2023-01-01', '2024-12-31']), 'miss,hit,hit'); assert.equal(await decide('<= 2567', 'Open date', ['2024-12-31', '2025-01-01']), 'hit,miss'); assert.equal(await decide(at(2024, 5, 1), 'Open date', ['2024-05-01', '2023-05-01'], 'before 2024'), 'hit,other');
  const p = await planOf([['IF', 'THEN'], ['Open date', 'Decision'], ['>= 2025-01-01', 'a'], ['before 2024', 'b'], ['not 2024', 'c'], ['next month', 'd']]); assert.match(saidOf(p, 'T!A4'), /year among days/); assert.match(rowOf(p, 'T!A5', 'unmapped')?.note || '', /stands among days/); assert.match(saidOf(p, 'T!A6'), /text among days/);
  assert.equal(await decide('2000 - 3000', 'Amount', [2500, 3500], '> 3000'), 'hit,other'); assert.equal(await decide('1-30', 'Days to due date', [5, 40], '31-60'), 'hit,other');
});

test('a column named "Max loan" is not read as at most Loan', async () => {
  const ask = async (c: string) => { const p = await planOf([['IF', 'IF', 'IF', 'THEN'], ['Loan', 'Max loan', 'Requested', 'Decision'], ['-', '-', c, 'Approve'], ['Else', '', '', 'Decline']]); return [[50, 200, 100].map(Requested => answer(p, { Loan: 500, Max_loan: 100, Requested }).Decision[0]).join(''), saidOf(p, 'T!C3')]; };
  const [got, note] = await ask('Max loan'); assert.equal(got, 'DDD'); assert.match(note, /not with the column of that name/); assert.equal((await ask('Max loan * 0.5'))[0], 'ADD'); assert.equal((await ask('<= Max loan'))[0], 'ADA'); assert.equal((await ask('Max loan or less'))[0], 'ADA'); assert.equal((await ask('max Loan'))[0], 'DDD'); assert.equal((await ask('max 60'))[0], 'ADD');
});

test('a function of days says that its column holds days, whatever the title', async () => {
  const p = await plan({ T: [['IF', 'IF', 'IF', 'THEN', 'THEN'], ['Score', 'Joined', 'Left', 'Years', 'Stay'], ['> 5', '-', '', 'YEARS(Joined)', 'DAYS(Joined, Left)'], ['Else', '', '', 0, 'YEARS(Score)']] }); const o = answer(p, { Score: 7, Joined: '2020-01-01', Left: '2020-01-11' });
  assert.ok(o.Years >= 5, String(o.Years)); assert.equal(o.Stay, 10); assert.match(rowOf(p, 'T!E4', 'unmapped')?.note || '', /cannot be worked out/, 'Score holds numbers');
});

test('a condition kept as a text is named where a word or a sign in it compares', async () => {
  const silent: string[] = []; const look = async (c: any, title = 'Tier', more: any[] = [], last = true) => { const p = await planOf([['IF', 'IF', 'THEN'], [title, 'Income', 'Decision'], [c, '', 'hit'], ...more.map(m => [m, '', 'x']), ...(last ? [['Else', '', 'miss']] : [])]); if (!saidOf(p, 'T!A3')) silent.push(show(c)); };
  for (const c of ['somewhere under Gold', 'Gold upwards', 'Gold only', 'anything Gold', 'each of Gold, Silver', 'both Gold, Silver', 'Gold & up', 'Silver thru Platinum', 'Gold up', 'Gold max', 'no less than Gold', 'never Gold', "isn't Gold", 'Gold but not Silver', 'Gold (not Platinum)', 'Gold unless new', 'All Gold', 'any Gold', 'two of Gold, Silver', 'same as Gold', 'Gold etc.', 'Gold, Silver, others', 'Gold+', '~Gold', 'Gold … Platinum', 'Gold → Platinum', 'Gold - Platinum', 'Gold–Platinum', 'starting Gold', 'until Gold', 'from Gold', 'up to Gold', 'at most Gold', 'minimum of Gold', 'precisely Gold', 'non-Gold', 'Gold=Platinum', 'Tier: Gold', 'must be Gold', 'excl. Gold', 'before Gold', 'one of Gold', 'adult (18+)', 'max', 'เฉพาะลูกค้าทอง', 'ทองเท่านั้น', 'ลูกค้าทุกคน', 'ไม่รวมทอง', 'สูงกว่าทอง', 'ทองถึงเงิน', 'ไม่ทอง']) await look(c);
  for (const [c, more] of [['Under Gold', ['Gold']], ['Over Silver', ['Over Gold']], ['Gold-Platinum', ['Gold', 'Platinum']]] as [string, any[]][]) await look(c, 'Tier', more); for (const c of ['roughly five', '5pts', 'five']) await look(c, 'Score', [600, 700]); for (const c of ['600max', 'lte 600', 'a max of 600', 'twice income', 'under thirty', 'ราวๆ 5']) await look(c, 'Score');
  for (const c of ['Q1 2025', 'the year 2024', 'last year']) await look(c, 'Open date'); await look('Other grades', 'Tier', ['Gold'], false); await look('ธนาคารอื่น', 'ธนาคาร', [], false); assert.deepEqual(silent, []);
  const p = await planOf([['IF', 'THEN'], ['Tier', 'Decision'], ['Gold only', 'x'], ['"Silver only"', 'x'], ['Gold only', 'y']]); assert.match(saidOf(p, 'T!A3'), /read as the text "Gold only".*1 more line says the same/); assert.equal(saidOf(p, 'T!A4'), '', 'quotes say that it is a text'); assert.equal(saidOf(p, 'T!A5'), '', 'named once');
});

test('a result kept as a text is named where it looks like a calculation', async () => {
  const p = await planOf([['IF', 'THEN'], ['Income', 'Limit'], ...['twice the salary', 'salary times five', 'Income minus debts', '40% salary', 'the lower of A and B', 'max 50000', 'up to 50,000', 'Salary*Rate', 'limit reduced by 10%', '5x salary', 'Avg(Income; Debt)', 'x = 5', 'เงินเดือนคูณ 3', 'ครึ่งหนึ่งของเงินเดือน', '"twice the salary"'].map((c, i) => [`> ${100 - i}`, c])]);
  const silent = p.tables[0].lines; assert.equal(silent, 15); assert.deepEqual(Array.from({ length: 15 }, (_, i) => `T!B${i + 3}:`).filter(a => !saidOf(p, a)), ['T!B17:'], 'only the one in quotes is a text for sure');
});

test('ordinary tables stay without a note', async () => {
  const E = (...x: any[]) => ['Else', ...x], IT = ['IF', 'THEN'], IIT = ['IF', 'IF', 'THEN']; const tables: any[][][] = [
    [IT, ['Tier', 'Decision'], ['Gold', 'Approve'], ['New York', 'Refer'], E('Decline')], [IIT, ['Grade', 'Score', 'Decision'], ['A+', '>= 700', 'Approve'], ['AAA+', '', 'Refer'], ['B-', '600-699', 'Refer'], E('', 'Decline')], [IT, ['Rating', 'Decision'], ['"Not rated"', 'Refer'], ['Gold', 'Approve'], E('Decline')],
    [IT, ['Status', 'Decision'], ['Under review', 'Refer'], ['Overdue', 'Decline'], ['Up to date', 'Approve'], E('Decline')], [IT, ['Performance', 'Bonus'], ['Above average', 100], ['Average', 50], ['Below average', 0], E(0)], [IT, ['Stage', 'Step'], ['Before approval', 'A'], ['After approval', 'B'], E('C')], [IT, ['Bureau', 'Decision'], ['Hit', 'Approve'], ['No hit', 'Refer'], ['Thin file', 'Refer'], E('Decline')],
    [IT, ['Residence', 'Decision'], ['Resident', 'Approve'], ['Non-resident', 'Decline'], E('Refer')], [IIT, ['Blacklisted', 'Employed', 'Decision'], ['Yes', '', 'Decline'], ['No', 'Yes', 'Approve'], E('', 'Refer')], [IT, ['Product', 'Rate'], ['Home loan', 0.05], ['Home loan - new', 0.04], ['Home loan - refinance', 0.06], E(0.1)], [IT, ['Occupation', 'Class'], ['Self-employed', 'B'], ['Start-up owner', 'C'], E('D')],
    [IT, ['Education', 'Points'], ['Primary', 1], ['Higher education', 3], E(0)], [IT, ['Region', 'Fee'], ['Isle of Man', 20], ['Oregon', 15], ['Toronto', 5], E(0)], [IT, ['Branch', 'Zone'], ['BKK-01', 'A'], ['7-Eleven', 'C'], ['007', 'D'], E('E')], [IT, ['Trend', 'Limit'], ['Up', 100], ['Down', 50], E(0)], [IT, ['Level', 'Limit'], ['Tier 1', 100], ['Tier 2', 50], E(0)], [IT, ['Channel', 'Fee'], ['Web, App', 1], ['Branch, Call centre', 2], E(3)],
    [['ถ้า', 'แล้ว'], ['ผลตรวจ', 'ผลการพิจารณา'], ['ผ่าน', 'อนุมัติ'], ['ไม่ผ่าน', 'ไม่อนุมัติ'], ['อื่นๆ', 'ส่งต่อ']], [['ถ้า', 'ถ้า', 'แล้ว'], ['สถานภาพ', 'รถ', 'วงเงิน'], ['แต่งงานแล้ว', 'รถบรรทุก', 1000], ['โสด', 'รถเก๋ง', 500], ['อื่นๆ', '', 0]], [IIT, ['Age', 'Sex', 'Rate'], ['18-30', 'M', 0.1], ['> 30', 'F', 0.2], E('', 0.4)],
    [IT, ['Open date', 'Fee'], ['2024-01-01 to 2024-12-31', 5], ['>= 2025-01-01', 6], E(0)], [['IF', 'THEN', 'THEN'], ['Income', 'Decision', 'Message'], ['< 15000', 'Decline', 'Income too low'], ['15000-30000', 'Refer to branch', 'Income below minimum'], E('Approve', '')], [['IF', 'THEN', 'THEN'], ['Segment', 'Offer', 'Next step'], ['Young', '5% discount', 'Send to branch'], ['Family', '10% discount', 'Letter - registered'], E('None', '')],
  ];
  const odd: string[] = []; for (const t of tables) for (const r of (await planOf(t)).report) if (r.status !== 'mapped' && r.kind !== 'outcome of the product') odd.push(`${t[1][0]}: ${r.source}: ${r.note}`); assert.deepEqual(odd, []);
});

// ---- a cell is read rightly, or it is named: what a second look at the reader found
const IT = ['IF', 'THEN'], IIT = ['IF', 'IF', 'THEN'], notesOf = (p: ExcelPlan) => p.report.filter(r => r.status !== 'mapped' && r.kind !== 'outcome of the product').map(r => `${r.source.replace(/:.*/s, '')}: ${r.note}`);

test('titles that differ by a sign are values of their own, and a path that two titles share is named', async () => {
  const p = await plan({ T1: [IT, ['Down payment (%)', 'Grade'], ['>= 20', 'A'], ['Else', 'B']], T2: [IIT, ['Grade', 'Down payment', 'Decision'], ['A', '>= 100,000', 'Approve'], ['Else', '', 'Decline']] });
  assert.deepEqual([10, 25].map(pct => answer(p, { Down_payment: 200000, Down_payment_pct: pct }).Decision), ['Decline', 'Approve']); const row = rowOf(p, 'T1!A2: Down payment (%), T2!B2: Down payment', 'partial'); assert.match(row?.note || '', /differ by a sign/); assert.equal(row!.target, 'Down_payment_pct, Down_payment');
  const q = await plan({ T: [IIT, ['Discount', 'Grade', 'Discount %'], ['> 1000', 'A', 0.1], ['Else', '', 0]], U: [IT, ['Discount', 'Decision'], ['> 1000', 'Refer'], ['Else', 'Approve']] }); assert.equal(answer(q, { Discount: 5000, Grade: 'A' }).Decision, 'Refer', 'the amount is not lost');
  const r = await planOf([['IF', 'THEN', 'THEN'], ['Grade', 'Rate', 'Rate (%)'], ['A', 0.05, 5]]); assert.deepEqual([answer(r, { Grade: 'A' })].map(o => [o.Rate, o.Rate_pct]), [[0.05, 5]], 'both stand in one table');
  // one that is only given and one that is only asked for elsewhere stay one value, and so do other spellings: said, not parted
  for (const [given, askedFor] of [['Discount %', 'Discount'], ['Risk-grade', 'Risk grade']]) { const l = await plan({ A: [IT, ['Score', given], ['> 5', 1], ['Else', 0]], B: [IT, [askedFor, 'Decision'], [1, 'Refer'], ['Else', 'Approve']] }); assert.equal(answer(l, { Score: 9 }).Decision, 'Refer'); assert.match(rowOf(l, `A!B2: ${given}, B!A2: ${askedFor}`, 'partial')?.note || '', /read as one value/); }
  const spelled = await plan({ A: [IT, ['Score', 'Risk  Grade'], ['> 5', 1], ['Else', 0]], B: [IT, ['risk grade', 'Decision'], [1, 'Refer'], ['Else', 'Approve']] }); assert.equal(spelled.report.some(x => x.kind === 'column'), false, 'capitals and spaces are the same title');
  const c = await plan({ T: [IT, ['Score', 'Rate (%)'], ['> 5', 5], ['Else', 9]], 'Test cases': [['Case', 'Score', 'Expected rate'], ['a', 9, 5]] }); assert.deepEqual([c.cases[0].expected, defs(c)[0].definition.outputs[0].name], [{ Rate: 5 }, 'Rate']);
});
test('old decisions keep such columns apart too, and two columns of one name that differ stop the file', async () => {
  const from = async (rows: any[][], words: Record<string, string> = {}) => casesFrom(await workbookText(await book({ S: rows }), 'x.xlsx'), Object.entries(words).map(([term, path]) => ({ term, path })));
  assert.deepEqual((await from([['Down payment', 'Down payment (%)', 'Expected x'], [200000, 10, 1]]))[0].input, { Down_payment: 200000, Down_payment_pct: 10 });
  assert.deepEqual((await from([['Down payment (%)', 'Expected x'], [10, 1]]))[0].input, { Down_payment: 10 }); assert.deepEqual((await from([['Down payment (%)', 'Expected x'], [10, 1]], { 'Down payment': 'Down_payment', 'Down payment (%)': 'Down_payment_pct' }))[0].input, { Down_payment_pct: 10 }, 'as the project calls it');
  assert.equal((await from([['Age', 'Age', 'Expected x'], [30, 30, 1]]))[0].input.Age, 30); await assert.rejects(from([['Age', 'Age', 'Expected x'], [30, 40, 1]]), /S!B2: 40: another column with the same name/);
});
test('a title that is a word of the project has the path of that word, and no other title gets it', async () => {
  const from = async (rows: any[][], words: Record<string, string>) => casesFrom(await workbookText(await book({ S: rows }), 'x.xlsx'), Object.entries(words).map(([term, path]) => ({ term, path }))); const both = [['Down payment', 'Down payment (%)', 'Expected Decision'], [200000, 10, 'Decline']];
  const p = await plan({ T: [IT, ['Down payment (%)', 'Decision'], ['>= 20', 'Approve'], ['Else', 'Decline']] }), words = Object.fromEntries(p.words!.map(w => [w.term, w.path])); assert.equal(words['Down payment (%)'], 'Down_payment');
  for (const rows of [both, both.map(([a, b, c]) => [b, a, c])]) { const [c] = await from(rows, words); assert.equal(c.input.Down_payment, 10); assert.equal(answer(p, c.input).Decision, 'Decline'); assert.ok(Object.values(c.input).includes(200000), 'the other column is kept under a name of its own'); }
  assert.equal((await from([['LTV', 'LTV (%)', 'Expected x'], [0.9, 90, 1]], { 'LTV (%)': 'LTV' }))[0].input.LTV, 90); assert.deepEqual((await from(both, { 'Down payment': 'Down_payment' }))[0].input, { Down_payment: 200000, Down_payment_pct: 10 });
  assert.deepEqual((await from([['monthly  income', 'Income %', 'Expected Limit now'], [5, 25, 1]], { 'Monthly income': 'applicant.income', 'Income (%)': 'Income_pct', Income: 'Income', 'Limit now': 'limit.now' }))[0], { name: 'Case 1', input: { applicant: { income: 5 }, Income_pct: 25 }, expected: { Limit_now: 1 }, counted: true }, 'an answer keeps the name the file gives it');
  // what could be either stops the file and names the columns
  await assert.rejects(from(both, { Deposit: 'Down_payment' }), /S!A1: Down payment, S!B1: Down payment \(%\): the project has "Deposit"/); await assert.rejects(from([['Income (%)', 'Expected x'], [25, 1]], { Income: 'Income' }), /S!A1: Income \(%\): the project has "Income"/); await assert.rejects(from([['Income', 'Expected x'], [25, 1]], { 'Income (%)': 'Income' }), /S!A1: Income: the project has "Income \(%\)"/);
  assert.deepEqual((await from([['Income (%) [Income]', 'Score', 'Expected x'], [25, 7, 1]], { Income: 'Income', Points: 'Score' }))[0].input, { Income: 25, Score: 7 }, 'a path behind the title decides');
});
test('the file of a run beside the old system is read with the words of its project', async () => {
  reset(); const a = person('ann', 'MEMBER') as any; db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [], settings: {}, deletedAt: null, product: null, tags: [] }); for (const [term, path, projectId] of [['Income', 'Income', 'p1'], ['Income (%)', 'Income_pct', 'p1'], ['Income (%)', 'other', 'p2']]) db('vocabularyTerm').push({ term, path, projectId });
  await start('t1', {}, a); const file = { fileName: 'old.xlsx', base64: (await book({ S: [['Income (%)', 'Expected Decision'], [25, 'Approve']] })).toString('base64') }; assert.deepEqual((await readFile('t1', file, a)).items, [{ input: { Income_pct: 25 }, answer: { Decision: 'Approve' } }]);
  assert.deepEqual((await casesIn(await workbookText(Buffer.from(file.base64, 'base64'), 'old.xlsx'), 'p1'))[0].input, { Income_pct: 25 }, 'and so is one that is compared');
});

test('a number of days is no day, whatever its title; the cells say it before the title does', async () => {
  for (const [a, b] of [['Days past due date', 'Days past due date last month'], ['จำนวนวันที่ค้างชำระ', 'จำนวนวันที่ค้างชำระเดือนก่อน'], ['Age at application date', 'Age at open date']]) {
    const p = await planOf([IIT, [a, b, 'Decision'], [`> ${b}`, '-', 'Decline'], ['Else', '', 'Approve']]), [x, y] = p.tables[0].columns.map((c: any) => c.path); assert.deepEqual([[60, 30], [30, 60], [100, 9]].map(([m, n]) => answer(p, { [x]: m, [y]: n }).Decision), ['Decline', 'Approve', 'Decline'], a); }
  for (const title of ['จำนวนวันที่ค้างชำระ', 'Days past due date', 'Overdue date']) { const p = await planOf([IT, [title, 'Fee'], ['0 - 30', 0], ['31 - 60', `${title} * 50`], [title[0] === 'จ' ? 'มากกว่า 60' : 'over 60', 5000]]); assert.equal(answer(p, { [p.tables[0].columns[0].path]: 40 }).Fee, 2000, title); }
  const days = await planOf([IIT, ['Due date', 'Paid date', 'Decision'], ['< Paid date', '-', 'Late'], ['Else', '', 'Fine']]); assert.equal(answer(days, { Due_date: '2024-01-01', Paid_date: '2024-02-01' }).Decision, 'Late'); assert.match(defs(days)[0].definition.rules[0].inputs[0], /DATE\(/, 'where the cells say nothing the title counts');
});

/** Two columns compared with each other, and no cell that says what they hold. */
const against = (a: string, b: string, more: Record<string, any[][]> = {}, sign = '>') => plan({ T: [IIT, [a, b, 'Decision'], [`${sign} ${b}`, '-', 'hit'], ['Else', '', 'miss']], ...more });
const hitsOf = (p: ExcelPlan, pairs: any[][]) => { const [a, b] = p.tables[0].columns.map((c: any) => c.path); return pairs.map(([x, y]) => answer(p, { [a]: x, [b]: y }).Decision).join(); };
test('an amount or a score of a day is compared as a number, and that no cell said so is named', async () => {
  for (const [a, b] of [['Balance on statement date', 'Balance on due date'], ['Income on application date', 'Income on renewal date'], ['Score on application date', 'Score on review date'], ['Amount due', 'Amount paid by due date'], ['Income', 'Income at date of application'], ['Outstanding', 'Outstanding before due date'], ['DTI', 'DTI at application date'], ['ยอดหนี้ปัจจุบัน', 'ยอดหนี้วันที่อนุมัติ'], ['รายได้', 'รายได้วันที่ยื่นกู้']]) { const p = await against(a, b); assert.equal(hitsOf(p, [[900, 100], [100, 900]]), 'hit,miss', b); assert.match(rowOf(p, 'T!A3', 'partial')?.note || '', /compared as numbers, since no cell says/, b); }
  for (const [balance, fee] of [['Balance on due date', 'Balance on due date * 0.02'], ['Exposure date', '(Exposure date + 0) / 50'], ['ยอดหนี้วันที่ครบกำหนด', '2% x ยอดหนี้วันที่ครบกำหนด']]) { const p = await planOf([IIT, [balance, 'DPD', 'Penalty'], ['', '> 30', fee], ['Else', '', 0]]); assert.equal(answer(p, { [p.tables[0].columns[0].path]: 1000, DPD: 40 }).Penalty, 20, 'what is multiplied or divided is a number'); }
});
test('days are compared as days where one of the two titles plainly says it, and the title is named', async () => {
  const days = [['2025-03-01', '2025-02-01'], ['2025-02-01', '2025-03-01']]; for (const [a, b] of [['วันที่ยื่นกู้', 'บัตรประชาชนหมดอายุวันที่'], ['วันที่ยื่นกู้', 'เอกสารหมดอายุวันที่'], ['Payment date', 'Payment due as of date'], ['Review date', 'Employed since date'], ['วันที่ชำระ', 'ครบกำหนดระยะเวลาผ่อนชำระวันที่'], ['วันที่ชำระ', 'วันครบกำหนด'], ['วันที่ยื่นกู้', 'วันหมดอายุบัตร'], ['Paid date', 'Due'], ['paidDate', 'due_date'], ['วันที่อนุมัติวงเงิน', 'วันที่ใช้วงเงิน']]) {
    const p = await against(a, b); assert.equal(hitsOf(p, days), 'hit,miss', b); assert.match(rowOf(p, 'T!A3', 'partial')?.note || '', /compared as days because of the title "/, b); }
  // a calculation with such a column is refused, and the title is named there too
  const sum = await planOf([IIT, ['Paid date', 'Due', 'Decision'], ['> Due + 30', '-', 'Late'], ['Else', '', 'Fine']]); assert.match(rowOf(sum, 'T!A3', 'unmapped')?.note || '', /cannot be worked out.*"Paid date" is taken for a day because of its title/);
});
// the days between two columns, multiplied or divided, do not make numbers of the two: the formula is named
const late = { Paid_date: '2025-03-01', Due_date: '2025-02-01' }, early = { Paid_date: '2025-02-01', Due_date: '2025-03-01' }, refused = (p: ExcelPlan, at: string) => assert.match(rowOf(p, at, 'unmapped')?.note || '', /cannot be worked out.*is taken for a day because of its title/, at);
const conditionOf = (p: ExcelPlan) => defs(p)[0].definition.rules[0].inputs[0];
test('a fee for each day between two columns is named, and the two are still compared as days', async () => {
  const fee = await planOf([IIT, ['Paid date', 'Due date', 'Fee'], ['> Due date', '', '(Paid date - Due date) * 10'], ['Else', '', 0]]); refused(fee, 'T!C3'); assert.equal(conditionOf(fee), '> DATE(Due_date)'); assert.equal(answer(fee, early).Fee, 0); assert.notEqual(answer(fee, late).Fee, 0);
});
test('days multiplied in one table leave the comparison in another as it is', async () => {
  const two = await plan({ A: [IIT, ['Paid date', 'Due date', 'Status'], ['> Due date', '', 'Late'], ['Else', '', 'On time']], B: [IT, ['Status', 'Penalty'], ['Late', '(Paid date - Due date) * 10'], ['Else', 0]] }); refused(two, 'B!B3'); assert.deepEqual([late, early].map(x => answer(two, x).Status), ['Late', 'On time']);
});
for (const [amount, from, to] of [['Principal', 'Start date', 'End date'], ['Balance', 'From date', 'To date']]) test(`interest for the days between "${from}" and "${to}" is named`, async () => {
  refused(await plan({ T: [['IF', 'IF', 'IF', 'IF', 'THEN'], [amount, 'Rate', from, to, 'Interest'], ['> 0', '', '', '', `${amount} * Rate * (${to} - ${from}) / 365`], ['Else', '', '', '', 0]] }), 'T!E3');
});
test('interest for the days between two columns with Thai titles is named', async () => {
  const thai = await planOf([['IF', 'IF', 'IF', 'THEN'], ['วันที่ชำระ', 'วันที่ครบกำหนด', 'เงินต้น', 'ค่าปรับ'], ['> วันที่ครบกำหนด', '', '', 'เงินต้น * 0.15 * (วันที่ชำระ - วันที่ครบกำหนด) / 365'], ['Else', '', '', 0]]); refused(thai, 'T!D3'); assert.match(conditionOf(thai), /^> DATE\(/);
});
test('a condition with the days between two columns multiplied is named', async () => {
  const asked = await planOf([['IF', 'IF', 'IF', 'THEN'], ['Days late', 'Paid date', 'Due date', 'Decision'], ['> (Paid date - Due date) * 2', '', '', 'Refer'], ['Else', '', '', 'Approve']]); refused(asked, 'T!A3');
});
test('the days between two columns with one more, or inside a function, are named too; numbers are worked out', async () => {
  for (const f of ['(Paid date - Due date + 1) * 10', 'ROUND((Paid date - Due date) / 7, 0)']) { const p = await planOf([IIT, ['Paid date', 'Due date', 'Fee'], ['> Due date', '', f], ['Else', '', 0]]); assert.equal(rowOf(p, 'T!C3')?.status, 'unmapped', f); assert.equal(conditionOf(p), '> DATE(Due_date)', f); }
  // a cell that says number decides for both, and a balance on a day is no day
  const numbers = await planOf([IIT, ['Paid date', 'Due date', 'Fee'], ['> 500', '', '(Paid date - Due date) * 10'], ['Else', '', 0]]); assert.equal(answer(numbers, { Paid_date: 900, Due_date: 100 }).Fee, 8000);
  const balances = await planOf([IIT, ['Balance on statement date', 'Balance on due date', 'Fee'], ['> Balance on due date', '', '(Balance on statement date - Balance on due date) * 0.02'], ['Else', '', 0]]); assert.equal(answer(balances, { Balance_on_statement_date: 1100, Balance_on_due_date: 100 }).Fee, 20);
});
test('the cells say what a column holds, in any table and in the test cases, and the columns compared with it hold the same', async () => {
  const amounts = [[900, 100], [100, 900]], days = [['2025-03-01', '2025-02-01'], ['2025-02-01', '2025-03-01']], cases = (a: any, b: any) => ({ 'Test cases': [['Case', 'Opened', 'Cut date', 'Expected Decision'], ['a', a, b, 'hit']] });
  for (const more of [{ U: [IT, ['Cut date', 'Fee'], ['> 500', 1], ['Else', 0]] }, { U: [IT, ['Score', 'Cut date'], ['> 5', 500]] }, { U: [IT, ['Score', 'Fee'], ['> 5', 'Opened * 2'], ['Else', 0]] }, cases(900, 100)]) { const p = await against('Opened', 'Cut date', more as any); assert.equal(hitsOf(p, amounts), 'hit,miss'); assert.equal(rowOf(p, 'T!A3'), undefined, 'no title decided'); }
  for (const more of [{ U: [IT, ['Cut', 'Fee'], ['>= 2025-01-01', 1], ['Else', 0]] }, { U: [IT, ['Score', 'Fee'], ['> 5', 'YEARS(Opened)'], ['Else', 0]] }, { 'Test cases': [['Case', 'Opened', 'Cut', 'Expected Decision'], ['a', '2025-03-01', at(2025, 2, 1), 'hit']] }]) { const p = await against('Opened', 'Cut', more as any); assert.equal(hitsOf(p, days), 'hit,miss'); assert.equal(rowOf(p, 'T!A3'), undefined); }
  const both = await planOf([IIT, ['Days late', 'Due', 'Decision'], ['> Due', '>= 2025-01-01', 'a'], ['5 - 10', '', 'b']]); assert.match(rowOf(both, 'T!A3', 'unmapped')?.note || '', /numbers with days/);
});

test('a day of the Buddhist era in a date cell is the day it is as text', async () => {
  const p = await planOf([['IF', 'THEN', 'THEN'], ['Open date', 'Until', 'Fee'], [at(2567, 1, 1), at(2568, 12, 31), 1], [made(at(2568, 2, 29), 'dd/mm/yyyy'), '31/12/2568', 2], ['Else', formula(at(2567, 5, 1), 'yyyy-mm-dd'), 3]]);
  assert.deepEqual(['2024-01-01', '2020-01-01'].map(d => answer(p, { Open_date: d }).Until), ['2025-12-31', '2024-05-01']); assert.match(rowOf(p, 'T!A4', 'unmapped')?.note || '', /not a day that can be read/, '29 February 2568 is none');
  const end = await planOf([IT, ['Grade', 'Until'], ['A', at(9999, 12, 31)], ['B', '31/12/9999']]); assert.deepEqual(['A', 'B'].map(Grade => answer(end, { Grade }).Until), ['9999-12-31', '9999-12-31'], 'a year that means "without an end" stays');
  assert.equal(casesFrom(await workbookText(await book({ S: [['Age', 'Decided', 'Expected x'], [30, at(2567, 2, 1, 10, 30), 1]] }), 'x.xlsx'))[0].at, '2024-02-01T10:30:00');
});

test('dates with the Thai year format are days; a day without its year is still a slip', async () => {
  const p = await planOf([IT, ['Open date', 'Until'], [made(at(2025, 12, 31), 'dd/mm/bbbb'), made(at(2025, 6, 30), '[$-41E]d mmm bb')], [made(at(2025, 1, 5), 'd-mmm'), 'x']]);
  assert.equal(answer(p, { Open_date: '2025-12-31' }).Until, '2025-06-30'); assert.equal(saidOf(p, 'T!A3') + saidOf(p, 'T!B3'), ''); assert.match(rowOf(p, 'T!A4', 'unmapped')?.note || '', /turned this cell into the date/);
});

test('numbers beside real percentage cells are named, in conditions and in results', async () => {
  const p = await planOf([IT, ['DTI', 'Decision'], [made(0.4, '0%'), 'Approve'], ['41-60', 'Refer'], ['40, 50', 'Refer'], ['> 60', 'Decline'], [made(1.5, '0%'), 'Decline'], [0.5, 'Refer']]); assert.match(saidOf(p, 'T!A4'), /are percentages.*2 more lines say the same: A5, A6$/); assert.equal(saidOf(p, 'T!A3') + saidOf(p, 'T!A7') + saidOf(p, 'T!A8'), '');
  const r = await planOf([IT, ['Grade', 'Rate'], ['A', made(0.05, '0%')], ['B', '7.5'], ['C', 9], ['D', formula(0.07, '0.0%')], ['E', formula(8)]]); assert.match(saidOf(r, 'T!B4'), /are percentages.*1 more line says the same: B5$/); assert.doesNotMatch(saidOf(r, 'T!B6'), /percentages/); assert.match(saidOf(r, 'T!B7'), /percentages/); assert.equal(saidOf(r, 'T!B3'), '');
  assert.deepEqual(notesOf(await planOf([IT, ['LTV', 'Rate'], [made(0.4, '0%'), made(0.05, '0%')], [0.5, 0.06], ['<= 1', 0.07]])), []);
});

test('a comparison in words among names is what is named, not the names', async () => {
  for (const [title, first, names] of [['Customer type', 'Under 18', ['Adult', 'Senior']], ['Income group', 'Below 15,000', ['Middle', 'High', 'No income']], ['Age group', '18-30', ['Adult', 'Senior']]] as [string, string, string[]][]) { const p = await planOf([IT, [title, 'Decision'], [first, 'Decline'], ...names.map(n => [n, 'Approve']), ['Else', 'Refer']]); const n = notesOf(p); assert.equal(n.length, 1, n.join('\n')); assert.match(n[0], /^T!A3: read as a comparison with a number, though most lines of this column are names/); }
  const quoted = await planOf([IT, ['Customer type', 'Decision'], ['"Under 18"', 'Decline'], ['Adult', 'Approve'], ['Senior', 'Refer'], ['Else', 'x']]); assert.equal(answer(quoted, { Customer_type: 'Under 18' }).Decision, 'Decline'); assert.deepEqual(notesOf(quoted), []);
  const numbers = await planOf([IT, ['Age', 'Decision'], ['Under 18', 'a'], ['18-60', 'b'], ['over 60', 'c'], ['Unknown', 'd'], ['Else', 'e']]); assert.deepEqual(notesOf(numbers).map(n => n.replace(/: it matches.*/, '')), ['T!A6: a text among numbers']);
});

test('"Default" as a status is a value; as the line for every other request it is said', async () => {
  const p = await planOf([IT, ['Loan status', 'Decision'], ['Current', 'Approve'], ['Overdue', 'Refer'], ['Default', 'Decline']]); assert.deepEqual(['Default', 'Closed'].map(s => answer(p, { Loan_status: s }).Decision), ['Decline', undefined]); assert.match(saidOf(p, 'T!A5'), /read as the value "Default"/);
  const two = await planOf([IIT, ['Account', 'Score', 'Decision'], ['Current', '>= 600', 'Approve'], ['Default', '-', 'Decline'], ['Current', '< 600', 'Refer']]); assert.equal(answer(two, { Account: 'Closed', Score: 700 }).Decision, undefined, 'the other values speak of a status'); assert.equal(answer(two, { Account: 'Current', Score: 500 }).Decision, 'Refer');
  const other = await planOf([IT, ['Segment', 'Decision'], ['Gold', 'Approve'], ['Default', 'Refer'], ['Else', 'Decline']]); assert.deepEqual(['Default', 'x'].map(Segment => answer(other, { Segment }).Decision), ['Refer', 'Decline'], 'another line is for every other request');
  for (const title of ['Segment', 'Marital status']) { const rest = await planOf([IT, [title, 'Decision'], ['Gold', 'Approve'], ['Default', 'Decline']]); assert.equal(answer(rest, { [rest.tables[0].columns[0].path]: 'x' }).Decision, 'Decline'); assert.match(saidOf(rest, 'T, row 4: Default'), /when no other line does/); }
  for (const [title, first, second] of [['Channel', 'Paid', 'Free'], ['Address type', 'Current', 'Previous'], ['Account type', 'Current', 'Savings']]) { const one = await planOf([IT, [title, 'Fee'], [first, 1], [second, 0], ['Default', 2]]); assert.equal(answer(one, { [one.tables[0].columns[0].path]: 'x' }).Fee, 2, `one "${first}" alone says nothing of a loan`); assert.match(saidOf(one, 'T, row 5: Default'), /when no other line does/); }
  for (const [title, ...values] of [['Class', 'NPL'], ['Kind', 'Current', 'Closed'], ['Payment', 'Paid'], ['กลุ่ม', 'ค้างชำระ']]) { const one = await planOf([IT, [title, 'Fee'], ...values.map(v => [v, 1]), ['Default', 2]]); assert.deepEqual(['Default', 'x'].map(v => answer(one, { [one.tables[0].columns[0].path]: v }).Fee), [2, undefined], title); }
});

test('a year or a number of days ago beside a real day speaks of days', async () => {
  const p = await planOf([IT, ['Opened', 'Decision'], [at(2024, 1, 15), 'Approve'], ['before 2023', 'Refer'], ['Else', 'Decline']]); assert.deepEqual(['2024-01-15', '2022-01-15', '2023-05-01'].map(Opened => answer(p, { Opened }).Decision), ['Approve', 'Refer', 'Decline']); assert.match(saidOf(p, 'T!A4'), /year among days/); assert.equal(saidOf(p, 'T!A3'), '');
  const q = await planOf([IT, ['Opened', 'Decision'], [at(2024, 1, 15), 'Approve'], ['>= 90 days ago', 'Refer'], ['Else', 'Decline']]); assert.deepEqual(['2024-01-15', '2099-01-01', '2020-01-01'].map(Opened => answer(q, { Opened }).Decision), ['Approve', 'Refer', 'Decline']); assert.equal(saidOf(q, 'T!A3'), '');
  const slip = await planOf([IT, ['Days late', 'Decision'], [at(2025, 1, 5), 'a'], ['6-9', 'b']]); assert.match(rowOf(slip, 'T!A3', 'unmapped')?.note || '', /turned this cell into the date/);
});

test('two codes with a comma between them are named', async () => {
  const p = await planOf([IT, ['Branch', 'Decision'], [103, 'Approve'], ['101,102', 'Refer'], ['Else', 'Decline']]); assert.match(saidOf(p, 'T!A4'), /read as the number 101102. For a list put a space after each comma/);
  assert.match(saidOf(await planOf([IT, ['Branch', 'Decision'], ['101,102', 'Refer'], ['103,104', 'x']]), 'T!A3'), /1 more line says the same: A4/); assert.deepEqual(notesOf(await planOf([IT, ['Limit', 'Decision'], ['150,000', 'a'], [500, 'b'], ['1,234', 'c']])), []);
});

test('"from 20 up" says it twice, "from 20 down" turns it round', async () => {
  for (const [c, yes, no] of [['ตั้งแต่ 20 ขึ้นไป', 20, 19], ['ตั้งแต่ 20 บาทขึ้นไป', 20, 19], ['ตั้งแต่ 20 เป็นต้นไป', 20, 19], ['from 20 up', 20, 19], ['from 20 and above', 20, 19], ['ตั้งแต่ 20 ลงไป', 20, 21], ['from 20 down', 20, 21], ['ไม่เกิน 20 ลงมา', 20, 21], ['ตั้งแต่ 20 ขึ้นไป แต่ไม่เกิน 60', 60, 61]] as [string, number, number][]) assert.equal(await decide(c, 'Score', [yes, no]), 'hit,miss', c);
  assert.equal(await decide('ตั้งแต่ 1/1/2567 เป็นต้นไป', 'Open date', ['2024-01-01', '2023-12-31']), 'hit,miss'); assert.match(asked('ไม่ต่ำกว่า 20 ลงมา'), /^!!/);
});

test('notes of one kind are one row for a column, and what is said of whole tables comes first', async () => {
  const n = 60, rows = Array.from({ length: n }, (_, i) => i), rate = excel.parse(await workbookText(Buffer.from(`IF,THEN\nGrade,Rate\n${rows.map(i => `G${i},${5 + i / 10}%`).join('\n')}\n`), 'a.csv')) as ExcelPlan;
  assert.deepEqual(notesOf(rate), ['sheet1!B3: 5% is read as 0.05. 59 more lines say the same: B4, B5, B6, B7, B8, B9, B10, B11, …']); assert.equal(rate.report.find(r => r.status === 'partial')!.kind, 'outcome of the product', 'before the rows for single cells');
  const p = await planOf([IIT, ['DTI', 'Income', 'Limit'], ...rows.map(i => [`<= ${i}%`, '-', i % 2 ? `Income * ${i}` : formula(i, '0')])]); assert.deepEqual(notesOf(p).map(x => x.replace(/ the same.*/, '')), ['T!A3: 0% is read as 0. 59 more lines say', 'T!C3: the value of the formula C9-C9, which is not worked out again. 29 more lines say', 'T!C4: worked out for each request. 29 more lines say']);
  // another reason is another row, and a guess is named for each text
  assert.equal(notesOf(await planOf([IT, ['Tier', 'Decision'], ['12 months', 'a'], ['24 months', 'b'], ['Gold only', 'c'], ['Silver only', 'd']])).length, 3);
});

test('thousands of texts that no other table gives are looked up, not searched one by one', () => {
  const n = 1000, rows = (head: any[], f: (i: number) => any[]) => [head, ...Array.from({ length: n }, (_, i) => f(i))]; const text = JSON.stringify({ workbook: [{ name: 'A', rows: rows(['Score', 'Grade'], i => [i, `Grade ${i}`]) }, { name: 'B', rows: rows(['Grade', 'Decision'], i => [i === 7 ? 'GRADE 7' : `class ${i}`, 'Approve']) }] });
  // counted, not timed: how often a text is put in small letters, and how often a whole column is gone through
  const low = String.prototype.toLowerCase, filter = Array.prototype.filter; let lows = 0, passes = 0; let p: ExcelPlan;
  String.prototype.toLowerCase = function () { lows++; return low.call(this); }; (Array.prototype as any).filter = function (this: any[], ...a: any[]) { if (this.length >= n) passes++; return (filter as any).apply(this, a); };
  try { p = excel.parse(text, {}) as ExcelPlan; } finally { String.prototype.toLowerCase = low; Array.prototype.filter = filter; }
  assert.ok(lows < 100 * n, `${lows} texts in small letters`); assert.ok(passes < n / 2, `${passes} times through a column`);
  const said = p.report.filter(r => /^no line of/.test(r.note || '')); assert.equal(said.length, n); assert.equal(said[7].note, 'no line of "A" gives "GRADE 7"; it gives "Grade 7"'); assert.equal(said[8].note, 'no line of "A" gives "class 8"');
});
