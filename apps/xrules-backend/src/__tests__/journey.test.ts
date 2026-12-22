// npx tsx --test src/__tests__/journey.test.ts
// One path from the product to live: what each step still misses, who it waits for, and a feed that only holds what the reader can act on.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { journey } from '../platform/journey.js';
import { closeRequest, home } from '../platform/home.js';

beforeEach(reset);
const refused = (p: Promise<any>, why: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode ?? e.status, 403); assert.match(e.message, why); return true; });
let n = 0;                                                                     // releases are remembered by id (they never change): new ids per test
const def = { inputs: [{ name: 'customer.age' }], outputs: [{ name: 'eligible' }], rules: [{ when: {} }] };
/** A product with one rule in p1, approved as version 1. */
function product(o: { status?: string; reviewState?: string; approved?: boolean } = {}) {
  const topic = { id: `t${++n}`, projectId: 'p1', name: 'Gold card', product: 'Gold', shape: 'steps', stages: [{ id: 's1', name: 'Policy', items: [`r${n}`] }], settings: {}, deletedAt: null, createdAt: new Date(), updatedAt: new Date() };
  const rule = { id: `r${n}`, projectId: 'p1', topicId: topic.id, name: 'Age', slug: `age-${n}`, type: 'DECISION_TABLE', status: o.status || 'PUBLISHED', reviewState: o.reviewState || null, version: 1, definition: def, tags: [], createdAt: new Date(), updatedAt: new Date() };
  db('topic').push(topic); db('rule').push(rule);
  if (o.approved !== false) db('ruleVersion').push({ id: `rv${n}`, ruleId: rule.id, version: 1, status: 'PUBLISHED', definition: def });
  db('vocabularyTerm').push({ id: `w${n}`, projectId: 'p1', term: 'Age', path: 'customer.age', type: 'number', deletedAt: null });
  db('reasonCode').push({ id: `c${n}`, projectId: 'p1', code: 'R1', text: 'Too young', outcome: 'Decline', deletedAt: null });
  db('testCase').push({ id: `k${n}`, projectId: 'p1', targetType: 'topic', targetId: topic.id, name: 'ok', lastStatus: 'PASS', deletedAt: null, updatedAt: new Date() });
  return { topic, rule };
}
function release(rule: any, name = 'R1', version = 1) {
  const r = { id: `rel${++n}`, projectId: 'p1', name, status: 'PUBLISHED', createdAt: new Date(Date.now() + n * 1000), manifest: { rules: [{ ruleId: rule.id, slug: rule.slug, version }], flows: [] } }; db('release').push(r); return r;
}
const path = () => { const ws = db('workspace').find(w => w.id === 'ws1'); ws.settings = { ...ws.settings, promotionPath: [{ name: 'DEV' }, { name: 'PROD' }] }; };
const env = (name: string, releaseId: string | null) => { const e = { id: `e-${name}-${++n}`, projectId: 'p1', name, slug: name.toLowerCase(), releaseId, overrides: null, createdAt: new Date(), updatedAt: new Date() }; db('environment').push(e); return e; };
const teams = () => { setTeams([{ name: 'Credit Policy', members: ['cp'] }, { name: 'Policy Approver', members: ['pa'] }, { name: 'Ops / Release', members: ['ops'] }, { name: 'Architecture', members: ['arch'] }, { name: 'Risk Modeling', members: ['risk'] }]);
  return { cp: person('cp'), pa: person('pa'), ops: person('ops'), arch: person('arch', 'INTEGRATOR'), risk: person('risk') }; };

test('an empty product says what is missing in each step', async () => {
  const cp = person('cp'); db('topic').push({ id: 'empty', projectId: 'p1', name: 'New', product: null, shape: 'steps', stages: [], settings: {}, deletedAt: null });
  const j = await journey('empty', cp);
  assert.deepEqual(Object.keys(j.steps), ['data', 'reasons', 'steps', 'rules', 'cases', 'approval', 'golive']);
  assert.deepEqual(j.steps.data.missing, ['No data in this project yet']); assert.deepEqual(j.steps.rules.missing, ['No rules yet']); assert.deepEqual(j.steps.cases.missing, ['No test cases yet']);
  assert.ok(Object.values(j.steps).every(s => !s.done)); assert.equal(j.steps.data.waitingOn, 'you'); assert.equal(j.state.key, 'draft');
});

test('a change waits for its editors, then for the approvers by team name', async () => {
  const { cp, pa, ops } = teams(); const { topic, rule } = product({ status: 'DRAFT', approved: false });
  let j = await journey(topic.id, cp);
  assert.equal(j.state.label, 'Testing'); assert.equal(j.steps.approval.waitingOn, 'you'); assert.equal(j.approvers, 'Policy Approver'); assert.match(j.steps.approval.missing[0], /Age is not sent for approval/);
  assert.equal((await journey(topic.id, ops)).steps.approval.waitingOn, 'Credit Policy');
  Object.assign(db('rule').find(r => r.id === rule.id), { reviewState: 'PENDING' });
  db('reviewRequest').push({ id: 'rq', projectId: 'p1', targetType: 'rule', targetId: rule.id, status: 'PENDING', submittedBy: 'cp@x', createdAt: new Date() });
  j = await journey(topic.id, cp);
  assert.equal(j.state.label, 'In review'); assert.equal(j.steps.approval.waitingOn, 'Policy Approver');
  assert.equal((await journey(topic.id, pa)).steps.approval.waitingOn, 'you');
});

test('approved, released, live: the next action belongs to the team that releases', async () => {
  const { cp, ops } = teams(); path(); const { topic, rule } = product();
  let j = await journey(topic.id, cp);
  assert.equal(j.state.label, 'Approved'); assert.equal(j.steps.approval.done, true); assert.deepEqual(j.notReleased.map(x => x.name), ['Age']);
  assert.deepEqual([j.next!.kind, j.next!.allowed, j.next!.waitingOn], ['release', false, 'Ops / Release']);
  assert.equal((await journey(topic.id, ops)).next!.allowed, true);

  const r1 = release(rule); const dev = env('DEV', r1.id); env('PROD', null);
  db('auditLog').push({ id: `a${++n}`, workspaceId: 'ws1', action: 'release.promote', resource: 'release', resourceId: r1.id, details: { to: 'DEV' }, createdAt: new Date('2026-03-01T10:00:00Z') });
  j = await journey(topic.id, ops);
  assert.equal(j.state.label, 'Live in DEV'); assert.equal(j.release!.name, 'R1'); assert.equal(j.next!.label, 'Promote to PROD'); assert.deepEqual(j.steps.golive.missing, ['Not live in PROD']);
  assert.equal(j.environments[0].since!.toISOString(), '2026-03-01T10:00:00.000Z'); assert.equal(j.environments[1].release, null);

  dev.releaseId = r1.id; db('environment').find(e => e.name === 'PROD').releaseId = r1.id;
  j = await journey(topic.id, ops);
  assert.equal(j.state.label, 'Live in PROD'); assert.equal(j.steps.golive.done, true); assert.equal(j.next, null); assert.equal(j.state.waitingOn, null);
});

test('a release with an older version does not count as holding what is approved now', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product(); const r1 = release(rule); env('DEV', r1.id); env('PROD', r1.id);
  db('ruleVersion').push({ id: 'rv-new', ruleId: rule.id, version: 2, status: 'PUBLISHED', definition: { ...def, rules: [] } });
  const j = await journey(topic.id, ops);
  assert.equal(j.release, null); assert.equal(j.state.label, 'Approved'); assert.equal(j.state.liveIn, 'PROD'); assert.equal(j.next!.kind, 'release'); assert.equal(j.environments[1].current, false);
});

test('a product that ships alone is live where its own release runs', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product();
  const u = { id: `rel${++n}`, projectId: 'p1', name: 'Gold 1', status: 'PUBLISHED', createdAt: new Date(), manifest: { format: 'xrules-unit-release', unit: 'product:Gold', content: { rules: [{ id: rule.id, key: rule.slug, definition: def }], flows: [] } } };
  db('release').push(u); env('DEV', null).overrides = { units: { 'product:Gold': { releaseId: u.id, since: '2026-02-02T00:00:00.000Z' } } } as any;
  const j = await journey(topic.id, ops);
  assert.equal(j.state.label, 'Live in DEV'); assert.equal(j.release!.name, 'Gold 1'); assert.match(j.next!.href!, /\/units$/); assert.equal(j.environments[0].since!.toISOString(), '2026-02-02T00:00:00.000Z');
});

test('the journey is for people who can open the project', async () => {
  const { topic } = product(); db('project').find(p => p.id === 'p1').visibility = 'PRIVATE';
  await assert.rejects(journey(topic.id, person('out')), (e: any) => (e.statusCode ?? e.status) === 404);
});

test('releases and promotions go to the people who release, and to nobody else', async () => {
  const { cp, ops, risk } = teams(); path(); const { rule } = product();
  assert.deepEqual((await home(ops)).toRelease.map((x: any) => [x.project, x.count, x.products[0].name]), [['Cards', 1, 'Gold card']]);
  assert.deepEqual((await home(cp)).toRelease, []); assert.deepEqual((await home(risk)).toRelease, []);
  const r1 = release(rule); env('DEV', r1.id);
  const h = await home(ops); assert.deepEqual(h.toRelease, []); assert.deepEqual(h.toPromote.map((x: any) => [x.release, x.from, x.to]), [['R1', 'DEV', 'PROD']]);
  assert.deepEqual((await home(cp)).toPromote, []);
  assert.deepEqual((await home(person('boss', 'ADMIN'))).toPromote.length, 1);                     // in no team: the role decides, as before
  assert.deepEqual((await home(person('member'))).toPromote, []);
});

test('a stage that names its promoters waits for them, not for everyone who releases', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product(); const r1 = release(rule); env('DEV', r1.id); env('PROD', null);
  const stage = db('workspace').find(w => w.id === 'ws1').settings.promotionPath[1];
  stage.promoters = 'Architecture';
  const j = await journey(topic.id, ops);
  assert.deepEqual([j.next!.label, j.next!.allowed, j.next!.waitingOn, j.steps.golive.waitingOn], ['Promote to PROD', false, 'Architecture', 'Architecture']);
  assert.deepEqual((await home(ops)).toPromote, []);
  stage.promoters = 'Architecture, Ops / Release';
  assert.equal((await journey(topic.id, ops)).next!.allowed, true); assert.equal((await home(ops)).toPromote.length, 1);
});

test('a team limited to another project gets no work from this one', async () => {
  setTeams([{ name: 'Ops / Release', members: ['ops'], projects: ['p2'] }]); path(); product();
  assert.deepEqual((await home(person('ops'))).toRelease, []);
});

test('failing tests go to the people who can fix them', async () => {
  const { cp, ops, risk } = teams(); const { topic } = product(); db('testCase').find(c => c.targetId === topic.id).lastStatus = 'FAIL';
  assert.deepEqual((await home(cp)).failingTests.map((f: any) => f.target), ['Gold card']);
  assert.deepEqual((await home(ops)).failingTests, []); assert.deepEqual((await home(risk)).failingTests, []);
  assert.equal((await home(person('member'))).failingTests.length, 1);
});

test('a data request reaches integration, is answered there, and the answer reaches who asked', async () => {
  const { cp, arch } = teams(); const { topic } = product();
  db('dataRequest').push({ id: 'd1', projectId: 'p1', topicId: topic.id, term: 'income', status: 'OPEN', requestedBy: 'cp@x', deletedAt: null, createdAt: new Date() });
  assert.deepEqual((await home(arch)).dataRequests.map((d: any) => d.id), ['d1']); const own = await home(cp); assert.deepEqual([own.dataRequests, own.myDataRequests.map((d: any) => d.term)], [[], ['income']]);
  const j = await journey(topic.id, cp); assert.match(j.steps.data.missing[0], /income is asked for/); assert.equal(j.steps.data.waitingOn, 'Architecture');
  await refused(closeRequest('d1', { status: 'DONE' }, cp), /Credit Policy cannot edit in integration/);
  await assert.rejects(closeRequest('d1', { status: 'DECLINED' }, arch), /Say why/);
  await closeRequest('d1', { status: 'DECLINED', answer: 'Not kept anywhere' }, arch);
  const back = (await home(cp)).dataReady; assert.deepEqual([back[0].status, back[0].answer], ['DECLINED', 'Not kept anywhere']);
});

test('people in no team close a data request as their project role allows', async () => {
  setTeams([{ name: 'Architecture', members: ['someone'] }]);
  db('dataRequest').push({ id: 'd2', projectId: 'p1', term: 'x', status: 'OPEN', requestedBy: 'a@x', deletedAt: null, createdAt: new Date() });
  await refused(closeRequest('d2', {}, person('v', 'VIEWER')), /role in this project/);
  assert.equal((await closeRequest('d2', {}, person('m'))).status, 'DONE');
});

test('the feed holds only projects the person can open', async () => {
  product(); db('project').find(p => p.id === 'p1').visibility = 'PRIVATE';
  assert.deepEqual((await home(person('out'))).topics, []); assert.equal((await home(person('boss', 'OWNER'))).topics.length, 1);
});
