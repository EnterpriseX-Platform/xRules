// npx tsx --test src/components/topic/TopicRipple.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TopicRipple } from './TopicRipple';

(globalThis as any).React = React;
// "Before you submit" was folded once, for another product
(globalThis as any).localStorage = { getItem: (k: string) => (k === 'xrules:panel:submit' ? 'closed' : null), setItem() {}, removeItem() {} };

test('why a product cannot be submitted stands beside the button, also with the panel folded', () => {
  const qc = new QueryClient();
  const topic = { id: 't1', name: 'Loan', product: 'Loan', updatedAt: '1', decisions: [], approval: { changed: true, changes: ['Steps changed'] } };
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } });
  qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['topic-ready', 't1', '1,,Steps changed'], { canSubmit: false, blocks: ['2 of 5 cases fail'], tests: { total: 5, pass: 3 } });
  const html = renderToStaticMarkup(<QueryClientProvider client={qc}><TopicRipple projectId="p1" topic={topic} /></QueryClientProvider>); qc.clear();
  assert.match(html, /Show Before you submit/); assert.match(html, /aria-describedby="ap-blocks"/);
  assert.match(html, /id="ap-blocks"[^>]*>Cannot be submitted yet: 2 of 5 cases fail</);
});
test('a changed rule that is not theirs to view is named, its lines are not shown as none', () => {
  const qc = new QueryClient();
  const d = { id: 's1', kind: 'rule', name: 'Income score', type: 'SCORECARD', status: 'draft', definition: null, canView: false, updatedAt: '1' };
  const topic = { id: 't1', name: 'Loan', product: 'Loan', updatedAt: '1', decisions: [d], approval: { changed: false, changes: [] } };
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['ripple', 't1', 's11'], { s1: { uses: [], usedBy: [], usedByHidden: 2 } });
  const html = renderToStaticMarkup(<QueryClientProvider client={qc}><TopicRipple projectId="p1" topic={topic} /></QueryClientProvider>); qc.clear();
  assert.match(html, /your team cannot view the lines: Income score/); assert.doesNotMatch(html, /aria-busy/); assert.match(html, /What it reaches \(2\)/);
});
test('who sends a product is told before that its cases will write or send once more', () => {
  const qc = new QueryClient(); const topic = { id: 't1', name: 'Loan', product: 'Loan', updatedAt: '1', decisions: [], approval: { changed: true, changes: ['Steps changed'] } };
  qc.setQueryData(['tenant'], { role: 'MEMBER', perms: { admin: false, integrate: false, write: true, approve: false } }); qc.setQueryData(['project', 'p1'], { id: 'p1', myRole: 'EDITOR' });
  qc.setQueryData(['topic-ready', 't1', '1,,Steps changed'], { canSubmit: true, blocks: [], tests: { total: 5, pass: 5 }, again: { cases: 5, without: 'without the draft of "Limits", which is no part of this request' } });
  const html = renderToStaticMarkup(<QueryClientProvider client={qc}><TopicRipple projectId="p1" topic={topic} /></QueryClientProvider>); qc.clear();
  assert.match(html, /Submitting runs 5 test cases once more without the draft of &quot;Limits&quot;, which is no part of this request: they write to or call another system/);
});
