// npx tsx --test src/lib/release-who.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noMoveHere, waitingOn } from './release-who';

const team = (name: string, projects: string[] = []) => ({ id: name, name, products: [], projects });
test('nobody named: everyone who releases', () => { assert.equal(waitingOn('', 'ops@x', { teams: [] }), ''); assert.equal(waitingOn(undefined, undefined, {}), ''); });
test('a named team or address may promote, whatever the case; everybody else waits for them', () => {
  const ops = { teams: [team('Ops / Release')] };
  assert.equal(waitingOn('Head of Release', 'ops@x', ops), 'Head of Release'); assert.equal(waitingOn('Head of Release; lead@x', 'ops@x', ops), 'Head of Release or lead@x');
  assert.equal(waitingOn('OPS / release, lead@x', 'ops@x', ops), ''); assert.equal(waitingOn('Head of Release, OPS@X', 'ops@x', { teams: [] }), '');
  assert.equal(waitingOn('Head of Release', undefined, {}), 'Head of Release');
});
test('a team that works in other projects does not count; a fix session passes', () => {
  const p = { teams: [team('Ops', ['p2'])] };
  assert.equal(waitingOn('Ops', 'a@x', p, 'p1'), 'Ops'); assert.equal(waitingOn('Ops', 'a@x', p, 'p2'), ''); assert.equal(waitingOn('Ops', 'a@x', { ...p, everything: true }, 'p1'), '');
});
test('why there is no button: the right, then the server, then the promoters', () => {
  const q = { mayRelease: true, production: false, stage: 'PROD', waitingOn: '' };
  assert.equal(noMoveHere(q), ''); assert.match(noMoveHere({ ...q, waitingOn: 'Head of Release' }), /^Waiting on Head of Release/);
  assert.match(noMoveHere({ ...q, production: true, waitingOn: 'x' }), /^Production is read-only/); assert.match(noMoveHere({ ...q, production: true, mayRelease: false }), /may not promote/);
});
