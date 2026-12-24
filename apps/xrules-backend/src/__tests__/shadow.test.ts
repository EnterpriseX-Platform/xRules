// npx tsx --test src/__tests__/shadow.test.ts
// A product beside the system it replaces: what counts as the same answer, what is kept, and who may do what.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as sh from '../platform/shadow.js';
import { isPersonalKey, maskRow } from '../platform/sim-agg.js';
import { onItsDay } from '../platform/migrate/index.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
Object.assign((prisma as any).ruleVersion, { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await (prisma as any).ruleVersion.findMany({ where: a.where })) m.set(r.ruleId, Math.max(m.get(r.ruleId) ?? 0, r.version)); return [...m].map(([ruleId, version]) => ({ ruleId, _max: { version } })); } });
beforeEach(reset);

test('two answers: names, words, numbers, blanks and lists', () => {
  const c = sh.compareAnswers;
  assert.deepEqual(c({ Decision: 'approve', limit: '50,000'.replace(',', '') }, { Decision: 'Approve', limit: 50000 }), []);
  assert.deepEqual(c({ res: 'A', offer: { line: 100 } }, { decision: 'Approve', offer: { line: 104 } }, [{ theirs: 'res', ours: 'decision', values: { A: 'Approve' } }, { theirs: 'offer.line', ours: 'offer.line', tolerance: 5 }]), []);
  assert.deepEqual(c({ line: 100 }, { line: 106 }, [{ theirs: 'line', ours: 'line', tolerance: 5 }]), [{ field: 'line', theirs: 100, ours: 106 }]);
  assert.deepEqual(c({ res: 'B' }, { decision: 'Approve' }, [{ theirs: 'res', ours: 'decision', values: { A: 'Approve' } }]), [{ field: 'res', theirs: 'B', ours: 'Approve' }]);
  assert.deepEqual(c({ note: null, extra: '' }, {}), []); assert.deepEqual(c({ note: null }, { note: 'x' }), [{ field: 'note', theirs: null, ours: 'x' }]); assert.deepEqual(c({ gone: 1 }, {}), [{ field: 'gone', theirs: 1, ours: null }]);
  assert.deepEqual(c({ codes: ['B', 'A'] }, { codes: ['A', 'B'] }), []); assert.deepEqual(c({ time: 1, x: 2 }, { x: 2 }, [], ['time']), []);
});

test('a real difference is never called the same', () => {
  const c = sh.compareAnswers; const at = (x: any[]) => x.map(d => d.field);
  assert.deepEqual(at(c({ rate: 0.125, pd: 0.012, n: 1 }, { rate: 0.12, pd: 0.004, n: 1 })), ['rate', 'pd']); assert.deepEqual(c({ x: 0.3 }, { x: 0.1 + 0.2 }), []); assert.deepEqual(at(c({ id: 1234567890123 }, { id: 1234567890999 })), ['id']);
  assert.deepEqual(at(c({ reasons: [{ code: 'R1' }] }, { reasons: [{ code: 'R9' }] })), ['reasons']); assert.deepEqual(c({ offers: [{ a: 1, b: '2' }, { a: 3 }] }, { offers: [{ a: 3 }, { b: 2, a: 1 }] }), []);
  // another way to write the name is no difference, unless two names could be meant
  assert.deepEqual(c({ limit: 5, 'max. limit': 7 }, { Limit: 5, 'Max. limit': 7 }), []); assert.deepEqual(at(c({ LIMIT: 5 }, { Limit: 5, limit: 6 })), ['LIMIT']); assert.deepEqual(c({ note: ' ' }, { note: 0 }).length, 1);
});

const product = () => {
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', shape: 'steps', stages: [{ name: 'Decide', items: ['r1'] }], settings: {}, deletedAt: null, product: null, tags: [] });
  const definition = { lines: [{ name: 'Approved', expr: 'Score >= 600' }] };
  db('rule').push({ id: 'r1', slug: 'r1', alias: null, projectId: 'p1', topicId: 't1', name: 'Decide', type: 'FORMULA', status: 'PUBLISHED', version: 1, definition, enabled: true, deletedAt: null, tags: [] });
  db('ruleVersion').push({ id: 'v1', ruleId: 'r1', version: 1, status: 'PUBLISHED', definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() });
};
const ann = () => person('ann', 'MEMBER') as any;

test('requests are answered as a rehearsal, compared and kept; the same number takes the place of the first', async () => {
  product(); const a = ann(); await assert.rejects(sh.record('t1', { key: '1', input: { Score: 1 }, answer: { Approved: true } }), (e: any) => e.code === 'SHADOW_NOT_STARTED');
  await sh.start('t1', { pairs: [{ theirs: 'result', ours: 'Approved', values: { Y: 'true', N: 'false' } }] }, a);
  const r = await sh.record('t1', { items: [{ key: 'A1', input: { Score: 700 }, answer: { result: 'Y' } }, { key: 'A2', input: { Score: 500 }, answer: { result: 'Y' } }, { input: { Score: 100 }, answer: { result: 'N' } }] });
  assert.deepEqual([r.kept, r.same, r.different, r.failed], [3, 2, 1, 0], JSON.stringify(r)); assert.deepEqual(r.items[1].differences, [{ field: 'result', theirs: 'Y', ours: false }]);
  assert.equal(db('shadowAnswer').length, 3); assert.equal(db('execution').length, 0, 'not a live decision');
  await sh.record('t1', { key: 'A2', input: { Score: 500 }, answer: { result: 'N' } }); assert.equal(db('shadowAnswer').length, 3); assert.equal(db('shadowAnswer').find(x => x.key === 'A2').same, true);
  for (const [bad, why] of [[{ answer: { a: 1 } }, /"input" is missing/], [{ input: {} }, /"answer" is missing/], [{ input: {}, answer: { a: 1 }, at: 'soon' }, /not a time/], [{ items: [] }, /1 to 500/], [{ items: [{ key: 'x', input: {}, answer: { a: 1 } }, { key: 'x', input: {}, answer: { a: 1 } }] }, /twice/]] as any) await assert.rejects(sh.record('t1', bad), why);
  await sh.end('t1', a); await assert.rejects(sh.record('t1', { input: {}, answer: { a: 1 } }), (e: any) => e.code === 'SHADOW_ENDED');
});

test('who is right is kept until the difference changes; running again uses what is approved now', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); await sh.record('t1', { items: [{ key: 'A', input: { Score: 550 }, answer: { Approved: true } }, { key: 'B', input: { Score: 100 }, answer: { Approved: true } }] });
  const ids = db('shadowAnswer').map(x => x.id); assert.equal((await sh.settle('t1', { ids, verdict: 'theirs', note: ' cut-off is 500 ' }, a)).requests, 2); assert.equal(db('shadowAnswer')[0].note, 'cut-off is 500'); assert.equal(db('shadowAnswer')[0].verdictBy, a.email);
  const definition = { lines: [{ name: 'Approved', expr: 'Score >= 500' }] }; Object.assign(db('rule')[0], { version: 2, definition }); db('ruleVersion').push({ id: 'v2', ruleId: 'r1', version: 2, status: 'PUBLISHED', definition, inputSchema: null, outputSchema: null, ruleVariables: null, createdAt: new Date() });
  await new Promise(r => setTimeout(r, 3100));   // the short memory of what is served
  const r = await sh.again('t1', {}, a); assert.deepEqual([r.done, r.same, r.next], [2, 1, null]); const [x, y] = ['A', 'B'].map(k => db('shadowAnswer').find(z => z.key === k));
  assert.equal(x.same, true); assert.equal(x.verdict, null); assert.equal(y.same, false); assert.equal(y.verdict, 'theirs');
  const made: any = await sh.toCases('t1', { ids: [y.id] }, a); assert.equal(made.created, 1); assert.deepEqual(db('testCase').at(-1).expectations, [{ kind: 'equals', path: 'Approved', value: true }]);
  // said to be right as it is: the case expects the answer of the product, so it does not fail for ever
  await sh.settle('t1', { ids: [y.id], verdict: 'ours' }, a); await sh.toCases('t1', { ids: [y.id] }, a); assert.notDeepEqual(db('testCase').at(-1).expectations, [{ kind: 'equals', path: 'Approved', value: true }]);
});

test('a person who may only look changes nothing; another organization finds nothing', async () => {
  product(); const v = person('vic', 'VIEWER') as any; for (const f of [() => sh.start('t1', {}, v), () => sh.end('t1', v), () => sh.settle('t1', { ids: ['x'], verdict: 'ours' }, v), () => sh.again('t1', {}, v), () => sh.readFile('t1', { base64: 'e30=' }, v), () => sh.take('t1', { input: {}, answer: { a: 1 } }, v)]) await assert.rejects(f(), (e: any) => [403, 404].includes(e.statusCode));
  assert.equal((await sh.overview('t1', {}, v)).run, null); await assert.rejects(sh.overview('t1', {}, { userId: 'stranger', email: 's@x' } as any), (e: any) => [403, 404].includes(e.statusCode));
  await assert.rejects(sh.start('t1', { keepDays: 0 }, ann()), /1 to 730/); await assert.rejects(sh.start('t1', { pairs: [{ theirs: 'a' }, { theirs: 'a' }] }, ann()), /twice/);
});

test('a file of old decisions: only its own numbers name a request', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); const up = async (f: any, u: any) => sh.take('t1', await sh.readFile('t1', f, u), u); const csv = (t: string) => ({ base64: Buffer.from(t).toString('base64'), fileName: 'old.csv' });
  assert.deepEqual(await up(csv('Case,Score,Expected Approved\nR1,700,true\nR2,400,true\n'), a), { kept: 2, same: 1, different: 1, failed: 0 }); assert.deepEqual(db('shadowAnswer').map(x => x.key), ['R1', 'R2']);
  await up(csv('Score,Expected Approved\n700,true\n'), a); assert.equal(db('shadowAnswer').at(-1).key ?? null, null);
  await assert.rejects(up({ base64: Buffer.from('hello').toString('base64'), fileName: 'x.txt' }, a), /neither/); assert.deepEqual(sh.totalsOf([{ day: 'd', total: 10, same: 6, settled: 1, tofix: 1, failed: 1 }]).open, 2);
});

const formula = (expr: string, o: any = {}) => { const definition = { lines: [{ name: 'Approved', expr }] }; Object.assign(db('rule')[0], { definition }); db('ruleVersion')[0].definition = definition; Object.assign(db('topic')[0], o); };
const ran = async (kept: any) => { const { runCase } = await import('../platform/testing.js'); return runCase(kept.id); };

test('the day of the decision counts, whatever the hour', async () => {
  product(); const a = ann(); formula('DAYS(start_date)'); await sh.start('t1', {}, a); const days = async (at?: string) => (await sh.record('t1', { input: { start_date: '2025-01-01' }, answer: { Approved: 30 }, ...(at && { at }) })).same;
  const zone = process.env.TZ; process.env.TZ = 'Asia/Bangkok';
  try {
    assert.deepEqual([await days('2025-01-31T14:00:00Z'), await days('2025-01-31T00:30:00+07:00'), await days('2025-01-31'), await days('2025-01-31T18:00:00Z')], [1, 1, 1, 0]);   // the last one is 01:00 of the next day
    assert.equal((await sh.again('t1', { all: true }, a)).same, 3);
  } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

test('a request that is sent again and says nothing new keeps what a person said, and is kept as long as a new one', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); const send = (o: any = {}) => sh.record('t1', { key: 'K1', input: { Score: 550, home: { town: 'x', zip: 1 } }, answer: { Approved: true }, ...o });
  await send(); const row = db('shadowAnswer')[0]; await sh.settle('t1', { ids: [row.id], verdict: 'ours', note: 'agreed with risk' }, a); row.createdAt = new Date(Date.now() - 89 * 86_400_000);
  await send({ input: { home: { zip: 1, town: 'x' }, Score: 550 } }); assert.deepEqual([row.verdict, row.note, row.verdictBy], ['ours', 'agreed with risk', a.email]); assert.ok(Date.now() - +row.createdAt < 60_000); await sh.clean(); assert.equal(db('shadowAnswer').length, 1);
  await send({ input: { Score: 551 } }); assert.deepEqual([row.verdict, row.note, row.verdictBy, row.verdictAt], [null, null, null, null]);
});

test('a file: a row number is no key, and the day comes from the row before the file', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); const json = async (list: any[], at?: string) => (await sh.readFile('t1', { base64: Buffer.from(JSON.stringify(list)).toString('base64'), fileName: 'old.json', at }, a)).items;
  const x = { input: { Score: 1 }, expected: { Approved: true } };
  assert.deepEqual((await json([{ ...x, name: '1', counted: true }, { ...x, name: 'A7' }, { ...x, key: '2', counted: true }])).map(i => i.key), [undefined, 'A7', '2']);
  assert.deepEqual((await json([{ ...x, at: '2025-02-01T10:00:00Z' }, { ...x, input: { decision_date: '01/03/2025' } }, x, { ...x, input: { decisionDate: '2999-01-01' } }], '2025-04-01')).map(i => i.at), ['2025-02-01T10:00:00Z', '2025-03-01', '2025-04-01', '2025-04-01']);
});

test('two files that count their rows from 1 are both kept', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); const csv = (scores: number[]) => ({ base64: Buffer.from(['No.,Score,Expected Approved', ...scores.map((s, i) => `${i + 1},${s},true`)].join('\n')).toString('base64'), fileName: 'month.csv' });
  for (const f of [csv([700, 710]), csv([720, 730])]) await sh.take('t1', await sh.readFile('t1', f, a), a); assert.deepEqual(db('shadowAnswer').map(x => x.input.Score), [700, 710, 720, 730]);
});

test('a request as a test case: no personal data that no rule reads, the day it was decided, and our own names', async () => {
  product(); const a = ann(); formula('IF(LEN(email) > 0 && DAYS(expiry) >= 0, 1, 0)'); await sh.start('t1', { pairs: [{ theirs: 'amount', ours: 'Approved', tolerance: 2 }] }, a);
  await sh.record('t1', { key: 'C1', at: '2025-03-01T09:00:00Z', input: { Score: 1, email: 'a@x', expiry: '2025-02-01', applicant: { full_name: 'Ann Lee', phone: '', age: 30 } }, answer: { amount: 2, full_name: 'Ann Lee' } });
  await sh.toCases('t1', { ids: [db('shadowAnswer')[0].id] }, a); const c = db('testCase').at(-1);
  assert.deepEqual(c.input, { Score: 1, email: 'a@x', expiry: '2025-02-01', applicant: { full_name: '••••', phone: '', age: 30 }, _decisionDate: '2025-03-01' }); assert.deepEqual(c.expectations, [{ kind: 'equals', path: 'Approved', value: 1 }]);
  // a request or a product that names its day keeps it
  await sh.record('t1', { key: 'C2', at: '2025-03-01', input: { decision_date: '2025-02-02' }, answer: { amount: 9 } }); await sh.toCases('t1', { ids: [db('shadowAnswer')[1].id] }, a); assert.deepEqual(db('testCase').at(-1).input, { decision_date: '2025-02-02' });
});

test('a test case made here passes on a later day, and a name with a dot or other capitals is found', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); const made = async (item: any) => { await sh.record('t1', item); await sh.toCases('t1', { ids: [db('shadowAnswer').at(-1).id] }, a); return db('testCase').at(-1); };
  formula('DAYS(expiry) <= 0'); const day = await made({ key: 'D', at: '2025-03-01', input: { expiry: '2025-06-30' }, answer: { Approved: true } }); assert.equal((await ran(day)).pass, true);
  const definition = { source: 'return { "Max._limit": 5 }' }; Object.assign(db('rule')[0], { type: 'SCRIPT', definition }); db('ruleVersion')[0].definition = definition;
  await new Promise(r => setTimeout(r, 3100));   // the short memory of what is served
  const dot = await made({ key: 'E', input: {}, answer: { 'max._limit': 5 } }); assert.equal(dot.expectations[0].path, 'Max._limit'); assert.equal((await ran(dot)).pass, true);
});

/** A request made a test case of a product with this step: its input, its results, and the personal fields that stay. */
async function kept(type: string, definition: any, input: any, o: { answer?: any; ours?: any; rule?: any; differ?: string[]; also?: () => void } = {}) {
  reset(); product(); o.also?.(); const a = ann(); Object.assign(db('rule')[0], { type, definition, ...o.rule }); await sh.start('t1', {}, a);
  db('shadowAnswer').push({ id: 's1', topicId: 't1', key: 'K', at: new Date('2025-03-01T05:00:00Z'), input, theirs: o.answer || { ok: 1 }, ours: o.ours || { ok: 1 }, diffs: (o.differ || []).map(field => ({ field })), same: !o.differ, error: null, verdict: o.differ ? 'theirs' : null, createdAt: new Date() });
  const made: any = await sh.toCases('t1', { ids: ['s1'] }, a); const c = db('testCase').at(-1); const { _decisionDate: _d, ...rest } = c.input; return { input: rest, kept: made.kept, expected: c.expectations.map((e: any) => e.path) };
}
const X = '••••';
const table = (rules: any[], inputs: any[] = [{ name: 'product', label: 'Product name' }], o: any = {}) => ({ inputs, outputs: [{ name: 'message', label: 'Phone, email or name' }], rules, hitPolicy: 'FIRST_MATCH', ...o });

test('a label, a message or a note that holds the word is no rule that reads the field', async () => {
  const who = { name: 'Ann Lee', phone: '0812', email: 'a@x', product: 'x' }; const hidden = { name: X, phone: X, email: X, product: 'x' };
  const rules = [{ inputs: ['= name'], outputs: ['Call the phone number'], note: 'name' }, { inputs: ['x'], outputs: ['by email'] }, { inputs: ['-'], outputs: ['"name"'] }];
  assert.deepEqual(await kept('DECISION_TABLE', table(rules), who, { answer: { ok: 1, name: 'Ann Lee' } }), { input: hidden, kept: [], expected: ['ok'] });
  assert.deepEqual((await kept('SCRIPT', { source: '// input.phone and the input as a whole\nconst m = "the input has no name, email";\nreturn { ok: input.product === "x", m }' }, who, { answer: { ok: 1, email: 'a@x' } })), { input: hidden, kept: [], expected: ['ok'] });
  assert.deepEqual((await kept('RULE_FLOW', { nodes: [{ id: 'i', type: 'input', data: { label: 'Name and phone' } }, { id: 's', type: 'setValues', data: { description: 'email', fields: [{ name: 'phone', value: 'x' }] } }], edges: [] }, who)).input, hidden);
  // what the product answers under such a name is its own result, not the applicant's
  assert.deepEqual((await kept('DECISION_TABLE', { ...table([]), outputs: [{ name: 'product_name' }] }, who, { answer: { product_name: 'Gold' }, ours: { product_name: 'Gold' } })).expected, ['product_name']);
});

test('the field the product reads its decision date from stays, though no rule reads it', async () => {
  const who = { mobile_date: '2025-02-01', name: 'Ann' }; const day = (settings: any) => kept('DECISION_TABLE', table([]), who, { also: () => { db('topic')[0].settings = settings; } });
  assert.deepEqual(await day({ decisionDateField: 'mobile_date' }), { input: { mobile_date: '2025-02-01', name: X }, kept: ['mobile_date'], expected: ['ok'] }); assert.deepEqual((await day({})).input, { mobile_date: X, name: X });
});

test('a field stays where a rule reads it, in whatever way', async () => {
  const who = { name: 'Ann', phone: '08', email: 'a@x', address: { city: 'BKK', street: 'Rama 4' }, contacts: [{ name: 'Bob', phone: '09', age: 5 }] }; const stays = async (type: string, d: any, rule?: any) => (await kept(type, d, who, { rule })).kept;
  assert.deepEqual(await stays('DECISION_TABLE', table([{ inputs: ['x'], outputs: ['name'], more: [{ name: 'address.city', cell: 'BKK' }], or: [{ when: { phone: '!NULL' } }] }])), ['address.city', 'name', 'phone']);
  assert.deepEqual(await stays('DECISION_TABLE', table([{ inputs: ['WHERE phone = 09; age > 3; COUNT > 0'], outputs: ['x'] }], [{ name: 'count:contacts' }])), ['contacts.phone']);
  assert.deepEqual(await stays('DECISION_TABLE', table([], [])), []); assert.deepEqual(await stays('DECISION_TABLE', { rules: [] }, { inputSchema: { properties: { email: { type: 'string' } } } }), ['email']);
  assert.deepEqual(await stays('DECISION_TREE', { root: { type: 'if', conditions: [{ field: 'phone', op: '=', value: 'name' }], then: { type: 'then', outputs: { email: 'x' } } } }), ['phone']);
  assert.deepEqual(await stays('SCORECARD', { name: 'phone', attributes: [{ name: 'email', bands: [] }] }), ['email']); assert.deepEqual(await stays('LOOKUP', { primaryKey: 'phone', rows: [{ phone: '08', name: 'x' }] }), ['phone']);
  assert.deepEqual(await stays('FORMULA', { lines: [{ name: 'a', expr: 'IF(LEN(address.city) > 0, "name", 0)' }, { name: 'b', expr: 'SUM(contacts, "age")' }, { name: 'c', table: { kind: 'points', attrs: [{ word: 'email', bins: [] }] } }] }), ['address.city', 'email']);
  assert.deepEqual(await stays('FORMULA', { source: 'input.phone ? "name" : email' }), ['email', 'phone']);
  assert.deepEqual(await stays('SCRIPT', { source: 'const { name: n, email = "" } = input; const c = input.address?.["city"].trim(); return { ok: n + email + c }' }), ['address.city', 'email', 'name']);
  assert.deepEqual(await stays('SCRIPT', { source: 'return { ok: input.contacts.map(c => c.phone), x: `${input.email}` }' }), ['contacts.name', 'contacts.phone', 'email']);
  assert.deepEqual(await stays('RULE_FLOW', { nodes: [{ id: 'i', type: 'input' }, { id: 'a', type: 'assign', data: { target: 'name', expression: 'input.phone + 1' } }, { id: 'h', type: 'http', data: { url: 'https://x.test/{{input.email}}' } }], edges: [] }), ['email', 'phone']);
});

test('a rule that a flow hands the request to is asked, and so is the word people see', async () => {
  const flow = { nodes: [{ id: 'i', type: 'input' }, { id: 'r', type: 'ruleCall', data: { ruleSlug: 'p2/far' } }], edges: [] }; const who = { applicant: { mobile: '08', full_name: 'Ann' }, phone: '09' };
  const run = async (definition: any) => (await kept('RULE_FLOW', flow, who, { also: () => { db('rule').push({ id: 'far', slug: 'far', alias: null, projectId: 'p2', topicId: null, name: 'Far', type: 'FORMULA', status: 'DRAFT', version: 1, definition }); db('vocabularyTerm').push({ id: 'w', projectId: 'p2', term: 'the mobile', path: 'applicant.mobile', aggregate: null, deletedAt: null }, { id: 'c', projectId: 'p2', term: 'named', path: '@named', aggregate: { fn: 'count', list: 'people[]', where: { field: 'full_name', cell: '!NULL' } }, deletedAt: null }); } })).kept;
  assert.deepEqual(await run({ lines: [{ name: 'x', expr: 'LEN(the mobile)' }] }), ['applicant.mobile']); assert.deepEqual(await run({ lines: [{ name: 'x', expr: 'Score + 1' }] }), []);
});

test('what a model takes stays as it was sent; the rest of the personal data does not', async () => {
  const who = { months_at_address: 24, phone_age: 12, name: 'Ann', home_phone: 5551234 }; const run = async (version: any, d: any = { model: 'pd' }, config = {}) => kept('MODEL_CALL', d, who, { also: () => { db('model').push({ id: 'm1', slug: 'pd', projectId: 'p1', config }); db('modelVersion').push({ id: 'mv', modelId: 'm1', version: 1, status: 'PUBLISHED', ...version }); } });
  const a = await run({ config: { features: ['months_at_address', 'risk'] }, report: { inputs: [{ name: 'phone_age' }] } }); assert.deepEqual(a, { input: { ...who, name: X, home_phone: X }, kept: ['months_at_address', 'phone_age'], expected: ['ok'] });
  assert.deepEqual((await run({ config: { features: ['age_of_phone'] } }, { model: 'pd' }, { inputMap: { age_of_phone: 'phone_age' } })).kept, ['phone_age']); assert.deepEqual((await run({ config: {} }, { model: 'pd', fields: ['phone_age'] })).kept, ['phone_age']);
  assert.deepEqual((await run({ config: {}, report: {} })).kept, Object.keys(who).sort());   // nobody wrote down what it takes
});

test('where a step takes the whole request nothing is hidden, and the answer names the personal fields that stay', async () => {
  const who = { months_at_address: 24, applicant: { name: 'Ann', phone: '' }, Score: 1 }; const all = ['applicant.name', 'months_at_address'];
  for (const [type, d] of [['AI_AGENT', { prompt: 'Judge it' }], ['NEXT_BEST_OFFER', { setId: 'o' }], ['SCRIPT', { source: 'return await DR.solve("x", input)' }], ['SCRIPT', { source: 'const { Score, ...rest } = input; return rest' }], ['SCRIPT', { source: 'return { ok: input[key] }' }], ['SCRIPT', { source: 'return { ...input }' }],
    ['FORMULA', { lines: [{ name: 'side', expr: 'ASSIGN("test", customer, "A", 50, "B", 50)' }] }], ['RULE_FLOW', { nodes: [{ id: 'i', type: 'input' }, { id: 'n', type: 'nextBestOffer', data: { setId: 'o' } }], edges: [] }]] as any) { const got = await kept(type, d, who); assert.deepEqual([got.input, got.kept], [who, all], `${type} ${JSON.stringify(d)}`); }
});

test('a result with a field between two quoted texts reads the field', async () => {
  const who = { product: 'x', full_name: 'Ann Lee' }; const of = async (cell: string) => (await kept('DECISION_TABLE', table([{ inputs: ['x'], outputs: [cell] }]), who)).kept;
  assert.deepEqual(await of('"Dear " + full_name + "!"'), ['full_name']); assert.deepEqual(await of("'Dear ' + full_name + '!'"), ['full_name']); assert.deepEqual(await of('"Dear full_name"'), []);
});

test('a field of an item that is named by its place is read', async () => {
  const who = { contacts: [{ phone: '0812', name: 'Bob' }] }; const input = { contacts: [{ phone: '0812', name: X }] };
  for (const at of ['contacts.0.phone', 'contacts[0].phone']) assert.deepEqual(await kept('DECISION_TREE', { root: { type: 'if', conditions: [{ field: at, op: '=', value: '0812' }] } }, who), { input, kept: ['contacts.phone'], expected: ['ok'] });
  assert.deepEqual((await kept('RULE_FLOW', { nodes: [{ id: 'i', type: 'input' }, { id: 's', type: 'setValues', data: { fields: [{ name: 'x', from: 'input.contacts.0.phone' }] } }], edges: [] }, who)).input, input);
});

test('personal data in a list of the old answer: gone when it is only of the applicant, named when it is a result of ours', async () => {
  const applicants = [{ full_name: 'Ann Lee', idcard: '1234', age: 30 }]; const script = { source: 'return { ok: 1 }' }; const run = (o: any, d: any = script) => kept('SCRIPT', d, { applicants }, o);
  const gone = await run({ answer: { ok: 1, applicants, codes: ['A'], deep: { people: [{ who: { phone: '08' } }] } }, ours: { ok: 1, codes: ['A'] }, differ: ['applicants', 'deep.people'] }); assert.deepEqual([gone.expected, gone.kept, gone.input], [['ok', 'codes'], [], { applicants: [{ full_name: X, idcard: X, age: 30 }] }]);
  const named = ['applicants.full_name', 'applicants.idcard']; const ours = await run({ answer: { ok: 1, applicants }, ours: { ok: 1, applicants } }); assert.deepEqual([ours.expected, ours.kept], [['ok', 'applicants'], named]);
  const made = await run({ answer: { applicants }, differ: ['applicants'] }, { source: 'return { applicants: [] }' }); assert.deepEqual([made.expected, made.kept], [['applicants'], named]);
});

test('personal data under a Thai heading is hidden too', async () => {
  const who = { 'ชื่อ_นามสกุล': 'Ann Lee', 'เบอร์โทร': '0812', 'เลขบัตรประชาชน': 1100200300400, 'เลขที่บัญชี': '55', 'ที่อยู่ ปัจจุบัน': 'x', product: 'x', 'คะแนน': 700 };
  assert.deepEqual(await kept('DECISION_TABLE', table([]), who), { input: { ...Object.fromEntries(Object.keys(who).map(k => [k, X])), product: 'x', 'คะแนน': 700 }, kept: [], expected: ['ok'] });
  for (const k of ['มือถือ', 'อีเมล์', 'หนังสือเดินทาง', 'เลขบัญชี', 'เลขผู้เสียภาษี', 'เลขประจำตัวประชาชน', 'นามสกุล']) assert.equal(isPersonalKey(k), true, k); for (const k of ['รายได้', 'วงเงิน', 'อายุ', 'จังหวัด', 'score']) assert.equal(isPersonalKey(k), false, k);
});

test('with a time zone set, the day it was is the one of the organization', () => {
  const day = (at: string, zone: string) => (onItsDay({ input: {}, expected: {}, at }, zone).input as any)._decisionDate;
  assert.deepEqual(['2025-03-01T18:00:00Z', '2025-03-01'].map(x => day(x, 'Asia/Bangkok')), ['2025-03-02', '2025-03-01']); assert.deepEqual(['2025-03-01T03:00:00Z', '2025-03-01'].map(x => day(x, 'America/New_York')), ['2025-02-28', '2025-03-01']);
});

test('a case that says when it was decided is decided on the day it was here', () => {
  const zone = process.env.TZ; process.env.TZ = 'Asia/Bangkok'; const day = (at: string, input: any = {}) => (onItsDay({ input, expected: {}, at }).input as any)._decisionDate;
  try { assert.deepEqual(['2025-03-01T18:00:00Z', '2025-03-01T09:00:00Z', '2025-03-01', '2025-03-01T23:30:00', 'soon'].map(x => day(x)), ['2025-03-02', '2025-03-01', '2025-03-01', '2025-03-01', undefined]); assert.equal(day('2025-03-01T18:00:00Z', { _decisionDate: '2024-01-01' }), '2024-01-01'); }
  finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
});

test('a test case is named by the day of the request, never by its key: that may be a name or a citizen number', async () => {
  product(); const a = ann(); await sh.start('t1', {}, a); for (const key of ['Somchai Jaidee', '1234567890123']) await sh.record('t1', { key, at: '2025-03-01T09:30:00.000Z', input: { amount: 5 }, answer: { amount: 9 } });
  await sh.toCases('t1', { ids: db('shadowAnswer').map(x => x.id) }, a); const names = db('testCase').map(c => c.name); assert.equal(new Set(names).size, 2, 'two requests of one minute have two names');
  for (const n of names) { assert.match(n, /^Old system 2025-03-01 09:30 /); assert.doesNotMatch(n, /Somchai|Jaidee|1234567890123/); }
});

test('the usual headings of personal data are known, and ordinary columns stay readable', () => {
  // the same lists are in the tests of sim/agg.rs
  for (const k of ['เบอร์ติดต่อ', 'เลขบัตร', 'เลขที่บัตร', 'ผู้กู้', 'ผู้กู้ร่วม', 'บัตร ปชช.', 'วันเกิด', 'วัน/เดือน/ปีเกิด', 'Contact number', 'contact_no', 'ID no', 'ID No.', 'idNumber', 'Borrower', 'Co-borrower', 'Date of birth', 'birth_date', 'dateOfBirth', 'DOB', 'applicantName', 'customer name', 'home_phone', 'E-mail', 'Tel.', 'CUSTNAMEENG', 'NAMETHAI', 'ACCOUNTNOFROM', 'accountNumberTo', 'borrowerbirthdate', 'ผู้ขอสินเชื่อ', 'ผู้ขอสินเชื่อร่วม', 'ผู้ค้ำประกันสินเชื่อ', 'ผู้ขอกู้', 'ผู้ค้ำประกัน']) assert.equal(isPersonalKey(k), true, k);
  for (const k of ['Contact type', 'Account status', 'Account type', 'Borrower income', 'Borrower type', 'valid_number', 'Period no', 'hotel', 'ID type', 'วงเงิน', 'วันเกิดเหตุ', 'ประเภทบัตร', 'รายได้ผู้กู้', 'ประเภทผู้ค้ำประกัน']) assert.equal(isPersonalKey(k), false, k);
  // a borrower with fields of its own is looked at field by field
  const seen = maskRow({ borrower: { income: 5, name: 'x' }, Borrower: 'x', ผู้กู้: 'x' }, new Set()); assert.equal(seen.borrower.income, 5); for (const v of [seen.borrower.name, seen.Borrower, seen.ผู้กู้]) assert.notEqual(v, 'x');
});

test('a heading that was hidden before the lists grew is hidden still, and a value under it too', () => {
  // the test as it stood when the first cases were made: what it hid is nowhere shown later
  const before = (k: string) => /name|surname|idcard|citizen|nationalid|passport|phone|mobile|email|address|accountno|accountnumber|taxid/.test(k.toLowerCase().replace(/[^a-z0-9]/g, '')) || /(^|_|\b)tel($|_|\b)/i.test(k) || /ชื่อ|นามสกุล|โทร|มือถือ|อีเมล|ที่อยู่|ประชาชน|หนังสือเดินทาง|เลข(ที่)?บัญชี|ผู้เสียภาษี/.test(k.normalize('NFC').replace(/[\s_.-]/g, ''));
  const whose = ['', 'customer', 'applicant', 'co borrower', 'guarantor', 'product', 'branch', 'bank', 'cust'], what = ['name', 'name eng', 'names 2', 'surname', 'id card', 'citizen id', 'passport', 'phone', 'mobile no', 'tel', 'tel home', 'email', 'address', 'account no', 'account no from', 'account notes', 'account status', 'tax id', 'income', 'type', 'score'];
  const ways = [(w: string) => w, (w: string) => w.replace(/ /g, '_'), (w: string) => w.replace(/ /g, '').toUpperCase(), (w: string) => w.replace(/ (.)/g, (_m, c) => c.toUpperCase())];
  const thai = ['', 'ลูกค้า', 'ผู้กู้', 'ผู้กู้ร่วม', 'ผู้ขอสินเชื่อ', 'ผู้ค้ำประกันสินเชื่อ', 'สาขา', 'ผลิตภัณฑ์'].flatMap(w => ['ชื่อ', 'ชื่อ-นามสกุล', 'เบอร์โทร', 'มือถือ', 'อีเมล์', 'ที่อยู่', 'เลขประจำตัวประชาชน', 'หนังสือเดินทาง', 'เลขที่บัญชี', 'เลขผู้เสียภาษี', 'ประเภทสินเชื่อ', 'รายได้', 'อายุ', ''].map(x => `${x}${w}`)).filter(Boolean);
  const all = [...new Set([...whose.flatMap(w => what.flatMap(x => ways.map(f => f(`${w} ${x}`.trim())))), ...thai])], hidden = all.filter(before); assert.ok(all.length > 300 && hidden.length > 300, `${all.length} ${hidden.length}`);
  for (const k of hidden) assert.deepEqual([isPersonalKey(k), Object.values(maskRow({ [k]: 'x' }, new Set()))[0] === 'x', isPersonalKey(k, { a: 1 })], [true, false, true], k);
  assert.ok(all.filter(k => !isPersonalKey(k)).length > 50, 'ordinary columns stay readable');
});
