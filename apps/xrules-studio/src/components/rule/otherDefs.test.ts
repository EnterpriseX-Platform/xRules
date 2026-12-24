// Scorecard, tree and lookup: what an edit saves. npx tsx --test src/components/rule/otherDefs.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readValue, valueText, setAt, without, putBack, isNumText, threeDigits } from './plainValue';
import { bandCodes, matchText, mostPoints, readMatch, scoreOf } from './scorecardDef';
import * as T from './treeDef';
import * as L from './lookupDef';

test('a value shown and read again is the same value', () => {
  for (const v of ['001', '5', 5, 0, -1.5, true, 'true', null, 'null', 'Gold', '{a', { a: 1 }, '1,000', '007.5', '', ['a']]) assert.deepEqual(readValue(valueText(v)), v, JSON.stringify(v));
  assert.equal(readValue('001'), '001'); assert.equal(readValue('1,500'), 1500); assert.equal(valueText('001'), '001'); assert.equal(valueText('5'), '"5"');
});
test('a list edit leaves the other items and what an item holds', () => {
  const xs = [{ a: 1, id: 'x' }, { a: 2, id: 'y' }]; assert.deepEqual(setAt(xs, 1, { a: 3 }), [{ a: 1, id: 'x' }, { a: 3, id: 'y' }]); assert.deepEqual(putBack(without(xs, 0), 0, xs[0]), xs);
});
test('a band shown and read again is the same band', () => {
  for (const m of [{ eq: 'A' }, { eq: '001' }, { eq: '5' }, { eq: 5 }, { eq: true }, { eq: '' }, { eq: 'a, b' }, { eq: '> 3' }, { eq: '1 to 2' }, { lt: 5 }, { lte: -1.5 }, { gt: 0 }, { gte: 10000 }, { btw: [1, 2.5] }, { btw: [-5, 0] }, { in: ['A', 'B'] }, { in: ['001', '5', 5] }, { in: ['a, b', 'c'] }, { in: [1, 200] }])
    assert.deepEqual(readMatch(matchText(m)), m, JSON.stringify(m));
  assert.equal(readMatch('< abc'), null); assert.equal(readMatch('>='), null); assert.deepEqual(readMatch('≥ 15,000'), { gte: 15000 }); assert.equal(matchText({ btw: [20, 30] }), '20 to 30');
});
test('a band typed against what is stored', () => {
  const rows: [string, any][] = [['15,000', { eq: 15000 }], ['100,200', { eq: 100200 }], ['100, 200', { in: [100, 200] }], ['1,000, 2,000', { in: [1000, 2000] }], ['001,002', { in: ['001', '002'] }], ['A, B', { in: ['A', 'B'] }], ['1,000 to 2,000', { btw: [1000, 2000] }],
    ['30 to 20', null], ['< 1,5', null], ['1,5 to 3', null], ['> 2024-01-01', null], ['2024-01-01 to 2024-06-30', null], ['2024-01-01', { eq: '2024-01-01' }], ['back to school', { eq: 'back to school' }]];
  rows.forEach(([text, m]) => assert.deepEqual(readMatch(text), m, text));
  // the attribute already has codes of three digits
  assert.deepEqual(readMatch('100,200', true), { in: [100, 200] }); assert.deepEqual(readMatch('15,000', true), { eq: 15000 }); assert.deepEqual(readMatch('100,000', true), { eq: 100000 }); assert.equal(threeDigits('100,000'), null);
  assert.equal(bandCodes([{ match: { eq: 100 } }, { match: { eq: 5 } }], 1), true); assert.equal(bandCodes([{ match: { eq: 100 } }, { match: { gte: 500 } }], 0), false); assert.equal(bandCodes([{ match: { in: ['001', '002'] } }], -1), true);
  for (const t of ['5', '-1,500.25', '.5', '0']) assert.equal(isNumText(t), true, t); for (const t of ['', '1,5', '5%', '1.2.3', '-']) assert.equal(isNumText(t), false, t);
});
test('a tree compares numbers without their commas; a list keeps its values', () => {
  assert.equal(T.condValue('>=', '15,000'), '15000'); assert.equal(T.condValue('=', 'Gold'), 'Gold'); assert.equal(T.condValue('IN', '100,200'), '100,200'); assert.equal(T.condValue('IN', '1,000, 2,000'), '1000, 2000'); assert.equal(T.needsNumber('BTW RO'), true); assert.equal(T.needsNumber('!='), false);
});
test('the score is worked out as the server does it', () => {
  const def = { attributes: [{ name: 'age', bands: [{ match: { lt: 25 }, points: 10 }, { match: { gte: 25 }, points: 40 }] }, { name: 'code', bands: [{ match: { eq: '1' }, points: 5 }] }], thresholds: [{ score: 0, decision: 'Reject' }, { score: 40, decision: 'Approve' }] };
  const v: any = { age: 30, code: 1 }; assert.deepEqual(scoreOf(def, k => v[k]), { score: 40, bands: [1, null], threshold: 1, decision: 'Approve' }); assert.equal(mostPoints(def), 45);
  assert.deepEqual(scoreOf({}, () => 1), { score: 0, bands: [], threshold: null, decision: null });
});

const leaf = (x: any): T.TreeNode => ({ type: 'then', outputs: { result: x } });
const tree = (): T.TreeNode => ({ type: 'if', id: 'q1', conditions: [{ field: 'age', op: 'BTW', value: 20, value2: 30 }], orGroups: [[{ field: 'vip', op: '=', value: 'Y' }]], then: { type: 'if', conditions: [{ field: 'income', op: '>=', value: '5000' }], then: leaf('A'), else: null }, else: { type: 'else', outputs: { result: 'B', code: '001' } } });
test('an edit deep in a tree changes that place only', () => {
  const t = tree(); const n = T.setNode(t, ['then', 'then'], leaf('Z')); assert.deepEqual(n, { ...tree(), then: { ...tree().then!, then: leaf('Z') } }); assert.deepEqual(t, tree());
  const cut = T.setNode(t, ['then'], null); assert.equal(T.nodeAt(cut, ['then']), null); assert.deepEqual(T.putNode(cut, ['then'], tree().then!), tree()); assert.equal(T.putNode(T.setNode(t, ['then'], leaf('L')), ['then', 'else'], leaf('M')), null);
  assert.equal(T.setNode(t, [], null).type, 'if');
});
test('a tree reads as rows, with closed branches left out', () => {
  assert.deepEqual(T.treeRows(tree()).map(r => [r.key, r.depth, r.node?.type ?? null]), [['-', 0, 'if'], ['y', 1, 'if'], ['yy', 2, 'then'], ['yn', 2, null], ['n', 1, 'else']]);
  assert.deepEqual(T.treeRows(tree(), new Set(['y'])).map(r => r.key), ['-', 'y', 'n']);
  assert.equal(T.nodeWords(tree(), x => x), '(age is between 20 and 30) or (vip is Y)'); assert.equal(T.nodeWords(tree().else!, x => x), 'result = B, code = 001'); assert.deepEqual(T.answerNames(tree()), ['result', 'code']);
});
test('the path of a case is the one the server takes', () => {
  const go = (v: any) => Array.from(T.pathOf(tree(), k => v[k])); assert.deepEqual(go({ age: '25', income: 6000 }), ['-', 'y', 'yy']); assert.deepEqual(go({ age: 50, vip: 'Y', income: 1 }), ['-', 'y', 'yn']); assert.deepEqual(go({ age: 50 }), ['-', 'n']);
  assert.deepEqual(Array.from(T.pathOf({ type: 'if', conditions: [{ field: 'a', op: '??' }] }, () => 1)), ['-']); assert.equal(T.pathOf(null, () => 1).size, 0);
});

const look = (): L.LookupDef => ({ primaryKey: 'code', note: 'kept', columns: [{ name: 'code', type: 'string', id: 'c1' }, { name: 'rate', type: 'string' }], rows: [{ code: '001', rate: 5 }, { code: '002', rate: 7, extra: 1 }] });
test('lookup edits keep everything else the rule held', () => {
  const d = look(); assert.deepEqual(L.setValue(d, 1, 'rate', 8), { ...look(), rows: [look().rows![0], { code: '002', rate: 8, extra: 1 }] });
  assert.deepEqual(L.restoreRow(L.removeRow(d, 0), 0, d.rows![0]), look()); const r = L.removeColumn(d, 'rate')!; assert.deepEqual(r.def.rows![1], { code: '002', extra: 1 }); assert.equal(r.def.note, 'kept');
  assert.deepEqual(L.restoreColumn(r.def, r.gone).rows![1].rate, 7); assert.equal(L.removeColumn(d, 'code'), null);
});
test('a renamed column takes its values and the key with it, and never writes over another', () => {
  const n = L.renameColumn(look(), 'code', 'branch')!; assert.equal(n.primaryKey, 'branch'); assert.deepEqual(n.rows![0], { branch: '001', rate: 5 }); assert.deepEqual(n.columns![0], { name: 'branch', type: 'string', id: 'c1' });
  assert.equal(L.renameColumn(look(), 'code', 'rate'), null); assert.equal(L.renameColumn(look(), 'code', ' '), null);
});
test('a number edited stays a number, a code stays text', () => {
  const d = look(); assert.equal(L.holds(d, 'rate'), 'number'); assert.equal(L.holds(d, 'code'), 'string'); assert.equal(L.readCell('number', '1,200'), 1200); assert.equal(L.readCell('number', 'x'), undefined); assert.equal(L.readCell('string', '003'), '003');
  assert.deepEqual(L.typeColumn(d, 'rate', 'string').rows![0], { code: '001', rate: '5' }); assert.equal(L.typeColumn(L.typeColumn(d, 'rate', 'string'), 'rate', 'number').rows![0].rate, 5);
});
test('a found row keeps its place in the whole list', () => { assert.deepEqual(L.findRows(look().rows!, '002'), [1]); assert.deepEqual(L.findRows(look().rows!, ''), [0, 1]); });
test('a key is looked up as the server does, and says how it must be sent', () => {
  const d: L.LookupDef = { primaryKey: 'k', columns: [{ name: 'k' }], rows: [{ k: 5 }, { k: '6' }, { k: '6' }] }; assert.deepEqual(L.tryKey(d, '5'), { row: 0, as: 'number' }); assert.deepEqual(L.tryKey(d, '6'), { row: 1, as: 'text' }); assert.equal(L.tryKey(d, '7'), null); assert.deepEqual(L.repeatedKeys(d), [2]);
});
test('an import keeps codes as text and the key, and shows what it changes', () => {
  const n = L.fromSheet(look(), [['rate', 'code', 'name'], ['5', '001', 'x, y'], ['9', '003', 'z']]); assert.equal(n.primaryKey, 'code'); assert.equal(n.note, 'kept'); assert.deepEqual(n.rows![0], { rate: 5, code: '001', name: 'x, y' }); assert.equal(n.columns![1].id, 'c1');
  assert.deepEqual(L.importDiff(look(), n), { added: ['003'], changed: ['001'], removed: ['002'], same: 0 }); assert.equal(L.importDiff(look(), look()).same, 2);
  assert.throws(() => L.fromSheet(look(), [['a']]), /no rows/); assert.throws(() => L.fromSheet(look(), [['a', 'a'], [1, 2]]), /twice/); assert.throws(() => L.fromJson(look(), '{'), /valid JSON/); assert.throws(() => L.fromJson(look(), '[]'), /no rows/);
  const j = L.fromJson(look(), '[{"x":1},{"x":2,"y":"b"}]'); assert.equal(j.primaryKey, 'x'); assert.deepEqual(j.columns!.map(c => c.name), ['x', 'y']);
});

test('a large tree is shown a few levels deep and opens one question at a time', () => {
  const grow = (d: number): any => (d ? { type: 'if', conditions: [{ field: 'x', op: '>', value: d }], then: grow(d - 1), else: grow(d - 1) } : { type: 'then', outputs: { a: 1 } });
  assert.equal(T.closedAtFirst(grow(5)).size, 0); assert.equal(T.closedAtFirst(null).size, 0);
  const big = grow(11), closed = T.closedAtFirst(big), rows = T.treeRows(big, closed); assert.ok(rows.length > 50 && rows.length <= T.TREE_ROWS, `${rows.length} rows`);
  const at = rows.find(r => closed.has(r.key))!; const next = new Set(closed); next.delete(at.key); assert.equal(T.treeRows(big, next).length, rows.length + 2);
  // a long ladder of questions has two rows on each level
  let ladder: any = { type: 'then', outputs: {} }; for (let i = 0; i < 400; i++) ladder = { type: 'if', conditions: [], then: { type: 'then', outputs: {} }, else: ladder };
  assert.ok(T.treeRows(ladder, T.closedAtFirst(ladder)).length <= T.TREE_ROWS);
});
