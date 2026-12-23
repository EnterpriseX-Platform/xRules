// npx tsx --test src/components/links/hidden.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FlowRelations, RuleRelations } from '../pipeline/Relations';
import { StepLinks } from '../test/SetBy';
import { LinksBar } from './Links';

(globalThis as any).React = React;
const show = (el: React.ReactElement, seed: [any[], any][] = []) => { const qc = new QueryClient(); for (const [k, v] of seed) qc.setQueryData(k, v); const html = renderToStaticMarkup(<QueryClientProvider client={qc}>{el}</QueryClientProvider>); qc.clear(); return html; };

test('used only by what the team may not view is not "not used"', () => {
  assert.match(show(<RuleRelations ruleId="r1" />, [[['used-by', 'rule', 'r1'], { flows: [], operations: [], hidden: 2 }]]), /2 you cannot view/);
  assert.match(show(<FlowRelations flowId="f1" />, [[['uses', 'f1'], { items: [], missing: [] }], [['used-by', 'flow', 'f1'], { flows: [{ id: 'f2', name: 'Loan', projectId: 'p1' }], operations: [], hidden: 1 }]]), /Loan.*and 1 more you cannot view/);
  assert.match(show(<LinksBar kind="rule" id="r1" name="Age" />, [[['links', 'decision', 'r1'], { uses: [], usedBy: [], usedByHidden: 3, checks: { total: 0, pass: 0, fail: 0 } }]]), /Used by <b[^>]*>3</);
});
test('what set a value is named without a link when the rule is not theirs to view', () => {
  const step = { id: 's1', name: 'Income score', output: { score: 1 } };
  const at = (canView: boolean) => show(<StepLinks steps={[step]} path="score" projectId="p1" decisions={[{ id: 's1', kind: 'rule', type: 'SCORECARD', definition: null, canView }]} />);
  assert.match(at(false), /Income score/); assert.doesNotMatch(at(false), /href/); assert.match(at(true), /href="\/p\/p1\/rules\/s1/);
});
