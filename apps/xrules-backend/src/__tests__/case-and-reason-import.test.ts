// npx tsx --test src/__tests__/case-and-reason-import.test.ts
// Bringing in cases and reasons loses nothing: a blank that must be blank is checked, a product's test sheet takes new
// rows, a reason without a final decision keeps it, and a product can name the word for the final reason text.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { prisma } from '../config/database.js';
import { importCases, topicSettings } from '../platform/topic-run.js';
import { createCase } from '../platform/testing.js';
import { bulk } from '../platform/reasons.js';
import { update as updateTopic } from '../platform/topics.js';

const user: any = { userId: 'u1', tenant: { id: 'w1' } };
const topic: any = { id: 't1', projectId: 'p1', name: 'Card', product: null, settings: {}, deletedAt: null };
const cases: any[] = []; const reasons: any[] = [];
const stub = (model: string, fns: Record<string, any>) => Object.assign((prisma as any)[model], fns);
before(() => {
  const project = { id: 'p1', slug: 'p1', workspaceId: 'w1', settings: {} }; const member = { id: 'm1', userId: 'u1', workspaceId: 'w1', role: 'OWNER' };
  stub('project', { findMany: async () => [project], findUnique: async () => project, findFirst: async () => project });
  stub('projectFreeze', { findUnique: async () => null });
  stub('workspaceMember', { findUnique: async () => member, findFirst: async () => member, findMany: async () => [member] });
  stub('workspace', { findUnique: async () => ({ id: 'w1', slug: 'w', settings: {} }), findFirst: async () => ({ id: 'w1', slug: 'w', settings: {} }) });
  stub('user', { findUnique: async () => ({ id: 'u1', isSystemAdmin: false }), findFirst: async () => ({ id: 'u1', isSystemAdmin: false }) });
  stub('rule', { findMany: async () => [] }); stub('productSetting', { findMany: async () => [] }); stub('decisionLimit', { findMany: async () => [] }); stub('reviewRequest', { findFirst: async () => null });
  stub('projectMember', { findUnique: async () => null, findFirst: async () => null, findMany: async () => [] });
  stub('topic', { findMany: async () => [], findFirst: async (q: any) => (q.where.id === 't1' ? topic : null), findUnique: async () => topic, update: async (q: any) => Object.assign(topic, q.data) });
  stub('testCase', { findMany: async () => cases, create: async (q: any) => { cases.push(q.data); return q.data; } });
  stub('reasonCode', { findMany: async () => reasons.map(r => ({ ...r })), create: async (q: any) => { const r = { id: q.data.code, ...q.data }; reasons.push(r); return r; }, update: async (q: any) => Object.assign(reasons.find(r => r.id === q.where.id), q.data) });
  (prisma as any).$transaction = async (x: any) => Promise.all(x);
});

test('an expected null is checked as blank, an empty cell is not checked', async () => {
  await importCases({ topicId: 't1', rows: [{ name: 'a', input: { x: 1 }, expected: { y: null, z: 1, w: '' } }] }, user);
  assert.deepEqual(cases[0].expectations, [{ kind: 'equals', path: 'y', value: null }, { kind: 'equals', path: 'z', value: 1 }]);
});

test('a new row in a product\'s test sheet is kept with the product', async () => {
  const c: any = await createCase({ name: 'b', targetType: 'topic', targetId: 't1', input: { x: 1 }, expectations: [{ kind: 'equals', path: 'y', value: null }] as any }, user);
  assert.deepEqual([c.targetType, c.targetId, c.projectId, c.ruleId], ['topic', 't1', 'p1', null]);
  await assert.rejects(createCase({ name: 'b', targetType: 'topic', targetId: 'gone', input: {}, expectations: [{ kind: 'equals', path: 'y', value: 1 }] as any }, user), /not found/i);
});

test('a reason without a final decision comes in, and stays that way unless the row names one', async () => {
  await bulk({ projectId: 'p1', rows: [{ code: 'M1', noFinal: true, result: 'Decline', priority: 50 }] }, user);
  assert.deepEqual([reasons[0].outcome, reasons[0].text, reasons[0].result], ['', '', 'Decline']);
  await bulk({ projectId: 'p1', rows: [{ code: 'M1', text: 'Seen', outcome: '' }] }, user);
  assert.deepEqual([reasons[0].outcome, reasons[0].text], ['', 'Seen']);
  await bulk({ projectId: 'p1', rows: [{ code: 'M1', text: 'Seen', outcome: 'Refer' }] }, user);
  assert.equal(reasons[0].outcome, 'Refer');
  await assert.rejects(bulk({ projectId: 'p1', rows: [{ code: 'M2', text: '' }] }, user), /needs a code and a text/);
});

test('the product names the word that receives the final reason text', async () => {
  await updateTopic('t1', { settings: { outputs: { reasonText: 'FinalReason' } } } as any, user);
  assert.equal(topicSettings(topic).outputs.reasonText, 'FinalReason');
});
