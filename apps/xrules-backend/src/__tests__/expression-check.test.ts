// npx tsx --test src/__tests__/expression-check.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evalExpression, holds, noLongerRead } from '../services/sandbox.service.js';
import { inGraph } from '../services/expression-check.js';
import { runFlow } from '../services/flow-runtime.service.js';

test('a condition that cannot be worked out is no; one that only stopped being allowed is an error', () => {
  assert.equal(holds('age > 20', { age: 30 }), true); assert.equal(holds('a.b.c > 1', {}), false); assert.equal(holds('missing > 1', {}), false); assert.equal(holds('a >', {}), false); assert.equal(holds('process.env', {}), false);
  for (const x of ['[...new Set(xs)].length > 1', 'xs.reduce((m, i) => { return m + i }, 0) > 1', 'Array(3).length > 1', 'xs.push(1) > 1', '(a => { return a })(1)']) assert.throws(() => holds(x, { xs: [1, 2] }), /is not allowed any more/, x);
  assert.equal(evalExpression("encodeURIComponent('a b')", {}), 'a%20b');
});
test('what is saved in a flow is found: conditions, derived fields and keys, not plain texts', () => {
  const g = { nodes: [{ id: 'a', data: { label: 'If new Set', branches: [{ condition: 'new Set(xs).size > 1' }, { condition: 'age > 20' }], fields: { total: '(() => { return 1 })()' }, key: ['id'] } }] };
  assert.deepEqual(inGraph(g).map(x => x.field), ['nodes.0.data.branches.0.condition', 'nodes.0.data.branches.1.condition', 'nodes.0.data.fields.total', 'nodes.0.data.key.0']);
  assert.deepEqual(inGraph(g).map(x => !!noLongerRead(x.text)), [true, false, true, false]); assert.equal(noLongerRead('Customer name'), null);
});
test('a flow stops with the text of the condition instead of taking the other branch', async () => {
  const flow = (condition: string) => ({ nodes: [{ id: 's', type: 'apiInput', data: {} }, { id: 'f', type: 'filterlist', data: { from: 'input.body.xs', where: condition } }, { id: 'o', type: 'output', data: {} }], edges: [{ id: '1', source: 's', target: 'f' }, { id: '2', source: 'f', target: 'o' }] });
  await assert.rejects(runFlow(flow('new Set([item]).size > 0') as any, { body: { xs: [1, 2] } }, async () => ({})), /is not allowed any more/);
});
