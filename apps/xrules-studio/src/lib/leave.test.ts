// npx tsx --test src/lib/leave.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leave, leavesTo, setGuard } from './leave';

const here = 'https://studio.test/acme/settings/teams?tab=members'; const plain = { button: 0, meta: false, ctrl: false, shift: false, alt: false };
test('only a plain press that takes this tab to another page leaves', () => {
  assert.equal(leavesTo({ href: '/acme/settings/members?person=u1' }, plain, here), '/acme/settings/members?person=u1');
  assert.equal(leavesTo({ href: '/acme/settings/teams?tab=rights' }, plain, here), null);              // a tab of the same page
  assert.equal(leavesTo({ href: '/acme/my-work' }, { ...plain, meta: true }, here), null); assert.equal(leavesTo({ href: '/acme/my-work', target: '_blank' }, plain, here), null);
  assert.equal(leavesTo({ href: 'https://other.test/x' }, plain, here), null); assert.equal(leavesTo({ href: '/acme/x.csv', download: true }, plain, here), null);
});
test('a menu goes at once, or asks while a page has something not saved', () => {
  const did: string[] = []; const off = setGuard(go => { did.push('asked'); go(); });
  leave(() => did.push('went')); off(); leave(() => did.push('went'));
  assert.deepEqual(did, ['asked', 'went', 'went']);
});
