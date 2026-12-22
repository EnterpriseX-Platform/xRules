// npx tsx --test src/components/rule/RuleHistory.test.tsx
import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { changeOf } from '@/components/review/changes';
import { Line } from './RuleHistory';

(globalThis as any).React = React;
const table = (limit: string, out: string) => ({ definition: { hitPolicy: 'FIRST', inputs: [{ name: 'Age' }, { name: 'Income' }], outputs: [{ name: 'Result' }], rules: [{ id: 'r1', inputs: ['>= 20', `>= ${limit}`], outputs: [`"${out}"`] }] } });
const marks = (html: string, tag: string) => Array.from(html.matchAll(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`, 'g'))).map(m => m[1].trim());

test('two versions of a line: only the cells that differ are marked', () => {
  const [row] = changeOf('DECISION_TABLE', table('15000', 'Pass'), table('18000', 'Pass'), (s: string) => s).rows.filter(r => r.kind !== 'same');
  const html = renderToStaticMarkup(<Line r={row} from={1} to={2} />);
  assert.equal(marks(html, 'del').join('|').replace(/[^\d|]/g, ''), '15000'.replace(/,/g, ''));
  assert.equal(marks(html, 'ins').join('|').replace(/[^\d|]/g, ''), '18000');
  assert.doesNotMatch([...marks(html, 'del'), ...marks(html, 'ins')].join(' '), /Age|20|Pass/);
});
