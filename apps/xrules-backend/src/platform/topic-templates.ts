// Start a topic from a template (or from a typed description, matched to the closest template):
// terms, decisions, test cases and sample data, all as drafts the business user then changes.
import { prisma } from '../config/database.js';
import { ValidationError } from '../utils/errors.js';
import { assertEdit } from '../services/_access.js';
import type { AuthUser } from '../middleware/auth.js';

type T = { term: string; path: string; type: string; unit?: string; values?: string[] };
type Tpl = {
  key: string; name: string; goal: string; words: RegExp;
  terms: T[];
  rules: { name: string; type: 'DECISION_TABLE' | 'FORMULA'; definition: any; tests: { name: string; input: any; expect: Record<string, any> }[] }[];
  strategy?: { name: string; steps: [string, any][]; tests: { name: string; input: any; expect: Record<string, any> }[] };
  /** settings the rules read ("<name> of this product"), with their first value for the product; tunable = a live setting */
  settings?: { name: string; value: number | string; tunable?: boolean }[];
  sample?: { slug: string; key: string[]; rows: any[] };
  /** past applications with how they ended (bad_flag 1 or 0), kept as a second data set */
  history?: { slug: string; key: string[]; rows: any[] };
  /** cases for the whole product (a product goes to approval only with passing cases of its own) */
  cases?: { name: string; input: any; expected: Record<string, any> }[];
  /** reason codes the template's lines raise, added to the project's catalogue when missing */
  reasons?: { code: string; text: string; outcome: string; priority: number }[];
  product?: string;
};

const T = (code: string, text: string, outcome: string, priority: number) => ({ code, text, outcome, priority });
const APPLICANTS = [
  { application_id: 'UL-001', age: 34, monthly_income: 65000, monthly_debt: 9000, blacklisted: 'N', worst_dpd_12m: 0, customer_type: 'existing', bureau_record: 'hit', pre_approved: 'Y', credit_score: 745 },
  { application_id: 'UL-002', age: 28, monthly_income: 32000, monthly_debt: 7000, blacklisted: 'N', worst_dpd_12m: 0, customer_type: 'new', bureau_record: 'hit', pre_approved: 'N', credit_score: 671 },
  { application_id: 'UL-003', age: 23, monthly_income: 18000, monthly_debt: 0, blacklisted: 'N', worst_dpd_12m: 0, customer_type: 'new', bureau_record: 'no_hit', pre_approved: 'N', credit_score: 582 },
  { application_id: 'UL-004', age: 41, monthly_income: 45000, monthly_debt: 35000, blacklisted: 'N', worst_dpd_12m: 30, customer_type: 'existing', bureau_record: 'hit', pre_approved: 'N', credit_score: 630 },
  { application_id: 'UL-005', age: 19, monthly_income: 16000, monthly_debt: 0, blacklisted: 'N', worst_dpd_12m: 0, customer_type: 'new', bureau_record: 'no_hit', pre_approved: 'N', credit_score: 560 },
  { application_id: 'UL-006', age: 37, monthly_income: 52000, monthly_debt: 12000, blacklisted: 'N', worst_dpd_12m: 120, customer_type: 'new', bureau_record: 'hit', pre_approved: 'N', credit_score: 540 },
  { application_id: 'UL-007', age: 45, monthly_income: 120000, monthly_debt: 20000, blacklisted: 'Y', worst_dpd_12m: 0, customer_type: 'existing', bureau_record: 'hit', pre_approved: 'Y', credit_score: 760 },
  { application_id: 'UL-008', age: 30, monthly_income: 27000, monthly_debt: 5000, blacklisted: 'N', worst_dpd_12m: 0, customer_type: 'new', bureau_record: 'hit', pre_approved: 'N', credit_score: 590 },
  { application_id: 'UL-009', age: 26, monthly_income: 20000, monthly_debt: 15000, blacklisted: 'N', worst_dpd_12m: 0, customer_type: 'new', bureau_record: 'no_hit', pre_approved: 'N', credit_score: 600 },
  { application_id: 'UL-010', age: 44, monthly_income: 150000, monthly_debt: 120000, blacklisted: 'N', worst_dpd_12m: 0, customer_type: 'existing', bureau_record: 'hit', pre_approved: 'Y', credit_score: 750 },
];

/** Made-up past applications, the same for every run: bad_flag is 1 less often the higher the score. */
function pastApplications(count: number, seed: number): any[] {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return Array.from({ length: count }, (_, i) => {
    const existing = u() < 0.4, hit = existing || u() < 0.75, score = Math.round((hit ? 500 : 480) + (hit ? 320 : 200) * (u() + u()) / 2);
    const income = 12000 + Math.round(148 * u() ** 2.5) * 1000, debt = Math.round(income * (hit ? 0.8 : 0.3) * u() ** 1.5 / 500) * 500;
    return { application_id: `UH-${String(i + 1).padStart(4, '0')}`, age: 19 + Math.floor(u() * 44), monthly_income: income, monthly_debt: debt, blacklisted: u() < 0.02 ? 'Y' : 'N',
      worst_dpd_12m: hit && u() < (820 - score) / 800 ? [30, 30, 60, 90, 120][Math.floor(u() * 5)] : 0, customer_type: existing ? 'existing' : 'new', bureau_record: hit ? 'hit' : 'no_hit',
      pre_approved: existing && score >= 680 && u() < 0.6 ? 'Y' : 'N', credit_score: score, bad_flag: u() < 1 / (1 + Math.exp((score - 470) / 70)) ? 1 : 0 };
  });
}

// what each sample applicant must get, as cases of the product; the interest rate is a live setting, so no case names it
const APPLICANT_CASES = ([
  ['Existing customer with an offer', { outcome: 'Approve', segment: 'ETB pre-approved', approved_line: 325000, probability_of_default: 0.02, review_queue: null }],
  ['New customer, grade B', { outcome: 'Approve', risk_grade: 'B', approved_line: 77000 }],
  ['New to credit', { outcome: 'Approve', segment: 'NTC', approved_line: 8000 }],
  ['Debt ratio above 70%', { outcome: 'Refer', reason: 'UL08', review_queue: 'Standard underwriting', required_skill: 'Affordability', review_priority: 3 }],
  ['Under 20', { outcome: 'Decline', reason: 'UL01' }],
  ['90 or more days past due', { outcome: 'Decline', reason: 'UL05' }],
  ['Blacklisted, even with an offer', { outcome: 'Decline', reason: 'UL04' }],
  ['Score below the cut-off', { outcome: 'Decline', reason: 'UL07' }],
  ['New to credit, debt ratio above 70%', { outcome: 'Refer', reason: 'UL08', review_queue: 'New to credit', required_skill: 'Alternative data', review_priority: 2 }],
  ['Large line, debt ratio above 70%', { outcome: 'Refer', reason: 'UL08', approved_line: 750000, review_queue: 'Senior underwriting', required_skill: 'High value lending', review_priority: 1 }],
] as [string, Record<string, any>][]).map(([name, expected], i) => ({ name, input: APPLICANTS[i], expected }));

const BUDGET_REQUESTS = [
  { name: 'Rural road repair', request_amount: 4_000_000, readiness: 'ready', strategic_fit: 5, impact: 8, urgency: 4 },
  { name: 'School solar roofs', request_amount: 2_500_000, readiness: 'ready', strategic_fit: 4, impact: 7, urgency: 3 },
  { name: 'Clinic equipment', request_amount: 1_800_000, readiness: 'ready', strategic_fit: 5, impact: 9, urgency: 5 },
  { name: 'Office renovation', request_amount: 3_000_000, readiness: 'ready', strategic_fit: 2, impact: 3, urgency: 1 },
  { name: 'Flood barrier study', request_amount: 900_000, readiness: 'design', strategic_fit: 5, impact: 8, urgency: 5 },
  { name: 'Market hall upgrade', request_amount: 2_200_000, readiness: 'ready', strategic_fit: 3, impact: 5, urgency: 2 },
];

export const TEMPLATES: Tpl[] = [
  {
    key: 'budget', name: 'Budget screening', goal: 'Fund the requests that matter most within the budget ceiling', words: /budget|fund|allocat|project|งบ|โครงการ|จัดสรร/i,
    terms: [
      { term: 'requested amount', path: 'request_amount', type: 'number', unit: '{currency}' },
      { term: 'readiness', path: 'readiness', type: 'text', values: ['ready', 'design', 'idea'] },
      { term: 'strategic fit', path: 'strategic_fit', type: 'number', unit: 'of 5' },
      { term: 'impact', path: 'impact', type: 'number', unit: 'of 10' },
      { term: 'urgency', path: 'urgency', type: 'number', unit: 'of 5' },
      { term: 'budget ceiling', path: 'ceiling', type: 'number', unit: '{currency}' },
      { term: 'priority score', path: 'priority_score', type: 'number' },
    ],
    rules: [],   // the strategy screens and scores each request itself
    strategy: { name: 'Budget allocation', steps: [
      ['input', { label: 'Requests' }],
      ['items', { label: 'Requests', from: 'input.requests' }],
      ['screen', { label: 'Ready to fund', condition: 'readiness == "ready" && strategic_fit >= 3', reason: 'Not ready, or strategic fit below 3' }],
      ['score', { label: 'Priority score', expression: 'impact * 10 + strategic_fit * 5', outputAs: 'priority_score' }],
      ['rank', { label: 'Rank', weights: [{ term: 'priority_score', weight: 1 }, { term: 'urgency', weight: 5 }] }],
      ['pick', { label: 'Allocate', mode: 'budget', budget: 'ceiling', cost: 'request_amount' }],
      ['output', { label: 'Result' }],
    ], tests: [{ name: 'Ten million ceiling', input: { ceiling: 10_000_000, requests: BUDGET_REQUESTS }, expect: { 'allocation.used': 8_300_000 } }] },
    cases: [
      { name: 'Ten million ceiling', input: { ceiling: 10_000_000, requests: BUDGET_REQUESTS }, expected: { 'allocation.used': 8_300_000 } },
      { name: 'Two million ceiling', input: { ceiling: 2_000_000, requests: BUDGET_REQUESTS }, expected: { 'allocation.used': 1_800_000 } },
    ],
  },
  {
    key: 'unsecured', name: 'Unsecured lending', product: 'Personal loan', goal: 'Reject the clear cases at once, pre-approve existing customers, give new-to-credit applicants their own cut-off, and keep every line inside the BOT income limit',
    words: /unsecured|personal loan|pre-?approv|fast reject|new to credit|ไม่มีหลักประกัน|สินเชื่อบุคคล|บัตรเครดิต/i,
    terms: [
      { term: 'age', path: 'age', type: 'number', unit: 'years' },
      { term: 'monthly income', path: 'monthly_income', type: 'number', unit: 'THB' },
      { term: 'monthly debt', path: 'monthly_debt', type: 'number', unit: 'THB' },
      { term: 'blacklisted', path: 'blacklisted', type: 'text', values: ['Y', 'N'] },
      { term: 'worst days past due in 12 months', path: 'worst_dpd_12m', type: 'number', unit: 'days' },
      { term: 'customer type', path: 'customer_type', type: 'text', values: ['existing', 'new'] },
      { term: 'bureau record', path: 'bureau_record', type: 'text', values: ['hit', 'no_hit'] },
      { term: 'pre-approved offer', path: 'pre_approved', type: 'text', values: ['Y', 'N'] },
      { term: 'credit score', path: 'credit_score', type: 'number' },
      { term: 'segment', path: 'segment', type: 'text', values: ['ETB pre-approved', 'ETB', 'NTB', 'NTC'] },
      { term: 'journey', path: 'journey', type: 'text', values: ['Express', 'Standard', 'Full documents'] },
      { term: 'debt service ratio', path: 'dsr', type: 'number', unit: '%' },
      { term: 'BOT income multiple', path: 'bot_multiple', type: 'number', unit: 'x' },
      { term: 'maximum line by income', path: 'max_line', type: 'number', unit: 'THB' },
      { term: 'risk grade', path: 'risk_grade', type: 'text', values: ['A', 'B', 'C', 'D'] },
      { term: 'probability of default', path: 'probability_of_default', type: 'number' },
      { term: 'line factor', path: 'line_factor', type: 'number' },
      { term: 'interest rate', path: 'interest_rate', type: 'number', unit: '% a year' },
      { term: 'approved line', path: 'approved_line', type: 'number', unit: 'THB' },
      { term: 'review queue', path: 'review_queue', type: 'text', values: ['Senior underwriting', 'New to credit', 'Standard underwriting'] },
      { term: 'required skill', path: 'required_skill', type: 'text', values: ['High value lending', 'Alternative data', 'Affordability'] },
      { term: 'review priority', path: 'review_priority', type: 'number' },
    ],
    settings: [
      { name: 'interest rate grade A', value: 16, tunable: true }, { name: 'interest rate grade B', value: 20, tunable: true },
      { name: 'interest rate grade C', value: 25, tunable: true }, { name: 'interest rate grade C new to credit', value: 25, tunable: true },
    ],
    reasons: [
      T('UL01', 'Applicant is under 20', 'Decline', 1), T('UL02', 'Applicant is over 60', 'Decline', 2),
      T('UL03', 'Monthly income below 15,000', 'Decline', 3), T('UL04', 'On the internal blacklist', 'Decline', 4),
      T('UL05', '90 or more days past due in the last 12 months', 'Decline', 5),
      T('UL06', 'New to credit, alternative score below 550', 'Decline', 6), T('UL07', 'Credit score below the cut-off for the segment', 'Decline', 7),
      T('UL08', 'Debt service ratio above 70%: underwriter to review', 'Refer', 20),
    ],
    rules: [
      { name: 'Fast reject', type: 'DECISION_TABLE', definition: { hitPolicy: 'STANDARD',
          inputs: [{ name: 'age', type: 'number' }, { name: 'monthly_income', type: 'number' }, { name: 'blacklisted', type: 'string' }, { name: 'worst_dpd_12m', type: 'number' }], outputs: [],
          rules: [
            { id: 'r1', inputs: ['< 20', '-', '-', '-'], outputs: [], reasons: ['UL01'] },
            { id: 'r2', inputs: ['> 60', '-', '-', '-'], outputs: [], reasons: ['UL02'] },
            { id: 'r3', inputs: ['-', '< 15000', '-', '-'], outputs: [], reasons: ['UL03'] },
            { id: 'r4', inputs: ['-', '-', '= Y', '-'], outputs: [], reasons: ['UL04'] },
            { id: 'r5', inputs: ['-', '-', '-', '>= 90'], outputs: [], reasons: ['UL05'] },
          ] },
        tests: [{ name: 'Clean applicant passes', input: { age: 34, monthly_income: 65000, blacklisted: 'N', worst_dpd_12m: 0 }, expect: { reasons: [] } },
                { name: 'Blacklisted applicant', input: { age: 45, monthly_income: 120000, blacklisted: 'Y', worst_dpd_12m: 0 }, expect: { 'reasons.0': 'UL04' } }] },
      { name: 'Customer segment and journey', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST',
          inputs: [{ name: 'customer_type', type: 'string' }, { name: 'bureau_record', type: 'string' }, { name: 'pre_approved', type: 'string' }],
          outputs: [{ name: 'segment', type: 'string' }, { name: 'journey', type: 'string' }],
          rules: [
            { id: 'r1', inputs: ['= existing', '-', '= Y'], outputs: ['ETB pre-approved', 'Express'] },
            { id: 'r2', inputs: ['= existing', '-', '-'], outputs: ['ETB', 'Standard'] },
            { id: 'r3', inputs: ['= new', '= no_hit', '-'], outputs: ['NTC', 'Full documents'] },
            { id: 'else', inputs: ['else', 'else', 'else'], outputs: ['NTB', 'Standard'] },
          ] },
        tests: [{ name: 'Existing customer with an offer', input: { customer_type: 'existing', bureau_record: 'hit', pre_approved: 'Y' }, expect: { segment: 'ETB pre-approved', journey: 'Express' } },
                { name: 'New to credit', input: { customer_type: 'new', bureau_record: 'no_hit', pre_approved: 'N' }, expect: { segment: 'NTC', journey: 'Full documents' } }] },
      { name: 'Debt ratio and BOT limit', type: 'FORMULA', definition: { lines: [
          { name: 'dsr', expr: 'ROUND(monthly_debt / monthly_income * 100, 1)' },
          { name: 'bot_multiple', expr: 'IF(monthly_income < 30000, 1.5, IF(monthly_income < 50000, 3, 5))' },
          { name: 'max_line', expr: 'monthly_income * bot_multiple' },
        ] },
        tests: [{ name: 'Income 32,000', input: { monthly_income: 32000, monthly_debt: 7000 }, expect: { dsr: 21.9, bot_multiple: 3, max_line: 96000 } },
                { name: 'Income 65,000', input: { monthly_income: 65000, monthly_debt: 9000 }, expect: { bot_multiple: 5, max_line: 325000 } }] },
      { name: 'Risk grade and cut-off', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST',
          inputs: [{ name: 'segment', type: 'string' }, { name: 'credit_score', type: 'number' }], outputs: [{ name: 'risk_grade', type: 'string' }],
          rules: [
            { id: 'r1', inputs: ['= NTC', '>= 550'], outputs: ['C'] },
            { id: 'r2', inputs: ['= NTC', '-'], outputs: ['D'], reasons: ['UL06'] },
            { id: 'r3', inputs: ['-', '>= 720'], outputs: ['A'] },
            { id: 'r4', inputs: ['-', '>= 660'], outputs: ['B'] },
            { id: 'r5', inputs: ['-', '>= 600'], outputs: ['C'] },
            { id: 'r6', inputs: ['-', '-'], outputs: ['D'], reasons: ['UL07'] },
          ] },
        tests: [{ name: 'Score 745', input: { segment: 'ETB pre-approved', credit_score: 745 }, expect: { risk_grade: 'A' } },
                { name: 'New to credit at 582', input: { segment: 'NTC', credit_score: 582 }, expect: { risk_grade: 'C' } },
                { name: 'Below cut-off', input: { segment: 'NTB', credit_score: 590 }, expect: { risk_grade: 'D', 'reasons.0': 'UL07' } }] },
      // illustrative bands, to be replaced by calibrated ones: they follow the score and not the cut-off, so a lower cut-off shows its cost.
      // Grade D has none: a request without a score is declined by its grade, not refused here for the missing field
      { name: 'Probability of default', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST',
          inputs: [{ name: 'risk_grade', type: 'string' }, { name: 'credit_score', type: 'number' }], outputs: [{ name: 'probability_of_default', type: 'number' }],
          rules: [
            { id: 'r1', inputs: ['!= D', '>= 720'], outputs: [0.02] },
            { id: 'r2', inputs: ['!= D', '>= 660'], outputs: [0.05] },
            { id: 'r3', inputs: ['!= D', '>= 600'], outputs: [0.1] },
            { id: 'r4', inputs: ['!= D', '>= 550'], outputs: [0.18] },
            { id: 'r5', inputs: ['!= D', '-'], outputs: [0.3] },
          ] },
        tests: [{ name: 'Score 745', input: { risk_grade: 'A', credit_score: 745 }, expect: { probability_of_default: 0.02 } },
                { name: 'Score 590', input: { risk_grade: 'C', credit_score: 590 }, expect: { probability_of_default: 0.18 } },
                { name: 'Score 540', input: { risk_grade: 'C', credit_score: 540 }, expect: { probability_of_default: 0.3 } },
                { name: 'Declined, no score', input: { risk_grade: 'D' }, expect: { probability_of_default: null } }] },
      { name: 'Line factor and interest rate', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST', settingNumbers: true,
          inputs: [{ name: 'risk_grade', type: 'string' }, { name: 'segment', type: 'string' }], outputs: [{ name: 'line_factor', type: 'number' }, { name: 'interest_rate', type: 'number' }],
          rules: [
            { id: 'r1', inputs: ['= A', '-'], outputs: [1, 'interest rate grade A of this product'] },
            { id: 'r2', inputs: ['= B', '-'], outputs: [0.8, 'interest rate grade B of this product'] },
            { id: 'r3', inputs: ['= C', '= NTC'], outputs: [0.3, 'interest rate grade C new to credit of this product'] },
            { id: 'r4', inputs: ['= C', '-'], outputs: [0.5, 'interest rate grade C of this product'] },
            { id: 'else', inputs: ['else', 'else'], outputs: [0, 0] },
          ] },
        tests: [{ name: 'Grade A', input: { risk_grade: 'A', segment: 'ETB' }, expect: { line_factor: 1 } },
                { name: 'New to credit, grade C', input: { risk_grade: 'C', segment: 'NTC' }, expect: { line_factor: 0.3 } }] },
      { name: 'Approved line', type: 'FORMULA', definition: { lines: [{ name: 'approved_line', expr: 'MIN(ROUND(max_line * line_factor / 1000, 0) * 1000, ROUNDDOWN(max_line / 1000, 0) * 1000, 1500000)' }] },
        tests: [{ name: 'Grade A on 325,000', input: { max_line: 325000, line_factor: 1 }, expect: { approved_line: 325000 } },
                { name: 'Never above the highest line', input: { max_line: 40500, line_factor: 1 }, expect: { approved_line: 40000 } },
                { name: 'New to credit on 27,000', input: { max_line: 27000, line_factor: 0.3 }, expect: { approved_line: 8000 } }] },
      { name: 'Affordability', type: 'DECISION_TABLE', definition: { hitPolicy: 'STANDARD',
          inputs: [{ name: 'dsr', type: 'number' }], outputs: [], rules: [{ id: 'r1', inputs: ['> 70'], outputs: [], reasons: ['UL08'] }] },
        tests: [{ name: 'Debt ratio 77.8%', input: { dsr: 77.8 }, expect: { 'reasons.0': 'UL08' } }] },
      // the last step: only a case the steps before it refer goes to a queue
      { name: 'Underwriter routing', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST',
          inputs: [{ name: 'top outcome so far', type: 'string' }, { name: 'approved_line', type: 'number' }, { name: 'segment', type: 'string' }],
          outputs: [{ name: 'review_queue', type: 'string' }, { name: 'required_skill', type: 'string' }, { name: 'review_priority', type: 'number' }],
          rules: [
            { id: 'r1', inputs: ['= Refer', '>= 500000', '-'], outputs: ['Senior underwriting', 'High value lending', 1] },
            { id: 'r2', inputs: ['= Refer', '-', '= NTC'], outputs: ['New to credit', 'Alternative data', 2] },
            { id: 'r3', inputs: ['= Refer', '-', '-'], outputs: ['Standard underwriting', 'Affordability', 3] },
          ] },
        tests: [{ name: 'Referred, line of 750,000', input: { 'top outcome so far': 'Refer', approved_line: 750000, segment: 'ETB pre-approved' }, expect: { review_queue: 'Senior underwriting', required_skill: 'High value lending', review_priority: 1 } },
                { name: 'Referred, new to credit', input: { 'top outcome so far': 'Refer', approved_line: 9000, segment: 'NTC' }, expect: { review_queue: 'New to credit', required_skill: 'Alternative data', review_priority: 2 } },
                { name: 'Referred, any other', input: { 'top outcome so far': 'Refer', approved_line: 68000, segment: 'ETB' }, expect: { review_queue: 'Standard underwriting', required_skill: 'Affordability', review_priority: 3 } },
                { name: 'Declined', input: { 'top outcome so far': 'Decline', approved_line: 750000, segment: 'NTC' }, expect: { review_queue: null, review_priority: null } }] },
    ],
    sample: { slug: 'unsecured-applicants', key: ['application_id'], rows: APPLICANTS },
    history: { slug: 'unsecured-history', key: ['application_id'], rows: pastApplications(600, 2027) },
    cases: APPLICANT_CASES,
  },
  {
    key: 'loan', name: 'Loan approval', goal: 'Approve loans people can repay and set a safe limit', words: /loan|credit|lend|กู้|สินเชื่อ|เครดิต/i,
    terms: [
      { term: 'monthly income', path: 'monthly_income', type: 'number', unit: '{currency}' },
      { term: 'monthly debt', path: 'monthly_debt', type: 'number', unit: '{currency}' },
      { term: 'credit score', path: 'credit_score', type: 'number' },
      { term: 'debt ratio', path: 'debt_ratio', type: 'number', unit: '%' },
      { term: 'loan limit', path: 'loan_limit', type: 'number', unit: '{currency}' },
      { term: 'approved', path: 'approved', type: 'boolean' },
    ],
    rules: [
      { name: 'Debt ratio and limit', type: 'FORMULA', definition: { lines: [{ name: 'debt_ratio', expr: 'ROUND(monthly_debt / monthly_income * 100, 1)' }, { name: 'loan_limit', expr: 'MIN(monthly_income * 10, 2000000)' }] },
        tests: [{ name: 'Income 30,000', input: { monthly_income: 30000, monthly_debt: 6000 }, expect: { debt_ratio: 20, loan_limit: 300000 } }] },
      { name: 'Who is approved', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST', inputs: [{ name: 'credit_score', type: 'number' }, { name: 'debt_ratio', type: 'number' }], outputs: [{ name: 'approved', type: 'boolean' }],
          rules: [{ id: 'r1', inputs: ['>= 650', '<= 40'], outputs: [true] }, { id: 'else', inputs: ['else', 'else'], outputs: [false] }] },
        tests: [{ name: 'Good score, low debt', input: { credit_score: 700, debt_ratio: 25 }, expect: { approved: true } }, { name: 'Low score', input: { credit_score: 580, debt_ratio: 20 }, expect: { approved: false } }] },
    ],
    cases: [
      { name: 'Good score, low debt', input: { monthly_income: 30000, monthly_debt: 6000, credit_score: 700 }, expected: { debt_ratio: 20, loan_limit: 300000, approved: true } },
      { name: 'Debt ratio 50%', input: { monthly_income: 30000, monthly_debt: 15000, credit_score: 720 }, expected: { debt_ratio: 50, approved: false } },
      { name: 'Low score', input: { monthly_income: 45000, monthly_debt: 5000, credit_score: 580 }, expected: { approved: false } },
      { name: 'High income reaches the ceiling', input: { monthly_income: 250000, monthly_debt: 50000, credit_score: 760 }, expected: { loan_limit: 2000000, approved: true } },
    ],
  },
  {
    key: 'eligibility', name: 'Benefit eligibility', goal: 'Decide who receives the benefit and how much', words: /eligib|benefit|welfare|สวัสดิการ|สิทธิ|เบี้ย/i,
    terms: [
      { term: 'age', path: 'age', type: 'number', unit: 'years' },
      { term: 'annual income', path: 'annual_income', type: 'number', unit: '{currency}' },
      { term: 'eligible', path: 'eligible', type: 'boolean' },
      { term: 'monthly benefit', path: 'monthly_benefit', type: 'number', unit: '{currency}' },
    ],
    rules: [
      { name: 'Who receives the benefit', type: 'DECISION_TABLE', definition: { hitPolicy: 'FIRST', inputs: [{ name: 'age', type: 'number' }, { name: 'annual_income', type: 'number' }], outputs: [{ name: 'eligible', type: 'boolean' }, { name: 'monthly_benefit', type: 'number' }],
          rules: [{ id: 'r1', inputs: ['>= 80', '<= 100000'], outputs: [true, 1000] }, { id: 'r2', inputs: ['>= 60', '<= 100000'], outputs: [true, 600] }, { id: 'else', inputs: ['else', 'else'], outputs: [false, 0] }] },
        tests: [{ name: 'Aged 82, low income', input: { age: 82, annual_income: 50000 }, expect: { eligible: true, monthly_benefit: 1000 } }, { name: 'Aged 45', input: { age: 45, annual_income: 50000 }, expect: { eligible: false } }] },
    ],
    cases: [
      { name: 'Aged 82, low income', input: { age: 82, annual_income: 50000 }, expected: { eligible: true, monthly_benefit: 1000 } },
      { name: 'Aged 65, low income', input: { age: 65, annual_income: 50000 }, expected: { eligible: true, monthly_benefit: 600 } },
      { name: 'Aged 82, income above the limit', input: { age: 82, annual_income: 150000 }, expected: { eligible: false } },
      { name: 'Aged 45', input: { age: 45, annual_income: 50000 }, expected: { eligible: false } },
    ],
  },
];

export function list() { return TEMPLATES.map(t => ({ key: t.key, name: t.name, goal: t.goal, decisions: t.rules.length + (t.strategy ? 1 : 0), terms: t.terms.length })); }
export function match(description: string) { const d = String(description || ''); return (TEMPLATES.find(t => t.words.test(d)) || TEMPLATES.find(t => t.key === 'eligibility')!).key; }

const expectations = (e: Record<string, any>) => Object.entries(e).map(([path, value]) => ({ kind: 'equals' as const, path, value }));

export async function start(data: { projectId: string; template?: string; description?: string; name?: string }, user: AuthUser) {
  // money words take the organization's currency (Organization settings › General), none when not set
  const cur = await (async () => { try { const pr = await prisma.project.findFirst({ where: { OR: [{ id: data.projectId }, { slug: data.projectId }] }, select: { workspace: { select: { settings: true } } } }); return String((pr?.workspace?.settings as any)?.currency || ''); } catch { return ''; } })();
  const p = await assertEdit(data.projectId, user, 'products'); await (await import('../services/freeze.js')).assertNotFrozen(p.id, user);
  const key = data.template || match(data.description || '');
  const tpl = TEMPLATES.find(t => t.key === key); if (!tpl) throw new ValidationError('Unknown template');
  const { upsertTerm } = await import('./vocabulary.js');
  const { createRule } = await import('../services/rules.service.js');
  const { createFlow } = await import('../services/flows.service.js');
  const { createCase } = await import('./testing.js');
  // the template may change words and reasons live products use: what callers get now is kept first
  await (await import('./product-live.js')).keepLive(p.id);
  // before the rules that read them; without the right on the product nothing is made
  if (tpl.settings?.length && tpl.product) await (await import('./product-settings.js')).startSettings(p.id, tpl.product, tpl.settings, user);

  const topic = await prisma.topic.create({ data: { projectId: p.id, name: (data.name || '').trim() || tpl.name, goal: tpl.goal, description: data.description?.trim() || null, createdById: user.userId, product: tpl.product || null } });
  await (await import('../services/governance.service.js')).audit(p.id, user, 'product.create', 'topic', topic.id, { name: topic.name, template: tpl.key });
  if (tpl.reasons?.length) {
    // codes the project already has keep their own text and outcome
    const have = new Set((await prisma.reasonCode.findMany({ where: { projectId: p.id, deletedAt: null }, select: { code: true } })).map(x => x.code));
    const rows = tpl.reasons.filter(r => !have.has(r.code));
    if (rows.length) await (await import('./reasons.js')).bulk({ projectId: p.id, rows }, user);
  }
  // existing terms are kept; a placeholder term (named like its field) gets the template's business name
  const have = new Map((await prisma.vocabularyTerm.findMany({ where: { projectId: p.id }, select: { id: true, path: true, term: true } })).map(x => [x.path, x]));
  for (const t of tpl.terms) {
    const ex = have.get(t.path);
    if (!ex) await upsertTerm({ projectId: p.id, term: t.term, path: t.path, type: t.type, unit: t.unit === '{currency}' ? (cur || undefined) : t.unit, values: t.values }, user).catch(() => {});
    else if (ex.term === ex.path) await prisma.vocabularyTerm.update({ where: { id: ex.id }, data: { term: t.term, type: t.type, unit: t.unit || null, values: t.values || [] } }).catch(() => {});
  }

  for (const r of tpl.rules) {
    const rule: any = await createRule({ project_id: p.id, name: r.name, type: r.type, definition: r.definition, topic_id: topic.id } as any, user);   // made in the product, so the product's right decides
    for (const c of r.tests) await createCase({ name: c.name, targetType: 'rule', targetId: rule.id, input: c.input, expectations: expectations(c.expect) }, user).catch(() => {});
  }
  if (tpl.strategy) {
    const s = tpl.strategy; const ids = s.steps.map(([k], i) => `${k}${i}`);
    const graph = { nodes: s.steps.map(([type, d], i) => ({ id: ids[i], type, position: { x: 60 + (i % 4) * 300, y: 80 + Math.floor(i / 4) * 180 }, data: { kind: type, ...d } })), edges: ids.slice(1).map((id, i) => ({ id: `e${i}`, source: ids[i], target: id })) };
    const f: any = await createFlow({ name: s.name, projectId: p.id, graph, kind: 'DECISION', topicId: topic.id } as any, user);
    for (const c of s.tests) await createCase({ name: c.name, targetType: 'decision_flow', targetId: f.id, input: c.input, expectations: expectations(c.expect) }, user).catch(() => {});
  }
  for (const s of [tpl.sample, tpl.history]) if (s) {
    const ds = await import('../data/datasets-runtime.js');
    if (!(await ds.ownDataset(p.id, s.slug)).row) {
      const d = await ds.ensureDataset(p.id, s.slug, s.key);
      const snap = await ds.writeSnapshot(d.id, null, s.rows, s.key, [], { source: 'template' }, 0);
      await ds.activate(d.id, snap.id);
    }
  }
  if (tpl.key === 'budget') {
    // sample requests as a data set, so Simulate has something to run on
    const ds = await import('../data/datasets-runtime.js');
    const slug = 'budget-requests';
    if (!(await ds.ownDataset(p.id, slug)).row) {
      const d = await ds.ensureDataset(p.id, slug, ['name']);
      const snap = await ds.writeSnapshot(d.id, null, BUDGET_REQUESTS, ['name'], [], { source: 'template' }, 0);
      await ds.activate(d.id, snap.id);
    }
  }
  if (tpl.cases?.length) await (await import('./topic-run.js')).importCases({ topicId: topic.id, rows: tpl.cases }, user);
  // run the new test cases so the topic opens with real results
  const { runForTarget } = await import('./testing.js');
  if (tpl.cases?.length) await runForTarget('topic', topic.id).catch(() => {});
  const rs = await prisma.rule.findMany({ where: { topicId: topic.id }, select: { id: true } });
  const fs = await prisma.flow.findMany({ where: { topicId: topic.id }, select: { id: true } });
  for (const r of rs) await runForTarget('rule', r.id).catch(() => {});
  for (const f of fs) await runForTarget('decision_flow', f.id).catch(() => {});
  return topic;
}
