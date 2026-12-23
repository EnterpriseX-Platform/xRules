'use client';
import { appLocale } from '@/lib/locale';
// Integration › Triggers › an event trigger: a Kafka-compatible topic starts the flow for each event.
// First whether events come in and are handled, then the settings (they live on the flow's start step and go live
// through approval like any trigger), then the last messages on its topics. Test events can be sent from here.
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { NoView, notYours } from '@/components/layout/NoView';
import { PageHead, Table, Td, Btn, Input, Panel, Notice, fmtTime } from '@/components/pipeline/ui';
import { MoreOptions } from '@/components/pipeline/MoreOptions';
import { Empty, Status, TabRow } from '@/components/ui/frame';
import { timeAgo } from '@/lib/when-words';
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
  if (!flow) return <div className="page-pad">{error && <Notice kind="error">Couldn't load the trigger: {(error as Error).message}</Notice>}</div>;
  const at = { flowId, tags: flow.tags || [] };
  const mayEdit = can('integration', 'edit', at), maySubmit = can('integration', 'submit', at); const pending = flow.reviewState === 'PENDING';
  const canEdit = mayEdit && !pending;   // the server refuses a change while a request is open
  const set = (k: keyof Cfg, v: any) => setCfg(c => ({ ...c, [k]: v }));
  const maxPerMin = Math.max(1, ...(st?.perMinute || []).map((m: any) => m.events));
  const back = projectId.startsWith('_') ? '/triggers' : `/p/${projectId}/triggers`;

  const paused = start?.data?.enabled === false;
  const state: { word: string; tone: 'pass' | 'attn' | 'fail' | 'draft' } = st?.consumerError ? { word: 'Not reading events', tone: 'fail' } : st?.running ? { word: 'Reading events', tone: 'pass' }
    : !live ? { word: 'Draft', tone: 'draft' } : paused ? { word: 'Paused', tone: 'draft' } : !st ? { word: 'Live', tone: 'pass' } : { word: 'Not reading events', tone: 'attn' };
  // what is wrong first, then how much came through
  const facts: [string, string][] = st ? ([
    ['Failed, last 24 hours', n0(st.last24h.failed)], ['Set aside after every attempt failed', n0(st.lag?.dlqMessages)], ['Waiting to be read', st.lag ? n0(st.lag.total) : '—'],
    ['Events, last 24 hours', `${n0(st.last24h.events)} (${st.last24h.perSecond} per second)`], ['Slowest 5% of events take', !st.last24h.events || st.last24h.p95Ms == null ? '—' : `over ${n0(st.last24h.p95Ms)} ms`],
    ['Answers sent on', n0(st.lag?.outputMessages)], ['Repeated events skipped', n0(st.thisCopy?.duplicates ?? 0)]] as [string, string][]).filter(([, v]) => v !== '—') : [];
  const events = (st?.perMinute || []) as any[];

  return (
    <div className="page-pad">
      <PageHead title={flow.name} status={<Status tone={state.tone}>{state.word}</Status>} sub={<><Link href={back} className="text-[#0f62fe] hover:underline">Triggers</Link> · Version {flow.version}</>}
        actions={canEdit && <Btn kind="tertiary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving' : 'Save'}</Btn>}
        more={[{ label: 'Open flow', href: projectId.startsWith('_') ? `/triggers/${flowId}` : `/p/${projectId}/flows/${flowId}` }]}
        primary={(maySubmit || pending) && <GoLive targetType="decision_flow" targetId={flowId} reviewState={flow.reviewState} disabled={dirty} onPublish={() => publish.mutate()} publishing={publish.isPending} publishLabel={`Publish version ${flow.version + 1}`} invalidate={[['flow', flowId]]} />} />
      {dirty && canEdit && <div className="mb-4"><Notice kind="warning">{maySubmit ? 'Save the changes before they can go live' : 'Changes are not saved yet'}</Notice></div>}
      {stErr && <div className="mb-4"><Notice kind="error">{String((stErr as any).message)}</Notice></div>}
      {st?.consumerError && <div className="mb-4"><Notice kind="error">{st.consumerError}</Notice></div>}
      {st?.lagError && <div className="mb-4"><Notice kind="error">{st.lagError}</Notice></div>}

      {st && (live || st.running || st.last24h.events > 0) && <Panel title="How it runs" className="mb-6">
        <dl className="m-0 grid gap-y-2 gap-x-4 grid-cols-[minmax(0,260px)_minmax(0,1fr)] text-[14px]">
          {facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-[#525252]">{k}</dt><dd className="m-0 tabular-nums">{v}</dd></div>)}
        </dl>
        {events.some(m => m.events > 0) && <div className="mt-4">
          <div className="text-[12px] text-[#525252] mb-1">Events per minute, last hour</div>
          <svg viewBox="0 0 600 120" className="w-full h-[120px] bg-white" role="img" aria-label="Events per minute">
            {events.map((m: any, i: number, a: any[]) => { const w = 600 / Math.max(a.length, 1); const h = (m.events / maxPerMin) * 100; const f = (m.failed / maxPerMin) * 100;
              return <g key={m.minute}><rect x={i * w + 1} y={110 - h} width={Math.max(1, w - 2)} height={h} fill="#0f62fe"><title>{`${m.minute.slice(11)} · ${m.events} events · p95 ${m.p95Ms} ms`}</title></rect>
                {f > 0 && <rect x={i * w + 1} y={110 - f} width={Math.max(1, w - 2)} height={f} fill="#da1e28" />}</g>; })}
            <line x1="0" y1="110" x2="600" y2="110" stroke="#8d8d8d" />
          </svg>
        </div>}
        {(!!st.outcomes?.length || !!st.lag) && <details className="mt-2"><summary className="h-10 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">By outcome and partition</summary><div className="pt-1 space-y-4">
          {!!st.outcomes?.length && <Table head={['Outcome, last 24 hours', { label: 'Events', right: true }]}>{st.outcomes.map((o: any) => <tr key={o.outcome}><Td>{o.outcome}</Td><Td className="text-right">{n0(o.n)}</Td></tr>)}</Table>}
          {st.lag && <Table head={['Partition', { label: 'Written up to', right: true }, { label: 'Read up to', right: true }, { label: 'Waiting', right: true }]}>
            {st.lag.partitions.map((p: any) => <tr key={p.partition}><Td mono>{p.partition}</Td><Td className="text-right">{n0(p.end)}</Td><Td className="text-right">{n0(p.committed)}</Td><Td className="text-right">{n0(p.lag)}</Td></tr>)}
          </Table>}
        </div></details>}
      </Panel>}

      <Panel title="Settings"><ReadOnly when={!canEdit}>
        <div className="max-w-[760px] space-y-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Kafka connection</div>
            <Dropdown value={cfg.connection} onChange={v => set('connection', v)} placeholder={kafkaConns.length ? 'Choose' : 'No Kafka connections'} options={kafkaConns.map((c: any) => ({ value: c.slug, label: c.name }))} /></div>
          <Input id="ev-topic" label="Topic to read" mono value={cfg.topic || ''} onChange={(v: string) => set('topic', v)} />
          <Input id="ev-out" label="Topic for the answers" mono value={cfg.outputTopic || ''} onChange={(v: string) => set('outputTopic', v)} />
          <Input id="ev-dlq" label="Topic for events that keep failing (dead letters)" mono value={cfg.dlqTopic || ''} onChange={(v: string) => set('dlqTopic', v)} />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Reads events</div>
            <Dropdown value={cfg.enabled === false ? 'off' : 'on'} onChange={v => set('enabled', v === 'on')} options={[{ value: 'on', label: 'On' }, { value: 'off', label: 'Paused' }]} /></div>
          <div>
            <div className="text-[12px] text-[#525252] mb-1.5">Flow input from the event</div>
            <Table search={false} head={['Flow input field', 'Event field', '']} empty={!maps.length ? <Empty>The whole event</Empty> : null}>
              {maps.map((m, i) => (
                <tr key={i}>
                  <Td><input aria-label="Flow input field" className="input w-full font-mono" value={m.field} onChange={e => setMaps(ms => ms.map((x, j) => j === i ? { ...x, field: e.target.value } : x))} /></Td>
                  <Td><input aria-label="Event field" className="input w-full font-mono" value={m.path} onChange={e => setMaps(ms => ms.map((x, j) => j === i ? { ...x, path: e.target.value } : x))} /></Td>
                  <Td><button type="button" aria-label="Remove field" className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1]" onClick={() => setMaps(ms => ms.filter((_, j) => j !== i))}>Remove</button></Td>
                </tr>
              ))}
            </Table>
            {canEdit && <Btn kind="tertiary" className="mt-3" onClick={() => setMaps(ms => [...ms, { field: '', path: '' }])}>Add field</Btn>}
          </div>
          <MoreOptions>
            <Input id="ev-id" label="Event id field (a repeated id is skipped)" mono value={cfg.idPath || ''} onChange={(v: string) => set('idPath', v)} />
            <Input id="ev-group" label="Consumer group" mono value={cfg.groupId || ''} placeholder={`xrules-${flow.slug}`} onChange={(v: string) => set('groupId', v)} />
            <Input id="ev-tries" label="Attempts per event" value={String(cfg.retry?.maxAttempts ?? 3)} onChange={(v: string) => set('retry', { ...cfg.retry, maxAttempts: Number(v) || 1 })} />
            <Input id="ev-backoff" label="First retry after (ms, doubles each time)" value={String(cfg.retry?.backoffMs ?? 500)} onChange={(v: string) => set('retry', { ...cfg.retry, backoffMs: Number(v) || 0 })} />
          </MoreOptions>
        </div>
      </ReadOnly></Panel>

      {mayEdit && sendsEvents(perms) && live && <div className="mt-6"><Panel title="Send test events">
        <div className="flex flex-wrap items-end gap-4">
          <div className="w-[260px] max-w-full"><div className="text-[12px] text-[#525252] mb-1.5">Event</div>
            <Dropdown value={send.kind} onChange={v => setSend({ ...send, kind: v })} options={[{ value: 'payment_missed', label: 'Card payment missed' }, { value: 'card_transaction', label: 'Card transaction' }]} /></div>
          <Input id="ev-count" label="Events" value={send.count} onChange={(v: string) => setSend({ ...send, count: v })} className="w-[140px]" />
          <Input id="ev-dup" label="Sent twice" value={send.duplicates} onChange={(v: string) => setSend({ ...send, duplicates: v })} className="w-[140px]" />
          <Btn kind="tertiary" onClick={() => sendIt.mutate()} disabled={sendIt.isPending}>{sendIt.isPending ? 'Sending' : 'Send test events'}</Btn>
          {sendIt.data && <span className="text-[14px] text-[#198038] h-10 flex items-center">{n0(sendIt.data.sent)} events sent to {sendIt.data.topic}</span>}
        </div>
      </Panel></div>}

      {st && <div className="mt-6">
        <div className="mb-4 flex items-end gap-4"><div className="flex-1 min-w-0"><TabRow tabs={['Output topic', 'Dead letters', 'Input topic']} tab={tab} onTab={setTab} /></div>
          <Btn kind="tertiary" disabled={peeking} onClick={() => refetchPeek()}>{peeking ? 'Reading' : 'Read again'}</Btn></div>
        <Table head={[which === 'output' ? 'Answer' : which === 'dlq' ? 'What went wrong' : 'Event', 'Key', 'When']}
          empty={!peek?.messages?.length ? (peek ? <Empty>{peek.topic ? `No messages on ${peek.topic}` : 'No topic set'}</Empty> : null) : null}>
          {(peek?.messages || []).map((m: any) => { const says = which === 'output' ? JSON.stringify(m.value?.decision ?? m.value) : which === 'dlq' ? [m.value?.error, m.value?.attempts ? `${m.value.attempts} attempts` : ''].filter(Boolean).join(' · ') : JSON.stringify(m.value); return (
            <tr key={`${m.partition}-${m.offset}`}>
              <Td className="py-1.5 !whitespace-normal"><div className={`line-clamp-2 break-all ${which === 'dlq' ? '' : 'font-mono text-[13px]'}`} title={says || undefined}>{says || '—'}</div></Td>
              <Td mono>{m.key || '—'}</Td><Td><span title={`${fmtTime(m.timestamp)} · partition ${m.partition}, offset ${m.offset}`}>{timeAgo(m.timestamp) || '—'}</span></Td>
            </tr>); })}
        </Table>
      </div>}
    </div>
  );
}
