// npx tsx --test src/lib/team-members.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { teamsOf, withMember } from './team-members';

const teams = [{ id: 'a', name: 'A', members: ['u1', 'u2'], rights: { products: ['view'] } }, { id: 'b', name: 'B', members: [], ssoGroups: ['g'] }, { id: 'c', name: 'C' }];
test('a person moves between teams and nothing else in a team changes', () => {
  const next = withMember(teams, 'u1', ['b', 'c'])!;
  assert.deepEqual(next, [{ ...teams[0], members: ['u2'] }, { ...teams[1], members: ['u1'] }, { ...teams[2], members: ['u1'] }]);
  assert.deepEqual(teamsOf(next, 'u1').map(t => t.id), ['b', 'c']); assert.deepEqual(teams[0].members, ['u1', 'u2']);
});
test('nothing is saved when the person is in these teams already', () => {
  assert.equal(withMember(teams, 'u1', ['a']), null); assert.equal(withMember(teams, 'new', []), null);
});
