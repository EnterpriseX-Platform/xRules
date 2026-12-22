// npx tsx --test src/lib/release-moves.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askedMove, byKind, firstPath, firstWithout, frozen, gateOf, gateToSend, moveAddress, openMove, promoteChecks, runsHere, stageRows, whyOff, type Env, type Rel, type Stage } from './release-moves';

const rel = (id: string, day: number, o: object = {}): Rel => ({ id, name: id.toUpperCase(), status: 'published', createdAt: `2026-12-0${day}T00:00:00Z`, manifest: { full: true }, ...o });
const r1 = rel('r1', 1), r2 = rel('r2', 2), r3 = rel('r3', 3); const releases = [r3, r2, r1];
const stages: Stage[] = [{ name: 'QA' }, { name: 'UAT', gate: 'all', freeze: '2026-12-24, 2026-12-31' }, { name: 'PROD', gateTests: false }];
const env = (name: string, releaseId: string | null): Env => ({ id: `e-${name}`, name, slug: name.toLowerCase(), releaseId });
const envs = [env('PROD', 'r1'), env('Sandbox', 'r2'), env('QA', 'r3'), env('UAT', 'r2')];
const at = (o: Record<string, string>) => (k: string) => o[k] || '';
const rows = stageRows(stages, envs, releases, 'UAT', '2026-12-10');

test('stages in path order, then environments off the path, each with its next move', () => {
  assert.deepEqual(rows.map(r => [r.name, r.release?.id, r.next?.id, r.state]), [['QA', 'r3', undefined, 'current'], ['UAT', 'r2', 'r3', 'behind'], ['PROD', 'r1', 'r2', 'behind'], ['Sandbox', 'r2', undefined, 'off']]);
  assert.deepEqual(rows.filter(r => r.here).map(r => r.name), ['UAT']); assert.equal(rows[1].back?.id, 'r1'); assert.equal(rows[2].back, undefined);
});
test('an empty stage takes the release of the stage before it; the first takes the newest not revoked', () => {
  const x = stageRows(stages, [env('QA', 'r2')], [rel('r3', 3, { status: 'revoked' }), r2, r1], 'QA', '2026-12-10');
  assert.deepEqual(x.map(r => [r.state, r.next?.id]), [['current', undefined], ['empty', 'r2'], ['empty', undefined]]);
});
test('the server environment is matched by name, and PROD is PRODUCTION', () => {
  assert.equal(runsHere(env('PROD', null), 'PRODUCTION'), true); assert.equal(runsHere(env('QA', null), 'UAT'), false); assert.equal(runsHere(env('QA', null), ''), false); assert.equal(runsHere(undefined, 'QA'), false);
});
test('freeze dates', () => { assert.equal(frozen(stages[1], '2026-12-24'), true); assert.equal(frozen(stages[1], '2026-12-25'), false); assert.equal(frozen(stages[0], '2026-12-24'), false); });
test('the open move: the first possible one, a frozen stage last, the one in the address, or none', () => {
  assert.deepEqual(openMove(at({}), rows, releases), { kind: 'promote', to: 'UAT', release: r3 });
  assert.deepEqual(openMove(at({}), stageRows(stages, envs, releases, '', '2026-12-24'), releases), { kind: 'promote', to: 'PROD', release: r2 });
  assert.deepEqual(openMove(at({ to: 'prod', release: 'r3' }), rows, releases), { kind: 'promote', to: 'PROD', release: r3 });
  assert.deepEqual(openMove(at({ to: 'QA' }), rows, releases), { kind: 'promote', to: 'QA', release: r3 });
  assert.deepEqual(openMove(at({ env: 'e-Sandbox', release: 'r1' }), rows, releases), { kind: 'pin', env: envs[1], release: r1 });
  assert.deepEqual(openMove(at({ changes: 'r2' }), rows, releases), { kind: 'changes', release: r2 });
  assert.equal(openMove(at({ move: 'none' }), rows, releases), null); assert.equal(openMove(at({}), [], []), null);
  assert.equal(moveAddress({ to: 'UAT' }).to, 'UAT'); assert.equal(moveAddress({ to: 'UAT' }).changes, null); assert.equal(firstWithout(rows, 'r3'), 'UAT');
});
const uat = (q: object = {}) => promoteChecks({ release: r3, row: rows[1], rows, products: {}, day: '2026-12-10', ...q });
test('a release that is live in the stage before, with every product ready, can move', () => {
  const ok = uat({ products: { Gold: { lastRun: {}, ready: true, stale: false } } });
  assert.deepEqual(ok.map(c => [c.key, c.state]), [['previous', 'ok'], ['freeze', 'ok'], ['gate:Gold', 'ok'], ['tests', 'later']]); assert.equal(whyOff(ok), '');
});
test('each thing the server refuses turns Promote off and says why', () => {
  assert.match(whyOff(promoteChecks({ release: r3, row: rows[2], rows, products: {} })), /R3 is not live in UAT yet/);
  assert.match(whyOff(uat({ day: '2026-12-24' })), /frozen today/);
  assert.equal(whyOff(uat({ products: { Gold: { lastRun: {}, ready: false, blockingFailed: 3, results: [{ team: 'Risk', ok: false, blocking: true }, { team: 'Risk', ok: false, blocking: true }, { team: 'Ops', ok: false, blocking: true }, { team: 'Audit', ok: false, blocking: false }] } } })), 'Gold fails 3 go-live checks (Risk 2, Ops 1)');
  assert.match(whyOff(uat({ products: { Gold: { ready: false } } })), /Gold is not checked yet/); assert.match(whyOff(uat({ products: { Gold: { lastRun: {}, ready: true, stale: true } } })), /changed since/);
  assert.match(whyOff(uat({ tests: { ok: true, total: 3, passed: 2 } })), /1 of 3 test cases fail/); assert.match(whyOff(uat({ release: r2 })), /R2 already runs in UAT, and 1 more/);
  assert.match(whyOff(promoteChecks({ release: { ...r3, status: 'revoked' }, row: rows[0], rows })), /revoked/);
});
test('Promote stays off while the checks are read; checks that cannot be read are left to the server', () => {
  assert.equal(whyOff(uat({ products: undefined })), 'Reading the checks'); assert.equal(whyOff(uat({ products: { Gold: undefined } })), 'Reading the checks'); assert.equal(whyOff(uat({ products: { Gold: null } })), '');
  assert.ok(!promoteChecks({ release: r2, row: rows[2], rows, products: {} }).some(c => c.key === 'tests'));
});
test('what a stage checks, and that Approval is asked beside it', () => {
  assert.deepEqual([{ name: 'A', gate: 'none' }, { name: 'B', gate: 'tests', approval: true }, { name: 'C', approval: true }, { name: 'D' }, { name: 'E', gateTests: false }].map(s => gateOf(s as Stage)), ['none', 'tests', 'tests', 'tests', 'none']);
  const at1 = (stage: Stage) => promoteChecks({ release: r3, row: { ...rows[0], stage, env: undefined }, rows: [], products: { Gold: { ready: false } } }).map(c => c.key);
  assert.deepEqual(at1({ name: 'QA', gate: 'tests', approval: true }), ['tests', 'approval']); assert.deepEqual(at1({ name: 'QA', gate: 'none' }), []); assert.deepEqual(at1({ name: 'QA', gate: 'all' }), ['gate:Gold', 'tests']);
  const r = { targetType: 'release_promote', targetId: r3.id, status: 'PENDING', snapshot: { stage: 'Uat' } }; assert.equal(askedMove([r], r3.id, 'UAT'), r); assert.equal(askedMove([r], r3.id, 'PROD'), undefined); assert.equal(askedMove([{ ...r, status: 'APPROVED' }], r3.id, 'UAT'), undefined);
});
test('a new path has the stages of the project: test cases first, everything at the last', () => {
  assert.deepEqual(firstPath(envs.slice(0, 2)), [{ name: 'PROD', gate: 'tests' }, { name: 'Sandbox', gate: 'all' }]); assert.deepEqual(firstPath([]).map(s => s.gate), ['tests', 'tests', 'all']);
  assert.deepEqual(gateToSend({ name: 'X', gate: 'all', promoters: 'Ops' }), { name: 'X', gate: 'all', promoters: 'Ops', gateTests: true }); assert.deepEqual(gateToSend({ name: 'X', gate: 'none', approval: true }), { name: 'X', gate: 'none', gateTests: false, approval: true });
  assert.deepEqual(gateToSend({ name: 'X', approval: true, gateTests: false }), { name: 'X', gate: 'none', gateTests: false, approval: true });
});
test('changes by kind', () => assert.deepEqual(byKind([{ kind: 'rules', key: 'a', change: 'added' }, { kind: 'flows', key: 'b', change: 'changed' }, { kind: 'rules', key: 'c', change: 'removed' }]).map(g => [g.kind, g.items.length]), [['rules', 2], ['flows', 1]]));
test('today is the day on the clock of the person, also just after midnight', async () => {
  const { today } = await import('./release-moves'); assert.equal(today(new Date(2026, 0, 5, 0, 30)), '2026-01-05'); assert.equal(today(new Date(2026, 11, 31, 23, 30)), '2026-12-31');
});
