// npx tsx --test src/lib/monitor.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressesOf, alertRows, apiErrorRows, causeOf, isFew, leastLabel, leastOf, liveQuery, middleBand, movedMost, psiWord, readAddresses, readCount, readLive, readTraces, sendAllTo, readThreshold, thresholdShown, thresholdTyped, traceColumns, tracesHref, tracesQuery, windowText, withAddresses, type AlertRule } from './monitor';

const A = 'https://a.test/hook', B = 'https://b.test/hook';
const rule = (id: string, urls: string[], o: Partial<AlertRule> = {}): AlertRule => ({ id, name: id, metric: 'error_rate', threshold: 1, windowMin: 5, enabled: true, channels: urls.map(url => ({ kind: 'webhook', url })), ...o });

test('an empty or wrong address changes no alert rule', () => {
  const rules = [rule('one', [A]), rule('two', [B], { metric: 'decision_psi' })];
  for (const text of ['', '   ', 'not an address', 'ftp://x.test', `${A} nonsense`, `${A} ${B}`]) assert.deepEqual(sendAllTo(rules, text), [], text);
});
test('one address for all names what it replaces and leaves rules that already have it', () => {
  const out = sendAllTo([rule('one', [A]), rule('two', [B]), rule('three', [])], ` ${A} `);
  assert.deepEqual(out.map(x => [x.id, x.was]), [['two', [B]], ['three', []]]); assert.deepEqual(out[0].channels, [{ kind: 'webhook', url: A }]);
});
test('the address of one rule: clearing it is allowed, and other kinds of channel stay', () => {
  const r = rule('one', [A], { channels: [{ kind: 'mail' }, { kind: 'webhook', url: A }] });
  assert.deepEqual(withAddresses(r, []), [{ kind: 'mail' }]); assert.deepEqual(addressesOf({ channels: withAddresses(r, [B]) }), [B]);
  assert.deepEqual(readAddresses(`${A}\n${B}\n${A}`), { urls: [A, B], bad: [] }); assert.deepEqual(readAddresses('').urls, []);
});

test('a threshold is typed and shown in its own unit and kept as the server measures it', () => {
  for (const [metric, kept, typed, shown] of [['error_rate', 0.05, '5', '5%'], ['p95_ms', 3000, '3', '3 s'], ['decision_psi', 0.25, '0.25', '0.25'], ['key_expiring', 14, '14', '14 days'], ['decision_limit_breaches', 1, '1', '1'], ['decision_review_load', 100, '100', '100%'], ['error_rate', 0.07, '7', '7%']] as const) {
    assert.equal(thresholdTyped({ metric, threshold: kept }), typed); assert.equal(thresholdShown({ metric, threshold: kept }), shown); assert.equal(readThreshold(metric, typed), kept);
  }
  for (const [typed, kept] of [['1,500', 1500], ['1,234,567.5', 1234567.5], ['0,250', 0.25], ['2,5', 2.5], ['1500', 1500]] as const) assert.equal(readThreshold('decision_psi', typed), kept, typed);
  for (const x of ['', ' ', '0', '-1', 'abc', '1,23,4', '1.500,5']) assert.equal(readThreshold('error_rate', x), null, x);
  assert.deepEqual([5, 60, 360, 1440, 10080].map(windowText), ['5 min', '1 hour', '6 hours', '1 day', '7 days']);
});

const ev = (id: string, status: string, startedAt: string, o: object = {}) => ({ id, status, message: '', startedAt, rule: { name: id }, ...o });
test('firing alerts come first, and those nobody has taken before the others', () => {
  const r = alertRows([ev('old', 'RESOLVED', '2026-01-04T00:00:00Z', { resolvedAt: '2026-01-04T01:00:00Z' }), ev('taken', 'FIRING', '2026-01-03T00:00:00Z', { ackBy: 'x@x.test' }), ev('a', 'FIRING', '2026-01-01T00:00:00Z'), ev('b', 'FIRING', '2026-01-02T00:00:00Z'), ev('b', 'FIRING', '2026-01-02T00:00:00Z')], []);
  assert.deepEqual(r.firing.map(x => x.id), ['b', 'a', 'taken']); assert.deepEqual(r.resolved.map(x => x.id), ['old']);
});
test('an inbox message belongs to its alert; any other message is kept apart', () => {
  const m = (id: string, title: string, at: string, read = false) => ({ id, title, at, read });
  const r = alertRows([ev('PSI', 'FIRING', '2026-01-02T00:00:00Z'), ev('PSI', 'x', '2026-01-02T00:00:00Z')].slice(0, 1), [m('1', 'Alert: PSI', '2026-01-02T00:00:03Z'), m('2', 'Alert: PSI', '2026-01-01T00:00:03Z'), m('3', 'Dashboard report: Weekly', '2026-01-02T00:00:01Z')]);
  assert.deepEqual(r.firing[0].unread, ['1']); assert.deepEqual(r.others.map(x => x.id), ['2', '3']);
  const end = alertRows([ev('PSI', 'RESOLVED', '2026-01-01T00:00:00Z', { resolvedAt: '2026-01-02T00:00:00Z' })], [m('1', 'Alert: PSI', '2026-01-01T00:00:01Z', true), m('2', 'Resolved: PSI', '2026-01-02T00:00:01Z')]);
  assert.deepEqual([end.resolved[0].unread, end.others], [['2'], []]);
});
test('an alert leads to its decisions, else to the page about what it watches', () => {
  assert.equal(causeOf({ details: { href: '/p/a/monitor/decisions?topic=t' }, rule: { name: 'x', metric: 'decision_psi' } }, '')?.href, '/p/a/monitor/decisions?topic=t');
  assert.equal(causeOf({ rule: { name: 'x', metric: 'p95_ms' } }, '/p/a')?.href, '/p/a/monitor/traffic'); assert.equal(causeOf({ rule: { name: 'x' } }, ''), null);
});

test('the trace address goes there and back, and old links still open', () => {
  const v = { from: 'now-7d', to: 'now', inc: { outcome: ['reject'], reason: ['R1', 'R2'] }, exc: { arm: ['challenger'] }, text: 'abc', source: 'loki', charts: true, open: { kind: 'decision', id: 'e:1' } };
  assert.deepEqual(readTraces(new URLSearchParams(tracesQuery(v))), v);
  const old = readTraces(new URLSearchParams({ from: 'now-1h', to: 'now', f: '{"topic":["Gold card"]}', q: 'id1' }));
  assert.deepEqual([old.from, old.inc, old.text, old.open, old.charts], ['now-1h', { topic: ['Gold card'] }, 'id1', null, false]);
  for (const f of ['nonsense', '[1]', 'null', '{"a":"b"}']) assert.deepEqual(readTraces(new URLSearchParams({ f })).inc, {});
  assert.equal(readTraces(new URLSearchParams({ open: 'other:1' })).open, null);
});
test('columns that hold one value are left out, and beside a trace only the deciding ones stay', () => {
  const r = (kind: string, arm: string) => ({ kind, arm, environment: 'default' });
  assert.deepEqual(traceColumns([r('decision', 'champion')], false), ['Time', 'Outcome', 'Product', 'Rule', 'Reason', 'ms']);
  assert.ok(traceColumns([r('decision', 'champion'), r('simulation', 'champion')], false).includes('Kind'));
  assert.deepEqual(traceColumns([r('decision', 'champion'), r('simulation', 'challenger')], true), ['Time', 'Outcome', 'Product', 'Rule', 'Reason']);
});

test('the live address goes there and back; a link from an alert opens its own period and comparison', () => {
  const v = { topic: 't', range: '7d', from: '', to: '', baseline: 'expected', baseFrom: '', baseTo: '', tab: 'outcomes', item: 'field:income' };
  assert.deepEqual(readLive(new URLSearchParams(liveQuery(v))), v);
  const link = readLive(new URLSearchParams('topic=t&from=2026-01-02T00:00:00.000Z&to=2026-01-02T01:00:00.000Z&baseline=custom&base_from=2026-01-01T00:00:00.000Z&base_to=2026-01-02T00:00:00.000Z'));
  assert.deepEqual([link.range, link.baseline, link.baseFrom], ['custom', 'custom', '2026-01-01T00:00:00.000Z']); assert.deepEqual(readLive(new URLSearchParams(liveQuery(link))), link);
  assert.deepEqual([readLive(null).range, readLive(null).baseline, readLive(null).tab], ['24h', 'previous', 'now']);
});
test('the smallest number of an alert: 30 until another is given, a whole number above 0', () => {
  assert.deepEqual([leastOf({ config: null }), leastOf({ config: { minDecisions: 200 } })], [30, 200]); assert.deepEqual(['30', ' 1,500 ', '0', '2.5', '', 'many', '-3'].map(readCount), [30, 1500, null, null, null, null, null]);
  assert.deepEqual([leastLabel('decision_psi'), leastLabel('decision_bad_rate_gap')], ['Smallest number of decisions', 'Smallest number of outcomes']);
});
const s = (label: string, curShare: number | null, baseShare: number | null) => ({ key: label, label, curShare, baseShare });
test('what shifted comes first, then the largest change, and what has nothing to compare with last', () => {
  const d = { score: { field: 'score', psi: 0.05, rows: [s('0-10', 0.5, 0.45)] }, fields: [{ field: 'income', csi: 0.3, rows: [s('low', 0.12, 0.1), s('high', 0.2, 0.17)] }, { field: 'new', csi: null, rows: [s('x', 1, null)] }], reasons: [s('R1', 0.4, 0.1), s('R2', 0.1, 0.1)] };
  const m = movedMost(d);
  assert.deepEqual(m.map(x => x.key), ['field:income', 'reason:R1', 'score', 'reason:R2', 'field:new']); assert.equal(m[0].top?.label, 'high');
  assert.equal(movedMost({ ...d, score: { field: null, psi: null, rows: [] } }).some(x => x.kind === 'Score'), false);
  assert.deepEqual([psiWord(null), psiWord(0.09), psiWord(0.25), psiWord(0.26)], ['No baseline', 'Stable', 'Watch', 'Shifted']);
});
test('on few decisions there is no reading, and nothing counts as shifted', () => {
  assert.deepEqual([isFew({ n: 199, baseN: 500 }), isFew({ n: 500, baseN: 8 }), isFew({ n: 200, baseN: 200 }), isFew({ n: 500, baseN: null }), isFew({})], [true, true, false, false, false]);
  assert.deepEqual([psiWord(0.47, true), psiWord(null, true), psiWord(0.47)], ['Few decisions', 'No baseline', 'Shifted']);
  const m = movedMost({ score: { field: null, psi: null, rows: [] }, fields: [{ field: 'a', csi: 0.9, n: 20, baseN: 900, rows: [s('x', 0.2, 0.1)] }, { field: 'b', csi: 0.3, n: 300, baseN: 900, rows: [s('x', 0.12, 0.1)] }], reasons: [] });
  assert.deepEqual(m.map(x => [x.name, x.few]), [['b', false], ['a', true]]);
});
test('the middle score band, now and before; what was not sent is not a band', () => {
  const rows = [s('0-10', 0.2, 0.5), s('10-20', 0.3, 0.2), s('20-30', 0.3, 0.1), { key: 'missing', label: 'Not sent', curShare: 0.2, baseShare: 0.2 }];
  assert.equal(middleBand(rows, 'curShare'), '10-20'); assert.equal(middleBand(rows, 'baseShare'), '0-10'); assert.equal(middleBand([s('0-10', 0, null)], 'curShare'), null); assert.equal(middleBand([], 'curShare'), null);
});
test('a chosen reason goes along to the traces', () => {
  const at = (item?: string) => readTraces(new URLSearchParams(tracesHref('/p/a', { from: 'f', to: 't', topic: 'Gold card', item }).split('?')[1])).inc;
  assert.deepEqual(at(), { topic: ['Gold card'] }); assert.deepEqual(at('reason:R1'), { topic: ['Gold card'], reason: ['R1'] }); assert.deepEqual(at('reason:(none)').reason, ['—']); assert.deepEqual(at('field:x'), { topic: ['Gold card'] });
});
test('API errors: one row per rule or flow of this project, the latest first', () => {
  const e = (id: string, targetId: string, projectId: string, at: string) => ({ id, targetId, projectId, at, kind: 'rule', name: targetId, error: id });
  const all = [e('1', 'r1', 'a', '2026-01-01'), e('2', 'r2', 'b', '2026-01-02'), e('3', 'r1', 'a', '2026-01-03')];
  assert.deepEqual(apiErrorRows(all, '_all').map(x => [x.id, x.n]), [['3', 2], ['2', 1]]); assert.deepEqual(apiErrorRows(all, 'a').map(x => x.targetId), ['r1']);
});
