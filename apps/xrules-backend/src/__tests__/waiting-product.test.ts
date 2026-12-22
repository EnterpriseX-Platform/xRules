// npx tsx --test src/__tests__/waiting-product.test.ts
// A product that waits for approval: its page asks who has to act, and whoever is about to change a reason, a word or a list is told
// which waiting products have to be sent again. The edit itself is never refused; what is told is what the approval then says.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as live from '../platform/product-live.js';
import * as reasons from '../platform/reasons.js';
import * as words from '../platform/vocabulary.js';
import * as sets from '../platform/value-sets.js';
import { waitsOn } from '../platform/journey.js';
import { sentAgain } from '../platform/sent-again.js';
import { runTopic } from '../platform/topic-run.js';

for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign((prisma as any)[t], { groupBy: async (a: any) => {
  const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version));
  return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });
{ const make = prisma.reviewRequest.create as any; Object.assign(prisma.reviewRequest, { create: (a: any) => make({ ...a, data: { status: 'PENDING', ...a.data } }) }); }

const now = () => ({ createdAt: new Date(), updatedAt: new Date() }); const row = (t: string, id: string) => db(t).find(r => r.id === id);
const table = (code: string, o: any = {}) => ({ hitPolicy: 'EVALUATE_ALL', inputs: [{ id: 'i', name: o.on || 'score', type: 'number' }], outputs: [{ id: 'o', name: 'reasons' }], rules: [{ id: 'r', inputs: [o.when || '< 500'], outputs: [code], reasons: [code] }] });
function product(id: string, name: string, definition: any) {
  db('topic').push({ id, projectId: 'p1', name, product: name, shape: 'steps', stages: [{ id: 'a', name: 'Policy', items: [`${id}-r`] }], settings: null, deletedAt: null, approved: { before: '2026-01-01T00:00:00.000Z' }, approvedVersion: 0, ...now() });
  db('rule').push({ id: `${id}-r`, projectId: 'p1', slug: `${id}-r`, name: `${id}-r`, type: 'DECISION_TABLE', status: 'PUBLISHED', version: 1, tags: [], definition, createdById: 'cp', locked: false, library: false, topicId: id, libraryRef: null, reviewState: null, ...now() });
  db('ruleVersion').push({ id: `v-${id}`, ruleId: `${id}-r`, version: 1, status: 'PUBLISHED', definition: structuredClone(definition), inputSchema: null, outputSchema: null, ruleVariables: null, ...now() });
}
const reason = (code: string, outcome: string) => db('reasonCode').push({ id: `rc-${code}`, projectId: 'p1', code, text: `Reason ${code}`, outcome, result: null, priority: 1, deletedAt: null, ...now() });
const ask = (id: string) => runTopic(id, { score: 100, occ: '1' }, { serve: true, scorecards: false });
const send = async (id: string) => { await ask(id); const t = row('topic', id); t.settings = { noReason: { outcome: 'Refer' } }; return gov.submit({ targetType: 'topic', targetId: id }, cp); };
const names = (xs: { name: string }[]) => xs.map(x => x.name);
let cp: any, appr: any, arch: any, risk: any;

beforeEach(() => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV;
  [cp, appr, arch, risk] = ['cp', 'appr', 'arch', 'risk'].map(x => person(x));
  setTeams([['Credit Policy', 'cp'], ['Policy Approver', 'appr'], ['Architecture', 'arch'], ['Risk Modeling', 'risk']].map(([name, m]) => ({ name, members: [m] })));
  const w = row('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: true };
  reason('M001', 'Decline'); reason('Z999', 'Decline');
  db('valueSet').push({ id: 'vs', projectId: 'p1', name: 'Occupations', rows: [{ code: '1', label: 'One' }], groups: { risky: ['1'] }, columns: [], version: 1, deletedAt: null, ...now() });
  db('vocabularyTerm').push({ id: 'w', projectId: 'p1', term: 'Occupation', path: 'occ', type: 'text', values: [], aggregate: null, valueSetId: 'vs', deletedAt: null, ...now() });
  product('t1', 'Gold Card', table('M001')); product('t2', 'Silver Card', table('M001', { on: 'occ', when: 'GROUP: risky' }));
});
const m001 = { id: 'rc-M001', code: 'M001', text: 'Reason M001', outcome: 'Decline', priority: 1 };

test('who has to act: the teams by name, "you" for an approver, and who sent it or an administrator may withdraw', async () => {
  assert.equal(await waitsOn('topic', 't1', cp), null);
  const { id } = await send('t1');
  const mine = (await waitsOn('topic', 't1', cp))!; assert.deepEqual([mine.id, mine.waitingOn, mine.mayWithdraw], [id, 'Policy Approver', true]);
  const theirs = (await waitsOn('topic', 't1', appr))!; assert.deepEqual([theirs.waitingOn, theirs.mayWithdraw], ['you', false]);
  assert.equal((await waitsOn('topic', 't1', risk))!.waitingOn, 'Policy Approver');
  assert.equal((await waitsOn('topic', 't1', person('boss', 'ADMIN')))!.mayWithdraw, true);
  const stranger = person('stranger'); Object.assign(row('workspaceMember', 'm-stranger'), { workspaceId: 'ws2' }); await assert.rejects(waitsOn('topic', 't1', { ...stranger, tenantId: 'other', tenant: { id: 'ws2', slug: 'other', role: 'MEMBER' } }), (e: any) => [403, 404].includes(e.statusCode));
});
test('changed since it was sent: nobody can approve it, so who sent it has to act', async () => {
  const { id } = await send('t1'); assert.equal((await waitsOn('topic', 't1', appr))!.changed, false); await reasons.save({ ...m001, projectId: 'p1', outcome: 'Refer' }, arch);
  const of = async (u: any) => { const w = (await waitsOn('topic', 't1', u))!; return [w.changed, w.waitingOn, w.mayWithdraw]; };
  assert.deepEqual([await of(appr), await of(cp)], [[true, 'cp@x', false], [true, 'you', true]]); assert.equal((await gov.gate(id, appr)).canApprove, false);
  await gov.withdraw(id, undefined, cp); await gov.submit({ targetType: 'topic', targetId: 't1' }, cp); assert.deepEqual(await of(appr), [false, 'you', false]);
});
test('an approver who made the rule, or changed it, is not told that it is their turn', async () => {
  const r = row('rule', 't1-r'); Object.assign(r, { status: 'DRAFT', createdById: 'appr', definition: table('Z999') }); const log = db('auditLog'); const turn = async (u: any) => (await waitsOn('rule', 't1-r', u))!.waitingOn;
  await gov.submit({ targetType: 'rule', targetId: 't1-r' }, cp); assert.equal(await turn(appr), 'Policy Approver');
  const other = person('appr2'); row('workspace', 'ws1').settings.access.teams.find((t: any) => t.name === 'Policy Approver').members.push('appr2'); assert.equal(await turn(other), 'you');
  log.push({ id: 'edit', workspaceId: 'ws1', userId: 'appr2', action: 'rule.update', resource: 'rule', resourceId: 't1-r', details: { projectId: 'p1', fields: ['definition'] }, createdAt: new Date() }); assert.equal(await turn(other), 'Policy Approver');
});
test('a list that a waiting rule reads was changed: the rule has to be sent again', async () => {
  const r = row('rule', 't2-r'); Object.assign(r, { status: 'DRAFT', definition: table('Z999', { on: 'occ', when: 'GROUP: risky' }) }); await gov.submit({ targetType: 'rule', targetId: 't2-r' }, cp); assert.equal((await waitsOn('rule', 't2-r', appr))!.waitingOn, 'you');
  await sets.saveSet({ projectId: 'p1', id: 'vs', name: 'Occupations', rows: [{ code: '1', label: 'One' }, { code: '2', label: 'Two' }], groups: { risky: ['1', '2'] } }, arch); assert.deepEqual([(await waitsOn('rule', 't2-r', appr))!.waitingOn, (await waitsOn('rule', 't2-r', cp))!.waitingOn], ['cp@x', 'you']);
});
test('a reason a waiting product reads: told before saving, saved all the same, and the approval then refuses', async () => {
  const { id } = await send('t1');
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', reasons: [{ ...m001, outcome: 'Refer' }] }, arch)), ['Gold Card']);
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', reasons: [{ id: 'rc-M001', removed: true }] }, arch)), ['Gold Card']);
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', import: true, reasons: [{ code: 'M001', text: 'x', outcome: 'Refer' }] }, arch)), ['Gold Card']);
  // nothing the product reads changes: nobody is told
  assert.deepEqual(await sentAgain({ projectId: 'p1', reasons: [m001] }, arch), []);
  assert.deepEqual(await sentAgain({ projectId: 'p1', reasons: [{ ...m001, id: 'rc-Z999', code: 'Z999', outcome: 'Refer' }] }, arch), []);
  assert.equal(row('reasonCode', 'rc-M001').outcome, 'Decline');
  await reasons.save({ ...m001, projectId: 'p1', outcome: 'Refer' }, arch); assert.equal(row('reasonCode', 'rc-M001').outcome, 'Refer');
  await assert.rejects(live.approveProduct('t1', id, appr), /changed after this approval was asked for/);
});
test('an edit that names no product leaves the approval possible', async () => {
  const { id } = await send('t1'); assert.deepEqual(await sentAgain({ projectId: 'p1', reasons: [{ ...m001, id: 'rc-Z999', code: 'Z999', outcome: 'Refer' }] }, arch), []);
  await reasons.save({ id: 'rc-Z999', projectId: 'p1', code: 'Z999', text: 'Reason Z999', outcome: 'Refer', priority: 1 }, arch);
  await live.approveProduct('t1', id, appr);
});
test('a list: only the product that decides by it, also when one value is added to the list of a word', async () => {
  await send('t1'); const { id } = await send('t2'); const list = { id: 'vs', name: 'Occupations', rows: [{ code: '1', label: 'One' }, { code: '2', label: 'Two' }], groups: { risky: ['1', '2'] } };
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', lists: [list] }, arch)), ['Silver Card']);
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', lists: [{ id: 'vs', removed: true }] }, arch)), ['Silver Card']);
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', values: [{ path: 'occ', value: '2' }] }, arch)), ['Silver Card']);
  assert.deepEqual(await sentAgain({ projectId: 'p1', values: [{ path: 'occ', value: '1' }] }, arch), []);
  await sets.saveSet({ projectId: 'p1', ...list }, arch); await assert.rejects(live.approveProduct('t2', id, appr), /changed after this approval was asked for/);
});
test('a data field a waiting product reads: naming it, removing it and an import are told', async () => {
  const { id } = await send('t1'); const word = { term: 'Score', path: 'score', type: 'number' };
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', words: [word] }, arch)), ['Gold Card']);
  assert.deepEqual(names(await sentAgain({ projectId: 'p1', import: true, words: [word, { term: 'Other', path: 'other', type: 'text' }] }, arch)), ['Gold Card']);
  assert.deepEqual(await sentAgain({ projectId: 'p1', words: [{ term: 'Other', path: 'other', type: 'text' }] }, arch), []);
  await words.upsertTerm({ projectId: 'p1', ...word } as any, arch); await assert.rejects(live.approveProduct('t1', id, appr), /changed after this approval was asked for/);
});
test('nothing waits: nobody is told; another organization gets no answer', async () => {
  assert.deepEqual(await sentAgain({ projectId: 'p1', reasons: [{ ...m001, outcome: 'Refer' }] }, arch), []);
  await assert.rejects(sentAgain({ projectId: 'x1', reasons: [] }, arch));
});
test('nothing new comes into a product that waits, by any way in; the one beside it still takes it', async () => {
  const { createRule } = await import('../services/rules.service.js'); const { createFlow } = await import('../services/flows.service.js'); const lib = await import('../platform/library.js');
  db('rule').push({ ...structuredClone(row('rule', 't2-r')), id: 'li', slug: 'li', name: 'Shared', topicId: null, library: true }); db('ruleVersion').push({ ...structuredClone(row('ruleVersion', 'v-t2')), id: 'v-li', ruleId: 'li' });
  const make = prisma.flow.create as any; Object.assign(prisma.flow, { create: (x: any) => make({ ...x, data: { status: 'DRAFT', ...x.data } }) });      // the database fills this in
  await send('t1'); const n = [db('rule').length, db('flow').length]; const locked = (e: any) => e.code === 'LOCKED_PENDING_APPROVAL' && e.statusCode === 409;
  const rule = (t: string) => createRule({ name: 'Extra', project_id: 'p1', type: 'DECISION_TABLE', topic_id: t } as any, cp); const flow = (t: string) => createFlow({ name: 'Step', projectId: 'p1', kind: 'DECISION', topicId: t } as any, cp); const use = (t: string) => lib.reference({ topicId: t, itemId: 'li' }, cp);
  for (const way of [rule, flow, use]) await assert.rejects(way('t1'), locked); assert.deepEqual([db('rule').length, db('flow').length], n);
  for (const way of [rule, flow, use]) assert.ok((await way('t2')).id);
});
