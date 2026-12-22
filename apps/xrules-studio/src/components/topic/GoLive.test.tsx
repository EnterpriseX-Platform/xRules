// npx tsx --test src/components/topic/GoLive.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GoLiveStep } from './GoLive';
import { ProductBar } from './ProductBar';
import type { Journey } from './TopicJourney';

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
test('with a release live it says which one answers callers and what is not in it', () => {
  const s = text(<GoLiveStep projectId="p1" topic={{}} onPick={() => {}} journey={j({ key: 'approved', more: { served: { by: 'release', release: { id: 'x', name: 'R1' }, environment: 'PROD' } } })} />);
  assert.match(s, /Callers in PROD get release R1, made before the last approval/); assert.match(s, /Approved, not in a release Age version 2/);
});
test('the bar marks the stage and says whose turn it is', () => {
  const html = renderToStaticMarkup(<ProductBar onPick={() => {}} journey={j({ key: 'review', state: { waitingOn: 'Policy Approver' } })} />);
  assert.match(html, /aria-current="step"[^>]*>Approval</); assert.match(html, /Waiting on <b[^>]*>Policy Approver/);
  assert.match(renderToStaticMarkup(<ProductBar onPick={() => {}} journey={j({ key: 'draft', state: { waitingOn: 'you' } })} />), /Your turn/);
});
