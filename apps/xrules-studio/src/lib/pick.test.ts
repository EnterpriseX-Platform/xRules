// npx tsx --test src/lib/pick.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api } from './api';
import { isReleased, isScorecard, moreHidden, namesOf, productsNamed, withDetails } from './pick';
import { flowFields } from '../components/test/FieldsEditor';

test('a picker asks for the names, under the key of the full list', async () => {
  const asked: string[] = []; (api as any).get = async (path: string) => { asked.push(path); return [{ id: 'f1', name: 'Loan', type: 'decision', canView: false }]; };
  const o = namesOf('flow', 'p1'); assert.deepEqual(o.queryKey, ['flows', 'p1', 'names']); assert.equal((await o.queryFn())[0].kind, 'decision');
  await namesOf('topic', 'p1').queryFn(); assert.deepEqual(asked, ['/flows?project_id=p1&names=1', '/platform/topics?project_id=p1&names=1']);
  assert.equal(namesOf('rule', undefined).enabled, false); assert.equal(namesOf('rule', 'p1', false).enabled, false);
});
test('what the full list knows is added to the names; the others stay in the list', () => {
  const names: any[] = [{ id: 'a', name: 'A', canView: true }, { id: 'b', name: 'B', canView: false }];
  assert.deepEqual(withDetails<any>(names, [{ id: 'a', rowCount: 5 }]).map(x => [x.name, x.rowCount]), [['A', 5], ['B', undefined]]); assert.deepEqual(withDetails(undefined, [{ id: 'a' }]), []);
});
test('go-live names what the team may view first, and every product for who releases', () => {
  assert.deepEqual(productsNamed([], [{ product: 'Silver', canView: false }, { product: 'Gold', canView: true }, { product: 'Silver', canView: false }, { product: null, canView: true }]), ['Gold', 'Silver']);
  assert.deepEqual(productsNamed([{ product: 'Gold' }]), ['Gold']);
});
test('what cannot be viewed is counted, never left out in silence', () => {
  assert.deepEqual([moreHidden(0), moreHidden(undefined), moreHidden(2), moreHidden(1, 0)], ['', '', 'and 2 more you cannot view', '1 you cannot view']);
  assert.ok(isScorecard({ type: 'scorecard' }) && isScorecard({ type: 'SCORECARD' }) && !isScorecard({ type: 'formula' })); assert.ok(isReleased({ status: 'PUBLISHED' }) && !isReleased({ status: 'draft' }));
});
test('a flow chosen by its name still says what it takes in', () => {
  const flow = { id: 'f1', name: 'Loan', canView: false, inputSchema: { type: 'object', properties: { income: { type: 'number' } } } };
  assert.deepEqual(flowFields(flow, []).inputs.map(f => (f as any).path ?? (f as any).name), ['income']);
});
