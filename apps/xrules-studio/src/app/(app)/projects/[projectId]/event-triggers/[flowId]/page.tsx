'use client';
import { appLocale } from '@/lib/locale';
// Integration › Triggers › an event trigger: a Kafka-compatible topic starts the flow for each event.
// Settings live on the flow's start step and go live through approval like any trigger; this page shows
// throughput and consumer lag, the last messages on the output and dead-letter topics, and can send test events.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { NoView, notYours } from '@/components/layout/NoView';
import { PageHead, Table, Td, Tag, Btn, Input, Panel, Tabs, Notice, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { GoLive } from '@/components/GoLive';
import { sendsEvents, useCan, usePerms } from '@/lib/perms';
import { ReadOnly } from '@/components/rule/ReadOnly';

type Cfg = { type: 'kafka'; connection?: string; topic?: string; groupId?: string; idPath?: string; mapping?: Record<string, string>; outputTopic?: string; dlqTopic?: string; retry?: { maxAttempts?: number; backoffMs?: number }; enabled?: boolean };
const n0 = (v: any) => (v == null ? '—' : Number(v).toLocaleString(appLocale()));

export default function EventTriggerPage() {
  const { projectId, flowId } = useParams<{ projectId: string; flowId: string }>();
  const qc = useQueryClient();
  const { data: flow, error } = useQuery({ queryKey: ['flow', flowId], queryFn: () => api.get<any>(`/flows/${flowId}`) });
  const can = useCan({ projectId: flow?.projectId || projectId }); const perms = usePerms();
  const { data: conns = [] } = useQuery(namesOf('connection', flow?.projectId));
  const kafkaConns = conns.filter((c: any) => c.type === 'kafka');
  const start = useMemo(() => (flow?.graph?.nodes || []).find((n: any) => n.type === 'trigger'), [flow]);
  const [cfg, setCfg] = useState<Cfg>({ type: 'kafka' });
  const [maps, setMaps] = useState<{ field: string; path: string }[]>([]);
  useEffect(() => {
    if (!start) return;
    const d = start.data || {};
    setCfg({ type: 'kafka', connection: d.connection, topic: d.topic, groupId: d.groupId, idPath: d.idPath || 'eventId', outputTopic: d.outputTopic, dlqTopic: d.dlqTopic, retry: d.retry || { maxAttempts: 3, backoffMs: 500 }, enabled: d.enabled !== false });
    setMaps(Object.entries(d.mapping || {}).map(([field, path]) => ({ field, path: String(path) })));
  }, [start]);
  const norm = (d: any) => d ? JSON.stringify({ c: d.connection || '', t: d.topic || '', g: d.groupId || '', i: d.idPath || 'eventId', o: d.outputTopic || '', q: d.dlqTopic || '', r: [Number(d.retry?.maxAttempts ?? 3), Number(d.retry?.backoffMs ?? 500)], e: d.enabled !== false, m: d.mapping || {} }) : '';
  const dirty = !!start && norm(start.data) !== norm({ ...cfg, mapping: Object.fromEntries(maps.filter(m => m.field && m.path).map(m => [m.field.trim(), m.path.trim()])) });
  const save = useMutation({
    meta: { failLabel: "Couldn't save" },
    mutationFn: () => {
      const mapping = Object.fromEntries(maps.filter(m => m.field && m.path).map(m => [m.field.trim(), m.path.trim()]));
      const nodes = flow.graph.nodes.map((n: any) => n.type === 'trigger' ? { ...n, data: { ...n.data, ...cfg, label: 'Event stream', mapping } } : n);
      return api.put(`/flows/${flowId}`, { graph: { ...flow.graph, nodes } });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['flow', flowId] }),
  });
  const publish = useMutation({ mutationFn: () => api.post(`/flows/${flowId}/publish`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['flow', flowId] }) });
  const live = flow?.status === 'PUBLISHED' || flow?.status === 'published';
  const { data: st, error: stErr } = useQuery({ queryKey: ['event-stats', flowId], queryFn: () => api.get<any>(`/platform/events/${flowId}/stats`), refetchInterval: 5000, enabled: !!start && start.data?.type === 'kafka' });
  const [tab, setTab] = useState('Output topic');
  const which = tab === 'Output topic' ? 'output' : tab === 'Dead letters' ? 'dlq' : 'input';
  const { data: peek, refetch: refetchPeek, isFetching: peeking } = useQuery({ queryKey: ['event-peek', flowId, which], queryFn: () => api.get<any>(`/platform/events/${flowId}/peek?topic=${which}&limit=20`), enabled: !!st });
  const [send, setSend] = useState({ kind: 'payment_missed', count: '200', duplicates: '20' });
  const sendIt = useMutation({ meta: { failLabel: "Couldn't send" }, mutationFn: () => api.post<any>(`/platform/events/${flowId}/send`, { kind: send.kind, count: Number(send.count), duplicates: Number(send.duplicates) || 0 }),
    onSuccess: () => setTimeout(() => { qc.invalidateQueries({ queryKey: ['event-stats', flowId] }); refetchPeek(); }, 4000) });

  if (notYours(error)) return <NoView says={notYours(error)!} />;
  if (!flow) return <div className="page-pad" />;
  const at = { flowId, tags: flow.tags || [] };
  const mayEdit = can('integration', 'edit', at), maySubmit = can('integration', 'submit', at); const pending = flow.reviewState === 'PENDING';
  const canEdit = mayEdit && !pending;   // the server refuses a change while a request is open
  const set = (k: keyof Cfg, v: any) => setCfg(c => ({ ...c, [k]: v }));
  const maxPerMin = Math.max(1, ...(st?.perMinute || []).map((m: any) => m.events));
  const back = projectId.startsWith('_') ? '/triggers' : `/p/${projectId}/triggers`;

  return (
    <div className="page-pad">
      <div className="text-[13px] mb-2"><Link href={back} className="text-[#0f62fe] hover:underline">Triggers</Link></div>
      <PageHead title={flow.name} sub={<span className="font-mono text-[12px]">{flow.slug} · v{flow.version}</span>}
        actions={<>
          {canEdit && <button className="h-10 px-4 text-[14px] border border-[#8d8d8d] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d] disabled:border-[#e0e0e0]" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Save</button>}
          <Link href={projectId.startsWith('_') ? `/triggers/${flowId}` : `/p/${projectId}/flows/${flowId}`} className="h-10 px-4 text-[14px] border border-[#8d8d8d] hover:bg-[#e8e8e8] inline-flex items-center">Open flow</Link>
          {(maySubmit || pending) && <GoLive targetType="decision_flow" targetId={flowId} reviewState={flow.reviewState} disabled={dirty} onPublish={() => publish.mutate()} publishing={publish.isPending} publishLabel={`Publish v${flow.version + 1}`} invalidate={[['flow', flowId]]} />}
        </>} />

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel title="Event source"><ReadOnly when={!canEdit}>
          <div className="grid gap-4 md:grid-cols-2">
            <div><div className="text-[12px] text-[#525252] mb-1.5">Kafka connection</div>
              <Dropdown value={cfg.connection} onChange={v => set('connection', v)} placeholder={kafkaConns.length ? 'Choose' : 'No Kafka connections'} options={kafkaConns.map((c: any) => ({ value: c.slug, label: c.name }))} /></div>
            <Input id="ev-topic" label="Topic" mono value={cfg.topic || ''} onChange={(v: string) => set('topic', v)} />
            <Input id="ev-group" label="Consumer group" mono value={cfg.groupId || ''} placeholder={`xrules-${flow.slug}`} onChange={(v: string) => set('groupId', v)} />
            <Input id="ev-id" label="Event id field" mono value={cfg.idPath || ''} onChange={(v: string) => set('idPath', v)} />
            <Input id="ev-out" label="Output topic" mono value={cfg.outputTopic || ''} onChange={(v: string) => set('outputTopic', v)} />
            <Input id="ev-dlq" label="Dead-letter topic" mono value={cfg.dlqTopic || ''} onChange={(v: string) => set('dlqTopic', v)} />
            <Input id="ev-tries" label="Attempts per event" value={String(cfg.retry?.maxAttempts ?? 3)} onChange={(v: string) => set('retry', { ...cfg.retry, maxAttempts: Number(v) || 1 })} />
            <Input id="ev-backoff" label="First retry after (ms, doubles each time)" value={String(cfg.retry?.backoffMs ?? 500)} onChange={(v: string) => set('retry', { ...cfg.retry, backoffMs: Number(v) || 0 })} />
            <div><div className="text-[12px] text-[#525252] mb-1.5">Status</div>
              <Dropdown value={cfg.enabled === false ? 'off' : 'on'} onChange={v => set('enabled', v === 'on')} options={[{ value: 'on', label: 'Enabled' }, { value: 'off', label: 'Paused' }]} /></div>
            <div><div className="text-[12px] text-[#525252] mb-1.5">Delivery</div><div className="h-10 flex items-center text-[14px]">At least once · repeated event ids are skipped</div></div>
          </div>
          <div className="mt-6 text-[14px] font-semibold mb-2">Flow input from the event</div>
          <Table head={['Flow input field', 'Event field', '']} empty={!maps.length ? <div className="px-4 py-4 text-[14px] text-[#525252]">The whole event</div> : null}>
            {maps.map((m, i) => (
              <tr key={i}>
                <Td><input aria-label="Flow input field" className="input w-full font-mono" value={m.field} onChange={e => setMaps(ms => ms.map((x, j) => j === i ? { ...x, field: e.target.value } : x))} /></Td>
                <Td><input aria-label="Event field" className="input w-full font-mono" value={m.path} onChange={e => setMaps(ms => ms.map((x, j) => j === i ? { ...x, path: e.target.value } : x))} /></Td>
                <Td><button aria-label="Remove field" className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1]" onClick={() => setMaps(ms => ms.filter((_, j) => j !== i))}>Remove</button></Td>
              </tr>
            ))}
          </Table>
          {canEdit && <button className="mt-2 h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setMaps(ms => [...ms, { field: '', path: '' }])}>Add field</button>}
          {dirty && <div className="mt-4"><Notice kind="warning">Unsaved changes</Notice></div>}
        </ReadOnly></Panel>

        <Panel title="Throughput and lag" actions={st ? (st.running ? <Tag tone="green">Consuming</Tag> : live ? <Tag tone="orange">Not consuming</Tag> : <Tag>Draft</Tag>) : undefined}>
          {stErr ? <Notice kind="error">{String((stErr as any).message)}</Notice> : !st ? null : <>
            {st.consumerError && <div className="mb-3"><Notice kind="error">{st.consumerError}</Notice></div>}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-px bg-[#e0e0e0] rounded-lg border border-[#e0e0e0] overflow-hidden mb-4">
              {[['Events, 24 h', n0(st.last24h.events)], ['Events per second', st.last24h.perSecond], ['p95 per event', `${n0(st.last24h.p95Ms)} ms`], ['Consumer lag', st.lag ? n0(st.lag.total) : '—'],
                ['Sent to output', n0(st.lag?.outputMessages)], ['Dead letters', n0(st.lag?.dlqMessages)], ['Failed, 24 h', n0(st.last24h.failed)], ['Duplicates skipped', n0(st.thisCopy?.duplicates ?? 0)]].map(([k, v]) => (
                <div key={k as string} className="bg-white px-4 py-3"><div className="text-[12px] text-[#525252]">{k}</div><div className="text-[20px] tabular-nums">{v}</div></div>))}
            </div>
            <div className="text-[12px] text-[#525252] mb-1">Events per minute, last hour</div>
            <svg viewBox="0 0 600 120" className="w-full h-[120px] bg-white" role="img" aria-label="Events per minute">
              {(st.perMinute || []).map((m: any, i: number, a: any[]) => { const w = 600 / Math.max(a.length, 1); const h = (m.events / maxPerMin) * 100; const f = (m.failed / maxPerMin) * 100;
                return <g key={m.minute}><rect x={i * w + 1} y={110 - h} width={Math.max(1, w - 2)} height={h} fill="#0f62fe"><title>{`${m.minute.slice(11)} · ${m.events} events · p95 ${m.p95Ms} ms`}</title></rect>
                  {f > 0 && <rect x={i * w + 1} y={110 - f} width={Math.max(1, w - 2)} height={f} fill="#da1e28" />}</g>; })}
              <line x1="0" y1="110" x2="600" y2="110" stroke="#8d8d8d" />
            </svg>
            {st.lag && <div className="mt-4"><Table head={['Partition', 'End offset', 'Committed', 'Lag']}>
              {st.lag.partitions.map((p: any) => <tr key={p.partition}><Td mono>{p.partition}</Td><Td>{n0(p.end)}</Td><Td>{n0(p.committed)}</Td><Td>{n0(p.lag)}</Td></tr>)}
            </Table></div>}
            {st.lagError && <div className="mt-3"><Notice kind="error">{st.lagError}</Notice></div>}
            {!!st.outcomes?.length && <div className="mt-4"><Table head={['Outcome, 24 h', 'Events']}>{st.outcomes.map((o: any) => <tr key={o.outcome}><Td>{o.outcome}</Td><Td>{n0(o.n)}</Td></tr>)}</Table></div>}
          </>}
        </Panel>
      </div>

      {mayEdit && sendsEvents(perms) && live && <div className="mt-6"><Panel title="Send test events">
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-[260px]"><div className="text-[12px] text-[#525252] mb-1.5">Event</div>
            <Dropdown value={send.kind} onChange={v => setSend({ ...send, kind: v })} options={[{ value: 'payment_missed', label: 'Card payment missed' }, { value: 'card_transaction', label: 'Card transaction' }]} /></div>
          <Input id="ev-count" label="Events" value={send.count} onChange={(v: string) => setSend({ ...send, count: v })} className="w-[140px]" />
          <Input id="ev-dup" label="Sent twice" value={send.duplicates} onChange={(v: string) => setSend({ ...send, duplicates: v })} className="w-[140px]" />
          <Btn onClick={() => sendIt.mutate()} disabled={sendIt.isPending}>{sendIt.isPending ? 'Sending' : 'Send'}</Btn>
          {sendIt.data && <span className="text-[14px] text-[#198038] h-10 flex items-center">{n0(sendIt.data.sent)} events on {sendIt.data.topic}</span>}
        </div>
      </Panel></div>}

      {st && <div className="mt-6">
        <div className="flex items-center justify-between"><Tabs tabs={['Output topic', 'Dead letters', 'Input topic']} value={tab} onChange={setTab} />
          <button className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] mb-6" disabled={peeking} onClick={() => refetchPeek()}>{peeking ? 'Reading' : 'Read again'}</button></div>
        <Table head={['Time', 'Partition · offset', 'Key', which === 'output' ? 'Decision' : which === 'dlq' ? 'Error' : 'Event']}
          empty={!peek?.messages?.length ? <div className="px-4 py-6 text-[14px] text-[#525252]">{peek?.topic ? `No messages on ${peek.topic}` : 'No topic set'}</div> : null}>
          {(peek?.messages || []).map((m: any) => (
            <tr key={`${m.partition}-${m.offset}`}>
              <Td>{fmtTime(m.timestamp)}</Td><Td mono>{m.partition} · {m.offset}</Td><Td mono>{m.key}</Td>
              <Td mono className="max-w-[640px] truncate" >{which === 'output' ? JSON.stringify(m.value?.decision ?? m.value) : which === 'dlq' ? `${m.value?.error ?? ''} · ${m.value?.attempts ?? ''} attempts` : JSON.stringify(m.value)}</Td>
            </tr>))}
        </Table>
      </div>}
    </div>
  );
}
