// npx tsx --test src/__tests__/dataset-own.test.ts
// Data is read by name across the organization, and written only in the project the writer works in.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, reset } from './fakes.js';
import { ensureDataset, findDataset } from '../data/datasets-runtime.js';
import { runDataFlow } from '../data/dataflow.service.js';

beforeEach(() => { reset(); db('dataset').push({ id: 'd1', projectId: 'p1', slug: 'rates', name: 'rates', keyFields: ['k'], piiFields: [], activeSnapshotId: 's1', rowCount: 3 }); });
const flow = (dataset: string) => db('flow').push({ id: 'f', projectId: 'p2', slug: 'load', kind: 'DATA', version: 1, graph: { nodes: [{ id: 'a', type: 'trigger', data: {} }, { id: 'b', type: 'write', data: { dataset, keyFields: ['k'] } }], edges: [{ source: 'a', target: 'b' }] } });

test('a name another project uses: read from there, written at home', async () => {
  assert.equal((await findDataset('p2', 'rates')).id, 'd1');
  const own = await ensureDataset('p2', 'rates', ['k']);
  assert.notEqual(own.id, 'd1'); assert.equal(own.projectId, 'p2');
  assert.equal((await ensureDataset('p2', 'p2/rates', ['k'])).id, own.id);
});
test('a data flow leaves the data set of another project alone, and its job ends as failed when it names one', async () => {
  flow('p1/rates'); const r: any = await runDataFlow('f');
  assert.equal(r.ok, false); assert.match(r.error, /another project/);
  assert.equal(db('job')[0].state, 'ERROR'); assert.equal(db('dataset')[0].activeSnapshotId, 's1'); assert.equal(db('dataset').length, 1);
});
