// npx tsx --test src/__tests__/rule-events.test.ts
// What webhooks hear of rules and jobs: what they need to look it up, once it is finished, and never from a simulation.
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import axios from 'axios';
import { db, person, reset } from './fakes.js';
import { tellRule } from '../platform/rule-events.js';
import { rehearse } from '../platform/reach-out.js';
import { decrypt } from '../services/connections.service.js';
import * as jobs from '../services/jobs.service.js';
import * as rules from '../services/rules.service.js';

const at = { createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) }; let admin: any;
/** Every address here is refused, so nothing leaves the test and each message is kept in its row. */
const hook = (id: string, events: string[], ruleIds: string[] = []) => db('webhook').push({ id, workspaceId: 'ws1', name: id, url: 'http://127.0.0.1:1/', events, ruleIds, active: true, secret: 's', ...at });
const told = async () => { await new Promise(f => setTimeout(f, 80)); return db('webhookDelivery').map(d => { const m = JSON.parse(decrypt(d.body)); return [d.webhookId, m.event, m.data]; }); };
beforeEach(() => {
  reset(); mock.restoreAll(); mock.method(console, 'warn', () => {}); admin = person('admin', 'ADMIN');
  db('rule').push({ id: 'r1', projectId: 'p1', slug: 'limit', alias: null, name: 'Limit', type: 'FORMULA', status: 'PUBLISHED', version: 3, tags: [], definition: { lines: [] }, inputSchema: null, outputSchema: null, ruleVariables: null, engine: null, locked: false, library: false, topicId: null, libraryRef: null, createdById: 'admin', ...at });
});

test('a rule: its id, name and version, for the webhooks that listen to it', async () => {
  hook('all', ['rule.published']); hook('mine', ['rule.published'], ['r1']); hook('other', ['rule.published'], ['r2']); hook('calls', ['execute.success']);
  await tellRule('rule.published', 'r1'); const data = { ruleId: 'r1', slug: 'limit', name: 'Limit', version: 3, projectId: 'p1' };
  assert.deepEqual((await told()).sort(), [['all', 'rule.published', data], ['mine', 'rule.published', data]]);
});
test('a rule that is gone, and a simulation, tell nobody', async () => {
  hook('all', ['rule.published']); await tellRule('rule.published', 'gone'); await rehearse(new Set(), () => tellRule('rule.published', 'r1')); assert.deepEqual(await told(), []);
});
test('archiving a rule is told; another change is not', async () => {
  hook('all', ['rule.archived']); await rules.updateRule('r1', { description: 'x' }, admin); assert.deepEqual(await told(), []);
  await rules.updateRule('r1', { status: 'archived' }, admin); assert.deepEqual((await told()).map(x => [x[1], x[2].ruleId]), [['rule.archived', 'r1']]);
});
test('a job: how it ended, not what it read or wrote', async () => {
  hook('jobs', ['job.completed', 'job.failed']); db('flow').push({ id: 'f1', projectId: 'p1', slug: 'f1', name: 'Load', kind: 'INTEGRATION', version: 1, status: 'DRAFT', tags: [], graph: { nodes: [{ id: 'a', type: 'apiInput' }, { id: 'b', type: 'transform' }], edges: [] }, ...at });
  let fail = false; mock.method(axios, 'post', (async () => { if (fail) throw new Error('Ann is not found'); return { data: { output: { person: 'Ann' } } }; }) as any);
  const one = await jobs.start('f1', undefined, { person: 'Ann' }, undefined, admin); await told(); fail = true; const two = await jobs.start('f1', undefined, {}, undefined, admin); const all = await told();
  assert.deepEqual(all, [['jobs', 'job.completed', { jobId: one.id, flowId: 'f1', state: 'COMPLETED', statusCode: 'JOB_SUCCESS' }], ['jobs', 'job.failed', { jobId: two.id, flowId: 'f1', state: 'ERROR', statusCode: 'JOB_ERROR' }]]);
});
