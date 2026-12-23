// npx tsx --test src/__tests__/journey.test.ts
// One path from the product to live: what each step still misses, who it waits for, and a feed that only holds what the reader can act on.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { journey, journeys } from '../platform/journey.js';
import { closeRequest, home } from '../platform/home.js';
import routes from '../routes/journey.routes.js';

beforeEach(() => { reset(); process.env.XRULES_ENV = 'DEV'; });                  // the environment this server answers for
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
  const r = { id: `rel${++n}`, projectId: 'p1', name, status: 'PUBLISHED', createdAt: new Date(Date.now() + n * 1000), manifest: { rules: [{ ruleId: rule.id, slug: rule.slug, version }], flows: [], bundle: { parts: { rules: [{ id: rule.id, key: rule.slug, definition: def }], flows: [] } } } as any }; db('release').push(r); return r;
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
  assert.equal(j.state.label, 'In review'); assert.equal(j.steps.approval.waitingOn, 'Policy Approver'); assert.equal(j.state.waitingOn, 'Policy Approver');   // not 'you' because the product still has no reasons or data of its own
  assert.equal((await journey(topic.id, pa)).steps.approval.waitingOn, 'you');
});

test('approved, released, live: the next action belongs to the team that releases', async () => {
  const { cp, ops } = teams(); path(); const { topic, rule } = product();
  let j = await journey(topic.id, cp);
  assert.equal(j.state.label, 'Live'); assert.equal(j.steps.approval.done, true); assert.deepEqual(j.notReleased.map(x => x.name), ['Age']);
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
  assert.equal(j.release, null); assert.equal(j.state.label, 'Approved'); assert.equal(j.state.liveIn, 'DEV'); assert.equal(j.next!.kind, 'release'); assert.equal(j.environments[1].current, false);
});

test('a product that ships alone is live where its own release runs', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product();
  const u = { id: `rel${++n}`, projectId: 'p1', name: 'Gold 1', status: 'PUBLISHED', createdAt: new Date(), manifest: { format: 'xrules-unit-release', unit: 'product:Gold', content: { topics: [{ id: topic.id }], rules: [{ id: rule.id, key: rule.slug, definition: def }], flows: [] } } };
  db('release').push(u); env('DEV', null).overrides = { units: { 'product:Gold': { releaseId: u.id, since: '2026-02-02T00:00:00.000Z' } } } as any;
  const j = await journey(topic.id, ops);
  assert.equal(j.state.label, 'Live in DEV'); assert.equal(j.release!.name, 'Gold 1'); assert.match(j.next!.href!, /\/units$/); assert.equal(j.environments[0].since!.toISOString(), '2026-02-02T00:00:00.000Z');
});

test('with no release live callers get each approval at once: the product is live and nothing is missing', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product(); env('DEV', null); env('PROD', null);
  let j = await journey(topic.id, ops);
  assert.deepEqual([j.state.key, j.state.label, j.state.waitingOn], ['live', 'Live', null]); assert.deepEqual(j.steps.golive, { done: true, missing: [], waitingOn: 'you' });
  assert.deepEqual(j.served, { by: 'approval', release: null, environment: 'DEV' }); assert.deepEqual(j.items.map(i => [i.id, i.approved, i.live]), [[rule.id, 1, 1]]);
  assert.deepEqual([j.next!.kind, j.next!.optional], ['release', true]);                            // a release is a choice here, not a gap
  // a draft on top of an approved version: callers go on with that version
  Object.assign(db('rule').find(r => r.id === rule.id), { status: 'DRAFT', version: 2 }); j = await journey(topic.id, ops);
  assert.deepEqual([j.state.label, j.state.live, j.items[0].live], ['Testing', true, 1]);
});

test('a rule nobody approved is live nowhere', async () => {
  const { cp } = teams(); const { topic } = product({ status: 'DRAFT', approved: false }); const j = await journey(topic.id, cp);
  assert.deepEqual([j.state.live, j.items[0].approved, j.items[0].live], [false, null, null]);
});

test('with a release live, what is approved after it waits for the next one', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product(); const r1 = release(rule); env('DEV', r1.id); env('PROD', null);
  db('ruleVersion').push({ id: `rv-b${++n}`, ruleId: rule.id, version: 2, status: 'PUBLISHED', definition: { ...def, rules: [] } });
  const later = { ...structuredClone(rule), id: `x${++n}`, slug: `x-${n}`, name: 'Later' }; db('rule').push(later); db('ruleVersion').push({ id: `rv-c${n}`, ruleId: later.id, version: 1, status: 'PUBLISHED', definition: def });
  const j = await journey(topic.id, ops);
  assert.deepEqual(j.served, { by: 'release', release: { id: r1.id, name: 'R1' }, environment: 'DEV' });
  assert.deepEqual(j.items.map(i => [i.name, i.approved, i.live]), [['Age', 2, 1], ['Later', 1, null]]); assert.equal(j.steps.golive.done, false); assert.equal(j.next!.optional, undefined);
});

test('a release that lists versions only does not answer callers', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product(); const r1 = release(rule); delete r1.manifest.bundle; env('DEV', r1.id);
  const j = await journey(topic.id, ops); assert.deepEqual([j.served.by, j.state.key, j.items[0].live], ['approval', 'live', 1]);
});

test('a release of the product alone wins over the release of the project, and its version is found by its content', async () => {
  const { ops } = teams(); path(); const { topic, rule } = product(); const r2 = release(rule, 'R2', 2);
  db('ruleVersion').push({ id: `rv-d${++n}`, ruleId: rule.id, version: 2, status: 'PUBLISHED', definition: { ...def, rules: [] } });
  const u = { id: `rel${++n}`, projectId: 'p1', name: 'Gold 1', status: 'PUBLISHED', createdAt: new Date(), manifest: { format: 'xrules-unit-release', unit: 'product:Gold', content: { topics: [{ id: topic.id }], rules: [{ id: rule.id, key: rule.slug, definition: def }], flows: [] } } };
  db('release').push(u); env('DEV', r2.id).overrides = { units: { 'product:Gold': { releaseId: u.id } } } as any;
  const j = await journey(topic.id, ops); assert.deepEqual([j.served.release!.name, j.items[0].approved, j.items[0].live], ['Gold 1', 2, 1]);
});

test('the list of products says the same as the product, with the next step of each', async () => {
  const { cp } = teams(); path(); const live = product(), draft = product({ status: 'DRAFT', approved: false }), failing = product(), sent = product({ status: 'DRAFT', approved: false, reviewState: 'PENDING' });
  db('testCase').find(c => c.targetId === failing.topic.id).lastStatus = 'FAIL';
  db('topic').push({ id: 'new', projectId: 'p1', name: 'New', product: null, shape: 'steps', stages: [], settings: {}, deletedAt: null, createdAt: new Date(), updatedAt: new Date() });
  const rows = await journeys('p1', cp); const of = (id: string) => rows.find(r => r.topicId === id)!;
  for (const x of [live, draft, failing, sent]) assert.equal(of(x.topic.id).state.label, (await journey(x.topic.id, cp)).state.label);
  assert.deepEqual([live.topic.id, draft.topic.id, failing.topic.id, sent.topic.id, 'new'].map(id => of(id).next && [of(id).next!.label, of(id).next!.step]),
    [null, ['Send for approval', 'approval'], ['Fix 1 failing case', 'cases'], ['Waits for approval', 'approval'], ['Add rules', 'rules']]);
  const r1 = release(live.rule); env('DEV', r1.id);
  assert.deepEqual((await journeys('p1', cp)).find(r => r.topicId === live.topic.id)!.next, { label: 'Promote to PROD', step: 'golive' });
  db('project').find(p => p.id === 'p1').visibility = 'PRIVATE'; await assert.rejects(journeys('p1', person('out')), (e: any) => (e.statusCode ?? e.status) === 404);
});

test('a condition on a group that is in none of the lists is missing in the rules', async () => {
  const { topic, rule } = product(); const d = { inputs: [{ id: 'i', name: 'customer.age' }], outputs: [{ id: 'o', name: 'eligible' }], rules: [{ id: 'l', inputs: ['GROUP: East'], outputs: ['yes'] }] };
  db('rule').find(r => r.id === rule.id).definition = d; const j = await journey(topic.id, person('cp'));
  assert.deepEqual(j.steps.rules.missing, ['"Age" uses the group "East", which is in none of the lists']); assert.equal(j.steps.rules.done, false);
});

test('the server answers the list of products', async () => {
  const { topic } = product(); const l = (routes as any).stack.find((x: any) => x.route?.path === '/journeys'); assert.ok(l);
  const body: any = await new Promise((ok, no) => l.route.stack.at(-1).handle({ query: { project_id: 'p1' }, user: person('cp') }, { json: ok }, no)); assert.deepEqual(body.data.map((r: any) => r.topicId), [topic.id]);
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

test('the checks of a stage and its approval are two things; the last stage of an older path asks for every check where Approval was ticked', async () => {
  const { ops } = teams(); path(); const { topic } = product(); const set = (s: any) => { db('workspace').find(w => w.id === 'ws1').settings.promotionPath = [{ name: 'DEV', approval: true }, { name: 'UAT', approval: true, gate: 'tests' }, { name: 'PROD', ...s }]; };
  set({ gate: 'all' }); assert.deepEqual((await journey(topic.id, ops)).environments.map(e => [e.approval, e.checks]), [[true, false], [true, false], [false, true]]);
  set({ approval: true }); assert.equal((await journey(topic.id, ops)).environments[2].checks, true); set({ gateTests: true }); assert.equal((await journey(topic.id, ops)).environments[2].checks, false); set({ gateTests: false }); assert.equal((await journey(topic.id, ops)).environments[2].checks, false);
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

test('my work: how long an approval waits for a release and who gave it, with the project on every row', async () => {
  const { cp, ops } = teams(); const { topic, rule } = product(); const at = new Date('2026-04-01T08:00:00Z'); Object.assign(db('ruleVersion').find(v => v.ruleId === rule.id), { createdAt: at });
  const later = { ...structuredClone(rule), id: 'later', slug: 'later', name: 'Later' }; db('rule').push(later); db('ruleVersion').push({ id: 'rv-later', ruleId: 'later', version: 1, status: 'PUBLISHED', definition: def, createdAt: new Date('2026-05-01T08:00:00Z') }); topic.stages[0].items.push('later');
  const rq = (id: string, targetId: string, reviewedBy: string) => db('reviewRequest').push({ id, projectId: 'p1', title: 'Age', targetType: 'rule', targetId, status: 'APPROVED', submittedBy: 'cp@x', reviewedBy, createdAt: at, decidedAt: at }); rq('q1', rule.id, 'pa@x'); rq('q2', 'later', 'other@x');
  const [r] = (await home(ops)).toRelease; assert.deepEqual([r.count, r.since, r.by, 'oldest' in r], [2, at, 'pa@x', false]);
  db('dataRequest').push({ id: 'd', projectId: 'p1', term: 'income', status: 'DONE', requestedBy: 'cp@x', doneAt: new Date(), deletedAt: null, createdAt: new Date() });
  const h = await home(cp); assert.deepEqual([h.myRequests[0].project, h.dataReady[0].project], ['Cards', 'Cards']);
});

test('my work shows every product with open work, not only those changed last', async () => {
  const { cp } = teams(); const old = new Date('2020-01-01');
  const failing = product(), draft = product({ status: 'DRAFT' }), sent = product(), itself = product(), quiet = product(), away = product();
  for (const x of [failing, draft, sent, itself, quiet, away]) x.topic.updatedAt = old; for (let i = 0; i < 12; i++) product();
  db('testCase').find(c => c.targetId === failing.topic.id).lastStatus = 'FAIL'; sent.rule.reviewState = 'PENDING';
  db('reviewRequest').push({ id: 'own', projectId: 'p1', title: 'Gold', targetType: 'topic', targetId: itself.topic.id, status: 'PENDING', submittedBy: 'cp@x', createdAt: new Date() });
  // an archived rule is no work
  db('rule').push({ ...structuredClone(away.rule), id: 'gone', slug: 'gone', status: 'ARCHIVED' });
  const h = await home(cp); const of = (x: any) => h.topics.find((t: any) => t.id === x.topic.id) as any;
  assert.equal(h.topics.length, 16); assert.deepEqual([of(failing).tests.fail, of(draft).state, of(sent).state, of(itself).state, of(quiet), of(away)], [1, 'draft', 'review', 'review', undefined, undefined]);
});

test('a failing case of a scorecard kept as a library calculation goes to Models', async () => {
  const { cp, risk } = teams(); db('rule').push({ id: 'pd', projectId: 'p1', topicId: null, name: 'PD', slug: 'pd', type: 'FORMULA', library: true, outputSchema: { 'x-contract': { code: 'PD' } }, status: 'PUBLISHED', version: 1, definition: {}, tags: [], updatedAt: new Date() });
  db('testCase').push({ id: 'c', projectId: 'p1', targetType: 'rule', targetId: 'pd', name: 'c', lastStatus: 'FAIL', deletedAt: null, updatedAt: new Date() });
  assert.deepEqual([(await home(risk)).failingTests.length, (await home(cp)).failingTests.length], [1, 0]);
});
