// npx tsx --test src/__tests__/unsecured-template.test.ts
// The Unsecured lending template: every rule's own cases, and the eight sample applicants run step by step.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCalc } from '../services/execute.service.js';
import { evaluateTable } from '../services/table-eval.js';
import { TEMPLATES } from '../platform/topic-templates.js';

const tpl = TEMPLATES.find(t => t.key === 'unsecured')!;
const cat = tpl.reasons!.map(r => ({ ...r, result: null }));
const run = (r: any, input: any) => r.type === 'FORMULA' ? runCalc(r.definition, input) : evaluateTable(r.definition, input, cat as any);
const at = (o: any, path: string) => path.split('.').reduce((v, k) => v?.[k], o);

test('each rule passes its own test cases', () => {
  for (const r of tpl.rules) for (const c of r.tests) {
    const out = run(r, c.input);
    for (const [path, want] of Object.entries(c.expect)) assert.deepEqual(at(out, path), want, `${r.name} › ${c.name} › ${path}: ${JSON.stringify(out)}`);
  }
});

function decide(app: any) {
  let ctx: any = { ...app }; const reasons: string[] = [];
  for (const r of tpl.rules) {
    const out = run(r, ctx) || {};
    for (const c of (out.reasons || [])) if (!reasons.includes(c)) reasons.push(c);
    const { reasons: _r, ...rest } = out; ctx = { ...ctx, ...rest };
  }
  const top = reasons.map(c => tpl.reasons!.find(x => x.code === c)!).sort((a, b) => a.priority - b.priority)[0];
  return { ...ctx, reasons, outcome: top ? top.outcome : 'Approve' };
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
  };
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
