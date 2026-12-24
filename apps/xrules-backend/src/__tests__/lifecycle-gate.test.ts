// npx tsx --test src/__tests__/lifecycle-gate.test.ts
// Waiting approval locks the item; "Approve and go live" is refused on failing tests, missing sign-off, a changed
// draft and self-approval (allowed only in Testing mode outside PROD, never in PROD).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { assertEditable } from '../services/lock.js';
import { approvalGate } from '../services/governance.service.js';

const WS = 'ws1', P = 'p1';
let settings: any = {}; let cases: any[] = []; let ofProduct: any[] = []; let topicId: string | null = null; let stages = [{ name: 'Decide', items: ['r1'] }]; let definition: any = { rules: [1] };
const me = { userId: 'u1', email: 'owner@x', tenant: { id: WS, slug: 'demo', role: 'OWNER' } } as any;
const fake: Record<string, any> = {
  projectFreeze: { findUnique: async () => null },
  workspace: { findMany: async () => [], findUnique: async () => ({ id: WS, slug: 'demo', settings }) , update: async () => ({}) },
  workspaceMember: { findFirst: async () => ({ workspaceId: WS, userId: 'u1', role: 'OWNER' }) },
  user: { findUnique: async () => ({ id: 'u1', isSystemAdmin: false }) },
  project: { findUnique: async () => ({ id: P, workspaceId: WS }), findFirst: async () => ({ id: P, workspaceId: WS }) },
  projectMember: { findFirst: async () => ({ projectId: P, role: 'EDITOR' }), findUnique: async () => ({ projectId: P, role: 'EDITOR' }), findMany: async () => [{ projectId: P }] },
  rule: { findUnique: async () => ({ id: 'r1', projectId: P, topicId, type: 'DECISION_TABLE', tags: [], createdById: 'other', definition, version: 2 }), findMany: async () => [{ id: 'r1', slug: 'r1', alias: null, definition }] },
  flow: { findMany: async () => [] }, flowVersion: { groupBy: async () => [] },
  ruleVersion: { findFirst: async () => null, findMany: async () => [], groupBy: async () => [] },
  topic: { findUnique: async () => null, findFirst: async () => ({ id: 't1', projectId: P, shape: 'steps', stages }), findMany: async () => [] },
  reasonCode: { findMany: async () => [] }, vocabularyTerm: { findMany: async () => [] }, valueSet: { findMany: async () => [] }, productSetting: { findMany: async () => [] }, decisionLimit: { findMany: async () => [] },
  reviewRequest: { findMany: async () => [], count: async () => 0 },
  testCase: { count: async (q: any) => (q.where.targetType !== 'topic' ? cases : ofProduct).length, findMany: async (q: any) => { const all = (q.where.targetType !== 'topic' ? cases : ofProduct).map((c, i) => ({ id: `c${i}`, ...c }));
    if (JSON.stringify(q.where).includes('"onRequest"')) return []; /* no result is kept beside the last one */ return q.where.targetType === 'topic' && q.where.AND ? all.filter(c => c.ranOnThis) : all; } },
  auditLog: { create: async () => ({}), findMany: async () => [] }, environment: { findFirst: async () => null, findMany: async () => [] }, systemSetting: { findUnique: async () => null }, release: { findFirst: async () => null },
};
for (const [k, v] of Object.entries(fake)) Object.defineProperty(prisma, k, { value: v, configurable: true });
const review = (over: any = {}) => ({ id: 'rv', projectId: P, targetType: 'rule', targetId: 'r1', status: 'PENDING', submittedBy: 'someone@x', signedOffAt: null,
  snapshot: { type: 'DECISION_TABLE', definition: { rules: [1] }, version: 2, live: null, liveVersion: null }, ...over });

test('an item waiting for approval cannot be edited; tags may still change', () => {
  assert.throws(() => assertEditable({ reviewState: 'PENDING' }, 'This rule', { definition: {} }), /waiting for approval/);
  assert.throws(() => assertEditable({ reviewState: 'PENDING' }, 'This rule'), /Withdraw/);
  assert.doesNotThrow(() => assertEditable({ reviewState: 'PENDING' }, 'This rule', { tags: ['x'] }));
  assert.doesNotThrow(() => assertEditable({ reviewState: 'NONE' }, 'This rule', { definition: {} }));
});

test('approve is blocked when tests fail or there are none', async () => {
  process.env.XRULES_ENV = 'QA'; settings = { testingMode: false }; definition = { rules: [1] };
  cases = [];
  assert.ok((await approvalGate(review(), me, WS)).blocks.includes('no test cases'));
  cases = [{ lastStatus: 'PASS' }, { lastStatus: 'FAIL' }];
  assert.ok((await approvalGate(review(), me, WS)).blocks.includes('1 of 2 test cases fail'));
  cases = [{ lastStatus: 'PASS' }, { lastStatus: null }, { lastStatus: 'PENDING' }];
  assert.ok((await approvalGate(review(), me, WS)).blocks.includes('2 of 3 test cases were not run yet'));
  cases = [{ lastStatus: 'PASS' }];
  assert.deepEqual((await approvalGate(review(), me, WS)).blocks, []);
});

test('a step without cases of its own is tested by the cases of its product', async () => {
  cases = []; topicId = 't1'; ofProduct = [{ id: 'a', lastStatus: 'PASS', ranOnThis: true }]; assert.deepEqual((await approvalGate(review(), me, WS)).blocks, []);
  // a result from before the step was changed says nothing about the change, and cases that never run the step do not test it
  ofProduct = [{ id: 'a', lastStatus: 'PASS', ranOnThis: true }, { id: 'b', lastStatus: 'PASS' }]; assert.ok((await approvalGate(review(), me, WS)).blocks.includes('1 of 2 test cases of the product were not run on this change yet'));
  stages = [{ name: 'Decide', items: ['other'] }]; assert.match((await approvalGate(review(), me, WS)).blocks.join(), /^no test cases: no step of its product runs it/); stages = [{ name: 'Decide', items: ['r1'] }];
  ofProduct = [{ id: 'a', lastStatus: 'FAIL', ranOnThis: true }]; assert.ok((await approvalGate(review(), me, WS)).blocks.includes('1 of 1 test cases fail'));
  ofProduct = []; assert.ok((await approvalGate(review(), me, WS)).blocks.includes('no test cases')); topicId = null; ofProduct = [{ lastStatus: 'PASS' }];
  assert.ok((await approvalGate(review(), me, WS)).blocks.includes('no test cases'), 'a rule outside a product needs its own');
});

test('approve is blocked when the draft changed after submit (the snapshot is what goes live)', async () => {
  cases = [{ lastStatus: 'PASS' }]; definition = { rules: [1, 2] };
  assert.ok((await approvalGate(review(), me, WS)).blocks.some(b => b.startsWith('it changed after')));
  definition = { rules: [1] };
});

test('self-approval: off unless Testing mode is on, and never in PROD', async () => {
  cases = [{ lastStatus: 'PASS' }];
  process.env.XRULES_ENV = 'QA'; settings = { testingMode: false };
  assert.ok((await approvalGate(review({ submittedBy: 'owner@x' }), me, WS)).blocks.some(b => b.includes('self-approval is off')));
  settings = { testingMode: true };
  assert.deepEqual((await approvalGate(review({ submittedBy: 'owner@x' }), me, WS)).blocks, []);
  process.env.XRULES_ENV = 'PROD';
  assert.ok((await approvalGate(review({ submittedBy: 'owner@x' }), me, WS)).blocks.some(b => b.includes('self-approval is off')));
  process.env.XRULES_ENV = 'QA';
});

test('approve waits for Validation sign-off when a team holds validate', async () => {
  cases = [{ lastStatus: 'PASS' }];
  settings = { testingMode: false, access: { enabled: true, teams: [{ id: 't1', name: 'Validation', ssoGroups: [], products: [], members: [], rights: { shared_rules: ['validate'] } }, { id: 't2', name: 'Approvers', ssoGroups: [], products: [], members: ['u1'], rights: { shared_rules: ['approve'] } }] } };
  const g = await approvalGate(review(), me, WS);
  assert.ok(g.blocks.includes('Validation has not signed off'), JSON.stringify(g.blocks));
  assert.ok(!(await approvalGate(review({ signedOffAt: new Date() }), me, WS)).blocks.includes('Validation has not signed off'));
});
