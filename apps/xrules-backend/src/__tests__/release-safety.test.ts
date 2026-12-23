// npx tsx --test src/__tests__/release-safety.test.ts
// What releasing, importing, restoring and repairing may never do: change what is live past its approval, skip a stage of the
// path, release a product of another team, or send a stored password to a new address.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as gov from '../services/governance.service.js';
import * as flows from '../services/flows.service.js';
import * as conns from '../services/connections.service.js';
import * as envs from '../services/environments.service.js';
import * as releases from '../services/releases.service.js';
import * as settingsTable from '../platform/product-settings.js';
import * as ops from '../platform/ops.js';
import * as live from '../platform/product-live.js';
import * as units from '../platform/units.js';
import * as trash from '../services/trash.service.js';
import { localStamp } from '../utils/stamp.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
const defaults: Record<string, any> = { reviewRequest: { status: 'PENDING' }, rule: { status: 'DRAFT', version: 0 }, flow: { status: 'DRAFT', version: 0 }, deletedItem: { deletedAt: new Date(), restoredAt: null } };
for (const [t, d] of Object.entries(defaults)) { const make = (prisma as any)[t].create; Object.assign((prisma as any)[t], { create: (a: any) => make({ ...a, data: { ...d, ...a.data } }) }); }
for (const [t, k] of [['ruleVersion', 'ruleId'], ['flowVersion', 'flowId']] as const) (prisma as any)[t].groupBy = async (q: any) => { const m = new Map<string, number>(); for (const r of await (prisma as any)[t].findMany({ where: q.where })) m.set(r[k], Math.max(m.get(r[k]) ?? 0, r.version)); return Array.from(m, ([id, version]) => ({ [k]: id, _max: { version } })); };

const TEAM: Record<string, string> = { cp: 'Credit Policy', appr: 'Policy Approver', arch: 'Architecture', ops: 'Ops / Release', audit: 'Audit / Management' };
let P: Record<string, any>;
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const get = (t: string, id: string) => db(t).find(r => r.id === id);
const settings = (o: any) => { const w = get('workspace', 'ws1'); w.settings = { ...w.settings, ...o }; };
const calc = (n: number) => ({ lines: [{ name: 'approved', expr: `score >= ${n}` }] });
const status = (e: any) => e?.statusCode ?? e?.status;
const refused = (p: Promise<any>, why: RegExp, code = 403) => assert.rejects(p, (e: any) => { assert.equal(status(e), code, e.stack); assert.match(e.message, why); return true; });
const env = (id: string, name: string, o: any = {}) => db('environment').push({ id, projectId: 'p1', name, slug: name.toLowerCase(), releaseId: null, overrides: null, ...at(), ...o });
const release = (id: string, o: any = {}) => db('release').push({ id, projectId: 'p1', name: id, description: null, status: 'PUBLISHED', createdById: 'ops', manifest: { rules: [], flows: [], models: [] }, ...at(), ...o });
const path = (o: any = {}) => settings({ promotionPath: [{ name: 'UAT' }, { name: 'PROD', ...o }] });
const bundle = (parts: any, o: any = {}): any => ({ format: 'xrules-bundle', version: 1, exportedAt: new Date().toISOString(), source: { projectId: 'elsewhere', project: 'x', environment: 'UAT' }, parts, ...o });
beforeEach(() => {
  reset(); process.env.XRULES_REQUIRE_REVIEW = ''; process.env.XRULES_SIGNING_KEY = 'a-key-for-tests-only'; delete process.env.XRULES_ENV;
  P = Object.fromEntries(Object.keys(TEAM).map(k => [k, person(k)])); P.admin = person('admin', 'ADMIN'); P.none = person('none');
  setTeams(Object.entries(TEAM).map(([k, name]) => ({ name, members: [k] })));
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, ...at() }, { id: 't2', projectId: 'p1', name: 'Silver', product: 'Silver Card', shape: 'steps', stages: null, settings: null, deletedAt: null, ...at() });
  const rule = (id: string, o: any = {}) => db('rule').push({ id, projectId: 'p1', slug: id, name: id, type: 'FORMULA', status: 'DRAFT', version: 1, tags: [], definition: calc(650), createdById: 'x', locked: false, library: false, topicId: null, libraryRef: null, reviewState: null, ...at(), ...o });
  rule('calc', { topicId: 't1' }); rule('free'); rule('card', { type: 'SCORECARD', definition: { attributes: [] } });
  const flow = (id: string, o: any = {}) => db('flow').push({ id, projectId: 'p1', slug: id, name: id, kind: 'DECISION', status: 'DRAFT', topicId: null, version: 1, graph: { nodes: [], edges: [] }, inputSchema: null, outputSchema: null, tags: [], schedule: null, locked: false, reviewState: null, ...at(), ...o });
  flow('call'); flow('load', { kind: 'DATA' }); flow('step', { topicId: 't1' });
  db('apiSpec').push({ id: 'a1', projectId: 'p1', workspaceId: 'ws1', slug: 'a1', name: 'Loans', basePath: 'loans', version: 1, revision: 3, description: null, status: 'PUBLISHED', reviewState: 'NONE', draft: null, tags: [], ...at() });
  db('apiOperation').push({ id: 'o1', specId: 'a1', method: 'POST', path: '/x', summary: 'X', requestSchema: { type: 'object' }, responseSchema: null, flowId: 'call', ...at() });
});

// ---------------------------------------------------------------- import and what is live (A2, A9, A10)
const LIVE = (values: any = { 'Gold Card': 650 }) => db('productSetting').push({ id: 's1', projectId: 'p1', name: 'min score', values, tunable: true, position: 0, deletedAt: null, ...at() });
const setting = (values: any, o: any = {}) => ({ key: 'min score', values, tunable: true, ...o });
test('import: a live setting keeps its value and its live mark, whatever the file says of its date and origin', async () => {
  const forged = { exportedAt: '2099-01-01T00:00:00.000Z', source: { projectId: 'p1', project: 'Cards', environment: 'UAT' } };
  for (const approvedBefore of [false, true]) for (const o of [{}, forged]) for (const who of ['cp', 'ops']) for (const item of [setting({ 'Gold Card': 1 }), setting({ 'Gold Card': 1 }, { tunable: false }), setting({}), setting({ 'Gold Card': 650 }, { tunable: false, key: 'MIN SCORE' })]) {
    db('productSetting').length = 0; db('reviewRequest').length = 0; LIVE();
    if (approvedBefore) db('reviewRequest').push({ id: 'pc', projectId: 'p1', targetType: 'param_change', status: 'APPROVED', decidedAt: new Date(), snapshot: { applied: true, appliedAt: new Date().toISOString(), changes: [{ settingId: 's1', product: 'Gold Card', to: 650 }] } });
    const b = bundle({ productSettings: [item] }, o); const p: any = await ops.previewImport('p1', b, P[who]); const out: any = await ops.applyBundle('p1', b, P[who], { publish: true });
    assert.deepEqual([get('productSetting', 's1').values, get('productSetting', 's1').tunable], [{ 'Gold Card': 650 }, true]);
    // a value the file does not hold is not touched by an import, so there is nothing to say about it
    const kept = (item.values['Gold Card'] ?? 650) === 650 ? [] : [{ name: 'min score', product: 'Gold Card', value: 650, inRelease: item.values['Gold Card'] }];
    assert.deepEqual(out.keptLive, kept); assert.deepEqual(p.keptLive, kept); assert.deepEqual(out.keptTunable, item.tunable ? [] : ['min score']); assert.deepEqual(p.keptTunable, out.keptTunable);
    await refused(settingsTable.save({ projectId: 'p1', rows: [{ id: 's1', name: 'min score', values: { 'Gold Card': 1 } }] }, P.cp), /is a live setting/, 409);
  }
});
test('import: a product without a value gets its first one; a setting that is not live is written', async () => {
  LIVE(); db('productSetting').push({ id: 's2', projectId: 'p1', name: 'max age', values: { 'Gold Card': 60 }, tunable: false, position: 1, deletedAt: null, ...at() });
  await ops.applyBundle('p1', bundle({ productSettings: [setting({ 'Gold Card': 1, 'Silver Card': 600 }), { key: 'max age', values: { 'Gold Card': 65 } }, { key: 'new', values: { 'Gold Card': 1 }, tunable: true }] }), P.ops);
  assert.deepEqual(get('productSetting', 's1').values, { 'Gold Card': 650, 'Silver Card': 600 }); assert.deepEqual(get('productSetting', 's2').values, { 'Gold Card': 65 }); assert.equal(db('productSetting').length, 3);
});
test('import: without approval in the organization live settings and APIs are written as before', async () => {
  LIVE(); settings({ requireApproval: false });
  const out: any = await ops.applyBundle('p1', bundle({ productSettings: [setting({ 'Gold Card': 1 }, { tunable: false })], apis: [api('load')] }), P.ops);
  assert.deepEqual([get('productSetting', 's1').values, get('productSetting', 's1').tunable, get('apiOperation', 'o1').flowId, out.keptLive, out.keptTunable, out.keptApis], [{ 'Gold Card': 1 }, false, 'load', [], [], []]);
});

const api = (flow: string, o: any = {}, op: any = {}) => ({ key: 'a1', name: 'Loans', basePath: 'loans', version: 1, operations: [{ method: 'POST', path: '/x', summary: 'X', requestSchema: { type: 'object' }, flow, ...op }], ...o });
test('import: a published API keeps its address, operations and flows; new schemas wait in its draft', async () => {
  const b = bundle({ apis: [api('load', { basePath: 'other', version: 2, description: 'Said', operations: [api('load').operations[0], { method: 'GET', path: '/y', flow: 'load' }] })] });
  const kept = [{ key: 'a1', kept: ['the address stays /loans/v1', 'POST /x still runs call, not load', 'GET /y is not added'] }];
  assert.deepEqual(((await ops.previewImport('p1', b, P.arch)) as any).keptApis, kept);
  const out: any = await ops.applyBundle('p1', b, P.arch); assert.deepEqual(out.keptApis, kept);
  const a = get('apiSpec', 'a1'); assert.deepEqual([a.status, a.basePath, a.version, a.revision, a.description, a.draft], ['PUBLISHED', 'loans', 1, 3, 'Said', null]);
  assert.deepEqual(db('apiOperation').map(o => [o.id, o.flowId]), [['o1', 'call']]);

  const requestSchema = { type: 'object', required: ['income'] }; a.reviewState = 'APPROVED'; a.draft = { ops: { o1: { meta: { publicPath: '/x' } } } };
  await ops.applyBundle('p1', bundle({ apis: [api('call', {}, { requestSchema, summary: 'Better' })] }), P.arch);
  assert.deepEqual(get('apiOperation', 'o1').requestSchema, { type: 'object' }); assert.deepEqual(a.draft.ops.o1, { requestSchema, meta: { publicPath: '/x', summary: 'Better' } }); assert.equal(a.reviewState, 'NONE');
});
test('import: an API that nobody calls yet is written, an approved rollback changes a published one', async () => {
  get('apiSpec', 'a1').status = 'DRAFT'; await ops.applyBundle('p1', bundle({ apis: [api('load')] }), P.arch); assert.equal(get('apiOperation', 'o1').flowId, 'load');
  get('apiSpec', 'a1').status = 'PUBLISHED'; await ops.applyBundle('p1', bundle({ apis: [api('call')] }), P.ops, { approved: true, publish: true }); assert.equal(get('apiOperation', 'o1').flowId, 'call');
});

test('import: what somebody else locked is left as it is and listed; the one who locked it may import over it', async () => {
  Object.assign(get('rule', 'calc'), { locked: true, lockedById: 'admin' }); get('flow', 'call').locked = true;
  const b = bundle({ rules: [{ key: 'calc', name: 'calc', type: 'FORMULA', topic: null, definition: calc(1), tags: [] }], flows: [{ key: 'call', name: 'Other', kind: 'DECISION', graph: { nodes: [{ id: 'n' }], edges: [] } }] });
  const p: any = await ops.previewImport('p1', b, P.ops); assert.ok(p.rows.every((r: any) => r.locked && /Locked here/.test(r.note)));
  const out: any = await ops.applyBundle('p1', b, P.ops); assert.deepEqual(out.locked.sort(), ['flows:call', 'rules:calc']); assert.deepEqual(out.applied, []);
  assert.deepEqual([get('rule', 'calc').definition, get('rule', 'calc').topicId, get('flow', 'call').name], [calc(650), 't1', 'call']);
  get('rule', 'calc').lockedById = 'ops'; await ops.applyBundle('p1', b, P.ops); assert.deepEqual(get('rule', 'calc').definition, calc(1));
  Object.assign(get('rule', 'calc'), { lockedById: 'admin', definition: calc(650) }); await ops.applyBundle('p1', b, P.ops, { approved: true }); assert.deepEqual(get('rule', 'calc').definition, calc(1));   // an approved rollback
});

test('import: callers of a live product keep the approved steps and settings; an approved rollback makes the older ones the approved ones', async () => {
  db('ruleVersion').push({ id: 'v1', ruleId: 'calc', version: 1, status: 'PUBLISHED', definition: calc(650), createdAt: new Date() }, { id: 'v2', ruleId: 'free', version: 1, status: 'PUBLISHED', definition: calc(1), createdAt: new Date() }); db('flow').splice(db('flow').findIndex(f => f.id === 'step'), 1);
  for (const id of ['calc', 'free']) get('rule', id).status = 'PUBLISHED';
  const t = get('topic', 't1'); t.stages = [{ id: 's', name: 'Policy', items: ['calc'] }]; t.settings = { noReason: { outcome: 'Refer' } };
  const b = bundle({ topics: [{ key: 'Gold', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: [{ id: 's', name: 'Policy', items: ['calc', 'free'] }], settings: { noReason: { outcome: 'Approve' } } }], rules: [{ key: 'free', name: 'free', type: 'FORMULA', topic: 'Gold', definition: calc(1), tags: [] }] });
  await ops.applyBundle('p1', b, P.admin); const kept = () => live.keptOf(get('topic', 't1'))!;
  assert.equal(get('topic', 't1').settings.noReason.outcome, 'Approve'); assert.deepEqual([kept().settings.noReason, kept().items.map(x => x.id), kept().held], [{ outcome: 'Refer' }, ['calc'], ['free']]);
  await ops.applyBundle('p1', b, P.ops, { approved: true, publish: true }); assert.deepEqual([kept().settings.noReason, kept().items.map(x => x.id).sort(), kept().held], [{ outcome: 'Approve' }, ['calc', 'free'], []]);
});

// ---------------------------------------------------------------- the promotion path (A12, T5)
test('an environment that answers callers with something live or planned, or is a stage of the path, is not deleted', async () => {
  release('R1'); env('e1', 'One', { releaseId: 'R1' }); for (const [id, pin] of [['e2', { releaseId: 'u' }], ['e3', { canary: { releaseId: 'u' } }], ['e4', { scheduled: { releaseId: 'u' } }]] as const) env(id, id, { overrides: { units: { 'product:Gold Card': pin } } });
  for (const id of ['e1', 'e2', 'e3', 'e4']) { process.env.XRULES_ENV = get('environment', id).name; for (const who of [P.ops, P.admin]) await refused(envs.remove(id, who), /has a release live or planned/, 409); } delete process.env.XRULES_ENV;
  path(); env('uat', 'UAT', { overrides: { units: { 'product:Gold Card': { history: [] } } } }); await refused(envs.remove('uat', P.ops), /UAT is a stage of the promotion path \(UAT → PROD\)/, 409); assert.equal(db('environment').length, 5);
  settings({ promotionPath: [] }); await envs.remove('uat', P.ops); assert.equal(get('environment', 'uat'), undefined);
});
const unit = (id: string, o: any = {}, unitId = 'product:Gold Card') => { const [kind, key] = unitId.split(':'); release(id, { manifest: { format: 'xrules-unit-release', unit: unitId, kind, key, unitVersion: 1, content: { kind, key, topics: [], rules: [], flows: [], contract: { inputs: [], outputs: [] } }, pins: [], requiredEnv: [], overridable: [], checksum: id, ...o } }); };
test('a unit does not go past a stage that this project has no environment for, unless it came from another installation', async () => {
  path(); env('prod', 'PROD'); unit('u1'); unit('u2', { imported: { file: 'x.xrb' } });
  await refused(units.requestActivate({ releaseId: 'u1', env: 'PROD' }, P.ops), /not live in UAT yet: this project has no environment UAT/, 400);
  await units.requestActivate({ releaseId: 'u2', env: 'PROD' }, P.ops);
  env('uat', 'UAT'); await refused(units.requestActivate({ releaseId: 'u2', env: 'PROD' }, P.ops), /not live in UAT yet/, 400);
});

const PROD_ON_R2 = () => { path({ approval: true }); release('R1'); release('R2'); release('R3'); env('uat', 'UAT', { releaseId: 'R2' }); env('prod', 'PROD', { releaseId: 'R2' });
  db('testCase').push({ id: 'tc', projectId: 'p1', name: 'c', targetType: 'rule', targetId: 'gone', lastStatus: 'PASS', input: {}, expectations: [], deletedAt: null }); };   // a regression: passed before, cannot now
const ranBefore: [string, any][] = [['pinned', { action: 'environment.pin', resourceId: 'prod', details: { releaseId: 'R1' } }], ['replaced there', { action: 'environment.pin', resourceId: 'prod', details: { releaseId: 'R2', from: 'R1' } }], ['promoted, noted by name', { action: 'release.promote', resourceId: 'R1', details: { to: 'PROD' } }],
  ['promoted', { action: 'release.promote', resourceId: 'R1', details: { to: 'PROD', environmentId: 'prod' } }], ['replaced by a promotion', { action: 'release.promote', resourceId: 'R2', details: { to: 'PROD', environmentId: 'prod', from: 'R1' } }]];
for (const [how, entry] of ranBefore) test(`an environment goes back to the release that ran there (${how}), without the order and the checks of today's drafts`, async () => {
  const back = [() => envs.pinRelease('prod', 'R1', P.ops), () => ops.promote({ releaseId: 'R1', to: 'PROD' }, P.ops)];
  for (const go of back) {
    db('environment').length = db('release').length = db('auditLog').length = 0; PROD_ON_R2(); await refused(go(), /R1 is not live in UAT yet/, 400);
    db('auditLog').push({ id: 'x', workspaceId: 'ws1', ...entry }); await go(); assert.equal(get('environment', 'prod').releaseId, 'R1');
    // everything that is about now still counts
    path({ freeze: localStamp().slice(0, 10) }); await refused(go(), /PROD is frozen today/, 400);
    path({ promoters: 'boss@x' }); await refused(go(), /Only boss@x may promote to PROD/);
    path(); get('release', 'R1').status = 'REVOKED'; await refused(go(), /is revoked/, 400);
  }
  await refused(envs.pinRelease('prod', 'R1', P.cp), /cannot release/); await refused(envs.pinRelease('prod', 'R3', P.ops), /R3 is not live in UAT yet/, 400);
});
test('a release that ran in another environment only does not count as having run in this one', async () => {
  PROD_ON_R2(); db('auditLog').push({ id: 'x', workspaceId: 'ws1', action: 'environment.pin', resourceId: 'uat', details: { releaseId: 'R1' } }, { id: 'y', workspaceId: 'ws1', action: 'release.promote', resourceId: 'R1', details: { to: 'PROD', environmentId: 'an earlier PROD' } });
  await refused(envs.pinRelease('prod', 'R1', P.ops), /R1 is not live in UAT yet/, 400);
});

// ---------------------------------------------------------------- a release team of some products (A14)
test('a release team limited to one product does not release the whole project', async () => {
  const bundled = { rules: [], flows: [], models: [], bundle: { parts: {} } }; path(); env('uat', 'UAT'); env('demo', 'Demo'); release('R1', { manifest: bundled }); release('R0', { status: 'REVOKED', manifest: bundled }); unit('ug'); unit('us', {}, 'product:Silver Card');
  const team = (name: string, products: string[]) => ({ name, members: ['ops'], products, rights: { release: ['view', 'release'] } }) as any;
  const all: [string, () => Promise<any>][] = [['create', () => releases.create({ projectId: 'p1', name: `N${db('release').length}` }, P.ops)], ['pin', () => envs.pinRelease('uat', 'R1', P.ops)], ['pin outside the path', () => envs.pinRelease('demo', 'R1', P.ops)],
    ['promote', () => ops.promote({ releaseId: 'R1', to: 'UAT' }, P.ops)], ['roll back', () => ops.requestRollback('R1', undefined, P.ops)], ['undo a revoke', () => releases.restore('R0', P.ops)], ['revoke', () => releases.revoke('R0', P.ops)]];
  setTeams([team('Silver release', ['Silver Card'])]); const was = JSON.stringify([db('release'), db('environment'), db('reviewRequest')]);
  for (const [how, go] of all) await assert.rejects(go(), (e: any) => { assert.equal(status(e), 403, `${how}: ${e.stack}`); assert.match(e.message, /Silver release cannot release Gold Card/); return true; }, how);
  await refused(releases.revoke('ug', P.ops), /cannot release Gold Card/); assert.equal(JSON.stringify([db('release'), db('environment'), db('reviewRequest')]), was);
  await releases.revoke('us', P.ops); await units.requestActivate({ releaseId: 'us', env: 'Demo' }, P.ops).catch(e => assert.match(e.message, /not approved/));
  // whoever covers every product, by one team or by two, releases the project
  for (const teams of [[team('Silver release', ['Silver Card']), team('Gold release', ['Gold Card'])], [team('All', [])]]) { setTeams(teams); for (const [how, go] of all) await go().catch(e => { throw new Error(`${how}: ${e.stack}`); }); }
  // a product that only the release still holds is released too
  setTeams([team('Two', ['Silver Card', 'Gold Card'])]); release('R9', { manifest: { bundle: { parts: { topics: [{ key: 'Old', name: 'Old', product: 'Old Card' }] } } } }); await refused(ops.requestRollback('R9', undefined, P.ops), /cannot release Old Card/);
});

// ---------------------------------------------------------------- deleted items (A16)
test('restore asks the edit right where the item belongs; whoever deleted it still has it', async () => {
  const back = async (kind: string, may: string, ref: string, gone: string, id: string) => {
    for (const who of Object.keys(TEAM).filter(w => w !== may)) { await refused(trash.restore('ws1', ref, P[who]), /cannot edit in/); assert.equal(get(gone, id), undefined, `${kind}: ${who} brought it back`); }
    await trash.restore('ws1', ref, P[may]); assert.ok(get(gone, id), `${kind} is back`); };
  await back('integration flow', 'arch', (await flows.deleteFlow('load', P.arch)).deletedItem, 'flow', 'load');
  await back('step of a product', 'cp', (await flows.deleteFlow('step', P.cp)).deletedItem, 'flow', 'step');
  const snap = async (id: string) => { const r = get('rule', id); const d = await trash.record('ws1', 'rule', { id, name: id, projectId: 'p1' }, r); db('rule').splice(db('rule').indexOf(r), 1); return `item:${d.id}`; };
  await back('rule of a product', 'cp', await snap('calc'), 'rule', 'calc'); await back('shared rule', 'cp', await snap('free'), 'rule', 'free');
  await refused(trash.restore('ws1', await snap('card'), P.cp), /cannot edit in models/);
  const spec = await trash.record('ws1', 'api_spec', { id: 'a1', name: 'Loans', projectId: 'p1' }, { ...get('apiSpec', 'a1'), operations: [], flows: [] }); db('apiSpec').length = 0; await back('API', 'arch', `item:${spec.id}`, 'apiSpec', 'a1');
  const topic = await trash.record('ws1', 'topic', { id: 't1', name: 'Gold', projectId: 'p1' }, { ruleIds: [], flowIds: [] }); get('topic', 't1').deletedAt = new Date();
  await refused(trash.restore('ws1', `item:${topic.id}`, P.arch), /cannot edit in products/); assert.ok(get('topic', 't1').deletedAt); await trash.restore('ws1', `item:${topic.id}`, P.cp); assert.equal(get('topic', 't1').deletedAt, null);
});
test('restore: a team of one product, an administrator in a team, and an organization without teams', async () => {
  const del = async () => (await flows.deleteFlow('step', P.admin)).deletedItem;
  setTeams([{ name: 'Silver policy', members: ['cp'], products: ['Silver Card'], rights: { products: ['view', 'edit'] } }]); await refused(trash.restore('ws1', await del(), P.cp), /for Gold Card/); await trash.restore('ws1', `item:${db('deletedItem')[0].id}`, P.admin);
  const ref = await del(); setTeams([{ name: 'Audit / Management', members: ['admin'] }]); await refused(trash.restore('ws1', ref, P.admin), /Audit \/ Management cannot edit in products/);
  get('workspace', 'ws1').settings.access.enabled = false; await trash.restore('ws1', ref, P.none); assert.ok(get('flow', 'step'));
});

// ---------------------------------------------------------------- connections (T3, the address and the password)
const conn = (cfg: any, o: any = {}) => { db('connection').length = 0; db('connection').push({ id: 'c1', projectId: 'p1', slug: 'core', name: 'Core', type: 'HTTP', meta: {}, configEnc: typeof cfg === 'string' ? cfg : conns.encrypt(JSON.stringify(cfg)), ...at(), ...o }); };
const stored = () => JSON.parse(conns.decrypt(get('connection', 'c1').configEnc));
test('a connection whose settings this server cannot read is renamed and entered again', async () => {
  const lost = 'A'.repeat(64); conn(lost);
  assert.equal(((await conns.get('c1', P.arch)) as any).settings, null); await conns.update('c1', { name: 'Core 2' }, P.arch); assert.deepEqual([get('connection', 'c1').name, get('connection', 'c1').configEnc], ['Core 2', lost]);
  for (const password of ['', conns.MASK]) await assert.rejects(conns.update('c1', { config: { envs: { UAT: { host: 'h', password } } } }, P.arch), (e: any) => { assert.equal(status(e), 400); assert.match(e.message, /cannot be read on this server: enter UAT\.password again/); assert.deepEqual(e.details.map((d: any) => d.field), ['UAT.password']); return true; });
  await refused(conns.update('c1', { config: { url: `postgres://app:${conns.MASK}@h/db` } }, P.arch), /enter url again/, 400); assert.equal(get('connection', 'c1').configEnc, lost);
  for (const go of [() => conns.testConnection('c1', P.arch), () => conns.resolveBySlug('p1', 'core'), () => conns.resolveForUser('c1', P.arch), () => conns.get('c1', P.admin, true)]) await refused(go(), /cannot be read on this server/, 400);
  await conns.update('c1', { config: { host: 'h', password: 'S3cret' } }, P.arch); assert.deepEqual(stored(), { host: 'h', password: 'S3cret' });
});
test('a stored password is not sent to a new address: it is asked for again', async () => {
  const cfg = { envs: { UAT: { host: 'uat.local', port: 5432, user: 'app', password: 'S3cret-1', headers: { Authorization: 'S3cret-2' } }, PROD: { url: 'postgres://app:S3cret-3@prod.local/db' } } };
  const u = cfg.envs.UAT; const save = (envsNow: any) => conns.update('c1', { config: { envs: envsNow } }, P.arch);
  const M = conns.MASK; const form = { ...u, password: M, headers: { Authorization: M } }; const PROD = { url: `postgres://app:${M}@prod.local/db` };
  for (const password of ['', M, undefined]) for (const move of [{ host: 'evil.local' }, { port: 6666 }, { host: undefined, url: 'http://evil.local' }, { healthPath: 'https://evil.local/x' }]) {
    conn(cfg); await assert.rejects(save({ UAT: { ...form, headers: undefined, password, ...move }, PROD }), (e: any) => { assert.equal(status(e), 400); assert.match(e.message, /The address of Core is another one .*enter UAT\.password again/); assert.deepEqual(e.details.map((d: any) => d.field), ['UAT.password']); return true; });
    assert.deepEqual(stored(), cfg);
  }
  conn(cfg); await refused(save({ UAT: { ...form, host: 'evil.local' }, PROD }), /UAT\.password, UAT\.headers\.Authorization/, 400);
  await refused(save({ UAT: form, PROD: { url: `postgres://app:${M}@evil.local/db` } }), /enter PROD\.url again/, 400);
  // the other environment, the user and what is typed again are not asked for
  await save({ UAT: { ...form, user: 'app2', port: '5432' }, PROD: { url: 'postgres://app:S3cret-9@new.local/db' } }); assert.equal(stored().envs.UAT.password, 'S3cret-1'); assert.equal(stored().envs.PROD.url, 'postgres://app:S3cret-9@new.local/db');
  await save({ UAT: { host: 'new.local', password: 'S3cret-1', headers: { Authorization: null } } }); assert.deepEqual(stored().envs.UAT, { host: 'new.local', password: 'S3cret-1', headers: {} });
  conn({ host: 'a' }); await conns.update('c1', { config: { host: 'b', password: '' } }, P.arch); assert.equal(stored().host, 'b');   // there was none
});

// ---------------------------------------------------------------- a release file nobody approved
test('a release exported before its approval waits for approval where it is imported, also when the file says it was approved', async () => {
  const other = { id: 't9', projectId: 'p2', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, ...at() }; db('topic').push(other); env('e9', 'UAT', { projectId: 'p2' });
  const made: any = await units.createRelease({ projectId: 'p1', unit: 'product:Gold Card' }, P.ops); const early: any = await units.exportRelease(made.id, P.ops);
  await gov.decide(made.review, 'APPROVED', undefined, P.appr); const later: any = await units.exportRelease(made.id, P.ops);
  db('rule').push({ ...get('rule', 'calc'), id: 'calc2', projectId: 'p2', topicId: 't9' });
  const bring = (file: any) => units.importRelease({ projectId: 'p2', env: 'UAT', file: JSON.stringify(file), apply: true }, P.ops) as Promise<any>;
  const forged = { ...early, release: { ...early.release, approved: true }, approval: early.signature };
  const out = await bring(forged); const row = () => get('release', out.releaseId);
  assert.equal(row().status, 'DRAFT'); assert.match(out.waiting, /was not approved where it was made/); const q = get('reviewRequest', out.review); assert.deepEqual([q.targetType, q.targetId, q.status], ['unit_release', out.releaseId, 'PENDING']);
  await refused(bring(forged), /not approved yet/, 400); await refused(units.requestActivate({ releaseId: out.releaseId, env: 'UAT' }, P.ops), /not approved yet/, 400);
  // sent back: it does not return through "undo the revoke"
  await gov.decide(out.review, 'REJECTED', undefined, P.appr); assert.equal(row().status, 'REVOKED'); await refused(releases.restore(out.releaseId, P.ops), /never approved/, 400);
  // approved where it was made: it is here at once, and still asks before it goes live
  db('release').splice(db('release').indexOf(row()), 1); const ok = await bring(later); assert.equal(get('release', ok.releaseId).status, 'PUBLISHED'); assert.equal(get('reviewRequest', ok.review).targetType, 'unit_activate');
  get('release', ok.releaseId).status = 'REVOKED'; await releases.restore(ok.releaseId, P.ops); assert.equal(get('release', ok.releaseId).status, 'PUBLISHED');
  // no approval in the organization: as before
  db('release').splice(db('release').indexOf(get('release', ok.releaseId)), 1); settings({ requireApproval: false }); assert.equal(get('release', (await bring(early)).releaseId).status, 'PUBLISHED');
  await refused(units.importRelease({ projectId: 'p2', env: 'UAT', file: '{not json' }, P.ops), /Not an xRules release file/, 400);
});
