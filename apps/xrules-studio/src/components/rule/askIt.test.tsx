// npx tsx --test src/components/rule/askIt.test.tsx
// A name that is no data yet can be asked for where it is typed: in a condition of a tree and in an attribute of a scorecard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ReadOnly } from './ReadOnly';
import { TreeDesigner } from './TreeDesigner';
import { ScorecardDesigner } from './ScorecardDesigner';

const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
Object.assign(globalThis, { React, window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, IS_REACT_ACT_ENVIRONMENT: true });
const page = (what: React.ReactNode, { read = true, off = false, topic }: Opts = {}) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, enabled: false } } }); qc.setQueryData(['rule', 'r1'], { id: 'r1', projectId: 'p1', topicId: 't1', inputSchema: { type: 'object', properties: { tenor: { type: 'number' } } } });
  if (topic) qc.setQueryData(['topic', 't1'], topic);
  if (read) qc.setQueryData(['vocab', 'p1'], [{ id: 'w1', term: 'Income', path: 'income', type: 'number', values: [] }]);
  return { qc, el: <QueryClientProvider client={qc}><AppRouterContext.Provider value={{ push() {}, replace() {}, prefetch() {} } as any}><PathParamsContext.Provider value={{ projectId: 'p1', ruleId: 'r1' }}><PathnameContext.Provider value="/p"><SearchParamsContext.Provider value={new URLSearchParams()}>
    <ReadOnly when={off} fields={false}>{what}</ReadOnly></SearchParamsContext.Provider></PathnameContext.Provider></PathParamsContext.Provider></AppRouterContext.Provider></QueryClientProvider> };
};
const count = (html: string) => (html.match(/Ask IT for this data/g) || []).length;
type Opts = { read?: boolean; off?: boolean; topic?: any };
const cardAsks = (what: React.ReactNode, o?: Opts) => { const { qc, el } = page(what, o); const html = renderToStaticMarkup(el); qc.clear(); return { n: count(html), html }; };
/** The conditions of a question are drawn once the question is opened. */
const treeAsks = async (what: React.ReactNode, o?: Opts) => {
  const { createRoot } = await import('react-dom/client'); const { qc, el } = page(what, o); const box = document.getElementById('root')!, root = createRoot(box);
  await act(async () => root.render(el)); await act(async () => { (box.querySelector('[data-node] button.text-left') as HTMLElement).click(); });
  assert.ok(box.querySelector('[data-editor]')); const n = count(box.innerHTML); await act(async () => root.unmount()); qc.clear(); return n;
};
const tree = (...fields: string[]) => <TreeDesigner definition={{ root: { type: 'if', conditions: fields.map(field => ({ field, op: '>=', value: 1 })), then: { type: 'then', outputs: { result: 'A' } }, else: { type: 'then', outputs: { result: 'B' } } } }} inputSchema={{ type: 'object', properties: { tenor: { type: 'number' } } }} onChange={() => {}} />;
const card = (...names: string[]) => <ScorecardDesigner definition={{ attributes: names.map(name => ({ name, bands: [{ when: '>= 1', points: 5 }] })), thresholds: [{ score: 0, decision: 'Accept' }] }} onChange={() => {}} />;

for (const [name, asks] of [['tree', (f: string[], o?: Opts) => treeAsks(tree(...f), o)], ['scorecard', async (f: string[], o?: Opts) => cardAsks(card(...f), o).n]] as const) test(`${name}: only a name that is not known is asked for`, async () => {
  assert.equal(await asks(['income']), 0); assert.equal(await asks(['tenor']), 0); assert.equal(await asks(['']), 0);
  assert.equal(await asks(['income', 'bureau score']), 1);
  assert.equal(await asks(['bureau score'], { read: false }), 0);       // the list of data is not read yet
  assert.equal(await asks(['bureau score'], { off: true }), 0);
});
test('what another rule of the product works out is not asked for, whatever kind of rule it is', async () => {
  const rules = [{ id: 'a', type: 'DECISION_TREE', definition: { root: { type: 'if', conditions: [], then: { type: 'then', outputs: { segment: 'A' } }, else: { type: 'then', outputs: { tier: 1 } } } } }, { id: 'b', type: 'SCORECARD', definition: { attributes: [] } }, { id: 'c', type: 'FORMULA', definition: { lines: [{ name: 'dti' }] } },
    { id: 'd', type: 'DECISION_TABLE', definition: { outputs: [{ name: 'offer' }] } }, { id: 'e', type: 'LOOKUP', definition: { primaryKey: 'code', columns: [{ name: 'code' }, { name: 'margin' }] } }, { id: 'old', type: 'FORMULA', status: 'archived', definition: { lines: [{ name: 'gone' }] } }, { id: 'r1', type: 'DECISION_TREE', definition: { root: { type: 'then', outputs: { mine: 1 } } } }];
  const o = { topic: { id: 't1', stages: [], decisions: rules } }; const names = ['segment', 'tier', 'score', 'dti', 'offer.limit', 'margin', 'reasons so far'];
  assert.equal(await treeAsks(tree(...names), o), 0); assert.equal(cardAsks(card(...names), o).n, 0);
  assert.equal(await treeAsks(tree('gone', 'mine', 'segments'), o), 3); assert.equal(cardAsks(card('gone', 'mine', 'segments'), o).n, 3);
});
test('a new attribute has a stand-in name, which is not asked for; a band gives an outcome', () => {
  const x = cardAsks(card('attr1')); assert.equal(x.n, 0); assert.match(x.html, />Outcome</); assert.doesNotMatch(x.html, />Decision</);
});
