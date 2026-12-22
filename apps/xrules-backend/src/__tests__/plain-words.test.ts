// npx tsx --test src/__tests__/plain-words.test.ts
// The words people read: data (never word), outcome (never decision), live settings (never live parameters), product (never topic).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import * as gov from '../services/governance.service.js';
import { CAPABILITIES } from '../services/access.service.js';
import { productionReadOnly } from '../modules/index.js';
import { splitProblems } from '../services/rule-tables.js';
import { plainCalcError } from '../services/execute.service.js';

let appr: any, both: any;
beforeEach(() => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; delete process.env.XRULES_ENV;
  person('cp'); [appr, both] = ['appr', 'both'].map(x => person(x));
  setTeams([{ name: 'Credit Policy', members: ['cp', 'both'] }, { name: 'Policy Approver', members: ['appr', 'both'] }]);
  const w = db('workspace').find(r => r.id === 'ws1')!; w.settings = { ...w.settings, requireApproval: true };
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'questions', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, createdAt: new Date(), updatedAt: new Date() });
});

// a request keeps its lines as they were written, so one sent before the name changed still says Word
for (const line of ['Data field income: type text → number', 'Word income: type text → number'])
  test(`whoever changed a data field of a request does not approve it (${line.split(' income')[0]})`, async () => {
    db('reviewRequest').push({ id: 'r1', projectId: 'p1', targetType: 'topic', targetId: 't1', title: 'Gold Card', status: 'PENDING', submittedBy: 'cp@x', submittedById: 'cp', createdAt: new Date(), signedOffAt: null, decidedAt: null, snapshot: { changes: [line] } });
    db('auditLog').push({ id: 'a1', workspaceId: 'ws1', userId: 'both', action: 'word.update', resource: 'word', resourceId: 'w1', details: { projectId: 'p1', name: 'income' }, createdAt: new Date() });
    assert.match((await gov.gate('r1', both)).blocks.join(), /someone else approves it/); assert.doesNotMatch((await gov.gate('r1', appr)).blocks.join(), /someone else/);
  });
test('live settings have one name, in the rights and when production refuses a change', () => {
  assert.equal(CAPABILITIES.find(c => c.key === 'edit_live_params')!.label, 'Edit live settings');
  process.env.XRULES_ENV = 'PRODUCTION'; let said: any;
  try { productionReadOnly({ method: 'POST', path: '/rules' }, { status: () => ({ json: (b: any) => { said = b; } }) }, () => { throw new Error('let through'); }); } finally { delete process.env.XRULES_ENV; }
  assert.match(said.error.message, /use Live settings$/);
});
test('messages about a name that is not known speak of data', () => {
  assert.equal(plainCalcError(new Error('NOPE is not defined'), 'NOPE + 1', 1).error, 'uses "NOPE" which is not in the data list yet');
  assert.ok(splitProblems({ kind: 'split', key: '', arms: [] } as any).includes('Choose the data field that keeps an applicant on the same side'));
});
