// k6 load test for an xRules decision API (an operation published from a topic).
// Inputs are synthetic: built from the operation's request schema in the OpenAPI 3 document
// (x-values / x-range / example hints). No real applicant data is read or sent.
//
//   SPEC=./openapi.json BASE_URL=https://xrules.oneweb.tech/xrules-api API_KEY=… RATE=40 DURATION=5m k6 run decision.js
import http from 'k6/http';
import { check } from 'k6';
import { Trend, Counter } from 'k6/metrics';

const spec = JSON.parse(open(__ENV.SPEC || './openapi.json'));
const pathKey = __ENV.OP_PATH || Object.keys(spec.paths)[0];
const op = spec.paths[pathKey].post;
const schema = op.requestBody.content['application/json'].schema;
// TARGET = full operation URL (inside the cluster); else BASE_URL + the spec's server path
const url = __ENV.TARGET || `${(__ENV.BASE_URL || '').replace(/\/$/, '')}${spec.servers[0].url.replace(/^https?:\/\/[^/]+(\/xrules-api)?/, '')}${pathKey}`;
const RATE = Number(__ENV.RATE || 40);
const serverMs = new Trend('server_ms', true);
const outcomes = new Counter('outcomes');

export const options = {
  discardResponseBodies: false,
  scenarios: { decide: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: __ENV.DURATION || '3m',
    preAllocatedVUs: Math.max(20, RATE * 2), maxVUs: Math.max(100, RATE * 10) } },
  thresholds: { http_req_failed: ['rate<0.01'], http_req_duration: [`p(95)<${__ENV.P95_MS || 200}`] },
  summaryTrendStats: ['min', 'avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const pick = a => a[Math.floor(Math.random() * a.length)];
function gen(s) {
  if (!s) return null;
  if (s['x-values']) return pick(s['x-values']);
  if (s.type === 'integer' || s.type === 'number') {
    const [lo, hi] = s['x-range'] || [0, Math.max(1, Math.abs(s.example || 100) * 2)];
    const v = lo + Math.random() * (hi - lo);
    return s.type === 'integer' ? Math.round(v) : Math.round(v * 100) / 100;
  }
  if (s.type === 'boolean') return Math.random() < 0.5;
  if (s.type === 'string') return s.example ?? 'x';
  if (s.type === 'array') return [gen(s.items)].filter(x => x !== null);
  if (s.type === 'object' || s.properties) { const o = {}; for (const [k, p] of Object.entries(s.properties || {})) o[k] = gen(p); return o; }
  return s.example ?? null;
}
// a pool of synthetic applicants, reused round-robin (generation cost stays out of the timing)
const POOL = Array.from({ length: Number(__ENV.POOL || 500) }, () => JSON.stringify(gen(schema)));

export default function () {
  const res = http.post(url, POOL[Math.floor(Math.random() * POOL.length)], { headers: { 'Content-Type': 'application/json', 'X-API-Key': __ENV.API_KEY }, tags: { name: 'decide' } });
  const ok = check(res, { 'status 200': r => r.status === 200, 'has outcome': r => { try { return r.json('outcome') !== undefined; } catch { return false; } } });
  const sm = Number(res.headers['Server-Timing'] ? /dur=([\d.]+)/.exec(res.headers['Server-Timing'])?.[1] : NaN);
  if (!isNaN(sm)) serverMs.add(sm);
  if (ok) outcomes.add(1, { outcome: String(res.json('outcome')) });
}

export function handleSummary(data) {
  const m = data.metrics; const d = m.http_req_duration.values; const sv = m.server_ms ? m.server_ms.values : null;
  const line = { requests: m.http_reqs.values.count, tps: +m.http_reqs.values.rate.toFixed(1), errorRate: m.http_req_failed.values.rate, dropped: m.dropped_iterations ? m.dropped_iterations.values.count : 0,
    latency: { min: d.min, avg: d.avg, p50: d.med, p90: d['p(90)'], p95: d['p(95)'], p99: d['p(99)'], max: d.max }, server: sv && { p50: sv.med, p95: sv['p(95)'], p99: sv['p(99)'] } };
  return { [__ENV.SUMMARY || 'summary.json']: JSON.stringify(data, null, 2), stdout: `K6_RESULT ${JSON.stringify(line)}\n` };
}
