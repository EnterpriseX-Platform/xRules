// npx tsx --test src/__tests__/listmem.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageRows } from '../platform/listmem.js';
const rows = Array.from({ length: 120 }, (_, i) => ({ id: String(i), name: `rule ${i}`, status: i % 3 ? 'draft' : 'published', version: i % 7, tags: i % 2 ? ['a'] : ['b'], updatedAt: new Date(2026, 0, 1 + (i % 28)).toISOString() }));
test('filters, sorts and pages on the server', () => {
  const r = pageRows(rows, { 'f.status': 'published', sort: '-version', page: '2', size: '10' });
  assert.equal(r.total, 40); assert.equal(r.items.length, 10); assert.equal(r.page, 2);
  assert.ok(r.items.every(x => x.status === 'published'));
  const s = pageRows(rows, { q: 'rule 11', size: '50' }); assert.ok(s.items.every(x => x.name.includes('rule 11')));
  const t = pageRows(rows, { 'f.tags': 'a', 'f.version.from': '5' }); assert.ok(t.items.every(x => x.tags.includes('a') && x.version >= 5));
  const g = pageRows(rows, { groupBy: 'status', size: '5' }); assert.deepEqual(g.groups?.map(x => x.count).sort((a, b) => a - b), [40, 80]);
});
