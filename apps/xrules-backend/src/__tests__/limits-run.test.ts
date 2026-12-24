// npx tsx --test src/__tests__/limits-run.test.ts
// Limits on one answer: what counts as broken, when an enforced one changes the decision, and what its condition may read.
// The rows of "one answer" are repeated for the rules engine in apps/xrules-engine/src/sim/limits.rs: both have to say the same.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCalc } from '../services/execute.service.js';
import { sentAs, type OutcomeRow } from '../platform/topic-run.js';
import { applyLimits, enforcedMark, inForce, isApproval, limitsIn, needsOf, ranksOf, unplaced, type Limit, type LimitReason } from '../platform/limits-run.js';
import { assertReadable, limitsStep, readsOf } from '../platform/limit-words.js';

const words = (o: any = {}): any => Object.assign(['income', 'loan', 'birth', 'app.net pay', '@debt'], { types: { income: 'number', loan: 'number', birth: 'date', 'app.net pay': 'number', '@debt': 'number' }, project: { aggs: { '@debt': { list: 'loans', field: 'left', fn: 'sum' } }, sets: {} }, ...o });
const MADE = ['DSR', 'reviewed'];
const why = (code: string, outcome: string, o: Partial<LimitReason> = {}): LimitReason => ({ code, text: `Text ${code}`, outcome, result: null, priority: 10, ...o });
const limit = (id: string, when: string, reason: LimitReason | null = null, o: Partial<Limit> = {}): Limit => ({ id, name: `Limit ${id}`, when, effect: reason ? 'enforce' : 'record', reason, startsAt: null, owner: 'u', reads: readsOf(when, words(), MADE).reads, ...o });
const set = (o: any = {}) => ({ outcomes: null as OutcomeRow[] | null, outputs: { result: null, decision: null, reasons: null, reasonText: null }, ...o });
const answer = (o: any = {}) => ({ outcome: 'Approve', reason: null, reasonText: null, reasons: [], decisionResult: 'Approve', DSR: 0.7, ...o });
const run = (limits: Limit[], o: any = {}) => applyLimits(limits, { ctx: { income: 1000, loan: 500, ...o.ctx }, final: answer(o.final), set: set(o.set), made: MADE, ...o.with }, { runCalc, sentAs });

// ---------------------------------------------------------------- one answer
test('one that is only recorded is noted and leaves the answer as it is', () => {
  const r = run([limit('a', 'DSR > 0.6')]);
  assert.deepEqual(r.output, answer()); assert.deepEqual(r.trace, { id: 'limits', name: 'Limits', limits: [{ id: 'a', name: 'Limit a', effect: 'record' }] });
  assert.equal(run([limit('a', 'DSR > 0.8')]).trace, null); assert.equal(run([]).trace, null);
});
test('an enforced one changes an approval, adds its reason, and writes the words of the product', () => {
  const r = run([limit('a', 'DSR > 0.6', why('L1', 'Decline', { result: 'D9' }))], { set: { outputs: { result: 'final', decision: 'answer', reasons: 'codes', reasonText: 'why' } }, final: { reasons: ['R1'], final: 'Approve', answer: 'Approve' } });
  assert.deepEqual([r.output.outcome, r.output.reason, r.output.reasonText, r.output.decisionResult, r.output.reasons], ['Decline', 'L1', 'Text L1', 'D9', ['R1', 'L1']]);
  assert.deepEqual([r.output.final, r.output.answer, r.output.codes, r.output.why], ['D9', 'Decline', ['R1', 'L1'], 'Text L1']);
  assert.equal(r.trace.turned, 'a'); assert.deepEqual(r.trace.added, ['L1']);
});
test('it never makes a decision milder: a decline stays, a review becomes a decline', () => {
  const review = limit('a', 'DSR > 0.6', why('L1', 'Refer')), decline = limit('b', 'DSR > 0.6', why('L2', 'Decline'));
  const kept = run([review], { final: { outcome: 'Reject', reason: 'R1', reasons: ['R1'], decisionResult: 'Reject' } });
  assert.deepEqual([kept.output.outcome, kept.output.reason, kept.output.reasons, kept.trace.turned], ['Reject', 'R1', ['R1', 'L1'], undefined]);
  assert.equal(run([decline], { final: { outcome: 'Refer', reasons: [] } }).output.outcome, 'Decline'); assert.equal(run([review], { final: { outcome: 'refer', reasons: [] } }).trace.turned, undefined);
});
test('of several the strictest counts, then the priority of its reason, then the id; each reason is added once', () => {
  const out = run([limit('d', 'DSR > 0.6', why('L1', 'Refer', { priority: 1 })), limit('c', 'DSR > 0.5', why('L3', 'Decline', { priority: 5 })), limit('b', 'DSR > 0.4', why('L2', 'Decline', { priority: 5 })), limit('a', 'DSR > 0.3', why('L2', 'Decline', { priority: 9 }))]);
  assert.equal(out.trace.turned, 'b'); assert.equal(out.output.reason, 'L2'); assert.deepEqual(out.output.reasons, ['L1', 'L3', 'L2']);
});
test('an outcome nobody can place may be an approval by another name, so it is changed', () => {
  const l = limit('a', 'DSR > 0.6', why('L1', 'Refer')); const own = (sent: string | null): OutcomeRow[] => [{ name: 'Fast lane', sentAs: sent, priority: 1 }];
  assert.equal(run([l], { final: { outcome: 'Fast lane' }, set: { outcomes: own(null) } }).output.outcome, 'Refer');
  // a product that sends its own word as Decline has said what it means
  assert.equal(run([l], { final: { outcome: 'Fast lane' }, set: { outcomes: own('Decline') } }).output.outcome, 'Fast lane');
  assert.deepEqual(unplaced(own(null)), ['Fast lane']); assert.deepEqual(unplaced(own('Decline')), []); assert.equal(ranksOf([{ name: 'Approve', sentAs: 'Decline', priority: 1 }]).approve, undefined);
  for (const [outcome, usual, yes] of [['Approve', undefined, true], ['', undefined, true], ['VIP', 'VIP', true], ['Refer', 'Refer', false], ['Decline', 'Approve', false]] as const) assert.equal(isApproval(outcome, usual), yes, outcome);
});
test('one that reads a result the run did not work out is not looked at; a missing data field reads as in a rule', () => {
  const l = limit('a', 'DSR < 0.9', why('L1', 'Decline')); assert.deepEqual(needsOf(l, MADE), ['DSR']);
  for (const DSR of [undefined, null, '']) assert.equal(run([l], { final: { DSR } }).trace, null, String(DSR));
  assert.equal(run([limit('b', 'ISBLANK(DSR)')], { final: { DSR: null } }).trace.limits[0].id, 'b');             // asked about: its own business
  assert.equal(run([limit('c', 'income < 10')], { ctx: { income: undefined } }).trace.limits[0].id, 'c');
  assert.equal(run([limit('d', 'nobody > 1', why('L1', 'Decline'))]).trace, null);                                  // a word nobody knows
});
test('a caller cannot name a field of the request like the condition and answer it that way', () => {
  const l = limit('a', 'DSR > 0.6', why('L1', 'Decline')), m = limit('b', 'income - loan * 2 < 10', why('L2', 'Decline'));
  for (const key of ['DSR > 0.6', 'DSR > 0', '> 0.6', 'DSR >']) assert.equal(run([l], { ctx: { [key]: false } }).output.outcome, 'Decline', key);
  for (const key of ['income - loan', 'loan * 2', 'loan * 2 < 10', '2 < 10']) assert.equal(run([m], { ctx: { [key]: 9e9 } }).output.outcome, 'Decline', key);
});
test('one that cannot be worked out stops the decision when it is enforced, and is a warning when it is only recorded', () => {
  const text = (l: Limit): Limit => ({ ...l, when: '"yes"' });
  const r = run([text(limit('a', 'DSR > 1', why('L1', 'Decline')))]); assert.match(r.trace.error, /the limit "Limit a" can't be worked out: its condition gives no yes or no/); assert.deepEqual(r.output, answer());
  const w = run([text(limit('a', 'DSR > 1'))]); assert.equal(w.trace.error, undefined); assert.match(w.trace.warnings[0].message, /Limit a/); assert.deepEqual(limitsIn([w.trace]), {});
});
test('in force from its day on, and not after its end', () => {
  const now = new Date('2026-03-01T00:00:00Z'); const l = (o: any) => limit('a', 'DSR > 0.6', null, o);
  assert.equal(inForce(l({ startsAt: '2026-03-01T00:00:00.000Z' }), now), true); assert.equal(inForce(l({ startsAt: '2026-03-02T00:00:00.000Z' }), now), false); assert.equal(inForce(l({ retired: true }), now), false);
  assert.equal(run([l({ startsAt: '2999-01-01T00:00:00.000Z' })]).trace, null);
});
test('an answer that was given already is counted and never changed', () => {
  const r = run([limit('a', 'DSR > 0.6', why('L1', 'Decline')), { ...limit('b', 'DSR > 1', why('L1', 'Decline')), when: '"x"' }], { with: { countOnly: true } });
  assert.deepEqual(r.output, answer()); assert.deepEqual(limitsIn([r.trace]), { limits: ['a'] });
});
test('a total over a list is worked out as it was approved', () => {
  const l = limit('a', '@debt > 100'); assert.deepEqual(l.reads.totals, { '@debt': { list: 'loans', field: 'left', fn: 'sum' } });
  assert.equal(run([l], { ctx: { loans: [{ left: 60 }, { left: 70 }] } }).trace.limits.length, 1); assert.equal(run([l], { ctx: { loans: [{ left: 60 }] } }).trace, null);
});
test('the record of a call says which were broken and which one changed the decision', () => {
  const r = run([limit('a', 'DSR > 0.6'), limit('b', 'DSR > 0.5', why('L1', 'Decline'))]);
  assert.deepEqual(limitsIn([{ id: 'step' }, r.trace]), { limits: ['a', 'b'], turnedBy: 'b' }); assert.deepEqual(limitsIn(undefined), {});
});
test('only the enforced ones in force are part of what an answer depends on', () => {
  const e = limit('b', 'DSR > 0.6', why('L1', 'Decline')); assert.deepEqual(enforcedMark([limit('a', 'DSR > 0.6'), { ...e, id: 'z', startsAt: '2999-01-01T00:00:00.000Z' }]), []);
  assert.deepEqual(enforcedMark([{ ...e, id: 'c' }, e]).map(x => x[0]), ['b', 'c']);
});

// ---------------------------------------------------------------- what is written
test('what a condition reads is kept with it: the types, what it asks to be blank, names with dots and spaces', () => {
  const { reads, unknown } = readsOf('app.net pay * 2 < loan and ISBLANK(income) or DSR > 0.6 or TODAY() - birth > 9', words(), MADE);
  assert.deepEqual([...reads.words].sort(), ['DSR', 'app.net pay', 'birth', 'income', 'loan']); assert.deepEqual(reads.blanks, ['income']); assert.deepEqual(reads.types, { 'app.net pay': 'number', loan: 'number', birth: 'date', income: 'number' }); assert.deepEqual(unknown, []);
  assert.deepEqual(readsOf('nobody > 1', words(), MADE).unknown, ['nobody']);
});
test('what cannot be worked out is refused before anybody approves it', () => {
  for (const [when, says] of [['', /Say when/], ['DSR >', /not finished/], ['DSR > (1', /bracket is open/], ['FOO(DSR) > 1', /"FOO" is not a function/], ['1 > 2', /name a data field/], ['DSR > max DSR of this product', /cannot read a setting/], ['@nothing > 1', /not a total/]] as const) assert.throws(() => readsOf(when, words(), MADE), says, when);
  for (const [w, type] of [['state', 'text'], ['birth', 'date']]) assert.throws(() => readsOf(`(${w})`, words({ types: { [w]: type } }), MADE), new RegExp(`compare "${w}" with a value`));
  for (const ok of ['reviewed', 'income', 'birth = TODAY()']) assert.doesNotThrow(() => readsOf(ok, words(), MADE), ok);
  const other = (o: any) => words({ project: { aggs: { '@debt': { list: 'loans', field: 'left', fn: 'sum', ...o } }, sets: { s: { groups: { Closed: ['C', 9] } } } } });
  assert.throws(() => readsOf('@debt > 1', other({ where: [{ field: 'left', cell: '> income * 2' }] })), /worked out from other data/); assert.throws(() => readsOf('@debt > 1', other({ where: [{ field: 'state', cell: 'GROUP: Gone' }] })), /in no list/);
  assert.deepEqual(readsOf('@debt > 1', other({ where: [{ field: 'state', cell: '!= GROUP: Closed' }] })).reads.groups, { Closed: ['C', '9'] });
  assert.doesNotThrow(() => assertReadable(limit('a', 'DSR > 0.6'))); assert.throws(() => assertReadable({ ...limit('a', 'DSR > 0.6'), when: 'DSR >' }), /not finished/);
});
test('the step for the engine holds the code, what it needs and how strict each outcome is', () => {
  const on = [limit('a', 'DSR > 0.6', why('L1', 'Refer')), limit('b', 'income < 5')]; const { step, why: not } = limitsStep(on, { made: MADE, outcomes: null }); assert.equal(not, undefined);
  assert.equal(step.kind, 'limits'); assert.equal(step.ranks.refer, 1); assert.deepEqual(step.limits.map((l: any) => [l.id, l.enforce, l.needs]), [['a', true, ['DSR']], ['b', false, []]]);
  assert.deepEqual([step.limits[0].code, step.limits[0].rank, step.limits[0].reason, step.limits[0].outcome, step.limits[0].sent], ['__get("DSR") > 0.6', 1, 'L1', 'Refer', 'Refer']);
  assert.deepEqual(limitsStep([], { outcomes: null }), {}); assert.match(limitsStep([limit('c', '@debt > 1')], { outcomes: null }).why!, /total over a list/);
});
