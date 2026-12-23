// npx tsx --test src/components/topic/GoLive.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GoLiveNext, GoLiveStep } from './GoLive';
import { ProductState, finishedTabs } from './ProductBar';
import { allCases, type Journey } from './TopicJourney';

(globalThis as any).React = React;
const step = (done: boolean) => ({ done, missing: [], waitingOn: 'you' });
const j = (o: any): Journey => ({ steps: { golive: step(o.key === 'live') } as any, state: { key: 'live', label: 'Live', live: true, environment: null, liveIn: null, waitingOn: null, ...o.state, ...(o.key && { key: o.key }) },
  notReleased: [{ id: 'r', kind: 'rule', name: 'Age', version: 2 }], release: null, environments: [{ name: 'PROD', approval: false, release: null, since: null, holds: false, current: false }], promotionPath: true,
  next: { kind: 'release', label: 'New release', href: '/p/p1/releases', allowed: true, waitingOn: 'you' }, may: { edit: true, submit: true, release: true }, approvers: 'an approver', ...o.more });
const text = (el: React.ReactElement) => renderToStaticMarkup(el).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('with no release live the Go live tab says that each approval reaches callers at once', () => {
  const s = text(<GoLiveStep projectId="p1" topic={{}} onPick={() => {}} journey={j({ key: 'live', more: { served: { by: 'approval', release: null, environment: 'PROD' } } })} />);
  assert.match(s, /Callers get each approval at once\. Make a release to choose the moment\./); assert.doesNotMatch(s, /not in a release/); assert.match(s, /PROD None — Each approval at once/);
});
test('a change that waits comes before a release: Next names it', () => {
  const x = j({ key: 'live', more: { served: { by: 'approval', release: null, environment: null } } }); (x.steps as any).approval = { done: false, missing: ['Approved line is not sent for approval'], waitingOn: 'you' };
  const s = text(<GoLiveStep projectId="p1" topic={{}} onPick={() => {}} journey={x} />);
  assert.match(s, /Next Approved line is not sent for approval\. Open Approval/); assert.doesNotMatch(s, /Nothing: this product is live/);
});
test('with a release live it says which one answers callers and what is not in it', () => {
  const s = text(<GoLiveStep projectId="p1" topic={{}} onPick={() => {}} journey={j({ key: 'approved', more: { served: { by: 'release', release: { id: 'x', name: 'R1' }, environment: 'PROD' } } })} />);
  assert.match(s, /Callers in PROD get release R1, made before the last approval/); assert.match(s, /Age None Version 2 Approved, not in a release/);
});
test('the versions say which one answers; what callers do not get yet comes first', () => {
  const s = text(<GoLiveStep projectId="p1" topic={{}} onPick={() => {}} journey={j({ key: 'approved', more: { served: { by: 'release', release: { id: 'x', name: 'R1' }, environment: 'PROD' },
    items: [{ id: 'q', kind: 'rule', name: 'Income', approved: 4, live: 4 }, { id: 'r', kind: 'rule', name: 'Age', approved: 2, live: 1 }] } })} />);
  assert.match(s, /Versions in PROD .*Age Version 1 Version 2 Approved, not in a release Income Version 4 Version 4 Live/);
});
test('the one button is the next step, and there is none when it is somebody else\u2019s turn', () => {
  const next = (x: Journey) => text(<GoLiveNext journey={x} onPick={() => {}} />).trim();
  assert.equal(next(j({ key: 'approved' })), 'Create release');
  assert.equal(next(j({ key: 'approved', more: { next: { kind: 'release', label: 'New release', href: '/x', allowed: false, waitingOn: 'Release team' } } })), '');
});
test('beside the name: the stage, whose turn it is; the tabs behind it are finished', () => {
  const html = renderToStaticMarkup(<ProductState journey={j({ key: 'review', state: { label: 'In review', live: false, waitingOn: 'Policy Approver' } })} />);
  assert.match(html, /In review/); assert.match(html, /Waiting on <b[^>]*>Policy Approver/);
  assert.match(renderToStaticMarkup(<ProductState journey={j({ key: 'draft', state: { waitingOn: 'you' } })} />), /Your turn/);
  assert.deepEqual([finishedTabs(j({ key: 'draft' })), finishedTabs(j({ key: 'review' })), finishedTabs(j({ key: 'approved' })), finishedTabs(j({ key: 'live' })), finishedTabs()],
    [[], ['rules', 'cases'], ['rules', 'cases', 'approval'], ['rules', 'cases', 'approval', 'golive'], []]);
});
test('the head counts the cases of the product and of its rules together', () => {
  assert.deepEqual(allCases({ total: 8, run: 8, pass: 8 }, [{ tests: { total: 3, pass: 2, run: 3 } }, {}, { tests: { total: 0, pass: 0 } }]), { total: 11, run: 11, pass: 10 });
});
test('live in the last environment while this server answers for another: both are said', () => {
  const x = j({ key: 'live', state: { label: 'Live in Production', environment: 'Production' }, more: { served: { by: 'release', release: { id: 'x', name: 'R1' }, environment: 'UAT' } } });
  assert.match(text(<ProductState journey={x} />), /Live in Production Release R1, and this server answers for UAT/);
  assert.match(text(<ProductState journey={{ ...x, served: { ...x.served!, environment: 'Production' } }} />), /Live in Production Release R1 in Production/);
});
