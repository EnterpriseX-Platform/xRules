'use client';
// Speed test: one rule run many times on the same input, and how long the runs took.
// Pure client-side timing of /execute/:ruleId calls.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { Btn, Notice, PageHead, Panel, Table, Td, TextArea } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { rulesApi, executeApi } from '@/lib/api';
import { Select } from '@/components/ui/Select';
import { kindName } from '@/lib/kinds';

const LABEL = 'block text-[12px] text-[#525252] mb-1.5';

interface Result { ms: number; ok: boolean; error?: string }

export default function BenchPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [ruleId, setRuleId] = useState<string>('');
  const [iterations, setIterations] = useState(100);
  const [concurrency, setConcurrency] = useState(1);
  const [input, setInput] = useState('{}');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [results, setResults] = useState<Result[]>([]);
  const [error, setError] = useState<string | null>(null);

  const { data: rules = [] } = useQuery({
    queryKey: ['rules', projectId],
    queryFn: () => rulesApi.list(projectId),
  });

  async function run() {
    setError(null);
    setResults([]);
    setProgress(0);
    if (!ruleId) { setError('Pick a rule first'); return; }
    let parsed: any;
    try { parsed = JSON.parse(input); } catch (e: any) { setError(`The input is not valid JSON: ${e.message}`); return; }
    setRunning(true);

    const all: Result[] = [];
    let nextI = 0;
    async function worker() {
      while (nextI < iterations) {
        const i = nextI++;
        const t0 = performance.now();
        try {
          await executeApi.run(ruleId, parsed, {});
          all.push({ ms: performance.now() - t0, ok: true });
        } catch (e: any) {
          all.push({ ms: performance.now() - t0, ok: false, error: String(e?.message || e) });
        }
        setProgress(all.length);
      }
    }
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, 32)) }, () => worker());
    await Promise.all(workers);
    setResults(all);
    setRunning(false);
  }

  const stats = computeStats(results);
  const failed = results.filter(r => !r.ok).length;
  const why = !ruleId ? 'Choose a rule first' : !(iterations >= 1) ? 'Runs must be 1 or more' : '';
  const ms = (v: number) => `${v.toFixed(2)} ms`;
  const figures: [string, string][] = failed === results.length ? [] : [['Half of the runs within', ms(stats.p50)], ['95 of 100 within', ms(stats.p95)], ['99 of 100 within', ms(stats.p99)], ['Average', ms(stats.mean)],
    ['Fastest', ms(stats.min)], ['Slowest', ms(stats.max)], ['Standard deviation', ms(stats.std)], ['Runs a second, one after another', stats.qps.toFixed(1)]];

  return (
    <div className="page-pad">
      <PageHead title="Speed test" actions={!running && why ? <span className="text-[13px] text-[#525252]">{why}</span> : undefined}
        primary={<Btn disabled={running || !!why} onClick={run}>{running ? `Running ${progress} of ${iterations}` : 'Run speed test'}</Btn>} />
      <div className="space-y-6">
        <section className="grid gap-4 max-w-[760px]">
          <div>
            <label htmlFor="sp-rule" className={LABEL}>Rule</label>
            <Select id="sp-rule" className="w-full" value={ruleId} onChange={(e) => setRuleId(e.target.value)}>
              <option value="">Choose a rule</option>
              {rules.map((r: any) => <option key={r.id} value={r.id}>{`${r.name} · ${kindName(r.type)}`}</option>)}
            </Select>
          </div>
          <TextArea id="sp-input" label="Input JSON" rows={6} value={input} onChange={setInput} />
          <details><summary className="h-8 leading-8 cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
            <div className="grid gap-4 mt-2">
              <div>
                <label htmlFor="sp-iter" className={LABEL}>Runs</label>
                <input id="sp-iter" type="number" className="input w-full" min={1} max={10000} step={10} value={iterations} onChange={(e) => setIterations(Number(e.target.value))} />
              </div>
              <div>
                <label htmlFor="sp-conc" className={LABEL}>Runs at the same time (32 at most)</label>
                <input id="sp-conc" type="number" className="input w-full" min={1} max={32} value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))} />
              </div>
            </div>
          </details>
          {error && <Notice kind="error">{error}</Notice>}
        </section>

        {!running && results.length === 0 && <Empty boxed>No results yet</Empty>}
        {running && (
          <Panel title="Progress" actions={<span className="text-[14px] tabular-nums">{progress} / {iterations}</span>}>
            <div className="h-2 bg-[#e0e0e0]"><div className="h-2 bg-[#0f62fe]" style={{ width: `${(progress / iterations) * 100}%` }} /></div>
          </Panel>
        )}
        {results.length > 0 && <>
          <Table search={false} head={['Time of a run', { label: 'Result', right: true, width: '160px' }]}>
            {figures.map(([name, value]) => <tr key={name}><Td className="!whitespace-normal">{name}</Td><Td className="text-right">{value}</Td></tr>)}
            <tr><Td>Failed runs</Td><Td className="text-right"><span className={failed > 0 ? 'text-[#da1e28]' : ''}>{failed} of {results.length}</span></Td></tr>
          </Table>
          <Panel title="How the runs spread"><Histogram values={results.filter(r => r.ok).map(r => r.ms)} /></Panel>
          {failed > 0 && (
            <Panel title="Errors">
              <div className="space-y-1 max-h-40 overflow-y-auto text-[13px]">
                {results.filter(r => !r.ok).slice(0, 50).map((r, i) => <div key={i} title={r.error} className="text-[#da1e28] truncate tabular-nums">{r.ms.toFixed(1)} ms · {r.error}</div>)}
              </div>
            </Panel>
          )}
        </>}
      </div>
    </div>
  );
}

function Histogram({ values }: { values: number[] }) {
  if (values.length === 0) return <div className="text-[14px] text-[#525252]">No data</div>;
  const sorted = [...values].sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const BUCKETS = 24;
  const span = Math.max(max - min, 0.01);
  const buckets = new Array(BUCKETS).fill(0);
  for (const v of values) {
    const idx = Math.min(BUCKETS - 1, Math.floor(((v - min) / span) * BUCKETS));
    buckets[idx]++;
  }
  const peak = Math.max(...buckets);
  return (
    <div>
      <div className="flex items-end gap-px h-20">
        {buckets.map((b, i) => (
          <div
            key={i}
            className="flex-1 bg-[#0f62fe]"
            style={{ height: `${(b / peak) * 100}%` }}
            title={`${b} samples`}
          />
        ))}
      </div>
      <div className="flex justify-between text-[12px] text-[#525252] tabular-nums mt-1">
        <span>{min.toFixed(1)} ms</span>
        <span>{max.toFixed(1)} ms</span>
      </div>
    </div>
  );
}

function computeStats(rs: Result[]) {
  const ok = rs.filter(r => r.ok).map(r => r.ms);
  if (ok.length === 0) return { mean: 0, std: 0, min: 0, max: 0, p50: 0, p95: 0, p99: 0, qps: 0 };
  const sorted = [...ok].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  const mean = sum / sorted.length;
  const variance = sorted.reduce((a, b) => a + (b - mean) ** 2, 0) / sorted.length;
  const std = Math.sqrt(variance);
  // QPS estimate: total wall time ≈ sum / concurrency_used; we approximate as 1000 / mean for serial-equivalent throughput
  const qps = mean > 0 ? 1000 / mean : 0;
  return {
    mean, std,
    min: sorted[0],
    max: sorted[sorted.length - 1],
    p50: pct(sorted, 0.50),
    p95: pct(sorted, 0.95),
    p99: pct(sorted, 0.99),
    qps,
  };
}
function pct(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor(p * sorted.length));
  return sorted[idx];
}
