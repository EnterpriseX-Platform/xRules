// npx tsx --test src/__tests__/move-notes.test.ts
// Why a release was moved, and what was checked before it, stay with the move: a promotion, a change of release, a roll back,
// and the release of one unit; and both are read back per release and in the evidence.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as envs from '../services/environments.service.js';
import * as releases from '../services/releases.service.js';
import * as gate from '../platform/gate.js';
import * as ops from '../platform/ops.js';
import * as units from '../platform/units.js';
import { evidenceText } from '../platform/evidence.js';
import { checksText, movesOf, moveText, noteOf } from '../platform/move-notes.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
let P: Record<string, any>;
const at = () => ({ createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const path = (prod: any = {}, uat: any = {}) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, promotionPath: [{ name: 'UAT', gate: 'none', ...uat }, { name: 'PROD', gate: 'none', ...prod }] }; };
const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [], bundle: { parts: {} } }, pinnedIn: [], ...at(), ...o });
const unit = (id: string, key = 'Gold Card') => release(id, { manifest: { format: 'xrules-unit-release', unit: `product:${key}`, kind: 'product', key, unitVersion: 1, content: { kind: 'product', key, topics: [], rules: [], flows: [], contract: { inputs: [], outputs: [] } }, pins: [], requiredEnv: [], overridable: [], checksum: id } });
const last = (action: string) => db('auditLog').filter(a => a.action === action).at(-1);
/** The checks of Ready to go live as they stood after a run in which everything passed. */
const ready = async () => { await gate.run({ projectId: 'p1', product: 'Gold Card', wait: true }, P.boss); while ((await gate.gate('p1', 'Gold Card', P.boss)).running) await new Promise(r => setTimeout(r, 5));
  last('gate.run').details.results = [{ suite: 'Expected results', team: 'cp', blocking: true, ok: true, lines: [{ name: 'a', ok: true }, { name: 'b', ok: true }] }]; };
beforeEach(() => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV; const w = get('workspace', 'ws1'); w.settings = { ...w.settings, requireApproval: true };
  P = Object.fromEntries(['cp', 'pa', 'ops'].map(k => [k, person(k)])); P.boss = person('boss', 'OWNER');
  setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'Policy Approver', members: ['pa'] }, { name: 'Ops / Release', members: ['ops'] }]);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...at() });
});

test('a promotion and a change of release keep the note and the checks of the stage', async () => {
  release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); env('prod', 'PROD'); env('demo', 'Demo'); path({ gate: 'all' }); await ready();
  await ops.promote({ releaseId: 'R1', to: 'PROD', note: '  New limits from May  ' }, P.ops);
  const d = last('release.promote').details; assert.equal(d.note, 'New limits from May'); assert.equal(d.checks.gate, 'all'); assert.deepEqual(d.checks.products, [{ product: 'Gold Card', checks: 2, passed: 2 }]); assert.deepEqual(d.checks.tests, { total: 0, passed: 0 }); assert.ok(new Date(d.checks.at) <= new Date());
  await envs.pinRelease('prod', 'R1', P.ops, 'Put it back'); const p = last('environment.pin').details; assert.deepEqual([p.note, p.checks.ranBefore, p.checks.tests], ['Put it back', true, undefined]);
  await envs.pinRelease('demo', 'R1', P.ops, '   '); assert.deepEqual(['note' in last('environment.pin').details, 'checks' in last('environment.pin').details], [false, false], 'nothing was written, and nothing is asked there');
  const moves = (await releases.get('R1', P.ops)).moves; assert.deepEqual(moves.map(m => [m.environment, m.by, m.note]), [['Demo', 'ops@x', null], ['PROD', 'ops@x', 'Put it back'], ['PROD', 'ops@x', 'New limits from May']]);
  release('R2'); assert.deepEqual((await releases.get('R2', P.ops)).moves, []);
});
test('a move that somebody else approves keeps who asked, who agreed, the note and the checks as they are then', async () => {
  release('R1'); env('uat', 'UAT', { releaseId: 'R1' }); env('prod', 'PROD'); path({ gate: 'tests', approval: true });
  const out: any = await ops.promote({ releaseId: 'R1', to: 'PROD', note: 'please' }, P.ops); const q = get('reviewRequest', out.review); assert.deepEqual([q.note, q.evidence.checks.gate], ['please', 'tests']);
  await gov.decide(q.id, 'APPROVED', 'fine', P.pa); const d = last('release.promote').details; assert.deepEqual([d.requestedBy, d.approvedBy, d.note, d.checks.gate], ['ops@x', 'pa@x', 'please', 'tests']);
  assert.deepEqual((await releases.get('R1', P.ops)).moves.map(m => [m.requestedBy, m.approvedBy]), [['ops@x', 'pa@x']]);
});
test('a roll back keeps why, who asked and who agreed', async () => {
  release('R1'); release('R2'); env('uat', 'UAT', { releaseId: 'R2' }); const q: any = await ops.requestRollback('R1', 'Too many declines', P.ops);
  await gov.decide(q.id, 'APPROVED', undefined, P.pa); const d = last('environment.pin').details; assert.deepEqual([d.note, d.requestedBy, d.approvedBy, d.rolledBackTo, d.from], ['Too many declines', 'ops@x', 'pa@x', 'R1', 'R2']);
  const now = get('release', get('environment', 'uat').releaseId); assert.equal(now.description, 'Rollback to R1: Too many declines'); assert.deepEqual((await movesOf(now)).map(m => m.note), ['Too many declines']);
  release('R3'); await ops.performRollback('R3', P.boss); assert.equal('note' in last('environment.pin').details, false); assert.equal(get('release', get('environment', 'uat').releaseId).description, 'Rollback to R3');
});
test('the release of one unit keeps the note and the checks, put live now, at a time, for a share of the calls, and rolled back', async () => {
  unit('u1'); unit('u2'); env('uat', 'UAT'); path({}, { gate: 'tests' }); const pin = () => get('environment', 'uat').overrides.units['product:Gold Card'];
  const go = async (releaseId: string, o: any = {}) => { const q: any = await units.requestActivate({ releaseId, env: 'UAT', ...o }, P.ops); await gov.decide(q.review, 'APPROVED', undefined, P.pa); };
  await go('u1', { note: 'First one' }); assert.equal(pin().history.at(-1).note, 'First one'); const d = last('unit.activate').details; assert.deepEqual([d.note, d.checks.gate, d.approvedBy, d.requestedBy], ['First one', 'tests', 'pa@x', 'ops@x']);
  await go('u2', { note: 'A tenth of the calls', canaryPercent: 10 }); assert.equal(pin().canary.note, 'A tenth of the calls'); await units.completeCanary({ projectId: 'p1', env: 'UAT', unit: 'product:Gold Card' }, P.ops); assert.deepEqual([pin().releaseId, pin().history.at(-1).note], ['u2', 'A tenth of the calls']);
  const back: any = await units.requestRollback({ projectId: 'p1', env: 'UAT', unit: 'product:Gold Card', note: 'Wrong price' }, P.ops); await gov.decide(back.review, 'APPROVED', undefined, P.pa); assert.deepEqual([pin().releaseId, pin().history.at(-1).note, last('unit.rollback').details.note], ['u1', 'Wrong price', 'Wrong price']);
  await go('u2', { note: 'Tonight', at: new Date(Date.now() + 3_600_000).toISOString() }); assert.deepEqual([pin().scheduled.note, last('unit.activate.scheduled').details.note, last('unit.activate.scheduled').details.requestedBy], ['Tonight', 'Tonight', 'ops@x']);
  assert.equal(pin().scheduled.checks.ranBefore, true);
});
test('the note and the checks in words, for a report', () => {
  assert.equal(noteOf('  x '), 'x'); for (const v of ['', '  ', null, undefined, 5, {}]) assert.equal(noteOf(v), null); assert.equal(noteOf('a'.repeat(3000))!.length, 2000);
  assert.equal(checksText({ gate: 'all', products: [{ product: 'Gold Card', checks: 12, passed: 12 }], tests: { total: 5, passed: 5 } }), 'Passed before it: Gold Card 12 of 12 checks, 5 of 5 test cases');
  assert.equal(checksText({ gate: 'none' }), 'No checks asked for'); assert.equal(checksText({ gate: 'tests', tests: { total: 0, passed: 0 } }), ''); assert.equal(checksText({ gate: 'all', ranBefore: true }), 'Ran there before, not checked again'); for (const v of [null, 'all', { ok: true }]) assert.equal(checksText(v), '');
  assert.equal(moveText({ to: 'PROD', note: 'May' }, o => JSON.stringify(o)), 'Note: May · {"to":"PROD"}'); assert.equal(moveText({ to: 'PROD' }, o => JSON.stringify(o)), '{"to":"PROD"}');
  assert.equal(evidenceText({ tests: { total: 3, passed: 3 }, checks: { gate: 'all', at: 'x', products: [{ product: 'Gold Card', checks: 2, passed: 2 }], tests: { total: 3, passed: 3 } } }), 'Tests 3/3 passed · Passed before it: Gold Card 2 of 2 checks');
});
