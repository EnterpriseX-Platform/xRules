'use client';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import Link from 'next/link';
import { PageHead, Table, Td, Tag, Btn, Panel, Input, Modal, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';

const METRICS = [
  { value: 'decision_psi', label: 'Score PSI', unit: '', def: '0.25' },
  { value: 'decision_csi', label: 'Highest input CSI', unit: '', def: '0.25' },
  { value: 'decision_approval_shift', label: 'Approval rate change (points)', unit: 'points', def: '5' },
  { value: 'decision_limit_change', label: 'Average limit change (%)', unit: '%', def: '10' },
  { value: 'decision_volume_change', label: 'Volume change (%)', unit: '%', def: '50' },
  { value: 'decision_bad_rate_gap', label: 'Bad rate gap to expected (points)', unit: 'points', def: '2' },
];
const WINDOWS = [{ value: '60', label: 'Last hour' }, { value: '360', label: 'Last 6 hours' }, { value: '1440', label: 'Last 24 hours' }, { value: '10080', label: 'Last 7 days' }];

export default function AlertsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['alerts', projectId], queryFn: () => api.get<any>(`/platform/alerts?project_id=${projectId}`), refetchInterval: 30000 });
  const [hook, setHook] = useState('');
  const upd = useMutation({ mutationFn: ({ id, body }: any) => api.put(`/platform/alerts/${id}`, body), onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts', projectId] }) });
  const ack = useMutation({ mutationFn: (id: string) => api.post(`/platform/alerts/events/${id}/ack`), onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts', projectId] }) });
  const { data: inbox } = useQuery({ queryKey: ['mon-inbox'], queryFn: () => api.get<any>('/platform/monitor/inbox'), refetchInterval: 30000 });
  const read = useMutation({ mutationFn: (id?: string) => api.post('/platform/monitor/inbox/read', id ? { id } : {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['mon-inbox'] }) });
  const del = useMutation({ mutationFn: (id: string) => api.post(`/platform/alerts/${id}/remove`), onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts', projectId] }) });
  const [adding, setAdding] = useState(false);
  const evalNow = useMutation({ mutationFn: () => api.post('/platform/alerts/evaluate'), onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: ['alerts', projectId] }), 2000) });
  if (!data) return <div className="page-pad" />;
  return (
    <div className="page-pad">
      <PageHead title="Alerts" actions={<Btn onClick={() => evalNow.mutate()}>Evaluate now</Btn>} />
      <h2 className="text-[20px] mb-3">Inbox{inbox?.unread ? ` · ${inbox.unread} unread` : ''}</h2>
      <div className="bg-white border border-[#e0e0e0] mb-8">
        {(inbox?.items || []).slice(0, 10).map((i: any) => (
          <div key={i.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-4 py-2.5 border-b border-[#e0e0e0] last:border-b-0">
            <div className="min-w-0"><div className={`text-[14px] ${i.read ? 'text-[#525252]' : 'text-[#161616] font-semibold'}`}>{i.read ? '' : 'Unread · '}{i.title}</div>
              <div className="text-[13px] text-[#525252]">{i.body} · {fmtTime(i.at)}</div></div>
            <div className="flex items-center gap-1">{i.href && <Link href={i.href} onClick={() => !i.read && read.mutate(i.id)} className="h-8 px-3 flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">See decisions</Link>}
              {!i.read && <button className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => read.mutate(i.id)}>Mark read</button>}</div>
          </div>))}
        {!inbox?.items?.length && <div className="px-4 py-6 text-[14px] text-[#525252]">Nothing in the inbox</div>}
      </div>
      <div className="flex items-center justify-between mb-3"><h2 className="text-[20px]">Decision alerts</h2><Btn onClick={() => setAdding(true)}>Add decision alert</Btn></div>
      <Table head={['Condition', 'Threshold', 'Window', 'Compared with', 'Send to', 'Enabled', '']} empty={!data.rules.some((r: any) => r.metric.startsWith('decision_')) ? <div className="px-4 py-6 text-[14px] text-[#525252]">No decision alerts yet</div> : undefined}>
        {data.rules.filter((r: any) => r.metric.startsWith('decision_')).map((r: any) => <tr key={r.id}><Td>{r.name}</Td><Td className="tabular-nums">{r.threshold}{METRICS.find(m => m.value === r.metric)?.unit === '%' ? '%' : METRICS.find(m => m.value === r.metric)?.unit ? ' points' : ''}</Td><Td>{showWindow(r.windowMin)}</Td>
          <Td>{r.config?.baseline === 'expected' ? 'Expected' : 'The 7 days before'}</Td><Td className="text-[13px]">Inbox, webhooks{(r.channels || []).length ? ` and ${(r.channels || []).map((c: any) => c.url).join(', ')}` : ''}</Td>
          <Td><input type="checkbox" checked={r.enabled} onChange={e => upd.mutate({ id: r.id, body: { enabled: e.target.checked } })} /></Td>
          <Td><button className="h-8 px-3 text-[#da1e28] hover:bg-[#e8e8e8]" onClick={() => del.mutate(r.id)}>Remove</button></Td></tr>)}
      </Table>
      {adding && <AddAlert topics={data.topics || []} onClose={() => setAdding(false)} onDone={() => { setAdding(false); qc.invalidateQueries({ queryKey: ['alerts', projectId] }); }} />}
      <h2 className="text-[20px] mt-8 mb-3">Service alerts</h2>
      <Panel title="Send alerts to" className="mb-4">
        <div className="flex items-end gap-3 max-w-[720px]"><div className="flex-1">
          <Input id="al-hook" label="Webhook URL (applies to every condition)" mono value={hook} onChange={setHook} placeholder="https://…" /></div>
          <Btn onClick={() => data.rules.forEach((r: any) => upd.mutate({ id: r.id, body: { channels: hook ? [{ kind: 'webhook', url: hook }] : [] } }))}>Save</Btn>
        </div>
      </Panel>
      <Table head={['Condition', 'Threshold', 'Window', 'Send to', 'Enabled']}>
        {data.rules.filter((r: any) => !r.metric.startsWith('decision_')).map((r: any) => <tr key={r.id}><Td>{r.name}</Td><Td>{showThreshold(r)}</Td><Td>{showWindow(r.windowMin)}</Td><Td className="text-[13px]">{(r.channels || []).length ? (r.channels || []).map((c: any) => c.url).join(', ') : <span className="text-[#525252]">This screen only</span>}</Td>
          <Td><input type="checkbox" checked={r.enabled} onChange={e => upd.mutate({ id: r.id, body: { enabled: e.target.checked } })} /></Td></tr>)}
      </Table>
      <h2 className="text-[20px] mt-8 mb-3">Alert history</h2>
      <Table head={['Condition', 'Status', 'Details', 'Started', 'Resolved', 'Action']} empty={!data.events.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">No alerts yet</div> : null}>
        {data.events.map((e: any) => <tr key={e.id}><Td>{e.rule.name}</Td><Td>{e.status === 'FIRING' ? <Tag tone="red">Firing</Tag> : <Tag tone="green">Resolved</Tag>}</Td><Td className="!whitespace-normal text-[13px]">{e.message}{e.details?.href && <> · <Link href={e.details.href} className="text-[#0f62fe]">See decisions</Link></>}</Td><Td>{fmtTime(e.startedAt)}</Td><Td>{fmtTime(e.resolvedAt)}</Td>
          <Td>{e.status === 'FIRING' && !e.ackBy ? <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => ack.mutate(e.id)}>Acknowledge</button> : e.ackBy ? <span className="text-[12px] text-[#525252]">Acknowledged by {e.ackBy}</span> : null}</Td></tr>)}
      </Table>
    </div>
  );
}

function showWindow(m: number) { return m >= 1440 && m % 1440 === 0 ? `${m / 1440} day${m === 1440 ? '' : 's'}` : m >= 60 && m % 60 === 0 ? `${m / 60} hour${m === 60 ? '' : 's'}` : `${m} min`; }
function showThreshold(r: any) {
  const n = /rate/i.test(r.name) ? `${Math.round(Number(r.threshold) * 1000) / 10}%` : /p95|response/i.test(r.name) ? `${Number(r.threshold) / 1000} s` : /older|hours| h /i.test(r.name) ? `${r.threshold} hours` : /expires|days/i.test(r.name) ? `${r.threshold} days` : String(r.threshold);
  return n;
}

function AddAlert({ topics, onClose, onDone }: { topics: any[]; onClose: () => void; onDone: () => void }) {
  const [topicId, setTopic] = useState(topics[0]?.id || '');
  const [metric, setMetric] = useState('decision_psi');
  const [threshold, setThreshold] = useState('0.25');
  const [windowMin, setWindow] = useState('60');
  const [baseline, setBaseline] = useState('previous');
  const [err, setErr] = useState<string | null>(null);
  const add = useMutation({ mutationFn: () => api.post('/platform/alerts/decision', { topicId, metric, threshold: Number(threshold), windowMin: Number(windowMin), baseline }), onSuccess: onDone, onError: (e: any) => setErr(e.message) });
  return (
    <Modal title="Add decision alert" onClose={onClose} onSubmit={() => add.mutate()} submitLabel="Add" error={err} submitDisabled={!topicId || add.isPending}>
      <div className="space-y-4">
        <label className="block text-[12px] text-[#525252]">Product<div className="mt-1.5"><Dropdown value={topicId} onChange={setTopic} options={topics.map(t => ({ value: t.id, label: t.product ? `${t.product} · ${t.name}` : t.name }))} /></div></label>
        <label className="block text-[12px] text-[#525252]">Watch<div className="mt-1.5"><Dropdown value={metric} onChange={v => { setMetric(v); setThreshold(METRICS.find(m => m.value === v)!.def); }} options={METRICS} /></div></label>
        <Input id="al-th" label="Alert when above" value={threshold} onChange={setThreshold} />
        <label className="block text-[12px] text-[#525252]">Over<div className="mt-1.5"><Dropdown value={windowMin} onChange={setWindow} options={WINDOWS} /></div></label>
        <label className="block text-[12px] text-[#525252]">Compared with<div className="mt-1.5"><Dropdown value={baseline} onChange={setBaseline} options={[{ value: 'previous', label: 'The 7 days before' }, { value: 'expected', label: 'Expected (test cases or backtest)' }]} /></div></label>
      </div>
    </Modal>
  );
}
