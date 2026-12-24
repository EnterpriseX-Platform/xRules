// npx tsx --test src/__tests__/unsecured-template.test.ts
// The Unsecured lending template: every rule's own cases, the sample applicants run step by step, its live settings and its history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset } from './fakes.js';
import { executeDmnLocally, runCalc } from '../services/execute.service.js';
import { evaluateTable } from '../services/table-eval.js';
import { TEMPLATES, start } from '../platform/topic-templates.js';
import { fillSettings } from '../platform/product-settings.js';

const tpl = TEMPLATES.find(t => t.key === 'unsecured')!;
const cat = tpl.reasons!.map(r => ({ ...r, result: null }));
const rates = (o: Record<string, number> = {}) => tpl.settings!.map(s => ({ name: s.name, values: { [tpl.product!]: o[s.name] ?? s.value } }));
const run = (r: any, input: any, settings = rates()) => { const d = fillSettings(r.definition, settings, tpl.product!); return r.type === 'FORMULA' ? runCalc(d, input) : evaluateTable(d, input, cat as any); };
const at = (o: any, path: string) => path.split('.').reduce((v, k) => v?.[k], o);

test('each rule passes its own test cases', () => {
  for (const r of tpl.rules) for (const c of r.tests) {
    const out = run(r, c.input);
    for (const [path, want] of Object.entries(c.expect)) assert.deepEqual(at(out, path) ?? null, want, `${r.name} › ${c.name} › ${path}: ${JSON.stringify(out)}`);
  }
});

const topOf = (codes: string[]) => codes.map(c => tpl.reasons!.find(x => x.code === c)!).sort((a, b) => a.priority - b.priority)[0];
function decide(app: any, settings = rates()) {
  let ctx: any = { ...app }; const reasons: string[] = [];
  for (const r of tpl.rules) {
    ctx['top outcome so far'] = topOf(reasons)?.outcome ?? null;
    const out = run(r, ctx, settings) || {};
    for (const c of (out.reasons || [])) if (!reasons.includes(c)) reasons.push(c);
    const { reasons: _r, ...rest } = out; ctx = { ...ctx, ...rest };
  }
  const top = topOf(reasons);
  return { ...ctx, reasons, reason: top?.code ?? null, outcome: top ? top.outcome : 'Approve' };
}

test('sample applicants get the expected decisions', () => {
  const want: Record<string, [string, string[], number?]> = {
    'UL-001': ['Approve', [], 325000],   // existing, pre-approved, grade A: 65,000 × 5
    'UL-002': ['Approve', [], 77000],    // new with bureau, grade B: 96,000 × 0.8 = 76,800 → 77,000
    'UL-003': ['Approve', [], 8000],     // new to credit at 582: 27,000 × 0.3 = 8,100 → 8,000
    'UL-004': ['Refer', ['UL08']],       // debt ratio 77.8%
    'UL-005': ['Decline', ['UL01']],     // aged 19
    'UL-006': ['Decline', ['UL05', 'UL07']],
    'UL-007': ['Decline', ['UL04']],     // blacklisted, even with an offer
    'UL-008': ['Decline', ['UL07']],     // 590 below the 600 cut-off
    'UL-009': ['Refer', ['UL08'], 9000],    // new to credit, debt ratio 75%: 30,000 × 0.3
    'UL-010': ['Refer', ['UL08'], 750000],  // debt ratio 80%: 150,000 × 5
  };
  assert.equal(tpl.sample!.rows.length, Object.keys(want).length);
  for (const app of tpl.sample!.rows) {
    const d = decide(app); const [outcome, codes, line] = want[app.application_id];
    assert.equal(d.outcome, outcome, `${app.application_id}: ${JSON.stringify(d)}`);
    assert.deepEqual(d.reasons, codes, app.application_id);
    if (line !== undefined) assert.equal(d.approved_line, line, app.application_id);
  }
});

test('every template opens with cases for the whole product', () => {
  for (const t of TEMPLATES) assert.ok(t.cases?.length, `${t.key} has product cases`);
});

const passes = (settings = rates()) => { for (const c of tpl.cases!) { const d = decide(c.input, settings); for (const [k, want] of Object.entries(c.expected)) assert.deepEqual(d[k] ?? null, want, `${c.name} › ${k}: ${JSON.stringify(d)}`); } };
const applicant = (id: string) => tpl.sample!.rows.find(r => r.application_id === id);

test('the interest rates are live settings: a number for the caller, and another rate fails no case', () => {
  assert.ok(tpl.settings!.length === 4 && tpl.settings!.every(s => s.tunable));
  assert.deepEqual(['UL-001', 'UL-002', 'UL-003', 'UL-008'].map(id => decide(applicant(id)).interest_rate), [16, 20, 25, 0]);
  passes(); const other = rates({ 'interest rate grade A': 15.5, 'interest rate grade B': 19, 'interest rate grade C new to credit': 24 }); passes(other);
  assert.deepEqual(['UL-001', 'UL-002', 'UL-003'].map(id => decide(applicant(id), other).interest_rate), [15.5, 19, 24]);
  for (const r of tpl.rules) for (const c of r.tests) assert.ok(!('interest_rate' in c.expect), c.name);
});

test('the probability of default follows the score where the grade lets a line be given; a missing score is declined, not refused', () => {
  assert.deepEqual(tpl.sample!.rows.map(a => decide(a).probability_of_default ?? null), [0.02, 0.05, 0.18, 0.1, 0.18, null, 0.02, null, 0.1, 0.02]);
  const { credit_score: _s, ...unscored } = applicant('UL-002'); assert.deepEqual([decide(unscored).outcome, decide(unscored).reason], ['Decline', 'UL07']);
  const pd = tpl.rules.find(r => r.name === 'Probability of default')!; assert.equal(executeDmnLocally(pd, { risk_grade: 'D' })?.probability_of_default ?? null, null);
});

test('only referred cases go to an underwriter, and the queue depends on the line and the segment', () => {
  const route = (id: string) => { const d = decide(applicant(id)); return [d.review_queue, d.required_skill, d.review_priority]; };
  assert.deepEqual(route('UL-004'), ['Standard underwriting', 'Affordability', 3]);
  assert.deepEqual(route('UL-009'), ['New to credit', 'Alternative data', 2]);
  assert.deepEqual(route('UL-010'), ['Senior underwriting', 'High value lending', 1]);
  for (const a of tpl.sample!.rows) { const d = decide(a); assert.equal('review_queue' in d, d.outcome === 'Refer', a.application_id); }
  assert.equal(tpl.rules[tpl.rules.length - 1].name, 'Underwriter routing');
});

test('the history has the fields of an applicant and goes bad less often as the score rises', () => {
  const rows = tpl.history!.rows; const fields = [...Object.keys(applicant('UL-001')), 'bad_flag'].sort();
  assert.equal(rows.length, 600); assert.equal(new Set(rows.map(r => r.application_id)).size, 600);
  for (const r of rows) { assert.deepEqual(Object.keys(r).sort(), fields); assert.ok(r.bad_flag === 0 || r.bad_flag === 1); assert.ok(Object.values(r).every(v => v !== null && v !== undefined && !Number.isNaN(v)), JSON.stringify(r)); }
  const bad = (from: number, to: number) => { const l = rows.filter(r => r.credit_score >= from && r.credit_score < to); assert.ok(l.length > 30, `${from}: ${l.length} rows`); return l.filter(r => r.bad_flag).length / l.length; };
  const bands = [bad(0, 550), bad(550, 600), bad(600, 660), bad(660, 900)]; for (let i = 1; i < bands.length; i++) assert.ok(bands[i] < bands[i - 1], bands.join(' '));
  const outcomes = new Set(rows.map(r => decide(r).outcome)); assert.deepEqual([...outcomes].sort(), ['Approve', 'Decline', 'Refer']);
});

test('a product from the template opens with its live settings and both data sets; values that are there stay', async () => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; const ann = person('ann', 'ADMIN');
  const had = (name: string, values: any, tunable: boolean) => db('productSetting').push({ id: name, projectId: 'p1', name, values, tunable, position: 0, deletedAt: null });
  had('Interest rate grade A', { 'Personal loan': 15 }, true); had('interest rate grade B', { 'Credit card': 18 }, false);
  const values = () => Object.fromEntries(db('productSetting').map(r => [r.name, r.values]));
  const want = { 'Interest rate grade A': { 'Personal loan': 15 }, 'interest rate grade B': { 'Credit card': 18, 'Personal loan': 20 }, 'interest rate grade C': { 'Personal loan': 25 }, 'interest rate grade C new to credit': { 'Personal loan': 25 } };
  const t: any = await start({ projectId: 'p1', template: 'unsecured' }, ann);
  assert.deepEqual(values(), want); assert.deepEqual(db('productSetting').map(r => r.tunable), [true, false, true, true]);
  assert.deepEqual(db('rule').filter(r => r.topicId === t.id).map(r => r.name), tpl.rules.map(r => r.name));
  const count = (slug: string) => { const d = db('dataset').find(x => x.slug === slug); return db('datasetRow').filter(r => r.snapshotId === d?.activeSnapshotId).length; };
  assert.deepEqual(['unsecured-applicants', 'unsecured-history'].map(count), [10, 600]);
  assert.equal(db('testCase').filter(c => c.targetType === 'topic' && c.targetId === t.id).length, tpl.cases!.length);
  // a second product of the template takes what is there
  db('productSetting').find(r => r.name === 'interest rate grade C')!.values = { 'Personal loan': 24 };
  await start({ projectId: 'p1', template: 'unsecured' }, ann); assert.deepEqual(values(), { ...want, 'interest rate grade C': { 'Personal loan': 24 } }); assert.equal(db('dataset').length, 2);
});

test('the other templates bring no settings and no history', () => {
  for (const t of TEMPLATES) if (t.key !== 'unsecured') assert.ok(!t.settings && !t.history, t.key);
});
