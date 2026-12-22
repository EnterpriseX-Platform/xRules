// npx tsx --test src/lib/work.test.ts
// My work: one row per real item, oldest first, and each row opens the item itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixNews, myRequestsOf, needsOf, openProducts, openWork, waitingOf } from './work';

const at = (d: number) => `2026-12-${String(d).padStart(2, '0')}T08:00:00Z`;
const review = (id: string, targetId: string, d: number) => ({ id, title: `Change ${id}`, targetType: 'rule', targetId, projectId: 'p', project: 'Loans', submittedBy: 'ann@x.test', createdAt: at(d) });

test('three approvals are three rows, each opening its change', () => {
  const rows = needsOf({ toApprove: [review('a', 'r1', 9), review('b', 'r2', 3), review('c', 'r3', 5)] });
  assert.deepEqual(rows.map(r => r.href), ['/approvals?review=b', '/approvals?review=c', '/approvals?review=a']);
  assert.deepEqual([rows[0].type, rows[0].project, rows[0].from, rows[0].since], ['Approve', 'Loans', 'ann@x.test', at(3)]);
  assert.equal(needsOf({ toApprove: [review('a', 'r1', 9)] }, true)[0].type, 'Sign off');
});
test('asking again for the same change is one row, the newer request', () => {
  const h = { toApprove: [review('old', 'r1', 2), review('new', 'r1', 4)] };
  assert.deepEqual(needsOf(h).map(r => r.key), ['anew']); assert.equal(waitingOf(h), 1);
});
test('the bell and the menu count the same approvals; an item of one project counts that project', () => {
  const h = { toApprove: [review('a', 'r1', 2), review('b', 'r1', 4), review('c', 'r2', 5), { ...review('d', 'r3', 6), projectId: 'q' }] };
  assert.equal(waitingOf(h), 3); assert.equal(waitingOf(h, 'p'), 2); assert.equal(waitingOf(h, 'q'), 1); assert.equal(waitingOf(undefined), 0);
});
test('oldest first over all kinds; what has no date comes last in feed order', () => {
  const h = { toApprove: [review('a', 'r1', 9)], failingTests: [{ id: 'c1', count: 1, name: 'Low income', target: 'Gold card', targetType: 'topic', targetId: 't', projectId: 'p', updatedAt: at(4) }],
    toRelease: [{ projectId: 'p', project: 'Loans', count: 1, items: ['A'] }], toPromote: [{ projectId: 'p', releaseId: 'R', release: 'R1', to: 'Uat', from: 'QA', createdAt: at(6) }, { projectId: 'q', releaseId: 'S', release: 'S1', to: 'UAT' }] };
  assert.deepEqual(needsOf(h).map(r => r.key), ['fc1', 'pR', 'aa', 'rp', 'pS']);
});
test('a row opens the failing case, the failing cases, or the release move', () => {
  const c = (count: number, targetType: string) => needsOf({ failingTests: [{ id: 'c1', count, name: 'n', target: 'T', targetType, targetId: 't', projectId: 'p' }] })[0].href;
  assert.equal(c(1, 'topic'), '/p/p/topics/t?step=cases&case=c1&failing=1'); assert.equal(c(3, 'topic'), '/p/p/topics/t?step=cases&failing=1');
  assert.equal(c(1, 'rule'), '/p/p/rules/t/tests?case=c1&failing=1'); assert.equal(c(1, 'decision_flow'), '/p/p/flows/t');
  assert.equal(needsOf({ toPromote: [{ projectId: 'p', releaseId: 'R', release: 'R1', to: 'Uat' }] })[0].href, '/p/p/releases?to=UAT&release=R');
});
test('my requests: sent back first, then waiting, then done; withdrawn ones are not shown', () => {
  const r = (id: string, status: string, d: number) => ({ id, title: id, status, projectId: 'p', createdAt: at(d), decisionNote: status === 'REJECTED' ? 'Limit too high' : null });
  const rows = myRequestsOf({ topics: [{ projectId: 'p', project: 'Loans' }], myRequests: [r('ok', 'APPROVED', 9), r('wait', 'PENDING', 8), r('gone', 'WITHDRAWN', 7), r('back', 'REJECTED', 1)],
    myDataRequests: [{ id: 'd1', term: 'Income', projectId: 'p', createdAt: at(9) }], dataReady: [{ id: 'd2', term: 'Age', projectId: 'p', status: 'DECLINED', answer: 'Not held', doneAt: at(2) }] });
  assert.deepEqual(rows.map(x => x.key), ['dd2', 'mback', 'od1', 'mwait', 'mok']);
  assert.equal(rows[1].note, 'Limit too high'); assert.equal(rows[1].project, 'Loans');
});
test('only products with something open, failing first', () => {
  const t = (id: string, o: object) => ({ id, state: 'live', changes: 0, tests: { total: 2, pass: 2, fail: 0 }, ...o });
  assert.deepEqual(openProducts({ topics: [t('quiet', {}), t('draft', { state: 'draft' }), t('edited', { changes: 2 }), t('red', { tests: { total: 2, pass: 1, fail: 1 } })] }).map(x => x.id), ['red', 'draft', 'edited']);
});
test('an empty feed gives empty lists', () => {
  assert.deepEqual([needsOf(undefined), myRequestsOf(null), openProducts(undefined)], [[], [], []]); assert.equal(openWork('studio', null), '');
});
test('failed API calls count in Monitor, where they are listed, one per rule or flow', () => {
  const h = { dataRequests: [{ id: 'd' }], apiErrors: [{ kind: 'rule', targetId: 'r1' }, { kind: 'rule', targetId: 'r1' }, { kind: 'flow', targetId: 'f1' }] };
  assert.equal(openWork('integration', h), '1 data request'); assert.equal(openWork('monitor', h), '2 APIs with errors'); assert.equal(openWork('monitor', {}), 'No open items');
});
test('a fix session that ended in one of my projects is news with its reason, not work', () => {
  const s = { id: 'S', projectId: 'p', project: 'Loans', reason: 'Wrong limit', by: 'op@x.test', endedAt: at(3), actions: 2 };
  assert.deepEqual(fixNews({ fixSessions: [s] }), [{ id: 'fix:S:p', text: 'op@x.test changed 2 things in Loans in a fix session: Wrong limit', href: '/p/p/audit-trail', at: at(3) }]);
  assert.match(fixNews({ fixSessions: [{ ...s, actions: 1, by: null }] })[0].text, /^1 thing changed in Loans/); assert.deepEqual([needsOf({ fixSessions: [s] }), fixNews(undefined)], [[], []]);
});
test('news of a fix session leads to the audit trail only for a person who may read it', () => {
  const h = { fixSessions: [{ id: 'S', projectId: 'p', project: 'Loans', actions: 1 }, { id: 'S', projectId: 'q', project: 'Cards', actions: 1 }] };
  assert.deepEqual(fixNews(h, id => id === 'p').map(x => x.href), ['/p/p/audit-trail', '/p/q']);
});
