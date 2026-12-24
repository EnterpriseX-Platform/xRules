// What the Monitor pages work out before they draw: which alert comes first, what moved most, and what the address holds.

// ---------------------------------------------------------------- alerts
export interface Channel { kind: string; url?: string }
export interface AlertRule { id: string; /** the integration hub, where every condition lives */ projectId?: string; name: string; metric: string; threshold: number | string; windowMin: number; enabled: boolean; target?: string | null; config?: { baseline?: string; minDecisions?: number; /** what was measured last, in words */ last?: string } | null; channels?: Channel[] | null }
export interface AlertEvent { id: string; status: string; message: string; startedAt: string; resolvedAt?: string | null; ackBy?: string | null; details?: { href?: string } | null; rule: { name: string; metric?: string } }
export interface Message { id: string; title: string; body?: string | null; href?: string | null; at: string; read: boolean }

export const isDecisionAlert = (r: { metric: string }) => r.metric.startsWith('decision_');
/** Web addresses an alert rule sends to. */
export const addressesOf = (r: Pick<AlertRule, 'channels'>): string[] => (r.channels || []).filter(c => c.kind === 'webhook' && c.url).map(c => c.url!);
/** The rule's channels with other web addresses; a channel of another kind stays as it is. */
export const withAddresses = (r: Pick<AlertRule, 'channels'>, urls: string[]): Channel[] => [...(r.channels || []).filter(c => c.kind !== 'webhook'), ...urls.map(url => ({ kind: 'webhook', url }))];
/** One address per line. `bad` holds what is not a web address, so it is refused instead of saved. */
export function readAddresses(text: string): { urls: string[]; bad: string[] } {
  const all = Array.from(new Set(text.split(/[\s,]+/).filter(Boolean)));
  const ok = (u: string) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
  return { urls: all.filter(ok), bad: all.filter(u => !ok(u)) };
}
/**
 * "Send all to one address": what changes, rule by rule. Nothing for an empty or wrong address: an empty box once cleared
 * the addresses of every alert rule.
 */
export function sendAllTo(rules: AlertRule[], address: string): { id: string; name: string; was: string[]; channels: Channel[] }[] {
  const { urls, bad } = readAddresses(address);
  if (urls.length !== 1 || bad.length) return [];
  return rules.filter(r => addressesOf(r).join() !== urls[0]).map(r => ({ id: r.id, name: r.name, was: addressesOf(r), channels: withAddresses(r, urls) }));
}

/** How a threshold is typed and shown: the error rate is kept as a part of 1 and p95 in ms, people type percent and seconds. */
const UNITS: Record<string, [factor: number, after: string, label: string]> = {
  error_rate: [100, '%', 'Alert at or above (% of calls)'], p95_ms: [0.001, ' s', 'Alert at or above (seconds)'], dataset_age_h: [1, ' hours', 'Alert at or above (hours)'], key_expiring: [1, ' days', 'Alert this many days before'],
  decision_approval_shift: [1, ' points', 'Alert at or above (points)'], decision_bad_rate_gap: [1, ' points', 'Alert at or above (points)'], decision_limit_change: [1, '%', 'Alert at or above (%)'], decision_volume_change: [1, '%', 'Alert at or above (%)'], decision_limit_breaches: [1, '', 'Alert at this many decisions or more'], decision_review_load: [1, '%', 'Alert at or above (% of the daily capacity)'],
};
const unit = (metric: string) => UNITS[metric] || [1, '', 'Alert at or above'] as [number, string, string];
const tidy = (n: number) => Number(n.toFixed(6));
export const thresholdLabel = (metric: string) => unit(metric)[2];
export const thresholdShown = (r: Pick<AlertRule, 'metric' | 'threshold'>) => `${thresholdTyped(r)}${unit(r.metric)[1]}`;
export const thresholdTyped = (r: Pick<AlertRule, 'metric' | 'threshold'>) => String(tidy(Number(r.threshold) * unit(r.metric)[0]));
/** What is typed, as it is kept; null when it is not a number above 0 (an alert at 0 would never fire). "1,500" is 1500, "0,25" is 0.25. */
export function readThreshold(metric: string, text: string): number | null { const s = text.trim(); const n = Number(/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.')); return s && Number.isFinite(n) && n > 0 ? tidy(n / unit(metric)[0]) : null; }
/** The smallest number an alert speaks on: outcomes for the bad rate, decisions for the others. */
export const leastOf = (r: Pick<AlertRule, 'config'>) => r.config?.minDecisions || 30;
export const leastWord = (metric: string) => (metric === 'decision_bad_rate_gap' ? 'outcomes' : 'decisions');
export const leastLabel = (metric: string) => `Smallest number of ${leastWord(metric)}`;
/** A whole number above 0 as it is typed ("1,500"), else null. */
export function readCount(text: string): number | null { const s = text.trim(); const n = Number(/^[1-9]\d{0,2}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s); return s && Number.isInteger(n) && n > 0 ? n : null; }
export function windowText(min: number): string { const w = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`; return min >= 1440 && min % 1440 === 0 ? w(min / 1440, 'day') : min >= 60 && min % 60 === 0 ? w(min / 60, 'hour') : `${min} min`; }

export type AlertRow = AlertEvent & { /** inbox messages about this alert, not read yet */ unread: string[] };
const NEAR = 2 * 60_000;      // the message is written right after the alert starts or ends
/** Alerts with their unread inbox messages: firing first (nobody on it yet before taken), then the latest. `others`: messages about nothing in the list. */
export function alertRows(events: AlertEvent[], inbox: Message[]): { firing: AlertRow[]; resolved: AlertRow[]; others: Message[] } {
  const left = new Map(inbox.map(m => [m.id, m]));
  const close = (m: Message, at?: string | null) => !!at && Math.abs(+new Date(m.at) - +new Date(at)) < NEAR;
  const rows = Array.from(new Map(events.map(e => [e.id, e])).values()).map(e => {
    const mine = inbox.filter(m => left.has(m.id) && ((m.title === `Alert: ${e.rule.name}` && close(m, e.startedAt)) || (m.title === `Resolved: ${e.rule.name}` && close(m, e.resolvedAt))));
    mine.forEach(m => left.delete(m.id));
    return { ...e, unread: mine.filter(m => !m.read).map(m => m.id) };
  });
  const latest = (a: AlertRow, b: AlertRow) => +new Date(b.resolvedAt || b.startedAt) - +new Date(a.resolvedAt || a.startedAt);
  const on = rows.filter(r => r.status === 'FIRING');
  return { firing: on.sort((a, b) => Number(!!a.ackBy) - Number(!!b.ackBy) || latest(a, b)), resolved: rows.filter(r => r.status !== 'FIRING').sort(latest), others: Array.from(left.values()) };
}
/** Where the cause of an alert is looked at: the decisions behind it, else the page about what the condition watches. */
export function causeOf(e: Pick<AlertEvent, 'details' | 'rule'>, base: string): { href: string; label: string } | null {
  if (e.details?.href) return { href: e.details.href, label: 'See decisions' };
  switch (e.rule.metric) {
    case 'error_rate': case 'p95_ms': return { href: `${base}/monitor/traffic`, label: 'See API traffic' };
    case 'dataset_age_h': return { href: `${base}/monitor/data-health`, label: 'See data health' };
    case 'connection_down': return { href: '/connections', label: 'See connections' };
    case 'key_expiring': return { href: '/settings/api-keys', label: 'See API keys' };
    case 'nightly_tests_failed': return { href: `${base}/test-results`, label: 'See test results' };
    default: return null;
  }
}

// ---------------------------------------------------------------- decision traces: address and columns
export type Filters = Record<string, string[]>;
export interface TraceView { from: string; to: string; inc: Filters; exc: Filters; text: string; source: string; charts: boolean; open: { kind: string; id: string } | null }
type Query = { get(k: string): string | null } | null | undefined;
const filtersIn = (s: string | null): Filters => {
  try {
    const o = JSON.parse(s || '{}'); if (!o || typeof o !== 'object' || Array.isArray(o)) return {};
    return Object.fromEntries(Object.entries(o).filter(([, v]) => Array.isArray(v) && v.length).map(([k, v]) => [k, (v as unknown[]).map(String)]));
  } catch { return {}; }
};
export function readTraces(q: Query): TraceView {
  const o = /^(decision|simulation):(.+)$/.exec(q?.get('open') || '');
  return { from: q?.get('from') || 'now-24h', to: q?.get('to') || 'now', inc: filtersIn(q?.get('f') ?? null), exc: filtersIn(q?.get('x') ?? null), text: q?.get('q') || '',
    source: q?.get('source') || '', charts: q?.get('tab') === 'charts', open: o ? { kind: o[1], id: o[2] } : null };
}
export function tracesQuery(v: TraceView): string {
  const p = new URLSearchParams({ from: v.from, to: v.to });
  if (Object.keys(v.inc).length) p.set('f', JSON.stringify(v.inc)); if (Object.keys(v.exc).length) p.set('x', JSON.stringify(v.exc));
  if (v.text) p.set('q', v.text); if (v.source) p.set('source', v.source); if (v.charts) p.set('tab', 'charts'); if (v.open) p.set('open', `${v.open.kind}:${v.open.id}`);
  return p.toString();
}
/** Columns that tell rows apart: kind, arm and environment only when there is more than one, and none of them beside an open trace. */
export function traceColumns(rows: { kind: string; arm: string; environment: string }[], beside: boolean): string[] {
  const many = (k: 'kind' | 'arm' | 'environment') => !beside && new Set(rows.map(r => r[k])).size > 1;
  return ['Time', 'Outcome', 'Product', 'Rule', 'Reason', ...(many('kind') ? ['Kind'] : []), ...(many('arm') ? ['Arm'] : []), ...(many('environment') ? ['Environment'] : []), ...(beside ? [] : ['ms'])];
}

// ---------------------------------------------------------------- live decisions: address and what moved
export interface LiveView { topic: string; range: string; from: string; to: string; baseline: string; baseFrom: string; baseTo: string; tab: string; item: string }
/** from and to in the address mean a chosen period (links from alerts); `range` is one of the ready ones. */
export function readLive(q: Query): LiveView {
  const g = (k: string) => q?.get(k) || ''; const custom = !!(g('from') && g('to'));
  return { topic: g('topic'), range: custom ? 'custom' : ['7d', '30d'].includes(g('range')) ? g('range') : '24h', from: custom ? g('from') : '', to: custom ? g('to') : '',
    baseline: ['custom', 'expected'].includes(g('baseline')) ? g('baseline') : 'previous', baseFrom: g('base_from'), baseTo: g('base_to'), tab: ['outcomes', 'flows'].includes(g('tab')) ? g('tab') : 'now', item: g('item') };
}
export function liveQuery(v: LiveView): string {
  const p = new URLSearchParams(); const set = (k: string, x: string) => { if (x) p.set(k, x); };
  set('topic', v.topic);
  if (v.range === 'custom') { set('from', v.from); set('to', v.to); } else if (v.range !== '24h') set('range', v.range);
  if (v.baseline !== 'previous') set('baseline', v.baseline);
  if (v.baseline === 'custom') { set('base_from', v.baseFrom); set('base_to', v.baseTo); }
  if (v.tab !== 'now') set('tab', v.tab); set('item', v.item);
  return p.toString();
}
/** Under this many decisions on either side PSI moves by itself. */
const ENOUGH = 200;
export interface Counted { n?: number | null; baseN?: number | null }
export const isFew = (c: Counted) => [c.n, c.baseN].some(x => typeof x === 'number' && x < ENOUGH);
/** PSI and CSI in words: under 0.1 stable, up to 0.25 watch, above it shifted; no reading on few decisions. */
export const psiWord = (v: number | null | undefined, few = false) => (v === null || v === undefined ? 'No baseline' : few ? 'Few decisions' : v < 0.1 ? 'Stable' : v <= 0.25 ? 'Watch' : 'Shifted');

export interface Share { key?: string; label: string; curShare: number | null; baseShare: number | null }
export interface Moved { key: string; kind: 'Score' | 'Input' | 'Reason'; name: string; /** PSI or CSI; reasons have none */ index: number | null; /** too few decisions to read the index */ few: boolean; /** the band or value that moved most, or the reason itself */ top: Share | null; change: number | null }
const changeOf = (r: Share) => (r.curShare === null || r.curShare === undefined || r.baseShare === null || r.baseShare === undefined ? null : r.curShare - r.baseShare);
export function largestChange(rows: Share[]): Share | null {
  return rows.filter(r => changeOf(r) !== null).sort((a, b) => Math.abs(changeOf(b)!) - Math.abs(changeOf(a)!))[0] || null;
}
/** The score band in the middle of the decisions, now or before: half of the scored decisions are in it or below. Bands come lowest first. */
export function middleBand(rows: Share[], side: 'curShare' | 'baseShare'): string | null {
  const bands = rows.filter(r => r.key !== 'missing' && r.key !== 'other'); const all = bands.reduce((s, r) => s + (r[side] || 0), 0); let sum = 0;
  return all > 0 ? bands.find(r => (sum += r[side] || 0) >= all / 2)?.label ?? null : null;
}
/** Score, input fields and reasons in one list: what reads as shifted first, then by the largest change in share of decisions. */
export function movedMost(d: { score: { field: string | null; psi: number | null; rows: Share[] } & Counted; fields: ({ field: string; csi: number | null; rows: Share[] } & Counted)[]; reasons: (Share & { key: string })[] }): Moved[] {
  const from = (key: string, kind: Moved['kind'], name: string, index: number | null, rows: Share[], few = false): Moved => { const top = largestChange(rows); return { key, kind, name, index, few, top, change: top && changeOf(top) }; };
  const all = [...(d.score.field ? [from('score', 'Score', d.score.field, d.score.psi, d.score.rows, isFew(d.score))] : []), ...d.fields.map(f => from(`field:${f.field}`, 'Input', f.field, f.csi, f.rows, isFew(f))), ...d.reasons.map(r => from(`reason:${r.key}`, 'Reason', r.label, null, [r]))];
  const shifted = (m: Moved) => Number(psiWord(m.index, m.few) === 'Shifted');
  return all.sort((a, b) => shifted(b) - shifted(a) || Math.abs(b.change ?? -1) * (b.change === null ? -1 : 1) - Math.abs(a.change ?? -1) * (a.change === null ? -1 : 1));
}
/** The same decisions as a trace filter. A reason goes along when one is chosen; decisions without one are marked "—" there. */
export function tracesHref(base: string, d: { from: string; to: string; topic: string; item?: string }): string {
  const reason = d.item?.startsWith('reason:') ? d.item.slice(7) : '';
  const inc: Filters = { topic: [d.topic], ...(reason ? { reason: [reason === '(none)' ? '—' : reason] } : {}) };
  return `${base}/monitor/explore?${tracesQuery({ ...readTraces(null), from: d.from, to: d.to, inc })}`;
}

// ---------------------------------------------------------------- API traffic
/** What can be called without a published API: the word for it and its page. */
export const DIRECT: Record<string, { word: string; page: string }> = { topic: { word: 'Product', page: 'topics' }, rule: { word: 'Rule', page: 'rules' }, decision_flow: { word: 'Flow', page: 'flows' } };
export const directHref = (o: { kind: string; id: string; projectId: string }) => `/p/${o.projectId}/${DIRECT[o.kind]?.page || 'topics'}/${o.id}`;

// ---------------------------------------------------------------- overview
export interface ApiError { id: string; kind: string; targetId: string; projectId: string; name?: string | null; error?: string | null; at: string }
/** Failed calls, one row per rule or flow with how many, the latest first; only those of the project shown. */
export function apiErrorRows(errors: ApiError[], projectId: string): (ApiError & { n: number })[] {
  const by = new Map<string, ApiError & { n: number }>();
  for (const e of errors) { if (!projectId.startsWith('_') && e.projectId !== projectId) continue; const k = `${e.kind}:${e.targetId}`; const g = by.get(k); by.set(k, !g ? { ...e, n: 1 } : { ...(e.at > g.at ? e : g), n: g.n + 1 }); }
  return Array.from(by.values()).sort((a, b) => (a.at < b.at ? 1 : -1));
}
