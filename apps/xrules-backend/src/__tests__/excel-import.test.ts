// npx tsx --test src/__tests__/excel-import.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { workbookText, isWorkbook, excel, readCondition, readResult, casesFrom, dateOf, type ExcelPlan } from '../platform/migrate/excel.js';
import { IMPORTERS } from '../platform/migrate/index.js';
import { evaluateTable } from '../services/table-eval.js';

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
  assert.deepEqual(casesFrom(await workbookText(Buffer.from('Age,Expected limit\n30,"1,000"\n'), 'c.csv')), [{ name: 'Case 1', input: { Age: 30 }, expected: { limit: 1000 } }]); await assert.rejects(async () => casesFrom(await workbookText(Buffer.from('a,b\n1,2\n'), 'c.csv')), /No test cases/);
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
