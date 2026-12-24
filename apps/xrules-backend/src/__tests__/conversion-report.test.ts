// npx tsx --test src/__tests__/conversion-report.test.ts
// The conversion report of an imported product: who signs it off, for which results, and what the workbook holds.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { db, person, reset, setTeams } from './fakes.js';
import { projectMigration } from '../platform/migrate/index.js';
import { reportWorkbook, signOff, stampOf } from '../platform/migrate/report.js';

const compare = () => ({ at: '2026-12-01T10:00:00.000Z', cases: 3, left: 1, casesAllPass: 1, checks: 6, pass: 4, byField: { limit: { pass: 1, total: 3 }, decision: { pass: 3, total: 3 } }, byRule: [{ ruleId: 'r1', name: 'Pricing', kind: 'rule', cases: 3, checks: 6, pass: 4, failed: 0, lines: [] }],
  byReason: [{ code: 'R1', both: 1, onlyOld: 1, onlyNew: 0, rule: 'Pricing' }], skipped: [{ what: 'function X', cases: 2, times: 5 }], rows: [{ name: 'A', checks: 2, pass: 2, error: null, diffs: [] }, { name: '=B', checks: 2, pass: 1, error: null, diffs: [{ field: 'limit', got: 5, want: 6 }] }, { name: 'C', checks: 2, pass: 0, error: 'no answer', diffs: [] }] });
const migration = (o: any = {}) => ({ importer: 'x', importerName: 'Strategy file', file: 'old.xml', at: '2026-12-01T09:00:00.000Z', by: 'ann@x', byId: 'ann', summary: { mapped: 8, partial: 1, unmapped: 2 }, report: [{ source: 'Age', kind: 'field', target: 'data path', status: 'mapped', note: 'number' }, { source: 'Old', kind: 'table', target: '-', status: 'unmapped' }], fieldMap: { inputs: [] }, ...o });
const topic = () => db('topic')[0]; const refused = (p: Promise<any>, say: RegExp, status = 403) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, status, e.message); assert.match(e.message, say); return true; });
let P: Record<string, any>;
beforeEach(() => {
  reset(); P = { ann: person('ann', 'MEMBER', { canApprove: true }), bob: person('bob', 'MEMBER', { canApprove: true }), cy: person('cy') }; const at = { createdAt: new Date(), updatedAt: new Date() };
  setTeams([{ name: 'Policy Approver', members: ['ann', 'bob'] }, { name: 'Credit Policy', members: ['cy', 'ann'] }]);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', product: null, shape: 'steps', stages: [], settings: { migration: migration(), migrationCompare: compare() }, deletedAt: null, ...at });
});

test('an approver signs it off, never the person who imported it, and the entry stays in the audit log', async () => {
  await refused(signOff('t1', { decision: 'accepted' }, P.cy), /signs off an import/); await refused(signOff('t1', { decision: 'accepted' }, P.ann), /You imported this product/); await refused(signOff('t1', { decision: 'maybe' }, P.bob), /accepted or returned/, 400);
  await refused(signOff('t1', { decision: 'returned', note: ' ' }, P.bob), /Say what has to change/, 400); assert.equal(db('auditLog').length, 0); await assert.rejects(signOff('t1', { decision: 'accepted' }, { userId: 'stranger', email: 's@x' } as any), (e: any) => [403, 404].includes(e.statusCode));
  const s = await signOff('t1', { decision: 'accepted', note: ' fine ' }, P.bob); assert.deepEqual([s.decision, s.note, s.by, s.checks, s.pass, s.cases, s.current], ['accepted', 'fine', 'bob@x', 6, 4, 3, true]);
  const [log] = db('auditLog'); assert.deepEqual([log.action, log.resourceId, log.userId, log.details.projectId], ['migration.signoff', 't1', 'bob', 'p1']); assert.equal(topic().settings.signoff, undefined, 'not kept where somebody edits it');
  topic().settings = {}; await refused(signOff('t1', { decision: 'accepted' }, P.bob), /was not imported/, 400);
});
test('a sign-off counts for the results it was given for', async () => {
  await signOff('t1', { decision: 'accepted' }, P.bob); const seen = async (u: any) => (await projectMigration('p1', u)).topics[0]; assert.deepEqual([(await seen(P.bob)).signoff!.current, (await seen(P.bob)).canSign, (await seen(P.ann)).canSign, (await seen(P.cy)).canSign], [true, true, false, false]);
  const { migrationCompare: c, migration: m, ...rest } = topic().settings; topic().settings = { ...rest, decisionDate: '2026-01-01', migrationCompare: Object.fromEntries(Object.entries(c).reverse()), migration: { ...m, fieldMap: null } }; assert.equal((await seen(P.bob)).signoff!.current, true, 'another setting, or another order of the keys, is no other result');
  topic().settings = { ...topic().settings, migrationCompare: { ...compare(), pass: 5 } }; assert.equal((await seen(P.bob)).signoff!.current, false); await signOff('t1', { decision: 'returned', note: 'limit' }, P.bob); assert.deepEqual([(await seen(P.bob)).signoff!.decision, (await seen(P.bob)).signoff!.current], ['returned', true]);
  assert.notEqual(stampOf({ migration: migration() }), stampOf({ migration: migration({ file: 'other.xml' }) })); assert.equal(stampOf({}), stampOf(null));
});
test('who imported a product from before that was kept is read from the audit log', async () => {
  topic().settings.migration = migration({ by: undefined, byId: undefined }); db('auditLog').push({ id: 'a1', workspaceId: 'ws1', userId: 'bob', action: 'project.import', resource: 'project', resourceId: 'p1', details: { file: 'old.xml', products: ['Loan'] }, createdAt: new Date(0) });
  await refused(signOff('t1', { decision: 'accepted' }, P.bob), /You imported this product/); topic().name = 'Another name'; await refused(signOff('t1', { decision: 'accepted' }, P.bob), /You imported this product/); assert.equal((await signOff('t1', { decision: 'accepted' }, P.ann)).by, 'ann@x');
});
test('the workbook: the parts, the results, what differs and every sign-off', async () => {
  await signOff('t1', { decision: 'returned', note: '=1+1' }, P.bob); topic().settings = { ...topic().settings, migrationCompare: { ...compare(), checks: 7 } }; await signOff('t1', { decision: 'accepted' }, P.bob);
  const x = await reportWorkbook('t1', P.ann); assert.equal(x.name, 'Loan'); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(x.file as any); const rows = (name: string) => { const out: any[][] = []; wb.getWorksheet(name)!.eachRow(r => { out.push(Array.from((r.values as any[]).slice(1), v => v ?? '')); }); return out; };
  assert.deepEqual(wb.worksheets.map(w => w.name), ['Summary', 'Elements', 'Skipped', 'By result', 'By rule', 'By reason', 'Differences', 'Sign-off']); const say = Object.fromEntries(rows('Summary').map(([a, b]) => [a, b]));
  assert.deepEqual([say.Product, say.File, say['Imported by'], say['Parts not mapped'], say['Cases not run'], say['Share the same'], say['Sign-off']], ['Loan', 'old.xml', 'ann@x', 2, 1, '57.1%', 'Accepted']);
  assert.deepEqual(rows('By result').slice(1), [['limit', 3, 1, 2], ['decision', 3, 3, 0]]); assert.deepEqual(rows('Differences').slice(1), [["'=B", 'limit', 6, 5], ['C', 'No decision', '', 'no answer']], 'only what differs, and no formula');
  const signed = rows('Sign-off').slice(1); assert.deepEqual(signed.map(r => [r[0], r[1], r[3], r[7]]), [['Accepted', 'bob@x', '', 'Yes'], ['Returned', 'bob@x', "'=1+1", 'No, they changed since']]);
  // with requests beside the old system the differences of those as well
  db('shadowRun').push({ id: 's', topicId: 't1', projectId: 'p1', ignore: [], pairs: [] }); assert.ok(((await reportWorkbook('t1', P.ann)).file).length > 0); topic().settings = {}; await refused(reportWorkbook('t1', P.ann), /was not imported/, 400);
});
test('a product that was not compared yet has its report too', async () => {
  topic().settings = { migration: migration() }; const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await reportWorkbook('t1', P.ann)).file as any); assert.deepEqual(wb.worksheets.map(w => w.name), ['Summary', 'Elements', 'Sign-off']);
});
