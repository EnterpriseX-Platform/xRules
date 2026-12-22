// npx tsx --test src/lib/setting-source.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settingSource } from './setting-source';

const row = { id: 's1', name: 'Max DSR', values: { Gold: 0.5, Silver: 0.4 } };
const req = (id: string, to: any, at: string, more: any = {}) => ({ id, status: 'APPROVED', submittedBy: 'ann', reviewedBy: 'bo', snapshot: { applied: true, appliedAt: at, changes: [{ settingId: 's1', name: 'Max DSR', product: 'Gold', from: 0.4, to }] }, ...more });
const from = (details: any, at: string, action = 'bundle.import') => ({ action, at, by: 'cy', settingId: action === 'bundle.import' ? 'p1' : 's1', details });
const imported = (release: string | null, at: string, more: any = {}) => from({ release, environment: 'UAT', items: ['productSettings:Max DSR'], ...more }, at);

test('a value set by an approved change names who asked, who approved and the request', () => {
  assert.deepEqual(settingSource(row, 'Gold', { requests: [req('r1', 0.5, '2026-02-01')] }), { kind: 'approval', at: '2026-02-01', by: 'ann', approvedBy: 'bo', requestId: 'r1' });
  assert.equal(settingSource(row, 'Silver', { requests: [req('r1', 0.5, '2026-02-01')] }), null);
});
test('a change that waits, was refused or is not live yet set nothing', () => {
  const later = { ...req('r2', 0.5, '2026-02-01'), snapshot: { applied: false, effectiveAt: '2027-01-01', changes: req('x', 0.5, '').snapshot.changes } };
  assert.equal(settingSource(row, 'Gold', { requests: [later, req('r3', 0.5, '2026-02-01', { status: 'REJECTED' })] }), null);
});
test('the newest of approval, release and typing counts', () => {
  const requests = [req('r1', 0.5, '2026-02-01')];
  assert.equal(settingSource(row, 'Gold', { requests, history: [imported('2026.3', '2026-03-01')] })?.release, '2026.3');
  assert.equal(settingSource(row, 'Gold', { requests, history: [imported('2026.1', '2026-01-01')] })?.kind, 'approval');
  assert.deepEqual(settingSource(row, 'Silver', { requests, history: [from({ changes: [{ product: 'Silver', from: 0.3, to: 0.4 }] }, '2026-04-01', 'setting.update')] }), { kind: 'typed', at: '2026-04-01', by: 'cy' });
  assert.equal(settingSource(row, 'Silver', { history: [from({ values: { Silver: '0.4' } }, '2026-04-01', 'setting.create')] })?.kind, 'typed');
});
test('a release that left the live value as it was is not its source; one of another product is not either', () => {
  const requests = [req('r1', 0.5, '2026-02-01')];
  assert.equal(settingSource(row, 'Gold', { requests, history: [imported('2026.3', '2026-03-01', { keptLive: [{ name: 'Max DSR', product: 'Gold' }] })] })?.kind, 'approval');
  assert.equal(settingSource(row, 'Gold', { requests, history: [imported('2026.3', '2026-03-01', { product: 'Silver' })] })?.kind, 'approval');
});
test('when the newest change on record says another value, the source is not known: nothing is guessed', () => {
  assert.equal(settingSource(row, 'Gold', { requests: [req('r2', 0.6, '2026-03-01'), req('r1', 0.5, '2026-02-01')] }), null);
  assert.equal(settingSource({ ...row, values: {} }, 'Gold', { requests: [req('r1', 0.5, '2026-02-01')] }), null);
});
