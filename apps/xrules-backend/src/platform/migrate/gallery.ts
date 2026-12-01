// Reference templates for new projects. Each built template ships its words, a steps topic (tables and calculations),
// reason codes, test cases and a decision API, and "Create from template" makes a working project whose tests pass.
// All names, cut-offs and sample cases are made up for demonstration; none come from a client.
import type { AuthUser } from '../../middleware/auth.js';
import { prisma } from '../../config/database.js';
import { ValidationError } from '../../utils/errors.js';

type Word = { term: string; path: string; type: 'number' | 'text'; unit?: string };
type Step = { name: string; rules: { name: string; type: 'DECISION_TABLE' | 'FORMULA'; definition: any }[] };
type Case = { name: string; input: Record<string, any>; expected: Record<string, any> };
export type Template = { key: string; name: string; goal: string; ready: boolean; product?: string; words: Word[]; reasons: { code: string; text: string; outcome: string; priority: number }[]; steps: Step[]; cases: Case[] };

const T = (name: string, inputs: string[], outputs: string[], rules: any[], hitPolicy = 'FIRST') => ({ name, type: 'DECISION_TABLE' as const, definition: { hitPolicy, inputs: inputs.map(n => ({ name: n, type: 'number' })), outputs: outputs.map(n => ({ name: n, type: 'string' })), rules } });
const F = (name: string, lines: [string, string][]) => ({ name, type: 'FORMULA' as const, definition: { lines: lines.map(([n, expr]) => ({ name: n, expr })) } });
const R = (id: string, inputs: any[], outputs: any[] = [], reasons?: string[]) => ({ id, inputs, outputs, ...(reasons && { reasons }) });
const W = (term: string, path: string, type: Word['type'] = 'number', unit?: string): Word => ({ term, path, type, ...(unit && { unit }) });

export const TEMPLATES: Template[] = [
  {
    key: 'card-origination', name: 'Credit card origination', goal: 'Decide new card applications and set the first credit line', ready: true, product: 'Demo card',
    words: [W('Applicant age', 'age', 'number', 'years'), W('Bureau score', 'bureau_score'), W('Months in current job', 'months_employed', 'number', 'months'), W('On internal watch list', 'watch_list', 'text'),
      W('Verified monthly income', 'verified_income', 'number', 'USD'), W('Other monthly income', 'other_income', 'number', 'USD'), W('Monthly debt payments', 'debt_payments', 'number', 'USD'),
      W('Income used', 'income_used', 'number', 'USD'), W('Debt ratio', 'debt_ratio', 'number', '%'), W('Line multiplier', 'line_multiplier'), W('Credit line', 'credit_line', 'number', 'USD')],
    reasons: [{ code: 'K01', text: 'On internal watch list', outcome: 'Reject', priority: 1 }, { code: 'A01', text: 'Below minimum age', outcome: 'Reject', priority: 2 }, { code: 'A02', text: 'Above maximum age', outcome: 'Reject', priority: 3 },
      { code: 'B01', text: 'Bureau score below cut-off', outcome: 'Reject', priority: 4 }, { code: 'E01', text: 'Too short in current job', outcome: 'Reject', priority: 5 }, { code: 'D01', text: 'Debt ratio above limit', outcome: 'Reject', priority: 6 },
      { code: 'L01', text: 'Credit line below the product minimum', outcome: 'Cancel', priority: 7 }],
    steps: [
      { name: 'Applicant checks', rules: [T('Applicant checks', ['age', 'bureau_score', 'months_employed', 'watch_list'], [], [
        R('r1', ['< 21', '', '', ''], [], ['A01']), R('r2', ['> 70', '', '', ''], [], ['A02']), R('r3', ['', '< 600', '', ''], [], ['B01']), R('r4', ['', '', '< 6', ''], [], ['E01']), R('r5', ['', '', '', '= Y'], [], ['K01'])], 'COLLECT')] },
      { name: 'Affordability', rules: [F('Income and debt ratio', [['income_used', 'ROUND(verified_income + other_income * 0.5, 0)'], ['debt_ratio', 'ROUND(debt_payments / income_used * 100, 1)']]),
        T('Debt ratio limit', ['debt_ratio'], [], [R('r1', ['> 50'], [], ['D01'])], 'COLLECT')] },
      { name: 'Credit line', rules: [T('Line multiplier', ['bureau_score'], ['line_multiplier'], [R('r1', ['>= 750'], [5]), R('r2', ['>= 680'], [4]), R('else', ['else'], [3])]),
        F('Credit line', [['credit_line', 'ROUNDDOWN(MIN(income_used * line_multiplier, 50000) / 100, 0) * 100']]),
        T('Minimum line', ['credit_line'], [], [R('r1', ['< 1000'], [], ['L01'])], 'COLLECT')] },
    ],
    cases: [
      { name: 'Strong applicant', input: { age: 34, bureau_score: 772, months_employed: 48, watch_list: 'N', verified_income: 4200, other_income: 600, debt_payments: 900 }, expected: { outcome: 'Approve', income_used: 4500, debt_ratio: 20, credit_line: 22500 } },
      { name: 'Mid score', input: { age: 45, bureau_score: 690, months_employed: 20, watch_list: 'N', verified_income: 3000, other_income: 0, debt_payments: 600 }, expected: { outcome: 'Approve', debt_ratio: 20, credit_line: 12000 } },
      { name: 'Under age', input: { age: 19, bureau_score: 700, months_employed: 12, watch_list: 'N', verified_income: 2000, other_income: 0, debt_payments: 0 }, expected: { outcome: 'Reject', reason: 'A01' } },
      { name: 'Low bureau score', input: { age: 30, bureau_score: 560, months_employed: 30, watch_list: 'N', verified_income: 3500, other_income: 0, debt_payments: 400 }, expected: { outcome: 'Reject', reason: 'B01' } },
      { name: 'High debt ratio', input: { age: 40, bureau_score: 700, months_employed: 60, watch_list: 'N', verified_income: 2000, other_income: 0, debt_payments: 1300 }, expected: { outcome: 'Reject', reason: 'D01', debt_ratio: 65 } },
      { name: 'Small line', input: { age: 25, bureau_score: 640, months_employed: 8, watch_list: 'N', verified_income: 300, other_income: 0, debt_payments: 0 }, expected: { outcome: 'Cancel', reason: 'L01', credit_line: 900 } },
      { name: 'Watch list', input: { age: 50, bureau_score: 800, months_employed: 100, watch_list: 'Y', verified_income: 6000, other_income: 0, debt_payments: 500 }, expected: { outcome: 'Reject', reason: 'K01' } },
    ],
  },
  {
    key: 'line-increase', name: 'Credit line increase', goal: 'Offer existing card holders a higher line when they qualify', ready: true, product: 'Demo card',
    words: [W('Current credit line', 'current_line', 'number', 'USD'), W('Months on book', 'months_on_book', 'number', 'months'), W('Worst days past due, 12 months', 'max_dpd_12m', 'number', 'days'),
      W('Behaviour score', 'behaviour_score'), W('Monthly income', 'monthly_income', 'number', 'USD'), W('Increase percent', 'increase_pct', 'number', '%'), W('Proposed line', 'proposed_line', 'number', 'USD'), W('Increase amount', 'increase_amount', 'number', 'USD')],
    reasons: [{ code: 'C02', text: 'Late payment in the last 12 months', outcome: 'Decline', priority: 1 }, { code: 'C01', text: 'Account too new', outcome: 'Decline', priority: 2 },
      { code: 'C03', text: 'Behaviour score below cut-off', outcome: 'Decline', priority: 3 }, { code: 'C04', text: 'Increase too small to offer', outcome: 'No offer', priority: 4 }],
    steps: [
      { name: 'Eligibility', rules: [T('Eligibility', ['months_on_book', 'max_dpd_12m', 'behaviour_score'], [], [R('r1', ['< 6', '', ''], [], ['C01']), R('r2', ['', '> 29', ''], [], ['C02']), R('r3', ['', '', '< 560'], [], ['C03'])], 'COLLECT')] },
      { name: 'Increase', rules: [T('Increase percent', ['behaviour_score'], ['increase_pct'], [R('r1', ['>= 750'], [50]), R('r2', ['>= 650'], [30]), R('else', ['else'], [10])]),
        F('Proposed line', [['proposed_line', 'MIN(ROUNDDOWN(current_line * (1 + increase_pct / 100) / 100, 0) * 100, monthly_income * 5)'], ['increase_amount', 'MAX(proposed_line - current_line, 0)']]),
        T('Smallest increase', ['increase_amount'], [], [R('r1', ['< 200'], [], ['C04'])], 'COLLECT')] },
    ],
    cases: [
      { name: 'Top score', input: { current_line: 5000, months_on_book: 30, max_dpd_12m: 0, behaviour_score: 780, monthly_income: 4000 }, expected: { outcome: 'Approve', increase_pct: 50, proposed_line: 7500, increase_amount: 2500 } },
      { name: 'Capped by income', input: { current_line: 9000, months_on_book: 40, max_dpd_12m: 0, behaviour_score: 700, monthly_income: 2000 }, expected: { outcome: 'Approve', proposed_line: 10000, increase_amount: 1000 } },
      { name: 'Too new', input: { current_line: 3000, months_on_book: 4, max_dpd_12m: 0, behaviour_score: 720, monthly_income: 3000 }, expected: { outcome: 'Decline', reason: 'C01' } },
      { name: 'Late payer', input: { current_line: 3000, months_on_book: 24, max_dpd_12m: 45, behaviour_score: 600, monthly_income: 3000 }, expected: { outcome: 'Decline', reason: 'C02' } },
      { name: 'Small increase', input: { current_line: 1000, months_on_book: 12, max_dpd_12m: 0, behaviour_score: 600, monthly_income: 3000 }, expected: { outcome: 'No offer', reason: 'C04', increase_amount: 100 } },
    ],
  },
  {
    key: 'b-score', name: 'Portfolio management / B-score', goal: 'Score existing accounts each month and choose the portfolio action', ready: true, product: 'Demo card',
    words: [W('Utilisation', 'utilisation_pct', 'number', '%'), W('Worst days past due, 6 months', 'max_dpd_6m', 'number', 'days'), W('Payment ratio', 'payment_ratio'), W('Months on book', 'months_on_book', 'number', 'months'),
      W('Behaviour score', 'b_score'), W('Risk grade', 'risk_grade', 'text'), W('Portfolio action', 'portfolio_action', 'text')],
    reasons: [{ code: 'P01', text: 'High risk grade: review the account', outcome: 'Review', priority: 1 }],
    steps: [
      { name: 'Behaviour score', rules: [F('Behaviour score', [['b_score', '600 + IF(utilisation_pct <= 30, 40, IF(utilisation_pct <= 70, 10, -30)) + IF(max_dpd_6m = 0, 50, IF(max_dpd_6m <= 30, -20, -80)) + IF(payment_ratio >= 1, 30, 0) + IF(months_on_book >= 24, 20, 0)']])] },
      { name: 'Grade and action', rules: [T('Risk grade', ['b_score'], ['risk_grade', 'portfolio_action'], [R('r1', ['>= 700'], ['A', 'Increase line']), R('r2', ['>= 620'], ['B', 'Retain']), R('r3', ['>= 540'], ['C', 'Monitor']), R('else', ['else'], ['D', 'Reduce line'])]),
        T('High risk review', ['b_score'], [], [R('r1', ['< 540'], [], ['P01'])], 'COLLECT')] },
    ],
    cases: [
      { name: 'Low use, pays in full', input: { utilisation_pct: 20, max_dpd_6m: 0, payment_ratio: 1, months_on_book: 36 }, expected: { b_score: 740, risk_grade: 'A', portfolio_action: 'Increase line', outcome: 'Approve' } },
      { name: 'Medium use', input: { utilisation_pct: 55, max_dpd_6m: 0, payment_ratio: 0.4, months_on_book: 12 }, expected: { b_score: 660, risk_grade: 'B', portfolio_action: 'Retain' } },
      { name: 'One late month', input: { utilisation_pct: 80, max_dpd_6m: 15, payment_ratio: 0.3, months_on_book: 30 }, expected: { b_score: 570, risk_grade: 'C', portfolio_action: 'Monitor' } },
      { name: 'Seriously late', input: { utilisation_pct: 95, max_dpd_6m: 60, payment_ratio: 0.1, months_on_book: 10 }, expected: { b_score: 490, risk_grade: 'D', portfolio_action: 'Reduce line', outcome: 'Review', reason: 'P01' } },
    ],
  },
  {
    key: 'payment-holiday', name: 'Payment holiday (PDQ/Skip)', goal: 'Decide requests to skip or defer card payments', ready: true, product: 'Demo card',
    words: [W('Request type', 'request_type', 'text'), W('Months on book', 'months_on_book', 'number', 'months'), W('Current days past due', 'current_dpd', 'number', 'days'),
      W('Holidays in the last 12 months', 'holidays_12m'), W('Outstanding balance', 'balance', 'number', 'USD'), W('Holiday months', 'holiday_months', 'number', 'months'), W('Deferred payment', 'deferred_payment', 'number', 'USD')],
    reasons: [{ code: 'H02', text: 'Account is past due', outcome: 'Decline', priority: 1 }, { code: 'H01', text: 'Account too new', outcome: 'Decline', priority: 2 }, { code: 'H03', text: 'Too many holidays this year', outcome: 'Decline', priority: 3 }],
    steps: [
      { name: 'Eligibility', rules: [T('Eligibility', ['months_on_book', 'current_dpd', 'holidays_12m'], [], [R('r1', ['< 6', '', ''], [], ['H01']), R('r2', ['', '> 0', ''], [], ['H02']), R('r3', ['', '', '>= 2'], [], ['H03'])], 'COLLECT')] },
      { name: 'Holiday terms', rules: [{ ...T('Holiday length', ['request_type'], ['holiday_months'], [R('r1', ['= skip'], [1]), R('r2', ['= defer'], [3]), R('else', ['else'], [0])]), definition: { hitPolicy: 'FIRST', inputs: [{ name: 'request_type', type: 'string' }], outputs: [{ name: 'holiday_months', type: 'number' }], rules: [R('r1', ['= skip'], [1]), R('r2', ['= defer'], [3]), R('else', ['else'], [0])] } },
        F('Deferred payment', [['deferred_payment', 'ROUND(MAX(balance * 0.05, 25) * holiday_months, 0)']])] },
    ],
    cases: [
      { name: 'Skip one month', input: { request_type: 'skip', months_on_book: 18, current_dpd: 0, holidays_12m: 0, balance: 2400 }, expected: { outcome: 'Approve', holiday_months: 1, deferred_payment: 120 } },
      { name: 'Defer three months', input: { request_type: 'defer', months_on_book: 40, current_dpd: 0, holidays_12m: 1, balance: 300 }, expected: { outcome: 'Approve', holiday_months: 3, deferred_payment: 75 } },
      { name: 'Past due', input: { request_type: 'skip', months_on_book: 18, current_dpd: 15, holidays_12m: 0, balance: 2400 }, expected: { outcome: 'Decline', reason: 'H02' } },
      { name: 'Third request this year', input: { request_type: 'defer', months_on_book: 30, current_dpd: 0, holidays_12m: 2, balance: 1000 }, expected: { outcome: 'Decline', reason: 'H03' } },
    ],
  },
  { key: 'personal-loan', name: 'Personal loan', goal: 'Decide unsecured loan applications, amount and term', ready: false, words: [], reasons: [], steps: [], cases: [] },
  { key: 'collections', name: 'Collections', goal: 'Choose the collection treatment for each past-due account', ready: false, words: [], reasons: [], steps: [], cases: [] },
];

export function list() {
  return TEMPLATES.map(t => ({ key: t.key, name: t.name, goal: t.goal, ready: t.ready, steps: t.steps.map(s => s.name), decisions: t.steps.reduce((a, s) => a + s.rules.length, 0), words: t.words.length, cases: t.cases.length, reasons: t.reasons.length }));
}

/** Make a new project from a template: words, reasons, the steps topic, test cases (run), and its decision API. */
export async function create(key: string, body: { name?: string }, user: AuthUser, tenant: any) {
  const tpl = TEMPLATES.find(t => t.key === key); if (!tpl) throw new ValidationError('Unknown template');
  if (!tpl.ready) throw new ValidationError(`${tpl.name} is not available yet`);
  const started = Date.now();
  const { createProject } = await import('../../services/projects.service.js');
  const project: any = await createProject({ name: (body?.name || '').trim() || tpl.name, description: `${tpl.goal}. Made from the "${tpl.name}" template.` }, user.userId, tenant);
  const { applyPlan } = await import('./index.js');
  const made = await applyPlan(project.id, {
    importer: 'template', name: tpl.name, report: [], words: tpl.words.map(w => ({ term: w.term, path: w.path, type: w.type })),
    reasons: tpl.reasons.map(r => ({ code: r.code, text: r.text, outcome: r.outcome })),
    topics: [{ name: tpl.name, goal: tpl.goal, steps: tpl.steps.map(s => ({ name: s.name, rules: s.rules })) }],
  }, user);
  // priorities as the template orders them; units on words
  for (const r of tpl.reasons) await prisma.reasonCode.updateMany({ where: { projectId: project.id, code: r.code }, data: { priority: r.priority, outcome: r.outcome } });
  for (const w of tpl.words) if (w.unit) await prisma.vocabularyTerm.updateMany({ where: { projectId: project.id, path: w.path }, data: { unit: w.unit } });
  const topicId = made.topics[0].topicId;
  if (tpl.product) await prisma.topic.update({ where: { id: topicId }, data: { product: tpl.product } });
  const { importCases } = await import('../topic-run.js');
  await importCases({ topicId, rows: tpl.cases.map(c => ({ name: c.name, input: c.input, expected: c.expected })) }, user);
  const { runForTarget } = await import('../testing.js');
  await runForTarget('topic', topicId, user.userId).catch(() => {});
  const tests = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: topicId }, select: { lastStatus: true } });
  let api: any = null;
  try { const { exposeTopic } = await import('../topic-api.js'); api = await exposeTopic(topicId, { publish: true }, user); } catch (e: any) { api = { error: String(e?.message || e) }; }
  return { projectId: project.id, projectSlug: project.slug, topicId, template: tpl.key, ms: Date.now() - started,
    tests: { total: tests.length, pass: tests.filter((t: any) => t.lastStatus === 'PASS').length }, api: api && !api.error ? { ok: true } : api };
}
