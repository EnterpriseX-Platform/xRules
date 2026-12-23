// npx tsx --test src/__tests__/events-evidence.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEvent, eventId, sampleEvents } from '../platform/events.js';
import { evidenceText, psi, toPdf } from '../platform/evidence.js';

test('mapEvent: mapped fields, nested targets, whole event when unmapped', () => {
  const e = { eventId: 'e1', account: { id: 'CC1', balance: 10 }, payment: { daysPastDue: 35 } };
  assert.deepEqual(mapEvent(e, { 'Account.Id': 'account.id', DaysPastDue: '$.payment.daysPastDue' }), { Account: { Id: 'CC1' }, DaysPastDue: 35 });
  assert.equal(mapEvent(e, {}), e);
});

test('eventId: id path, then message key, then topic/partition/offset', () => {
  const m = { topic: 't', partition: 2, offset: '9', key: null };
  assert.equal(eventId({ eventId: 'x' }, {}, m), 'x');
  assert.equal(eventId({ ref: { id: 7 } }, { idPath: 'ref.id' }, m), '7');
  assert.equal(eventId({}, {}, { ...m, key: Buffer.from('k1') }), 'k1');
  assert.equal(eventId({}, {}, m), 't:2:9');
});

test('sampleEvents: deterministic for a seed, unique ids, synthetic accounts', () => {
  const a = sampleEvents('payment_missed', 50, 42), b = sampleEvents('payment_missed', 50, 42);
  const strip = (xs: any[]) => xs.map(({ occurredAt: _t, ...x }) => x);
  assert.deepEqual(strip(a), strip(b));
  assert.equal(new Set(a.map(x => x.eventId)).size, 50);
  assert.ok(a.every(x => /^CC\d{6}$/.test(x.account.id) && x.payment.daysPastDue >= 0));
});

test('psi: same population is stable, shifted population is not', () => {
  const base = Array.from({ length: 1000 }, (_, i) => i % 100);
  assert.ok((psi(base, base) ?? 1) < 0.01);
  assert.ok((psi(base, base.map(x => x + 40)) ?? 0) > 0.25);
  assert.equal(psi([1, 2], [3]), null);
});

test('evidence PDF: valid structure, pages, xref offsets', () => {
  const pack: any = { title: 'Evidence pack', project: { id: 'p', name: 'Card PoC (test)', slug: 'poc' }, tenant: 'T', period: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-01T23:59:59.999Z' },
    generatedAt: '2026-12-01T10:00:00.000Z', note: 'n', summary: { changes: 1, approved: 1, rejected: 0, pending: 0, releases: 0, rollbacks: 0, breakGlass: 0, decisions: 3, products: 1, models: 0, validated: 0, alerts: 0 },
    changes: Array.from({ length: 80 }, (_, i) => ({ raised: '2026-12-01T01:00:00Z', item: `Rule ${i} (x)`, kind: 'rule', requester: 'a@x', reason: 'why — because', status: 'APPROVED', approver: 'b@x', decided: '2026-12-01T02:00:00Z', evidence: 'Tests 5/5' })),
    releases: [], releaseEvents: [], breakGlass: [], breakGlassEvents: [], decisions: [{ product: 'Card', total: 3, avgMs: 5, outcomes: [{ outcome: 'Approve', n: 3 }] }], inventory: [], alerts: [] };
  const pdf = toPdf(pack).toString('latin1');
  assert.ok(pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF'));
  assert.ok((pdf.match(/\/Type \/Page /g) || []).length >= 2);
  const xref = Number(pdf.match(/startxref\n(\d+)/)![1]);
  assert.equal(pdf.slice(xref, xref + 4), 'xref');
  const first = Number(pdf.slice(xref).split('\n')[3].slice(0, 10));
  assert.equal(pdf.slice(first, first + 7), '1 0 obj');
  assert.ok(pdf.includes('Rule 79 \\(x\\)'));
});

test('flow input from an event is request-shaped, so rule steps read the mapped fields', async () => {
  const src = (await import('node:fs')).readFileSync(require('node:path').join(__dirname, '../platform/events.ts'), 'utf8');
  assert.ok(src.includes('body: mapEvent(event, cfg.mapping), headers: {}'));
});
test('evidence of a request is told in words, not as stored text', () => {
  const said = evidenceText({ topics: [{ topic: 'Card origination', total: 3, changed: [] }], diff: [{ name: 'Policy reasons', change: 'added', object: 'rule' }], empty: [] });
  assert.equal(said, 'Topics: Card origination · Diff: Policy reasons added'); assert.doesNotMatch(said, /[{}\[\]"]/);
});
