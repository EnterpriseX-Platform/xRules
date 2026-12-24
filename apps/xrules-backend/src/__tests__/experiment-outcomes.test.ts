// npx tsx --test src/__tests__/experiment-outcomes.test.ts
// Bad rate by arm: a data set says who turned bad, matched on the key of each decision; it takes View on that data set.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { db, person, reset, setTeams } from './fakes.js';
import { prisma } from '../config/database.js';
import * as experiments from '../platform/experiments.js';

let asked: { sql: string; args: any[] }[] = [];
Object.defineProperty(prisma, '$queryRawUnsafe', { value: async (sql: string, ...args: any[]) => {
  asked.push({ sql, args });
  if (/ known,/.test(sql)) return [{ arm: 'champion', known: 200, bads: 8 }, { arm: 'challenger', known: 0, bads: 0 }];
  return /date_trunc/.test(sql) ? [] : [{ arm: 'champion', n: 300, approved: 210, avg_line: 50000, errors: 0, avg_ms: 4 }, { arm: 'challenger', n: 100, approved: 80, avg_line: 52000, errors: 0, avg_ms: 4 }];
}, configurable: true });
const at = () => ({ createdAt: new Date(), updatedAt: new Date() });
const from = { dataset: 'history', key: 'application_id', bad: 'bad_flag' };
let ann: any;

beforeEach(() => {
  reset(); asked = []; ann = person('ann');
  db('topic').push({ id: 't1', projectId: 'p1', name: 'Loan', product: 'Loan', settings: null, stages: null, deletedAt: null, ...at() });
  db('experiment').push({ id: 'e1', projectId: 'p1', topicId: 't1', name: 'E', status: 'RUNNING', percent: 25, stickyBy: 'application_id', salt: 's', changes: {}, settings: null, deletedAt: null, ...at() });
  db('dataset').push({ id: 'd1', projectId: 'p1', slug: 'history', name: 'History', activeSnapshotId: 'sn1', rowCount: 3, ...at() }, { id: 'd2', projectId: 'p1', slug: 'small', name: 'Small', activeSnapshotId: null, inline: [{ application_id: 'a', bad_flag: 1 }], rowCount: 1, ...at() },
    { id: 'dx', projectId: 'x1', slug: 'theirs', name: 'Theirs', activeSnapshotId: 'snx', rowCount: 1, ...at() });
});
const refused = (p: Promise<any>, code: number, why: RegExp) => assert.rejects(p, (e: any) => { assert.equal(e.statusCode, code, e.stack); assert.match(e.message, why); return true; });

test('without a data set the results are as they were', async () => {
  const r: any = await experiments.results('e1', ann); assert.equal('outcomes' in r, false); assert.equal(asked.length, 2);
  assert.deepEqual(r.arms.map((a: any) => [a.arm, a.decisions, a.approvalRate]), [['champion', 300, 0.7], ['challenger', 100, 0.8]]);
});
test('bad rate per arm among the people it approved; nobody known yet is no rate, not 0', async () => {
  const r: any = await experiments.results('e1', ann, 'hour', from);
  assert.deepEqual(r.outcomes, [{ arm: 'champion', known: 200, bads: 8, badRate: 0.04 }, { arm: 'challenger', known: 0, bads: 0, badRate: null }]);
  const q = asked.find(x => / known,/.test(x.sql))!; assert.deepEqual(q.args, ['e1', 'Approve', 'sn1', 'application_id', 'bad_flag']); assert.match(q.sql, /FROM dataset_rows WHERE "snapshotId" = \$3/); assert.match(q.sql, /count\(DISTINCT d\.key\)/);
  assert.doesNotMatch(q.sql, /application_id|bad_flag/, 'the names of the columns go as parameters');
});
test('a small data set keeps its rows itself, and is read there', async () => {
  await experiments.results('e1', ann, 'hour', { ...from, dataset: 'd2' });
  const q = asked.find(x => / known,/.test(x.sql))!; assert.equal(q.args[2], 'd2'); assert.match(q.sql, /jsonb_array_elements\(inline\)/);
});
test('refused: no View on the data set, one of another project, a column left out', async () => {
  setTeams([{ id: 'policy', name: 'policy', members: ['ann'], products: [], rights: { products: ['view'], data: [] } } as any]);
  await refused(experiments.results('e1', ann, 'hour', from), 403, /cannot view this data set/); assert.deepEqual(asked, []);
  assert.equal((await experiments.results('e1', ann)).total, 400, 'the results themselves stay open');
  db('workspace').find(w => w.id === 'ws1').settings = {}; asked = [];
  await refused(experiments.results('e1', ann, 'hour', { ...from, dataset: 'theirs' }), 404, /Dataset/);
  await refused(experiments.results('e1', ann, 'hour', { ...from, bad: ' ' }), 400, /bad flag/); assert.deepEqual(asked, []);
});
