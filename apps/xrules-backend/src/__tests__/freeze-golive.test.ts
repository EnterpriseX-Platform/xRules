// npx tsx --test src/__tests__/freeze-golive.test.ts
// Going live in a project that is frozen: a new release waits, a planned one and an approved live setting go live at the first look after
// the last day and say so until then, and the way back (roll back, automatic roll back, emergency fix) stays open the whole time.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import { localStamp } from '../utils/stamp.js';
import * as gov from '../services/governance.service.js';
import * as envs from '../services/environments.service.js';
import * as ops from '../platform/ops.js';
import * as units from '../platform/units.js';
import { emergencyFix, emergencyRevert } from '../services/breakglass.service.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
let P: Record<string, any>;
const at = () => ({ createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const day = (n: number) => localStamp(new Date(Date.now() + n * 86_400_000)).slice(0, 10);
const frozen = (o: any = {}) => { db('projectFreeze').length = 0; db('projectFreeze').push({ id: 'fz', projectId: 'p1', fromDay: day(-1), toDay: day(5), reason: 'Compared with the old system', exceptions: [], setBy: 'boss', setAt: new Date(), ...o }); };
const over = () => { db('projectFreeze').length = 0; };
const named = (userId: string) => ({ exceptions: [{ userId, why: 'does the move' }] });
const settings = (o: any) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, ...o }; };
const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [], bundle: { parts: {} } }, pinnedIn: [], ...at(), ...o });
const UNIT = 'product:Gold Card';
const unit = (id: string) => release(id, { manifest: { format: 'xrules-unit-release', unit: UNIT, kind: 'product', key: 'Gold Card', unitVersion: 1, content: { kind: 'product', key: 'Gold Card', topics: [], rules: [], flows: [], contract: { inputs: [], outputs: [] } }, pins: [], requiredEnv: [], overridable: [], checksum: id } });
const pin = () => get('environment', 'prod').overrides.units[UNIT];
const plan = (when: string, o: any = {}) => ({ units: { [UNIT]: { releaseId: 'u1', history: [{ releaseId: 'u1', from: null, why: 'activate' }], scheduled: { unit: UNIT, releaseId: 'u2', release: 'u2', at: when, approverId: 'pa', approvedBy: 'pa@x', askerId: 'ops', ...o } } } });
const logged = (action: string) => db('auditLog').filter(a => a.action === action);
const waits = (p: Promise<any>, why = /Rules of this project are frozen/) => assert.rejects(p, (e: any) => { assert.equal(e?.statusCode, 409, e.stack); assert.match(e.message, why); return true; });
beforeEach(() => {
  reset(); units.forgetEnvironments(); process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV; delete process.env.DISPLAY_TZ; settings({ requireApproval: true });
  P = Object.fromEntries(['cp', 'pa', 'ops'].map(k => [k, person(k)])); P.boss = person('boss', 'OWNER');
  setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'Policy Approver', members: ['pa'] }, { name: 'Ops / Release', members: ['ops'] }]);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...at() });
  for (const id of ['u1', 'u2', 'u3']) unit(id);
});

// ---------------------------------------------------------------- a planned go-live
test('a plan whose time comes during a freeze waits, says so once, and goes live after the last day', async () => {
  env('prod', 'PROD', { overrides: plan(minutes(-1)) }); frozen(); await units.checkWatches(); await units.checkWatches();
  assert.equal(pin().releaseId, 'u1'); assert.equal(pin().missed, undefined); assert.equal(pin().scheduled.held.until, day(5)); assert.equal(pin().scheduled.takenUntil, undefined, 'it was not taken');
  const [a] = logged('unit.activate.held'); assert.equal(logged('unit.activate.held').length, 1); assert.deepEqual([a.resourceId, a.details.unit, a.details.env, a.details.until], ['u2', UNIT, 'PROD', day(5)]);
  assert.deepEqual(db('monitorNotification').map(n => n.title), ['Planned go-live waits: Gold Card in PROD']); assert.match(db('monitorNotification')[0].body, /^u2: Rules of this project are frozen .+It goes live after that$/);
  over(); await units.checkWatches(); assert.equal(pin().releaseId, 'u2'); assert.equal(pin().scheduled, undefined); assert.equal(logged('unit.activate.failed').length, 0);
});
test('days later it is not too late: that is counted from when the freeze was last seen', async () => {
  const days = -3 * 24 * 60; env('prod', 'PROD', { overrides: plan(minutes(days), { held: { until: day(-1), seen: minutes(-20) } }) }); await units.checkWatches(); assert.equal(pin().releaseId, 'u2');
  // the server was off since: nobody expects it any more
  get('environment', 'prod').overrides = plan(minutes(days), { held: { until: day(-1), seen: minutes(-180) } }); await units.checkWatches(); assert.equal(pin().releaseId, 'u1'); assert.match(pin().missed.message, /could not go live within an hour/);
});
test('a freeze that is made longer is followed, without another note', async () => {
  env('prod', 'PROD', { overrides: plan(minutes(-1)) }); frozen(); await units.checkWatches(); frozen({ toDay: day(9) }); await units.checkWatches(); assert.equal(pin().scheduled.held.until, day(9)); assert.equal(logged('unit.activate.held').length, 1);
});
test('while it waits it is still looked at now and then, so that the time it was last seen is right', async () => {
  frozen(); env('prod', 'PROD', { overrides: plan(minutes(-60), { held: { until: day(5), seen: minutes(-20) } }) }); await units.checkWatches(); assert.ok(Date.now() - +new Date(pin().scheduled.held.seen) < 60_000); assert.equal(logged('unit.activate.held').length, 0);
});
test('a plan of somebody who is named goes live as planned', async () => {
  for (const who of ['ops', 'pa']) { frozen(named(who)); db('environment').length = 0; env('prod', 'PROD', { overrides: plan(minutes(-1)) }); await units.checkWatches(); assert.equal(pin().releaseId, 'u2', who); }
});
test('the units page says until when a plan waits', async () => {
  env('prod', 'PROD', { overrides: plan(minutes(-1), { held: { until: day(5), seen: minutes(0) } }) }); const l: any = await units.overview('p1', P.boss); const u = l.units.find((x: any) => x.id === UNIT);
  assert.equal(u.live.PROD.scheduled.waitsUntil, day(5));
});
test('a plan that waits can be taken back', async () => {
  frozen(); env('prod', 'PROD', { overrides: plan(minutes(-1)) }); await units.checkWatches(); await units.cancelPlan({ projectId: 'p1', env: 'PROD', unit: UNIT }, P.ops); assert.equal(pin().scheduled, undefined);
});

// ---------------------------------------------------------------- asking and approving
test('a release cannot be asked for now, or for a frozen day; for a day after the freeze it can, and is approved', async () => {
  env('prod', 'PROD', { overrides: { units: { [UNIT]: { releaseId: 'u1', history: [] } } } }); frozen(); const ask = (when?: string, by = P.ops) => units.requestActivate({ releaseId: 'u2', env: 'PROD', at: when }, by) as Promise<any>;
  await waits(ask()); await waits(ask(minutes(24 * 60))); assert.equal(db('reviewRequest').length, 0);
  const q = await ask(minutes(9 * 24 * 60)); await gov.decide(q.review, 'APPROVED', undefined, P.pa); assert.equal(pin().scheduled.releaseId, 'u2'); assert.deepEqual([pin().scheduled.askerId, pin().scheduled.approverId], ['ops', 'pa']);
  frozen(named('ops')); const now = await ask(); await gov.decide(now.review, 'APPROVED', undefined, P.pa); assert.equal(pin().releaseId, 'u2', 'asked for by somebody who is named');
});
test('what was asked for before the freeze is not approved during it, and is afterwards', async () => {
  env('prod', 'PROD', { overrides: { units: { [UNIT]: { releaseId: 'u1', history: [] } } } }); const q: any = await units.requestActivate({ releaseId: 'u2', env: 'PROD' }, P.ops); frozen();
  await waits(gov.decide(q.review, 'APPROVED', undefined, P.pa), /Cannot approve: .*frozen/); assert.equal(get('reviewRequest', q.review).status, 'PENDING'); assert.equal(pin().releaseId, 'u1');
  over(); await gov.decide(q.review, 'APPROVED', undefined, P.pa); assert.equal(pin().releaseId, 'u2');
});
test('a partial rollout stays at its share, and is finished after the freeze', async () => {
  env('prod', 'PROD', { overrides: { units: { [UNIT]: { releaseId: 'u1', history: [{ releaseId: 'u1' }], canary: { releaseId: 'u2', percent: 10 } } } } }); const all = (by: any) => units.completeCanary({ projectId: 'p1', env: 'PROD', unit: UNIT }, by);
  frozen(); await waits(all(P.ops), /frozen .+The partial rollout goes on at 10% of the calls until then$/); assert.deepEqual([pin().releaseId, pin().canary.percent], ['u1', 10]);
  over(); await all(P.ops); assert.equal(pin().releaseId, 'u2');
});
test('a whole release: another one waits, one that ran there before goes back', async () => {
  release('R1'); release('R2'); release('R3'); env('live', 'Live'); await envs.pinRelease('live', 'R1', P.ops); await envs.pinRelease('live', 'R2', P.ops); frozen();
  await waits(envs.pinRelease('live', 'R3', P.ops)); assert.equal(get('environment', 'live').releaseId, 'R2'); await envs.pinRelease('live', 'R1', P.ops); assert.equal(get('environment', 'live').releaseId, 'R1');
  frozen(named('ops')); await envs.pinRelease('live', 'R3', P.ops); assert.equal(get('environment', 'live').releaseId, 'R3');
});
test('a value of an environment waits, for a release is asked with it; a reference to a secret does not', async () => {
  env('prod', 'PROD', { overrides: { values: { rate: { value: 7 }, key: { secretRef: 'env:A' } } } }); frozen(); const set = (v: any) => units.setEnvValues({ projectId: 'p1', env: 'PROD', values: [v] }, P.ops); const values = () => get('environment', 'prod').overrides.values;
  for (const v of [{ key: 'rate', value: 8 }, { key: 'cap', value: 1 }, { key: 'rate', remove: true }, { key: ' rate ', secretRef: 'env:B' }, { key: 'key', value: 1 }]) await waits(set(v));
  assert.deepEqual(values(), { rate: { value: 7 }, key: { secretRef: 'env:A' } }); await set({ key: 'key', secretRef: 'env:B' }); assert.equal(values().key.secretRef, 'env:B'); await set({ key: 'key', remove: true }); assert.deepEqual(values(), { rate: { value: 7 } });
  over(); await set({ key: 'rate', value: 8 }); assert.equal(values().rate.value, 8);
});

// ---------------------------------------------------------------- the way back
test('a unit is rolled back during a freeze: asked for, approved, done', async () => {
  frozen(); env('prod', 'PROD', { overrides: { units: { [UNIT]: { releaseId: 'u2', history: [{ releaseId: 'u1' }, { releaseId: 'u2' }] } } } });
  const q: any = await units.requestRollback({ projectId: 'p1', env: 'PROD', unit: UNIT }, P.ops); await gov.decide(q.review, 'APPROVED', undefined, P.pa); assert.equal(pin().releaseId, 'u1');
});
test('a release that fails its checks is taken out by itself, also with a plan that waits beside it', async () => {
  frozen(); const w = { releaseId: 'u2', since: minutes(-10), until: minutes(20), autoRollback: true, by: 'ops', alerts: [] }; for (let i = 0; i < 25; i++) db('execution').push({ id: `f${i}`, environment: 'PROD', targetType: 'release', lineage: { releaseId: 'u2' }, status: 'FAILED', duration: 5, output: null, createdAt: new Date(minutes(-5)) });
  const { scheduled } = plan(minutes(-1)).units[UNIT]; env('prod', 'PROD', { overrides: { units: { [UNIT]: { releaseId: 'u2', history: [{ releaseId: 'u1' }, { releaseId: 'u2' }], watch: w, scheduled: { ...scheduled, releaseId: 'u3', release: 'u3' } } } } });
  await units.checkWatches(); assert.equal(pin().releaseId, 'u1'); assert.equal(logged('unit.auto-rollback').length, 1);
});
test('the whole project goes back to an earlier release', async () => {
  frozen(); release('R1'); release('R2'); env('main', 'UAT', { releaseId: 'R2' }); process.env.XRULES_ENV = 'UAT'; const next: any = await ops.performRollback('R1', P.boss); assert.equal(get('environment', 'main').releaseId, next.release.id);
});
test('a roll back does not go forward to a release that never ran, neither asked for nor approved', async () => {
  const on = (n: number) => ({ createdAt: new Date(1_600_000_000_000 + n * 60_000) }); release('R1', on(1)); release('R2', on(2)); release('R3', on(3)); env('main', 'UAT', { releaseId: 'R2' }); process.env.XRULES_ENV = 'UAT';
  const forward = /frozen .+R3 is newer than the release that runs and never ran itself/; const ask = (id: string, by = P.ops) => ops.requestRollback(id, undefined, by) as Promise<any>; const runs = () => get('release', get('environment', 'main').releaseId);
  const early = await ask('R3'); frozen(); await waits(gov.decide(early.id, 'APPROVED', undefined, P.pa), forward); assert.equal(runs().id, 'R2'); await waits(ask('R3'), forward);
  // to an earlier one it goes, whether it ran here or not
  const back = await ask('R1'); await gov.decide(back.id, 'APPROVED', undefined, P.pa); assert.equal(runs().manifest.rolledBackFrom, 'R1');
  // the release a roll back makes is new, what it holds is not; the one it replaced ran here
  await waits(ask('R3'), forward); const again = await ask('R2'); await gov.decide(again.id, 'APPROVED', undefined, P.pa); assert.equal(runs().manifest.rolledBackFrom, 'R2');
  frozen(named('ops')); const now = await ask('R3'); await gov.decide(now.id, 'APPROVED', undefined, P.pa); assert.equal(runs().manifest.rolledBackFrom, 'R3', 'asked for by somebody who is named');
});
test('without a release on this server a roll back always goes back', async () => {
  release('R1'); process.env.XRULES_ENV = 'UAT'; frozen(); await ops.requestRollback('R1', undefined, P.ops); env('main', 'UAT'); await ops.requestRollback('R1', undefined, P.ops); assert.equal(db('reviewRequest').filter(r => r.status === 'PENDING').length, 1);
});
test('a fix session repairs a rule in production, and takes that back', async () => {
  frozen(); settings({ breakglass: { members: ['boss'], sessions: [{ id: 's', userId: 'boss', email: 'boss@x', reason: 'x', minutes: 60, status: 'ACTIVE', requestedAt: minutes(-1), startedAt: minutes(-1), expiresAt: minutes(60) }] } });
  const calc = (n: number) => ({ lines: [{ name: 'approved', expr: `score >= ${n}` }] }); db('rule').push({ id: 'calc', projectId: 'p1', slug: 'calc', name: 'calc', type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: calc(650), createdById: 'cp', locked: false, library: false, topicId: 't1', libraryRef: null, ...at() });
  db('ruleVersion').push({ id: 'v1', ruleId: 'calc', version: 1, status: 'PUBLISHED', definition: calc(650), createdById: 'cp', ...at() }); release('R1'); env('production', 'Production', { releaseId: 'R1' });
  await emergencyFix({ projectId: 'p1', ruleId: 'calc', definition: calc(700) }, P.boss); assert.match(JSON.stringify(get('rule', 'calc').definition), /700/); assert.equal(get('rule', 'calc').status, 'PUBLISHED');
  await emergencyRevert({ releaseId: 'R1' }, P.boss); assert.equal(get('environment', 'production').releaseId, 'R1');
});

// ---------------------------------------------------------------- live settings
const setting = (id = 's1') => db('productSetting').push({ id, projectId: 'p1', name: id, values: { 'Gold Card': 1 }, tunable: true, position: 0, deletedAt: null, createdAt: new Date(0), updatedAt: new Date(1000) });
let n = 0;
const due = (id: string, to: number, o: any = {}, when = '2020-01-01T00:00:00Z') => db('reviewRequest').push({ id, projectId: 'p1', targetType: 'param_change', targetId: 'p1', status: 'APPROVED', submittedBy: 'cp@x', submittedById: 'cp', reviewedBy: 'pa@x', createdAt: new Date(1000 * ++n), snapshot: { effectiveAt: when, applied: false, changes: [{ settingId: 's1', name: 's1', product: 'Gold Card', from: 1, to }] }, ...o });
const value = () => get('productSetting', 's1').values['Gold Card'];
test('an approved change of a live setting waits for the end of the freeze, says so once, and is made then', async () => {
  setting(); due('r1', 5); frozen(); assert.equal(await ops.applyDueChanges(), 0); assert.equal(await ops.applyDueChanges(), 0); assert.equal(value(), 1);
  const s = get('reviewRequest', 'r1').snapshot; assert.equal(s.applied, false); assert.equal(s.waited.until, day(5)); assert.equal(logged('live_param.waits').length, 1); assert.deepEqual([logged('live_param.waits')[0].details.request, logged('live_param.waits')[0].details.until], ['r1', day(5)]);
  over(); assert.equal(await ops.applyDueChanges(), 1); assert.equal(value(), 5); assert.equal(await ops.applyDueChanges(), 0);
});
test('one that was asked for, or approved, by somebody who is named is made on its day', async () => {
  setting(); due('r1', 5); frozen(named('cp')); assert.equal(await ops.applyDueChanges(), 1); due('r2', 6); frozen(named('pa')); assert.equal(await ops.applyDueChanges(), 1); assert.equal(value(), 6);
});
test('a value that waited does not undo a newer one that somebody who is named has put there', async () => {
  setting(); due('r1', 5); frozen(named('ops')); await ops.applyDueChanges(); due('r2', 9, { submittedBy: 'ops@x', submittedById: 'ops' }); await ops.applyDueChanges(); assert.equal(value(), 9);
  over(); await ops.applyDueChanges(); assert.equal(value(), 9); const s = get('reviewRequest', 'r1').snapshot; assert.equal(s.applied, true); assert.equal(s.skipped[0].to, 5);
});
test('two that waited are made in the order of their dates', async () => {
  setting(); due('later', 7, {}, '2020-02-01T00:00:00Z'); due('first', 5); frozen(); await ops.applyDueChanges(); over(); await ops.applyDueChanges(); assert.equal(value(), 7);
});
