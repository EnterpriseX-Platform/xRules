// npx tsx --test src/__tests__/go-live-plan.test.ts
// A go-live that was planned happens at its time only where it still may, and what does not happen, or is undone by itself, is told.
// The environment calls are answered from is the one a roll back changes.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as ops from '../platform/ops.js';
import * as units from '../platform/units.js';
import { emergencyRevert } from '../services/breakglass.service.js';
import { inbox } from '../platform/decision-monitor.js';
import { replacePlan, tellOfUnit } from '../platform/go-live-plan.js';
import { localStamp } from '../utils/stamp.js';
import { parseWhen } from '../utils/when.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const any: any = prisma; let P: Record<string, any>;
const at = () => ({ createdAt: new Date(1_600_000_000_000), updatedAt: new Date(1_600_000_000_000) });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const settings = (o: any) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, ...o }; };
const path = (prod: any = {}) => settings({ promotionPath: [{ name: 'UAT', gate: 'none' }, { name: 'PROD', gate: 'none', ...prod }] });
const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [], bundle: { parts: {} } }, pinnedIn: [], ...at(), ...o });
const UNIT = 'product:Gold Card';
const unit = (id: string, o: any = {}) => release(id, { manifest: { format: 'xrules-unit-release', unit: UNIT, kind: 'product', key: 'Gold Card', unitVersion: 1, content: { kind: 'product', key: 'Gold Card', topics: [], rules: [], flows: [], contract: { inputs: [], outputs: [] } }, pins: [], requiredEnv: [], overridable: [], checksum: id, ...o } });
const pin = (e = 'prod', u = UNIT) => get('environment', e).overrides.units[u];
const plan = (releaseId: string, when: string, o: any = {}) => ({ units: { [UNIT]: { releaseId: 'u1', history: [{ releaseId: 'u1', from: null, why: 'activate' }], scheduled: { unit: UNIT, releaseId, release: releaseId, at: when, approverId: 'pa', approvedBy: 'pa@x' }, ...o } } });
const logged = (action: string) => db('auditLog').filter(a => a.action === action);
const refused = (p: Promise<any>, why: RegExp, code = 400) => assert.rejects(p, (e: any) => { assert.equal(e?.statusCode, code, e.stack); assert.match(e.message, why); return true; });
beforeEach(() => {
  reset(); units.forgetEnvironments(); process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV; delete process.env.DISPLAY_TZ; settings({ requireApproval: true });
  P = Object.fromEntries(['cp', 'pa', 'ops'].map(k => [k, person(k)])); P.boss = person('boss', 'OWNER');
  setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'Policy Approver', members: ['pa'] }, { name: 'Ops / Release', members: ['ops'] }]);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, approved: null, approvedVersion: 0, ...at() });
  for (const id of ['u1', 'u2', 'u3', 'u4']) unit(id);
});

// ---------------------------------------------------------------- which time
test('a time without a zone is the time on the clock of the organisation', () => {
  const said = (v: unknown) => parseWhen(v)?.toISOString();
  assert.equal(said('2026-01-31T09:00'), '2026-01-31T02:00:00.000Z'); assert.equal(said('2026-01-31 09:00:30'), '2026-01-31T02:00:30.000Z'); assert.equal(said('2026-01-31'), '2026-01-30T17:00:00.000Z');
  assert.equal(said('2026-01-31T09:00:00.250Z'), '2026-01-31T09:00:00.250Z'); assert.equal(said('2026-01-31T09:00+02:00'), '2026-01-31T07:00:00.000Z'); assert.equal(said('2026-01-31T09:00-0330'), '2026-01-31T12:30:00.000Z');
  process.env.DISPLAY_TZ = 'America/New_York';   // summer time from 8 March 2026, 2:00
  assert.deepEqual([said('2026-01-31T09:00'), said('2026-07-01T09:00'), said('2026-03-08T01:30'), said('2026-03-08T03:30')], ['2026-01-31T14:00:00.000Z', '2026-07-01T13:00:00.000Z', '2026-03-08T06:30:00.000Z', '2026-03-08T07:30:00.000Z']);
  for (const none of [undefined, null, '', ' ']) assert.equal(parseWhen(none), null);
  for (const bad of ['tomorrow', '2026-02-30', '2026-02-30T10:00Z', '2026-01-31T25:00', '31/01/2026', 5]) assert.throws(() => parseWhen(bad), /is not a date and time/, String(bad));
});
test('a go-live is planned for a time to come, as it was given', async () => {
  env('uat', 'UAT'); const ask = (when: string) => units.requestActivate({ releaseId: 'u2', env: 'UAT', at: when }, P.ops) as Promise<any>;
  await refused(ask(minutes(-10)), /has passed: give a later time/); await refused(ask('soon'), /not a date and time/); assert.equal(db('reviewRequest').length, 0);
  assert.ok((await ask(minutes(-2))).at, 'a time chosen a moment ago is still good');
  const inAnHour = new Date(Date.now() + 3_600_000); assert.equal((await ask(localStamp(inAnHour).replace(' ', 'T'))).at, new Date(Math.floor(+inAnHour / 60_000) * 60_000).toISOString());
});
test('a request that is approved after its time does not go live at a moment nobody chose', async () => {
  env('uat', 'UAT', { overrides: { units: { [UNIT]: { releaseId: 'u1', history: [] } } } }); const q: any = await units.requestActivate({ releaseId: 'u2', env: 'UAT', at: minutes(30) }, P.ops); const r = get('reviewRequest', q.review);
  r.snapshot.at = minutes(-20); await refused(gov.decide(r.id, 'APPROVED', undefined, P.pa), /planned time .* has passed: ask again/, 409); assert.equal(pin('uat').releaseId, 'u1'); assert.equal(r.status, 'PENDING');
  r.snapshot.at = minutes(-1); await gov.decide(r.id, 'APPROVED', undefined, P.pa); assert.equal(pin('uat').releaseId, 'u2');
});

// ---------------------------------------------------------------- when the time comes
test('a plan stops at a freeze day that was set after it was approved', async () => {
  path({ freeze: localStamp().slice(0, 10) }); env('uat', 'UAT', { overrides: { units: { [UNIT]: { releaseId: 'u2', history: [] } } } }); env('prod', 'PROD', { overrides: plan('u2', minutes(-1)) });
  await units.checkWatches(); assert.equal(pin().releaseId, 'u1'); assert.equal(pin().scheduled, undefined); assert.match(pin().missed.message, /PROD is frozen today/); assert.equal(logged('unit.activate.failed').length, 1);
});
test('a plan stops when its release was rolled back in the stage before, not when a newer one runs there', async () => {
  path(); const before = (history: any[], releaseId: string) => { get('environment', 'uat').overrides = { units: { [UNIT]: { releaseId, history } } }; get('environment', 'prod').overrides = plan('u2', minutes(-1)); };
  env('uat', 'UAT'); env('prod', 'PROD'); const went = { releaseId: 'u2', from: 'u1', why: 'activate' }, back = (why: string) => ({ releaseId: 'u1', from: 'u2', why });
  for (const why of ['rollback', 'auto-rollback']) { before([went, back(why)], 'u1'); await units.checkWatches(); assert.equal(pin().releaseId, 'u1', why); assert.match(pin().missed.message, /u2 was rolled back in UAT after this was planned/); }
  before([went, back('rollback'), { releaseId: 'u3', from: 'u1', why: 'activate' }], 'u3'); await units.checkWatches(); assert.equal(pin().releaseId, 'u1', 'also when another one runs there since');
  before([went, { releaseId: 'u3', from: 'u2', why: 'activate' }], 'u3'); await units.checkWatches(); assert.equal(pin().releaseId, 'u2'); assert.equal(pin().missed, undefined);
  before([went, back('rollback'), went], 'u2'); await units.checkWatches(); assert.equal(pin().releaseId, 'u2', 'put live there again');
});
test('a plan stops when something it needs is gone from the environment', async () => {
  unit('u5', { requiredEnv: ['bureau.url'] }); env('prod', 'PROD', { overrides: plan('u5', minutes(-1)) });
  await units.checkWatches(); assert.equal(pin().releaseId, 'u1'); assert.match(pin().missed.message, /Blocked: Missing environment value bureau\.url in PROD/);
  Object.assign(get('environment', 'prod'), { overrides: { ...plan('u5', minutes(-1)), values: { 'bureau.url': { value: 'x' } } } }); await units.checkWatches(); assert.equal(pin().releaseId, 'u5');
});
test('a plan that is found long after its time is not carried out', async () => {
  env('prod', 'PROD', { overrides: plan('u2', minutes(-90)) }); await units.checkWatches(); assert.equal(pin().releaseId, 'u1'); assert.match(pin().missed.message, /could not go live within an hour of/);
  get('environment', 'prod').overrides = plan('u2', minutes(-30)); await units.checkWatches(); assert.equal(pin().releaseId, 'u2');
});

// ---------------------------------------------------------------- a plan that something else overtakes
test('a plan that a roll back or another release overtakes says so', async () => {
  env('prod', 'PROD', { overrides: plan('u3', minutes(60), { releaseId: 'u2', history: [{ releaseId: 'u1' }, { releaseId: 'u2' }] }) });
  const q: any = await units.requestRollback({ projectId: 'p1', env: 'PROD', unit: UNIT }, P.ops); await gov.decide(q.review, 'APPROVED', undefined, P.pa);
  assert.equal(pin().releaseId, 'u1'); assert.equal(pin().scheduled, undefined); assert.equal(pin().missed.releaseId, 'u3'); assert.equal(pin().missed.message, 'Replaced by the roll back to u1');
  const [told] = logged('unit.activate.replaced'); assert.deepEqual([told.resourceId, told.details.by, told.details.unit], ['u3', 'the roll back to u1', UNIT]);
});
test('a later plan replaces an earlier one, and a new time for the same release is no loss', async () => {
  env('prod', 'PROD', { overrides: plan('u3', minutes(60)) }); const next = async (releaseId: string, when: string) => { const q: any = await units.requestActivate({ releaseId, env: 'PROD', at: when }, P.ops); await gov.decide(q.review, 'APPROVED', undefined, P.pa); };
  await next('u3', minutes(120)); assert.equal(pin().missed, undefined); assert.equal(logged('unit.activate.replaced').length, 0);
  await next('u4', minutes(180)); assert.equal(pin().scheduled.releaseId, 'u4'); assert.equal(pin().missed.releaseId, 'u3'); assert.match(pin().missed.message, /^Replaced by u4 planned for /);
});
test('which plan is lost when a release goes live', () => {
  const of = (by: any, o: any = {}) => { const p: any = { scheduled: { releaseId: 'a', at: 'x', ...o }, missed: { releaseId: 'old' } }; const gone = replacePlan(p, { releaseId: 'a', what: 'b', ...by }); assert.equal(p.scheduled, undefined); return [gone?.releaseId, p.missed?.releaseId]; };
  assert.deepEqual(of({ releaseId: 'b' }), ['a', 'a']); assert.deepEqual(of({}), [undefined, undefined]); assert.deepEqual(of({ releaseId: 'b', own: true }), [undefined, undefined]);
  // the same release for a share of the calls does not do what the plan for all calls would
  assert.deepEqual(of({ canary: true }), ['a', 'a']); assert.deepEqual(of({ canary: true }, { canaryPercent: 10 }), [undefined, undefined]);
  assert.equal(replacePlan({}, { releaseId: 'a', what: 'b' }), null);
});
test('a planned go-live is taken back before its time, by who may release', async () => {
  path({ freeze: localStamp().slice(0, 10) }); env('prod', 'PROD', { overrides: plan('u2', minutes(60)) }); const cancel = (who: any) => units.cancelPlan({ projectId: 'p1', env: 'PROD', unit: UNIT, note: ' Not this week ' }, who);
  await refused(cancel(P.cp), /./, 403); assert.ok(pin().scheduled);
  pin().scheduled.takenUntil = minutes(3); await refused(cancel(P.ops), /going live at this moment/, 409); delete pin().scheduled.takenUntil;
  assert.equal((await cancel(P.ops)).cancelled, 'u2'); assert.equal(pin().scheduled, undefined); assert.equal(pin().releaseId, 'u1'); assert.equal(logged('unit.activate.cancelled')[0].details.note, 'Not this week');
  await refused(cancel(P.ops), /Planned go-live not found/, 404);
  get('environment', 'prod').overrides = plan('u2', minutes(-1)); await cancel(P.ops); await units.checkWatches(); assert.equal(pin().releaseId, 'u1');
});

// ---------------------------------------------------------------- the first half hour
const watching = (until: number, o: any = {}) => ({ units: { [UNIT]: { releaseId: 'u2', history: [{ releaseId: 'u1' }, { releaseId: 'u2' }], watch: { releaseId: 'u2', since: minutes(until - 30), until: minutes(until), autoRollback: true, by: 'ops', alerts: [], ...o } } } });
const failing = (when: number) => { for (let i = 0; i < 25; i++) db('execution').push({ id: `f${when}-${i}`, environment: 'PROD', targetType: 'release', lineage: { releaseId: 'u2' }, status: 'FAILED', duration: 5, output: null, createdAt: new Date(minutes(when)) }); };
test('a watch that ended while nobody looked is still read and closed', async () => {
  env('prod', 'PROD', { overrides: watching(-10) }); failing(-15); await units.checkWatches(); assert.equal(pin().releaseId, 'u1', 'ten minutes late: it goes back');
  get('environment', 'prod').overrides = watching(-180); failing(-190); await units.checkWatches(); const w = pin().watch;
  assert.equal(pin().releaseId, 'u2', 'hours late: told, not taken out'); assert.equal(w.ended, 'watch over'); assert.match(w.alerts[0].message, /Error rate 100\.0%/); assert.equal(await units.checkWatches(), 0);
});
test('a watch says nothing about calls after it was over', async () => {
  env('prod', 'PROD', { overrides: watching(-10) }); failing(-3); await units.checkWatches(); assert.equal(pin().releaseId, 'u2'); assert.equal(pin().watch.last.calls, 0); assert.deepEqual(pin().watch.alerts, []);
});
test('what happened while nobody looked is told to the people of the project', async () => {
  const notes = () => db('monitorNotification').map(n => [n.workspaceId, n.title, n.href]);
  env('prod', 'PROD', { overrides: plan('u2', minutes(-90)) }); await units.checkWatches(); assert.deepEqual(notes(), [['ws1', 'Did not go live as planned: Gold Card in PROD', '/p/p1/units?unit=product%3AGold%20Card']]); assert.match(db('monitorNotification')[0].body, /^u2: It could not go live/);
  get('environment', 'prod').overrides = watching(20); failing(-5); await units.checkWatches(); assert.equal(notes()[1][1], 'Rolled back by its checks: Gold Card in PROD'); assert.match(db('monitorNotification')[1].body, /Error rate 100\.0% is over 5\.0%\. u1 is live again/);
  get('environment', 'prod').overrides = watching(20); pin().history = [{ releaseId: 'u2' }]; await units.checkWatches(); await units.checkWatches(); assert.deepEqual(notes().slice(2).map(n => n[1]), ['Not rolled back: Gold Card in PROD'], 'once');
});
test('such a note is for who may see the unit: it holds its rates and the name of its release', async () => {
  const of = (o: any) => ({ rights: { data: [], ...o } }) as any; setTeams([{ name: 'Gold', members: ['cp'], products: ['Gold Card'], ...of({ products: ['view'] }) }, { name: 'Silver', members: ['pa'], products: ['Silver Card'], ...of({ products: ['view'] }) }, { name: 'Models', members: ['risk'], ...of({ models: ['view'] }) }, { name: 'Ops / Release', members: ['ops'] }]); P.risk = person('risk');
  const e = { name: 'PROD', projectId: 'p1' }; await tellOfUnit(e, UNIT, 'A', 'x'); await tellOfUnit(e, 'scorecard:risk & age', 'B', 'x'); for (const n of db('monitorNotification')) n.readBy = [];
  const seen = async (who: any) => (await inbox(who)).items.map(i => i.title[0]).sort().join('');
  assert.deepEqual(await Promise.all([P.cp, P.pa, P.risk, P.ops, P.boss].map(seen)), ['A', '', 'B', 'AB', 'AB']);
});
test('a note that cannot be written changes nothing', async () => {
  env('prod', 'PROD', { overrides: watching(20) }); failing(-5); const real = any.monitorNotification.create, was = console.error; let said = ''; console.error = (...a: any[]) => { said += a.join(' '); }; any.monitorNotification.create = async () => { throw new Error('no connection'); };
  try { await units.checkWatches(); } finally { any.monitorNotification.create = real; console.error = was; }
  assert.equal(pin().releaseId, 'u1'); assert.match(said, /not told/); assert.equal(logged('unit.auto-rollback.failed').length, 0);
});

// ---------------------------------------------------------------- several copies of the API
test('a scorecard that another copy of the API switched is served by this one too', async () => {
  const card = (id: string, expr: string) => release(id, { manifest: { format: 'xrules-unit-release', unit: 'scorecard:card', kind: 'scorecard', key: 'card', content: { kind: 'scorecard', key: 'card', rules: [{ key: 'card', type: 'FORMULA', definition: { lines: [{ name: 'score', expr }] } }] }, pins: [], requiredEnv: [], overridable: [] } });
  card('c1', '1'); card('c2', '2'); db('rule').push({ id: 'card', projectId: 'p1', slug: 'card', name: 'card', type: 'FORMULA', topicId: null, tags: [], definition: { lines: [] }, ...at() });
  unit('g1', { content: { kind: 'product', key: 'Gold Card', topics: [{ id: 't1', product: 'Gold Card' }], rules: [], flows: [], contract: { inputs: [], outputs: [] } }, pins: [{ unit: 'scorecard:card' }] });
  const runs = (scorecard: string, o: any = {}) => ({ units: { [UNIT]: { releaseId: 'g1', history: [] }, 'scorecard:card': { releaseId: scorecard, history: [{ releaseId: scorecard }], ...o } } });
  env('uat', 'UAT', { overrides: runs('c1') }); const served = async () => (await units.servingOverrides({ id: 't1', projectId: 'p1', product: 'Gold Card', name: 'Gold' }))!.overrides.card.lines[0].expr;
  assert.equal(await served(), '1');
  get('environment', 'uat').overrides = runs('c2'); units.forgetEnvironments();   // what an environment holds is read again after three seconds
  assert.equal(await served(), '2');
  // and a switch made by this copy is served at once
  get('environment', 'uat').overrides = runs('c2', { scheduled: { unit: 'scorecard:card', releaseId: 'c1', at: minutes(-1), approverId: 'pa' } }); await units.checkWatches(); assert.equal(await served(), '1');
});

// ---------------------------------------------------------------- the environment calls are answered from
test('a roll back of the project reaches the environment calls are answered from, whatever its short name is', async () => {
  process.env.XRULES_ENV = 'PROD'; release('R1'); release('R2'); env('production', 'Production', { releaseId: 'R2' });
  assert.equal((await gov.rollbackChanges({ targetType: 'rollback', targetId: 'R1', projectId: 'p1', snapshot: { environment: 'PROD' } }))!.from.id, 'R2');
  const out: any = await ops.performRollback('R1', P.boss); assert.equal(get('environment', 'production').releaseId, out.release.id); assert.equal(logged('environment.pin').length, 1);
  reset(); P.boss = person('boss', 'OWNER'); release('R1'); release('R2'); env('main', 'UAT', { slug: 'acceptance', releaseId: 'R2' }); process.env.XRULES_ENV = 'UAT';
  const next: any = await ops.performRollback('R1', P.boss); assert.equal(get('environment', 'main').releaseId, next.release.id, 'found by its name');
});
test('an emergency revert reaches it too', async () => {
  release('R1'); env('production', 'Production', { releaseId: 'R2' });
  const day = new Date(Date.now() + 3_600_000).toISOString(); settings({ breakglass: { members: ['boss'], sessions: [{ id: 's', userId: 'boss', email: 'boss@x', reason: 'x', minutes: 60, status: 'ACTIVE', requestedAt: minutes(-1), startedAt: minutes(-1), expiresAt: day }] } });
  await emergencyRevert({ releaseId: 'R1' }, P.boss); assert.equal(get('environment', 'production').releaseId, 'R1');
});
