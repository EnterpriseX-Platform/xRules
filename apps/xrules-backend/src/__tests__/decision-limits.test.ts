// npx tsx --test src/__tests__/decision-limits.test.ts
// Limits of a product and of a whole project: only what somebody else approved is applied, to every way a product is decided; whoever may
// not change or see one of its products cannot reach it; one that cannot be worked out gives no decision.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as limits from '../platform/limits.js';
import { compileTopic, runTopic } from '../platform/topic-run.js';
import { aggregateSlice } from '../platform/sim-agg.js';
import { recordDecision } from '../platform/decision-record.js';
import { ranOn } from '../platform/ran-on.js';
import { forgetEnvironments } from '../platform/units.js';

const any: any = prisma; let kept: any[] = [];
for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async (sql: any, ...args: any[]) => (typeof sql === 'string' && sql.includes('SELECT e."createdAt" AS at') && args[0] === 't1' ? kept : []), configurable: true });   // no database is reached
{ const make = any.auditLog.create; Object.assign(any.auditLog, { create: (a: any) => make({ ...a, data: { createdAt: new Date(), ...a.data } }) }); }
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) Object.assign(any[t], { groupBy: async (a: any) => { const m = new Map<string, number>(); for (const r of await any[t].findMany({ where: a.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return [...m].map(([id, version]) => ({ [k]: id, _max: { version } })); } });

const at = { createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) };
const row = (id: string) => db('decisionLimit').find(l => l.id === id); const settings = (o: any) => { const w = db('workspace').find(x => x.id === 'ws1'); w.settings = { ...w.settings, ...o }; };
const topic = (id: string, projectId: string, product: string) => { db('topic').push({ id, projectId, name: `The ${product}`, product, shape: 'questions', stages: null, settings: null, deletedAt: null, approvedVersion: 0, ...at });
  const definition = { lines: [{ name: 'DSR', expr: 'debt / income' }] }; db('rule').push({ id: `r-${id}`, projectId, slug: `r-${id}`, name: 'Ratio', type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition, createdById: 'x', locked: false, library: false, topicId: id, libraryRef: null, reviewState: null, ...at });
  db('ruleVersion').push({ id: `v-${id}`, ruleId: `r-${id}`, version: 1, status: 'PUBLISHED', definition, inputSchema: null, outputSchema: null, ruleVariables: null, ...at }); };
const refused = (status: number, words: RegExp) => (e: any) => { assert.match(e.message, words); assert.equal(e.statusCode, status, e.message); return true; };
const served = async (input: any = OVER, id = 't1') => runTopic(id, input, { serve: true, scorecards: false });
const OVER = { income: 1000, debt: 700 }, UNDER = { income: 1000, debt: 100 };
let P: Record<string, any>;
beforeEach(() => {
  reset(); forgetEnvironments(); kept = []; process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV; settings({ requireApproval: true });
  P = Object.fromEntries(['cp', 'pa', 'both', 'gold', 'goldpa', 'silver'].map(k => [k, person(k)]));
  setTeams([{ name: 'Credit Policy', members: ['cp', 'both'] }, { name: 'Policy Approver', members: ['pa', 'both'] }, { id: 'silver', name: 'Silver team', members: ['silver'], products: ['Silver Card'], rights: { products: ['view', 'edit'] } },
    { id: 'gold', name: 'Gold team', members: ['gold'], products: ['Gold Card'], rights: { products: ['view', 'edit', 'submit'] } }, { id: 'goldpa', name: 'Gold approvers', members: ['goldpa'], products: ['Gold Card'], rights: { products: ['view', 'approve'] } }] as any);
  topic('t1', 'p1', 'Gold Card'); topic('t2', 'p1', 'Silver Card'); topic('t9', 'p2', 'Loan');
  for (const path of ['income', 'debt']) db('vocabularyTerm').push({ id: `w-${path}`, projectId: 'p1', term: path, path, type: 'number', deletedAt: null, aggregate: null, ...at });
  for (const [code, outcome] of [['L1', 'Decline'], ['L2', 'Refer'], ['A1', 'Approve']]) db('reasonCode').push({ id: `rc-${code}`, projectId: 'p1', code, text: `Text ${code}`, outcome, result: null, priority: 5, deletedAt: null, ...at });
});
const enforce = (o: any = {}) => ({ projectId: 'p1', topicId: 't1', name: 'Highest DSR', when: 'DSR > 0.6', effect: 'enforce', reasonCode: 'L1', ...o });
const live = async (d: any, by = P.cp) => { const l = await limits.create(d, by); const s: any = await limits.submit(l.id, undefined, by); await gov.decide(s.reviewId, 'APPROVED', undefined, P.pa); return l.id; };

// ---------------------------------------------------------------- approval
test('a limit counts once somebody else approved it, for every way the product is decided', async () => {
  const l = await limits.create(enforce(), P.cp); assert.deepEqual([l.state, l.version, l.mayEdit, l.warnings, l.product], ['Draft', 0, true, [], 'Gold Card']);
  assert.equal((await served()).output.outcome, 'Approve');
  const s: any = await limits.submit(l.id, 'please', P.cp); assert.equal((await limits.list('p1', 't1', P.cp)).rows[0].state, 'Waiting');
  await assert.rejects(limits.update(l.id, { when: 'DSR > 0.9' }, P.cp), refused(409, /waiting for approval and cannot be changed/)); await assert.rejects(limits.remove(l.id, P.cp), refused(409, /waiting/)); await assert.rejects(limits.submit(l.id, undefined, P.cp), refused(409, /waiting/));
  await assert.rejects(gov.decide(s.reviewId, 'APPROVED', undefined, P.cp), refused(403, /not an approver/)); assert.equal((await served()).output.outcome, 'Approve');
  await gov.decide(s.reviewId, 'APPROVED', undefined, P.pa); const is = (await limits.list('p1', undefined, P.cp)).rows[0]; assert.deepEqual([is.state, is.version, is.draft], ['Live', 1, null]);
  const of = (r: any) => [r.output.outcome, r.output.reason, r.output.reasons]; const want = ['Decline', 'L1', ['L1']];
  assert.deepEqual(of(await served()), want); assert.deepEqual(of(await runTopic('t1', OVER)), want); assert.deepEqual(of(await (await compileTopic('t1')).decide(OVER)), want);
  assert.equal((await served(UNDER)).output.outcome, 'Approve'); assert.equal((await served(OVER, 't2')).output.outcome, 'Approve');
  assert.deepEqual(db('auditLog').filter(a => a.action.startsWith('limit.')).map(a => [a.action, a.resource, a.resourceId]), [['limit.create', 'limit', l.id], ['limit.live', 'limit', l.id]]);
});
test('a change waits while the approved limit goes on, and can be taken back', async () => {
  const id = await live(enforce()); const l = await limits.update(id, { when: 'DSR > 0.9' }, P.cp); assert.equal(l.state, 'Live with changes'); assert.equal((await served()).output.outcome, 'Decline');
  assert.equal((await limits.discard(id, P.cp)).state, 'Live'); assert.equal(row(id).live.when, 'DSR > 0.6'); await assert.rejects(limits.discard(id, P.cp), refused(400, /no change/)); await assert.rejects(limits.submit(id, undefined, P.cp), refused(400, /nothing to approve/));
  await limits.update(id, { when: 'DSR > 0.9' }, P.cp); const s: any = await limits.submit(id, undefined, P.cp); await gov.decide(s.reviewId, 'APPROVED', undefined, P.pa); assert.equal((await served()).output.outcome, 'Approve'); assert.equal(row(id).version, 2);
});
test('a change does not move a limit: another product or project is refused, its own may be sent along', async () => {
  const l = await limits.create(enforce(), P.cp); const before = structuredClone(row(l.id));
  for (const d of [{ topicId: 't2' }, { topicId: null }, { topicId: '' }, { projectId: 'p2' }, { projectId: 'p2', topicId: 't9' }]) await assert.rejects(limits.update(l.id, { ...d, when: 'DSR > 0.9' }, P.cp), refused(400, /cannot be moved/));
  assert.deepEqual(row(l.id), before); assert.equal((await limits.update(l.id, { projectId: 'p1', topicId: 't1', when: 'DSR > 0.9' }, P.cp)).draft.when, 'DSR > 0.9');
});
test('whoever wrote it does not approve it, whoever sent it', async () => {
  const l = await limits.create(enforce(), P.both); const s: any = await limits.submit(l.id, undefined, P.cp);
  await assert.rejects(gov.decide(s.reviewId, 'APPROVED', undefined, P.both), refused(409, /you changed this/)); await gov.decide(s.reviewId, 'APPROVED', undefined, P.pa);
  await limits.update(l.id, { name: 'DSR at most 60%' }, P.cp); const t: any = await limits.submit(l.id, undefined, P.cp); await gov.decide(t.reviewId, 'APPROVED', undefined, P.both); assert.equal(row(l.id).live.name, 'DSR at most 60%');
});
test('one that changed after it was sent is not approved, and one that cannot go live leaves nothing half done', async () => {
  const l = await limits.create(enforce(), P.cp); const s: any = await limits.submit(l.id, undefined, P.cp); const was = row(l.id).draft; row(l.id).live = null; row(l.id).draft = { ...was, when: 'DSR > 5' };
  await assert.rejects(gov.decide(s.reviewId, 'APPROVED', undefined, P.pa), refused(409, /changed after it was submitted/)); row(l.id).draft = was;
  const update = any.decisionLimit.update; any.decisionLimit.update = async (a: any) => { await update(a); any.decisionLimit.update = update; throw new Error('gone'); };
  const error = console.error; console.error = () => {}; try { await assert.rejects(gov.decide(s.reviewId, 'APPROVED', undefined, P.pa), refused(409, /still waits/)); } finally { console.error = error; any.decisionLimit.update = update; }
  assert.deepEqual([row(l.id).live ?? null, row(l.id).version, row(l.id).draft.when, db('reviewRequest')[0].status], [null, 0, 'DSR > 0.6', 'PENDING']);
});
test('sent back it stays a draft; without approvals in the organization it is live at once', async () => {
  const l = await limits.create(enforce(), P.cp); const s: any = await limits.submit(l.id, undefined, P.cp); await gov.decide(s.reviewId, 'REJECTED', 'too low', P.pa); assert.equal((await limits.list('p1', undefined, P.cp)).rows[0].state, 'Draft'); assert.equal((await served()).output.outcome, 'Approve');
  settings({ requireApproval: false }); assert.deepEqual(await limits.submit(l.id, undefined, P.cp), { live: true }); assert.equal((await served()).output.outcome, 'Decline');
});
test('one that is live ends with an approval; one that never was goes at once', async () => {
  const l = await limits.create(enforce({ name: 'Never live' }), P.cp); assert.deepEqual(await limits.remove(l.id, P.cp), { removed: true }); assert.deepEqual((await limits.list('p1', undefined, P.cp)).rows, []);
  const id = await live(enforce()); const r = await limits.remove(id, P.cp); assert.equal(r.removed, false); assert.equal((await served()).output.outcome, 'Decline'); assert.equal(db('reviewRequest').find(x => x.id === r.reviewId).title, 'End Highest DSR');
  await gov.decide(r.reviewId!, 'APPROVED', undefined, P.pa); assert.equal((await served()).output.outcome, 'Approve'); assert.equal((await limits.list('p1', undefined, P.cp)).rows[0].state, 'Ended'); assert.equal(db('auditLog').some(a => a.action === 'limit.end'), true);
  assert.deepEqual(await limits.remove(id, P.cp), { removed: true });
});
test('one that starts later is not applied before', async () => {
  const id = await live(enforce({ startsAt: '2999-01-01' })); assert.equal((await limits.list('p1', undefined, P.cp)).rows[0].state, 'Starts later'); assert.equal((await served()).output.outcome, 'Approve');
  assert.match(row(id).live.startsAt, /^(2998-12-31|2999-01-01)T/); for (const startsAt of ['2025-02-31', 'soon']) await assert.rejects(limits.update(id, { startsAt }, P.cp), refused(400, /not a date/));
});
test('a limit that is live is not put off: nothing would count until the later day', async () => {
  const id = await live(enforce()); await assert.rejects(limits.update(id, { startsAt: '2999-01-01' }, P.cp), refused(400, /is live, and with a later start it would not count until then/)); assert.equal(row(id).draft ?? null, null);
  // one that has not started yet is moved; when it starts while the change waits, the approval does not take it away again
  const next = await live(enforce({ name: 'Next', when: 'DSR > 0.1', startsAt: '2999-01-01' })); await limits.update(next, { startsAt: '2999-06-01' }, P.cp); const s: any = await limits.submit(next, undefined, P.cp);
  row(next).live = { ...row(next).live, startsAt: '2020-01-01T00:00:00.000Z' }; const error = console.error; console.error = () => {}; try { await assert.rejects(gov.decide(s.reviewId, 'APPROVED', undefined, P.pa), /would not count until then/); } finally { console.error = error; }
  assert.equal(row(next).live.startsAt, '2020-01-01T00:00:00.000Z'); assert.equal((await served(UNDER)).output.outcome, 'Approve'); assert.equal((await served({ income: 1000, debt: 200 })).output.outcome, 'Decline');
});
test('one that ended and is written again is a draft', async () => {
  const id = await live(enforce()); const r = await limits.remove(id, P.cp); await gov.decide(r.reviewId!, 'APPROVED', undefined, P.pa);
  assert.equal((await limits.update(id, { when: 'DSR > 0.9' }, P.cp)).state, 'Draft'); assert.equal((await served()).output.outcome, 'Approve'); assert.equal((await limits.discard(id, P.cp)).state, 'Ended');
});

// ---------------------------------------------------------------- who
test('a limit of the whole project needs the right on each of its products', async () => {
  await assert.rejects(limits.create(enforce({ topicId: null }), P.gold), refused(403, /./)); const mine = await limits.create(enforce(), P.gold); assert.equal(mine.mayEdit, true);
  const all = await limits.create(enforce({ topicId: null, name: 'Everywhere' }), P.cp); const s: any = await limits.submit(all.id, undefined, P.cp);
  await assert.rejects(gov.decide(s.reviewId, 'APPROVED', undefined, P.goldpa), refused(403, /not an approver/)); assert.deepEqual((await gov.pending('p1', P.goldpa)).toDecide, []); assert.equal((await gov.pending('p1', P.pa)).toDecide.length, 1);
  await assert.rejects(gov.submit({ targetType: 'limit', targetId: all.id }, P.gold), refused(403, /./)); await assert.rejects(limits.update(all.id, { name: 'x' }, P.gold), refused(403, /./));
  await gov.decide(s.reviewId, 'APPROVED', undefined, P.pa); for (const id of ['t1', 't2']) assert.equal((await served(OVER, id)).output.outcome, 'Decline', id);
  const own: any = await limits.submit(mine.id, undefined, P.gold); await gov.decide(own.reviewId, 'APPROVED', undefined, P.goldpa); assert.equal(row(mine.id).version, 1);
});
test('nobody reaches one of another project, organization, or of a product they may not see', async () => {
  const l = await limits.create(enforce(), P.cp); const other: any = { userId: 'far', email: 'far@y', tenantId: 'other', tenant: { id: 'ws2', slug: 'other', role: 'OWNER' } }; db('user').push({ id: 'far', email: 'far@y' }); db('workspaceMember').push({ id: 'm-far', workspaceId: 'ws2', userId: 'far', role: 'OWNER', createdAt: new Date() });
  await assert.rejects(limits.list('p1', undefined, other), refused(404, /./)); for (const f of [() => limits.update(l.id, { name: 'x' }, other), () => limits.remove(l.id, other), () => limits.submit(l.id, undefined, other), () => limits.discard(l.id, other), () => limits.update('nothing', {}, P.cp)]) await assert.rejects(f(), refused(404, /Limit/));
  await assert.rejects(limits.create(enforce({ topicId: 't9' }), P.cp), refused(404, /Product/)); await assert.rejects(limits.list('p1', 't9', P.cp), refused(404, /Product/)); await assert.rejects(limits.tryLimit(enforce({ topicId: 't9' }), P.cp), refused(404, /Product/));
  assert.deepEqual((await limits.list('p1', undefined, P.silver)).rows, []); await assert.rejects(limits.update(l.id, { name: 'x' }, P.silver), refused(403, /./));
});

// ---------------------------------------------------------------- what is written
test('what makes no sense is refused when it is written', async () => {
  const no = (o: any, words: RegExp) => assert.rejects(limits.create(enforce(o), P.cp), refused(400, words));
  await no({ name: ' ' }, /a name/); await no({ when: '' }, /Say when/); await no({ when: 'DSR >' }, /not finished/); await no({ when: 'DSR > max of this product' }, /cannot read a setting/); await no({ effect: 'maybe' }, /record or enforce/);
  await no({ reasonCode: null }, /Choose the reason/); await no({ reasonCode: 'A1' }, /outcome of A1 is "Approve"/); await no({ reasonCode: 'nope' }, /not a reason/); await no({ owner: 'stranger' }, /not a member/);
  db('topic').find(t => t.id === 't1').settings = { noReason: { outcome: 'Standard' } }; db('reasonCode').push({ id: 'rc-S', projectId: 'p1', code: 'S1', text: 'S', outcome: 'Standard', priority: 5, deletedAt: null }); await no({ reasonCode: 'S1' }, /The Gold Card answers when nothing speaks against it/);
  await limits.create(enforce(), P.cp); await no({ name: 'highest dsr' }, /limit named "highest dsr" already/);
  assert.match((await limits.create(enforce({ name: 'b', when: 'nobody > 1' }), P.cp)).warnings[0], /"nobody" is not a data field/);
});
test('the approver reads what the limit would have done lately, counted by the server', async () => {
  const past = (input: any, output: any) => ({ at: new Date(), input, output }); kept = [past(OVER, { outcome: 'Approve', DSR: 0.7 }), past({ query: {}, params: {}, body: UNDER }, { __apiResponse: true, body: { outcome: 'Approve', outputs: { DSR: 0.1 } } }), past(OVER, { outcome: 'Reject', DSR: 0.8 }), past(OVER, { outcome: 'Approve' })];
  const l = await limits.create(enforce({ topicId: null }), P.cp); const s: any = await limits.submit(l.id, undefined, P.cp); const said = db('reviewRequest').find(r => r.id === s.reviewId).evidence.limit;
  assert.deepEqual([said.checked, said.over, said.turned], [3, 2, 1]); assert.deepEqual(said.products.map((p: any) => [p.topicId, p.checked]), [['t1', 3], ['t2', 0]]);
  assert.deepEqual((await limits.tryLimit(enforce({ when: 'DSR > 0.75' }), P.cp)).over, 1);
  const unread = await limits.tryLimit(enforce({ when: 'DSR > 0.75 or note' }), P.cp); assert.deepEqual([unread.checked, unread.over, unread.failed], [0, 0, 0]);   // "note" is in no record
  kept = kept.map(x => ({ ...x, input: { ...(x.input.body || x.input), note: 'later' } })); const open = await limits.tryLimit(enforce({ when: 'DSR > 0.75 or note' }), P.cp); assert.deepEqual([open.checked, open.over, open.failed], [1, 1, 2]);
  await gov.submit({ targetType: 'limit', targetId: l.id, evidence: { limit: { checked: 9, over: 0, turned: 0 } } }, P.cp); assert.equal(db('reviewRequest').at(-1).evidence.limit.over, 2);
});
test('who may not see what decisions were made on cannot count it with a limit', async () => {
  setTeams([{ name: 'Credit Policy', members: ['cp'], rights: { products: ['view', 'edit', 'submit', 'pii'] } }, { name: 'Makers', members: ['gold'], rights: { products: ['view', 'edit', 'submit'] } }] as any, { areas: [], labels: {}, removed: [], actions: [{ key: 'pii', label: 'See inputs', capabilities: ['view_inputs'] }] } as any);
  kept = [{ at: new Date(), input: OVER, output: { outcome: 'Approve', DSR: 0.7 } }, { at: new Date(), input: { ...OVER, DSR: 0.9 }, output: { outcome: 'Approve' } }]; const over = (when: string, by = P.gold) => limits.tryLimit(enforce({ when }), by).then(r => [r.checked, r.over]);
  assert.deepEqual(await over('income < 2000', P.cp), [2, 2]); for (const when of ['income < 2000', 'DSR > 0.6 and income < 2000', 'ISBLANK(income)', 'note > 1']) await assert.rejects(over(when), refused(403, /which you may not see/));
  assert.deepEqual(await over('DSR > 0.6'), [1, 1], 'results only, and only from the answer');
  // the request goes out all the same, without the counts
  const l = await limits.create(enforce({ when: 'income < 2000' }), P.gold); const s: any = await limits.submit(l.id, undefined, P.gold); assert.equal(db('reviewRequest').find(r => r.id === s.reviewId).evidence?.limit, undefined);
});

// ---------------------------------------------------------------- when it runs
test('an enforced limit that cannot be worked out gives no decision, and names the limit', async () => {
  const id = await live(enforce()); row(id).live = { ...row(id).live, when: '"high"' };
  await assert.rejects(served(), (e: any) => { assert.equal(e.code, 'STEP_FAILED'); assert.match(e.message, /step "Limits" failed \(the limit "Highest DSR" can't be worked out/); return true; });
  // the rows of a simulation or a batch of a draft too, as the engine does; the Studio shows it in the trace of one case
  await assert.rejects((await compileTopic('t1')).decide(OVER), (e: any) => e.code === 'STEP_FAILED' && e.trace.length > 1);
  const spec: any = { approve: ['Approve'], segments: [], mask: [], samplesPerSlice: 5 }; const c = await compileTopic('t1'); const { agg } = await aggregateSlice(spec, c, await compileTopic('t1', { limits: [] }), [OVER, UNDER], 0);
  assert.deepEqual([agg.v[0].errors, agg.v[0].outcomes, agg.v[0].approved, agg.v[1].errors, agg.v[1].approved], [2, { '(error)': 2 }, 0, 0, 2]);
  assert.match((await runTopic('t1', OVER)).trace.at(-1).error, /can't be worked out/);
  row(id).live = { ...row(id).live, effect: 'record' }; assert.equal((await served()).output.outcome, 'Approve'); assert.equal((await (await compileTopic('t1')).decide(OVER)).output.outcome, 'Approve');
});
test('the record of the decision names the limits and keeps every step', async () => {
  const noted = await live(enforce({ name: 'Noted', effect: 'record', reasonCode: null, when: 'DSR > 0.5' })), id = await live(enforce());
  for (const input of [OVER, UNDER]) { const r: any = await served(input); await recordDecision({ topicId: 't1', projectId: 'p1', input, ms: 1, output: r.output, trace: r.trace }); }
  const [over, under] = db('execution'); assert.deepEqual([[...over.lineage.limits].sort(), over.lineage.turnedBy, over.traceFull], [[noted, id].sort(), id, true]); assert.equal('limits' in under.lineage, false); assert.equal(JSON.stringify(over.output).includes('Highest DSR'), false);
});
test('results of test cases are of before only when an enforced limit changed', async () => {
  const mark = async () => JSON.stringify(await (await ranOn('topic', 't1'))!.marks(OVER)); const none = await mark();
  await live(enforce({ name: 'Noted', effect: 'record', reasonCode: null })); assert.equal(await mark(), none);
  const id = await live(enforce()); const one = await mark(); assert.notEqual(one, none); await limits.update(id, { when: 'DSR > 0.9' }, P.cp); assert.equal(await mark(), one);
});
test('a product loaded for many rows is held to the limits of that moment, in every row', async () => {
  const id = await live(enforce()); const c = await compileTopic('t1', { serve: true }); row(id).live = { ...row(id).live, when: 'DSR > 0.9' };
  for (const product of ['Gold Card', 'Another']) assert.equal((await c.decide({ ...OVER, product })).output.outcome, 'Decline', product);
});
test('a caller cannot switch a limit off with a field named like its condition', async () => {
  await live(enforce()); assert.equal((await served({ ...OVER, 'DSR > 0.6': false })).output.outcome, 'Decline');
});
test('a simulation keeps the limits it was started with', async () => {
  await live(enforce()); const now = await limits.limitsFor('p1', 't1'); const old = [{ ...now[0], when: 'DSR > 0.9' }];
  assert.equal((await (await compileTopic('t1', { limits: old })).decide(OVER)).output.outcome, 'Approve'); assert.equal((await (await compileTopic('t1', { limits: [] })).decide(OVER)).output.outcome, 'Approve');
});
