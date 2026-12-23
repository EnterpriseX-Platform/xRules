// npx tsx --test src/components/topic/RuleList.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RuleList, RuleReads } from './RuleList';

(globalThis as any).React = React;
const line = { id: 'r1', kind: 'rule', name: 'Minimum income', type: 'DECISION_TABLE', status: 'draft', definition: { inputs: [], outputs: [], rules: [] }, canView: true };
const card = { id: 's1', kind: 'rule', name: 'Income score', type: 'SCORECARD', status: 'draft', definition: null, canView: false };
const none = () => {};

test('a rule of the product the team may not view keeps its place, without a link and without "0 lines"', () => {
  const st = { stages: [], save: { isPending: false } } as any;
  const html = renderToStaticMarkup(<RuleList projectId="p1" topic={{ id: 't1', decisions: [line, card] }} groups={[{ title: '1', boxes: [{ n: 1, d: line, group: '' }, { n: 2, d: card, group: '' }] }]} cases={[]} label={p => p} q="" failing={false} canWrite st={st}
    onFocus={none} onShow={none} onAdd={none} onAll={none} onFailingCases={none} />);
  assert.match(html, /href="\/p\/p1\/rules\/r1"/); assert.doesNotMatch(html, /\/rules\/s1/); assert.match(html, /Income score/); assert.match(html, /You cannot view it/);
});
test('beside the list it says why there is nothing to open', () => {
  const links = { reads: [], readBy: [], loaded: true };
  const html = renderToStaticMarkup(<RuleReads projectId="p1" d={card} links={links} label={p => p} onShow={none} />);
  assert.match(html, /Your team cannot view this scorecard/); assert.doesNotMatch(html, /Nothing|No other rule|href=/);
  assert.match(renderToStaticMarkup(<RuleReads projectId="p1" d={line} links={links} label={p => p} onShow={none} />), /Open decision table/);
});
