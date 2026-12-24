// npx tsx --test src/__tests__/case-changes.test.ts
// Why a test case fails, as a person is told it: the runs keep what they ran on, the parts have their names of now, who changed them comes
// from the audit trail, and nobody reads there what they may not open.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { whyFails } from '../platform/case-changes.js';
import { partKey, partOf, type Parts } from '../platform/case-parts.js';
import { makeCases } from '../platform/decision-sets.js';
import { markOf, ranOn } from '../platform/ran-on.js';
import * as testing from '../platform/testing.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
{ const make = (prisma.auditLog as any).create; Object.assign(prisma.auditLog as any, { create: (a: any) => make({ ...a, data: { createdAt: new Date(), ...a.data } }) }); }   // the time of an entry is the one of now, as in the database
beforeEach(reset);
const at = () => ({ createdAt: new Date(), updatedAt: new Date() }); const get = (t: string, id: string) => db(t).find(r => r.id === id); const c1 = () => get('testCase', 'c1');
const rule = (id: string, type: string, definition: any, o: any = {}) => db('rule').push({ id, slug: id, alias: null, projectId: 'p1', topicId: 't1', name: `Rule ${id}`, type, status: 'DRAFT', reviewState: 'NONE', version: 1, definition, ruleVariables: null, inputSchema: null, outputSchema: null, tags: [], createdById: 'ann', deletedAt: null, ...at(), ...o });
const line = (min: number) => ({ lines: [{ name: 'Approved', expr: `Score >= ${min}` }] }); const eq = (path: string, value: any) => [{ kind: 'equals', path, value }];
/** A product with one step, and one case of it. */
function product(type = 'FORMULA', definition: any = line(600), expectations: any[] = eq('Approved', true), input: any = { Score: 700 }) {
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan product', shape: 'steps', stages: [{ id: 's', name: 'Decide', items: ['r1'] }], settings: {}, deletedAt: null, product: 'Loan', tags: [], ...at() }); rule('r1', type, definition);
  db('testCase').push({ id: 'c1', projectId: 'p1', targetType: 'topic', targetId: 't1', ruleId: null, name: 'good', input, expectations, lastStatus: 'PENDING', lastResult: null, lastPass: null, suiteIds: [], deletedAt: null, ...at() });
}
const run = async (pass: boolean) => { const r = await testing.runCase('c1'); assert.equal(r.pass, pass, JSON.stringify(r)); };
/** An entry of the change history. */
const log = (by: string, action: string, resourceId: string, details: any = {}, when = new Date()) => { const id = `a${db('auditLog').length + 1}`; db('auditLog').push({ id, action, resource: action.split('.')[0], resourceId, details: { projectId: 'p1', ...details }, userId: by, workspaceId: 'ws1', createdAt: when }); return id; };
/** The runs of this test as those of a released program: a build of a developer is never certain. */
const released = () => { for (const x of [c1().lastPass, c1().lastResult]) x.app = '1.0.0'; };
const said = async (user: any, id = 'c1') => { const { cause } = await whyFails(id, user); return cause && { certain: cause.certain, items: cause.items.map(x => [x.kind, x.name ?? null, x.how]), who: cause.items.map(x => x.change && [x.change.by, x.change.action, x.change.item, x.change.more]) }; };

// ---------------------------------------------------------------- what the runs keep
test('a rule edited since the case passed: certain, with who changed it last, when, and the entry of the history', async () => {
  const ann = person('ann'); person('bob', 'ADMIN'); product(); log('bob', 'rule.update', 'r1', { fields: ['definition'] }, new Date(Date.now() - 60_000)); await run(true); const since = c1().lastPass.at; assert.deepEqual(await whyFails('c1', ann), { cause: null }, 'it passes');
  get('rule', 'r1').definition = line(800); log('bob', 'rule.update', 'r1', { fields: ['definition'] }); const entry = log('ann', 'rule.update', 'r1', { fields: ['definition', 'version'] }, new Date(Date.now() + 1)); log('bob', 'rule.update', 'r1', { fields: ['name'] }, new Date(Date.now() + 2)); await new Promise(r => setTimeout(r, 5));
  await run(false); released(); const { cause } = await whyFails('c1', ann); assert.equal(c1().lastPass.at, since, 'a failed run leaves the last pass'); assert.deepEqual([cause!.since, cause!.certain, cause!.more, cause!.items.length], [since, true, 0, 1]);
  const { change, ...item } = cause!.items[0]; assert.deepEqual(item, { kind: 'rule', how: 'changed', name: 'Rule r1' }); assert.deepEqual([change!.action, change!.by, change!.projectId, change!.item, change!.entry, change!.more], ['rule.update', 'ann@x', 'p1', 'r1', entry, 1], 'the edit before the pass and the new name are no reason');
  // the program of a developer: the same cause, but likely
  c1().lastPass.app = c1().lastResult.app = '1.0.0-dev'; assert.equal((await said(ann))!.certain, false);
  // it passes again, and nothing is said
  get('rule', 'r1').definition = line(500); await run(true); assert.deepEqual(await whyFails('c1', ann), { cause: null }); assert.notEqual(c1().lastPass.at, since);
});

test('a list, a called rule and a setting each say their own name', async () => {
  const ann = person('ann'); person('bob', 'ADMIN'); const table = (cell: string, name: string, type: string) => ({ hitPolicy: 'FIRST', inputs: [{ name, type }], outputs: [{ name: 'decision', type: 'string' }], rules: [{ inputs: [cell], outputs: ['Approve'] }, { inputs: ['-'], outputs: ['Decline'] }] });
  product('DECISION_TABLE', table('GROUP:Good', 'area', 'string'), eq('decision', 'Approve'), { area: 'A' }); db('valueSet').push({ id: 'v1', projectId: 'p1', name: 'Areas', columns: [], rows: [{ code: 'A' }, { code: 'B' }], groups: { Good: ['A'] }, deletedAt: null, ...at() });
  db('vocabularyTerm').push({ id: 'w1', projectId: 'p1', term: 'area', path: 'area', type: 'string', valueSetId: 'v1', aggregate: null, deletedAt: null, ...at() }); await run(true); get('valueSet', 'v1').groups = { Good: ['B'] }; log('bob', 'list.update', 'v1'); await run(false); released();
  assert.deepEqual(await said(ann), { certain: true, items: [['list', 'Areas', 'changed']], who: [['bob@x', 'list.update', 'v1', 0]] });

  // a plain table is answered by the rules engine as well: likely
  const step = get('rule', 'r1'); step.definition = table('>= Min score of this product', 'score', 'number'); Object.assign(c1(), { input: { score: 700 }, lastPass: null }); db('productSetting').push({ id: 's1', projectId: 'p1', name: 'Min score', values: { Loan: 600, Card: 1 }, tunable: false, deletedAt: null, ...at() });
  await run(true); get('productSetting', 's1').values = { Loan: 800, Card: 2 }; log('ann', 'setting.update', 's1', { changes: [{ product: 'Loan', from: 600, to: 800 }] }); log('bob', 'setting.update', 's1', { changes: [{ product: 'Card', from: 1, to: 2 }] }); await run(false); released();
  assert.deepEqual(await said(ann), { certain: false, items: [['setting', 'Min score', 'changed']], who: [['ann@x', 'setting.update', 's1', 0]] }, 'the value of another product is no reason');

  Object.assign(step, { type: 'SCRIPT', definition: { source: 'const r = await DR.solve("called", input); return { n: r.n }' } }); rule('called', 'SCRIPT', { source: 'return { n: 1 }' }); Object.assign(c1(), { input: {}, expectations: eq('n', 1), lastPass: null }); await run(true);
  get('rule', 'called').definition = { source: 'return { n: 2 }' }; log('bob', 'rule.update', 'called', { fields: ['definition'] }); await run(false); released(); assert.deepEqual(await said(ann), { certain: false, items: [['rule', 'Rule called', 'changed']], who: [['bob@x', 'rule.update', 'called', 0]] });
});

test('the order of the steps, and not another edit of the product', async () => {
  const ann = person('ann'); product('SCRIPT', { source: 'return { n: 1 }' }, eq('n', 2), {}); rule('b', 'SCRIPT', { source: 'return { n: 2 }' }); const stages = (...items: string[]) => { get('topic', 't1').stages = [{ id: 's', name: 'Decide', items }]; }; stages('r1', 'b'); await run(true);
  stages('b', 'r1'); log('ann', 'product.steps', 't1'); log('ann', 'product.update', 't1'); await run(false); const { cause } = await whyFails('c1', ann); assert.deepEqual(cause!.items.map(x => [x.kind, x.aspect, x.name, x.change?.action]), [['product', 'steps', 'Loan', 'product.steps']]);
});

test('two changes are likely, and an expected value that was edited is certain while the old one still comes', async () => {
  const ann = person('ann'); product(); await run(true); get('rule', 'r1').definition = line(650); await testing.updateCase('c1', { expectations: eq('Approved', false) }, ann); assert.ok(c1().lastPass, 'an edit of the case leaves its last pass');
  assert.deepEqual(await whyFails('c1', ann), { cause: null }, 'not run yet'); await run(false); const { cause } = await whyFails('c1', ann); assert.deepEqual([cause!.certain, cause!.items.map(x => [x.kind, x.names, x.change?.action, x.change?.by])], [true, [['expected', ['Approved'], 'case.update', 'ann@x']]]);
  // the old one does not come either
  get('rule', 'r1').definition = { lines: [{ name: 'Approved', expr: '5' }] }; await run(false); released(); assert.deepEqual((await said(ann))!.items.map(x => x[0]), ['expected', 'rule']); assert.equal((await said(ann))!.certain, false);
  await testing.updateCase('c1', { input: { Score: 1 }, expectations: eq('Approved', true) }, ann); get('rule', 'r1').definition = line(600); await run(false); released(); assert.deepEqual([(await said(ann))!.certain, (await said(ann))!.items], [true, [['input', null, 'changed']]]);
});

test('what is kept is in no answer and not in the history, and the marks are the ones they were', async () => {
  const ann = person('ann'); product(); const r = await testing.runForTarget('topic', 't1', 'ann'); const kept = c1(); assert.ok(kept.lastResult.parts.marks[partKey('rule', 'p1', 'r1')]); assert.deepEqual(kept.lastPass.parts, kept.lastResult.parts); assert.equal(kept.lastPass.input, markOf({ Score: 700 }));
  for (const x of [r, await testing.runCase('c1', ann), await testing.listForTarget('topic', 't1', ann), await testing.listCases('p1', ann, {}), db('auditLog')]) assert.doesNotMatch(JSON.stringify(x), /"parts"|"lastPass"|"app"/);
  // a result from before the parts were kept is as good as one of now
  const marks = await (await ranOn('topic', 't1'))!.marks({ Score: 700 }); assert.deepEqual(kept.lastResult.ranOn, marks); assert.deepEqual(Object.keys(marks).sort(), ['r1', 'topic:t1']);
  delete kept.lastResult.parts; delete kept.lastResult.app; kept.lastPass = null; assert.equal((await testing.productCases('t1', ['r1'])).old, 0);
});

test('the parts of a run: only what it reads', async () => {
  person('ann'); product(); db('reasonCode').push({ id: 'x', projectId: 'p1', code: 'R1', text: 't', outcome: 'Refer', result: null, priority: 1, deletedAt: null, ...at() }); db('productSetting').push({ id: 's1', projectId: 'p1', name: 'Min', values: { Loan: 1 }, tunable: false, deletedAt: null, ...at() });
  const kindsOf = async () => { const p = await (await ranOn('topic', 't1'))!.parts({ Score: 1 }); return [p.all, [...new Set(Object.keys(p.marks).map(k => partOf(k).kind))].sort()]; }; assert.deepEqual(await kindsOf(), [true, ['names', 'product', 'rule']]);
  get('rule', 'r1').definition = { lines: [{ name: 'Approved', expr: 'YEARS(Birth, today) >= 18' }] }; assert.deepEqual(await kindsOf(), [true, ['day', 'names', 'product', 'rule']]);
  get('topic', 't1').settings = { decisionDate: '2025-01-01' }; assert.deepEqual(await kindsOf(), [true, ['names', 'product', 'rule']], 'the product has a day of its own'); get('rule', 'r1').type = 'SCRIPT'; get('rule', 'r1').definition = { source: 'return {}' }; assert.equal((await kindsOf())[0], false);
  get('rule', 'r1').type = 'FORMULA'; get('rule', 'r1').definition = line(600); const all = async (input: any) => (await (await ranOn('topic', 't1'))!.parts(input)).all; assert.deepEqual([await all({ Score: 1, decisionDate: '2025-01-01' }), await all({ Score: 1, decisionDate: 'soon' })], [true, false], 'a day that nobody can read');
});

test('a data field that is made beside an edit is told as well, also where the project had none', async () => {
  const ann = person('ann'); product('FORMULA', line(600)); await run(true); db('vocabularyTerm').push({ id: 'w1', projectId: 'p1', term: 'Score', path: 'Score', type: 'text', valueSetId: null, aggregate: null, deletedAt: null, ...at() }); get('rule', 'r1').definition = line(800); await run(false); released();
  const { certain, items } = (await said(ann))!; assert.deepEqual([certain, items], [false, [['rule', 'Rule r1', 'changed'], ['word', 'Score', 'new']]]);
});

// ---------------------------------------------------------------- names, people and links of kept parts
const FROM = '2026-03-01T08:00:00.000Z', T = (h: number) => new Date(Date.parse(FROM) + h * 3_600_000);
/** The case with these parts at its last pass (08:00) and its last result (12:00). */
function stored(was: Parts, now: Parts, o: any = {}) {
  const kept = (marks: Parts) => ({ from: FROM, all: true, whole: markOf(marks), marks }), c = c1(); c.lastStatus = 'FAIL';
  c.lastPass = { at: T(0).toISOString(), input: markOf(c.input), expectations: c.expectations, parts: kept(was), app: '1.0.0', ...o.pass }; c.lastResult = { at: T(4).toISOString(), status: 200, ms: 1, output: {}, checks: [{ ok: false, message: 'Approved = false (expected true)' }], parts: kept(now), app: '1.0.0', ...o.result };
}
const one = (key: string) => stored({ [key]: 'a' }, { [key]: 'b' });

test('an import, a value added to a list, a limit that is approved, a model that goes live: each with its entry', async () => {
  const ann = person('ann'); person('bob', 'ADMIN'); product(); const last = async () => { const c = (await whyFails('c1', ann)).cause!.items[0]; return [c.name, c.change?.action, c.change?.item, c.change?.more]; };
  one(partKey('rule', 'p1', 'r1')); log('bob', 'bundle.import', 'p1', { items: ['rules:other', 'words:r1'] }, T(1)); assert.deepEqual(await last(), ['Rule r1', undefined, undefined, undefined], 'it did not import this rule'); log('bob', 'bundle.import', 'p1', { items: ['rules:r1'] }, T(1)); assert.deepEqual(await last(), ['Rule r1', 'bundle.import', 'p1', 0]);
  db('valueSet').push({ id: 'v1', projectId: 'p1', name: 'Areas', rows: [], groups: {}, deletedAt: null, ...at() }); one(partKey('list', 'p1', 'v1')); log('bob', 'word.value_add', 'w9', { list: 'Towns' }, T(2)); assert.equal((await last())[1], undefined); log('bob', 'word.value_add', 'w1', { list: 'Areas' }, T(2)); assert.deepEqual(await last(), ['Areas', 'word.value_add', 'w1', 0]);
  db('decisionLimit').push({ id: 'l1', projectId: 'p1', topicId: 't1', draft: null, live: { name: 'Highest DSR', when: 'x', startsAt: null }, version: 1, deletedAt: null, ...at() }); stored({}, { [partKey('limit', 'p1', 'l1')]: 'a' }); log('ann', 'limit.create', 'l1', {}, T(1)); log('bob', 'limit.live', 'l1', {}, T(2)); assert.deepEqual(await last(), ['Highest DSR', 'limit.live', 'l1', 0]);
  db('model').push({ id: 'm1', projectId: 'p1', name: 'PD', slug: 'pd', config: {}, ...at() }); one(partKey('model', 'p1', 'm1')); log('bob', 'model.publish', 'm1', { version: 2 }, T(3)); log('bob', 'model.publish', 'm1', { version: 3 }, T(5)); assert.deepEqual(await last(), ['PD', 'model.publish', 'm1', 0], 'what came after the last result is no reason');
  db('reasonCode').push({ id: 'rc1', projectId: 'p1', code: 'R1', text: 't', deletedAt: null, ...at() }); one(partKey('reason', 'p1', 'R1')); log('bob', 'reason.import', 'p1', { changes: [{ code: 'R2' }, { code: 'R1' }] }, T(1)); assert.deepEqual(await last(), ['R1', 'reason.import', 'p1', 0]); one(partKey('reasons', 'p1', '')); assert.deepEqual(await last(), [undefined, 'reason.import', 'p1', 0]);
  db('productSetting').push({ id: 's1', projectId: 'p1', name: 'Min', values: {}, deletedAt: null, ...at() }); one(partKey('setting', 'p1', 'Min', 'Loan')); log('bob', 'live_param.apply', 'p1', { changes: [{ settingId: 's1', name: 'Min', product: 'Card' }] }, T(2)); assert.equal((await last())[1], undefined); log('bob', 'live_param.apply', 'p1', { changes: [{ settingId: 's1', name: 'Min', product: 'Loan' }] }, T(3)); assert.deepEqual(await last(), ['Min', 'live_param.apply', 'p1', 0]);
});

test('a limit whose first day came has that day and nobody who changed it; a called flow counts from its publishing', async () => {
  const ann = person('ann'); product(); db('decisionLimit').push({ id: 'l1', projectId: 'p1', topicId: 't1', draft: null, live: { name: 'From March', when: 'x', startsAt: T(1).toISOString() }, version: 1, deletedAt: null, ...at() });
  stored({}, { [partKey('limit', 'p1', 'l1')]: 'a' }); const [l] = (await whyFails('c1', ann)).cause!.items; assert.deepEqual(l, { kind: 'limit', how: 'new', name: 'From March', startsAt: T(1).toISOString() });
  db('flow').push({ id: 'f1', slug: 'f1', projectId: 'p1', topicId: 't1', name: 'Check', kind: 'DECISION', tags: [], deletedAt: null, ...at() }); log('ann', 'flow.publish', 'f1', {}, T(1)); log('ann', 'flow.update', 'f1', { changed: ['graph'] }, T(2));
  one(partKey('flow', 'p1', 'f1', 'live')); assert.equal((await whyFails('c1', ann)).cause!.items[0].change!.action, 'flow.publish'); one(partKey('flow', 'p1', 'f1')); assert.equal((await whyFails('c1', ann)).cause!.items[0].change!.action, 'flow.update');
});

test('a long list stops at ten and counts the rest; what was removed keeps the name it had', async () => {
  const ann = person('ann'); product(); const keys = Array.from({ length: 12 }, (_, i) => { rule(`x${i}`, 'SCRIPT', {}, i === 0 ? { deletedAt: new Date() } : {}); return partKey('rule', 'p1', `x${i}`); }); stored(Object.fromEntries(keys.map(k => [k, 'a'])), Object.fromEntries(keys.map(k => [k, 'b'])));
  const { cause } = await whyFails('c1', ann); assert.deepEqual([cause!.items.length, cause!.more, cause!.certain, cause!.items[0].name], [10, 2, false, 'Rule x0']); one(partKey('rule', 'p1', 'erased')); assert.deepEqual((await whyFails('c1', ann)).cause!.items, [{ kind: 'rule', how: 'changed', name: null }]);
});

// ---------------------------------------------------------------- who reads what
test('an item of a project the person may not open has no name, no person and no link', async () => {
  const eve = person('eve'), bob = person('bob', 'ADMIN'); product(); get('project', 'p2').visibility = 'PRIVATE'; rule('far', 'FORMULA', line(1), { projectId: 'p2', topicId: null, name: 'Secret rule' }); one(partKey('rule', 'p2', 'far')); log('bob', 'rule.update', 'far', { projectId: 'p2', fields: ['definition'] }, T(1));
  const closed = await whyFails('c1', eve); assert.deepEqual(closed.cause!.items, [{ kind: 'rule', how: 'changed', hidden: true }]); assert.doesNotMatch(JSON.stringify(closed), /Secret|far|p2|bob/);
  const [x] = (await whyFails('c1', bob)).cause!.items; assert.deepEqual([x.name, x.change!.by, x.change!.projectId], ['Secret rule', 'bob@x', 'p2']);
});

test('who changed it is for people who may read the change history', async () => {
  const mk = person('mk'), au = person('au'); person('bob', 'ADMIN'); product(); setTeams([{ name: 'Makers', members: ['mk'], rights: { products: ['view', 'edit'] } as any }, { name: 'Auditors', members: ['au'], rights: { products: ['view'], audit: ['view'] } as any }]);
  one(partKey('rule', 'p1', 'r1')); log('bob', 'rule.update', 'r1', { fields: ['definition'] }, T(1)); assert.deepEqual((await whyFails('c1', mk)).cause!.items, [{ kind: 'rule', how: 'changed', name: 'Rule r1' }]); assert.equal((await whyFails('c1', au)).cause!.items[0].change!.by, 'bob@x');
});

test('a case of a recorded decision gives nothing at all to who may not read the decision', async () => {
  const cp = person('cp'), mk = person('mk'); product(); db('testCase').splice(0);
  setTeams([{ name: 'Credit', members: ['cp'], rights: { products: ['view', 'edit', 'pii'] } as any }, { name: 'Makers', members: ['mk'], rights: { products: ['view', 'edit'] } as any }], { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] });
  db('execution').push({ id: 'd1', projectId: 'p1', ruleId: null, flowId: null, targetType: 'topic', status: 'SUCCESS', lineage: { topicId: 't1' }, createdAt: new Date('2025-03-05T09:10:11.000Z'), input: { Score: 717 }, output: { outcome: 'Approve', Approved: true } });
  await makeCases({ topicId: 't1', ids: ['d1'] }, cp); const { id } = db('testCase')[0]; assert.equal((await testing.runCase(id, cp)).pass, true); get('rule', 'r1').definition = line(800); assert.equal((await testing.runCase(id, mk)).pass, false);
  assert.deepEqual(await whyFails(id, mk), { cause: null }); const open = await whyFails(id, cp); const text = (x: any) => JSON.stringify(x, (k, v) => (['since', 'at', 'createdAt', 'updatedAt', 'ranOn', 'ms'].includes(k) ? undefined : v));   // the digits of a time say nothing
  assert.deepEqual(open.cause!.items.map(x => x.name), ['Rule r1']); assert.doesNotMatch(text(open), /717/);
  for (const list of [await testing.listForTarget('topic', 't1', mk), await testing.listCases('p1', mk, {})]) assert.doesNotMatch(text(list), /"lastPass"|"parts"|"app"|717/);
});

test('a case that is not there, removed, or of a project that is not open is not found; one that never passed says nothing', async () => {
  const eve = person('eve'); product(); const gone = (p: Promise<any>) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, 404, e.stack); return true; }); await gone(whyFails('nothing', eve));
  one(partKey('rule', 'p1', 'r1')); c1().lastPass = null; assert.deepEqual(await whyFails('c1', eve), { cause: null }); one(partKey('rule', 'p1', 'r1')); assert.ok((await whyFails('c1', eve)).cause);
  c1().deletedAt = new Date(); await gone(whyFails('c1', eve)); c1().deletedAt = null; get('project', 'p1').visibility = 'PRIVATE'; await gone(whyFails('c1', eve)); c1().projectId = null; await gone(whyFails('c1', eve));
});

test('an answer that took too long, or an error, is never certain', async () => {
  const ann = person('ann'); product(); const key = partKey('rule', 'p1', 'r1'); one(key); assert.equal((await whyFails('c1', ann)).cause!.certain, true); c1().lastStatus = 'ERROR'; assert.equal((await whyFails('c1', ann)).cause!.certain, false);
  c1().expectations = [{ kind: 'max_ms', value: 5 }]; one(key); c1().lastResult.checks = [{ ok: false, message: '9 ms (max 5)' }]; assert.equal((await whyFails('c1', ann)).cause!.certain, false);
  c1().expectations = eq('Approved', true); one(key); assert.equal((await whyFails('c1', ann)).cause!.certain, true); c1().lastResult.checks.push({ ok: false, step: 'r1', message: 'Rule r1: no answer' }); assert.equal((await whyFails('c1', ann)).cause!.certain, false, 'a step that failed');
});

test('what was edited while a run of many cases went on is in the answer and not in the parts: likely', async () => {
  const ann = person('ann'); person('bob', 'ADMIN'); product(); const certain = async () => (await whyFails('c1', ann)).cause!.certain; const key = partKey('rule', 'p1', 'r1'); const during = (action: string, id: string) => { db('auditLog').splice(0); log('bob', action, id, {}, T(1)); return certain(); }; one(key);
  assert.equal(await certain(), true); assert.equal(await during('rule.update', 'r1'), false); assert.equal(await during('setting.update', 's9'), false); assert.equal(await during('bundle.import', 'p1'), false);
  assert.equal(await during('rule.update', 'elsewhere'), true); assert.equal(await during('topic.cases.run', 'r1'), true); assert.equal(await during('case.update', 'r1'), true); db('auditLog').splice(0); log('bob', 'rule.update', 'r1', {}, T(5)); assert.equal(await certain(), true, 'after the result');
  db('auditLog').splice(0); c1().lastResult.at = T(48).toISOString(); assert.equal(await certain(), false, 'another day began');
});

test('a team that may not view a product reads neither its name nor who changed it', async () => {
  const mk = person('mk'), ann = person('ann'); person('bob', 'ADMIN'); product(); setTeams([{ name: 'Cards', members: ['mk'], products: ['Card'], rights: { products: ['view'], audit: ['view'] } as any }]); one(partKey('product', 'p1', 't1', 'steps')); log('bob', 'product.steps', 't1', {}, T(1));
  const closed = await whyFails('c1', mk); assert.deepEqual(closed.cause!.items, [{ kind: 'product', how: 'changed', aspect: 'steps', hidden: true }]); assert.doesNotMatch(JSON.stringify(closed), /Loan|bob/); assert.equal((await whyFails('c1', ann)).cause!.items[0].name, 'Loan');
});
