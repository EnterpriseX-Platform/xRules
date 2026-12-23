'use client';
// Two simulation runs side by side: the rows whose answer changed, outcomes and reasons; rows, errors and speed folded. Both runs, the time the
// runs are looked for in, and the open row live in the address (?a= &b= &from= &to= &open=).
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useAddress } from '@/lib/address';
import { pageBase } from '@/lib/project-switch';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Notice, PageHead, Table, Td } from '@/components/pipeline/ui';
import { Empty, WorkArea } from '@/components/ui/frame';
import { TimePicker, resolveRange } from '@/components/monitor/TimeRange';
import { TraceDetail } from '@/components/monitor/TraceDetail';

const n = (v: any) => (v === null || v === undefined ? '—' : Math.round(Number(v)).toLocaleString('en-US'));
const signed = (d: number) => `${d > 0 ? '+' : ''}${d.toLocaleString('en-US')}`;

export function CompareRuns({ projectId }: { projectId: string }) {
  const at = useAddress(); const a = at.get('a'), b = at.get('b'), open = at.get('open').replace(/^simulation:/, '');
  const range = { from: at.get('from') || 'now-30d', to: at.get('to') || 'now' };
  const { from, to } = useMemo(() => resolveRange(range), [range.from, range.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const { data: labels, isFetched } = useQuery({ queryKey: ['ex-l', projectId, from.toISOString(), to.toISOString(), ''], queryFn: () => api.post<any>('/platform/explore/labels', { projectId, from: from.toISOString(), to: to.toISOString() }) });
  const { data: c, error } = useQuery({ queryKey: ['ex-cmp', projectId, a, b], queryFn: () => api.get<any>(`/platform/explore/compare?project_id=${projectId}&a=${a}&b=${b}`), enabled: !!a && !!b && a !== b });
  const names: Record<string, string> = labels?.__runNames || {};
  const runs = Object.entries((labels?.run || {}) as Record<string, number>).filter(([id]) => id !== '—').map(([id, rows]) => ({ value: id, label: names[id] || id, hint: `${rows} rows` }));
  // a run from a link stays readable when it is older than the time looked in
  const withRun = (id: string, name?: string) => (id && !runs.some(r => r.value === id) ? [{ value: id, label: name || id, hint: '' }, ...runs] : runs);
  const counts = (k: 'outcome' | 'reason') => { const of = (s: any, v: string) => (s?.[k] || []).find((x: any) => x.value === v)?.n || 0;
    return Array.from(new Set<string>([...(c?.a?.[k] || []), ...(c?.b?.[k] || [])].map((x: any) => x.value))).map(v => ({ v, a: of(c?.a, v), b: of(c?.b, v) })).sort((x, y) => (y.a + y.b) - (x.a + x.b)); };
  const countTable = (title: string, k: 'outcome' | 'reason') => (
    <section><h2 className="text-[16px] mb-2">{title}</h2>
      <Table search={false} head={[title.replace(/s$/, ''), { label: 'Run A', right: true }, { label: 'Run B', right: true }, { label: 'Change', right: true }]}>
        {counts(k).slice(0, k === 'reason' ? 15 : undefined).map(r => <tr key={r.v}><Td mono={k === 'reason'} className="!whitespace-normal">{r.v}</Td><Td className="text-right">{n(r.a)}</Td><Td className="text-right">{n(r.b)}</Td><Td className="text-right">{signed(r.b - r.a)}</Td></tr>)}
      </Table></section>);
  const cell = (x: { id: string; outcome: string }, row: number, side: string) => <button type="button" aria-label={`Row ${row}, run ${side}: ${x.outcome}`} className="text-[#0f62fe] hover:underline" onClick={() => at.set({ open: `simulation:${x.id}` })}>{x.outcome}</button>;
  return (
    <div className="page-pad">
      <PageHead title="Compare simulation runs" actions={<TimePicker value={range} onChange={r => at.set({ from: r.from, to: r.to })} />}
        more={[{ label: 'Simulations', href: `${pageBase(projectId)}/simulations`, hidden: projectId.startsWith('_') }, { label: 'Decision traces', href: `${pageBase(projectId)}/monitor/explore` }]} />
      <WorkArea width={400} aside={open ? <TraceDetail projectId={projectId} ev={{ kind: 'simulation', id: open }} /> : null} asideTitle="Trace" asideKey={open} onClose={() => at.set({ open: null })}>
        <div className="grid gap-4 md:grid-cols-2 mb-4">
          <div><label htmlFor="cmp-a" className="block text-[12px] text-[#525252] mb-1.5">Run A</label><Dropdown id="cmp-a" value={a} onChange={v => at.set({ a: v, open: null })} options={withRun(a, c?.a?.name)} placeholder="Choose a run" /></div>
          <div><label htmlFor="cmp-b" className="block text-[12px] text-[#525252] mb-1.5">Run B</label><Dropdown id="cmp-b" value={b} onChange={v => at.set({ b: v, open: null })} options={withRun(b, c?.b?.name)} placeholder="Choose a run" /></div>
        </div>
        {error && <Notice kind="error">{(error as Error).message}</Notice>}
        {isFetched && !runs.length && !a && !b && <Empty boxed>No simulation ran in this time. Choose a longer time range.</Empty>}
        {a && a === b && <Notice>Choose two different runs.</Notice>}
        {c && <div className="space-y-6">
          <div className="text-[14px]">{c.matched ? <>Same rows in both runs: <b>{n(c.matched)}</b> · answer changed: <b>{n(c.changed)}</b>{c.moves.length ? <span className="text-[#525252]"> · {c.moves.slice(0, 4).map((m: any) => `${m.move} ${m.n}`).join(' · ')}</span> : null}</> : 'The two runs have no rows in common'}{(c.a.errors > 0 || c.b.errors > 0) && <span className="text-[#da1e28]"> · without a decision: {n(c.a.errors)} in A, {n(c.b.errors)} in B</span>}</div>
          {c.examples.length > 0 && <section><h2 className="text-[16px] mb-2">Rows whose answer changed</h2>
            <Table head={['Row', 'Run A', 'Run B']}>
              {c.examples.slice(0, 50).map((x: any) => (
                <tr key={x.idx} aria-current={open && (open === x.a.id || open === x.b.id) ? 'true' : undefined}>
                  <Td>{`Row ${x.idx + 1}`}</Td><Td className="!whitespace-normal py-2">{cell(x.a, x.idx + 1, 'A')}<div className="text-[13px] text-[#525252]">{x.a.reason}</div></Td><Td className="!whitespace-normal py-2">{cell(x.b, x.idx + 1, 'B')}<div className="text-[13px] text-[#525252]">{x.b.reason}</div></Td>
                </tr>))}
            </Table></section>}
          {countTable('Outcomes', 'outcome')}
          {countTable('Reasons', 'reason')}
          <details><summary className="h-10 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">Rows, errors and speed</summary>
            <Table search={false} head={['', { label: 'Run A', right: true }, { label: 'Run B', right: true }]}>
              {[['Rows', 'total'], ['Errors', 'errors'], ['Typical time, ms', 'p50'], ['Slowest 5%, ms', 'p95']].map(([l, k]) => <tr key={k}><Td>{l}</Td><Td className="text-right">{n(c.a[k])}</Td><Td className="text-right">{n(c.b[k])}</Td></tr>)}
            </Table>
          </details>
        </div>}
      </WorkArea>
    </div>
  );
}
