// npx tsx --test src/components/review/changes.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canon, changeOf, countWords, flowLines, likeness, linesOf, listedRows, pairLines, productChange, rollbackList, wordDiff, type Row } from './changes';

const label = (p: string) => ({ 'app.age': 'age', dsr: 'DSR', income: 'income' } as Record<string, string>)[p] || p;
const table = (rules: any[], o: any = {}) => ({ hitPolicy: 'FIRST_MATCH', inputs: [{ name: 'dsr' }, { name: 'app.age' }], outputs: [{ name: 'result' }], rules, ...o });
const row = (id: string | undefined, dsr: any, age: any, result: any, o: any = {}) => ({ ...(id && { id }), inputs: [dsr, age], outputs: [result], ...o });
const diff = (type: string, a: any, b: any) => changeOf(type, { definition: a }, { definition: b }, label).rows;
const lines = (rows: Row[]) => rows.filter(r => !r.minor);
const only = (rows: Row[]) => rows.filter(r => r.kind !== 'same');

test('one changed threshold: old and new value in the same row, the rest unchanged', () => {
  const rows = diff('DECISION_TABLE', table([row('a', '> 0.5', '-', 'Decline'), row('b', '-', '< 20', 'Decline'), row('c', '-', '-', 'Approve')]), table([row('a', '> 0.6', '-', 'Decline'), row('b', '-', '< 20', 'Decline'), row('c', '-', '-', 'Approve')]));
  assert.equal(lines(rows).length, 3); assert.equal(countWords(rows), '1 changed');
  const [r] = only(rows); assert.equal(r.no, '1'); assert.match(r.before!, /DSR is more than 0\.5/); assert.match(r.after!, /DSR is more than 0\.6/);
});
test('lines without an id: the same content first, then the same place, also beside a new line', () => {
  const old = table([row(undefined, '> 0.5', '-', 'Decline'), row(undefined, '-', '< 20', 'Refer'), row(undefined, '-', '-', 'Approve')]);
  const now = table([row(undefined, '-', '> 70', 'Refer'), row(undefined, '> 0.6', '-', 'Decline'), row(undefined, '-', '< 20', 'Refer'), row(undefined, '-', '-', 'Approve')]);
  const rows = diff('DECISION_TABLE', old, now); assert.deepEqual(lines(rows).map(r => r.kind), ['new', 'changed', 'same', 'same']);
  assert.match(rows[1].before!, /0\.5/); assert.match(rows[1].after!, /0\.6/); assert.equal(rows[1].oldNo, '1'); assert.equal(rows[1].no, '2');
});
test('a removed line stands where it was; a moved line is not called unchanged, and its neighbours are', () => {
  const [a, b, c, d] = [row('a', '> 0.5', '-', 'x'), row('b', '-', '< 20', 'y'), row('c', '-', '> 70', 'z'), row('d', '-', '-', 'w')];
  assert.deepEqual(lines(diff('DECISION_TABLE', table([a, b, c, d]), table([a, c, d]))).map(r => `${r.kind} ${r.no}`), ['same 1', 'removed 2', 'same 2', 'same 3']);
  const moved = lines(diff('DECISION_TABLE', table([a, b, c, d]), table([c, a, b, d]))); assert.deepEqual(moved.map(r => r.kind), ['moved', 'same', 'same', 'same']); assert.equal(moved[0].oldNo, '3');
});
test('what the sentence does not say is still shown: a note, the hit policy, a column type, a value kept as text', () => {
  const base = table([row('a', '> 0.5', '-', 'x')]);
  const [note] = only(diff('DECISION_TABLE', base, table([row('a', '> 0.5', '-', 'x', { note: 'from policy 12' })]))); assert.equal(note.kind, 'changed'); assert.match(note.after!, /Note: from policy 12/); assert.match(note.before!, /Note: —/);
  const [hit] = only(diff('DECISION_TABLE', base, { ...base, hitPolicy: 'ARRAY' })); assert.equal(hit.where, 'Setting'); assert.equal(hit.before, 'Hit policy: FIRST_MATCH'); assert.equal(hit.after, 'Hit policy: ARRAY');
  const [col] = only(diff('DECISION_TABLE', base, { ...base, inputs: [{ name: 'dsr', type: 'number' }, { name: 'app.age' }] })); assert.equal(col.where, 'Column DSR'); assert.equal(col.after, 'Type: number');
  const [txt] = only(diff('DECISION_TABLE', base, table([row('a', '> 0.5', '-', 'x')], { limit: '5' })).filter(r => r.where === 'Setting')); assert.equal(txt.kind, 'new');
  const [kind] = only(diff('DECISION_TABLE', { ...base, limit: 5 }, { ...base, limit: '5' })); assert.notEqual(kind.before, kind.after);
});
test('columns in another order, "-" against nothing and another key order are not a change', () => {
  const a = table([row('a', '> 0.5', '-', 'x')]); const b = { rules: [{ outputs: ['x'], inputs: [null, '> 0.5'], id: 'a' }], outputs: [{ name: 'result' }], inputs: [{ name: 'app.age' }, { name: 'dsr' }], hitPolicy: 'FIRST_MATCH' };
  assert.deepEqual(only(diff('DECISION_TABLE', a, b)), []);
});
test('a calculation: the formula in words, and the rows of a table line one by one', () => {
  const old = { lines: [{ id: 'l1', name: 'limit', expr: 'income * 5' }, { id: 'l2', name: 'points', expr: '', table: { kind: 'points', base: 0, attrs: [{ word: 'app.age', bins: [{ id: 'b1', when: { hi: 30 }, points: 10 }, { id: 'b2', when: { lo: 30 }, points: 20 }] }] } }] };
  const now = JSON.parse(JSON.stringify(old)); now.lines[0].expr = 'income * 6'; now.lines[1].table.attrs[0].bins[1].points = 25;
  const rows = only(diff('FORMULA', old, now)); assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].no, rows[0].before, rows[0].after], ['1', 'limit = income × 5', 'limit = income × 6']); assert.equal(rows[1].no, '2.2'); assert.match(rows[1].before!, /20 points/); assert.match(rows[1].after!, /25 points/);
});
test('the note of a line reads "Note", under whichever name it is kept', () => {
  const calc = (o: any) => ({ lines: [{ id: 'x', name: 'a', expr: '1', ...o }] }); const got = (a: any, b: any) => only(diff('FORMULA', calc(a), calc(b))).map(r => [r.before, r.after]);
  assert.deepEqual(got({ note: 'p. 4' }, { annotation: 'p. 4' }), []); assert.deepEqual(got({ note: 'p. 4' }, { annotation: 'p. 5' }), [['a = 1 · Note: p. 4', 'a = 1 · Note: p. 5']]); assert.equal(got({ note: { x: 1 } }, { note: { x: 2 } }).length, 1);
  assert.deepEqual(only(diff('DECISION_TABLE', table([row('a', '> 0.5', '-', 'x')]), table([row('a', '> 0.5', '-', 'x', { annotation: 'p. 4' })]))).map(r => r.after!.split(' · ')[1]), ['Note: p. 4']);
});
test('a calculation line keeps its pair by name when one side has no ids', () => {
  const [r] = only(diff('FORMULA', { lines: [{ name: 'a', expr: '1' }, { name: 'b', expr: '2' }] }, { lines: [{ id: 'x', name: 'b', expr: '3' }, { id: 'y', name: 'a', expr: '1' }] })).filter(x => x.kind === 'changed'); assert.equal(r.before, 'b = 2'); assert.equal(r.after, 'b = 3');
});
test('scorecard, lookup, script, tree and agent show what changed, not a count', () => {
  const card = (points: number, cut: number) => ({ attributes: [{ name: 'app.age', bands: [{ match: { lt: 30 }, points: 10 }, { match: { gte: 30 }, points }] }], thresholds: [{ score: cut, decision: 'Approve' }] });
  assert.deepEqual(only(diff('SCORECARD', card(20, 600), card(25, 620))).map(r => [r.before, r.after]), [['age is at least 30: 20 points', 'age is at least 30: 25 points'], ['Score of 600 or more: Approve', 'Score of 620 or more: Approve']]);
  const look = (rows: any[]) => ({ primaryKey: 'id', columns: [], rows }); const l = only(diff('LOOKUP', look([{ id: 'A', rate: 5 }, { id: 'B', rate: 6 }]), look([{ id: 'C', rate: 5 }, { id: 'B', rate: 7 }])));
  assert.deepEqual(l.map(r => [r.kind, r.before, r.after]), [['removed', 'id A: rate = 5', null], ['new', null, 'id C: rate = 5'], ['changed', 'id B: rate = 6', 'id B: rate = 7']]);
  const [s] = only(diff('SCRIPT', { source: 'const a = 1;\nreturn a;' }, { source: 'const a = 2;\nreturn a;' })); assert.equal(s.code, true); assert.deepEqual([s.no, s.before, s.after], ['1', 'const a = 1;', 'const a = 2;']);
  const tree = (v: number) => ({ root: { type: 'if', conditions: [{ field: 'app.age', op: '>=', value: v }], orGroups: [], then: { type: 'then', outputs: { result: 'Approve' } }, else: { type: 'then', outputs: { result: 'Decline' } } } });
  assert.deepEqual(only(diff('DECISION_TREE', tree(20), tree(21))).map(r => [r.before, r.after]), [['If age is at least 20', 'If age is at least 21']]);
  assert.deepEqual(linesOf('DECISION_TREE', { definition: tree(20) }, label).map(x => x.text), ['If age is at least 20', 'Then result = Approve', 'Otherwise result = Decline']);
  assert.deepEqual(only(diff('AI_AGENT', { prompt: 'Be short', model: 'a' }, { prompt: 'Be short', model: 'b' })).map(r => [r.where, r.after]), [['Setting', 'Model: b']]);
  assert.deepEqual(only(diff('MODEL_CALL', { modelId: 'm1' }, { modelId: 'm2' })).map(r => [r.before, r.after]), [['Model id: m1', 'Model id: m2']]);
});
test('a flow: a changed setting of a step and a changed order show, a moved box does not', () => {
  const g = (x: number, url: string, to: string) => ({ nodes: [{ id: 'a', type: 'input', position: { x, y: 0 }, data: { label: 'Start' } }, { id: 'b', type: 'http', position: { x: 0, y: 0 }, data: { label: 'Bureau', url } }, { id: 'c', type: 'output', data: { label: 'End' } }], edges: [{ id: 'e', source: 'a', target: to }] });
  const go = (a: any, b: any) => only(changeOf('FLOW', { graph: a }, { graph: b }, label).rows);
  assert.deepEqual(go(g(0, '/v1', 'b'), g(90, '/v1', 'b')), []);
  assert.deepEqual(go(g(0, '/v1', 'b'), g(0, '/v2', 'b')).map(r => [r.where, r.before, r.after]), [['Bureau', 'Url: /v1', 'Url: /v2']]);
  assert.deepEqual(go(g(0, '/v1', 'b'), g(0, '/v1', 'c')).map(r => r.kind).sort(), ['new', 'removed']);
  assert.equal(flowLines(g(0, '/v1', 'b')).some(x => x.text === 'Start goes to Bureau'), true);
});
test('never live, not known and compared are three different answers', () => {
  const now = { definition: table([row('a', '> 0.5', '-', 'x')]) };
  assert.equal(changeOf('DECISION_TABLE', null, now, label).state, 'first'); assert.equal(changeOf('DECISION_TABLE', undefined, now, label).state, 'unknown'); assert.equal(changeOf('DECISION_TABLE', now, now, label).state, 'compared');
  assert.equal(only(changeOf('DECISION_TABLE', { ...now, ruleVariables: { cap: 1 } }, { ...now, ruleVariables: { cap: 2 } }, label).rows)[0].after, 'Cap: 2');
  // a side that does not hold the variables does not make them look removed
  assert.deepEqual(only(changeOf('DECISION_TABLE', now, { ...now, ruleVariables: { cap: 2 } }, label).rows), []);
});
test('two settings with the same value are not taken for each other', () => {
  assert.deepEqual(diff('MODEL_CALL', { a: 5 }, { b: 5 }).map(r => r.kind).sort(), ['new', 'removed']);
});
test('releases, roll backs and live settings read in the same table', () => {
  const rows = listedRows([{ object: 'rule', name: 'Limit', line: 7, label: 'cap', change: 'changed', from: { expr: 'income * 5' }, to: { expr: 'income * 6' } }, { object: 'setting', name: 'max DSR', change: 'added' },
    { settingId: 's', name: 'max DSR', product: 'Gold', from: 0.5, to: 0.6 }, { kind: 'rules', key: 'limit', change: 'changed', fields: ['definition'] }, { kind: 'flows', key: 'old', change: 'removed' }], label);
  assert.deepEqual(rows.map(r => [r.where, r.before, r.after]), [['Rule Limit, line 7', 'cap: income × 5', 'cap: income × 6'], ['Setting max DSR', null, 'Setting max DSR'], ['max DSR · Gold', '0.5', '0.6'], ['Rule limit', '—', 'Rule limit: definition changed'], ['Flow old', 'Flow old', null]]);
});
test('only the words that differ are marked, and the text stays whole', () => {
  const [a, b] = wordDiff('If DSR is more than 0.5 then Decline', 'If DSR is more than 0.65 then Decline');
  assert.deepEqual([a.filter(x => x.diff).map(x => x.text), b.filter(x => x.diff).map(x => x.text)], [['0.5'], ['0.65']]); assert.equal(a.map(x => x.text).join(''), 'If DSR is more than 0.5 then Decline');
});
test('words of any script are whole words: Thai, accents, numbers with their signs', () => {
  const diffs = (a: string, b: string) => wordDiff(a, b).map(s => s.filter(x => x.diff).map(x => x.text));
  assert.deepEqual(diffs('ราคา บาท 1,500', 'ราคา ดอลลาร 1,600'), [['บาท 1,500'], ['ดอลลาร 1,600']]); assert.deepEqual(diffs('Café 5%', 'Cafe 6%'), [['Café 5%'], ['Cafe 6%']]); assert.deepEqual(diffs('x 😀 y', 'x 😃 y'), [['😀'], ['😃']]);
  assert.equal(likeness('ราคา บาท', 'ราคา ดอลลาร'), 0.5); assert.equal(likeness('Café 5%', 'CAFÉ 5%'), 1); assert.equal(likeness('+', '-'), 0);
});
test('five thousand lines pair in a moment, and nothing is lost', () => {
  const rules = Array.from({ length: 5000 }, (_, i) => row(`r${i}`, `> ${i}`, '-', 'x')); const now = rules.map((r, i) => (i % 125 ? r : { ...r, outputs: ['y'] })).filter((_, i) => i !== 77);
  const t = process.cpuUsage(); const rows = diff('DECISION_TABLE', table(rules), table(now)); assert.ok(process.cpuUsage(t).user < 3e6, 'three seconds of work, however busy the computer is');
  assert.equal(lines(rows).length, 5000); assert.equal(countWords(rows), '40 changed · 1 removed'); assert.equal(canon(pairLines([], []).length), '0');
});
test('a product: the sentences of the server, and the values of a list it only counts', () => {
  const view = (rows: any[], aggregate: any) => ({ lists: [{ id: 'l', name: 'Branches', rows, groups: {}, columns: [] }, { id: 'same', name: 'Same', values: 3 }], words: [{ term: 'debt', aggregate }] });
  const p = productChange({ product: 'Gold', version: 3, changes: ['Step Pricing added: Rate', 'List Branches: 1 value added, 1 value changed'], approved: view([{ code: 'A', label: 'North' }, { code: 'B', label: 'South' }], { op: 'sum' }), working: view([{ code: 'A', label: 'North' }, { code: 'B', label: 'East' }, { code: 'C', label: 'West' }], { op: 'max' }) })!;
  assert.deepEqual(p.sentences, ['Step Pricing added: Rate', 'List Branches: 1 value added, 1 value changed']); assert.deepEqual(p.details.map(d => d.title), ['List Branches', 'How debt is worked out']);
  assert.deepEqual(p.details[0].change.rows.map(r => [r.where, r.kind, r.before, r.after]), [['A', 'same', 'Label: North', 'Label: North'], ['B', 'changed', 'Label: South', 'Label: East'], ['C', 'new', null, 'Label: West']]);
  assert.deepEqual(productChange({ changes: ['Product name: Gold → Platinum'], approved: null, working: null }), { sentences: ['Product name: Gold → Platinum'], details: [] });
  assert.equal(productChange({}), null); assert.equal(productChange(null), null); assert.equal(productChange({ changes: [{ kind: 'rules' }] }), null);
});
test('a roll back: versions of rules and flows, values of settings per product', () => {
  const list = rollbackList({ from: { name: 'R2' }, to: { name: 'R1' }, rules: { added: [{ key: 'n', name: 'New' }], removed: [{ key: 'o', name: 'Old' }], changed: [{ key: 'l', name: 'Limits', from: 4, to: 3 }] }, flows: { added: [], removed: [], changed: [{ key: 'f', name: 'Main', from: null, to: 2 }] }, settings: { added: [], removed: [], changed: [{ key: 's', name: 'Max DSR', values: [{ product: 'Gold', from: 0.5, to: null }] }] } })!;
  assert.deepEqual(listedRows(list, label).map(r => [r.where, r.kind, r.before, r.after]), [['Rule Limits', 'changed', 'Version 4', 'Version 3'], ['Rule New', 'new', null, 'Rule New'], ['Rule Old', 'removed', 'Rule Old', null], ['Flow Main', 'changed', 'Another version', 'Version 2'], ['Setting Max DSR', 'changed', 'Gold: 0.5', 'Gold: —']]);
  assert.equal(rollbackList(undefined), null); assert.equal(rollbackList([]), null); assert.equal(rollbackList({ x: 1 }), null);
});
