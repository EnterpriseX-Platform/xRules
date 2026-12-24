// npx tsx --test src/components/rule/longTable.test.ts
// A long table in the Studio: overlap checks that say the same as comparing every pair, and saves that send only what changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putLines } from '../../../../xrules-backend/src/services/line-save';
import { lineSave, sameValue } from './lineSave';
import { lineChanges, lineFindings, newId, setCell, withIds, type Line, type TableDef } from './tableDef';
import { linesFromSheet } from './tableSheet';

const say = (d: TableDef) => lineFindings(d, x => x, (_, n) => String(n));
const table = (hitPolicy: string, rows: any[][]): TableDef => ({ hitPolicy, inputs: rows[0].map((_, i) => ({ name: `c${i}` })), outputs: [{ name: 'out' }], rules: rows.map((inputs, i) => ({ id: `r${i}`, inputs, outputs: [i] })) });

/** The checks as they are said, pair by pair: a line on its own with one other is a table of two. */
function pairs(hitPolicy: string, rows: any[][]): string[] {
  const out: string[] = [];
  for (let j = 1; j < rows.length; j++) for (let i = 0; i < j; i++) {
    const f = say(table(hitPolicy, [rows[i], rows[j]])).find(x => x.kind === 'unused' || x.kind === 'overlap'); if (!f) continue;
    out.push(`${f.kind} ${i + 1}-${j + 1}`); if (hitPolicy === 'FIRST') break;
  }
  return out.sort();
}
const CELLS = ['-', '= A', 'IN A, B', 'IN B, C, D', '!= A', '!IN A, B', '= 5', 'IN 5, 7', 'BTW 1 AND 10', '> 5', '>= 5', '< 20', 'BTW 5 AND 5', 'BTW 9 AND 2', 'null', '!null', 'C TXT x', '= 1,000', '1000', 'IN 05, 6'];

test('looked up by value, the checks say what comparing every pair says', () => {
  // a fixed run of numbers: the same tables every time
  let seed = 7; const next = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  for (const policy of ['FIRST', 'UNIQUE']) for (let k = 0; k < 60; k++) {
    const rows = Array.from({ length: 12 }, () => [CELLS[next(CELLS.length)], CELLS[next(CELLS.length)]]);
    const got = say(table(policy, rows)).filter(f => f.kind === 'unused' || f.kind === 'overlap').map(f => `${f.kind} ${f.rows.join('-')}`).sort();
    // the same conditions on two lines are told whatever the policy, against the first of them only
    const twice = (x: string) => { const [i, j] = x.split(' ')[1].split('-').map(Number); return JSON.stringify(rows[i - 1]) === JSON.stringify(rows[j - 1]); };
    const want = pairs(policy, rows); const extra = got.filter(x => !want.includes(x) && !twice(x)), missing = want.filter(x => !got.includes(x));
    assert.deepEqual({ extra, missing }, { extra: [], missing: [] }, `${policy} ${JSON.stringify(rows)}`);
  }
});

const long = (n: number) => table('FIRST_MATCH', Array.from({ length: n }, (_, i) => [`= B${Math.floor(i / 20)}`, `IN P${i % 4}, Q${i % 4}`, `BTW RO ${300 + (i % 5) * 100} AND ${400 + (i % 5) * 100}`, `<= ${1000 + i}`]));

test('20,000 lines are checked and compared with the live version in about a second', () => {
  const d = long(20_000); d.rules![19_999] = { ...d.rules![0], id: 'copy' };
  for (const policy of ['FIRST_MATCH', 'UNIQUE']) {
    const t = performance.now(); const f = say({ ...d, hitPolicy: policy }); const ms = performance.now() - t; console.log(`# ${policy}: ${ms.toFixed(0)} ms`);
    assert.ok(f.some(x => x.kind === 'overlap' && x.rows.join() === '1,20000')); assert.ok(ms < 5000, `${ms.toFixed(0)} ms`);
  }
  const t = performance.now(); const c = lineChanges({ ...d, rules: d.rules!.map(({ id, ...r }) => r) }, d); assert.equal(c.of.size, 0); assert.equal(c.removed, 0); assert.ok(performance.now() - t < 5000);
});
test('ranges alone cannot be looked up: the check stops in time and says from which line', () => {
  const d = table('FIRST_MATCH', Array.from({ length: 12_000 }, (_, i) => [`BTW ${i} AND ${i + 0.5}`])); const f = say(d);
  const stopped = f.find(x => x.kind === 'unchecked'); assert.ok(stopped); assert.match(stopped!.text, /lines from [\d,]+ on are not checked/);
});

const d = long(400);
const through = (was: TableDef, now: TableDef) => { const s = lineSave(was, now); assert.ok(s, 'sent as lines'); assert.deepEqual(putLines(was, JSON.parse(JSON.stringify(s))), now); return s!; };
test('an edit sends the lines it changed, and the server ends with the same table', () => {
  const edit = (ri: number, p: Partial<Line>) => d.rules!.map((r, i) => (i === ri ? { ...r, ...p } : r));
  const one = through(d, { ...d, rules: edit(7, { outputs: [99] }) }); assert.equal(one.put.length, 1); assert.equal(one.remove.length, 0);
  const n = (id: string): Line => ({ id, inputs: ['= X', '-', '-', '-'], outputs: [1] }); const r = d.rules!;
  through(d, { ...d, rules: [n('top'), n('top2'), ...r.slice(0, 5), n('m1'), n('m2'), n('m3'), ...r.slice(6), n('end')] });
  through(d, { ...d, rules: r.slice(10) }); through(d, { ...d, hitPolicy: 'STANDARD', note: 'kept' }); through(d, { ...d, rules: [...r, ...Array.from({ length: 150 }, (_, i) => n(`new${i}`))] });
});
test('what lines alone cannot say is sent whole, and lines made from another table are refused', () => {
  const r = d.rules!; assert.equal(lineSave(long(50), long(51)), null); assert.equal(lineSave(d, { ...d, rules: [r[1], r[0], ...r.slice(2)] }), null); assert.equal(lineSave({ ...d, rules: r.map(({ id, ...x }) => x) }, d), null);
  assert.equal(lineSave(d, { ...d, rules: r.map(x => ({ ...x, outputs: [0.5] })) }), null);
  const s = lineSave(d, { ...d, rules: r.map((x, i) => (i === 3 ? { ...x, outputs: ['new'] } : x)) });
  const refused = (held: any) => assert.throws(() => putLines(held, s), (e: any) => e.code === 'LINES_CHANGED' && e.statusCode === 409);
  refused({ ...d, inputs: [...d.inputs!].reverse() }); refused({ ...d, rules: r.map((x, i) => (i === 3 ? { ...x, id: 'other' } : x)) }); refused(null);
  // the line itself was changed or removed by somebody else
  refused({ ...d, rules: r.map((x, i) => (i === 3 ? { ...x, outputs: ['theirs'] } : x)) }); refused({ ...d, rules: r.filter((_, i) => i !== 3) });
  // a line they removed or added, and what they chose for the table, stay
  const less = putLines({ ...d, hitPolicy: 'STANDARD', rules: [...r.slice(1), { id: 'more', inputs: [], outputs: [1] }] }, s); assert.equal(less.rules.length, 400); assert.equal(less.rules[399].id, 'more'); assert.deepEqual(less.rules[2].outputs, ['new']); assert.equal(less.hitPolicy, 'STANDARD');
  // a line they changed is not removed unseen; one that is there already as sent (the answer got lost) is no clash
  const gone = lineSave(d, { ...d, rules: r.filter((_, i) => i !== 9) }); assert.equal(putLines(d, gone).rules.length, 399); assert.equal(putLines(putLines(d, gone), gone).rules.length, 399);
  assert.throws(() => putLines({ ...d, rules: r.map((x, i) => (i === 9 ? { ...x, outputs: ['theirs'] } : x)) }, gone), (e: any) => e.code === 'LINES_CHANGED');
  const again = lineSave(d, { ...d, rules: [...r.map((x, i) => (i === 3 ? { ...x, outputs: ['new'] } : x)), { id: 'n1', inputs: [], outputs: [1] }, { id: 'n2', inputs: [], outputs: [2] }] }); assert.deepEqual(putLines(putLines(d, again), again), putLines(d, again));
  // one setting each: both stay; the same one: refused; one that was open and is chosen by now: theirs
  const note = lineSave(d, { ...d, note: 'mine' } as any); const two = putLines({ ...d, hitPolicy: 'STANDARD' }, note); assert.deepEqual([two.hitPolicy, two.note], ['STANDARD', 'mine']);
  const wins = lineSave(d, { ...d, hitPolicy: 'UNIQUE' }); assert.throws(() => putLines({ ...d, hitPolicy: 'STANDARD' }, wins), (e: any) => e.code === 'LINES_CHANGED'); assert.equal(putLines(d, wins).hitPolicy, 'UNIQUE');
  const { hitPolicy: _h, ...open } = d; assert.equal(putLines({ ...open, hitPolicy: 'STANDARD' }, lineSave(open, { ...open, hitPolicy: 'FIRST' })).hitPolicy, 'STANDARD');
  // somebody else's change to another line stays
  const theirs = { ...d, rules: r.map((x, i) => (i === 9 ? { ...x, outputs: ['theirs'] } : x)) }; const both = putLines(theirs, s); assert.deepEqual([both.rules[3].outputs, both.rules[9].outputs], [['new'], ['theirs']]);
  for (const bad of [{}, { from: {}, rest: [] }, { ...s, put: [{ line: { inputs: [] } }] }]) assert.throws(() => putLines(d, bad), /does not say which lines/);
});

test('lines imported together each have an id of their own, so an edit of one sends one', () => {
  assert.equal(new Set(Array.from({ length: 50_000 }, () => newId())).size, 50_000);
  const sheet = [['c0', 'out'], ...Array.from({ length: 20_000 }, (_, i) => [`B${i}`, i])];
  const d = linesFromSheet({ hitPolicy: 'FIRST', inputs: [{ name: 'c0' }], outputs: [{ name: 'out', type: 'number' }], rules: [] }, sheet, 'add', { label: x => x, terms: [] }).def!;
  const save = lineSave(d, setCell(d, 7, 'outputs', 0, 777))!; assert.equal(save.put.length, 1); assert.deepEqual(save.put[0].line.outputs, [777]);
  // a table saved with ids that repeat: the first line keeps its id, the others get their own
  const twice = withIds({ inputs: [], rules: [{ id: 'a', inputs: ['1'] }, { id: 'a', inputs: ['2'] }, { id: 'b' }] }); const ids = twice.rules!.map(r => r.id);
  assert.equal(ids[0], 'a'); assert.equal(ids[2], 'b'); assert.equal(new Set(ids).size, 3); assert.deepEqual(twice.rules![1].inputs, ['2']); assert.equal(withIds(twice), twice);
});

test('a table read back is the same one, whatever the order its parts are kept in', () => {
  assert.ok(sameValue({ a: 1, b: [{ c: 2, d: undefined }] }, { b: [{ c: 2 }], a: 1 })); assert.ok(sameValue({ a: null }, { a: null }));
  assert.ok(!sameValue({ rules: [{ outputs: [3] }] }, { rules: [{ outputs: [4] }] })); assert.ok(!sameValue([1, 2], [1])); assert.ok(!sameValue({ a: 1 }, { a: 1, b: 2 })); assert.ok(!sameValue({ 0: 1 }, [1]));
});
