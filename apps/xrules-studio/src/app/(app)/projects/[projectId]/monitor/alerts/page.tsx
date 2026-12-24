'use client';
// Alerts: what is firing, since when and who has it, with "Take it" in the row, then what was resolved. Tab Rules: the conditions, each with its own
// threshold, window and web addresses. An address for all of them is asked for and confirmed; an empty one changes nothing.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import { api, projectsApi } from '@/lib/api';
import { useAddress } from '@/lib/address';
import { toastChanged, useListRemove } from '@/lib/listRemove';
import { useCan } from '@/lib/perms';
import { pageBase } from '@/lib/project-switch';
import { addressesOf, alertRows, causeOf, isDecisionAlert, leastLabel, leastOf, leastWord, readAddresses, readCount, readThreshold, sendAllTo, thresholdLabel, thresholdShown, thresholdTyped, windowText, withAddresses, type AlertRow, type AlertRule, type Message } from '@/lib/monitor';
import { limitName, type LimitRow } from '@/lib/limits';
import { PageHead, Table, Td, Tag, Btn, Input, Modal, Notice, TextArea, fmtTime } from '@/components/pipeline/ui';
import { Empty, OverflowMenu } from '@/components/ui/frame';
import { Dropdown } from '@/components/pipeline/Dropdown';

const METRICS = [
  { value: 'decision_psi', label: 'Score PSI', def: '0.25' },
  { value: 'decision_csi', label: 'Highest input CSI', def: '0.25' },
  { value: 'decision_approval_shift', label: 'Approval rate change (points)', def: '5' },
  { value: 'decision_limit_change', label: 'Average limit change (%)', def: '10' },
  { value: 'decision_volume_change', label: 'Volume change (%)', def: '50' },
  { value: 'decision_bad_rate_gap', label: 'Bad rate gap to expected (points)', def: '2' },
  { value: 'decision_limit_breaches', label: 'Limits broken (decisions)', def: '1' },
  { value: 'decision_review_load', label: 'Manual reviews today (% of the daily capacity)', def: '100' },
];
const WINDOWS = [{ value: '60', label: 'Last hour' }, { value: '360', label: 'Last 6 hours' }, { value: '1440', label: 'Last 24 hours' }, { value: '10080', label: 'Last 7 days' }];
const cell = '!whitespace-normal break-words py-2 leading-5'; const small = 'text-[13px] text-[#525252]';
const late = (r: Pick<AlertRule, 'metric'>) => r.metric === 'decision_bad_rate_gap';     // read from the outcomes of 90 days, against the expected bad rate
const load = (r: Pick<AlertRule, 'metric'>) => r.metric === 'decision_review_load';         // always today so far
const plain = (r: Pick<AlertRule, 'metric'>) => load(r) || r.metric === 'decision_limit_breaches';   // counted as it is: nothing to compare with, and one can be enough
const textBtn = 'h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]';

const HEAD = (when: string) => ['Condition', { label: 'State', width: '120px' }, { label: when, width: '190px' }, { label: 'Who has it', width: '200px' }, { label: '', width: '48px' }];

export default function AlertsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const qc = useQueryClient(); const at = useAddress();
  const tab = at.get('tab') === 'rules' ? 'rules' : 'alerts'; const past = at.get('resolved') === 'open';
  const key = ['alerts', projectId]; const again = () => qc.invalidateQueries({ queryKey: key });
  const { data, error } = useQuery({ queryKey: key, queryFn: () => api.get<any>(`/platform/alerts?project_id=${projectId}`), refetchInterval: 30000 });
  const { data: inbox } = useQuery({ queryKey: ['mon-inbox'], queryFn: () => api.get<any>('/platform/monitor/inbox'), refetchInterval: 30000 });
  const [form, setForm] = useState<{ kind: 'add' | 'all' } | { kind: 'edit'; rule: AlertRule } | null>(null);
  const upd = useMutation({ mutationFn: ({ id, body }: { id: string; body: any }) => api.put(`/platform/alerts/${id}`, body), onSettled: again });
  const ack = useMutation({ mutationFn: (id: string) => api.post(`/platform/alerts/events/${id}/ack`), onSettled: again });
  const read = useMutation({ mutationFn: (ids: (string | undefined)[]) => Promise.all(ids.map(id => api.post('/platform/monitor/inbox/read', { id }))), onSettled: () => qc.invalidateQueries({ queryKey: ['mon-inbox'] }) });
  const remove = useListRemove<AlertRule>({ queryKey: key, noun: 'alert', name: r => `"${r.name}"`, remove: r => api.post(`/platform/alerts/${r.id}/remove`) });
  // conditions live in the integration hub: the right is asked there, as the server does
  const hub: string | undefined = data?.rules?.[0]?.projectId;
  const { data: hubRow, isFetched: hubKnown } = useQuery({ queryKey: ['project', hub], queryFn: () => projectsApi.get(hub!), enabled: !!hub, staleTime: 60_000, retry: false });
  const mayEdit = useCan({ projectId: hub })('integration') && hubKnown;
  const mayAck = hubRow?.myRole ? hubRow.myRole !== 'VIEWER' : mayEdit;      // "seen" is no change of the condition: whoever works in the hub
  const evalNow = useMutation({ mutationFn: () => api.post('/platform/alerts/evaluate'), onSuccess: () => { toastChanged('Checking every condition now'); setTimeout(again, 2000); } });
  if (error && !data) return <div className="page-pad"><PageHead title="Alerts" /><Notice kind="error">{(error as Error).message}</Notice></div>;
  if (!data) return <div className="page-pad"><PageHead title="Alerts" /><div className="h-64 bg-white" aria-busy="true" /></div>;

  const rules: AlertRule[] = data.rules; const base = pageBase(projectId);
  const { firing, resolved, others } = alertRows(data.events, (inbox?.items || []) as Message[]);
  const add = mayEdit && <Btn onClick={() => setForm({ kind: 'add' })}>Add alert</Btn>;
  const eventRow = (e: AlertRow) => {
    const why = causeOf(e, base); const seen = () => { if (e.unread.length) read.mutate(e.unread); };
    return (
      <tr key={e.id}>
        <Td className={cell}><span className={e.unread.length ? 'font-semibold' : ''}>{why ? <Link href={why.href} onClick={seen} className="text-[#0f62fe] hover:underline">{e.rule.name}</Link> : e.rule.name}</span>{e.unread.length > 0 && <span className="sr-only"> (unread)</span>}
          <div className={`${small} line-clamp-3`} title={e.message}>{e.message}</div></Td>
        <Td>{e.status === 'FIRING' ? <Tag tone="red">Firing</Tag> : <Tag tone="green">Resolved</Tag>}</Td>
        <Td className={cell}>{fmtTime(e.startedAt)}{e.status !== 'FIRING' && <div className={small}>to {fmtTime(e.resolvedAt)}</div>}</Td>
        <Td className={cell}>{e.ackBy || (e.status !== 'FIRING' ? '—' : mayAck ? <Btn kind="tertiary" className="!h-8" disabled={ack.isPending} aria-label={`Take ${e.rule.name}`} onClick={() => { ack.mutate(e.id); seen(); }}>Take it</Btn> : 'Nobody yet')}</Td>
        <Td className="!px-2 w-12"><OverflowMenu small label={`More for ${e.rule.name}`} items={[{ label: why?.label || '', href: why?.href, hidden: !why }, { label: 'Mark read', onClick: seen, hidden: !e.unread.length }]} /></Td>
      </tr>);
  };

  return (
    <div className="page-pad">
      <PageHead title="Alerts" tab={tab} onTab={k => at.set({ tab: k === 'rules' ? k : null })} primary={add}
        tabs={[{ key: 'alerts', label: 'Alerts', count: firing.length || undefined }, { key: 'rules', label: 'Rules' }]}
        more={[{ label: 'Evaluate now', onClick: () => evalNow.mutate(), disabled: evalNow.isPending }, { label: 'Send all to one address', onClick: () => setForm({ kind: 'all' }), hidden: !mayEdit },
          { label: 'Mark all messages read', onClick: () => read.mutate([undefined]), hidden: !inbox?.unread }]} />
      {tab === 'alerts' ? <>
        <h2 className="sr-only">Firing</h2>
        <Table search={false} head={HEAD('Since')} empty={firing.length ? null : <Empty>No alert is firing</Empty>}>{firing.map(eventRow)}</Table>
        {others.length > 0 && <>
          <h2 className="text-[16px] mt-6 mb-2">Messages</h2>
          <Table head={['Message', { label: 'Received', width: '190px' }, { label: '', width: '120px' }]}>{others.map(m => (
            <tr key={m.id}>
              <Td className={cell}><span className={m.read ? '' : 'font-semibold'}>{m.href ? <Link href={m.href} onClick={() => { if (!m.read) read.mutate([m.id]); }} className="text-[#0f62fe] hover:underline">{m.title}</Link> : m.title}</span>{!m.read && <span className="sr-only"> (unread)</span>}
                {m.body && <div className={`${small} line-clamp-2`} title={m.body}>{m.body}</div>}</Td><Td>{fmtTime(m.at)}</Td>
              <Td>{!m.read && <button type="button" aria-label={`Mark read: ${m.title}`} className={textBtn} onClick={() => read.mutate([m.id])}>Mark read</button>}</Td>
            </tr>))}</Table>
        </>}
        {resolved.length > 0 && <>
          <h2 className="mt-6"><button type="button" aria-expanded={past} onClick={() => at.set({ resolved: past ? null : 'open' })} className="h-10 flex items-center gap-2 text-[16px]"><ChevronDown aria-hidden className={`h-4 w-4 ${past ? '' : '-rotate-90'}`} />Resolved ({resolved.length})</button></h2>
          {past && <Table head={HEAD('When')}>{resolved.map(eventRow)}</Table>}
        </>}
      </> : (['Decisions', 'Service'] as const).map((group, i) => { const list = rules.filter(r => isDecisionAlert(r) === (i === 0)); return (
        <section key={group} className={i ? 'mt-6' : ''}>
          <h2 className="text-[16px] mb-2">{group}</h2>
          <Table head={['Condition', { label: 'Send to', width: '34%' }, { label: 'On', width: '64px' }, ...(mayEdit ? [{ label: '', width: '48px' }] : [])]} empty={list.length ? null : <Empty>{i ? 'No service alerts' : 'No decision alerts yet'}</Empty>}>
            {list.map(r => (
              <tr key={r.id}>
                <Td className={cell}>{mayEdit ? <button type="button" className="text-left text-[#0f62fe] hover:underline" onClick={() => setForm({ kind: 'edit', rule: r })}>{r.name}</button> : r.name}
                  <div className={small}>{r.metric === 'key_expiring' ? `${thresholdShown(r)} before` : load(r) ? `At ${thresholdShown(r)} or more of the daily capacity` : `At ${thresholdShown(r)} or more over ${late(r) ? '90 days' : windowText(r.windowMin)}`}{i === 0 && !plain(r) && `, compared with ${late(r) || r.config?.baseline === 'expected' ? 'what is expected' : 'the 7 days before'}, from ${leastOf(r).toLocaleString('en-US')} ${leastWord(r.metric)} on`}</div>
                  {i === 0 && r.enabled && r.config?.last && <div className={small}>{r.config.last}</div>}</Td>
                {/* decision alerts always go to the inbox and the organization's webhooks as well */}
                <Td className={`${cell} [overflow-wrap:anywhere]`}>{[...(i ? [] : ['Inbox', 'webhooks']), ...addressesOf(r)].join(', ') || 'This page only'}</Td>
                <Td><input type="checkbox" aria-label={`${r.name} is on`} checked={r.enabled} disabled={!mayEdit || upd.isPending} onChange={e => upd.mutate({ id: r.id, body: { enabled: e.target.checked } })} /></Td>
                {mayEdit && <Td className="!px-2 w-12"><OverflowMenu small label={`More for ${r.name}`} items={[{ label: 'Edit', onClick: () => setForm({ kind: 'edit', rule: r }) }, { label: 'Delete', danger: true, hidden: i > 0, disabled: remove.isBusy(r), onClick: () => remove.request(r) }]} /></Td>}
              </tr>))}
          </Table>
        </section>); })}
      {form?.kind === 'add' && <AddAlert topics={data.topics || []} onClose={() => setForm(null)} onDone={() => { setForm(null); again(); at.set({ tab: 'rules' }); toastChanged('Alert added'); }} />}
      {form?.kind === 'edit' && <EditAlert rule={form.rule} onClose={() => setForm(null)} onDone={() => { setForm(null); again(); }} />}
      {form?.kind === 'all' && <SendAll rules={rules} onClose={() => setForm(null)} onDone={() => { setForm(null); again(); }} onFail={again} />}
      {remove.confirm}
    </div>
  );
}

/** One rule: its threshold, window and web addresses. Only this rule is saved. */
function EditAlert({ rule, onClose, onDone }: { rule: AlertRule; onClose: () => void; onDone: () => void }) {
  const [threshold, setThreshold] = useState(thresholdTyped(rule)); const [windowMin, setWindow] = useState(String(rule.windowMin)); const [to, setTo] = useState(addressesOf(rule).join('\n'));
  const decides = isDecisionAlert(rule); const [least, setLeast] = useState(String(leastOf(rule)));
  const [err, setErr] = useState<string | null>(null);
  const save = useMutation({ mutationFn: (body: any) => api.put(`/platform/alerts/${rule.id}`, body), onSuccess: onDone, onError: (e: any) => setErr(e.message) });
  const submit = () => {
    const limit = readThreshold(rule.metric, threshold); const { urls, bad } = readAddresses(to);
    if (limit === null) return setErr('The threshold must be a number above 0');
    const min = readCount(least); if (decides && !plain(rule) && min === null) return setErr(`${leastLabel(rule.metric)} must be a whole number above 0`);
    if (bad.length) return setErr(`Not a web address: ${bad.join(', ')}`);
    setErr(null); save.mutate({ threshold: limit, windowMin: Number(windowMin), channels: withAddresses(rule, urls), ...(decides && !plain(rule) && { config: { minDecisions: min } }) });
  };
  const windows = WINDOWS.some(w => w.value === String(rule.windowMin)) ? WINDOWS : [{ value: String(rule.windowMin), label: `Last ${windowText(rule.windowMin)}` }, ...WINDOWS];
  return (
    <Modal title={rule.name} onClose={onClose} onSubmit={submit} submitLabel="Save" error={err} submitDisabled={save.isPending}>
      <Input id="ae-th" label={thresholdLabel(rule.metric)} value={threshold} onChange={setThreshold} />
      {!late(rule) && !load(rule) && <div><label htmlFor="ae-win" className="block text-[12px] text-[#525252] mb-1.5">Over</label><Dropdown id="ae-win" value={windowMin} onChange={setWindow} options={windows} /></div>}
      {decides && !plain(rule) && <Input id="ae-min" label={leastLabel(rule.metric)} value={least} onChange={setLeast} />}
      <TextArea id="ae-to" label="Web addresses, one per line" rows={3} value={to} onChange={setTo} />
    </Modal>
  );
}

/** One web address for every rule, with what it replaces shown before it is saved. */
function SendAll({ rules, onClose, onDone, onFail }: { rules: AlertRule[]; onClose: () => void; onDone: () => void; onFail: () => void }) {
  const [url, setUrl] = useState(''); const [err, setErr] = useState<string | null>(null);
  const plan = sendAllTo(rules, url); const typed = readAddresses(url); const replaced = plan.filter(p => p.was.length);
  const save = useMutation({
    mutationFn: async () => { const back = await Promise.allSettled(plan.map(p => api.put(`/platform/alerts/${p.id}`, { channels: p.channels }))); const failed = plan.filter((_, i) => back[i].status === 'rejected'); if (failed.length) throw new Error(`Not changed: ${failed.map(f => f.name).join(', ')}. ${(back.find(b => b.status === 'rejected') as PromiseRejectedResult).reason?.message || ''}`); },
    onSuccess: () => { toastChanged(`${plan.length} alert rule${plan.length === 1 ? '' : 's'} changed`); onDone(); }, onError: (e: any) => { setErr(e.message); onFail(); } });
  return (
    <Modal title="Send all alerts to one address" onClose={onClose} onSubmit={() => { setErr(null); save.mutate(); }} submitLabel={plan.length ? `Change ${plan.length} rule${plan.length === 1 ? '' : 's'}` : 'Change rules'} submitDisabled={!plan.length || save.isPending} error={err}>
      <Input id="al-hook" label="Web address" mono value={url} onChange={setUrl} placeholder="https://" />
      {typed.urls.length === 1 && !typed.bad.length && !plan.length && <Notice>Every rule already sends to this address.</Notice>}
      {replaced.length > 0 && <Notice kind="warning">These addresses are replaced:<ul className="mt-2 space-y-1">{replaced.map(p => <li key={p.id}>{p.name}: <span className="font-mono text-[13px] break-all">{p.was.join(', ')}</span></li>)}</ul></Notice>}
    </Modal>
  );
}

function AddAlert({ topics, onClose, onDone }: { topics: any[]; onClose: () => void; onDone: () => void }) {
  const [topicId, setTopic] = useState(topics[0]?.id || '');
  const [metric, setMetric] = useState('decision_psi');
  const [threshold, setThreshold] = useState('0.25');
  const [windowMin, setWindow] = useState('60');
  const [baseline, setBaseline] = useState('previous');
  const [least, setLeast] = useState('30'); const [limitId, setLimit] = useState(''); const counts = plain({ metric }), breaches = counts && !load({ metric });
  const { data: limits } = useQuery({ queryKey: ['limits', 'alert', topicId], enabled: breaches && !!topicId, queryFn: () => api.get<{ rows: LimitRow[] }>(`/limits?project_id=${topics.find(t => t.id === topicId)?.projectId}&topic=${topicId}`) });
  const [err, setErr] = useState<string | null>(null);
  const add = useMutation({ mutationFn: (x: { threshold: number; minDecisions?: number }) => api.post('/platform/alerts/decision', { topicId, metric, ...x, ...(breaches && limitId && { limitId }), windowMin: Number(windowMin), baseline }), onSuccess: onDone, onError: (e: any) => setErr(e.message) });
  const submit = () => { const limit = readThreshold(metric, threshold); if (limit === null) return setErr('The threshold must be a number above 0'); const min = readCount(least); if (counts) { setErr(null); add.mutate({ threshold: limit }); return; } if (min === null) return setErr(`${leastLabel(metric)} must be a whole number above 0`); setErr(null); add.mutate({ threshold: limit, minDecisions: min }); };
  const pick = (id: string, label: string, value: string, onChange: (v: string) => void, options: { value: string; label: string }[]) => <div><label htmlFor={id} className="block text-[12px] text-[#525252] mb-1.5">{label}</label><Dropdown id={id} value={value} onChange={onChange} options={options} /></div>;
  return (
    <Modal title="Add alert" onClose={onClose} onSubmit={submit} submitLabel="Add alert" error={err} submitDisabled={!topicId || add.isPending}>
      {!topics.length && <Notice>There is no product to watch in this project yet.</Notice>}
      {pick('al-topic', 'Product', topicId, v => { setTopic(v); setLimit(''); }, topics.map(t => ({ value: t.id, label: t.product ? `${t.product} · ${t.name}` : t.name })))}
      {pick('al-metric', 'Watch', metric, v => { setMetric(v); setThreshold(METRICS.find(m => m.value === v)!.def); }, METRICS)}
      {breaches && pick('al-limit', 'Limit', limitId, setLimit, [{ value: '', label: 'Any limit' }, ...(limits?.rows || []).filter(l => l.live && !l.live.retired).map(l => ({ value: l.id, label: limitName(l) }))])}
      <Input id="al-th" label={thresholdLabel(metric)} value={threshold} onChange={setThreshold} />
      {!counts && <Input id="al-min" label={leastLabel(metric)} value={least} onChange={setLeast} />}
      {/* the bad rate gap always reads 90 days against the expected bad rate: there is nothing to choose */}
      {!late({ metric }) && !load({ metric }) && <details className="group"><summary className="h-8 flex items-center gap-2 cursor-pointer text-[14px] text-[#0f62fe]"><ChevronDown aria-hidden className="h-4 w-4 -rotate-90 group-open:rotate-0" />More options</summary>
        <div className="mt-3 space-y-4">
          {pick('al-win', 'Over', windowMin, setWindow, WINDOWS)}
          {!counts && pick('al-base', 'Compared with', baseline, setBaseline, [{ value: 'previous', label: 'The 7 days before' }, { value: 'expected', label: 'Expected (test cases or backtest)' }])}
        </div></details>}
    </Modal>
  );
}
