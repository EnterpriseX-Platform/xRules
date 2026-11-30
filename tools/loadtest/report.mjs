// Turn a k6 summary.json into a short Markdown report (TPS, latency percentiles, errors).
import fs from 'node:fs';
const [file, rate, duration, base] = process.argv.slice(2);
const m = JSON.parse(fs.readFileSync(file, 'utf8')).metrics;
const d = m.http_req_duration?.values || {}; const reqs = m.http_reqs?.values || {}; const fail = m.http_req_failed?.values || {};
const s = m.server_ms?.values;
const f = x => (x == null ? '-' : Number(x).toFixed(1));
const target = Number(process.env.P95_MS || 200);
const lines = [
  `# Decision API load test`,
  `Target ${base} · ${rate} req/s for ${duration}`,
  ``,
  `| Metric | Value |`, `|---|---|`,
  `| Requests | ${reqs.count ?? 0} |`,
  `| Achieved TPS | ${f(reqs.rate)} |`,
  `| Errors | ${((fail.rate || 0) * 100).toFixed(2)}% (${fail.passes ?? 0}) |`,
  `| Latency min / avg / p50 | ${f(d.min)} / ${f(d.avg)} / ${f(d.med)} ms |`,
  `| Latency p90 / p95 / p99 / max | ${f(d['p(90)'])} / ${f(d['p(95)'])} / ${f(d['p(99)'])} / ${f(d.max)} ms |`,
  ...(s ? [`| Server time p50 / p95 / p99 | ${f(s.med)} / ${f(s['p(95)'])} / ${f(s['p(99)'])} ms |`] : []),
  `| Dropped iterations | ${m.dropped_iterations?.values?.count ?? 0} |`,
  ``,
  `Result: ${(d['p(95)'] ?? Infinity) < target && (fail.rate || 0) < 0.01 && Math.abs((reqs.rate || 0) - Number(rate)) / Number(rate) < 0.05 ? 'PASS' : 'MISS'} (p95 < ${target} ms, errors < 1%, rate held)`,
];
console.log(lines.join('\n'));
