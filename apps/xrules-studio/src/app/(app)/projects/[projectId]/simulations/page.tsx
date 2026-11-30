'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, Btn, Input, Panel, Notice, fmtTime, pct } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { usePerms } from '@/lib/perms';

export default function SimulationsPage() {
  const perms = usePerms();
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const { data: flows = [] } = useQuery({ queryKey: ['flows-all', projectId], queryFn: () => api.get<any[]>(`/flows?project_id=${projectId}`) });
  const decision = (flows as any[]).filter(f => f.kind === 'decision');
  const [flow, setFlow] = useState(''); const [limit, setLimit] = useState(''); const [rate, setRate] = useState(''); const [until, setUntil] = useState('');
  const { data: runs = [] } = useQuery({ queryKey: ['bulk', projectId], queryFn: () => api.get<any[]>(`/platform/bulk?project_id=${projectId}`), refetchInterval: 3000 });
  const pairs = (runs as any[]).filter(r => r.compareToId);
  const { data: ch } = useQuery({ queryKey: ['challenger', flow], queryFn: () => api.get<any>(`/platform/flows/${flow}/challenger`), enabled: !!flow });
  const backtest = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/simulations/backtest', { projectId, flow, limit: Number(limit) || 1000 }), onSuccess: () => qc.invalidateQueries({ queryKey: ['bulk', projectId] }) });
  const setCh = useMutation({ mutationFn: (off: boolean) => api.put(`/platform/flows/${flow}/challenger`, off ? { off: true } : { sampleRate: (Number(rate) || 20) / 100, until: until || null }), onSuccess: () => qc.invalidateQueries({ queryKey: ['challenger', flow] }) });
  const s = ch?.summary;
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const { data: sets = [] } = useQuery({ queryKey: ['datasets', projectId], queryFn: () => api.get<any[]>(`/datasets?project_id=${projectId}`) });
  const [topic, setTopic] = useState(''); const [set, setSet] = useState('');
  const simTopic = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/bulk', { projectId, name: `Simulation: ${(topics as any[]).find(t => t.id === topic)?.name || 'product'} on ${set}`, targetType: 'topic', target: topic, source: { kind: 'dataset', dataset: set } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['bulk', projectId] }) });
  const productRuns = (runs as any[]).filter(r => r.targetType === 'topic');
  const explore = (q: Record<string, string>) => `/p/${projectId}/monitor/explore?${new URLSearchParams({ from: 'now-30d', to: 'now', ...q })}`;
  return (
    <div className="px-8 py-6">
      <PageHead title="What if" />
      <div className="w-96 mb-4"><div className="text-[12px] text-[#525252] mb-1.5">Decision Flow</div><Dropdown value={flow} onChange={setFlow} options={decision.map(f => ({ value: f.id, label: f.name, hint: `v${f.version}` }))} /></div>
      <div className="grid gap-4 items-start lg:grid-cols-2">
        <Panel title="Backtest">
          <Input id="bt-lim" label="Most recent requests" mono placeholder="1000" value={limit} onChange={setLimit} />
          <div className="mt-4">{perms.write && <Btn onClick={() => backtest.mutate()} disabled={!flow || backtest.isPending}>Start backtest</Btn>}</div>
          {backtest.error && <div className="mt-3"><Notice kind="error">{String((backtest.error as any).message)}</Notice></div>}
        </Panel>
        <Panel title="Champion / Challenger on live traffic">
          {ch?.challenger ? <Notice kind="info">Comparing {Math.round(ch.challenger.sampleRate * 100)}% of requests{ch.challenger.until ? ` until ${fmtTime(ch.challenger.until)}` : ''}</Notice> : null}
          <div className="grid grid-cols-2 gap-4 mt-3">
            <Input id="ch-rate" label="Share of requests (%)" mono placeholder="20" value={rate} onChange={setRate} />
            <div><div className="text-[12px] text-[#525252] mb-1.5">Runs for</div>
              <Dropdown value={until ? String(Math.round((new Date(until).getTime() - Date.now()) / 864e5)) : '0'} onChange={v => setUntil(v === '0' ? '' : new Date(Date.now() + Number(v) * 864e5).toISOString().slice(0, 10))}
                options={[{ value: '1', label: '1 day' }, { value: '3', label: '3 days' }, { value: '7', label: '1 week' }, { value: '14', label: '2 weeks' }, { value: '30', label: '1 month' }, { value: '0', label: 'Until stopped' }]} /></div>
          </div>
          <div className="mt-4 flex gap-2">
            <Btn onClick={() => setCh.mutate(false)} disabled={!flow}>{ch?.challenger ? 'Update' : 'Start comparing'}</Btn>
            {ch?.challenger && <Btn kind="ghost" onClick={() => setCh.mutate(true)}>Stop</Btn>}
          </div>
          {s && s.total > 0 && <div className="mt-4 text-[14px] tabular-nums">Compared {s.total.toLocaleString()} requests · same result <b>{pct(s.same, s.total)}%</b> · different <b>{s.different.toLocaleString()}</b></div>}
        </Panel>
      </div>
      <div className="mt-4"><Panel title="Simulate a product over a data set">
        <div className="grid grid-cols-2 gap-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Product</div><Dropdown value={topic} onChange={setTopic} options={(topics as any[]).map(t => ({ value: t.id, label: t.name, hint: t.product || undefined }))} /></div>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Data set</div><Dropdown value={set} onChange={setSet} options={(sets as any[]).map(d => ({ value: d.slug || d.id, label: d.name || d.slug, hint: d.rowCount ? `${d.rowCount} rows` : undefined }))} /></div>
        </div>
        <div className="mt-4">{perms.write && <Btn onClick={() => simTopic.mutate()} disabled={!topic || !set || simTopic.isPending}>Start simulation</Btn>}</div>
        {simTopic.error && <div className="mt-3"><Notice kind="error">{String((simTopic.error as any).message)}</Notice></div>}
      </Panel></div>
      <h2 className="text-[20px] mt-8 mb-3">Product simulations</h2>
      <Table head={['Run', 'Status', 'Progress', '']} empty={!productRuns.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">None yet</div> : null}>
        {productRuns.map((r: any) => (
          <tr key={r.id}><Td>{r.name}</Td><Td><Tag tone={r.status === 'COMPLETED' ? 'green' : 'blue'}>{r.status === 'COMPLETED' ? 'Completed' : r.status === 'FAILED' ? 'Failed' : 'Running'}</Tag></Td>
            <Td mono>{r.processed}/{r.total}</Td><Td><Link className="text-[#0f62fe] hover:underline" href={explore({ f: JSON.stringify({ run: [r.id] }) })}>Open in Explore</Link></Td></tr>
        ))}
      </Table>
      <h2 className="text-[20px] mt-8 mb-3">Backtest results</h2>
      <Table head={['Run', 'Status', 'Progress', '']} empty={!pairs.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">None yet</div> : null}>
        {pairs.map((r: any) => (
          <tr key={r.id}><Td>{r.name}</Td><Td><Tag tone={r.status === 'COMPLETED' ? 'green' : 'blue'}>{r.status === 'COMPLETED' ? 'Completed' : 'Running'}</Tag></Td>
            <Td mono>{r.processed}/{r.total}</Td><Td><span className="flex gap-6"><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/bulk/${r.id}`}>View differences</Link><Link className="text-[#0f62fe] hover:underline" href={explore({ f: JSON.stringify({ run: [r.compareToId, r.id] }), a: r.compareToId, b: r.id })}>Compare in Explore</Link></span></Td></tr>
        ))}
      </Table>
    </div>
  );
}
