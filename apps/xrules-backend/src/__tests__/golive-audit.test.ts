// npx tsx --test src/__tests__/golive-audit.test.ts
// Ready to go live?: whose thresholds they are, the product limits of a team on load tests and drills, and what the audit trail keeps
// of the gate, webhooks, data sets, projects and their members.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import * as gate from '../platform/gate.js';
import * as gov from '../services/governance.service.js';
import * as hooks from '../services/webhooks.service.js';
import * as datasets from '../services/datasets.service.js';
import * as projects from '../services/projects.service.js';

let P: Record<string, any>;
const G = { projectId: 'p1', product: 'Gold Card' };
const refused = (p: Promise<any>, say?: RegExp, status = 403) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode ?? e.status, status, e.message); if (say) assert.match(e.message, say); return true; });
const logs = (action?: string) => db('auditLog').filter(a => !action || a.action === action);
const last = (action: string) => logs(action).at(-1);
// the checks go on after the answer: wait for them, however long they take
const settled = async (product = G.product) => { for (;;) { const g = await gate.gate('p1', product, P.boss); if (!g.running) return g; await new Promise(r => setTimeout(r, 5)); } };
beforeEach(() => {
  reset(); delete process.env.XRULES_ENV; const at = { createdAt: new Date(), updatedAt: new Date() };
  P = Object.fromEntries(['mv', 'cp', 'ops', 'silver', 'none'].map(k => [k, person(k)])); P.boss = person('boss', 'OWNER');
  setTeams([{ name: 'Model Validation', members: ['mv'] }, { name: 'Credit Policy', members: ['cp'] }, { name: 'Ops / Release', members: ['ops'] },
    { name: 'Silver releases', members: ['silver'], products: ['Silver Card'], rights: { release: ['view', 'release'], integration: ['view', 'edit'] } }]);
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Gold', product: 'Gold Card', shape: 'steps', stages: null, settings: null, deletedAt: null, ...at }, { id: 't2', projectId: 'p1', name: 'Silver', product: 'Silver Card', shape: 'steps', stages: null, settings: null, deletedAt: null, ...at });
  db('rule').push({ id: 'r1', projectId: 'p1', slug: 'r1', name: 'Limit', type: 'FORMULA', status: 'PUBLISHED', topicId: null, project: { workspaceId: 'ws1' }, ...at }, { id: 'r2', projectId: 'p2', slug: 'r2', name: 'Rate', type: 'FORMULA', status: 'PUBLISHED', topicId: null, project: { workspaceId: 'ws1' }, ...at });
});

// ---------------------------------------------------------------- thresholds
test('thresholds ask the team that owns each of them, whether or not the check is named', async () => {
  const save = (values: any, u: any, suite?: string) => gate.record({ ...G, kind: 'config', values, suite }, u);
  await refused(save({ p95Ms: 9000 }, P.cp), /Only Ops \/ Release sets these thresholds of Gold Card/); await refused(save({ p95Ms: 9000 }, P.cp, 'Rule line coverage')); await refused(save({ p95Ms: 9000 }, P.none)); await refused(save({ coverageMin: 0.5, p95Ms: 9000 }, P.cp));
  await refused(save({ blocking: { Performance: false } }, P.cp)); await refused(save({ ksMin: 0 }, P.ops), /Model Validation/); assert.equal(logs().length, 0);
  await save({ coverageMin: 0.5, blocking: { Regression: false } }, P.cp); await save({ p95Ms: 900, blocking: { Performance: false } }, P.ops); await save({ ksMin: 0.4 }, P.mv);
  assert.deepEqual((await gate.gate('p1', 'Gold Card', P.cp)).config, { coverageMin: 0.5, blocking: { Regression: false, Performance: false }, p95Ms: 900, ksMin: 0.4 });
  await save({ p95Ms: null }, P.ops); assert.equal('p95Ms' in (await gate.gate('p1', 'Gold Card', P.cp)).config, false);
  const d = last('gate.config').details; assert.deepEqual([d.p95Ms, d.projectId, d.product, d.teams, d.by], [{ from: 900, to: null }, 'p1', 'Gold Card', ['Ops / Release'], 'ops@x']);
});
test('what is no threshold, or no value for one, is refused and nothing is written', async () => {
  const bad = (values: any, say: RegExp) => refused(gate.record({ ...G, kind: 'config', values }, P.boss), say, 400);
  await bad({}, /Name the thresholds/); await bad(undefined, /Name the thresholds/); await bad({ ready: true }, /no threshold ready/); await bad({ coverageMin: 95 }, /from 0 to 1/); await bad({ p95Ms: '900' }, /0 or more/); await bad({ psiMax: -1 }, /0 or more/);
  await bad({ monotonic: 'income' }, /list of field names/); await bad({ blocking: { Nothing: true } }, /no check Nothing/); await bad({ blocking: { Impact: 'no' } }, /true or false/);
  // the kind names the entry: a run or a submission is never written by hand
  for (const kind of ['run', 'submitted', undefined] as any[]) await refused(gate.record({ ...G, kind, values: { p95Ms: 1 } }, P.boss), /signoff, loadtest, drill or config/, 400);
  assert.equal(logs().length, 0);
});
test('the page gets the thresholds of the checks in the release, and which of them are this person\'s', async () => {
  const of = async (u: any, product = 'Gold Card') => (await gate.gate('p1', product, u)).limits.filter(l => l.mine).map(l => l.key);
  assert.deepEqual(await of(P.cp), ['coverageMin']); assert.deepEqual(await of(P.ops), ['p95Ms', 'loadP95Ms', 'loadErrorRate']); assert.deepEqual(await of(P.mv), []); assert.deepEqual(await of(P.none), ['coverageMin']);
  assert.deepEqual(await of(P.silver), []); assert.deepEqual(await of(P.silver, 'Silver Card'), ['timeoutMs', 'p95Ms', 'loadP95Ms', 'loadErrorRate']);
  assert.ok(!(await gate.gate('p1', 'Gold Card', P.boss)).limits.some(l => l.key === 'ksMin'));   // no scorecard in it
});
test('a new threshold is held against its check at once; entries from before still count', async () => {
  await gate.run({ ...G, wait: true }, P.boss); const line = (g: any, s: string) => g.results.find((r: any) => r.suite === s);
  assert.match(line(await settled(), 'Rule line coverage').lines[0].name, /target 100\.0%/); assert.equal((await settled()).stale, false);
  await gate.record({ ...G, kind: 'config', values: { coverageMin: 0.5 } }, P.cp); const g = await settled();
  assert.match(line(g, 'Rule line coverage').lines[0].name, /target 50\.0%/); assert.equal(line(g, 'Expected results').reused, true); assert.equal(g.stale, false);
  db('auditLog').push({ id: 'old', workspaceId: 'ws1', userId: 'boss', action: 'gate.config', resource: 'product', resourceId: 'p1:Gold Card', details: { coverageMin: 0.7 }, createdAt: new Date(Date.now() + 1000) });
  const now = await gate.gate('p1', 'Gold Card', P.boss); assert.deepEqual(now.config, { coverageMin: 0.7 }); assert.equal(now.stale, true); await refused(gate.assertReady('p1', 'Gold Card'), /thresholds are not the ones/, 409);
});

test('who only reads the project sets no threshold and records no result, in a team or not; an approver who reads still signs off', async () => {
  const guest = person('guest', 'MEMBER', { project: 'VIEWER' }), cpRead = person('cpRead', 'MEMBER', { project: 'VIEWER' }), look = person('look', 'VIEWER'), opsRead = person('opsRead', 'VIEWER'), pa = person('pa', 'VIEWER');
  setTeams([{ name: 'Credit Policy', members: ['cp', 'cpRead', 'look'] }, { name: 'Ops / Release', members: ['ops', 'opsRead'] }, { name: 'Policy Approver', members: ['pa'] }]);
  for (const u of [guest, cpRead, look]) { await refused(gate.record({ ...G, kind: 'config', values: { coverageMin: 0, blocking: { 'Expected results': false } } }, u), /role in this project \(viewer\)/); assert.ok(!(await gate.gate('p1', 'Gold Card', u)).limits.some(l => l.mine)); }
  await refused(gate.record({ ...G, kind: 'loadtest', values: { p95: 1 } }, opsRead), /viewer/); await refused(gate.record({ ...G, kind: 'drill' }, opsRead), /viewer/); assert.deepEqual((await gate.gate('p1', 'Gold Card', opsRead)).myTeams, []); assert.equal(logs().length, 0);
  assert.deepEqual((await gate.gate('p1', 'Gold Card', pa)).myTeams, ['Policy Approver']); await refused(gate.record({ ...G, kind: 'signoff', artifact: 't1' }, pa), /Run the checks first/, 400);
});
test('the backtest reads its own field: the one of Reference match belongs to another team', async () => {
  const risk = person('risk'); setTeams([{ name: 'Risk Modeling', members: ['risk'] }, { name: 'Model Validation', members: ['mv'] }]); const now = { createdAt: new Date(), updatedAt: new Date() };
  const def = { lines: [{ name: 'points', expr: 'score' }, { name: 'band', expr: '"B1"' }] }; const contract = { code: 'C', ownerTeam: 'Risk Modeling', approverTeam: 'Model Validation', outputs: { score: 'points', band: 'band' } };
  db('rule').push({ id: 'card', projectId: 'p1', slug: 'card', name: 'Card score', type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: def, inputSchema: null, outputSchema: { 'x-contract': contract }, ruleVariables: null, library: true, topicId: null, libraryRef: null, createdById: 'x', ...now },
    { id: 'use', projectId: 'p1', slug: 'use', name: 'Score', type: 'FORMULA', status: 'PUBLISHED', version: 1, tags: [], definition: def, inputSchema: null, outputSchema: null, ruleVariables: null, library: false, topicId: 't1', libraryRef: { itemId: 'card', pin: 1, version: 1, mode: 'use' }, createdById: 'x', ...now });
  db('ruleVersion').push({ id: 'c1', ruleId: 'card', version: 1, status: 'PUBLISHED', definition: def, ...now });
  for (let i = 0; i < 4; i++) db('testCase').push({ id: `c${i}`, projectId: 'p1', name: `c${i}`, targetType: 'topic', targetId: 't1', input: { score: 100 + i }, expectations: [{ kind: 'equals', path: '$.ApplicationScoreLog', value: 'B9' }, ...(i ? [] : [{ kind: 'equals', path: '$.Checked', value: 'B1' }])], deletedAt: null, ...now });
  const back = async () => (await settled()).results.find((r: any) => r.suite === 'Statistics')!.lines.at(-1)!.name; await gate.run({ ...G, wait: true }, P.boss); assert.match(await back(), /on 0 of 4 cases/);
  await gate.record({ ...G, kind: 'config', values: { referencePath: 'Checked' } }, risk); assert.match(await back(), /on 0 of 4 cases/);
  await refused(gate.record({ ...G, kind: 'config', values: { historyPath: 'Checked' } }, risk), /Only Model Validation/); await gate.record({ ...G, kind: 'config', values: { historyPath: 'Checked' } }, P.mv); assert.match(await back(), /on 1 of 1 cases/);
  // a product whose thresholds were set when there was one field for both keeps it for both
  db('auditLog').push({ id: 'old', workspaceId: 'ws1', userId: 'boss', action: 'gate.config', resource: 'product', resourceId: 'p1:Gold Card', details: { referencePath: 'Old' }, createdAt: new Date(Date.now() + 1000) }); assert.equal((await gate.gate('p1', 'Gold Card', P.boss)).config.historyPath, 'Old');
});

// ---------------------------------------------------------------- load tests and drills
test('a release team of some products records load tests and drills of those only', async () => {
  const load = (u: any, product: string) => gate.record({ projectId: 'p1', product, kind: 'loadtest', values: { p95: 300, errorRate: 0, teams: ['Somebody else'] } }, u); const drill = (u: any, product: string) => gate.record({ projectId: 'p1', product, kind: 'drill', note: 'Went back in 4 minutes' }, u);
  for (const f of [load, drill]) { await refused(f(P.silver, 'Gold Card'), /load tests and rollback drills of Gold Card/); await refused(f(P.silver, 't1')); await refused(f(P.cp, 'Gold Card')); }
  assert.equal(logs().length, 0);
  await load(P.silver, 'Silver Card'); await settled('Silver Card'); await drill(P.silver, 'Silver Card'); await settled('Silver Card'); await load(P.ops, 'Gold Card'); await settled(); await load(P.boss, 'Gold Card'); await settled();
  const [a] = logs('gate.loadtest'); assert.deepEqual([a.details.projectId, a.details.product, a.details.teams, a.details.p95], ['p1', 'Silver Card', ['Silver releases'], 300]);
  assert.equal('teams' in last('gate.loadtest').details, false);                                     // in no team, and the request does not say otherwise
  assert.deepEqual([last('gate.drill').details.teams, last('gate.drill').details.projectId], [['Silver releases'], 'p1']);
  await refused(gate.record({ ...G, kind: 'loadtest', values: { p95: null } }, P.ops), /p95/, 400);
  // a fix session and testing mode are not limited by teams
  process.env.XRULES_ENV = 'QA'; try { const ws = db('workspace')[0]; ws.settings = { ...ws.settings, testingMode: true }; const lead = person('lead', 'ADMIN'); ws.settings.access.teams.find((t: any) => t.name === 'Silver releases').members.push('lead'); await load(lead, 'Gold Card'); await settled(); } finally { delete process.env.XRULES_ENV; }
});
test('go-live entries are in the audit trail of the project', async () => {
  await gate.record({ ...G, kind: 'drill', note: 'ok' }, P.ops); await settled();
  const seen = (await gov.trail('p1', P.boss)) as any[]; assert.deepEqual(seen.filter(x => /^gate\./.test(x.action)).map(x => x.action).sort(), ['gate.drill', 'gate.run']);
  assert.deepEqual(last('gate.run').details.teams, ['Ops / Release']); assert.ok(Array.isArray(last('gate.run').details.toFix));
});

// ---------------------------------------------------------------- webhooks, data sets, projects
test('webhooks: made, changed and deleted, in the projects of their rules, without the address or the secret', async () => {
  const w = await hooks.create({ workspaceId: 'ws1', name: 'CRM', url: 'https://hooks.example/T0/s3cret?token=abc', events: ['execute.success'], ruleIds: ['r1'] }, P.silver);
  await hooks.update(w.id, { name: 'CRM', active: false }, P.silver); await hooks.update(w.id, { active: false }, P.silver); await hooks.update(w.id, { ruleIds: ['r2'] }, P.boss); await hooks.remove(w.id, P.boss);
  assert.deepEqual(logs().map(a => [a.action, a.details.projectId]), [['webhook.create', 'p1'], ['webhook.update', 'p1'], ['webhook.update', 'p1'], ['webhook.update', 'p2'], ['webhook.delete', 'p2']]);
  assert.deepEqual([logs()[0].details.teams, logs()[0].details.host, logs()[0].details.rules, logs()[1].details.fields], [['Silver releases'], 'hooks.example', ['Limit'], ['active']]); assert.doesNotMatch(JSON.stringify(logs()), /s3cret|token|whsec_/);
  assert.deepEqual(logs()[2].details.rules, ['Limit']);                                              // a project hears of its own rules only
});
test('a webhook of the whole organization is in every trail', async () => {
  await hooks.create({ workspaceId: 'ws1', name: 'All', url: 'https://hooks.example/x', events: ['execute.success'] }, P.boss);
  assert.deepEqual([logs().length, logs()[0].resource, logs()[0].workspaceId], [1, 'member', 'ws1']); assert.ok(((await gov.trail('p2', P.boss)) as any[]).some(x => x.action === 'webhook.create'));
});
test('data sets: made, changed and deleted, with the fields and never the rows', async () => {
  const d = await datasets.create({ name: 'Applicants', projectId: 'p1', inline: [{ citizen: '1234' }] }, P.cp); await datasets.update(d.id, { name: 'Applicants', inline: [{ citizen: '1234' }, { citizen: '5678' }] }, P.cp); await datasets.update(d.id, { name: 'Applicants' }, P.cp); await datasets.remove(d.id, P.cp);
  assert.deepEqual(logs().map(a => [a.action, a.resource, a.details.projectId, a.details.teams?.[0], a.details.rows]), [['dataset.create', 'dataset', 'p1', 'Credit Policy', 1], ['dataset.update', 'dataset', 'p1', 'Credit Policy', 2], ['dataset.delete', 'dataset', 'p1', 'Credit Policy', 2]]);
  assert.deepEqual(logs()[1].details.fields, ['inline']); assert.doesNotMatch(JSON.stringify(logs()), /1234|5678/);
});
test('projects and their members: made, changed, deleted, restored', async () => {
  const t = P.boss.tenant; const p = await projects.createProject({ name: 'Leasing' }, P.cp, t); const row = db('project').find(x => x.id === p.id)!; Object.assign(row, { kind: 'DECISION', deletedAt: null });
  await projects.updateProject(p.id, { name: 'Car leasing' }, P.boss, t); await projects.updateProject(p.id, { name: 'Car leasing' }, P.boss, t);
  await projects.setProjectMember(p.id, 'ops', 'viewer', t, P.boss); await projects.setProjectMember(p.id, 'ops', 'VIEWER', t, P.boss); await projects.setProjectMember(p.id, 'ops', 'EDITOR', t, P.boss); await projects.setProjectMember(p.id, 'ops', null, t, P.boss); await projects.setProjectMember(p.id, 'ops', null, t, P.boss);
  await projects.deleteProject(p.id, t, P.boss); assert.equal(row.deletedBy, 'boss@x'); await projects.restoreProject(p.id, t, P.boss);
  assert.deepEqual(logs().map(a => a.action), ['project.create', 'project.update', 'project.member.add', 'project.member.update', 'project.member.remove', 'project.delete', 'project.restore']);
  assert.ok(logs().every(a => a.details.projectId === p.id)); assert.deepEqual([logs()[0].userId, logs()[0].details.teams], ['cp', ['Credit Policy']]);
  assert.deepEqual(logs()[1].details.changed, { name: { from: 'Leasing', to: 'Car leasing' } }); assert.deepEqual([logs()[3].resourceId, logs()[3].details.name, logs()[3].details.from, logs()[3].details.to], ['ops', 'ops@x', 'VIEWER', 'EDITOR']);
});
