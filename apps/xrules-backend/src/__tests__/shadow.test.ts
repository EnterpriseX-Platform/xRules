// npx tsx --test src/__tests__/shadow.test.ts
// A product beside the system it replaces: what counts as the same answer, what is kept, and who may do what.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import * as sh from '../platform/shadow.js';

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
